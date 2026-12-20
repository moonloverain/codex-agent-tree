"""Join a selected child's delivery receipts to public calls from its direct parent.

Only used by the local sidebar. Never return raw tool arguments, logs, hidden
channels, encrypted content, or messages from a different conversation.
"""
import json
import re
import time
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from uuid import UUID, uuid4

from activity import META, SECRET, stamp
from transcript import log_stream

# A child envelope and a parent activity have distinct IDs. The call_id ties
# the outgoing call to the parent's typed SubAgentActivity (with child UUID).
# Require a unique, nearby receipt too. Do not use a nearest-time heuristic.
DELIVERY_WINDOW_MS = 10_000
ACTIONS = {"spawn_agent": "started", "followup_task": "interacted", "send_message": "interacted"}
LIMIT = 64000
PRIVATE = re.compile(
    r"(?i)<(?:/?(?:analysis|summary|system|developer|internal|private_reasoning|environment_context|"
    r"permissions|instructions|codex_delegation|user_instructions))\b|"
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|\n)\s*#\s*AGENTS\.md\b|"
    r"(?m:^\s*(?:system|developer|analysis)\s*:)"
)
CREDENTIAL = re.compile(
    r"""(?ix)(?:\b(?:password|passwd|client[-_ ]?secret|api[-_ ]?key|access[-_ ]?token|"""
    r"""refresh[-_ ]?token|authorization|cookie|token|secret)\b|密码|密钥|验证码)"""
    r"""["']?\s*[:=：]\s*[^\r\n]+|(?:https?://)[^/\s@]+:[^/\s@]+@[^\s]+|"""
    r"""\b(?:sk[-_]|gh[pousr]_|github_pat_|AKIA|xox[bpars]-)[\w.-]{8,}"""
)


def public_message(value):
    if not isinstance(value, str) or not 0 < len(value) <= LIMIT:
        return None
    if not value.strip() or value.strip().lower().startswith(META) or PRIVATE.search(value):
        return None
    if any(ord(ch) < 32 and ch not in "\n\r\t" for ch in value):
        return None
    return SECRET.sub("•••", CREDENTIAL.sub("•••", value))


def candidate_logs(home, current, parent_id, when):
    """Only probe the parent's own dated volumes, including before compaction."""
    parent = UUID(parent_id)
    dates = set()
    for ms in [*when, *((parent.int >> 80,) if parent.version == 7 else ())]:
        try:
            date = datetime.fromtimestamp(ms / 1000, timezone.utc).date()
        except (OverflowError, OSError, ValueError):
            continue
        for offset in (-1, 0, 1):
            dates.add(date + timedelta(days=offset))
    roots = (home / "sessions", home / "archived_sessions")
    paths = set()
    if current:
        paths.add(current)
        if current.suffix == ".jsonl":
            paths.add(current.with_suffix(".jsonl.zst"))
    dirs = {root / date.strftime("%Y/%m/%d") for root in roots for date in dates}
    dirs.add(roots[1])
    pattern = re.compile(r"rollout-[\dT-]+-" + re.escape(str(parent)) + r"(?:_[a-f0-9-]+)?\.jsonl(?:\.zst)?$")
    for directory in dirs:
        for path in directory.glob("rollout-*-" + str(parent) + "*.jsonl*"):
            if pattern.fullmatch(path.name):
                paths.add(path)
    for path in sorted(paths):
        try:
            resolved = path.resolve()
            if (resolved.is_file() and any(resolved.is_relative_to(root) for root in roots)
                    and pattern.fullmatch(resolved.name)):
                yield resolved
        except (OSError, RuntimeError):
            continue


def outgoing(payload, parent_path, child_path, child_id):
    action, call = payload.get("name"), payload.get("call_id")
    if (payload.get("namespace") != "collaboration" or action not in ACTIONS
            or not isinstance(call, str) or not call):
        return None
    args = payload.get("arguments")
    if not isinstance(args, str) or len(args) > LIMIT * 4 + 1024:
        return None
    try:
        args = json.loads(args)
    except (ValueError, RecursionError):
        return None
    if not isinstance(args, dict):
        return None
    target = args.get("task_name" if action == "spawn_agent" else "target")
    if not isinstance(target, str) or target not in (child_id, child_path, child_path.rsplit("/", 1)[-1]):
        return None
    if child_path.rsplit("/", 1)[0] != parent_path:
        return None
    return call, action, public_message(args.get("message"))


