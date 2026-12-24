"""The chat: what Claude Code is allowed, and how its answers reach the page. A stand-in plays Claude Code."""
import asyncio
import json
import os
import stat
import tempfile
import time
import unittest
from pathlib import Path

from pipeline import chat
from pipeline.store import LocalStore

SESSION = "11111111-2222-4333-8444-555555555555"
FAKE = """#!/usr/bin/env python3
import json, os, sys, time
args, said = sys.argv[1:], sys.stdin.read()
say = lambda **e: print(json.dumps(e), flush=True)
words = lambda t: say(type="stream_event", event={"type": "content_block_delta", "delta": {"type": "text_delta", "text": t}})
home = os.environ["CLAUDE_CONFIG_DIR"]
conf = json.load(open(args[args.index("--mcp-config") + 1]))
json.dump({"args": args, "said": said, "env": sorted(os.environ), "token": os.environ["CLAUDE_CODE_OAUTH_TOKEN"], "mcp": conf}, open(os.environ["PATH"].split(":")[0] + "/seen.json", "w"))
session = args[args.index("--resume" if "--resume" in args else "--session-id") + 1]
where = os.path.join(home, "projects", "".join(c if c.isalnum() else "-" for c in os.getcwd()))
os.makedirs(where, exist_ok=True)
file = os.path.join(where, session + ".jsonl")
turns = len(open(file).readlines()) if os.path.exists(file) else 0
assert bool(turns) == ("--resume" in args)
open(file, "a").write(said.replace("\\n", " ") + "\\n")
if "expired" in said:
    say(type="result", subtype="success", is_error=True, result="Failed to authenticate. API Error: 401 OAuth token has expired")
    sys.exit(1)
def limit():
    say(type="rate_limit_event", rate_limit_info={"status": "rejected", "resetsAt": 1798119200, "rateLimitType": "five_hour"})
    say(type="result", subtype="success", is_error=True, result="You've hit your 5-hour limit · resets 1:33pm (UTC)")
    sys.exit(1)
if "used up" in said:
    limit()
say(type="stream_event", event={"type": "content_block_start", "content_block": {"type": "text"}})
words("Turn %d. " % (turns + 1))
if "slowly" in said:
    time.sleep(20)
if "halfway" in said:
    limit()
say(type="assistant", message={"content": [{"type": "tool_use", "name": "mcp__docsource__tag", "input": {}}]})
if "after a change" in said:
    limit()
say(type="stream_event", event={"type": "content_block_start", "content_block": {"type": "text"}})
words("Done")
say(type="result", subtype="success", is_error=False, result="Done")
"""


