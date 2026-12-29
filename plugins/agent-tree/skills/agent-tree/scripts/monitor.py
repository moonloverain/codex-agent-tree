"""Build a read-only view of one Codex agent family on this computer."""
import json
import ntpath
import posixpath
import re
import os
import sqlite3
import time
from collections import OrderedDict, deque
from contextlib import closing
from pathlib import Path
from uuid import UUID
from activity import Activity, Tail, WINDOW, WORDS, clip, item_label, norm, public_purpose, stamp
from actions import item_purpose, item_summary, leaf, outcome, progress_goal
from direct import Links, child_slug

MAX_NODES = 256
STATES = {"started":"running","running":"running","inprogress":"running","completed":"done","complete":"done",
          "done":"done","failed":"error","errored":"error","error":"error","aborted":"stopped",
          "interrupted":"stopped","cancelled":"stopped","canceled":"stopped","waitingforinput":"waiting"}

def connect(path):
    conn=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=1.2)
    conn.row_factory=sqlite3.Row
    conn.execute("pragma query_only=1")
    return conn

def stored_actions(db, ident, turn, limit, *, activity=None):
    # Project small, typed fields in SQLite. stdout, diffs, tool results and
    # reasoning bodies can be large and are never copied into the feed.
    rows=list(db.execute("""
        select item_type,created_at_ms,completed_at_ms,rollout_ordinal,
          substr(json_extract(item_json,'$.command'),1,8192) as command,
          json_extract(item_json,'$.commandActions[0].type') as action_type,
          json_extract(item_json,'$.commandActions[0].path') as action_path,
          json_extract(item_json,'$.commandActions[0].name') as action_name,
          substr(json_extract(item_json,'$.commandActions[0].query'),1,64) as action_query,
          json_extract(item_json,'$.path') as path,
          json_extract(item_json,'$.tool') as tool, json_extract(item_json,'$.status') as status,
          json_extract(item_json,'$.exitCode') as exit_code, json_extract(item_json,'$.result.isError') as failed,
          json_type(item_json,'$.error') not in ('null') as has_error,
          substr(json_extract(item_json,'$.arguments.title'),1,100) as title,
          substr(json_extract(item_json,'$.arguments.justification'),1,400) as justification,
          case when json_extract(item_json,'$.tool')='js' then substr(json_extract(item_json,'$.arguments.code'),1,1024) end as code,
          case when item_type='fileChange' then (
            select json_group_array(json_object('path',json_extract(value,'$.path'),
                        'kind',coalesce(json_extract(value,'$.kind.type'),json_extract(value,'$.kind')),
                        'movePath',coalesce(json_extract(value,'$.kind.movePath'),json_extract(value,'$.kind.move_path'))))
            from (select value from json_each(item_json,'$.changes') limit 3)) end as changes
        from (select item_type,item_json,created_at_ms,completed_at_ms,rollout_ordinal
              from thread_items where thread_id=? and turn_id=? order by rollout_ordinal desc limit ?)
        where item_type in ('commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall',
                            'imageView','imageGeneration','webSearch','plan')
        order by rollout_ordinal desc""",(ident,turn,limit)))
    events = []
    missing = []
    for row in rows:
        item=dict(row)
        item["type"]=row["item_type"]
        item["error"]=row["has_error"] or row["failed"]
        item["arguments"]={"title":row["title"],"path":row["path"],"code":row["code"],"justification":row["justification"]}
        if row["changes"]: item["changes"]=json.loads(row["changes"])
        if row["action_type"]: item["commandActions"]=[{"type":row["action_type"],"name":row["action_name"],"path":row["action_path"],"query":row["action_query"]}]
        label=item_summary(item)
        when=stamp(row["completed_at_ms"] or row["created_at_ms"])
        if label and when:
            phase=outcome(item,row["completed_at_ms"] is not None or norm(row["status"]) in ("completed","failed","declined","interrupted"))
            if activity and row["item_type"]=="fileChange":
                activity.track_changes(item.get("changes"),when,phase)
            event={"when":when,"kind":"activity","text":f"{label} · {phase}"}
            purpose=public_purpose(item_purpose(item))
            if purpose:
                event.update(purpose=purpose,purposeSource="step")
            else:
                start=stamp(row["created_at_ms"] or row["completed_at_ms"])
                missing.append((row["rollout_ordinal"], start, event))
            events.append(event)
    if missing:
        # A stage can precede the feed window. Walk this turn's indexed items
        # newest first and stop once every visible action has its stage.
        stages = db.execute("""
            select rollout_ordinal, coalesce(created_at_ms,completed_at_ms) as started,
                   substr(json_extract(item_json,'$.arguments.labels'),1,4096) as labels
            from thread_items
            where thread_id=? and turn_id=? and rollout_ordinal<=?
              and item_type in ('mcpToolCall','dynamicToolCall')
              and json_type(item_json,'$.arguments.labels')='array'
              and (json_extract(item_json,'$.tool')='update_running_summary'
                or json_extract(item_json,'$.tool') glob '*__update_running_summary'
                or json_extract(item_json,'$.tool') glob '*.update_running_summary')
            order by rollout_ordinal desc""", (ident, turn, missing[0][0]))
        for stage in stages:
            try:
                labels = json.loads(stage["labels"])
            except (ValueError, TypeError):
                continue
            goal = public_purpose(progress_goal({"labels": labels}))
            if not goal:
                continue
            started = stamp(stage["started"])
            for ordinal, when, event in missing:
                if stage["rollout_ordinal"] <= ordinal and 0 < started <= when:
                    event.update(purpose=goal, purposeSource="objective")
            missing = [entry for entry in missing if "purpose" not in entry[2]]
            if not missing:
                break
    yield from events


