"""Downloading media files and making posters/thumbnails with ffmpeg."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import requests

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
MAX_BYTES = 400 * 1024 * 1024


class MediaError(Exception):
    pass


def download(url: str, dest: Path, referer: str | None = None) -> Path:
    headers = {"User-Agent": UA}
    if referer:
        headers["Referer"] = referer
    with requests.get(url, headers=headers, stream=True, timeout=60) as r:
        if r.status_code != 200:
            raise MediaError(f"HTTP {r.status_code} downloading media")
        size = 0
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 16):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise MediaError("media file over 400 MB, skipped")
                f.write(chunk)
    if size == 0:
        raise MediaError("empty media file")
    return dest


def _run(args: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, text=True, timeout=600)


def probe(path: Path) -> dict:
    r = _run([
        "ffprobe", "-v", "error", "-print_format", "json",
        "-show_entries", "stream=codec_type,width,height:format=duration", str(path),
    ])
    try:
        info = json.loads(r.stdout or "{}")
    except json.JSONDecodeError:
        return {}
    video = next((s for s in info.get("streams", []) if s.get("codec_type") == "video"), {})
    has_audio = any(s.get("codec_type") == "audio" for s in info.get("streams", []))
    duration = info.get("format", {}).get("duration")
    return {
        "width": video.get("width"),
        "height": video.get("height"),
        "duration": round(float(duration), 2) if duration not in (None, "N/A") else None,
        "has_audio": has_audio,
    }


def faststart(src: Path, dest: Path) -> Path:
    """Move the mp4 index to the front so the browser can start playing before it all loads."""
    r = _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-c", "copy",
              "-movflags", "+faststart", str(dest)])
    if r.returncode != 0 or not dest.exists():
        return src
    return dest


def shrink_video(src: Path, dest: Path, max_side: int) -> Path:
    """Re-encode only when the video is bigger than max_side."""
    info = probe(src)
    w, h = info.get("width") or 0, info.get("height") or 0
    if max(w, h) <= max_side:
        return faststart(src, dest)
    scale = f"scale='if(gt(iw,ih),{max_side},-2)':'if(gt(iw,ih),-2,{max_side})'"
    r = _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", scale,
              "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
              "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(dest)])
    return dest if r.returncode == 0 and dest.exists() else faststart(src, dest)


def poster(video: Path, dest: Path) -> Path | None:
    for ss in ("1", "0"):
        r = _run(["ffmpeg", "-y", "-v", "error", "-ss", ss, "-i", str(video),
                  "-frames:v", "1", "-vf", "scale='min(1080,iw)':-2", "-q:v", "3", str(dest)])
        if r.returncode == 0 and dest.exists() and dest.stat().st_size > 0:
            return dest
    return None


def thumb(src: Path, dest: Path, width: int = 480) -> Path | None:
    r = _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-frames:v", "1",
              "-vf", f"scale='min({width},iw)':-2", "-q:v", "4", str(dest)])
    return dest if r.returncode == 0 and dest.exists() else None


def _fit(max_side: int) -> str:
    return f"scale='if(gt(iw,ih),min({max_side},iw),-2)':'if(gt(iw,ih),-2,min({max_side},ih))'"


def frames(video: Path, out_dir: Path, count: int = 6, max_side: int = 1080, prefix: str = "frame") -> list[Path]:
    """A few evenly spaced stills from a video."""
    duration = probe(video).get("duration") or 0
    if duration < 2:
        count = 1
    paths = []
    for i in range(count):
        t = duration * (i + 0.5) / count if duration else i
        dest = out_dir / f"{prefix}{i}.jpg"
        r = _run(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", str(video),
                  "-frames:v", "1", "-vf", _fit(max_side), "-q:v", "4", str(dest)])
        if r.returncode == 0 and dest.exists() and dest.stat().st_size > 0:
            paths.append(dest)
    return paths


def small_image(src: Path, dest: Path, max_side: int = 768) -> Path | None:
    """A JPEG copy no bigger than max_side, for sending to a model."""
    r = _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-frames:v", "1",
              "-vf", _fit(max_side), "-q:v", "4", str(dest)])
    return dest if r.returncode == 0 and dest.exists() and dest.stat().st_size > 0 else None


def audio(video: Path, dest: Path, max_seconds: float) -> Path | None:
    """The soundtrack as small 16 kHz mono MP3, or None when the video has no sound."""
    if not probe(video).get("has_audio"):
        return None
    r = _run(["ffmpeg", "-y", "-v", "error", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000",
              "-b:a", "32k", "-t", f"{max_seconds:.0f}", str(dest)])
    return dest if r.returncode == 0 and dest.exists() and dest.stat().st_size > 1000 else None


def extension_for(path: Path, default: str) -> str:
    head = path.read_bytes()[:16]
    if head[4:8] == b"ftyp":
        return ".mp4"
    if head.startswith(b"\xff\xd8"):
        return ".jpg"
    if head.startswith(b"\x89PNG"):
        return ".png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    if head.startswith(b"GIF8"):
        return ".gif"
    return default
