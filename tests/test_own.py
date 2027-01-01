"""Setting up someone's own account, with stand-ins for Cloudflare and Modal."""
import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from pipeline import config, own
from pipeline.store import LocalStore

WHO, TOKEN = "aaaaaaaa", "cfat_secret"


class Answer:
    def __init__(self, status, body):
        self.status_code, self.ok, self.body, self.text = status, status < 400, body, ""

    def json(self):
        return self.body


class Account:
    """Enough of a Cloudflare account: what was made in it, and what it was asked."""

    def __init__(self, broken=None):
        self.made, self.asked, self.broken = {}, [], broken

    def request(self, method, url, timeout=0, **body):
        path = url.split("/accounts/")[1].split("/", 1)[1]
        self.asked.append(f"{method} {path}")
        if self.broken and self.broken in path:
            return Answer(403, {"success": False, "errors": [{"message": "not allowed"}]})
        if method == "GET":
            if path.startswith("d1/database?"):
                return Answer(200, {"success": True, "result": [{"name": "docsource", "uuid": "db1"}] if "d1/database" in self.made else []})
            found = self.made.get(path)
            return Answer(200, {"success": True, "result": found}) if found else Answer(404, {"success": False, "errors": [{"message": "none"}]})
        name = isinstance(body.get("json"), dict) and body["json"].get("name")
        self.made[f"{path}/{name}" if name and method == "POST" and "d1" not in path else path] = {"uuid": "db1", "subdomain": "docsource-x", **body}
        return Answer(200, {"success": True, "result": self.made.get(path) or {}})


