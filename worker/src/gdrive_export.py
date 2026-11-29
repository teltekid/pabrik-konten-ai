"""Ekspor 1 post ke Google Drive (struktur BULAN / [tgl-bulan-tahun] / [topik_jam]).

Dipicu via GitHub Actions (repository_dispatch: export_post_gdrive) atau workflow_dispatch.
Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, POST_ID, GDRIVE_FOLDER_ID,
     dan (OAuth user) GDRIVE_CLIENT_ID/SECRET/REFRESH_TOKEN atau GDRIVE_SERVICE_ACCOUNT_JSON.
"""
import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

import requests
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.http import MediaFileUpload
from supabase import create_client

MONTHS_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni",
             "Juli", "Agustus", "September", "Oktober", "November", "Desember"]
TZ = "Asia/Jakarta"
FOLDER_MIME = "application/vnd.google-apps.folder"


def log(msg: str) -> None:
    print(msg, flush=True)


def creds():
    cid = os.environ.get("GDRIVE_CLIENT_ID", "")
    csec = os.environ.get("GDRIVE_CLIENT_SECRET", "")
    rtok = os.environ.get("GDRIVE_REFRESH_TOKEN", "")
    if rtok and cid and csec:
        log("gdrive via OAuth user")
        return Credentials(
            token=None,
            refresh_token=rtok,
            token_uri="https://oauth2.googleapis.com/token",
            client_id=cid,
            client_secret=csec,
            scopes=["https://www.googleapis.com/auth/drive"],
        )
    sa = os.environ.get("GDRIVE_SERVICE_ACCOUNT_JSON", "")
    if sa:
        from google.oauth2 import service_account

        info = json.loads(sa)
        log("gdrive via service account")
        return service_account.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/drive"]
        )
    raise SystemExit("GDRIVE_* tidak dikonfigurasi (butuh OAuth refresh token atau service account)")


def sanitize(name: str) -> str:
    bad = '\\/:*?"<>|'
    out = "".join("_" if c in bad else c for c in (name or ""))
    return " ".join(out.split())[:80]


def ensure_folder(service, name: str, parent: str) -> str:
    safe = sanitize(name).replace("'", "\\'")
    q = f"name = '{safe}' and mimeType = '{FOLDER_MIME}' and '{parent}' in parents and trashed = false"
    res = service.files().list(q=q, fields="files(id,name)", spaces="drive").execute()
    files = res.get("files", [])
    if files:
        return files[0]["id"]
    body = {"name": sanitize(name), "mimeType": FOLDER_MIME, "parents": [parent]}
    return service.files().create(body=body, fields="id").execute()["id"]


def guess_mime(url: str) -> str:
    u = url.lower()
    if any(x in u for x in (".jpg", ".jpeg")):
        return "image/jpeg"
    if ".png" in u:
        return "image/png"
    if ".webp" in u:
        return "image/webp"
    if ".gif" in u:
        return "image/gif"
    if ".mp4" in u or ".m4v" in u:
        return "video/mp4"
    if ".mov" in u:
        return "video/quicktime"
    if ".webm" in u:
        return "video/webm"
    return "image/png"


def ext_for(mime: str) -> str:
    return {
        "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
        "image/gif": "gif", "video/mp4": "mp4", "video/quicktime": "mov",
        "video/webm": "webm",
    }.get(mime, "png")


def date_parts(post: dict) -> dict:
    raw = post.get("scheduled_at") or post.get("created_at") or datetime.utcnow().isoformat()
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except Exception:
        dt = datetime.utcnow()
    try:
        from zoneinfo import ZoneInfo

        dt = dt.astimezone(ZoneInfo(TZ))
    except Exception:
        pass
    y, m, d = dt.year, dt.month, dt.day
    return {
        "dmy": f"{d:02d}-{m:02d}-{y}",
        "month": f"{MONTHS_ID[m - 1]} {y}",
        "hhmm": f"{dt.hour:02d}{dt.minute:02d}",
    }


