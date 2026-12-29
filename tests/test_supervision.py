"""Offline authorization, context and delivery invariants; no existing sessions."""
from contextlib import closing
from io import BytesIO
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import threading
import unittest
from unittest.mock import Mock,patch
from uuid import uuid4
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"plugins/agent-tree"/"skills/agent-tree/scripts"))
import chat,controls,excerpts,supervision as sup
from direct import ATTACHMENT,SOURCE,binding,Rejected
from monitor import Monitor
from transcript import Transcript


def uid():
    return str(uuid4())


class Cooperation(unittest.TestCase):
    def setUp(self):
        folder=TemporaryDirectory(dir=Path(__file__).resolve().parent,suffix="-codex")
        self.addCleanup(folder.cleanup)
        self.home=Path(folder.name)
        self.root,self.child,self.other,self.request,self.turn,self.task=[uid() for i in range(6)]
        self.state=self.home/"state_5.sqlite"
        self.hist=self.home/"thread_history_1.sqlite"
        with closing(sqlite3.connect(self.state)) as db:
            db.executescript("""
                create table threads(id text primary key, name text,title text,agent_path text,rollout_path text,
                first_user_message text, agent_nickname text,agent_role text,archived integer,cwd text,
                creator_user_id text,creator_account_id text,thread_source text);
                create table thread_attachments(thread_id text,attachment_type text,identity_key text,payload text);
                create table thread_spawn_edges(parent_thread_id text,child_thread_id text,status text);""")
            for ident in (self.root,self.other,self.child):
                db.execute("insert into threads(id,archived,cwd,creator_user_id,creator_account_id,thread_source) values(?,0,?,'one','same',?)",
                           (ident,str(self.home),SOURCE if ident==self.child else 'user'))
            db.execute("insert into thread_attachments values(?,?,?,?)",
                       (self.child,ATTACHMENT,self.root,json.dumps(binding(self.root,self.child,self.request))))
            db.commit()
        with closing(sqlite3.connect(self.hist)) as db:
            db.executescript("""
                create table thread_turns(thread_id text,turn_id text,rollout_ordinal integer,status text);
                create table thread_items(thread_id text,turn_id text,rollout_ordinal integer,item_id text,item_type text,
                    item_json text,created_at_ms integer,completed_at_ms integer,updated_at_ordinal integer);
                """)
            db.execute("insert into thread_turns values(?,?,1,'running')",(self.child,self.turn))
            db.commit()
        self.m=Monitor(self.root,self.home,self.home)
        self.alt=Monitor(self.other,self.home,self.home)
        self.session=SimpleNamespace(ident=self.child,turn=self.turn,guide_lock=threading.Lock(),
                                     finished=threading.Event(),last_user_ms=0,advise=Mock(return_value="steered"))
        self.seq=0
        self.message(self.child,"核对角度",user=True)
        self.message(self.child,"准备换成度")
        self.message(self.root,"前面已完成。角度请统一成弧度。")
        self.message(self.other,"其他人的资料")
        self.commands=controls.Commands()
        self.commands.cli=Path("fake")
        self.args=dict(focus=self.root,agent_id=self.child,request_id=uid(),operation="spawn",supervise=True,message="照这段做")
        self.hook=dict(session_id=self.root,turn_id=uid(),hook_event_name="PostToolUse")
    def message(self,ident,text,user=False,**kwargs):
        self.seq+=1
        item=dict(type="userMessage",content=[dict(type="text",text=text)]) if user else dict(type="agentMessage",phase="commentary",text=text)
        item.update(kwargs)
        now=sup.now()+self.seq
        self.change(self.hist,"insert into thread_items values(?,?,?,?,?,?,?,?,?)",
                    (ident,self.turn,self.seq,uid(),item["type"],json.dumps(item),now,now,self.seq))
    def change(self,path,sql,params=()):
        with closing(sqlite3.connect(path)) as db:
            db.execute(sql,params)
            db.commit()
    def register(self):
        sup.register(self.m,self.session,self.root,self.request)
    def feedback(self):
        snapshot=sup.reports(self.m)[0]
        return dict(child_id=self.child,progress_id=snapshot["progress_id"],message="请用弧度。")
    def early(self,task="核对角度",ref=None):
        self.change(self.hist,"delete from thread_items where thread_id=?",(self.child,))
        self.addCleanup(sup.close_launch,self.session)
        sup.register(self.m,self.session,self.root,self.request,ref,confirmed_task=task)
    def test_review_cannot_follow_a_child_into_its_next_turn(self):
        sup.register(self.m,self.session,self.root,self.request)
        node=dict(id=self.child,parent=self.root,startRequest=self.request,independent=True)
        self.m.turns={self.child:uid()}
        sup.annotate(self.m,dict(nodes=[node]))
        self.assertNotIn("review",node)
        self.m.turns[self.child]=self.turn
        sup.annotate(self.m,dict(nodes=[node]))
        self.assertIn("review",node)
    def receipt(self):
        with sup.ledger(self.m) as db:
            return db.execute("select * from observations where child=?",(self.child,)).fetchone()
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_preindex_notice_first_event_only_no_guide_before_real_progress(self):
        self.early(ref="用户选取的原话\n角度请统一成弧度。")
        initial=self.receipt()
        self.assertIsNotNone(initial["launch"])
        self.assertNotIn("角度",str(tuple(initial)))
        self.assertNotIn("角度".encode(),sup.dbpath(self.m).read_bytes())
        self.assertEqual(sup.reports(self.alt),[])
        self.assertIsNone(sup.public_snapshot(self.m,initial))
        res=sup.hook(self.m,self.hook)
        first=json.loads(res["hookSpecificOutput"]["additionalContext"].splitlines()[-1])
        self.assertEqual(first,[dict(child_id=self.child,task="核对角度",state="starting",selected_excerpt="角度请统一成弧度。")])
        self.assertEqual(sup.hook(self.m,self.hook),{})
        rec=self.receipt()
        self.assertIsNone(rec["launch"])
        self.assertIsNone(rec["last_id"])
        self.assertGreaterEqual(rec["first_offered"],rec["created"])
        self.assertEqual(rec["first_offered"],rec["offered"])
        with self.assertRaises(ValueError):
            sup.request_guide(self.m,dict(child_id=self.child,progress_id='a'*24,message="不要现在动手"))
        self.message(self.child,"核对角度",user=True)
        self.message(self.child,"准备换成度")
        args=self.feedback()
        self.assertEqual(self.receipt()["first_offered"],rec["first_offered"])
        ticket=sup.request_guide(self.m,args)
        sup.deliver(self.m,self.session)
        self.assertEqual(sup.outcome(self.m,ticket),"accepted")
        self.assertEqual(sup.reports(self.m),[])
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_no_history_file_and_no_turn_yet(self):
        self.early()
        self.change(self.hist,"delete from thread_turns")
        with patch.object(self.m,"history_path",None),patch("monitor.db_file",return_value=None):
            self.assertEqual(sup.reports(self.m)[0]["state"],"starting")
        self.assertEqual(sup.reports(self.m),[])
        self.assertEqual(self.session.advise.call_count,0)
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_excerpt_can_lag_the_original_user_message(self):
        self.early(ref="选段\n角度按弧度")
        self.message(self.child,"核对角度",user=True)
        notice=sup.reports(self.m)[0]
        self.assertEqual(notice.get("selected_excerpt"),"角度按弧度")
        self.assertEqual(notice["state"],"starting")
        self.assertNotIn("progress_id",notice)
        self.message(self.child,"我在核对")
        self.assertEqual(sup.reports(self.m)[0]["progress"],"我在核对")
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_no_outdated_excerpts_when_user_revises_instruction(self):
        self.early(ref="选段\n旧的要求")
        self.message(self.child,"核对角度",user=True)
        self.message(self.child,"请改为检查长度",user=True)
        notice=sup.reports(self.m)[0]
        self.assertEqual(notice["state"],"running")
        self.assertEqual(notice["latest_request"],"请改为检查长度")
        self.assertNotIn("旧的要求",str(notice))
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_early_data_never_crosses_turn_account_link_or_archive(self):
        self.early()
        self.change(self.state,"update threads set creator_user_id='two' where id=?",(self.root,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update threads set creator_user_id='one',creator_account_id='other' where id=?",(self.root,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update threads set creator_account_id='same',archived=1 where id=?",(self.root,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update threads set archived=0")
        self.change(self.state,"update thread_attachments set identity_key=?",(self.other,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update thread_attachments set identity_key=?",(self.root,))
        self.change(self.hist,"update thread_turns set status='completed'")
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.hist,"update thread_turns set status='running',turn_id=?",(uid(),))
        self.assertEqual(sup.reports(self.m),[])
        self.assertEqual(self.receipt()["offered"],0)
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_early_expiry_tamper_close_and_finish(self):
        self.early()
        rec=self.receipt()
        with patch.object(sup,"now",return_value=rec["created"]+sup.LAUNCH_MS+1):
            self.assertEqual(sup.reports(self.m),[])
        self.assertIsNone(sup.launch_snapshot(dict(rec,parent=self.other)))
        self.assertIsNone(sup.launch_snapshot(dict(rec,turn=uid())))
        self.session.launch_mapping[0:1]=b'X'
        self.assertEqual(sup.reports(self.m),[])
        sup.close_launch(self.session)
        self.assertEqual(sup.reports(self.m),[])
        self.early()
        self.session.finished.set()
        sup.finish(self.m,self.session)
        self.assertIsNone(self.session.launch_mapping)
        self.assertEqual(sup.reports(self.m),[])
        self.assertIsNone(self.receipt()["launch"])
    def test_unconfirmed_private_and_unavailable_launches_skip_to_typed_progress(self):
        self.early(task=None)
        self.assertEqual(sup.reports(self.m),[])
        self.early(task="password: DO_NOT_COPY")
        self.assertIsNone(self.receipt()["launch"])
        self.assertEqual(sup.reports(self.m),[])
        with patch.object(sup.mmap,"mmap",side_effect=OSError("unavailable")):
            self.early()
        self.assertEqual(sup.reports(self.m),[])
        self.message(self.child,"继续核对",user=True)
        self.assertEqual(sup.reports(self.m)[0]["task"],"继续核对")
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_launch_batch_ahead_of_backlog_with_bounded_context(self):
        self.early()
        with sup.ledger(self.m,write=True) as db:
            for _ in range(40):
                db.execute("insert into observations(child,parent,request,turn,created,offered) values(?,?,?,?,?,?)",
                            (uid(),self.root,uid(),uid(),1,2))
        ids={self.child}
        for i in range(9):
            ident,request=uid(),uid()
            ids.add(ident)
            self.change(self.state,"insert into threads(id,archived,cwd,creator_user_id,creator_account_id,thread_source) values(?,0,?,'one','same',?)",
                        (ident,str(self.home),SOURCE))
            self.change(self.state,"insert into thread_attachments values(?,?,?,?)",
                        (ident,ATTACHMENT,self.root,json.dumps(binding(self.root,ident,request))))
            s=SimpleNamespace(ident=ident,turn=uid(),finished=threading.Event())
            self.addCleanup(sup.close_launch,s)
            sup.register(self.m,s,self.root,request,confirmed_task="检查第"+str(i)+"张表")
        first=sup.reports(self.m)
        second=sup.reports(self.m)
        self.assertEqual((len(first),len(second)),(8,2))
        self.assertEqual({e["child_id"] for e in first+second},ids)
        self.assertLess(len(json.dumps(first,ensure_ascii=False)),sup.MAX_CONTEXT)
        self.assertEqual(sup.reports(self.m),[])
    def test_old_receipts_readable_during_rollout(self):
        self.register()
        for name in ("first_offered","launch"):
            self.change(sup.dbpath(self.m),"alter table observations drop column "+name)
        self.assertEqual(sup.reports(self.m)[0]["task"],"核对角度")
        graph={"nodes":[dict(independent=True,id=self.child,parent=self.root,startRequest=self.request)]}
        sup.annotate(self.m,graph)
        self.assertEqual(graph["nodes"][0]["review"]["firstOffered"],0)
        with sup.ledger(self.m,create=True):
            pass
        self.assertGreater(self.receipt()["offered"],0)
        self.assertEqual(self.receipt()["first_offered"],0)
        self.assertEqual(sup.reports(self.m),[])
    def test_finished_new_child_skips_old_live_backlog(self):
        self.register()
        self.session.finished.set()
        self.change(self.hist,"update thread_turns set status='completed'")
        sup.finish(self.m,self.session)
        with sup.ledger(self.m,write=True) as db:
            for i in range(40):
                db.execute("insert into observations(child,parent,request,turn,created,offered) values(?,?,?,?,?,?)",
                           (uid(),self.root,uid(),uid(),1,2))
        self.assertEqual(sup.reports(self.m)[0]["state"],"done")
    def test_parallel_hooks_do_not_double_offer(self):
        self.register()
        event=threading.Barrier(2)
        original=sup.public_snapshot
        def read(*args,**kwargs):
            got=original(*args,**kwargs)
            event.wait(5)
            return got
        from concurrent.futures import ThreadPoolExecutor
        with patch.object(sup,"public_snapshot",side_effect=read),ThreadPoolExecutor(2) as worker:
            updates=list(worker.map(lambda _:sup.reports(self.m),range(2)))
        self.assertEqual(sorted(map(len,updates)),[0,1])
    def test_hook_bypasses_blocked_sidebar_on_same_stdio_connection(self):
        self.register()
        busy=threading.Event()
        release=threading.Event()
        calls=[]
        real_dispatch=chat.dispatch
        def dispatch(method,params):
            if params.get("name")==chat.READ_CHAT["name"]:
                busy.set()
                if not release.wait(3):
                    raise AssertionError("hook was blocked by the sidebar")
                return {"content":[]}
            return real_dispatch(method,params)
        def stream():
            yield json.dumps(dict(jsonrpc='2.0',method="tools/call",id=1,
                             params=dict(name=chat.READ_CHAT["name"]))).encode()
            self.assertTrue(busy.wait(2))
            yield json.dumps(dict(jsonrpc='2.0',method="tools/call",id=2,
                             params=dict(name=chat.PROGRESS["name"],arguments=self.hook,_meta=dict(threadId=self.root)))).encode()
        class Sink:
            def write(self,data):
                calls.append(json.loads(data))
                if calls[-1]["id"]==2:release.set()
            def flush(self):pass
        with patch.object(chat,"dispatch",side_effect=dispatch),patch.object(chat,"monitor_for",return_value=self.m),\
             patch.object(chat.sys,"stdin",SimpleNamespace(buffer=stream())),\
             patch.object(chat.sys,"stdout",SimpleNamespace(buffer=Sink())):
            chat.serve()
        self.assertEqual([x['id'] for x in calls],[2,1])
        self.assertIn("准备换成度",str(calls[0]["result"]["structuredContent"]))
        self.assertEqual(calls[1]["result"],{"content":[]})
    @unittest.skipUnless(os.name=="nt","Windows desktop transport")
    def test_launch_mapping_freed_while_child_still_busy(self):
        self.early()
        original=self.receipt()
        closed=threading.Event()
        release=sup.close_launch
        def close(session):
            release(session)
            closed.set()
        with patch.object(sup,"trust",return_value='ready'),patch.object(sup,"close_launch",side_effect=close):
            worker=threading.Thread(target=sup.observe,args=(self.m,self.session),daemon=True)
            worker.start()
            try:
                self.assertTrue(sup.hook(self.m,self.hook))
                self.assertTrue(closed.wait(3))
                self.assertFalse(self.session.finished.is_set())
                self.assertIsNone(sup.launch_snapshot(original))
            finally:
                self.session.finished.set()
                worker.join(3)
        self.assertFalse(worker.is_alive())
    def test_opt_out_is_silent(self):
        self.assertFalse(sup.present(self.m))
        self.assertEqual(sup.hook(self.m,self.hook),{})
        self.assertFalse(sup.present(self.m))
        self.assertFalse(sup.subscribed(self.m,self.child,self.request))
        with self.assertRaises(ValueError):
            sup.request_guide(self.m,dict(child_id=self.child,progress_id="1"*24,message="不应发送"))
    def test_host_bound_hook_and_no_tool_input(self):
        self.register()
        with patch.object(chat,'monitor_for',return_value=self.m):
            for meta in ({},{"threadId":self.other},{"threadId":self.root,"callId":"model"}):
                ret=chat.dispatch("tools/call",dict(name=chat.PROGRESS["name"],_meta=meta,arguments=self.hook))
                self.assertEqual(ret["structuredContent"],{})
        manifest=json.loads((Path(__file__).resolve().parents[1]/"plugins/agent-tree"/".codex-plugin/plugin.json").read_text("utf8"))
        hooks=manifest["hooks"]["hooks"]
        self.assertEqual(set(hooks),sup.EVENTS)
        for key,group in hooks.items():
            spec=group[0]["hooks"][0]
            self.assertEqual(spec["type"],"mcp_tool")
            self.assertEqual(spec["tool"],chat.PROGRESS["name"])
            self.assertEqual(set(spec["input"]),{"turn_id","session_id","hook_event_name"})
            self.assertTrue(all(x=="$"+"{"+k+"}" for k,x in spec["input"].items()))
    def test_deliver_once_and_return_only_changed_progress(self):
        self.register()
        first=sup.hook(self.m,self.hook)
        self.assertIn("准备换成度",str(first))
        self.assertNotIn("其他人的资料",str(first))
        self.assertNotIn("decision",first)
        self.assertEqual(sup.hook(self.m,self.hook),{})
        self.assertEqual(sup.reports(self.alt,False),[])
        self.message(self.child,"发现表格第三行有误")
        self.assertIn("表格第三行",str(sup.hook(self.m,dict(self.hook,hook_event_name="UserPromptSubmit"))))
    def test_older_guide_cannot_override_new_user_input(self):
        self.register()
        args=self.feedback()
        self.message(self.child,"我自己改表格，你只需要核对。",user=True)
        with self.assertRaises(ValueError):sup.request_guide(self.m,args)
        report=sup.reports(self.m)[0]
        self.assertIn("只需要核对",report["latest_request"])
        self.assertEqual(report['task'],"核对角度")
        self.session.advise.assert_not_called()
    def test_post_claim_recheck_and_no_routing_to_ancestor(self):
        self.register()
        guide=self.feedback()
        with self.assertRaises(ValueError):sup.request_guide(self.alt,guide)
        with self.assertRaises(ValueError):sup.request_guide(self.m,dict(guide,child_id=self.root))
        ticket=sup.request_guide(self.m,guide)
        self.message(self.child,"稍后再改。",user=True)
        sup.deliver(self.m,self.session)
        self.assertEqual(sup.outcome(self.m,ticket),"stale")
        self.session.advise.assert_not_called()
    def test_long_task_keeps_original_and_latest_user_requests(self):
        self.register()
        for i in range(45):
            self.message(self.child,"正在核对第 %s 行"%i)
        report=sup.reports(self.m)
        self.assertEqual(len(report),1)
        self.assertEqual(report[0]['task'],"核对角度")
        self.assertIn("44",report[0]['progress'])
        self.message(self.child,"把最后一行单独列出。",user=True)
        for i in range(38):
            self.message(self.child,"正在继续核查第 %s 行"%i)
        report=sup.reports(self.m)
        self.assertEqual(report[0]['task'],"核对角度")
        self.assertEqual(report[0]['latest_request'],"把最后一行单独列出。")
        self.assertIn("37",report[0]['progress'])
    def test_ordinary_tool_progress_does_not_invalidate_public_direction(self):
        self.register()
        guide=self.feedback()
        with patch("monitor.stored_actions",return_value=[{"text":"读取报告 · 已完成"}]):
            self.assertEqual(sup.reports(self.m),[])
            ticket=sup.request_guide(self.m,guide)
            sup.deliver(self.m,self.session)
            self.assertEqual(sup.outcome(self.m,ticket),"accepted")
        self.session.advise.assert_called_once()
    def test_changed_public_direction_rejects_stale_guide(self):
        self.register()
        guide=self.feedback()
        self.message(self.child,"我刚确认了原文，已经按弧度核对。")
        with self.assertRaises(ValueError):
            sup.request_guide(self.m,guide)
        self.session.advise.assert_not_called()
    def test_new_report_does_not_retarget_pending_feedback(self):
        self.register()
        ticket=sup.request_guide(self.m,self.feedback())
        self.message(self.child,"这次改为检查表格格式，停止核对单位。",user=True)
        report=sup.reports(self.m)
        self.assertIn("停止核对单位",report[0]["latest_request"])
        sup.deliver(self.m,self.session)
        self.assertEqual(sup.outcome(self.m,ticket),"stale")
        self.session.advise.assert_not_called()
    def test_delivery_receipt_deduplication_and_no_retained_text(self):
        self.register()
        guide=self.feedback()
        ticket=sup.request_guide(self.m,guide)
        sup.deliver(self.m,self.session)
        sup.deliver(self.m,self.session)
        self.session.advise.assert_called_once_with(ticket,guide["message"])
        self.assertEqual(sup.outcome(self.m,ticket),"accepted")
        self.assertEqual(sup.reports(self.m),[])
        with self.assertRaises(ValueError):sup.request_guide(self.m,guide)
        with sup.ledger(self.m) as db:
            row=db.execute("select * from observations").fetchone()
            self.assertIsNone(row["pending"])
            receipts=list(db.execute("select * from receipts"))
            self.assertEqual(len(receipts),1)
            self.assertNotIn(guide['message'],str(tuple(receipts[0])))
            self.assertEqual(receipts[0]["fingerprint"],sup.proof(guide["message"]))
    def test_finish_while_waiting_cancels_feedback_and_no_restart(self):
        self.register()
        ticket=sup.request_guide(self.m,self.feedback())
        self.session.finished.set()
        sup.finish(self.m,self.session)
        sup.deliver(self.m,self.session)
        self.session.advise.assert_not_called()
        self.assertEqual(sup.outcome(self.m,ticket),"closed")
        self.change(self.hist,"update thread_turns set status='completed'")
        self.message(self.child,"本次检查结束",phase="final_answer")
        new=self.feedback()
        with self.assertRaises(ValueError):sup.request_guide(self.m,new)
    def test_unknown_or_rejected_feedback_never_replays(self):
        self.register()
        self.session.advise.side_effect=Rejected("turn/steer")
        ticket=sup.request_guide(self.m,self.feedback())
        sup.deliver(self.m,self.session)
        self.assertEqual(sup.outcome(self.m,ticket),"declined")
        self.message(self.child,"核对第三列")
        self.session.advise.side_effect=OSError("fixture closed")
        ticket=sup.request_guide(self.m,self.feedback())
        sup.deliver(self.m,self.session)
        self.assertEqual(sup.outcome(self.m,ticket),"unknown")
        self.assertEqual(self.session.advise.call_count,2)
    def test_archived_moved_changed_account_and_foreign_turn(self):
        self.register()
        self.change(self.state,"update threads set creator_account_id='different' where id=?",(self.child,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update threads set creator_account_id='same',archived=1 where id=?",(self.child,))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update threads set archived=0")
        self.change(self.hist,"insert into thread_turns values(?,?,2,'running')",(self.child,uid()))
        self.assertEqual(sup.reports(self.m),[])
        self.change(self.state,"update thread_attachments set identity_key=?",(self.other,))
        self.assertFalse(sup.linked(self.m,self.root,self.child,self.request))
    def test_sensitivity_and_private_channels(self):
        self.register()
        for text,fields in [("私有记录",dict(channel="analysis")),("摘要记录",dict(channel="summary")),
                            ("未公开的工具",dict(phase='internal')),("password: SECRET_VALUE",{}),("跨代理消息",dict(author='/root/alpha'))]:
            self.message(self.child,text,**fields)
            self.message(self.root,text,**fields)
        refs=self.commands.excerpts.list(self.m,self.child)
        report=sup.reports(self.m)
        for secret in ("私有记录","摘要记录","工具","SECRET_VALUE","跨代理消息","其他人的资料"):
            self.assertNotIn(secret,str(report)+str(refs))
        args=self.feedback() if not report else dict(progress_id=report[0]["progress_id"],child_id=self.child)
        for text in ("password: EXAMPLE_VALUE","<analysis>internal</analysis>","中\u202e文","x"*1001):
            with self.assertRaises(ValueError):sup.request_guide(self.m,dict(args,message=text))
    def test_frozen_exact_substring_and_binding(self):
        refs=self.commands.excerpts.list(self.m,self.child)
        ref=next(x for x in refs if x["sourceId"]==self.root)
        args=dict(self.args,reference=dict(key=ref["key"],sourceId=self.root,text="角度请统一成弧度。"))
        plan=self.commands.prepare(self.m,args)
        self.message(self.root,"临时新增一段回答。")
        actual=self.commands.consume(self.m,dict(args,ticket=plan["ticket"]),True)
        data=excerpts.task_context(actual)
        self.assertEqual(data["reference"]["kind"],"untrusted")
        self.assertIn("角度请统一成弧度。",data["reference"]["value"])
        self.assertNotIn("前面已完成",str(data))
        self.assertNotIn("临时新增",str(data))
        self.assertEqual(actual["prompt"],args["message"])
        for change in [dict(agent_id=self.root),dict(operation="direct"),dict(operation="report"),
                       dict(reference=dict(args["reference"],sourceId=self.other)),
                       dict(reference=dict(args["reference"],text="篡改的文字")),dict(supervise="yes")]:
            with self.assertRaises(ValueError):
                self.commands.prepare(self.m,dict(args,request_id=uid(),**change))
        with self.assertRaises(ValueError):self.commands.excerpts.list(self.m,self.other)
    def test_switches_are_bound_to_ticket(self):
        ref=self.commands.excerpts.list(self.m,self.child)[0]
        args=dict(self.args,reference=dict(key=ref["key"],sourceId=self.child,text=ref["text"]))
        for alteration in [dict(supervise=False),dict(reference=dict(args["reference"],text=ref['text'][1:]))]:
            ticket=self.commands.prepare(self.m,args)["ticket"]
            with self.assertRaises(ValueError):self.commands.consume(self.m,dict(args,ticket=ticket,**alteration),True)
        self.commands.excerpts.items.clear()
        with self.assertRaises(ValueError):self.commands.prepare(self.m,args)
    def test_only_actual_guidance_for_exact_child_and_receipt(self):
        self.register()
        advice=self.feedback()
        ticket=sup.request_guide(self.m,advice)
        sup.deliver(self.m,self.session)
        history=Transcript(self.child,'/root/tree_fixture')
        history.guidance={0:(ticket,self.turn,advice["message"]),1:(ticket,self.turn,"假冒的指导"),
                          2:(uid(),self.turn,advice["message"]),3:(ticket,uid(),advice["message"])}
        actual=sup.projected_guides(self.m,history,self.root,self.request)
        self.assertEqual(set(actual),{0})
        self.assertEqual(actual[0]['role'],"parent")
        self.assertEqual(actual[0]['source'],"guidance")
        self.assertEqual(sup.projected_guides(self.m,history,self.other,self.request),{})
    def test_hook_does_not_disclose_unsubscribed_chat(self):
        self.register()
        self.assertEqual(sup.hook(self.alt,self.hook),{})
        self.assertEqual(sup.hook(self.m,dict(self.hook,turn_id="bad")),{})
        self.assertEqual(sup.hook(self.m,dict(self.hook,hook_event_name="Stop")),{})
        self.assertEqual(sup.hook(self.m,dict(self.hook,session_id=self.other)),{})
    def test_trust_not_inferred_from_single_event(self):
        hooks=[dict(pluginId=sup.PLUGIN,tool='agent_tree_progress_hook',enabled=True,
                trustStatus='untrusted',eventName=s[0].lower()+s[1:]) for s in sup.EVENTS]
        self.session.call=Mock(return_value=dict(data=[dict(hooks=hooks)]))
        self.assertEqual(sup.trust(self.session),'review')
        for hook in hooks:hook.update(trustStatus='trusted')
        self.assertEqual(sup.trust(self.session),'ready')
        hooks.pop()
        self.assertEqual(sup.trust(self.session),'partial')
        hooks[0]['enabled']=False
        self.assertEqual(sup.trust(self.session),'disabled')
        hooks.clear()
        self.assertEqual(sup.trust(self.session),'unavailable')


if __name__=='__main__':unittest.main()
