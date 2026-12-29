"""Project only public activity labels and short user-facing progress into the panel."""
import json
import os
import re
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from datetime import datetime
from actions import (arguments, item_purpose, item_summary, leaf, norm, outcome, patch_summary,
                     progress_goal, raw_outcome, short_tool, source_header, tool_purpose,
                     tool_summary, wrapper_summary)

WINDOW = 2 * 1024 * 1024
WORDS = {"running":"运行中", "done":"本轮已完成", "error":"执行失败", "stopped":"已中断",
         "waiting":"等待输入", "unknown":"暂无状态", "quiet":"等待新活动"}
SECRET = re.compile(r"(?i)\b(?:bearer\s+\S+|(?:sk-|ghp_|github_pat_)[\w.-]{8,}|eyJ[\w.-]{22,}|(?:password|api[_ -]?key|(?:access|refresh)[_ -]?token|authorization|cookie)\s*[:=：]\s*\S+)")
META = ("# agents.md", "<environment_context", "<permissions", "<user_instructions",
        "codex companion page context", "<system", "<skill", "<codex_apps", "<external_codex",
        "codex in-app browser tab context", "another language model started to solve",
        "<subagent_notification", "<subagent_", "<local-command-",
        "<turn_aborted", "<image", "</image", "data:image/", "<instructions", "<app-context")

def clip(value, limit=150):
    if not isinstance(value, str): return ""
    s=value.strip()
    if "## My request:" in s: s=s.rsplit("## My request:",1)[1].strip()
    if not s or s.lower().startswith(META): return ""
    if s.startswith("<codex_delegation>"):
        m=re.search(r"<input>(.*?)</input>",s,re.S)
        s=m[1] if m else ""
    s=re.sub(r"!\[[^\]]*\]\([^)]*\)|<image\b.*","",s,flags=re.I|re.S)
    s=" ".join(SECRET.sub("•••",s).split())
    return s if len(s)<=limit else s[:limit-1].rstrip()+"…"

def content_text(content, limit=150):
    if isinstance(content,str): return clip(content, limit)
    for b in content if isinstance(content,list) else []:
        if isinstance(b,dict) and str(b.get("type")).lower() in ("text","input_text","output_text"):
            s=clip(b.get("text"), limit)
            if s: return s
    return ""


def public_purpose(value):
    if not isinstance(value,str) or len(value)>400 or any(c in value for c in "\r\n\0"):
        return ""
    if re.search(r"(?i)(?:https?://\S*[?#]|-----BEGIN .*PRIVATE KEY|[A-Za-z0-9_/-]{48,})",value):
        return ""
    return clip(value,112)

def earlier_task(stream, end):
    """Recover the last visible request when a long turn starts before the live tail."""
    lower = max(0, end - 16 * 1024 * 1024)
    partial = b""
    while end > lower:
        start = max(lower, end - 256 * 1024)
        stream.seek(start)
        lines = (stream.read(end - start) + partial).split(b"\n")
        partial = lines.pop(0)[:WINDOW] if start else b""
        for line in reversed(lines):
            head = line[:350]
            if not line.startswith(b"{") or not (b'"user"' in head or b'"user_message"' in head):
                continue
            try:
                rec = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            if not isinstance(rec, dict):
                continue
            p = rec.get("payload")
            if not isinstance(p, dict):
                continue
            text = ""
            if rec.get("type") == "response_item" and p.get("type") == "message" and p.get("role") == "user":
                text = content_text(p.get("content"))
            elif rec.get("type") == "event_msg" and p.get("type") == "user_message":
                text = clip(p.get("message"))
            if text:
                return text
        end = start
    return ""

def stamp(v):
    if isinstance(v,(int,float)): return int(v*1000 if v<10**11 else v)
    try: return int(datetime.fromisoformat(v.replace("Z","+00:00")).timestamp()*1000)
    except (ValueError,TypeError,AttributeError): return 0

def item_label(kind):
    return {"reasoning":"分析请求","commandexecution":"执行命令","filechange":"编辑文件",
            "mcptoolcall":"调用工具","dynamictoolcall":"调用工具","websearch":"检索资料",
            "collabagenttoolcall":"协调子代理","agentmessage":"回复中","imageview":"查看图像",
            "imagegeneration":"生成图像","plan":"更新计划"}.get(norm(kind),"")

