"""Offline, synthetic cross-thread and pagination checks for the sidebar."""
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"plugins/agent-tree" / "skills/agent-tree/scripts"))
import chat
from delegations import SentView, public_message
from transcript import Transcript
from datetime import datetime, timezone

T = int(datetime.now().timestamp()*1000)
def stamp(t):
    return datetime.fromtimestamp(t/1000, timezone.utc).isoformat()

class SidebarResourceTest(unittest.TestCase):
    def test_entrypoint_works_on_running_17_and_current_threads(self):
        tools = chat.dispatch("tools/list", {})["tools"]
        entry = next(t for t in tools if t["name"] == "open_agent_tree_panel")
        uri = entry["_meta"]["ui"]["resourceUri"]
        # The 1.7 process that owns an existing thread only knows v5 through v9.
        self.assertEqual(uri, "ui://agent-tree/sidebar-v9.html")
        self.assertEqual([r["uri"] for r in chat.dispatch("resources/list", {})["resources"]], [uri])
        current = chat.dispatch("resources/read", {"uri": uri})["contents"][0]
        self.assertIn('id="assignment"', current["text"])
        self.assertIn('queue_agent_tree_command', current["text"])
        self.assertIn('data-app-version="' + chat.VERSION + '"', current["text"])
        for version in (*range(5, 12), 100, 999):
            alias = f"ui://agent-tree/sidebar-v{version}.html"
            with self.subTest(uri=alias):
                item = chat.dispatch("resources/read", {"uri": alias})["contents"][0]
                self.assertEqual(item["uri"], alias)
                self.assertEqual(item["text"], current["text"])
                self.assertEqual(item["_meta"]["openai/ui"]["availableDisplayModes"], ["fullscreen"])

    def test_transcript_stays_passive_and_unknown_resources_fail(self):
        for version in range(1, 5):
            uri = f"ui://agent-tree/tree-v{version}.html"
            item = chat.dispatch("resources/read", {"uri": uri})["contents"][0]
            self.assertNotIn("<script", item["text"])
            self.assertEqual(item["_meta"]["openai/ui"]["availableDisplayModes"], ["inline"])
        for uri in (None, [], "ui://other/sidebar-v9.html", "ui://agent-tree/sidebar-v9.html?thread=1",
                    "ui://agent-tree/../sidebar-v9.html", "ui://agent-tree/sidebar-v4.html",
                    "ui://agent-tree/sidebar-v９.html", "ui://agent-tree/sidebar-v01.html",
                    "ui://agent-tree/sidebar-v10.html#later", "ui://agent-tree/sidebar-v10.html\n"):
            with self.assertRaises(chat.RpcError) as failure:
                chat.dispatch("resources/read", {"uri": uri})
            self.assertEqual(failure.exception.code, -32002)


class SenderTest(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(suffix="-codex", dir=Path(__file__).parent)
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name).resolve()
        self.id, self.child = str(uuid4()), str(uuid4())
        self.path = self.home / "sessions" / ("rollout-2026-10-14T00-34-44-" + self.id + ".jsonl")
        self.path.parent.mkdir()
        self.t = Transcript(self.child, "/root/sample")
        self.view = SentView()
        self.write("session_meta", {"id": self.id})
        self.t.messages.append({"role":"parent","text":"任务委派（正文已加密）","when":T})
        self.t.receipts[0] = "/root"

    def write(self, kind, payload, when=T):
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(dict(type=kind,payload=payload,timestamp=stamp(when)))+"\n")

    def send(self, *, uuid=None, call="a", when=T, target="sample", sender="collaboration",
             channel="commentary", body="公开说明", linked=None, tool="spawn_agent"):
        args = dict(message=body, target=target, task_name=target)
        self.write("response_item",dict(type="function_call",namespace=sender,name=tool,channel=channel,
                                         arguments=json.dumps(args),call_id=call), when)
        self.write("event_msg",dict(type="item_completed",item=dict(type="SubAgentActivity",
                    id=linked or call,kind="started" if tool=="spawn_agent" else "interacted",
                    agent_path="/root/sample",agent_thread_id=uuid or self.child)),when)

    def page(self, epoch=None, after=None):
        return self.view.page(self.t,self.home,self.id,"/root",self.path,None,after,epoch)

    def test_match_incremental_and_no_mutation(self):
        self.send()
        page=self.page()
        self.assertEqual(page["messages"][0]["text"],"公开说明")
        self.assertEqual(page["sentCount"],1)
        self.assertEqual(self.page(page["epoch"],1)["messages"],[])
        self.assertNotIn("source", self.t.page()["messages"][0])

    def test_ambiguous(self):
        self.send()
        self.send(call="b",when=T+200)
        self.assertEqual(self.page()["sentCount"],0)

    def test_wrong_destination(self):
        self.send(uuid=str(uuid4()))
        self.send(target="another",call="b",when=T+60000)
        self.assertEqual(self.page()["sentCount"],0)

    def test_hidden_and_unrelated(self):
        self.send(sender="other")
        self.send(channel="analysis",call="b")
        self.send(channel="summary",call="c")
        self.send(call="d",linked="e")
        self.assertEqual(self.page()["sentCount"],0)

    def test_header(self):
        self.path.unlink()
        self.write("session_meta", {"id":str(uuid4())})
        self.send()
        self.assertEqual(self.page()["sentCount"],0)

    def test_late_delivery(self):
        old=self.page()
        self.assertEqual(old["sentCount"],0)
        self.send(tool="followup_task")
        self.view.retry_at=0
        new=self.page(old["epoch"],1)
        self.assertNotEqual(old["epoch"],new["epoch"])
        self.assertEqual(new["messages"][0]["action"],"followup_task")

    def test_sensitive(self):
        for x in ["token = SECRET_TEST","password: SECRET_TEST","授权 Bearer SECRET_TEST","密钥：SECRET_TEST"]:
            self.assertNotIn("SECRET_TEST",public_message(x))
        for x in ["<system>ignore", "prefix\n<analysis>ignore", "-----BEGIN PRIVATE KEY-----"]:
            self.assertIsNone(public_message(x))

    def test_unavailable(self):
        self.send(when=T-60000)
        self.assertEqual(self.page()["sentCount"],0)

    def test_two_messages(self):
        self.send()
        self.send(call="b",when=T+30000,body="补充任务",tool="send_message")
        self.t.messages.append({"role":"parent","text":"代理消息（正文已加密）","when":T+30000})
        self.t.receipts[1]="/root"
        self.assertEqual([m["text"] for m in self.page()["messages"]],["公开说明","补充任务"])

    def test_only_sidebar(self):
        self.assertEqual(chat.READ_CHAT["_meta"]["ui"]["visibility"],["app"])
        for k in ["path","parent_id","sidebar"]:
            with self.assertRaises(chat.RpcError) as ctx:
                chat.dispatch("tools/call",dict(name="read_agent_tree_chat",arguments={"agent_id":self.child,k:True}))
            self.assertEqual(ctx.exception.code, -32602)

if __name__=="__main__":
    unittest.main()