class Own(unittest.TestCase):
    def setUp(self):
        self.dir, self.said = tempfile.mkdtemp(), []
        self.root = LocalStore(self.dir)
        self.root.put_json(own.file_of(WHO), {"account": "acc", "id": "tid", "token": TOKEN, "state": "setting up", "at": time.time() * 1000})
        code = Path(tempfile.mkdtemp()) / "index.js"
        code.write_text("export default {}")
        had = {n: getattr(config, n) for n in ("PERSON", "LOCAL_STORE", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "SITE_URL", "CF_AI_TOKEN")}
        self.addCleanup(lambda: [setattr(config, n, v) for n, v in had.items()])
        config.PERSON, config.LOCAL_STORE = WHO, self.dir
        for p in (mock.patch.object(own, "CODE", code), mock.patch.object(own.time, "sleep"), mock.patch("builtins.print", lambda *a, **_: self.said.append(" ".join(map(str, a)))),
                  mock.patch.object(own.requests, "request", self.ask), mock.patch.object(own.requests, "post", self.ask_site)):
            p.start()
            self.addCleanup(p.stop)
        self.calls = []

    def ask(self, method, url, **more):
        self.calls.append((method, url, more))
        return Answer(200, {})

    def ask_site(self, url, json=None, headers=None, timeout=0):
        self.calls.append(("POST", url, {"json": json, "headers": headers}))
        return Answer(200, {"success": True})

    def connect(self, account):
        with mock.patch.object(own.requests, "Session", lambda: mock.Mock(headers={}, request=account.request)):
            own.connect()
        return self.root.get_json(own.file_of(WHO))

    def test_sets_it_up(self):
        account = Account()
        now = self.connect(account)
        self.assertEqual((now["state"], now["live"], now["url"]), ("ready", True, "https://docsource.docsource-x.workers.dev"))
        about = json.loads(account.made["workers/scripts/docsource"]["files"]["metadata"][1])
        self.assertEqual({b["name"]: b["type"] for b in about["bindings"]}, {"MEDIA": "r2_bucket", "DB": "d1", "VECTORS": "vectorize", "AI": "ai", "KEY": "secret_text", "WHO": "plain_text", "HOME": "plain_text"})
        self.assertEqual(account.made["vectorize/v2/indexes/docsource-search"]["json"]["config"], {"dimensions": 256, "metric": "cosine"})
        code = account.made["workers/scripts/docsource"]["files"]
        self.assertIn(about["main_module"], code)
        self.assertIn('from "./index.js"', code[about["main_module"]][1].decode())  # the clock, around the site's functions
        self.assertEqual(account.made["workers/scripts/docsource/schedules"]["json"], [{"cron": "7-59/10 * * * *"}])
        self.assertTrue(self.calls[-1][1].endswith("/api/start"))
        for secret in (TOKEN, now["key"], "acc", "workers.dev"):
            self.assertNotIn(secret, "\n".join(self.said))  # the log is public
        # From now on a sync is about their own account, and a second time only the code is new
        own.become()
        self.assertEqual((config.PERSON, config.R2_ACCOUNT_ID, config.R2_BUCKET, config.SITE_URL), ("", "acc", "docsource", now["url"]))
        config.PERSON = ""
        with mock.patch.object(own.requests, "Session", lambda: mock.Mock(headers={}, request=account.request)):
            self.root.put_json("auth/people.json", {"people": {WHO: {"email": "a@b.c"}}})
            account.asked.clear()
            own.update()
        self.assertEqual(account.asked, ["GET d1/database?name=docsource", "PUT workers/scripts/docsource", "PUT workers/scripts/docsource/schedules"])

    def test_a_problem_is_told_and_can_be_mended(self):
        with self.assertRaises(SystemExit) as stopped:
            self.connect(Account(broken="vectorize"))
        now = self.root.get_json(own.file_of(WHO))
        self.assertEqual((now["state"], now.get("live")), ("problem", None))
        self.assertIn("not allowed", now["why"])
        self.assertNotIn("not allowed", str(stopped.exception))
        self.root.put_json(own.file_of(WHO), {**now, "state": "setting up"})
        self.assertEqual(self.connect(Account())["state"], "ready")  # and again, once it's mended

    def test_the_owners_account_is_refused(self):
        account = Account()
        with mock.patch.object(own.config, "R2_ACCOUNT_ID", "acc"), self.assertRaises(SystemExit):
            self.connect(account)
        now = self.root.get_json(own.file_of(WHO))
        self.assertEqual((now["state"], now.get("live"), account.asked), ("problem", None, []))
        self.assertIn("Connect one of your own", now["why"])

    def test_a_cancelled_token_is_told_and_isnt_a_failure(self):
        self.root.put_json(own.file_of(WHO), {"account": "acc", "id": "tid", "token": TOKEN, "state": "ready", "live": True, "url": "https://w", "key": "k"})
        gone = Exception("no")
        gone.response = {"Error": {"Code": "AccessDenied"}}
        with mock.patch.object(own, "open_store", mock.Mock(side_effect=[self.root, mock.Mock(get_json=mock.Mock(side_effect=gone))])), self.assertRaises(SystemExit) as stopped:
            own.become()
        self.assertEqual(stopped.exception.code, 0)
        now = self.root.get_json(own.file_of(WHO))
        self.assertEqual((now["state"], now["live"]), ("problem", True))
        self.assertIn("Make a new one", now["why"])

    def test_the_owners_modal_is_never_used_for_them(self):
        def started(**env):
            with mock.patch.dict("os.environ", env, clear=True), mock.patch("modal.Function.from_name") as job:
                own.rules()
                return job.return_value.spawn.called and os.environ["MODAL_TOKEN_ID"]
        mine = {"MODAL_TOKEN_ID": "owners", "MODAL_TOKEN_SECRET": "s"}
        for state in (None, {"live": True}, {"live": True, "modal": {"id": "ak", "secret": "as", "state": "setting up"}}):
            if state:
                self.root.put_json(own.file_of(WHO), state)
            self.assertFalse(started(**mine))
        self.root.put_json(own.file_of(WHO), {"live": True, "modal": {"id": "ak", "secret": "as", "state": "ready", "live": True}})
        self.assertEqual(started(**mine), "ak")
        with mock.patch.object(config, "PERSON", ""):
            self.assertEqual(started(**mine), "owners")  # the owner's own
            self.assertFalse(started())

    def test_modal_gets_only_their_own_keys(self):
        self.root.put_json(own.file_of(WHO), {"account": "acc", "id": "tid", "token": TOKEN, "state": "ready", "live": True, "url": "https://w", "key": "k", "modal": {"id": "ak-1", "secret": "as-1", "state": "setting up"}})
        ran = []

        def run(step, env=None, **_):
            ran.append((step[1], env))
            return mock.Mock(returncode=0)
        with mock.patch.dict("os.environ", {"R2_SECRET_ACCESS_KEY": "OWNERS", "MODAL_TOKEN_SECRET": "OWNERS"}), mock.patch.object(own.subprocess, "run", run):
            own.connect()
        self.assertEqual([r[0] for r in ran], ["secret", "deploy", "cloud/publish.py"])
        for _, env in ran:
            self.assertNotIn("OWNERS", env.values())
            self.assertEqual((env["MODAL_TOKEN_SECRET"], env["R2_ACCOUNT_ID"], env["SITE_URL"]), ("as-1", "acc", "https://w"))
        self.assertTrue(self.root.get_json(own.file_of(WHO))["modal"]["live"])


if __name__ == "__main__":
    unittest.main()
