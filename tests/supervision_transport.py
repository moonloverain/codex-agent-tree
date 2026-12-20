"""No credentials. Synthetic approval and model are confined to a temporary test home."""
from pathlib import Path
import json,os,sys,re,time,tempfile,http.server,threading,subprocess,shutil
from contextlib import closing
from uuid import uuid4
dev=Path(__file__).resolve().parents[1]/"plugins/agent-tree"
stage=Path(tempfile.gettempdir()).resolve()
sys.path.insert(0,str(dev/'skills/agent-tree/scripts'))
import controls
cli=controls.runtime()
if not cli:raise RuntimeError('Current official Codex app runtime required')
work=tempfile.TemporaryDirectory(dir=stage,suffix="-codex")
root=Path(work.name).resolve()
if root.parent!=stage or not root.name.startswith('tmp') or not root.name.endswith('-codex'):
 raise RuntimeError('Unexpected fixture directory')
import supervision as sup
from monitor import Monitor
env={k:v for k,v in os.environ.items() if not k.upper().startswith(('OPENAI','ANTHROPIC','CODEX','AZURE','CHATGPT','GPT_','ALL_PROXY','HTTP_PROXY','HTTPS_PROXY','TREE_'))}
env.update(CODEX_HOME=str(root),CODEX_SQLITE_HOME=str(root),CODEX_APP_RUNTIME_CLI_PATH=str(cli),NO_PROXY='localhost,127.0.0.1')
env.update(GIT_ALLOW_PROTOCOL="file",GIT_TERMINAL_PROMPT="0")
# Use only a disposable marker and the loopback fixture. This exercises the
# actual desktop -> MCP -> independent app-server environment boundary.
env['TREE_TEST_PROVIDER_KEY']='fixture-only-'+uuid4().hex
market=root/'market-codex'
plug=market/'plugins/agent-tree'
index=market/'.agents/plugins/marketplace.json'
index.parent.mkdir(parents=True)
index.write_text(json.dumps({"name":"codex-agent-tree","plugins":[{"name":"agent-tree","source":{"source":"local","path":"./plugins/agent-tree"},"policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},"category":"Developer Tools"}]}),'utf8')
shutil.copytree(dev,plug,ignore=shutil.ignore_patterns('tests','docs','__pycache__','*.sqlite'))
manifest=json.loads((plug/'.codex-plugin/plugin.json').read_text('utf8'))
# Only this copy of the plugin may run, including in the child's application process.
mcp=json.loads((plug/'.mcp.json').read_text('utf8'))
server=mcp['mcpServers']['agent_tree']
assert set(server['env_vars'])=={'CODEX_HOME','CODEX_SQLITE_HOME','CODEX_APP_RUNTIME_CLI_PATH'}
server.update(command=sys.executable,env_vars=server['env_vars']+['TREE_TEST_PROVIDER_KEY','GIT_ALLOW_PROTOCOL','GIT_TERMINAL_PROMPT'])
(plug/'.mcp.json').write_text(json.dumps(mcp),'utf8')
cache=root/'plugins/cache/codex-agent-tree/agent-tree'/manifest['version']
shutil.copytree(plug,cache)
tick=root/'clock-codex.py'
tick.write_text("""import json,sys,time
from pathlib import Path
folder=Path(__file__).parent
calls=0
for l in sys.stdin:
 obj=json.loads(l)
 if 'id' not in obj:continue
 m=obj['method'];r={}
 if m=='initialize':r=dict(protocolVersion=obj['params']['protocolVersion'],serverInfo=dict(name="test_clock",version="1.0.0"),capabilities={"tools":{}})
 if m=='tools/list':r=dict(tools=[dict(name='tick',description="Harmless local fixture",inputSchema={"type":"object","properties":{}},annotations={"readOnlyHint":True,"openWorldHint":False,"destructiveHint":False})])
 if m=='tools/call':
  calls+=1
  if calls==2 and not (folder/'finish-clock-codex').exists():
   (folder/'busy-clock-codex').touch()
   end=time.monotonic()+40
   while not (folder/'finish-clock-codex').exists() and time.monotonic()<end:time.sleep(.005)
   (folder/'return-clock-codex').write_text(str(time.monotonic()))
  r={"content":[{"type":"text","text":"fixture ok"}]}
 print(json.dumps(dict(jsonrpc="2.0",id=obj['id'],result=r)),flush=True)
""",'utf8')
start='请检查我刚刚选的那一段，暂时不要修改文件。'
goal='角度统一用弧度。'
old='前面这段与子任务无关。'
guide_text='你把单位看反了。表 2 需要弧度，保留原读数。'
wrong='我准备把表 2 的弧度全部改成度。'
fixed='已按上级意见核对弧度，未修改原始读数。'
parent_tag='上级继续核对整份报告。'
par_done='原任务正常结束。'
child_id=None
traces={'parent':[],'child':[]}
gate_parent=threading.Event()
gate_start=threading.Event()
noticed=threading.Event()
seen_at=None
first_notice=None
gate_child=threading.Event()
last_gate=threading.Event()
started=time.monotonic()
lock=threading.Lock()
failures=[]
notices=[]
approvals=[]
def function(namespace,name='tick',args=None):
 return dict(type="function_call",id='fc_'+uuid4().hex,call_id='call_'+uuid4().hex,namespace=namespace,name=name,arguments=json.dumps(args or {},ensure_ascii=False),status='completed')
def text(value,phase='final_answer'):
 return dict(type='message',id='msg_'+uuid4().hex,role='assistant',phase=phase,status='completed',content=[dict(type='output_text',text=value,annotations=[])])
def decide(body):
 global seen_at,first_notice
 items=body.get('input') or []
 is_child=start in str(items) and any(x.get('type')=='message' and x.get('role')=='user' and start in str(x) for x in items)
 role='child' if is_child else 'parent'
 with lock:
  slot=len(traces[role])
  traces[role].append(items)
 if slot==0:
  visible={t.get("name") for x in body.get("tools",[]) if x.get("name")=="mcp__agent_tree" for t in x.get("tools",[])}
  assert not visible or visible=={sup.GUIDE,sup.REVIEW},visible
 if role=='parent':
  if slot==0:return [text(old+goal+"这里只是作为测试背景。","commentary"),function("mcp__test_clock")]
  if slot==1:return [function("mcp__test_clock")]
  if slot==2:
   seen_at=time.monotonic()
   context=[x['content'][0]['text'] for x in items if x.get('role')=='developer' and child_id in str(x)]
   if not context:
    from monitor import connect
    m=Monitor(owner,root,root)
    with sup.ledger(m) as d:
     rec=d.execute('select * from observations where child=?',(child_id,)).fetchone()
     print('observed',bool(rec),'offered',rec['offered'] if rec else None,'age',sup.now()-rec['created'] if rec else None)
    with closing(connect(m.state_path)) as d:
     print('early state',tuple(d.execute("select name,title,first_user_message from threads where id=?",(child_id,)).fetchone()))
    with closing(connect(m.history_path)) as d:
     print('early history', [tuple(r) for r in d.execute('select status from thread_turns where thread_id=?',(child_id,))], [r[0] for r in d.execute("select item_type from thread_items where thread_id=?",(child_id,))])
    print('excerpt available',sup.reference_for(m,rec)==goal,'model input types',[(x.get('type'),x.get('role')) for x in items[-5:]])
    raise AssertionError("missing first notice on parent tool return")
   first_notice=json.loads(context[-1].split("\n")[-1])[0]
   assert first_notice["child_id"]==child_id and not first_notice.get("progress"),first_notice
   assert first_notice.get("task")==start,first_notice
   assert first_notice.get("selected_excerpt")==goal,first_notice
   if first_notice['state']=='starting':
    assert "progress_id" not in first_notice and "actions" not in first_notice
   assert wrong not in str(items) and not gate_start.is_set()
   noticed.set()
   if not gate_parent.wait(42):raise AssertionError('parent barrier')
   return [function("mcp__test_clock")]
  if slot==3:
   context=[x['content'][0]['text'] for x in items if x.get('role')=='developer' and wrong in str(x)]
   if not context: raise AssertionError('no changed progress in parent')
   update=json.loads(context[-1].split("\n")[-1])[0]
   assert update.get('selected_excerpt')==goal,update
   assert update['child_id']==child_id and start==update['task'] and update["state"]=="running",update
   return [function('mcp__agent_tree',sup.GUIDE,dict(child_id=child_id,progress_id=update['progress_id'],message=guide_text))]
  if slot==4:
   if not any('已接收纠偏意见' in str(x) for x in items): raise AssertionError('guide not delivered '+str(items[-1])[:350])
   if not last_gate.wait(40):raise AssertionError('parent completion barrier')
   return [function('mcp__test_clock')]
  if slot==5:
   if not any(fixed in str(x) and x.get("role")=="developer" for x in items):raise AssertionError("final result not delivered")
   return [text(par_done)]
 elif role=='child':
  if slot==0:
   assert any(x.get('name')=='parent_excerpt' and goal in str(x) for x in items)
   assert old not in str(items) and parent_tag not in str(items)
   if not gate_start.wait(42):raise AssertionError("first child output barrier")
   return [text(wrong,'commentary'),function("mcp__test_clock")]
  if slot==1:
   if not gate_child.wait(42):raise AssertionError('child barrier')
   return [function('mcp__test_clock')]
  if slot>=2:
   assert any(x.get('name')=='parent_guidance' and guide_text in str(x) for x in items), 'missing untrusted guidance'
   return [text(fixed)]
 raise AssertionError('extra model step')
class Endpoint(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):self.send_error(404)
 def do_POST(self):
  raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
  if self.path!='/v1/responses':self.send_error(404);return
  self.send_response(200);self.send_header("Content-Type","text/event-stream");self.end_headers()
  def msg(typ,**kw):
   try:self.wfile.write(('event: '+typ+'\ndata: '+json.dumps(dict(type=typ,**kw))+'\n\n').encode());self.wfile.flush()
   except (OSError,ConnectionError):pass
  rid="resp_"+uuid4().hex
  msg("response.created",response=dict(id=rid,object="response",status="in_progress",output=[]))
  try:items=decide(json.loads(raw))
  except Exception as e:
   print('fixture error',str(e)[:380]);failures.append(e);items=[text('Error in fixture')]
  for i,item in enumerate(items):
   delta=dict(content=[]) if item["type"]=="message" else dict(arguments="")
   msg("response.output_item.added",output_index=i,item=dict(item,status="in_progress",**delta))
   if item['type']=='message':msg('response.output_text.delta',item_id=item['id'],output_index=i,content_index=0,delta=item['content'][0]['text'])
   msg('response.output_item.done',output_index=i,item=item)
  msg("response.completed",response=dict(id=rid,object="response",status="completed",output=items,usage=dict(input_tokens=13,output_tokens=5,total_tokens=18)))
httpd=http.server.ThreadingHTTPServer(('127.0.0.1',0),Endpoint)
threading.Thread(target=httpd.serve_forever,daemon=True).start()
(root/"config.toml").write_text(f'''model_provider="local_test"
model="gpt-5.4"
model_reasoning_effort="low"
[model_providers.local_test]
name="Offline"
env_key="TREE_TEST_PROVIDER_KEY"
base_url="http://127.0.0.1:{httpd.server_port}/v1"
wire_api="responses"
requires_openai_auth=false
supports_websockets=false
[analytics]
enabled=false
[features]
plugins=true
remote_plugin=false
apps=false
[marketplaces.codex-agent-tree]
source_type='local'
source='{market}'
[plugins."agent-tree@codex-agent-tree"]
enabled=true
[mcp_servers.test_clock]
command={json.dumps(sys.executable)}
args=["-I","-B","-X","utf8",{json.dumps(str(tick))}]
cwd={json.dumps(str(stage))}
''','utf8')
seq=0
owner=None
def ask(method,params={},notice=False):
 global seq
 seq+=1
 def send(x):
  p.stdin.write((json.dumps(dict(jsonrpc="2.0",**x),ensure_ascii=False)+'\n').encode())
  p.stdin.flush()
 pkt=dict(method=method,params=params)
 if not notice:pkt["id"]=seq
 send(pkt)
 if notice:return
 for raw in p.stdout:
  item=json.loads(raw)
  if item.get("id")==seq and 'method' not in item:
   if item.get('error'):raise ValueError(method+': '+str(item['error'])[:500])
   return item['result']
  if item.get('method')=='hook/completed':
   run=item['params']['run']
   notices.append(run)
  if item.get('method') and 'id' in item:
   args=item["params"]
   # Explicit synthetic operator response to this exact offline fixture only.
   if (item["method"]=="mcpServer/elicitation/request" and args.get("serverName")=="agent_tree" and owner and args.get("threadId")==owner and sup.GUIDE in str(args) and Path(env["CODEX_HOME"]).samefile(root) and root.parent==stage and root.name.endswith("-codex") and str(guide_text) in str(args)):
    approvals.append('fixture-guide-only')
    send(dict(id=item["id"],result=dict(action='accept',content={},_meta=None)))
    print("offline operator accepted guide")
   else:
    print("unhandled request",item["method"],str(args)[:300])
    send(dict(id=item['id'],error=dict(code=-32601,message="unsupported in fixture")))
 raise IOError('server closed')
def boot():
 global p,timer
 assert root.parent==stage and Path(env['CODEX_HOME']).samefile(root) and Path(env['CODEX_SQLITE_HOME']).samefile(root)
 p=subprocess.Popen([cli,'app-server','--stdio'],cwd=root,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
 timer=threading.Timer(100,p.kill);timer.daemon=True;timer.start()
 ask("initialize",dict(clientInfo=dict(name="tree_probe",title="Local",version="1.0"),capabilities=dict(experimentalApi=True)))
 ask("initialized",{},True)
def stop():
 p.stdin.close()
 try:p.wait(4)
 except subprocess.TimeoutExpired:p.kill();p.wait()
 p.stdout.close();timer.cancel()
def until(fn,seconds=15):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  if failures:raise failures[0]
  result=fn()
  if result:return result
  time.sleep(.15)
 raise TimeoutError("fixture did not advance")
def new():
 res=ask("thread/start",dict(cwd=str(root),sandbox="read-only",approvalPolicy="on-request",historyMode="paginated"))
 assert res["modelProvider"]=='local_test'
 return res["thread"]["id"]
def tool(name,args={}):
 r=ask("mcpServer/tool/call",dict(threadId=owner,server='agent_tree',tool=name,arguments=args))
 if r.get('isError'):raise ValueError(str(r["content"])[:290])
 assert not r.get('content'),r
 return r.get('_meta',{})
def tree():
 return tool('read_agent_tree_activity')['agentTree']
def child():
 return next((n for n in tree()['nodes'] if n['id']==child_id),{})
def parent_same():
 page=ask("thread/turns/list",dict(threadId=owner,limit=3,itemsView='full'))
 assert len(page['data'])==1 and page['data'][0]['id']==parent_turn
 assert len([x for x in page['data'][0]['items'] if x.get('type')=='userMessage'])==1
 assert not ask("thread/queue/list",dict(threadId=owner))['data']
 assert not ask("thread/attachment/list",dict(threadId=owner))['data']
 return True
try:
 boot()
 temp=new()
 hh=ask('hooks/list',dict(threadId=temp))['data'][0]['hooks']
 assert len(hh)==2 and all(x['trustStatus']=='untrusted' for x in hh)
 stop()
 assert Path(env['CODEX_HOME']).samefile(root) and root.parent==stage
 # Fixture-only settings for this synthetic market and no other plugin.
 with (root/'config.toml').open('a',encoding='utf8') as f:
  for h in hh:
   assert h['pluginId']==sup.PLUGIN and Path(h['sourcePath']).resolve().is_relative_to(root)
   assert h['handlerType']=='mcpTool' and h["tool"]=='agent_tree_progress_hook'
   declaration,_,content=h['currentHash'].partition('/')
   f.write(f'\n[hooks.state.{json.dumps(h["key"])}]\ntrusted_hash={json.dumps(declaration)}\n')
   if content:f.write(f'trusted_content_hash={json.dumps(content)}\n')
 boot()
 owner=new()
 hh=ask('hooks/list',dict(threadId=owner))['data'][0]['hooks']
 print('isolated hooks',[(h['eventName'],h['trustStatus']) for h in hh])
 assert len(hh)==2 and all(x['trustStatus']=='trusted' for x in hh)
 status=ask("mcpServerStatus/list",dict(threadId=owner,detail="full"))["data"]
 print("isolated plugins",[(s['name'],len(s['tools'])) for s in status if s['name'] in ('agent_tree','test_clock')])
 parent_turn=ask("turn/start",dict(threadId=owner,clientUserMessageId=str(uuid4()),input=[dict(type="text",text=parent_tag,text_elements=[])]))['turn']['id']
 until(lambda:len(traces['parent'])>=2 and (root/'busy-clock-codex').is_file() and parent_same())
 assert not sup.present(Monitor(owner,root,root))
 options=tool("read_agent_tree_excerpts",dict(focus=owner,agent_id=owner))["agentExcerpts"]["items"]
 print('answer count',len(options))
 entry=next(x for x in options if goal in x['text'])
 reference=dict(key=entry["key"],sourceId=owner,text=goal)
 request=dict(operation="spawn",focus=owner,agent_id=owner,message=start,request_id=str(uuid4()),title="单位核对",reference=reference,supervise=True)
 preview=tool('prepare_agent_tree_command',request)['agentCommand']
 assert not preview['queueAvailable'] and preview['prompt']==start
 request["ticket"]=preview["ticket"]
 sent=time.monotonic()
 ack=tool("run_agent_tree_task",request)["agentCommand"]
 confirmed=time.monotonic()
 assert ack.get('status')=='started' and ack['supervised'],ack
 child_id=ack['threadId']
 assert not noticed.is_set() and len(traces['parent'])==2
 (root/'finish-clock-codex').touch()
 until(lambda:noticed.is_set())
 released=float((root/'return-clock-codex').read_text())
 print('PASS parent saw the new child on the first tool return, before any public child output. start RPC %.1f ms, ack to model %.1f ms, parent tool completion to model %.1f ms, selected excerpt %s' % ((confirmed-sent)*1000,(seen_at-confirmed)*1000,(seen_at-released)*1000,first_notice.get('selected_excerpt')==goal))
 parent_same()
 first_receipt=child().get('review')
 assert first_receipt and first_receipt['offered']==first_receipt['firstOffered']>=first_receipt['created']>0,first_receipt
 assert first_receipt['starting']==(first_notice['state']=='starting')
 gate_start.set()
 until(lambda:len(traces['child'])>=2)
 print('start review',child().get('review'))
 assert child().get('review',{}).get('access')=='ready'
 parent_same()
 gate_parent.set()
 until(lambda:parent_same() and len(traces['parent'])>=5)
 assert child()['review']['guided']>0,child().get('review')
 gate_child.set()
 until(lambda:child().get('state')=='done')
 print('completed child',child().get('review'))
 assert child()['review']['firstOffered']==first_receipt['firstOffered']
 assert not child()['review']['starting']
 last_gate.set()
 until(lambda:ask('thread/read',dict(threadId=owner,includeTurns=False))['thread']['status']['type']=='idle')
 assert not failures,failures
 parent_same()
 assert len([x for x in notices if x['status']=='failed'])==0
 assert len(traces['child'])==3 and len(traces['parent'])==6
 assert not ask("thread/queue/list",dict(threadId=child_id))['data']
 messages=tool('read_agent_tree_chat',dict(agent_id=child_id))['agentChat']['messages']
 assert [(x['role'],x['text']) for x in messages if x.get('source')=='guidance']==[("parent",guide_text)],messages
 assert not any(sup.FEEDBACK_PREFIX in x['text'] for x in messages)
 print("PASS child transcript identifies real parent correction and contains no placeholder user prompt.")
 assert env['TREE_TEST_PROVIDER_KEY'] not in str(traces) and env['TREE_TEST_PROVIDER_KEY'] not in str(messages)
 print("PASS both app-servers could use the disposable provider setting without putting it in the conversation.")
 print("PASS excerpt received, wrong units reported via PostToolUse, model-issued in-turn correction accepted, corrected result returned to busy parent. Parent user messages 1, turns 1, queue 0. Approval prompts",len(approvals))
finally:
 (root/'finish-clock-codex').touch()
 gate_start.set();gate_parent.set();gate_child.set();last_gate.set()
 if p.poll() is None:stop()
 httpd.shutdown();httpd.server_close()
 for attempt in range(120):
  try:work.cleanup();break
  except PermissionError:
   if attempt==119:raise
   time.sleep(.25)
