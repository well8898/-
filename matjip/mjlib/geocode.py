"""카카오 로컬 키워드 검색으로 가게 위치 찾기 (결과는 캐시 파일에 저장)."""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

KAKAO_URL = "https://dapi.kakao.com/v2/local/search/keyword.json"
REGION_URL = "https://dapi.kakao.com/v2/local/geo/coord2regioncode.json"
# 창원시(의창·성산·마산합포·마산회원·진해) 전체를 덮는 사각형: 서경도,남위도,동경도,북위도
CHANGWON_RECT = "128.40,35.02,128.86,35.40"
FOOD_GROUPS = {"FD6", "CE7"}  # 음식점, 카페


class Geocoder:
    def __init__(self, cache_path: Path, api_key: str | None = None, region_word: str = "창원",
                 rect: str = CHANGWON_RECT):
        self.cache_path = cache_path
        self.rect = rect
        self.api_key = api_key if api_key is not None else os.environ.get("KAKAO_REST_API_KEY", "")
        self.region_word = region_word
        self.cache: dict[str, dict | None] = {}
        if cache_path.exists():
            self.cache = json.loads(cache_path.read_text(encoding="utf-8"))
        self.calls = 0

    def save(self):
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        self.cache_path.write_text(json.dumps(self.cache, ensure_ascii=False, indent=1), encoding="utf-8")

    def lookup(self, name: str, branch: str = "") -> dict | None:
        """{'lat','lng','addr','kakao_name','kakao_category','group','url'} 또는 None."""
        key = f"{name}|{branch}"
        if key in self.cache:
            return self.cache[key]
        if not self.api_key:
            return None
        hit = None
        for q in ([f"{name} {branch}"] if branch else []) + [name, f"{self.region_word} {name}"]:
            hit = self._search(q, name)
            if hit:
                break
        self.cache[key] = hit
        if self.calls % 20 == 0:
            self.save()
        return hit

    def region(self, lat: float, lng: float, attempt: int = 0) -> dict | None:
        """좌표 → {'gu': '성산구', 'dong': '상남동'} (행정동). 캐시함."""
        key = f"@region|{lat:.6f},{lng:.6f}"
        if key in self.cache:
            return self.cache[key]
        if not self.api_key:
            return None
        import requests

        self.calls += 1
        r = requests.get(REGION_URL, params={"x": lng, "y": lat},
                         headers={"Authorization": f"KakaoAK {self.api_key}"}, timeout=15)
        if r.status_code == 429 and attempt < 5:
            time.sleep(2 * (attempt + 1))
            return self.region(lat, lng, attempt + 1)
        r.raise_for_status()
        time.sleep(0.03)
        docs = r.json().get("documents", [])
        d = next((x for x in docs if x.get("region_type") == "H"), docs[0] if docs else None)
        out = None
        if d:
            gu = (d.get("region_2depth_name") or "").split()[-1:]  # "창원시 성산구" → "성산구"
            out = {"gu": gu[0] if gu else "", "dong": d.get("region_3depth_name", "")}
        self.cache[key] = out
        if self.calls % 50 == 0:
            self.save()
        return out

    def _search(self, query: str, name: str, attempt: int = 0) -> dict | None:
        import requests

        self.calls += 1
        r = requests.get(
            KAKAO_URL,
            params={"query": query, "rect": self.rect, "size": 15},
            headers={"Authorization": f"KakaoAK {self.api_key}"},
            timeout=15,
        )
        if r.status_code == 429 and attempt < 5:
            time.sleep(2 * (attempt + 1))
            return self._search(query, name, attempt + 1)
        r.raise_for_status()
        time.sleep(0.05)
        docs = r.json().get("documents", [])
        best = pick_best(name, docs, self.region_word)
        if not best:
            return None
        return {
            "lat": float(best["y"]), "lng": float(best["x"]),
            "addr": best.get("road_address_name") or best.get("address_name", ""),
            "kakao_name": best["place_name"],
            "kakao_category": best.get("category_name", ""),
            "group": best.get("category_group_code", ""),
            "url": best.get("place_url", ""),
            "phone": best.get("phone", ""),
        }


def _k(s: str) -> str:
    return re.sub(r"[\s\-·.()\[\]]", "", s).lower()


def pick_best(name: str, docs: list[dict], region_word: str = "창원") -> dict | None:
    """검색 결과 중 이름이 맞고 그 시(region_word)에 있는 곳을 고른다. 음식점·카페를 우선한다."""
    want = _k(name)
    scored = []
    for d in docs:
        addr = d.get("address_name", "")
        if region_word not in addr:
            continue
        got = _k(d.get("place_name", ""))
        if got == want:
            s = 3
        elif got.startswith(want) or want.startswith(got):
            s = 2
        elif want in got or got in want:
            s = 1
        else:
            continue
        if d.get("category_group_code") in FOOD_GROUPS:
            s += 0.5
        scored.append((s, d))
    if not scored:
        return None
    scored.sort(key=lambda x: -x[0])
    return scored[0][1]
