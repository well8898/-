"""가게별로 모으고 점수를 매겨 1~5티어로 나눈다.

점수 = Σ(방문 1건 × 최근 가중치) × 다양성 보너스
  - 최근 가중치: 1년 전 방문은 0.5, 2년 전은 0.25 (반감기 1년)
  - 다양성 보너스: 찾은 부서·기관이 많을수록 +15%씩 (최대 +60%)
티어: 점수 순위 상위 5% → 1티어, ~15% → 2티어, ~35% → 3티어, ~65% → 4티어, 나머지 5티어.
단, 방문 1건뿐인 곳은 4티어가 최고이고, 2건 이하는 1티어가 될 수 없다.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date

TIER_CUTS = [(1, 0.05), (2, 0.15), (3, 0.35), (4, 0.65), (5, 1.01)]
HALF_LIFE_DAYS = 365
HISTORY_LIMIT = 60


def recency_weight(d: str, today: date) -> float:
    if not d:
        return 0.5
    age = (today - date.fromisoformat(d)).days
    return 0.5 ** (max(age, 0) / HALF_LIFE_DAYS)


def diversity_bonus(n_groups: int) -> float:
    return 1 + 0.15 * min(max(n_groups - 1, 0), 4)


def assign_tiers(scores: list[float], visits: list[int]) -> list[int]:
    n = len(scores)
    order = sorted(range(n), key=lambda i: (-scores[i], -visits[i]))
    tiers = [5] * n
    for rank, i in enumerate(order):
        pct = (rank + 1) / n
        t = next(t for t, cut in TIER_CUTS if pct <= cut)
        if visits[i] <= 2:
            t = max(t, 2)
        if visits[i] <= 1:
            t = max(t, 4)
        tiers[i] = t
    return tiers


def build_places(rows: list[dict], today: date | None = None) -> list[dict]:
    """rows: key, name, branch, source, dept, date, purpose, people, amount, geo(dict|None)"""
    today = today or date.today()
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        groups[r["key"]].append(r)

    places = []
    for key, rs in groups.items():
        rs.sort(key=lambda r: r["date"] or "", reverse=True)
        names = defaultdict(int)
        for r in rs:
            names[r["name"]] += 1
        geo = next((r["geo"] for r in rs if r.get("geo")), None)
        whos = {(r["source"], r.get("org") or r["dept"]) for r in rs}
        raw = sum(recency_weight(r["date"], today) for r in rs)
        score = raw * diversity_bonus(len(whos))
        amounts = [r["amount"] for r in rs if r["amount"]]
        heads = [r["people"] for r in rs if r["people"] and r["amount"]]
        per_head = None
        if heads:
            per_head = round(sum(r["amount"] for r in rs if r["people"] and r["amount"]) / sum(heads))
        dates = [r["date"] for r in rs if r["date"]]
        places.append({
            "id": key,
            "name": geo["kakao_name"] if geo else max(names, key=names.get),
            "written_as": sorted(names, key=lambda n: -names[n])[:5],
            "branch": next((r["branch"] for r in rs if r["branch"]), ""),
            "category": rs[0].get("category", "기타"),
            "lat": geo["lat"] if geo else None,
            "lng": geo["lng"] if geo else None,
            "addr": geo["addr"] if geo else "",
            "gu": (geo or {}).get("gu", ""),
            "dong": (geo or {}).get("dong", ""),
            "url": geo.get("url", "") if geo else "",
            "phone": geo.get("phone", "") if geo else "",
            "visits": len(rs),
            "visits_12m": sum(1 for d in dates if (today - date.fromisoformat(d)).days <= 365),
            "who_count": len(whos),
            "who": sorted({f"{s} {d}".strip() for s, d in whos}),
            "amount_total": sum(amounts),
            "per_head": per_head,
            "first": min(dates) if dates else "",
            "last": max(dates) if dates else "",
            "score": round(score, 3),
            "history": [
                {k: r[k] for k in ("date", "source", "dept", "purpose", "people", "amount")}
                for r in rs[:HISTORY_LIMIT]
            ],
        })
    tiers = assign_tiers([p["score"] for p in places], [p["visits"] for p in places])
    for p, t in zip(places, tiers):
        p["tier"] = t
    places.sort(key=lambda p: (p["tier"], -p["score"]))
    return places


def summary(places: list[dict]) -> dict:
    by = defaultdict(int)
    for p in places:
        by[p["tier"]] += 1
    return {f"tier{t}": by[t] for t in range(1, 6)}
