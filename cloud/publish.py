"""Tell the site where the Modal endpoint is: config/modal.json in R2 (functions/api/instruct.js reads it)."""
import json
import os

import boto3
import modal

url = modal.Function.from_name("docsource-brain", "web").get_web_url()
s3 = boto3.client("s3", endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                  aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                  aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name="auto")
s3.put_object(Bucket=os.environ.get("R2_BUCKET") or "docsource", Key="config/modal.json",
              Body=json.dumps({"url": url.rstrip("/")}).encode(), ContentType="application/json")
print(f"The site now plans on Modal: {url}")
