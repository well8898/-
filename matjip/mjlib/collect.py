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


def title_month(title: str) -> str:
    """제목에서 집행 연월(가장 늦은 달)을 'YYYY-MM'으로. '2026년 7~12월' → '2026-12'. 모르면 ''."""
    m = re.search(r"(20\d{2})\s*[년.\-]?\s*(\d{1,2})\s*(?:월)?\s*(?:[~∼\-]\s*(\d{1,2})\s*월)?", title)
    if not m:
        return ""
    mo = int(m.group(3) or m.group(2))
    return f"{m.group(1)}-{mo:02d}" if 1 <= mo <= 12 else ""


def safe(s: str, n: int = 80) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n\t]+', " ", s)
    return re.sub(r"\s+", " ", s).strip()[:n]


class Collector:
    def __init__(self, raw_dir: Path, delay: float = 0.7, log=print, verbose: bool = False):
        import requests

        self.s = requests.Session()
        self.s.headers["User-Agent"] = UA
        self.raw_dir = raw_dir
        self.delay = delay
        self.log = log
        self.verbose = verbose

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
        since = str(src.get("since", ""))  # "2026-06" → 2026년 6월 이후 게시글만
        found: dict[str, str] = {}
        old_pages = 0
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
                if since and title_month(title) and title_month(title) < since:
                    continue
                found.setdefault(post, title)
            if page % 10 == 0 or page == 1:
                self.log(f"  목록 {page}쪽까지: 게시글 {len(found)}개")
            if len(found) == n_before and page > 1:
                old_pages += 1
                if old_pages >= 3:  # 연속 3쪽 동안 새 글이 없으면 끝
                    break
            else:
                old_pages = 0
        return list(found.items())

    # ---- 2. 게시글에서 첨부파일·본문 표 받기
    def fetch_post(self, src_name: str, url: str, title: str, done: set, attach_re=None) -> int:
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
            if attach_re is not None:
                if not attach_re.search(href):
                    continue
            elif not (ATTACH_EXT.search(text) or ATTACH_EXT.search(href) or ATTACH_HREF.search(href)):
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
            if self.verbose:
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
            attach_re = re.compile(src["attach_pattern"]) if src.get("attach_pattern") else None
            posts = self.posts(src)
            todo = [(u, t) for u, t in posts if u not in seen_posts]
            self.log(f"  게시글 {len(posts)}개 중 새로 받을 것 {len(todo)}개")
            for k, (url, title) in enumerate(todo, 1):
                if k % 50 == 0:
                    self.log(f"  … {k}/{len(todo)}")
                try:
                    total += self.fetch_post(src["name"], url, title, done, attach_re)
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