@dataclass
class Activity:
    state: str="unknown"
    when: int=0
    activity: str=""
    task: str=""
    note: str=""
    turn: str=""
    recent: list = field(default_factory=list)
    purpose: str=""
    purpose_source: str=""
    started: int=0
    final: str=""
    changes: dict = field(default_factory=dict)

    def track_changes(self, changes, at, phase):
        """Keep at most 24 typed paths per turn. Never parse a diff, tool output or command."""
        if isinstance(changes,dict):
            entries=((key,value) for key,value in changes.items() if isinstance(value,dict))
        elif isinstance(changes,list):
            entries=((c.get("path"),c) for c in changes if isinstance(c,dict))
        else:
            return
        for path,c in entries:
            kind=c.get("kind")
            move=kind if isinstance(kind,dict) else c
            for name in (path,move.get("movePath") or move.get("move_path")):
                if not isinstance(name,str) or len(name)>1024 or not leaf(name):
                    continue
                if name in self.changes and self.changes[name][0]>at:
                    continue
                if phase not in ("成功","已完成","进行中"):
                    self.changes.pop(name,None)
                    continue
                if name not in self.changes and len(self.changes)>=24:
                    oldest=min(self.changes,key=lambda key:self.changes[key][0])
                    if self.changes[oldest][0]>at:
                        continue
                    self.changes.pop(oldest)
                self.changes[name]=(at,phase)

@dataclass
class Call:
    label: str
    started_at: int
    row: dict | None = None
    expected: set = field(default_factory=set)
    observed: set = field(default_factory=set)
    announced: list = field(default_factory=list)
    resume: tuple | None = None
    finished: bool = False
    native_done: bool = False
    purpose: str = ""
    purpose_source: str = ""

    def annotate(self, value, source):
        purpose=public_purpose(value)
        if purpose:
            self.purpose,self.purpose_source=purpose,source

