"""User-initiated independent tasks and explicitly confirmed native collaboration."""
from collections import OrderedDict
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time
from uuid import UUID,uuid4

from delegations import public_message
from direct import Links, Tasks, child_slug
from excerpts import Excerpts
from monitor import MAX_NODES,connect

PATH = re.compile(r"/root(?:/[a-z0-9_]{1,96})*")
MODES = ("spawn", "direct", "report")
MAX_TEXT = 4000
WINDOW = 300
LIMIT = 64


def uuid_text(s):
    if not isinstance(s, str) or len(s)!=36 or str(UUID(s))!=s:
        raise ValueError("需要有效的聊天标识。")
    return s


def route_map(rows,focus):
    """Expose only canonical paths backed by each direct, unambiguous edge."""
    by_path={}
    paths={}
    for ident,parent,status,depth,info in rows:
        path=info.get("agent_path") or ("/root" if not parent else "")
        if not info.get("id") or info.get("archived") or status=="closed":
            continue
        if not isinstance(path,str) or not PATH.fullmatch(path) or len(path)>480:
            continue
        if (not parent and path!="/root") or (parent and (
                status!="open" or parent not in paths or paths[parent]!=path.rpartition("/")[0])):
            continue
        if path.count("/")!=depth+1:
            continue
        paths[ident]=path
        by_path.setdefault(path,[]).append(ident)
    safe={}
    for ident,parent,_,_,_ in rows:
        if ident in paths and len(by_path[paths[ident]])==1 and (not parent or parent in safe):
            safe[ident]=paths[ident]
    base=safe.get(focus)
    if not base:
        return {}
    return {i:path for i,path in safe.items() if path==base or path.startswith(base+"/")}


def validate_task(data):
    if not isinstance(data,dict) or data.get("operation") not in MODES:
        raise ValueError("请选择任务操作。")
    name=data.get("title","")
    message=data.get("message")
    if not isinstance(name,str) or len(name)>36 or re.search(r"[\x00-\x1f\x7f<>]",name):
        raise ValueError("名称请控制在 36 个字以内。")
    if name and data["operation"]!="spawn":
        raise ValueError("只有新子代理可以填写名称。")
    if not isinstance(message,str) or not 0<len(message.strip())<=MAX_TEXT or len(message)>MAX_TEXT:
        raise ValueError("请填写 1 到 4000 个字的指令。")
    if public_message(message)!=message or (name.strip() and public_message(name)!=name):
        raise ValueError("请移除密钥、凭据或内部控制内容后再发送。")
    if any(ch in name+message for ch in "\u202a\u202b\u202d\u202e\u2066\u2067\u2068\u2069"):
        raise ValueError("请移除隐藏的文字方向字符。")
    return name.strip(),message.strip()


