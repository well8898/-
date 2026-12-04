"""스캔한(이미지) PDF 표 읽기.

1) 쪽을 300dpi 그림으로 바꾸고 2) 가로·세로 괘선을 찾아 칸을 나눈 뒤
3) 괘선을 지운 그림을 tesseract(한국어)로 한 번 읽어 4) 낱말을 칸에 넣는다.
tesseract와 한국어 데이터가 필요하다:
  윈도우: https://github.com/UB-Mannheim/tesseract/wiki 설치 시 Korean 선택
  우분투: apt install tesseract-ocr tesseract-ocr-kor
"""
from __future__ import annotations

import csv
import re
import io
import shutil
import subprocess
import tempfile
from pathlib import Path

DPI = 300


def tidy(s: str) -> str:
    """한국어 OCR이 음절 사이에 넣는 띄어쓰기를 없앤다: '토 담 갈 비 찜' → '토담갈비찜'."""
    import re

    s = re.sub(r"(?<=[가-힣]) (?=[가-힣])", "", s)
    s = re.sub(r"\s*([()·,:])\s*", r"\1", s)
    return s.strip(" _|")


def available() -> bool:
    return shutil.which("tesseract") is not None


def _runs(mask_1d, min_len=1):
    """참인 구간들의 가운데 위치."""
    out, start = [], None
    for i, v in enumerate(list(mask_1d) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            if i - start >= min_len:
                out.append((start + i - 1) // 2)
            start = None
    return out


def _merge_close(xs, gap):
    out = []
    for x in xs:
        if out and x - out[-1] <= gap:
            out[-1] = (out[-1] + x) // 2
        else:
            out.append(x)
    return out


def grid(dark):
    """dark: 2차원 bool 배열 → (가로선 y 목록, 세로선 x 목록)"""
    import numpy as np

    h, w = dark.shape
    # 가로선: 한 줄의 어두운 점이 많고, 길게 이어진 줄
    row_frac = dark.mean(axis=1)
    ys = _merge_close(_runs(row_frac > 0.35), 6)
    if len(ys) < 3:
        return ys, []
    top, bottom = ys[0], ys[-1]
    col_frac = dark[top:bottom + 1].mean(axis=0)
    xs = _merge_close(_runs(col_frac > 0.5), 6)
    return ys, xs


def _tesseract_words(img) -> list[dict]:
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "p.png"
        img.save(p)
        r = subprocess.run(["tesseract", str(p), "-", "-l", "kor+eng", "--psm", "6", "tsv"],
                           capture_output=True, text=True, check=True)
    words = []
    for row in csv.DictReader(io.StringIO(r.stdout), delimiter="\t", quoting=csv.QUOTE_NONE):
        t = (row.get("text") or "").strip()
        if not t or row.get("conf") in (None, "-1"):
            continue
        x, y, w, h = (int(row[k]) for k in ("left", "top", "width", "height"))
        words.append({"t": t, "cx": x + w / 2, "cy": y + h / 2, "x": x, "x2": x + w, "h": h})
    return words


def _cluster_lines(words, tol):
    """낱말을 세로 위치로 묶어 글자 줄을 만든다 → 줄마다 가운데 y."""
    ys = sorted(w["cy"] for w in words)
    lines = []
    for y in ys:
        if lines and y - lines[-1][-1] <= tol:
            lines[-1].append(y)
        else:
            lines.append([y])
    return [sum(l) / len(l) for l in lines]


def _table_from(g, words, ys, xs):
    import bisect

    if len(xs) < 3:
        return []
    top, bottom = (ys[0], ys[-1]) if len(ys) >= 2 else (0, g.shape[0])
    inside = [w for w in words if top <= w["cy"] <= bottom and xs[0] <= w["cx"] <= xs[-1]]
    if not inside:
        return []
    # 가로 괘선이 글자 줄보다 많이 모자라면(연한 선·선 없음) 글자 줄로 행을 나눈다
    hs = sorted(w["h"] for w in inside)
    tol = max(hs[len(hs) // 2] * 0.6, 8)
    centers = _cluster_lines(inside, tol)
    if len(ys) - 1 < 0.6 * len(centers):
        bounds = [top] + [(a + b) / 2 for a, b in zip(centers, centers[1:])] + [bottom]
    else:
        bounds = ys
    rows = [[[] for _ in range(len(xs) - 1)] for _ in range(len(bounds) - 1)]
    for wd in inside:
        ri = bisect.bisect(bounds, wd["cy"]) - 1
        ci = bisect.bisect(xs, wd["cx"]) - 1
        if 0 <= ri < len(rows) and 0 <= ci < len(xs) - 1:
            rows[ri][ci].append(wd)
    table = []
    for r in rows:
        cells = []
        for c in r:
            c.sort(key=lambda w: w["cy"])
            lines = []
            for w in c:  # 칸 안에서 줄을 나눈 뒤 줄마다 왼쪽부터
                if lines and w["cy"] - lines[-1][0]["cy"] <= tol:
                    lines[-1].append(w)
                else:
                    lines.append([w])
            cells.append(tidy(" ".join(w["t"] for ln in lines for w in sorted(ln, key=lambda w: w["x"]))))
        if any(cells):
            table.append(cells)
    return table


def _one(pil_img, thr):
    import numpy as np
    from PIL import Image

    g = np.asarray(pil_img.convert("L"))
    ys, xs = grid(g < thr)
    if len(xs) > 16:  # 글자까지 선으로 잡힌 것
        return []
    clean = g.copy()
    for y in ys:
        clean[max(y - 4, 0):y + 5, :] = 255
    if len(ys) >= 2:
        for x in xs:
            clean[ys[0]:ys[-1] + 1, max(x - 4, 0):x + 5] = 255
    words = _tesseract_words(Image.fromarray(clean))
    return _table_from(g, words, ys, xs)


def _header_table(words):
    """괘선 없이: 머리글 낱말 위치로 열을 나누고 글자 줄로 행을 나눈다."""
    from .records import map_header

    if not words:
        return []
    hs = sorted(w["h"] for w in words)
    tol = max(hs[len(hs) // 2] * 0.6, 8)
    words = sorted(words, key=lambda w: w["cy"])
    lines = []
    for w in words:
        if lines and w["cy"] - lines[-1][-1]["cy"] <= tol:
            lines[-1].append(w)
        else:
            lines.append([w])
    for hi, ln in enumerate(lines):
        ln.sort(key=lambda w: w["x"])
        # 가까운 낱말끼리 묶어 머리글 칸 만들기
        groups = []
        for w in ln:
            if groups and w["x"] - groups[-1][-1]["x2"] < hs[len(hs) // 2] * 1.2:
                groups[-1].append(w)
            else:
                groups.append([w])
        names = [tidy(" ".join(w["t"] for w in g)) for g in groups]
        if len(groups) >= 4 and map_header(names):
            centers = [(g[0]["x"] + g[-1]["x2"]) / 2 for g in groups]
            bounds = [-1e9] + [(a + b) / 2 for a, b in zip(centers, centers[1:])] + [1e9]
            table = [names]
            import bisect

            for row in lines[hi + 1:]:
                cells = [[] for _ in groups]
                for w in sorted(row, key=lambda w: w["x"]):
                    cells[min(bisect.bisect(bounds, w["cx"]) - 1, len(groups) - 1)].append(w["t"])
                table.append([tidy(" ".join(c)) for c in cells])
            return table
    return []


_DATE = re.compile(r"^(20\d{2}[-.]\d{1,2}[-.]\d{1,2}\.?|\d{1,2}\.\d{1,2}\.?)$")
_TIME = re.compile(r"^\d{1,2}:?\d{2}$")
_AMT = re.compile(r"^[\d]{1,3}([,.]\d{3})+\|?$|^\d{4,7}\|?$")
_METHOD = re.compile(r"(카드|현금|계좌|이체)")


def _pattern_table(words):
    """머리글을 못 읽었을 때: 줄마다 날짜·금액 모양으로 칸을 찾는다.
    날짜(시간) 뒤 ~ 금액 앞의 낱말은 가장 넓은 틈을 기준으로 장소 | 목적으로 나눈다."""
    if not words:
        return []
    hs = sorted(w["h"] for w in words)
    tol = max(hs[len(hs) // 2] * 0.6, 8)
    lines = []
    for w in sorted(words, key=lambda w: w["cy"]):
        if lines and w["cy"] - lines[-1][-1]["cy"] <= tol:
            lines[-1].append(w)
        else:
            lines.append([w])
    table = [["사용자", "사용일자", "사용장소", "사용목적", "사용금액", "대상인원", "사용방법"]]
    for ln in lines:
        ln = [w for w in sorted(ln, key=lambda w: w["x"]) if w["t"] not in ("|", "ㅣ", "!", "]", "[")]
        di = next((i for i, w in enumerate(ln) if _DATE.match(w["t"])), None)
        if di is None:
            continue
        j = di + 1
        date = ln[di]["t"]
        if j < len(ln) and _TIME.match(ln[j]["t"]):
            date += " " + ln[j]["t"]
            j += 1
        ai = next((i for i in range(len(ln) - 1, j, -1) if _AMT.match(ln[i]["t"])), None)
        if ai is None:
            continue
        mid = ln[j:ai]
        if not mid:
            continue
        gaps = [(mid[k + 1]["x"] - mid[k]["x2"], k) for k in range(len(mid) - 1)]
        cut = max(gaps)[1] + 1 if gaps else len(mid)
        place = tidy(" ".join(w["t"] for w in mid[:cut]))
        purpose = tidy(" ".join(w["t"] for w in mid[cut:]))
        user = tidy(" ".join(w["t"] for w in ln[:di] if not re.fullmatch(r"\d+", w["t"])))
        rest = [w["t"] for w in ln[ai + 1:]]
        people = next((t for t in rest if re.fullmatch(r"\d{1,4}", t)), "")
        method = next((t for t in rest if _METHOD.search(t)), "")
        table.append([user, date, place, purpose, ln[ai]["t"].rstrip("|"), people, method])
    return table if len(table) > 1 else []


def _score(t) -> int:
    from .records import table_records

    try:
        return sum(1 for r in table_records([t], source="", file="") if r.amount and r.place and len(r.place) >= 2)
    except Exception:  # noqa: BLE001
        return 0


def page_table(pil_img) -> list[list[str]]:
    """여러 방법(괘선 두 가지 + 머리글 위치)과 방향(0°, 90°, 270°)으로 읽어 보고
    금액·장소가 제대로 나온 행이 가장 많은 결과를 고른다."""
    import numpy as np

    best, best_score = [], 0
    for angle in (0, 90, 270):
        img = pil_img if angle == 0 else pil_img.rotate(angle, expand=True, fillcolor="white")
        cands = [_one(img, 140), _one(img, 190)]
        if max(map(_score, cands)) < 3:
            words = _tesseract_words(img)
            cands += [_header_table(words), _pattern_table(words)]
        for t in cands:
            sc = _score(t)
            if sc > best_score:
                best, best_score = t, sc
        if best_score >= 3:
            break
    return best


def pdf_tables(path: Path) -> list[list[list[str]]]:
    import pdfplumber

    out = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            if page.chars:
                continue
            img = page.to_image(resolution=DPI).original
            t = page_table(img)
            if t:
                out.append(t)
    return out