def public_records(path, parent_id):
    with log_stream(path) as stream:
        header = json.loads(stream.readline(8 * 1024 * 1024))
        if (not isinstance(header, dict) or header.get("type") != "session_meta"
                or (header.get("payload") or {}).get("id") != parent_id):
            return
        for line in stream:
            if len(line) > 512 * 1024 or (path.suffix == ".jsonl" and not line.endswith(b"\n")):
                continue
            head = line[:512]
            if not (b'"function_call"' in head or b'"item_completed"' in head):
                continue
            if not (b'"collaboration"' in head or b'"SubAgentActivity"' in head or b'"subAgentActivity"' in head):
                continue
            try:
                record = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if not isinstance(record, dict):
                continue
            p = record.get("payload")
            if not isinstance(p, dict) or p.get("channel") not in (None, "commentary", "final"):
                continue
            if record.get("type") == "response_item" and p.get("type") == "function_call":
                yield "call", p, stamp(record.get("timestamp"))
            elif record.get("type") == "event_msg" and p.get("type") == "item_completed":
                item = p.get("item")
                if isinstance(item, dict) and item.get("type") in ("SubAgentActivity", "subAgentActivity"):
                    yield "receipt", item, stamp(record.get("timestamp"))


def read_volume(path, parent_id, parent_path, child_id, child_path):
    calls, deliveries = defaultdict(set), defaultdict(set)
    for kind, p, when in public_records(path, parent_id):
        if kind == "call":
            data = outgoing(p, parent_path, child_path, child_id)
            if data:
                call, action, message = data
                calls[call].add((action, message))
        elif (p.get("agent_thread_id", p.get("agentThreadId")) == child_id
              and p.get("agent_path", p.get("agentPath")) == child_path
              and p.get("kind") in ("started", "interacted") and isinstance(p.get("id"), str)):
            deliveries[p["id"]].add((p["kind"], when))
    for call, events in deliveries.items():
        for activity, when in events:
            matches = calls.get(call, ())
            action, message = next(iter(matches)) if len(matches) == 1 else (None, None)
            if ACTIONS.get(action) != activity:
                action, message = None, None
            yield call, when, action, message


class SentView:
    """In-memory projection of this child's messages. No additional log file."""
    def __init__(self):
        self.key = None
        self.retry_at = 0
        self.epoch = None
        self.replacements = {}

    def page(self, history, home, parent_id, parent_path, current, before, after, epoch):
        key = (history.epoch, len(history.receipts), parent_id, parent_path, current)
        if key != self.key or time.monotonic() >= self.retry_at:
            self.update(history, home, parent_id, parent_path, current, key)
        source = history.epoch if epoch == self.epoch else None
        page = history.page(before, after, source, replacements=self.replacements)
        page["epoch"] = self.epoch
        page["sentCount"] = len(self.replacements)
        return page

    def update(self, history, home, parent_id, parent_path, current, key):
        receipts = {i: history.messages[i]["when"] for i, sender in history.receipts.items()
                    if sender == parent_path and history.messages[i]["when"] > 0}
        sent = defaultdict(set)
        if receipts:
            for path in candidate_logs(home, current, parent_id, set(receipts.values())):
                try:
                    entries = list(read_volume(path, parent_id, parent_path, history.agent_id, history.agent_path))
                except (OSError, EOFError, ValueError, TypeError, AttributeError, RecursionError):
                    continue
                for call, when, action, text in entries:
                    sent[call].add((when, action, text))
        by_receipt = defaultdict(set)
        by_call = defaultdict(set)
        for call, variants in sent.items():
            for timestamp, _, _ in variants:
                for i, received in receipts.items():
                    if abs(timestamp - received) <= DELIVERY_WINDOW_MS:
                        by_receipt[i].add(call)
                        by_call[call].add(i)
        new = {}
        for i, candidates in by_receipt.items():
            if len(candidates) != 1:
                continue
            call = next(iter(candidates))
            if len(sent[call]) != 1 or len(by_call[call]) != 1:
                continue
            _, action, text = next(iter(sent[call]))
            if text:
                new[i] = {"role": "parent", "source": "sender", "action": action, "text": text}
        if not self.epoch or self.key[0] != history.epoch or new != self.replacements:
            self.epoch = uuid4().hex
        self.key = key
        self.replacements = new
        # Allow a newly delivered message to arrive before the sender's log flushes.
        waiting = set(receipts) - set(new)
        recent = any(abs(time.time() * 1000 - receipts[i]) < 60000 for i in waiting)
        self.retry_at = time.monotonic() + (3 if recent else float("inf"))
