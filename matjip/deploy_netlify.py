"""web/ 폴더를 Netlify 사이트에 올린다.

  set NETLIFY_AUTH_TOKEN=토큰      (맥·리눅스는 export)
  python deploy_netlify.py

토큰: app.netlify.com → User settings → Applications → Personal access tokens
"""
from __future__ import annotations

import io
import os
import sys
import zipfile
from pathlib import Path

import requests

SITE_ID = "eac3bc3e-d6e1-48f0-be04-3fd5c7d36481"  # changwon-matjip.netlify.app
WEB = Path(__file__).resolve().parent / "web"
SKIP = {"share.html"}  # claude.ai 공유용 페이지는 올리지 않음


def main():
    token = os.environ.get("NETLIFY_AUTH_TOKEN")
    if not token:
        sys.exit("NETLIFY_AUTH_TOKEN 이 없습니다.")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for p in sorted(WEB.rglob("*")):
            if p.is_file() and p.name not in SKIP:
                z.write(p, p.relative_to(WEB).as_posix())
    r = requests.post(
        f"https://api.netlify.com/api/v1/sites/{SITE_ID}/deploys",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/zip"},
        data=buf.getvalue(), timeout=120,
    )
    r.raise_for_status()
    d = r.json()
    print(f"올림: {d.get('ssl_url') or d.get('url')}  (상태 {d.get('state')})")


if __name__ == "__main__":
    main()