def make_plan(monitor,data,excerpts=None):
    name,task=validate_task(data)
    focus=uuid_text(data.get("focus"))
    selected=uuid_text(data.get("agent_id"))
    request=uuid_text(data.get("request_id"))
    if focus!=monitor.focus:
        raise ValueError("已切换聊天，请重新选择代理。")
    with closing(connect(monitor.state_path)) as db:
        rows=list(monitor.family(db))
        paths=route_map(rows,focus)
        if selected not in paths:
            raise ValueError("这个代理已关闭、已归档或不在当前分支。请重新选择。")
        # Do not dispatch when there is conflicting parentage in the local index.
        path=paths[selected]
        links=Links(db)
        parent,info=next((r[1],r[4]) for r in rows if r[0]==selected)
        p=selected
        while p:
            expected=next(r[1] for r in rows if r[0]==p)
            found=links.parents(p)
            if found!=([expected] if expected else []):
                raise ValueError("上级关系有变化，请刷新任务树。")
            p=expected
    independent=bool(info.get("independent"))
    operation=data["operation"]
    initial="initial_request" in data
    if initial:
        if (operation!="direct" or not independent or parent not in paths or
            uuid_text(data["initial_request"])!=info.get("start_request") or info.get("first_user_message")):
            raise ValueError("这张卡片的归属或执行状态已变化，请刷新任务树。")
        from direct import check_idle
        check_idle(monitor,selected,require_empty=True)
    if type(data.get("supervise",False)) is not bool or (not initial and operation!="spawn" and any(k in data for k in ("supervise","reference","background"))):
        raise ValueError("只有首次启动子代理时可以指定引用和上级跟进。")
    plan=dict(focus=focus,agentId=selected,requestId=request,operation=operation,
              path=path,childPath=None,parentId=parent,independent=independent,
              startRequest=info.get("start_request"),title=name,background=None)
    if operation=="spawn":
        if len(rows)>=MAX_NODES:
            raise ValueError("任务树已达到显示上限，请在原代理上追加要求。")
        child_path=path+"/"+child_slug(request)
        if len(child_path)>480:
            raise ValueError("当前分支层级太深，请选择更上一级的代理。")
        if any(r[4].get("agent_path")==child_path or r[4].get("start_request")==request for r in rows):
            raise ValueError("这次任务已有子代理，请打开它继续下达指令。")
        plan["childPath"]=child_path
    if operation=="spawn" or initial:
        # An old, empty card has its own destination. Its context is selected
        # from its verified parent exactly as when adding a new child.
        source=data
        if initial:
            plan["initial"]=True
            source=dict(data,agent_id=parent,operation="spawn")
        if "reference" in data:
            if excerpts is None or not data["reference"]:
                raise ValueError("请重新选择引用。")
            plan["reference"]=excerpts.resolve(monitor,source)
        if "background" in data:
            if excerpts is None:
                raise ValueError("请先读取相关背景。")
            plan["background"]=excerpts.resolve_background(monitor,source)
        plan.update(delivery="independent",prompt=task,supervise=data.get("supervise",False))
        return plan
    if independent:
        if operation=="direct":
            return dict(plan,delivery="independent",prompt=task)
        if not parent or parent not in paths:
            raise ValueError("请从上级所在的任务树中提交汇报。")
        return dict(plan,delivery="parentQueue",prompt=f"【任务树 · 用户提交的子任务汇报 {selected[-6:]}】\n"+task)
    prefix="【代理任务树】"
    if selected!=focus:
        prefix+=f"请核对 {path}（线程 {selected}），用 followup_task 转交本人。若不在线或身份不符，请告知我，不要改派。\n"
    if operation=="report":
        if not parent:
            raise ValueError("主代理没有上级。")
        up=path.rpartition("/")[0]
        instruction=(f"请由 {path} 亲自用 send_message 向直属上级 {up} 发送下面的进度或问题，"
                     "需要答复时请上级直接回复它。请区分已发出和已收到答复。")
    elif parent:
        up=path.rpartition("/")[0]
        instruction=(f"请由 {path} 在原任务上按下面的指令继续执行，不另建代理。"
                     f"如需协助请用 send_message 联系直属上级 {up}，完成后向它回报。")
    else:
        instruction="请在当前主对话按下面的指令继续工作。"
    return dict(plan,delivery="host",prompt=prefix+instruction+"\n"+task)


def runtime():
    """Use the installed client, never a path from a message, project or web page."""
    if os.name!="nt":
        return None
    package=Path(os.environ.get("ProgramFiles",r"C:\Program Files"))/"WindowsApps"
    local=Path(os.environ.get("LOCALAPPDATA",""))/"Programs/OpenAI/Codex/bin/codex.exe"
    candidate=os.environ.get("CODEX_APP_RUNTIME_CLI_PATH")
    options=[Path(candidate)] if candidate else []
    try:
        import ctypes
        from ctypes import wintypes
        win=ctypes.WinDLL("kernel32",use_last_error=True)
        win.OpenProcess.argtypes=(wintypes.DWORD,wintypes.BOOL,wintypes.DWORD)
        win.OpenProcess.restype=wintypes.HANDLE
        win.CloseHandle.argtypes=(wintypes.HANDLE,)
        win.QueryFullProcessImageNameW.argtypes=(wintypes.HANDLE,wintypes.DWORD,wintypes.LPWSTR,ctypes.POINTER(wintypes.DWORD))
        h=win.OpenProcess(0x1000,False,os.getppid())
        if h:
            try:
                buf=ctypes.create_unicode_buffer(32768)
                size=wintypes.DWORD(len(buf))
                if win.QueryFullProcessImageNameW(h,0,buf,ctypes.byref(size)):
                    options.append(Path(buf.value))
            finally:
                win.CloseHandle(h)
    except (OSError,AttributeError):
        pass
    options.append(local)
    for path in options:
        if not path.is_absolute() or path.name.lower()!="codex.exe" or not path.is_file():
            continue
        if path==local or (path.parent.name.lower()=="resources" and path.parents[1].name.lower()=="app"
            and path.parents[3]==package
            and re.fullmatch(r"OpenAI\.Codex_[\d.]+_[a-z0-9]+__2p2nqsd0c76g0",path.parents[2].name,re.I)):
            return path
    return None


class Unconfirmed(Exception):
    """After a queue write, a timeout cannot be treated as a rejection."""


