"""관공서 게시판에서 업무추진비 게시글의 첨부파일·본문 표를 내려받는다.

한국 인터넷에서 실행해야 한다(해외 IP는 대부분 차단됨).
게시판마다 구조가 달라서 sources.toml에 목록 주소와 규칙을 적는다.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path
from urllib.parse import urljoin, unquote

from .tables import SUPPORTED

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36"
ATTACH_HREF = re.compile(r"(down|download|filedown|atchfile|fileid|attach)", re.I)
ATTACH_EXT = re.compile(r"\.(pdf|hwpx?|xlsx?|xlsm|csv)\b", re.I)


def safe(s: str, n: int = 80) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", s)
    return re.sub(r"\s+", " ", s).strip()[:n]


class Collector:
    def __init__(self, raw_dir: Path, delay: float = 0.7, log=print):
        import requests

        self.s = requests.Session()
        self.s.headers["User-Agent"] = UA
        self.raw_dir = raw_dir
        self.delay = delay
        self.log = log

    def get(self, url, **kw):
        time.sleep(self.delay)
        r = self.s.get(url, timeout=30, **kw)
        r.raise_for_status()
        return r

    def soup(self, url):
        from bs4 import BeautifulSoup

        r = self.get(url)
        r.encoding = r.apparent_encoding if r.encoding in (None, "ISO-8859-1") else r.encoding
        return BeautifulSoup(r.text, "lxml"), r.text

    # ---- 1. 목록에서 게시글 찾기
    def posts(self, src: dict) -> list[tuple[str, str]]:
        title_re = re.compile(src.get("title_pattern", "업무추진비"))
        id_re = re.compile(src["post_id_pattern"]) if src.get("post_id_pattern") else None
        found: dict[str, str] = {}
        for page in range(1, int(src.get("pages", 3)) + 1):
            url = src["list_url"].format(page=page)
            soup, _ = self.soup(url)
            n_before = len(found)
            for a in soup.find_all("a"):
                title = re.sub(r"\s+", " ", a.get_text(" ")).strip()
                if not title_re.search(title):
                    continue
                href = a.get("href") or ""
                onclick = a.get("onclick") or ""
                if id_re:
                    m = id_re.search(href + " " + onclick)
                    if not m:
                        continue
                    post = src["post_url"].format(id=m.group(1))
                elif href and not href.startswith(("#", "javascript")):
                    post = urljoin(url, href)
                else:
                    continue
                found.setdefault(post, title)
            self.log(f"  목록 {page}쪽: 게시글 {len(found) - n_before}개")
            if len(found) == n_before and page > 1:
                break
        return list(found.items())

    # ---- 2. 게시글에서 첨부파일·본문 표 받기
    def fetch_post(self, src_name: str, url: str, title: str, done: set) -> int:
        from .tables import html_tables

        out_dir = self.raw_dir / src_name
        out_dir.mkdir(parents=True, exist_ok=True)
        soup, html = self.soup(url)
        n = 0
        # 본문에 표가 바로 있는 게시판
        if any(len(t) > 2 for t in html_tables(html)):
            p = out_dir / f"{safe(title)}__본문.html"
            if not p.exists():
                p.write_text(html, encoding="utf-8")
                n += 1
        for a in soup.find_all("a"):
            href = a.get("href") or ""
            text = a.get_text(" ").strip()
            if not (ATTACH_EXT.search(text) or ATTACH_EXT.search(href) or ATTACH_HREF.search(href)):
                continue
            if href.startswith(("#", "javascript", "mailto")) or not href:
                continue
            furl = urljoin(url, href)
            if furl in done or re.search(r"(preview|viewer|미리보기)", furl + text, re.I):
                continue
            try:
                r = self.get(furl)
            except Exception as e:  # noqa: BLE001
                self.log(f"    ! 받기 실패 {text or furl}: {e}")
                continue
            name = _filename(r, text)
            if Path(name).suffix.lower() not in SUPPORTED:
                continue
            p = out_dir / f"{safe(title)}__{safe(name, 120)}"
            p.write_bytes(r.content)
            done.add(furl)
            n += 1
            self.log(f"    + {p.name}")
        return n

    def run(self, sources: list[dict]):
        manifest = self.raw_dir / ".manifest.json"
        state = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else {"posts": [], "files": []}
        seen_posts, done = set(state["posts"]), set(state["files"])
        total = 0
        for src in sources:
            if not src.get("list_url"):
                self.log(f"[{src['name']}] list_url이 비어 있어 건너뜀")
                continue
            self.log(f"[{src['name']}] 목록 읽는 중…")
            for url, title in self.posts(src):
                if url in seen_posts:
                    continue
                self.log(f"  · {title}")
                try:
                    total += self.fetch_post(src["name"], url, title, done)
                    seen_posts.add(url)
                except Exception as e:  # noqa: BLE001
                    self.log(f"    ! 게시글 실패: {e}")
                manifest.write_text(json.dumps({"posts": sorted(seen_posts), "files": sorted(done)},
                                               ensure_ascii=False, indent=1), encoding="utf-8")
        self.log(f"새 파일 {total}개 저장 → {self.raw_dir}")
        return total


def _filename(r, fallback: str) -> str:
    cd = r.headers.get("Content-Disposition", "")
    m = re.search(r"filename\*=(?:UTF-8|utf-8)''([^;]+)", cd)
    if m:
        return unquote(m.group(1))
    m = re.search(r'filename="?([^";]+)"?', cd)
    if m:
        raw = m.group(1)
        for enc in ("utf-8", "cp949"):
            try:
                return unquote(raw.encode("latin-1").decode(enc))
            except (UnicodeDecodeError, UnicodeEncodeError):
                pass
        return unquote(raw)
    m = ATTACH_EXT.search(fallback)
    if m:
        return fallback[: m.end()]
    ct = r.headers.get("Content-Type", "")
    ext = ".pdf" if "pdf" in ct else ".xlsx" if "sheet" in ct else ".hwp" if "hwp" in ct else ".bin"
    return (fallback or "첨부") + ext