def disk_activity(db,ident,live=None):
    if db is None: return Activity()
    turn=db.execute("""select turn_id,status,started_at,completed_at from thread_turns
                       where thread_id=? order by rollout_ordinal desc limit 1""",(ident,)).fetchone()
    if not turn: return Activity()
    state=STATES.get(norm(turn["status"]),"unknown")
    result=Activity(state,stamp(turn["completed_at"] or turn["started_at"]),WORDS[state],turn=turn["turn_id"],
                    started=stamp(turn["started_at"]))
    # On live polls the JSONL reader normally already has the typed actions.
    items=db.execute("""select item_type,created_at_ms,completed_at_ms,
                      json_extract(item_json,'$.phase') as phase,
                      case when item_type='userMessage' then substr(json_extract(item_json,'$.content[0].text'),1,600)
                           when item_type='agentMessage' and json_extract(item_json,'$.phase') in ('commentary','final_answer')
                             and coalesce(json_extract(item_json,'$.channel'),'final') in ('commentary','final')
                           then substr(json_extract(item_json,'$.text'),1,600) end as visible_text
                      from thread_items where thread_id=? and turn_id=? order by rollout_ordinal desc limit 32""",
                     (ident,turn["turn_id"]))
    latest_kind=""
    for i,item in enumerate(items):
        kind=item["item_type"]
        if i==0:
            latest_kind=kind
            result.when=max(result.when,stamp(item["completed_at_ms"] or item["created_at_ms"]))
            if state=="running": result.activity=item_label(kind) or result.activity
        if kind=="userMessage" and not result.task: result.task=clip(item["visible_text"])
        if kind=="agentMessage" and item["phase"]=="final_answer":
            result.final=result.final or clip(item["visible_text"],420)
        elif kind=="agentMessage" and not result.note: result.note=clip(item["visible_text"])
    has_live=live is not None and live.turn==result.turn
    if live is None or (result.when>live.when and (not has_live or item_label(latest_kind))):
        result.recent=list(stored_actions(db,ident,result.turn,1 if has_live else 32,activity=result))
        if result.recent and state=="running" and result.recent[0]["when"]==result.when:
            result.activity=result.recent[0]["text"]
            result.purpose=result.recent[0].get("purpose","")
            result.purpose_source=result.recent[0].get("purposeSource","")
    return result

def db_file(base,stem):
    matches=[p for p in base.glob(stem+"_*.sqlite") if p.stem.rsplit("_",1)[-1].isdigit()]
    return max(matches,key=lambda p:int(p.stem.rsplit("_",1)[1]),default=None)

def packed_tail(path, ident, cached):
    """Read a compacted log once per file revision when the history DB has no turn."""
    from transcript import log_stream
    tail=Tail()
    try:
        info=path.stat()
        signature=(str(path),info.st_ino,info.st_mtime_ns,info.st_size,ident)
        if cached.identity==signature:
            return cached
        tail.identity=signature
        # Stream in memory, retaining only the same bounded tail as live logs.
        # Never make a decompressed file or follow a different session's header.
        with log_stream(path) as stream:
            head=stream.readline(WINDOW+1)
            if len(head)>WINDOW:
                return tail
            record=json.loads(head)
            if (not isinstance(record,dict) or record.get("type")!="session_meta"
                    or not isinstance(record.get("payload"),dict)
                    or record["payload"].get("id")!=ident):
                return tail
            buf=bytearray()
            total=0
            while block:=stream.read(256*1024):
                total+=len(block)
                if total>16*1024*1024:
                    return tail
                buf.extend(block)
                if len(buf)>WINDOW:
                    del buf[:-WINDOW]
        lines=buf.splitlines()
        for line in (lines[1:] if total>WINDOW else lines):
            try: entry=json.loads(line)
            except (ValueError,UnicodeError): continue
            if isinstance(entry,dict): tail.project(entry)
    except (OSError,EOFError,ValueError,UnicodeError):
        pass
    return tail