class Tail:
    def __init__(self):
        self.offset=0
        self.identity=None
        self.value=Activity()
        self.events = deque(maxlen=32)
        self.deliveries = deque(maxlen=48)
        self.calls = OrderedDict()
        self.goal=""
        self.goal_at=0

    def new_call(self, label, at):
        call=Call(label, at)
        if at >= self.goal_at:
            call.annotate(self.goal,"objective")
        return call

    def update_goal(self,at,data):
        goal=public_purpose(progress_goal(data))
        if goal and at>=self.goal_at:
            self.goal,self.goal_at=goal,at
        return goal

    def remember(self, ident, call):
        if isinstance(ident,str) and 0<len(ident)<=240:
            self.calls[ident]=call
            self.calls.move_to_end(ident)
            if len(self.calls)>96: self.calls.popitem(last=False)

    def discard_event(self, event):
        for index, row in enumerate(self.events):
            if row is event:
                del self.events[index]
                break

    def remove_row(self,call):
        if call.row:
            self.discard_event(call.row)
            call.row=None

    def show_call(self,at,call,phase):
        text=f"{call.label} · {phase}"
        row={"when":at,"kind":"activity","text":text}
        if call.purpose:
            row.update(purpose=call.purpose,purposeSource=call.purpose_source)
        if call.row and all(call.row.get(key)==row.get(key) for key in ("text","purpose","purposeSource")):
            return ""
        self.remove_row(call)
        call.row=row
        self.events.append(call.row)
        call.finished=phase!="进行中"
        return row

    def project_call(self,at,cat,k,p,item):
        """Return None for an unrelated record, or the new public activity label."""
        ident=p.get("call_id")
        if cat=="response_item" and k in ("function_call","custom_tool_call"):
            name=short_tool(p.get("name"))
            args=arguments(p.get("arguments"))
            if name in ("wait","write_stdin"):
                key=("cell",str(args.get("cell_id"))) if name=="wait" else ("session",str(args.get("session_id")))
                for old in reversed(self.calls.values()):
                    if old.resume==key and not old.finished:
                        self.remember(ident,old)
                        break
                return ""
            call=self.new_call(tool_summary(name,args), at)
            if name=="update_running_summary":
                call.annotate(self.update_goal(at,args),"objective")
            else:
                call.annotate(tool_purpose(name,args),"step")
            announced = []
            if name=="exec" and k=="custom_tool_call":
                source=p.get("input") or args.get("code")
                call.label,call.expected=wrapper_summary(source, announced)
                call.annotate(source_header(source)[0],"step")
            elif name=="apply_patch":
                call.label=patch_summary(p.get("input") or args.get("patch"))
            if not call.label: return ""
            previous=self.calls.get(ident)
            if previous: return ""
            self.remember(ident,call)
            active = self.show_call(at,call,"进行中")
            # Desktop may publish a native child for the first time on completion.
            # Its declaration is visible sooner and does not prove it has started.
            for channel, label, purpose in announced:
                purpose = public_purpose(purpose)
                if purpose:
                    row = {"when":at, "kind":"activity", "text":label+" · 等待执行回报",
                           "purpose":purpose, "purposeSource":"step"}
                    call.announced.append((channel, row))
                    self.events.append(row)
            if len(call.announced)==1 and call.expected=={call.announced[0][0]}:
                return call.announced[0][1]
            return active
        if cat=="response_item" and k in ("function_call_output","custom_tool_call_output"):
            call=self.calls.get(ident)
            if not call or call.finished: return ""
            phase,call.resume=raw_outcome(p.get("output"))
            if phase!="进行中":
                for _, row in call.announced:
                    self.discard_event(row)
                call.announced.clear()
            if phase!="进行中" and call.expected and call.observed>=call.expected and phase=="已返回":
                self.remove_row(call)
                call.finished=True
                return ""
            return self.show_call(at,call,phase)
        if cat!="event_msg": return None
        if k in ("item_started","item_completed"):
            ident=item.get("id") or ident
            completed=k=="item_completed"
        elif k in ("exec_command_begin","exec_command_end","patch_apply_begin","patch_apply_end","mcp_tool_call_begin","mcp_tool_call_end"):
            kind={"exec":"CommandExecution","patch":"FileChange","mcp":"McpToolCall"}[k.split("_",1)[0]]
            invocation=p.get("invocation") or {}
            item={**p,**(invocation if isinstance(invocation,dict) else {}),"type":kind}
            completed=k.endswith("_end")
            if isinstance(p.get("success"),bool): item["status"]="success" if p["success"] else "failed"
            result=p.get("result")
            if isinstance(result,dict) and "Err" in result: item["status"]="failed"
            if isinstance(result,dict) and isinstance(result.get("Ok"),dict): item["result"]=result["Ok"]
        else: return None
        label=item_summary(item)
        if not label: return None
        call=self.calls.get(ident)
        new=call is None
        if not call:
            call=self.new_call(label, at)
            self.remember(ident,call)
        if call.native_done and not completed: return ""
        channel=short_tool(item.get("tool") or item.get("name")) or norm(item.get("type"))
        step_purpose = public_purpose(item_purpose(item))
        # Native commands in code-mode batches have independent IDs. Only suppress
        # an envelope if its unambiguous, expected activities actually arrived.
        owners={id(v):v for v in self.calls.values() if not v.finished and channel in v.expected and v is not call}
        parent_id=item.get("parent_call_id") or p.get("parent_call_id")
        owner=self.calls.get(parent_id) if isinstance(parent_id,str) else None
        if not parent_id and len(owners)==1: owner=next(iter(owners.values()))
        if owner and owner is not call:
            owner.observed.add(channel)
            for index, (expected, row) in enumerate(owner.announced):
                if expected==channel and step_purpose and row["purpose"]==step_purpose:
                    self.discard_event(row)
                    del owner.announced[index]
                    break
            if new and owner.purpose and owner.purpose_source=="step":
                call.annotate(owner.purpose,"batch")
        if channel=="update_running_summary":
            call.annotate(self.update_goal(call.started_at,item.get("arguments")),"objective")
        call.annotate(step_purpose,"step")
        if label not in ("运行终端命令","修改文件","调用未命名工具") or not call.label:
            call.label=label
        phase=outcome(item,completed)
        if norm(item.get("type"))=="filechange":
            self.value.track_changes(item.get("changes"),at,phase)
        call.native_done=completed and phase!="进行中"
        return self.show_call(at,call,phase)

    def record(self, when, kind, text):
        if not text:
            return
        if self.events:
            last = self.events[-1]
            if last["kind"] == kind and last["text"] == text and 0 <= when - last["when"] <= 2000:
                return
        self.events.append({"when": when, "kind": kind, "text": text})

    def read(self,path):
        try:
            with path.open("rb") as stream:
                info=os.fstat(stream.fileno())
                identity=(str(path),info.st_ino)
                if self.identity!=identity or info.st_size<self.offset:
                    self.offset,self.identity,self.value=0,identity,Activity()
                    self.events.clear()
                    self.deliveries.clear()
                    self.calls.clear()
                    self.goal,self.goal_at="",0
                start=max(self.offset,info.st_size-WINDOW)
                if start>self.offset:
                    self.calls.clear()
                    self.events.clear()
                    self.deliveries.clear()
                    self.value=Activity()
                    self.goal,self.goal_at="",0
                if start>=info.st_size: return self.value
                stream.seek(start)
                buf=stream.read(WINDOW)
                end=buf.rfind(b"\n")+1
                if not end: return self.value
                lines=buf[:end].splitlines()
                for line in (lines[1:] if start>self.offset else lines):
                    if line[:1]!=b"{": continue
                    try: rec=json.loads(line)
                    except (ValueError,UnicodeError): continue
                    if isinstance(rec,dict): self.project(rec)
                if not self.value.task and start > self.offset:
                    self.value.task = earlier_task(stream, start + len(lines[0]) + 1)
                self.offset=start+end
        except OSError: pass
        return self.value

    def project(self,rec):
        p=rec.get("payload")
        if not isinstance(p,dict): return
        at=stamp(rec.get("timestamp"))
        if not at: return
        cat,k=rec.get("type"),p.get("type")
        q=self.value
        # Public envelope only. Never read the body, decode ciphertext, or
        # count the sender's outgoing call as receipt by the parent.
        if cat=="response_item" and k=="agent_message" and p.get("channel") in (None,"commentary","final"):
            a,b=p.get("author"),p.get("recipient")
            if (p.get("content") and isinstance(a,str) and isinstance(b,str) and len(a)<=480
                    and len(b)<=480 and a.rpartition("/")[0]==b):
                self.deliveries.append((at,a,b))
            return
        if cat=="event_msg" and k in ("task_started","turn_started"):
            if p.get("turn_id") and q.turn==p["turn_id"] and q.started:
                return
            if q.turn != p.get("turn_id") or not self.events:
                self.events.clear()
                self.deliveries.clear()
                self.calls.clear()
                self.goal,self.goal_at="",0
                self.record(at, "state", "开始处理")
            self.value=Activity("running",at,"分析请求",task=q.task,turn=p.get("turn_id",""),started=at)
            return
        if p.get("turn_id") and q.turn and p["turn_id"]!=q.turn: return
        if cat=="event_msg" and k in ("task_complete","turn_complete","turn_completed","turn_aborted","turn_failed","task_failed"):
            if at<q.when: return
            if q.turn and p.get("turn_id") not in (None,q.turn): return
            state="stopped" if k=="turn_aborted" else ("error" if "failed" in k else "done")
            q.state,q.when,q.activity=state,at,WORDS[state]
            q.purpose,q.purpose_source="",""
            self.record(at, "state", WORDS[state])
            return
        item=p.get("item") or {}
        if not isinstance(item,dict): return
        kind=norm(item.get("type"))
        if cat=="response_item" and k=="message" and p.get("role")=="user":
            q.task=content_text(p.get("content")) or q.task
        if cat=="event_msg" and k=="user_message": q.task=clip(p.get("message")) or q.task
        if cat=="event_msg" and kind=="usermessage": q.task=content_text(item.get("content")) or q.task
        if q.state in ("done","stopped","error"): return
        operation=self.project_call(at,cat,k,p,item)
        if operation is not None:
            if operation and at>=q.when:
                q.state="waiting" if operation["text"]=="等待你的输入 · 进行中" else "running"
                q.when,q.activity=at,operation["text"]
                q.purpose,q.purpose_source=operation.get("purpose",""),operation.get("purposeSource","")
            return
        if at<q.when: return
        activity=""
        progress=""
        if cat=="event_msg" and k in ("item_started","item_completed"):
            activity=item_label(kind)
            if kind=="agentmessage" and (p.get("channel") in ("analysis","summary") or item.get("channel") in ("analysis","summary")):
                return
            if kind=="agentmessage" and item.get("phase")=="commentary":
                q.note=content_text(item.get("content")) or q.note
            if kind=="agentmessage" and item.get("phase") in ("commentary","final_answer"):
                progress=clip(item.get("text"), 1600) or content_text(item.get("content"), 1600)
        if cat=="event_msg" and k=="agent_message" and p.get("phase") in ("commentary","final_answer") and p.get("channel") in (None,"commentary","final"):
            progress=clip(p.get("message"), 1600)
            if p.get("phase")=="commentary" and progress:
                q.note=clip(progress)
        if cat=="response_item":
            if k=="reasoning": activity="分析请求"
            elif k=="message" and p.get("role")=="assistant":
                if p.get("channel") not in (None,"commentary","final"): return
                activity="回复中"
                if p.get("phase")=="commentary": q.note=content_text(p.get("content")) or q.note
                if p.get("phase") in ("commentary","final_answer") and p.get("channel") != "analysis":
                    progress=content_text(p.get("content"), 1600)
        if progress:
            if (item.get("phase") if kind=="agentmessage" else p.get("phase"))=="final_answer":
                q.final=clip(progress,420)
            self.record(at, "message", progress)
            q.when=at
        elif activity and activity not in ("分析请求", "回复中"):
            self.record(at, "activity", activity)
        if activity:
            q.state,q.when,q.activity=("waiting" if activity=="等待你的输入" else "running"),at,activity
            q.purpose,q.purpose_source=self.goal,("objective" if self.goal else "")
