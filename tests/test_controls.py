"""Three-level simulations. Never send work to the user's own Codex threads."""
import json
import io
import sqlite3
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from uuid import uuid4
from contextlib import closing

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"plugins/agent-tree"/"skills/agent-tree/scripts"))
import chat
import controls
from monitor import Monitor
from transcript import log_message

class ControlsTest(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory(dir=Path(__file__).parent,suffix="-codex")
        self.addCleanup(tmp.cleanup)
        self.home=Path(tmp.name)
        self.state=self.home/"state_6.sqlite"
        self.root,self.a,self.b,self.other=[str(uuid4()) for _ in range(4)]
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""
            CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,name TEXT,title TEXT,
             agent_path TEXT,agent_nickname TEXT,agent_role TEXT,first_user_message TEXT,archived INTEGER);
            CREATE TABLE thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT,status TEXT);
            """)
            for i,path in ((self.root,None),(self.a,"/root/alpha"),(self.b,"/root/alpha/beta"),(self.other,None)):
                db.execute("insert into threads (id,name,agent_path,archived) values(?,?,?,0)",(i,'同名的代理',path))
            for p,c in ((self.root,self.a),(self.a,self.b)):
                db.execute("insert into thread_spawn_edges values(?,?,'open')",(p,c))
            db.commit()
        self.m=Monitor(self.root,self.home,self.home)
        self.commands=controls.Commands()
        self.commands.cli=Path("fake")
        self.initial=self.state.read_bytes()
    def data(self,**changes):
        d=dict(focus=self.root,operation="spawn",agent_id=self.a,request_id=str(uuid4()),message="核对 2 + 2。")
        d.update(changes)
        return d
    def modify(self,sql,params):
        with closing(sqlite3.connect(self.state)) as db:
            db.execute(sql,params)
            db.commit()
    def test_route_and_spawn(self):
        args=self.data(title="复核")
        p=self.commands.prepare(self.m,args)
        self.assertEqual(p['path'],'/root/alpha')
        self.assertTrue(p['childPath'].startswith('/root/alpha/tree_'))
        self.assertEqual(p['prompt'],args['message'])
        self.assertEqual(p['title'],"复核")
        self.assertFalse(p['queueAvailable'])
        self.assertEqual(p['delivery'],"independent")
        self.assertEqual(self.initial,self.state.read_bytes())
        self.assertEqual(len(self.m.build()['nodes']),3)
    def test_direct_vs_report(self):
        args=self.data(operation='direct',agent_id=self.b)
        p=self.commands.prepare(self.m,args)
        self.assertFalse(p['childPath'])
        self.assertNotIn('spawn_agent',p['prompt'])
        self.assertIn('/root/alpha/beta',p['prompt'])
        self.assertIn("直属上级 /root/alpha",p['prompt'])
        args['operation']='report'
        p=self.commands.prepare(self.m,args)
        self.assertIn('send_message',p['prompt'])
        self.assertIn('上级 /root/alpha ',p['prompt'])
        self.assertNotIn('上级 /root ',p['prompt'])
        with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data(operation='report',agent_id=self.root))
    def test_child_focus_cannot_command_root(self):
        m=Monitor(self.a,self.home,self.home)
        with self.assertRaises(ValueError):self.commands.prepare(m,self.data(focus=self.a,agent_id=self.root))
        p=self.commands.prepare(m,self.data(focus=self.a,agent_id=self.a))
        self.assertNotIn("followup_task",p['prompt'])
    def test_missing_or_unrelated_target(self):
        for args in [self.data(focus=self.other),self.data(agent_id=self.other),self.data(agent_id=str(uuid4())),
                     self.data(agent_id="not_an_id"),self.data(request_id="../local"),self.data(operation="arbitrary")]:
            with self.assertRaises(ValueError):self.commands.prepare(self.m,args)
    def test_chat_result_reports_host_focus_on_success_and_after_switch(self):
        def read(focus):
            with patch.object(chat,"monitor_for",side_effect=lambda ident:Monitor(ident,self.home,self.home)):
                return chat.dispatch("tools/call",dict(name="read_agent_tree_chat",
                    arguments={"agent_id":self.a},_meta={"threadId":focus}))
        original=read(self.root)
        self.assertEqual(original["_meta"]["agentChat"]["id"],self.a)
        self.assertEqual(original["_meta"]["agentTreeFocus"],self.root)
        child=read(self.a)
        self.assertEqual(child["_meta"]["agentTreeFocus"],self.a)
        switched=read(self.other)
        self.assertTrue(switched["isError"])
        self.assertEqual(switched["_meta"],{"agentTreeFocus":self.other})
        self.assertEqual(self.initial,self.state.read_bytes())
    def test_compacted_log_is_checked_cached_and_replaced_by_live_file(self):
        folder=self.home/"sessions"
        folder.mkdir()
        path=folder/(self.root+".jsonl")
        archive=Path(str(path)+".zst")
        self.modify("update threads set rollout_path=? where id=?",(str(path),self.root))
        def data(owner,task):
            entries=[{"type":"session_meta","payload":{"id":owner}},
                     {"type":"event_msg","payload":{"type":"task_started","turn_id":"t1"}},
                     {"type":"event_msg","payload":{"type":"user_message","message":task}},
                     {"type":"event_msg","payload":{"type":"task_complete","turn_id":"t1"}}]
            return b"".join((json.dumps(dict(item,timestamp="2026-12-12T07:00:00Z"))+"\n").encode()
                            for item in entries)
        def node():
            return self.m.build()["nodes"][0]
        self.assertTrue(node()["historyUnavailable"])
        archive.write_bytes(b"revision1")
        with patch("transcript.log_stream",side_effect=lambda p:io.BytesIO(data(self.root,"压缩历史"))) as read:
            self.assertEqual(node()["task"],"压缩历史")
            self.assertEqual(node()["state"],"done")
            self.assertEqual(read.call_count,1)
        archive.write_bytes(b"revision-two")
        with patch("transcript.log_stream",return_value=io.BytesIO(data(self.other,"不能显示"))):
            self.assertTrue(node()["historyUnavailable"])
            self.assertEqual(self.m.build()["events"],[])
            self.assertNotIn("不能显示",str(node()))
        archive.write_bytes(b"another-revision")
        with patch("transcript.log_stream",side_effect=OSError("corrupt")) as read:
            self.assertTrue(node()["historyUnavailable"])
            self.assertTrue(node()["historyUnavailable"])
            self.assertEqual(read.call_count,1)
        path.write_bytes(data(self.root,"正常实时文件"))
        with patch("transcript.log_stream") as read:
            self.assertEqual(node()["task"],"正常实时文件")
            read.assert_not_called()
        path.unlink()
        archive.unlink()
        self.assertTrue(node()["historyUnavailable"])
        self.assertEqual(self.m.build()["events"],[])
    def test_compacted_path_cannot_escape_session_folders(self):
        path=self.home/(self.root+".jsonl.zst")
        path.write_bytes(b"out-of-scope")
        self.modify("update threads set rollout_path=? where id=?",(str(path),self.root))
        with patch("transcript.log_stream") as read:
            self.assertTrue(self.m.build()["nodes"][0]["historyUnavailable"])
            read.assert_not_called()
    def test_creds_and_hidden_input(self):
        for text in ["","   ","<system>test","token=TEST_PLACEHOLDER","password: TEST_PLACEHOLDER",
                     "密钥：示例","a"*4001,"\u202eexample","bad\0control",None]:
            with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data(message=text))
    def test_closed_ancestor_blocks_branch(self):
        self.modify("update thread_spawn_edges set status='closed' where child_thread_id=?",(self.a,))
        for selected in (self.a,self.b):
            with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data(agent_id=selected))
    def test_duplicate_path(self):
        self.modify("insert into threads(id,agent_path,archived) values(?,'/root/alpha',0)",("other",))
        self.modify("insert into thread_spawn_edges values(?,'other','open')",(self.root,))
        with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data())
    def test_ambiguous_edges(self):
        self.modify("insert into thread_spawn_edges values(?,?,'open')",(self.other,self.a))
        with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data())
    def test_no_repeated_spawn(self):
        args=self.data()
        p=self.commands.prepare(self.m,args)
        self.modify("update threads set agent_path=? where id=?",(p["childPath"],self.b))
        with self.assertRaises(ValueError):self.commands.prepare(self.m,args)
    def test_revalidate_on_commit(self):
        args=self.data()
        args['ticket']=self.commands.prepare(self.m,args)['ticket']
        self.modify("update threads set archived=1 where id=?",(self.a,))
        with patch.object(controls,'enqueue') as send:
            with self.assertRaises(ValueError):self.commands.queue(self.m,args)
            send.assert_not_called()
    def test_tampered_expired_missing(self):
        with patch.object(controls,'enqueue') as send:
            for action in ['tamper','expire','missing']:
                args=self.data()
                plan=self.commands.prepare(self.m,args)
                if action!='missing':args['ticket']=plan['ticket']
                if action=='tamper':args['message']='changed'
                if action=='expire':self.commands.previews.clear()
                with self.assertRaises(ValueError):self.commands.queue(self.m,args)
            send.assert_not_called()
    def test_single_queue_and_ack(self):
        args=self.data(operation="direct",agent_id=self.root)
        p=self.commands.prepare(self.m,args)
        args['ticket']=p['ticket']
        with patch.object(controls,'enqueue',return_value="queued") as send:
            result=self.commands.queue(self.m,args)
            self.assertEqual(result['status'],'queued')
            self.assertEqual(send.call_args.args[2]['focus'],self.root)
            self.assertEqual(send.call_args.args[2]['prompt'],p['prompt'])
            with self.assertRaises(ValueError):self.commands.queue(self.m,args)
            with self.assertRaises(ValueError):self.commands.prepare(self.m,args)
            self.assertEqual(send.call_count,1)
        self.assertEqual(self.initial,self.state.read_bytes())
    def test_timeout_no_auto_resend(self):
        args=self.data(operation="direct",agent_id=self.root)
        args['ticket']=self.commands.prepare(self.m,args)['ticket']
        with patch.object(controls,'enqueue',side_effect=controls.Unconfirmed) as send:
            self.assertEqual(self.commands.queue(self.m,args)['status'],'unknown')
            with self.assertRaises(ValueError):self.commands.queue(self.m,args)
            send.assert_called_once()
    def test_spawn_has_no_host_or_queue_fallback(self):
        args=self.data()
        plan=self.commands.prepare(self.m,args)
        args['ticket']=plan['ticket']
        with self.assertRaises(ValueError):controls.enqueue(self.commands.cli,self.home,plan)
        with patch.object(controls,'enqueue') as enqueue,patch.object(self.commands.tasks,'submit') as start:
            with self.assertRaises(ValueError):self.commands.queue(self.m,args)
            args['ticket']=self.commands.prepare(self.m,args)['ticket']
            start.return_value={'status':'started','threadId':str(uuid4()),'requestId':args['request_id']}
            self.assertEqual(self.commands.run(self.m,args)['status'],'started')
            with self.assertRaises(ValueError):self.commands.run(self.m,args)
            with self.assertRaises(ValueError):self.commands.prepare(self.m,args)
            start.assert_called_once()
            enqueue.assert_not_called()
        self.assertEqual(self.initial,self.state.read_bytes())
    def test_spawn_ticket_binds_all_fields_and_branch(self):
        with patch.object(self.commands.tasks,'submit') as start:
            for change in [dict(title='更改名称'),dict(message='换一条任务'),dict(agent_id=self.b),
                           dict(focus=self.other),dict(operation='direct'),dict(request_id=str(uuid4()))]:
                args=self.data()
                args['ticket']=self.commands.prepare(self.m,args)['ticket']
                with self.assertRaises(ValueError):self.commands.run(self.m,{**args,**change})
            args=self.data()
            args['ticket']=self.commands.prepare(self.m,args)['ticket']
            self.modify("update thread_spawn_edges set status='closed' where child_thread_id=?",(self.a,))
            with self.assertRaises(ValueError):self.commands.run(self.m,args)
            start.assert_not_called()
    def test_missing_runtime_cannot_delegate(self):
        self.commands.cli=None
        with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data())
        self.assertFalse(self.commands.previews)
    def test_managed_parent_keeps_workspace_and_sandbox(self):
        from direct import Links
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""alter table threads add column thread_source text;
                alter table threads add column cwd text;
                alter table threads add column sandbox_policy text;
                alter table threads add column approval_mode text;
                create table thread_attachments(thread_id text,attachment_type text,identity_key text,payload text);""")
            links=Links(db)
            for writable,expected in ((None,"read-only"),(str(self.home/"elsewhere"),"read-only"),
                                      (str(self.home),"workspace-write")):
                entries=[dict(access="read",path=dict(type="special",value={"kind":"root"}))]
                if writable:entries.append(dict(access="write",path=dict(type="path",path=writable)))
                sandbox=dict(type="managed",file_system=dict(type="restricted",entries=entries))
                db.execute("update threads set cwd=?,sandbox_policy=?,approval_mode='on-request' where id=?",
                           (str(self.home),json.dumps(sandbox),self.a))
                params=links.workspace(self.a)
                self.assertEqual(params['sandbox'],expected)
                self.assertEqual(params['approvalPolicy'],'on-request')
                self.assertEqual(Path(params['cwd']),self.home)
    def test_native_target_not_accepted_by_independent_tool(self):
        args=self.data(operation="direct",agent_id=self.root)
        args["ticket"]=self.commands.prepare(self.m,args)["ticket"]
        with patch.object(self.commands.tasks,'submit') as start:
            with self.assertRaises(ValueError):self.commands.run(self.m,args)
            start.assert_not_called()
    def test_linked_child_and_manual_parent_queue(self):
        from direct import SOURCE, ATTACHMENT, binding
        child,req=str(uuid4()),str(uuid4())
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""alter table threads add column thread_source text;
                alter table threads add column cwd text;
                create table thread_attachments(thread_id text,attachment_type text,identity_key text,payload text);""")
            db.execute("insert into threads(id,thread_source,cwd,archived,name) values(?,?,?,0,'子任务')",(child,SOURCE,str(self.home)))
            db.execute("insert into thread_attachments values(?,?,?,?)",(child,ATTACHMENT,self.a,json.dumps(binding(self.a,child,req))))
            db.commit()
        node=next(n for n in self.m.build()['nodes'] if n['id']==child)
        self.assertTrue(node['independent'])
        self.assertEqual(node['parent'],self.a)
        self.assertEqual(node['startRequest'],req)
        self.assertEqual(Monitor(child,self.home,self.home).build()['root'],self.root)
        args=self.data(operation='direct',agent_id=child)
        plan=self.commands.prepare(self.m,args)
        self.assertEqual(plan['delivery'],'independent')
        self.assertEqual(plan['prompt'],args['message'])
        args=self.data(operation='report',agent_id=child)
        plan=self.commands.prepare(self.m,args)
        self.assertEqual(plan['delivery'],'parentQueue')
        self.assertEqual(plan['parentId'],self.a)
        args['ticket']=plan['ticket']
        with patch.object(controls,'enqueue',return_value='queued') as send:
            self.assertEqual(self.commands.queue(self.m,args)['status'],'queued')
            send.assert_called_once()
        self.modify("update thread_attachments set identity_key=? where thread_id=?",(self.other,child))
        self.assertNotIn(child,[n['id'] for n in self.m.build()['nodes']])
        with self.assertRaises(ValueError):self.commands.prepare(self.m,self.data(agent_id=child))
    def test_wrong_or_unknown_rpc_cannot_auto_approve(self):
        from direct import Session
        holder=Session.__new__(Session)
        packets=[]
        holder.send=packets.append
        for kind in ("item/commandExecution/requestApproval","item/fileChange/requestApproval",
                     "item/permissions/requestApproval","mcpServer/elicitation/request","item/tool/requestUserInput"):
            holder.decline(kind,34)
        self.assertEqual([p['result']['decision'] for p in packets[:2]],['decline']*2)
        self.assertEqual(packets[2]['result']['permissions'],{})
        self.assertEqual(packets[3]['result']['action'],'decline')
        self.assertIn('error',packets[4])
    def test_app_only_mcp(self):
        tools={t['name']:t for t in chat.dispatch("tools/list",{})['tools']}
        model_tools={t['name'] for t in tools.values() if t['_meta']['ui']['visibility']!=['app']}
        self.assertEqual(model_tools,{"review_agent_tree_children","guide_agent_tree_child"})
        self.assertFalse(chat.GUIDE['annotations']['readOnlyHint'])
        self.assertTrue(chat.REVIEW['annotations']['readOnlyHint'])
        self.assertFalse(chat.QUEUE['annotations']['readOnlyHint'])
        self.assertFalse(chat.RUN['annotations']['readOnlyHint'])
        self.assertTrue(chat.PREPARE['annotations']['readOnlyHint'])
        data=self.data()
        with patch.object(chat,'monitor_for',return_value=self.m),patch.object(chat,'commands',return_value=self.commands):
            for meta in ({},{'thread_id':self.other}):
                result=chat.dispatch("tools/call",dict(name=chat.PREPARE["name"],arguments=data,_meta=meta))
                self.assertTrue(result["isError"])
            with self.assertRaises(chat.RpcError):
                chat.dispatch("tools/call",dict(name=chat.PREPARE["name"],arguments=dict(data,command="no"),_meta={"threadId":self.root}))
            p=chat.dispatch("tools/call",dict(name=chat.PREPARE["name"],arguments=data,_meta={"threadId":self.root}))
            self.assertEqual(p['content'],[])
            self.assertEqual(p['_meta']['agentCommand']['agentId'],self.a)
    def test_message_directions_and_filter(self):
        def received(author,recipient):
            return {'type':'response_item','payload':dict(type='agent_message',author=author,recipient=recipient,
                      content=[{'type':'text','text':'Message Type: MESSAGE\nPayload:\n已核对'}])}
        a='/root/alpha'; b=a+'/beta'
        self.assertEqual(log_message(received(a,b),b)[0],'parent')
        self.assertEqual(log_message(received(b,a),a)[0],'child')
        self.assertEqual(log_message(received(b,a),b)[0],'upstream')
        self.assertIsNone(log_message(received(b,a),'/root/other'))
        p=dict(type='function_call',namespace='collaboration',name='send_message',channel='commentary')
        def sent(target,message='进度'):
            return log_message(dict(type='response_item',payload=dict(p,arguments=json.dumps(dict(target=target,message=message)))),b)
        self.assertEqual(sent(a)[:2],('upstream','进度'))
        self.assertIsNone(sent('/root'))
        self.assertIsNone(sent('/root/other'))
        self.assertNotIn("PLACEHOLDER",sent(a,"password: PLACEHOLDER")[1])
        p['channel']='analysis'
        self.assertIsNone(sent(a))
    def test_receipts_only_count_the_actual_parent(self):
        messages=self.home/"sessions"
        messages.mkdir()
        def append(node,author,recipient,channel="commentary"):
            filename=messages/(node+".jsonl")
            self.modify("update threads set rollout_path=? where id=?",(str(filename),node))
            record=dict(type="response_item",timestamp="2026-12-18T10:00:00Z",
                        payload=dict(type="agent_message",channel=channel,author=author,
                            recipient=recipient,content=[dict(type="encrypted_content",data="DO_NOT_EXPOSE")]))
            with filename.open('a',encoding='utf8') as f:f.write(json.dumps(record)+"\n")
        parent='/root/alpha';child=parent+'/beta'
        append(self.b,child,parent)
        append(self.a,child,parent,'analysis')
        append(self.a,'/root/missing',parent)
        append(self.root,child,'/root')
        self.assertFalse(any(n.get("reportedAt") for n in self.m.build()["nodes"]))
        append(self.a,child,parent)
        graph=self.m.build()
        self.assertEqual([n['id'] for n in graph['nodes'] if n.get('reportedAt')],[self.b])
        self.assertNotIn("DO_NOT_EXPOSE",json.dumps(graph))
        self.assertEqual(len([e for e in graph["events"] if e["kind"]=="receipt"]),1)
        self.assertEqual([e['agent'] for e in self.m.build(self.a)["events"] if e['kind']=="receipt"],[self.a])
        def restart(node):
            with (messages/(node+".jsonl")).open('a',encoding='utf8') as stream:
                stream.write(json.dumps(dict(type="event_msg",timestamp="2026-12-18T10:00:01Z",
                    payload=dict(type="task_started",turn_id=str(uuid4()))))+"\n")
        restart(self.b)
        self.assertFalse(any(n.get("reportedAt") for n in self.m.build()["nodes"]))
        restart(self.a)
        self.assertFalse(any(e["kind"]=="receipt" for e in self.m.build()["events"]))

    def test_edit_overlap_and_public_result(self):
        import time
        at=int(time.time()*1000)-5000
        sessions=self.home/"sessions"
        sessions.mkdir()
        self.modify("alter table threads add column cwd text",())
        def write(key,delta,kind,**kw):
            path=sessions/(key+".jsonl")
            with path.open("a",encoding="utf8") as stream:
                stream.write(json.dumps(dict(timestamp=at+delta,type="event_msg",payload=dict(type=kind,**kw)))+"\n")
        for index,(key,cwd,path) in enumerate([(self.root,r"D:\app","src/main.py"),(self.a,r"D:\app",r"d:\APP\src\MAIN.py"),(self.b,r"D:\other","src/main.py")]):
            self.modify("update threads set cwd=?,rollout_path=? where id=?",(cwd,str(sessions/(key+".jsonl")),key))
            write(key,0,"task_started",turn_id=str(uuid4()))
            write(key,100,"patch_apply_end",call_id="c",success=True,changes={path:{"type":"update","diff":"PRIVATE_DIFF"}})
        g=self.m.build()
        self.assertEqual(g["overlaps"],[{"file":"main.py","agents":[self.root,self.a]}])
        self.assertNotIn("PRIVATE_DIFF",str(g))
        write(self.root,200,"agent_message",phase="final_answer",channel="analysis",message="PRIVATE_THOUGHT")
        write(self.root,300,"agent_message",phase="final_answer",message="测试全部通过 password=HIDDEN_CREDENTIAL")
        write(self.root,400,"patch_apply_end",call_id="bad",success=False,changes={"failed.txt":{"type":"add"}})
        write(self.root,500,"turn_completed")
        g=self.m.build()
        self.assertEqual(g["overlaps"],[])
        root=g["nodes"][0]
        self.assertEqual(root["started"],at)
        self.assertEqual(root["files"],["main.py"])
        self.assertIn("测试全部通过",root["result"])
        for secret in ("PRIVATE_THOUGHT","HIDDEN_CREDENTIAL",r"D:\app"):
            self.assertNotIn(secret,str(g))
        write(self.root,600,"task_started",turn_id=str(uuid4()))
        self.assertNotIn("result",self.m.build()["nodes"][0])

    def test_paths_must_have_an_unambiguous_base(self):
        from monitor import edit_key
        self.assertIsNone(edit_key("main.py",None))
        self.assertIsNone(edit_key("D:local.py",r"D:\app"))
        self.assertEqual(edit_key(r".\src\a.py",r"\\?\D:\app"),edit_key("d:/app/src/a.py",None))
        self.assertNotEqual(edit_key("src/a.py","/tmp/One"),edit_key("src/a.py","/tmp/one"))
        self.assertNotEqual(edit_key("a.py","D:/one"),edit_key("a.py","D:/two"))

if __name__=="__main__":unittest.main()
