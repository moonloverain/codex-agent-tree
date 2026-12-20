"""Read one selected agent's public conversation without sending it to the model."""
import json
import os
import re
import shutil
import subprocess
from collections import deque
from contextlib import contextmanager
from uuid import uuid4

from activity import META, SECRET, stamp

PAGE_SIZE = 24
PAGE_CHARS = 64000


@contextmanager
def log_stream(path):
    if path.suffix != ".zst":
        with path.open("rb") as stream:
            yield stream
        return
    try:
        from compression import zstd
    except ImportError:
        zstd = None
    if zstd is not None:
        try:
            with zstd.open(path, "rb") as stream:
                yield stream
        except zstd.ZstdError as error:
            raise OSError("压缩聊天记录读取失败") from error
        return
    program = shutil.which("zstd")
    if not program:
        raise OSError("没有本地 Zstandard 解码器")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with subprocess.Popen([program, "-q", "-dc", "--", str(path)], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, creationflags=flags) as proc:
        with proc.stdout as stream:
            yield stream
        if proc.wait() != 0:
            raise OSError("压缩聊天记录读取失败")


def visible_text(content):
    if isinstance(content, str):
        parts = [content]
    elif isinstance(content, list):
        parts = []
        for block in content:
            if not isinstance(block, dict):
                continue
            kind = str(block.get("type", "")).lower()
            if kind in ("image", "input_image", "localimage"):
                parts.append("〔图片〕")
            elif kind in ("text", "input_text", "output_text") and isinstance(block.get("text"), str):
                parts.append(block["text"])
    else:
        return ""
    public = []
    for part in parts:
        text = part.strip()
        if text.startswith("# Files mentioned by the user:") and "## My request:" in text:
            text = text.rsplit("## My request:", 1)[1].strip()
        if text.startswith("<codex_delegation>"):
            match = re.search(r"<input>(.*?)</input>", text, re.S)
            text = match[1].strip() if match else ""
        if text and not text.lower().startswith(META):
            public.append(SECRET.sub("•••", text))
    return "\n\n".join(public)


def typed_message(item):
    if item.get("channel") in ("analysis", "summary"):
        return "", None
    if item.get("type") in ("UserMessage", "userMessage"):
        return "user", item.get("content")
    if item.get("type") in ("AgentMessage", "agentMessage") and item.get("phase") in (None, "commentary", "final_answer"):
        return "assistant", item.get("text") or item.get("content")
    return "", None


def log_message(record, agent_path):
    p = record.get("payload")
    if not isinstance(p, dict) or p.get("channel") in ("analysis", "summary"):
        return None
    source, kind = record.get("type"), p.get("type")
    if (source=="response_item" and kind=="function_call" and agent_path
            and p.get("namespace")=="collaboration" and p.get("name")=="send_message"
            and p.get("channel") in (None,"commentary","final")):
        # Only the selected agent's explicit public message to its direct parent.
        # This records an attempt, not proof that the parent received it.
        from delegations import public_message
        raw=p.get("arguments")
        if not isinstance(raw,str) or len(raw)>260000:
            return None
        try:
            args=json.loads(raw)
        except (ValueError,RecursionError):
            return None
        parent=agent_path.rpartition("/")[0]
        if not parent or not isinstance(args,dict) or args.get("target")!=parent:
            return None
        text=public_message(args.get("message"))
        if text:
            return "upstream",text,stamp(record.get("timestamp")),(source,kind)
        return None
    if source == "response_item" and kind == "agent_message":
        sender, target = p.get("author"), p.get("recipient")
        if not agent_path or agent_path not in (sender, target):
            return None
        if sender==agent_path:
            role="upstream" if target and target==agent_path.rpartition("/")[0] else "assistant"
        elif isinstance(sender,str) and sender.rpartition("/")[0]==agent_path:
            role="child"
        else:
            role="parent" if sender and sender==agent_path.rpartition("/")[0] else "agent"
        content = p.get("content")
    elif source == "response_item" and kind == "message":
        role = p.get("role")
        if role not in ("user", "assistant") or p.get("phase") not in (None, "commentary", "final_answer"):
            return None
        content = p.get("content")
    elif source == "event_msg" and kind == "item_completed" and isinstance(p.get("item"), dict):
        role, content = typed_message(p["item"])
    elif source == "event_msg" and kind in ("user_message", "agent_message") and p.get("phase") in (None, "commentary", "final_answer"):
        role = "user" if kind == "user_message" else "assistant"
        content = p.get("message")
    else:
        return None
    text = visible_text(content) if role else ""
    if source == "response_item" and kind == "agent_message" and text.startswith("Message Type:"):
        header, marker, body = text.partition("\nPayload:")
        if marker:
            text = body.strip()
            if not text and isinstance(content, list) and any(
                    isinstance(part, dict) and part.get("type") == "encrypted_content" for part in content):
                text = "任务委派（正文已加密）" if header.startswith("Message Type: NEW_TASK\n") else "代理消息（正文已加密）"
    if text and role in ("parent","child","upstream","agent"):
        from delegations import public_message
        text=public_message(text)
    if text:
        return role, text, stamp(record.get("timestamp")), (source, kind)
    return None


