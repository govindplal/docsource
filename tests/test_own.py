"""Setting up someone's own account, with stand-ins for Cloudflare and Modal."""
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from pipeline import config, own
from pipeline.store import LocalStore, Within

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
        name = (body.get("json") or {}).get("name")
        self.made[f"{path}/{name}" if name and method == "POST" and "d1" not in path else path] = {"uuid": "db1", "subdomain": "docsource-x", **body}
        return Answer(200, {"success": True, "result": self.made.get(path) or {}})


class Own(unittest.TestCase):
    def setUp(self):
        self.dir, self.hers, self.said = tempfile.mkdtemp(), LocalStore(tempfile.mkdtemp()), []
        self.root = LocalStore(self.dir)
        self.root.put_json(own.file_of(WHO), {"account": "acc", "id": "tid", "token": TOKEN, "state": "setting up", "at": time.time() * 1000})
        code = Path(tempfile.mkdtemp()) / "index.js"
        code.write_text("export default {}")
        had = {n: getattr(config, n) for n in ("PERSON", "LOCAL_STORE", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "SITE_URL", "CF_AI_TOKEN")}
        self.addCleanup(lambda: [setattr(config, n, v) for n, v in had.items()])
        config.PERSON, config.LOCAL_STORE = WHO, self.dir
        for p in (mock.patch.object(own, "CODE", code), mock.patch.object(own.time, "sleep"), mock.patch("builtins.print", lambda *a, **_: self.said.append(" ".join(map(str, a)))),
                  mock.patch.object(own, "R2Store", lambda *a: self.hers), mock.patch.object(own.requests, "request", self.ask), mock.patch.object(own.requests, "post", self.ask_site)):
            p.start()
            self.addCleanup(p.stop)
        self.calls = []

    def ask(self, method, url, **more):
        self.calls.append((method, url, more))
        return Answer(200, {})

    def ask_site(self, url, json=None, headers=None, timeout=0):
        self.calls.append(("POST", url, {"json": json, "headers": headers}))
        return Answer(200, {"success": True, "memories": [{"n": 1, "id": "m_1", "text": "likes tea"}], "about_you": []})

    def connect(self, account):
        with mock.patch.object(own.requests, "Session", lambda: mock.Mock(headers={}, request=account.request)):
            own.connect()
        return self.root.get_json(own.file_of(WHO))

    def test_sets_it_up_and_moves_what_was_there(self):
        old = Within(self.root, WHO)
        old.put_json("data/index.json", {"items": [1]})
        old.put_bytes("media/up/1/0.jpg", b"PHOTO")
        old.put_json("search/state.json", {"posts": {}})
        account = Account()
        now = self.connect(account)
        self.assertEqual((now["state"], now["live"], now["moving"], now["url"]), ("ready", True, False, "https://docsource.docsource-x.workers.dev"))
        about = json.loads(account.made["workers/scripts/docsource"]["files"]["metadata"][1])
        self.assertEqual({b["name"]: b["type"] for b in about["bindings"]}, {"MEDIA": "r2_bucket", "DB": "d1", "VECTORS": "vectorize", "AI": "ai", "KEY": "secret_text", "WHO": "plain_text", "HOME": "plain_text"})
        self.assertEqual(account.made["vectorize/v2/indexes/docsource-search"]["json"]["config"], {"dimensions": 256, "metric": "cosine"})
        self.assertEqual(self.hers.get_bytes("media/up/1/0.jpg"), b"PHOTO")
        self.assertIsNone(self.hers.get_bytes("search/state.json"))  # so everything is indexed again, there
        self.assertEqual(old.get_bytes("media/up/1/0.jpg"), b"PHOTO")  # nothing is deleted
        self.assertTrue(any(c[2].get("json", {}) and c[2]["json"].get("put", {}).get("memories") for c in self.calls if c[2].get("json")))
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
        self.assertEqual(account.asked, ["GET d1/database?name=docsource", "PUT workers/scripts/docsource"])

    def test_a_problem_is_told_and_nothing_is_lost(self):
        Within(self.root, WHO).put_json("data/index.json", {"items": [1]})
        with self.assertRaises(SystemExit) as stopped:
            self.connect(Account(broken="vectorize"))
        now = self.root.get_json(own.file_of(WHO))
        self.assertEqual((now["state"], now.get("live")), ("problem", None))
        self.assertIn("not allowed", now["why"])
        self.assertNotIn("not allowed", str(stopped.exception))
        own.become()
        self.assertEqual(config.PERSON, WHO)  # still with the owner
        self.root.put_json(own.file_of(WHO), {**now, "state": "setting up"})
        self.assertEqual(self.connect(Account())["state"], "ready")  # and again, once it's mended

    def test_no_sync_while_its_being_set_up(self):
        with self.assertRaises(SystemExit) as stopped:
            own.become()
        self.assertEqual(stopped.exception.code, 0)
        old = Within(self.root, WHO)
        old.put_json("data/state.json", {"running": {"updated_at": time.time()}})
        naps = []
        with mock.patch.object(own.time, "sleep", lambda s: (naps.append(s), len(naps) == 3 and old.put_json("data/state.json", {}))):
            own._wait_for_sync(old)
        self.assertEqual(len(naps), 3)

    def test_a_cancelled_token_is_told_and_isnt_a_failure(self):
        self.root.put_json(own.file_of(WHO), {"account": "acc", "id": "tid", "token": TOKEN, "state": "ready", "live": True, "url": "https://w", "key": "k"})
        gone = Exception("no")
        gone.response = {"Error": {"Code": "AccessDenied"}}
        with mock.patch.object(own, "open_root", mock.Mock(side_effect=[self.root, mock.Mock(get_json=mock.Mock(side_effect=gone))])), self.assertRaises(SystemExit) as stopped:
            own.become()
        self.assertEqual(stopped.exception.code, 0)
        now = self.root.get_json(own.file_of(WHO))
        self.assertEqual((now["state"], now["live"]), ("problem", True))
        self.assertIn("Make a new one", now["why"])

    def test_the_owners_modal_works_in_their_account(self):
        from cloud import brain
        opened = []

        def client(_, endpoint_url, aws_access_key_id, aws_secret_access_key, region_name):
            opened.append((endpoint_url, aws_access_key_id, aws_secret_access_key))
            body = mock.Mock(read=lambda: json.dumps({"live": True, "account": "acc", "id": "tid", "token": TOKEN}))
            return mock.Mock(get_object=mock.Mock(return_value={"Body": body}))
        with mock.patch("boto3.client", client), mock.patch.dict("os.environ", {"R2_ACCOUNT_ID": "mine", "R2_ACCESS_KEY_ID": "k", "R2_SECRET_ACCESS_KEY": "s"}):
            theirs, mine = brain.R2(WHO), brain.R2()
        self.assertEqual((theirs.at, theirs.bucket, mine.at), ("", "docsource", ""))
        self.assertEqual(opened, [("https://mine.r2.cloudflarestorage.com", "k", "s"), ("https://acc.r2.cloudflarestorage.com", "tid", own.secret_of(TOKEN)), ("https://mine.r2.cloudflarestorage.com", "k", "s")])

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
