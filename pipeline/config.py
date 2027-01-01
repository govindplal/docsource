"""Settings, all read from environment variables (GitHub secrets in Actions, a .env file locally)."""
import os
from pathlib import Path


def _load_dotenv() -> None:
    env_file = Path(__file__).resolve().parent.parent / ".env"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()


def env(name: str, default: str | None = None) -> str | None:
    value = os.environ.get(name)
    return value if value not in (None, "") else default


# Whose library this run is about (lib/people.js): empty is the owner's. Everyone has a run of their own (.github/workflows/sync.yml)
PERSON = env("PERSON", "")

# AI: Cloudflare Workers AI, free daily allowance. Through the site's own AI binding by default
# (no token needed: the sync proves itself with a key in R2), or straight to the API if CF_AI_TOKEN is set
SITE_URL = env("SITE_URL", "https://docsource.pages.dev").rstrip("/")
CF_AI_TOKEN = env("CF_AI_TOKEN")
CF_SPEECH_MODEL = env("CF_SPEECH_MODEL", "@cf/openai/whisper-large-v3-turbo")
CF_VISION_MODEL = env("CF_VISION_MODEL", "@cf/google/gemma-4-26b-a4b-it")
# Speech is billed by the minute, so only the first minutes of long videos are transcribed
MAX_AUDIO_MINUTES = float(env("MAX_AUDIO_MINUTES", "8"))

# Notion pages come in when this is set: a personal access token (or an internal connection's, for some pages only)
# It's the owner's: anyone else's is with their library (config/notion.json)
NOTION_TOKEN = None if PERSON else env("NOTION_TOKEN")
# Whose public repositories say what the owner is working on (pipeline/code.py). GitHub sets this itself in Actions
CODE_OF = None if PERSON else env("GITHUB_REPOSITORY_OWNER")
NOTION_MINUTES = float(env("NOTION_MINUTES", "30"))  # at most this long a run, the rest next time

R2_ACCOUNT_ID = env("R2_ACCOUNT_ID")
R2_ACCESS_KEY_ID = env("R2_ACCESS_KEY_ID")
R2_SECRET_ACCESS_KEY = env("R2_SECRET_ACCESS_KEY")
R2_BUCKET = env("R2_BUCKET", "docsource")
CF_ACCOUNT_ID = env("CF_ACCOUNT_ID", R2_ACCOUNT_ID)

# Point this at a folder to run everything without R2 (local testing)
LOCAL_STORE = env("LOCAL_STORE")

# A run stops starting new posts after this many minutes (GitHub allows 6 hours a job)
RUN_MINUTES = float(env("RUN_MINUTES", "320"))
# Posts worked on at the same time (Instagram requests still go one at a time, IG_DELAY apart)
WORKERS = int(env("WORKERS", "4"))
MAX_ITEMS_PER_RUN = int(env("MAX_ITEMS_PER_RUN", "100000"))
MAX_ANALYSES_PER_RUN = int(env("MAX_ANALYSES_PER_RUN", "100000"))
# Seconds to wait between Instagram requests, to stay under its anonymous rate limit
IG_DELAY = float(env("IG_DELAY", "4"))
# Give up on a post after this many failed attempts (across runs)
MAX_ATTEMPTS = int(env("MAX_ATTEMPTS", "5"))
# Longest video side kept, in pixels (720p reels are 720x1280)
MAX_VIDEO_SIDE = int(env("MAX_VIDEO_SIDE", "1280"))

# Search index (D1 + Vectorize through the site). On for the real sync; off for local test runs
# unless SEARCH=1 is set. A run spends at most this many minutes on it and continues next time
SEARCH = env("SEARCH", "0" if LOCAL_STORE else "1") == "1"
SEARCH_MINUTES = float(env("SEARCH_MINUTES", "40"))
