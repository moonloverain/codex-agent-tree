"""Exercise the installed app-server and MCP end to end against a loopback-only fixture.
The fake provider blocks the parent response until all child assertions have passed.
No real account, live model, client thread, or workspace is used by the test.
"""
import sys,os,tempfile,subprocess,json,threading,time
from uuid import uuid4
from pathlib import Path
BASE=Path(tempfile.gettempdir()).resolve()
SCRIPTS=Path(__file__).resolve().parents[1]/"plugins/agent-tree"/"skills/agent-tree/scripts"
sys.path.insert(0,str(SCRIPTS))
import controls
cli=controls.runtime()
if not cli: raise RuntimeError("Install the official local runtime first")
work=tempfile.TemporaryDirectory(dir=BASE,suffix="-codex")
root=Path(work.name).resolve()
assert root.parent==BASE and root.name.endswith("-codex")
env={k:v for k,v in os.environ.items() if not k.upper().startswith(("OPENAI","ANTHROPIC","CODEX","AZURE","CHATGPT","GPT_","ALL_PROXY","HTTP_PROXY","HTTPS_PROXY"))}
env.update(CODEX_APP_RUNTIME_CLI_PATH=str(cli),CODEX_HOME=str(root),CODEX_SQLITE_HOME=str(root),NO_PROXY="localhost,127.0.0.1")
env.update(GIT_ALLOW_PROTOCOL="file",GIT_TERMINAL_PROMPT="0")
def server():
 global p,timer
 p=subprocess.Popen([cli,"app-server","--stdio"],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
 timer=threading.Timer(100,p.kill);timer.daemon=True;timer.start()
 ask("initialize",dict(clientInfo=dict(name="tree_probe",title="Local",version="1.0"),capabilities=dict(experimentalApi=True)))
 ask("initialized",{},True)
def stop():
 p.stdin.close()
 try:p.wait(4)
 except subprocess.TimeoutExpired:p.kill();p.wait()
 p.stdout.close();timer.cancel()
seq=0
def ask(method,params={},notice=False):
 global seq
 seq+=1
 pkt=dict(jsonrpc="2.0",method=method,params=params)
 if not notice:pkt["id"]=seq
 p.stdin.write((json.dumps(pkt,ensure_ascii=False)+"\n").encode());p.stdin.flush()
 if notice:return
 for raw in p.stdout:
  item=json.loads(raw)
  if item.get("id")==seq and 'method' not in item:
   if item.get('error'): raise ValueError(method+": "+item['error']['message'][:340])
   return item['result']
 raise IOError("closed")
import http.server
requests=[]
parent_gate,child_gate=threading.Event(),threading.Event()
class Endpoint(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  self.send_error(404)
 def do_POST(self):
  body=self.rfile.read(int(self.headers.get("Content-Length",0)))
  slot=len(requests)
  requests.append((self.path,len(body)))
  if self.path!='/v1/responses':
   self.send_error(404);return
  self.send_response(200)
  self.send_header("Content-Type","text/event-stream")
  self.send_header("Cache-Control","no-cache")
  self.end_headers()
  def msg(typ,**kw):
   data=dict(type=typ,**kw)
   try:self.wfile.write(('event: '+typ+'\ndata: '+json.dumps(data)+'\n\n').encode());self.wfile.flush()
   except (BrokenPipeError,ConnectionError):return
  seq=str(uuid4().hex[:10]);rid='resp_'+seq
  msg('response.created',response=dict(id=rid,object='response',status='in_progress',output=[]))
  if slot==0:parent_gate.wait(85)
  elif slot==1:child_gate.wait(50)
  text="已完成本地样例。"
  ans=dict(id='msg_'+seq,type='message',role='assistant',phase='final_answer',status='completed',content=[dict(type='output_text',text=text,annotations=[])])
  msg('response.output_item.added',output_index=0,item=dict(ans,status='in_progress',content=[]))
  msg('response.output_text.delta',item_id=ans['id'],output_index=0,content_index=0,delta=text)
  msg('response.output_item.done',output_index=0,item=ans)
  msg('response.completed',response=dict(id=rid,object='response',status='completed',output=[ans],usage=dict(input_tokens=13,output_tokens=5,total_tokens=18)))
httpd=http.server.ThreadingHTTPServer(('127.0.0.1',0),Endpoint)
threading.Thread(target=httpd.serve_forever,daemon=True).start()
(root/"config.toml").write_text(f'''model_provider="local_test"
model="gpt-5.4"
model_reasoning_effort="low"
[model_providers.local_test]
name="Offline"
base_url="http://127.0.0.1:{httpd.server_port}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[analytics]
enabled=false
[features]
plugins=false
remote_plugin=false
apps=false

''',encoding='utf8')

def until(fn, seconds=12):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  value=fn()
  if value:return value
  time.sleep(.08)
 raise AssertionError("Expected state did not arrive")

plugin=None
counter=0
def rpc(method,params):
 global counter
 counter+=1
 packet=dict(jsonrpc="2.0",id=counter,method=method,params=params)
 plugin.stdin.write((json.dumps(packet,ensure_ascii=False)+"\n").encode());plugin.stdin.flush()
 out=json.loads(plugin.stdout.readline())
 assert out['id']==counter and 'error' not in out,out.get('error')
 return out['result']

def tool(name,args,expect_error=False,focus=None):
 result=rpc("tools/call",dict(name=name,arguments=args,_meta={'thread_id':focus or owner}))
 if expect_error:
  assert result.get('isError'),result
  return
 assert not result.get('isError') and result.get("content")==[],result.get("content")
 return result["_meta"]

def snapshot():
 return tool("read_agent_tree_activity",{})['agentTree']

def node(ident):
 return next((n for n in snapshot()['nodes'] if n['id']==ident),{})

def request(ident,op,text,title=""):
 args=dict(focus=owner,request_id=str(uuid4()),agent_id=ident,operation=op,message=text)
 if title:args["title"]=title
 plan=tool("prepare_agent_tree_command",args)['agentCommand']
 if op!="report":
  assert plan["delivery"]=="independent" and plan["prompt"]==text and not plan["queueAvailable"]
 args['ticket']=plan['ticket']
 return args

def execute(args):
 result=tool("run_agent_tree_task",args)['agentCommand']
 assert result['requestId']==args['request_id']
 return result

def submissions(ident):
 return ask("thread/queue/list",{"threadId":ident})['data']

def verify_parent():
 assert parent_gate.is_set() is False
 th=ask("thread/read",dict(threadId=owner,includeTurns=False))['thread']
 assert th['status']['type']=='active',th['status']
 assert submissions(owner)==[]
 page=ask("thread/turns/list",dict(threadId=owner,limit=3,itemsView="full"))
 assert len(page['data'])==1 and page["data"][0]['id']==parent_id,page
 items=page['data'][0]['items']
 assert len([i for i in items if i.get('type')=='userMessage'])==1,items
 assert '独立指令' not in str(page)
 assert not ask('thread/attachment/list',dict(threadId=owner))['data']

def verify_project(ident):
 th=ask("thread/read",dict(threadId=ident,includeTurns=False))["thread"]
 assert th["projectId"]==project and Path(th["cwd"]).samefile(root), (th['projectId'],project,th['cwd'],root)

def visible_text(ident):
 return [entry["text"] for entry in tool("read_agent_tree_chat",dict(agent_id=ident))['agentChat']['messages']]

def open_plugin():
 global plugin,plugin_timeout
 plugin=subprocess.Popen([sys.executable,'-I','-B','-X','utf8',str(SCRIPTS/'chat.py'),'serve'],
     cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
     creationflags=subprocess.CREATE_NO_WINDOW)
 plugin_timeout=threading.Timer(80,plugin.kill);plugin_timeout.daemon=True;plugin_timeout.start()
 assert rpc('initialize',{})['serverInfo']['version']=='1.12.0'
 assert 'run_agent_tree_task' in {t['name'] for t in rpc('tools/list',{})['tools']}

def close_plugin():
 global plugin
 if plugin is None:return
 plugin.stdin.close()
 try:plugin.wait(4)
 except subprocess.TimeoutExpired:plugin.kill();plugin.wait()
 plugin_timeout.cancel()
 plugin.stdout.close()
 plugin=None

try:
 server()
 assert Path(env["CODEX_HOME"]).samefile(root) and Path(env["CODEX_SQLITE_HOME"]).samefile(root)
 project=ask("project/create",dict(name="隔离项目",roots=[{"path":str(root)}],idempotencyKey=str(uuid4())))["project"]["id"]
 base=ask("thread/start",dict(cwd=str(root),projectId=project,sandbox="read-only",approvalPolicy="never",historyMode="paginated"))
 assert base['modelProvider']=='local_test'
 owner=base["thread"]["id"]
 assert base['thread']['projectId']==project, (base['thread'].get('projectId'),project)
 parent_id=ask("turn/start",dict(threadId=owner,clientUserMessageId=str(uuid4()),
    input=[dict(type="text",text="持续工作中的上级测试",text_elements=[])]))["turn"]["id"]
 until(lambda:len(requests)==1)
 verify_project(owner)
 open_plugin()
 assert snapshot()['controls']['independent'] and len(snapshot()['nodes'])==1
 verify_parent()
 child_request=request(owner,'spawn','独立指令一','校验样例')
 verify_parent()
 result=execute(child_request)
 assert result['status']=='started' and result['threadId']!=owner,result
 child=result['threadId']
 until(lambda:len(requests)>=2 and node(child).get('state')=='running')
 assert node(child)['independent'] and node(child)['parent']==owner and node(child)['label']=='校验样例'
 assert node(child)['startRequest']==child_request['request_id']
 verify_project(child)
 assert len(snapshot()['nodes'])==2
 verify_parent()
 tool('run_agent_tree_task',child_request,expect_error=True)
 assert not submissions(child)
 print('PASS busy parent: one unchanged turn, one message, zero queue entries, zero parent attachments. Child running.')
 # Keep both ancestors busy while the third level starts and finishes.
 def child_messages():
  turns=ask("thread/turns/list",dict(threadId=child,limit=3,itemsView="full"))['data']
  assert len(turns)==1
  return turns[0]["id"],[item for item in turns[0]["items"] if item.get("type")=="userMessage"]
 first=child_messages()
 assert len(first[1])==1
 nested=execute(request(child,"spawn","第三级独立指令","嵌套样例"))
 lower=nested['threadId']
 until(lambda:node(lower).get('state')=='done')
 assert node(lower)['parent']==child and len(snapshot()['nodes'])==3
 assert node(child)['state']=='running' and not child_gate.is_set()
 assert child_messages()==first and not submissions(child)
 assert '第三级独立指令' in visible_text(lower) and '独立指令一' not in visible_text(lower)
 verify_project(lower)
 verify_parent()
 print("PASS third level finished while both ancestors remained busy with unchanged user input and empty queues.")
 extra=request(child,'direct','独立指令二')
 steered=execute(extra)
 assert steered["status"]=="steered" and steered["threadId"]==child,steered
 child_gate.set()
 until(lambda:node(child).get('state')=='done')
 texts=visible_text(child)
 assert texts.count('独立指令一')==texts.count('独立指令二')==1 and "已完成本地样例。" in texts,texts
 assert "持续工作中的上级测试" not in texts
 verify_parent()
 print("PASS steering reached the same child. No inherited parent messages.")
 time.sleep(.45)
 close_plugin()
 open_plugin()
 assert node(lower)['parent']==child and node(child)['parent']==owner
 repeat={k:v for k,v in child_request.items() if k!='ticket'}
 tool('prepare_agent_tree_command',repeat,expect_error=True)
 resumed=execute(request(child,'direct','独立指令三'))
 assert resumed['threadId']==child and resumed['status']=='started'
 until(lambda:node(child).get('state')=='done' and '独立指令三' in visible_text(child))
 verify_project(child)
 assert len(snapshot()['nodes'])==3
 verify_parent()
 print("PASS nested child, same workspace and project, service reconnect, replay protection and resuming the original child.")
 assert submissions(child)==[]
 report=request(lower,"report","第三级测试汇报")
 assert submissions(child)==[] and submissions(owner)==[]
 ack=tool("queue_agent_tree_command",report)['agentCommand']
 assert ack['status']=='queued'
 queued=submissions(child)
 assert len(queued)==1 and '第三级测试汇报' in queued[0]['input'][0]['text']
 assert submissions(lower)==[]
 verify_parent()
 print("PASS explicit report goes to the immediate parent's queue alone.")
 parent_gate.set()
 until(lambda:ask("thread/read",dict(threadId=owner,includeTurns=False))['thread']['status']['type']=='idle')
 assert len(ask('thread/turns/list',dict(threadId=owner,itemsView='notLoaded'))['data'])==1
 assert all(entry[0]=='/v1/responses' for entry in requests)
 print("PASS original parent finished normally. No extra main turn, steering or queue entry.")
finally:
 parent_gate.set();child_gate.set()
 close_plugin()
 stop()
 httpd.shutdown();httpd.server_close()
 for attempt in range(80):
  try:work.cleanup();break
  except PermissionError:
   if attempt==79:raise
   time.sleep(.2)
