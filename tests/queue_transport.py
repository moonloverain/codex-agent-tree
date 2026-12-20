"""Isolated local transport check. No user credentials, no real sessions or turn/start."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"plugins/agent-tree"/"skills/agent-tree/scripts"))
import controls

cli=controls.runtime()
if not cli:raise RuntimeError("Official local Codex runtime is unavailable")
base=Path(tempfile.gettempdir()).resolve()
sandbox=Path(tempfile.mkdtemp(dir=base,suffix="-codex"))
if sandbox.parent!=base or sandbox.is_symlink():raise RuntimeError("Unexpected temporary path")
for key in list(os.environ):
    if key.upper().startswith(("CODEX","OPENAI","ANTHROPIC","AZURE_OPENAI")):os.environ.pop(key)
os.environ.update(CODEX_HOME=str(sandbox),CODEX_SQLITE_HOME=str(sandbox))
os.environ.update(GIT_ALLOW_PROTOCOL="file",GIT_TERMINAL_PROMPT="0")
os.environ["CODEX_APP_RUNTIME_CLI_PATH"]=str(cli)
(sandbox/"config.toml").write_text("[features]\nplugins=false\nremote_plugin=false\napps=false\n[analytics]\nenabled=false\n",encoding="utf8")

def installed_fixture(ident):
    """Exercise the same stdio protocol the desktop uses, on an isolated fixture."""
    script=Path(__file__).resolve().parents[1]/"plugins/agent-tree"/"skills/agent-tree/scripts/chat.py"
    proc=subprocess.Popen([sys.executable,"-I","-B","-X","utf8",str(script),"serve"],
                    cwd=base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                    creationflags=subprocess.CREATE_NO_WINDOW)
    timer=threading.Timer(35,proc.kill)
    timer.daemon=True
    timer.start()
    def call(method,params,seq):
        packet=dict(jsonrpc='2.0',method=method,params=params,id=seq)
        proc.stdin.write((json.dumps(packet,ensure_ascii=False)+"\n").encode())
        proc.stdin.flush()
        result=json.loads(proc.stdout.readline())
        assert result.get("id")==seq and 'error' not in result,result.get("error",{}).get("message")
        return result["result"]
    def tool(name,args,seq):
        return call("tools/call",dict(name=name,arguments=args,_meta=dict(thread_id=ident)),seq)
    try:
        info=call("initialize",dict(protocolVersion="2025-11-25"),1)
        assert info['serverInfo']['version']=='1.12.0'
        tools=call("tools/list",{},10)["tools"]
        entry=next(t for t in tools if t["name"]=="open_agent_tree_panel")
        uri=entry["_meta"]["ui"]["resourceUri"]
        assert uri==call("resources/list",{},11)["resources"][0]["uri"]
        resources=call("resources/read",dict(uri=uri),2)
        html=resources['contents'][0]['text']
        assert 'id="assignment"' in html
        assert call("resources/read",dict(uri="ui://agent-tree/sidebar-v10.html"),12)["contents"][0]["text"]==html
        tree=tool("read_agent_tree_activity",{},3)
        assert not tree.get("isError"),tree.get("content")
        graph=tree["_meta"]["agentTree"]
        assert graph["root"]==ident and graph["controls"]["queue"]
        assert len(graph["nodes"])==1
        request=dict(request_id=str(uuid4()),operation="direct",agent_id=ident,focus=ident,
                     message="仅验证队列，不启动模型或接触任何用户文件。")
        preview=tool("prepare_agent_tree_command",request,4)
        assert not preview.get("isError"),preview.get("content")
        plan=preview['_meta']['agentCommand']
        assert not plan['childPath'] and plan['delivery']=='host'
        assert not query("thread/queue/list",dict(threadId=ident))["data"]
        request['ticket']=plan['ticket']
        response=tool("queue_agent_tree_command",request,5)
        assert response.get("_meta",{}).get("agentCommand",{}).get("status")=="queued",response.get("content")
        assert tool("queue_agent_tree_command",request,6).get("isError")
        assert len(tool("read_agent_tree_activity",{},7)["_meta"]["agentTree"]["nodes"])==1
        print("PASS MCP prepare writes nothing. Confirmed queue submission accepted, replay rejected, no phantom node.")
        return plan
    finally:
        proc.stdin.close()
        try:proc.wait(timeout=3)
        except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=3)
        timer.cancel()
        proc.stdout.close()
        proc.stderr.close()

def query(method,params):
    p=subprocess.Popen([str(cli),"app-server","--stdio"],cwd=base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                       stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
    timer=threading.Timer(12,p.kill)
    timer.daemon=True
    timer.start()
    def send(name,arguments,i=None):
        pkt=dict(jsonrpc="2.0",method=name,params=arguments)
        if i is not None:pkt["id"]=i
        p.stdin.write((json.dumps(pkt)+"\n").encode())
        p.stdin.flush()
        if i is not None:
            for line in p.stdout:
                obj=json.loads(line)
                if obj.get("id")==i and "method" not in obj:
                    if obj.get("error"):raise ValueError(obj["error"]["message"][:120])
                    return obj["result"]
            raise RuntimeError("Response missing")
    try:
        send("initialize",dict(clientInfo=dict(name="tree_fixture",title="Fixture",version="1.0"),
                               capabilities=dict(experimentalApi=True)),1)
        send("initialized",{})
        res=send(method,params,2)
        if method=='thread/start':
            # Empty test threads are not persisted until a first item exists.
            assert params['cwd']==str(sandbox) and not res["thread"].get("turns")
            send('thread/inject_items',dict(threadId=res['thread']['id'],items=[dict(type='message',role='user',
                 content=[dict(type='input_text',text='Isolated static test record, no response requested.')])]),3)
        return res
    finally:
        p.stdin.close()
        try:p.wait(timeout=4)
        except subprocess.TimeoutExpired:p.kill();p.wait(timeout=3)
        timer.cancel()
        p.stdout.close()

try:
    res=query('thread/start',dict(cwd=str(sandbox),ephemeral=False,sandbox="read-only",approvalPolicy="never"))
    th=res['thread']
    assert not th.get('turns')
    assert list(sandbox.glob('state_*.sqlite'))
    ident=th['id']
    print("Isolated registration",len(list(sandbox.rglob("rollout-*.jsonl"))))
    query("thread/queue/list",dict(threadId=ident,limit=100))
    plan=installed_fixture(ident)
    assert controls.enqueue(cli,sandbox,plan)=='queued'
    records=query("thread/queue/list",dict(threadId=ident))["data"]
    assert len(records)==1, len(records)
    assert records[0]["clientUserMessageId"]==plan["requestId"]
    assert records[0]["input"][0]["text"]==plan["prompt"]
    print("PASS official CLI persisted the Unicode instruction for an unloaded fixture, two submissions, one recorded request.")
finally:
    import shutil
    if sandbox.is_dir() and sandbox.resolve().parent==base and sandbox.name.endswith("-codex") and not sandbox.is_symlink():
        for i in range(60):
            try:
                shutil.rmtree(sandbox)
                break
            except FileNotFoundError:
                break
            except PermissionError:
                if i==59:raise
                time.sleep(.25)
