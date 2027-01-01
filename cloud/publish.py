"""Tell the site about an app on Modal, in R2: `python cloud/publish.py [app] [key]`. For the chat, where it is
(lib/modal.js reads it). For what watches posts, that there is one (pipeline/run.py and functions/api/meta.js do)."""
import json
import os
import sys

import boto3
import modal

app, key = (sys.argv[1:] + ["docsource-brain", "config/modal.json"])[:2] if len(sys.argv) != 2 else sys.exit(__doc__)
s3 = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                  aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                  aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name="auto")
bucket = os.environ.get("R2_BUCKET") or "docsource"
if app == "docsource-brain":
    now = {"watches": True}
else:
    try:
        now = json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
    except s3.exceptions.NoSuchKey:
        now = {}
    now["url"] = modal.Function.from_name(app, "web").get_web_url().rstrip("/")
s3.put_object(Bucket=bucket, Key=key, Body=json.dumps(now).encode(), ContentType="application/json")
print(f"The site now uses {app}")
