"""Tell the site where an app on Modal is: `python cloud/publish.py [app] [key in R2]`. lib/modal.js reads it."""
import json
import os
import sys

import boto3
import modal

app, key = (sys.argv[1:] + ["docsource-brain", "config/modal.json"])[:2] if len(sys.argv) != 2 else sys.exit(__doc__)
url = modal.Function.from_name(app, "web").get_web_url().rstrip("/")
s3 = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                  aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                  aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name="auto")
bucket = os.environ.get("R2_BUCKET") or "docsource"
try:
    now = json.loads(s3.get_object(Bucket=bucket, Key=key)["Body"].read())
except s3.exceptions.NoSuchKey:
    now = {}
s3.put_object(Bucket=bucket, Key=key, Body=json.dumps({**now, "url": url}).encode(), ContentType="application/json")
print(f"The site now uses {app} at {url}")