class ChatTests(unittest.TestCase):
    def setUp(self):
        self.store = LocalStore(tempfile.mkdtemp())
        self.bin = Path(tempfile.mkdtemp())
        exe = self.bin / "claude"
        exe.write_text(FAKE)
        exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
        self.path = os.environ["PATH"]
        os.environ.update(PATH=f"{self.bin}:{self.path}", R2_SECRET_ACCESS_KEY="not for Claude")

    def tearDown(self):
        os.environ["PATH"] = self.path
        del os.environ["R2_SECRET_ACCESS_KEY"]

    async def say(self, text, **more):
        return [e async for e in chat.turn(self.store, "https://docsource.example", SESSION, text, more.get("about"), more.get("token", "tok"))]

    def seen(self):
        return json.loads((self.bin / "seen.json").read_text())

    def test_a_conversation(self):
        events = asyncio.run(self.say("Hello there"))
        self.assertEqual([e["t"] for e in events], ["start", "text", "doing", "text", "text", "done"])
        self.assertTrue(events[-1]["changed"])  # it tagged something, so the page looks again
        asyncio.run(self.say("And then?", about={"id": "x:1", "title": "A thing"}))
        self.assertIn("“A thing”, id x:1", self.seen()["said"])
        kept = self.store.get_json(f"data/chats/{SESSION}.json")
        self.assertEqual(kept["title"], "Hello there")
        self.assertEqual([m["text"] for m in kept["messages"]], ["Hello there", "Turn 1. \n\nDone", "And then?", "Turn 2. \n\nDone"])

    def test_what_it_may_do(self):
        asyncio.run(self.say("Hello"))
        seen, args = self.seen(), self.seen()["args"]
        self.assertEqual(args[args.index("--tools") + 1], "")  # none of its own
        self.assertIn("--strict-mcp-config", args)
        self.assertFalse({"move_to_bin", "save_link", "update_note", "restore"} & set(chat.TOOLS))
        self.assertNotIn("R2_SECRET_ACCESS_KEY", seen["env"])
        self.assertEqual(list(seen["mcp"]["mcpServers"]), ["docsource"])
        self.assertEqual(self.store.list("auth/agents/"), [])  # its way in ended with the answer

    def test_its_way_in(self):
        key, token = chat.let_in(self.store)
        conn = self.store.get_json(key)
        self.assertRegex(token, r"^dsk_[a-f0-9]{16}_[a-f0-9]{48}$")
        self.assertEqual((conn["kind"], conn["tools"]), ("chat", chat.TOOLS))
        self.assertLess(conn["access_until"], (time.time() + 600) * 1000)
        chat.sweep(self.store)
        self.assertTrue(self.store.list("auth/agents/"))  # still in use
        self.store.put_json(key, {**conn, "access_until": 1})
        chat.sweep(self.store)
        self.assertEqual(self.store.list("auth/agents/"), [])

    def test_when_it_goes_wrong(self):
        self.assertEqual([e.get("kind") for e in asyncio.run(self.say("expired"))], [None, "token", None])
        self.assertIsNone(self.store.get_json(f"data/chats/{SESSION}.json"))  # nothing was said, so nothing's kept
        os.environ["PATH"] = "/nowhere"  # it can't even start: nothing's kept, and someone else can answer
        self.assertTrue(asyncio.run(self.say("hi"))[1]["over"])
        os.environ["PATH"] = f"{self.bin}:{self.path}"
        self.assertIsNone(self.store.get_json(f"data/chats/{SESSION}.json"))
        self.assertEqual(asyncio.run(self.say("hi", token=""))[-1]["kind"], "token")
        # At the plan's limit someone else answers, so nothing's kept, unless something was changed already
        for said, over in (("used up", True), ("halfway", True), ("after a change", None)):
            error = next(e for e in asyncio.run(self.say(said)) if e["t"] == "error")
            self.assertEqual((error["kind"], error["until"], error.get("over")), ("limit", 1798119200000, over))
            self.assertEqual(self.store.get_json(f"data/chats/{SESSION}.json") is None, bool(over))
        self.assertEqual(chat.trouble("You're out of extra usage · resets 3pm")["kind"], "limit")
        self.assertEqual(chat.trouble("You've hit your limit · resets 3pm")["kind"], "limit")
        self.assertEqual(chat.trouble("API Error: 529 Overloaded")["kind"], "busy")

    def test_what_the_free_ai_said_reaches_claude(self):
        self.store.put_json(f"data/chats/{SESSION}.json", {"id": SESSION, "title": "T", "messages": [{"by": "you", "text": "How many?"}, {"by": "docsource", "text": "Forty"}]})
        asyncio.run(self.say("And now?"))
        self.assertIn("The library’s own AI: Forty", self.seen()["said"])
        asyncio.run(self.say("Again?"))
        self.assertNotIn("Forty", self.seen()["said"])

    def test_stopped_and_asked_again_at_once(self):
        async def both():
            first = chat.turn(self.store, "https://docsource.example", SESSION, "slowly", None, "tok")
            async for e in first:
                if e["t"] == "text":
                    break
            left = asyncio.create_task(anext(first, None))  # still going when the next message comes
            await asyncio.sleep(0)
            return await self.say("quick"), await left
        started = time.time()
        asyncio.run(both())
        self.assertLess(time.time() - started, 10)
        kept = self.store.get_json(f"data/chats/{SESSION}.json")["messages"]
        self.assertEqual([m["text"] for m in kept], ["slowly", "Turn 1. \n\n*Stopped*", "quick", "Turn 2. \n\nDone"])