def build_txt(post: dict, media_names: list) -> str:
    lines = ["=== POSTINGAN INSTAGRAM ==="]
    if post.get("topic"):
        lines.append(f"Topik: {post['topic']}")
    lines.append(f"Tipe: {post.get('post_type') or 'image'}" + (f" ({post.get('slide_count')} slide)" if post.get("slide_count") else ""))
    if post.get("scheduled_at"):
        lines.append(f"Jadwal: {post['scheduled_at']}")
    lines += ["", "--- CAPTION ---", post.get("caption") or "(kosong)"]
    if post.get("hashtags"):
        lines += ["", "--- HASHTAG ---", " ".join(h if h.startswith("#") else f"#{h}" for h in post["hashtags"])]
    if post.get("first_comment"):
        lines += ["", "--- FIRST COMMENT ---", post["first_comment"]]
    if post.get("location"):
        lines += ["", f"Lokasi: {post['location']}"]
    if post.get("tags"):
        lines.append(f"Tags: {', '.join(post['tags'])}")
    if post.get("media_prompt"):
        lines += ["", "--- MEDIA PROMPT ---", post["media_prompt"]]
    if media_names:
        lines += ["", "--- FILE MEDIA ---"] + [f"{i + 1}. {n}" for i, n in enumerate(media_names)]
    return "\n".join(lines)


def main() -> int:
    post_id = os.environ.get("POST_ID", "").strip()
    if not post_id:
        log("POST_ID kosong")
        return 2
    folder_root = os.environ.get("GDRIVE_FOLDER_ID", "").strip()
    if not folder_root:
        log("GDRIVE_FOLDER_ID kosong")
        return 2

    supa = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    resp = supa.table("posts").select("*").eq("id", post_id).single().execute()
    post = resp.data
    if not post:
        log(f"post {post_id} tidak ditemukan")
        return 3

    service = build("drive", "v3", credentials=creds(), cache_discovery=False)
    parts = date_parts(post)
    month_id = ensure_folder(service, parts["month"], folder_root)
    date_id = ensure_folder(service, parts["dmy"], month_id)
    topic = sanitize(post.get("topic") or post.get("caption") or "post")[:60] or "post"
    post_id_folder = ensure_folder(service, f"{topic}_{parts['hhmm']}", date_id)
    log(f"folder post: {post_id_folder}")

    media_names = []
    uploaded = 0
    for i, url in enumerate(post.get("media_urls") or []):
        url = (url or "").strip()
        if not url:
            continue
        try:
            mime = guess_mime(url)
            r = requests.get(url, timeout=120)
            r.raise_for_status()
            fname = f"{i + 1:02d}_{sanitize(post.get('topic') or 'media')[:30]}.{ext_for(mime)}"
            with tempfile.NamedTemporaryFile(suffix="." + ext_for(mime), delete=False) as tf:
                tf.write(r.content)
                tmp = tf.name
            media = MediaFileUpload(tmp, mimetype=mime, resumable=False)
            service.files().create(body={"name": fname, "parents": [post_id_folder]}, media_body=media, fields="id").execute()
            Path(tmp).unlink(missing_ok=True)
            media_names.append(fname)
            uploaded += 1
            log(f"uploaded media {i + 1}: {fname}")
        except Exception as e:  # noqa: BLE001
            media_names.append(f"(gagal: {url[:60]})")
            log(f"gagal media {i + 1}: {e}")

    txt_name = f"{parts['dmy']}.txt"
    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as tf:
        tf.write(build_txt(post, media_names))
        txt_path = tf.name
    service.files().create(
        body={"name": txt_name, "mimeType": "text/plain", "parents": [post_id_folder]},
        media_body=MediaFileUpload(txt_path, mimetype="text/plain", resumable=False),
        fields="id",
    ).execute()
    Path(txt_path).unlink(missing_ok=True)

    try:
        supa.table("posts").update({"drive_exported_at": datetime.now(timezone.utc).isoformat()}).eq("id", post_id).execute()
        log("drive_exported_at diset")
    except Exception as e:  # noqa: BLE001
        log(f"gagal set drive_exported_at (non-fatal): {e}")

    link = f"https://drive.google.com/drive/folders/{post_id_folder}"
    log(f"EXPORT_OK {link} uploaded={uploaded}/{len(post.get('media_urls') or [])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())