def enqueue(cli,home,plan):
    # Only explicit reports and reviewed legacy messages use a queue.
    if plan["operation"]=="spawn" or plan["delivery"]=="independent":
        raise ValueError("独立任务不能进入上级队列。")
    recipient=plan["focus"]
    if plan["delivery"]=="parentQueue":
        if not plan["independent"] or plan["operation"]!="report":
            raise ValueError("只能向直属上级提交汇报。")
        recipient=uuid_text(plan["parentId"])
    env=os.environ.copy()
    env.pop("CODEX_THREAD_ID",None)
    flags=getattr(subprocess,"CREATE_NO_WINDOW",0)
    proc=subprocess.Popen([str(cli),"app-server","--stdio"],cwd=str(Path(__file__).resolve().parent),env=env,
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                          creationflags=flags)
    deadline=threading.Timer(12,proc.kill)
    deadline.daemon=True
    deadline.start()
    def rpc(method,args,ident=None):
        pkt=dict(jsonrpc="2.0",method=method,params=args)
        if ident is not None:
            pkt["id"]=ident
        proc.stdin.write((json.dumps(pkt,ensure_ascii=False)+"\n").encode("utf-8"))
        proc.stdin.flush()
        if ident is None:
            return
        for raw in proc.stdout:
            item=json.loads(raw)
            if item.get("id")==ident and "method" not in item:
                if item.get("error") or not isinstance(item.get("result"),dict):
                    raise ValueError("Codex 没有接受本次请求，请检查当前会话和插件状态。")
                return item["result"]
        raise OSError("No response")
    try:
        rpc("initialize",dict(clientInfo=dict(name="agent_tree",title="Agent Tree",version="1.12.1"),
                              capabilities=dict(experimentalApi=True)),1)
        rpc("initialized",{})
        params=dict(threadId=recipient,clientUserMessageId=plan["requestId"],
                    input=[dict(type="text",text=plan["prompt"],text_elements=[])])
        previous=rpc("thread/queue/list",dict(threadId=recipient,limit=100),2)
        if any(x.get("clientUserMessageId")==plan["requestId"] for x in previous.get("data",[])):
            return "queued"
        try:
            accepted=rpc("thread/queue/add",params,3).get("queuedSubmission",{})
            if accepted.get("clientUserMessageId")!=plan["requestId"]:
                raise Unconfirmed()
            return "queued"
        except (OSError,EOFError,json.JSONDecodeError,AttributeError) as error:
            raise Unconfirmed() from error
    finally:
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)
        finally:
            deadline.cancel()
            proc.stdout.close()


def plan_digest(plan):
    return sha256(json.dumps(plan,sort_keys=True,ensure_ascii=False).encode()).digest()


class Commands:
    """The host supplies focus. A one-use preview is scoped to this server and chat."""
    def __init__(self):
        self.previews=OrderedDict()
        self.recent=OrderedDict()
        self.cli=runtime()
        self.tasks=Tasks()
        self.excerpts=Excerpts()

    def collect(self):
        now=time.monotonic()
        for cache in (self.previews,self.recent):
            while cache and (len(cache)>LIMIT or next(iter(cache.values()))[0]+WINDOW<now):
                cache.popitem(last=False)

    def prepare(self,monitor,data):
        self.collect()
        plan=make_plan(monitor,data,self.excerpts)
        if plan["delivery"]!="host" and not self.cli:
            raise ValueError("未找到本机 Codex 运行程序，没有向上级发送消息。")
        if (monitor.focus,plan["requestId"]) in self.recent:
            raise ValueError("本次操作已经提交，请先检查任务树和队列。")
        ticket=uuid4().hex
        # Retain only an expiring digest. Unsent text stays in the sidebar.
        self.previews[ticket]=(time.monotonic(),monitor.focus,plan["requestId"],
                               plan_digest(plan))
        return dict(plan,ticket=ticket,queueAvailable=bool(self.cli) and plan["delivery"]!="independent")

    def consume(self,monitor,data,independent):
        self.collect()
        if not self.cli:
            raise ValueError("没有找到当前 Codex 的官方队列入口。")
        ticket=data.get("ticket")
        if not isinstance(ticket,str):
            raise ValueError("请重新预览这条指令。")
        item=self.previews.pop(ticket,None)
        if not item or item[1]!=monitor.focus:
            raise ValueError("请在原聊天重新确认这条指令。")
        plan=make_plan(monitor,data,self.excerpts)
        key=(monitor.focus,plan["requestId"])
        if item[2]!=plan["requestId"] or item[3]!=plan_digest(plan) or key in self.recent:
            raise ValueError("指令已变更或重复提交，请先检查任务树。")
        if (plan["delivery"]=="independent")!=independent:
            raise ValueError("指令的发送方式不匹配，未提交。")
        self.recent[key]=(time.monotonic(),)
        return plan

    def run(self,monitor,data):
        plan=self.consume(monitor,data,True)
        def recheck():
            if make_plan(monitor,data,self.excerpts)!=plan:
                raise ValueError("任务或上级关系已经变化，请重新选择。")
        return self.tasks.submit(self.cli,monitor,plan,recheck)

    def queue(self,monitor,data):
        plan=self.consume(monitor,data,False)
        try:
            state=enqueue(self.cli,monitor.home,plan)
        except Unconfirmed:
            state="unknown"
        except (OSError,ValueError,subprocess.SubprocessError):
            raise ValueError("未能加入队列，请确认客户端已登录且支持本地队列。") from None
        return dict(status=state,requestId=plan["requestId"])
