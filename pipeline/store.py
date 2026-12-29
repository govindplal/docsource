"""Where everything lives: a private R2 bucket, or a local folder for testing.

Layout (same in both):
  inbox/<file>              exports and link lists waiting to be read
  inbox/done/<file>         ones already read
  data/index.json           every saved post, with its text, AI notes and media keys
  data/queue.json           links found but not fetched yet
  data/state.json           last run, failures
  data/overrides.json       your manual "show as media / text" choices (written by the site)
  media/<platform>/<id>/... videos, images, posters, thumbnails
  people/<who>/...          the same again for each person the owner let in (lib/people.js)
"""
from __future__ import annotations

import json
import mimetypes
import shutil
from pathlib import Path

from . import config


class Store:
    def get_bytes(self, key: str) -> bytes | None: ...
    def put_bytes(self, key: str, data: bytes, content_type: str | None = None) -> None: ...
    def put_file(self, key: str, path: Path, content_type: str | None = None) -> None: ...
    def list(self, prefix: str) -> list[str]: ...
    def delete(self, key: str) -> None: ...

    def get_json(self, key: str, default=None):
        data = self.get_bytes(key)
        if data is None:
            return default
        return json.loads(data)

    def put_json(self, key: str, obj) -> None:
        self.put_bytes(
            key,
            json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
            "application/json; charset=utf-8",
        )

    def move(self, src: str, dst: str) -> None:
        data = self.get_bytes(src)
        if data is not None:
            self.put_bytes(dst, data)
            self.delete(src)


def _guess_type(key: str) -> str:
    return mimetypes.guess_type(key)[0] or "application/octet-stream"


class LocalStore(Store):
    def __init__(self, root: str | Path):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        path = (self.root / key).resolve()
        if self.root.resolve() not in path.parents and path != self.root.resolve():
            raise ValueError(f"key escapes store: {key}")
        return path

    def get_bytes(self, key):
        path = self._path(key)
        return path.read_bytes() if path.is_file() else None

    def put_bytes(self, key, data, content_type=None):
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def put_file(self, key, path, content_type=None):
        dest = self._path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, dest)

    def list(self, prefix):
        base = self._path(prefix.rstrip("/")) if prefix else self.root
        if not base.exists():
            return []
        return sorted(
            p.relative_to(self.root).as_posix() for p in base.rglob("*") if p.is_file()
        )

    def delete(self, key):
        path = self._path(key)
        if path.is_file():
            path.unlink()


class R2Store(Store):
    def __init__(self, account=None, key=None, secret=None, bucket=None):
        """The one in the settings, or someone's own (pipeline/own.py)."""
        import boto3
        from botocore.config import Config

        self.bucket = bucket or config.R2_BUCKET
        self.s3 = boto3.client(
            "s3",
            endpoint_url=f"https://{account or config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com",
            aws_access_key_id=key or config.R2_ACCESS_KEY_ID,
            aws_secret_access_key=secret or config.R2_SECRET_ACCESS_KEY,
            region_name="auto",
            config=Config(retries={"max_attempts": 5, "mode": "standard"}),
        )

    def get_bytes(self, key):
        try:
            return self.s3.get_object(Bucket=self.bucket, Key=key)["Body"].read()
        except self.s3.exceptions.NoSuchKey:
            return None

    def put_bytes(self, key, data, content_type=None):
        self.s3.put_object(
            Bucket=self.bucket, Key=key, Body=data, ContentType=content_type or _guess_type(key)
        )

    def put_file(self, key, path, content_type=None):
        self.s3.upload_file(
            str(path), self.bucket, key,
            ExtraArgs={"ContentType": content_type or _guess_type(key)},
        )

    def list(self, prefix):
        keys: list[str] = []
        for page in self.s3.get_paginator("list_objects_v2").paginate(
            Bucket=self.bucket, Prefix=prefix
        ):
            keys.extend(obj["Key"] for obj in page.get("Contents", []))
        return sorted(keys)

    def delete(self, key):
        self.s3.delete_object(Bucket=self.bucket, Key=key)


class Within(Store):
    """One person's part of the store, which looks like a whole one."""

    def __init__(self, store: Store, who: str):
        self.store, self.at = store, f"people/{who}/"

    def get_bytes(self, key):
        return self.store.get_bytes(self.at + key)

    def put_bytes(self, key, data, content_type=None):
        self.store.put_bytes(self.at + key, data, content_type or _guess_type(key))

    def put_file(self, key, path, content_type=None):
        self.store.put_file(self.at + key, path, content_type or _guess_type(key))

    def list(self, prefix):
        return [key[len(self.at):] for key in self.store.list(self.at + prefix)]

    def delete(self, key):
        self.store.delete(self.at + key)


def others(root) -> list[str]:
    """Everyone the owner let in. `root`: the whole store, not someone's part."""
    people = (root.get_json("auth/people.json", None) or {}).get("people") or {}
    return [who for who, p in people.items() if not p.get("out")]


def open_store() -> Store:
    """The library this run is about."""
    root = open_root()
    return Within(root, config.PERSON) if config.PERSON else root


def open_root() -> Store:
    if config.LOCAL_STORE:
        return LocalStore(config.LOCAL_STORE)
    missing = [
        name for name in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY")
        if not getattr(config, name)
    ]
    if missing:
        raise SystemExit(
            "No storage configured. Set LOCAL_STORE=<folder> for a local run, "
            f"or the R2 settings ({', '.join(missing)} missing)."
        )
    return R2Store()