def edit_key(path,cwd):
    """Compare paths lexically. Do not touch user files, resolve links or send full paths."""
    def clean(s):
        return s.removeprefix("\\\\?\\") if isinstance(s,str) else ""
    path,cwd=clean(path),clean(cwd)
    if not path or any(c in path for c in "\r\n\0*$?<>|") or path.startswith(("\\\\","//","~")):
        return None
    win=r"^[a-zA-Z]:[\\/]"
    if re.match(win,path):
        return ntpath.normcase(ntpath.normpath(path))
    if path.startswith("/"):
        return posixpath.normpath(path)
    if ntpath.splitdrive(path)[0] or path.startswith("\\"):
        return None
    if re.match(win,cwd):
        return ntpath.normcase(ntpath.normpath(ntpath.join(cwd,path)))
    if cwd.startswith("/") and not cwd.startswith("//"):
        return posixpath.normpath(posixpath.join(cwd,path))


class Monitor:
    def __init__(self,ident,home=None,dbhome=None):
        self.focus=str(UUID(ident))
        self.home=Path(home or os.environ.get("CODEX_HOME") or Path.home()/".codex").resolve()
        self.dbhome=Path(dbhome or os.environ.get("CODEX_SQLITE_HOME") or self.home)
        self.tails={}
        self.turns={}
        self.transcripts = OrderedDict()
        self.state_path=db_file(self.dbhome,"state")
        self.history_path=db_file(self.dbhome,"thread_history")
        if not self.state_path: raise ValueError("找不到本机 Codex 会话索引。")

    def family(self,db):
        links=Links(db)
        cwd="cwd" if any(r[1]=="cwd" for r in db.execute("pragma table_info(threads)")) else "null as cwd"
        root=self.focus
        ancestors=set()
        while root not in ancestors and len(ancestors)<MAX_NODES:
            ancestors.add(root)
            parents=links.parents(root)
            if not parents or not parents[0]: break
            root=parents[0]
        queue=deque([(root,None,None,0)])
        seen=set()
        tree_paths={}
        while queue and len(seen)<MAX_NODES:
            ident,parent,edge,depth=queue.popleft()
            if ident in seen: continue
            seen.add(ident)
            row=db.execute(f"""select id,rollout_path,name,title,agent_path,agent_nickname,agent_role,first_user_message,archived,{cwd}
                              from threads where id=?""",(ident,)).fetchone()
            if not row and not parent: raise ValueError("本机索引中还没有这条聊天。")
            info=dict(row) if row else {}
            task=links.link(ident) if parent else None
            if task and task[0]==parent:
                info["independent"]=True
                info["start_request"]=task[1]
                info["agent_path"]=tree_paths.get(parent,"")+"/"+child_slug(task[1])
            tree_paths[ident]=info.get("agent_path") or ("/root" if not parent else "")
            yield ident,parent,edge,depth,info
            children=list(db.execute("""select child_thread_id,status from thread_spawn_edges where parent_thread_id=?
                                   order by child_thread_id limit ?""",(ident,MAX_NODES+1)))
            children.extend(links.children(ident,MAX_NODES+1))
            queue.extend((c[0],ident,c[1],depth+1) for c in children)

    def log_path(self,path, *, packed=False):
        if not path: return None
        # The Windows app stores absolute local paths with and without the extended-length prefix.
        if str(path).startswith("\\\\?\\") and len(path)>6 and path[5]==":": path=path[4:]
        p=Path(path).resolve()
        allowed = p.suffix.lower()==".jsonl" or (packed and p.name.lower().endswith(".jsonl.zst"))
        if allowed and any(p.is_relative_to(self.home/n) for n in ("sessions","archived_sessions")): return p
        return None

    def recording_path(self,raw):
        path=self.log_path(raw,packed=True)
        if path and path.is_file(): return path
        if path and path.suffix==".jsonl":
            path=self.log_path(str(path)+".zst",packed=True)
            if path and path.is_file(): return path
        return None

    def conversation(self, agent_id, before=None, after=None, epoch=None, *, sidebar=False):
        from transcript import Transcript
        agent_id = str(UUID(str(agent_id)))
        if (before is not None and after is not None) or any(
                type(v) is not int or v < 0 for v in (before, after) if v is not None):
            raise ValueError("消息页位置无效。")
        if epoch is not None and (not isinstance(epoch, str) or len(epoch) != 32):
            raise ValueError("消息页标识无效。")
        family = {}
        selected_parent = None
        with closing(connect(self.state_path)) as db:
            for ident, parent, _, _, info in self.family(db):
                family[ident] = info
                if ident == agent_id:
                    selected_parent = parent
                    if not sidebar:
                        break
        parent = selected_parent
        row = family.get(agent_id)
        if row is None:
            raise ValueError("该代理不属于当前聊天的任务树。")
        def result(page):
            if sidebar:
                page["agentCount"] = len(family)
                if row.get("independent"):
                    from supervision import annotate
                    # Refresh delivery metadata for the open child without
                    # reading every sibling or fetching another chat.
                    page["review"]=None
                    node=dict(id=agent_id,parent=parent,independent=True,startRequest=row.get("start_request"))
                    try:
                        if self.history_path:
                            with closing(connect(self.history_path)) as db:
                                latest=db.execute("select turn_id from thread_turns where thread_id=? order by rollout_ordinal desc limit 1",(agent_id,)).fetchone()
                            if latest: self.turns[agent_id]=latest[0]
                        annotate(self,{"nodes":[node]})
                        page["review"]=node.get("review")
                    except (OSError,sqlite3.Error,ValueError):
                        pass
            return page
        history = self.transcripts.get(agent_id)
        if history is None:
            history = self.transcripts[agent_id] = Transcript(agent_id, row.get("agent_path") or ("/root" if not parent else None))
            if len(self.transcripts) > 4:
                self.transcripts.popitem(last=False)
        self.transcripts.move_to_end(agent_id)
        path = self.recording_path(row.get("rollout_path"))
        if path:
            try:
                history.read_log(path)
                if sidebar and row.get("independent") and history.guidance:
                    from supervision import projected_guides
                    from uuid import uuid4
                    try:
                        replacements=projected_guides(self,history,parent,row.get("start_request"))
                    except (OSError,ValueError,sqlite3.Error):
                        replacements={}
                    if set(replacements)!=history.verified_guides:
                        history.verified_guides=set(replacements)
                        history.epoch=uuid4().hex
                    return result(history.page(before,after,epoch,replacements=replacements))
                if sidebar and history.receipts and parent and parent in family and not row.get("independent"):
                    from delegations import SentView
                    if history.sent_view is None:
                        history.sent_view = SentView()
                    parent_row = family[parent]
                    parent_path = parent_row.get("agent_path") or "/root"
                    sender_log = self.log_path(parent_row.get("rollout_path"), packed=True)
                    return result(history.sent_view.page(history, self.home, parent, parent_path, sender_log,
                                                         before, after, epoch))
                if history.messages or not self.history_path:
                    return result(history.page(before, after, epoch))
            except (OSError, EOFError):
                if not self.history_path:
                    raise
        if self.history_path:
            with closing(connect(self.history_path)) as db:
                history.read_database(db)
        return result(history.page(before, after, epoch))

    def build(self, event_agent_id=None):
        from controls import route_map
        with closing(connect(self.state_path)) as db:
            rows=list(self.family(db))
        routes=route_map(rows,self.focus)
        route_ids={value:key for key,value in routes.items()}
        incoming={}
        # A disappearing agent returns the UI to the current family's combined feed.
        if event_agent_id is not None and not any(row[0] == event_agent_id for row in rows):
            event_agent_id = None
        hist=None
        if self.history_path:
            try: hist=connect(self.history_path)
            except sqlite3.Error: pass
        nodes=[]
        events=[]
        edits={}
        now_ms=int(time.time()*1000)
        self.turns={}
        try:
            for ident,parent,edge,depth,row in rows:
                path=self.recording_path(row.get("rollout_path"))
                tail=self.tails.setdefault(ident,Tail())
                packed=path and path.suffix==".zst"
                live=tail.read(path) if path and not packed else Activity()
                try: durable=disk_activity(hist,ident,live if path and not packed and tail.events else None)
                except sqlite3.Error: durable=Activity()
                if packed and not durable.when:
                    tail=self.tails[ident]=packed_tail(path,ident,tail)
                    live=tail.value
                elif not path or packed:
                    # An absent or DB-only recording must not retain an old file's events.
                    if tail.identity is not None: tail=self.tails[ident]=Tail()
                for at,author,to in tail.deliveries:
                    child_id=route_ids.get(author)
                    if child_id and routes.get(ident)==to:
                        incoming[child_id]=max(at,incoming.get(child_id,0))
                q=durable if durable.when>live.when else live
                same_turn=bool(live.turn and live.turn==durable.turn)
                self.turns[ident]=q.turn
                started=q.started or (live.started if same_turn else 0)
                state=q.state
                agent_name=(row.get("agent_path") or "").rstrip("/").split("/")[-1]
                label=clip(row.get("name")) or clip(row.get("title")) or clip(agent_name,72) or clip(row.get("agent_nickname"),72)
                task=q.task or (durable.task if live.turn and live.turn==durable.turn else "")
                if row.get("independent") and task.startswith("【任务树 · 直属上级纠偏】"):
                    task=clip(row.get("first_user_message"))
                if not task and (parent or state not in ("running", "quiet", "waiting")):
                    task=clip(row.get("first_user_message"))
                activity=q.activity or WORDS[state]
                if state=="running" and q.when and time.time()*1000-q.when>300000:
                    state="quiet"
                if edge=="closed" and state in ("running","unknown","quiet"):
                    state,activity="stopped","代理已关闭"
                if event_agent_id is None or event_agent_id == ident:
                    if tail.events and (q is live or (q.turn and q.turn == live.turn)):
                        events.extend({"agent":ident, **event} for event in tail.events)
                        if q is durable and q.recent and q.recent[0]["when"]>live.when and not any(
                                event["text"]==q.recent[0]["text"] and event["when"]==q.recent[0]["when"] for event in tail.events):
                            events.append({"agent":ident, **q.recent[0]})
                    elif q.recent:
                        events.extend({"agent":ident, **event} for event in q.recent)
                        if state in ("done","error","stopped") and q.when:
                            events.append({"agent":ident,"when":q.when,"kind":"state","text":activity})
                    elif q.when:
                        events.append({"agent":ident, "when":q.when, "kind":"state", "text":activity})
                node=dict(id=ident,parent=parent,depth=depth,route=routes.get(ident),label=label or ("子代理" if parent else "当前聊天"),
                                  role=clip(row.get("agent_role"),42),task=task,state=state,activity=activity,
                                  note=q.note,updated=q.when)
                if started and started<=q.when:
                    node["started"]=started
                changes={**live.changes,**durable.changes} if same_turn and q is durable else q.changes
                if state=="done":
                    answer=q.final or (live.final if same_turn else "")
                    if answer: node["result"]=answer
                    files=list(dict.fromkeys(leaf(path) for path,(_,phase) in changes.items() if phase in ("成功","已完成")))
                    if files: node["files"]=files[:8]
                if state=="running":
                    for edited,(at,phase) in changes.items():
                        if not 0<=now_ms-at<120000: continue
                        key=edit_key(edited,row.get("cwd"))
                        if key: edits.setdefault(key,{})[ident]=leaf(edited)
                if row.get("independent"):
                    node["independent"]=True
                    node["startRequest"]=row["start_request"]
                    if not q.when and state=="unknown":
                        node["activity"]="尚未收到执行记录"
                if q.purpose and state in ("running","waiting","quiet"):
                    node.update(purpose=q.purpose,purposeSource=q.purpose_source)
                if not q.when and not tail.events and row.get("rollout_path") and (not path or packed):
                    node["historyUnavailable"]=True
                nodes.append(node)
        finally:
            if hist: hist.close()
        overlaps=[]
        for group in edits.values():
            if len(group)>1:
                overlaps.append(dict(file=next(iter(group.values())),agents=list(group)))
        indexed={n["id"]:n for n in nodes}
        for node in nodes:
            received=incoming.get(node["id"])
            parent=indexed.get(node["parent"])
            if not received or not parent:
                continue
            # A receipt belongs to this pair only until either agent starts a new turn.
            if any((self.turns.get(peer["id"]) and not peer.get("started")) or
                   received<peer.get("started",0) for peer in (node,parent)):
                continue
            node["reportedAt"]=received
            if event_agent_id in (None,node["id"],node["parent"]):
                events.append(dict(when=received,agent=event_agent_id or node["id"],kind="receipt",
                    text="直属上级已收到消息" if event_agent_id!=node["parent"] else "收到子代理消息 · "+node["label"]))
        events.sort(key=lambda event: event["when"], reverse=True)
        return dict(root=rows[0][0], focus=self.focus, nodes=nodes, events=events[:40],overlaps=overlaps[:16],
                    eventAgent=event_agent_id, limitReached=len(nodes)>=MAX_NODES)