class Transcript:
    """Cache only displayable messages for the currently selected agent."""
    def __init__(self, agent_id, agent_path):
        self.agent_id = agent_id
        self.agent_path = agent_path or "/root"
        self.reset(None)

    def reset(self, source):
        self.source = source
        self.epoch = uuid4().hex
        self.offset = 0
        self.messages = []
        self.receipts = {}
        self.guidance = {}
        self.verified_guides = set()
        self.pending_guide = None
        self.sent_view = None
        self.recent = deque(maxlen=8)
        self.db_revision = None

    def consume(self, stream, growing=False):
        while line := stream.readline():
            if growing and not line.endswith(b"\n"):
                break
            self.offset += len(line)
            # Skip private reasoning, tool bodies and image payloads before decoding.
            head = line[:512]
            if b'"parent_guidance"' in head and b'"function_call_output"' in head and len(line)<24000:
                from supervision import context_value
                try:
                    rec=json.loads(line)
                    if isinstance(rec,dict) and rec.get("type")=="response_item":
                        self.pending_guide=context_value(rec.get("payload"),"parent_guidance")
                except (ValueError,RecursionError):
                    self.pending_guide=None
                continue
            if not any(key in head for key in (b'"message"', b'"agent_message"', b'"user_message"', b'"item_completed"')) and not (
                    b'"function_call"' in head and b'"collaboration"' in head and b'"send_message"' in head):
                continue
            try:
                record = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            entry = log_message(record, self.agent_path) if isinstance(record, dict) else None
            if not entry:
                continue
            role, text, when, source = entry
            # One message may be recorded as both a response item and a UI event.
            for prior, sources in reversed(self.recent):
                if abs(when - prior["when"]) <= 3000 and role == prior["role"] and text == prior["text"] and source not in sources:
                    sources.add(source)
                    break
            else:
                message = {"role": role, "text": text, "when": when}
                if (source == ("response_item", "agent_message")
                        and text in ("任务委派（正文已加密）", "代理消息（正文已加密）")):
                    p = record["payload"]
                    if (p.get("recipient") == self.agent_path
                            and p.get("author") == self.agent_path.rsplit("/", 1)[0]
                            and isinstance(p.get("content"), list)
                            and any(isinstance(b, dict) and b.get("type") == "encrypted_content"
                                    for b in p["content"])):
                        self.receipts[len(self.messages)] = p["author"]
                self.messages.append(message)
                self.recent.append((message, {source}))
                prior=message
            if self.pending_guide and role=="user" and source==("event_msg","item_completed"):
                from supervision import FEEDBACK_PREFIX
                p=record["payload"]
                turn,value=self.pending_guide
                self.pending_guide=None
                item=p.get("item") or {}
                if (text.startswith(FEEDBACK_PREFIX) and p.get("turn_id")==turn and p.get("thread_id")==self.agent_id
                        and isinstance(item.get("client_id"),str)):
                    index=next((i for i in range(len(self.messages)-1,max(-1,len(self.messages)-10),-1)
                                if self.messages[i] is prior),None)
                    if index is not None:
                        self.guidance[index]=(item["client_id"],turn,value)

    def read_log(self, path):
        info = path.stat()
        packed = path.suffix == ".zst"
        identity = (str(path), info.st_ino, info.st_mtime_ns if packed else None)
        if self.source == identity and (packed or info.st_size == self.offset):
            return
        if self.source != identity or info.st_size < self.offset:
            self.reset(identity)
        if not packed:
            with path.open("rb") as stream:
                stream.seek(self.offset)
                self.consume(stream, growing=True)
            return
        try:
            with log_stream(path) as stream:
                self.consume(stream)
        except (OSError, EOFError):
            self.reset(None)
            raise

    def read_database(self, db):
        revision = db.execute("select max(updated_at_ordinal) from thread_items where thread_id=?",
                              (self.agent_id,)).fetchone()[0]
        if self.source == "history" and self.db_revision == revision:
            return
        rows = db.execute("""select item_json, created_at_ms from thread_items where thread_id=?
                             and item_type in ('userMessage','agentMessage') order by rollout_ordinal""", (self.agent_id,))
        messages = []
        for row in rows:
            try:
                item = json.loads(row["item_json"])
            except (ValueError, TypeError):
                continue
            role, content = typed_message(item)
            text = visible_text(content) if role else ""
            if text:
                messages.append({"role": role, "text": text, "when": stamp(row["created_at_ms"])})
        if self.source != "history" or messages[:len(self.messages)] != self.messages:
            self.reset("history")
        self.messages, self.db_revision = messages, revision

    def page(self, before=None, after=None, epoch=None, *, replacements=None):
        replacements = replacements or {}
        def rendered(index):
            return dict(self.messages[index], **replacements.get(index, {}))
        count = len(self.messages)
        if epoch != self.epoch:
            before = after = None
        if after is not None:
            start = end = min(after, count)
            size = 0
            while end < count and end-start < PAGE_SIZE and size < PAGE_CHARS:
                size += len(rendered(end)["text"])
                end += 1
        else:
            start = end = min(before, count) if before is not None else count
            size = 0
            while start and end-start < PAGE_SIZE and size < PAGE_CHARS:
                start -= 1
                size += len(rendered(start)["text"])
        return {"id": self.agent_id, "epoch": self.epoch, "start": start, "end": end,
                "total": count, "messages": [rendered(i) for i in range(start, end)]}
