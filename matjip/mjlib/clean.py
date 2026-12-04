"""상호명 정리와 식당이 아닌 집행 걸러내기."""
from __future__ import annotations

import re

# 식당·카페가 아닌 곳 (상호에 들어 있으면 제외)
NON_FOOD_PLACE = re.compile(
    r"(꽃|화원|플라워|화훼|마트|슈퍼|편의점|GS25|CU|세븐일레븐|이마트24|다이소|문구|서점|"
    r"주유|약국|병원|의원|우체국|상품권|백화점|기념품|인쇄|사진관|안경|철물|"
    r"주차|택시|버스|고속도로|숙박|호텔|모텔|펜션|구내식당|청사|"
    r"조의|축의|부의|근조|화환|경조)"
)
# 식당이 아닌 집행 목적 (목적에 들어 있으면 제외)
NON_FOOD_PURPOSE = re.compile(
    r"(경조|조의|축의|부의|근조|화환|조화|축하화분|격려물품|기념품|선물|상품권|"
    r"물품구입|비품|격려금|위문품|사례금|축하금|다과|구입|구매)"
)

_CORP = re.compile(r"(\(주\)|㈜|\(유\)|\(합\)|주식회사|유한회사|농업회사법인|영농조합법인|\(사\))")
_TAIL = re.compile(r"\s*(외\s*\d*\s*(곳|개소|건)?|등)\s*$")


def split_branch(name: str) -> tuple[str, str]:
    """'○○식당(상남점)' → ('○○식당', '상남점')"""
    m = re.search(r"[(\[]\s*([^()\[\]]*점)\s*[)\]]", name)
    if m:
        return (name[: m.start()] + name[m.end():]).strip(), m.group(1).strip()
    m = re.match(r"(.+?)\s+(\S+점)$", name)
    if m and len(m.group(1)) >= 2:
        return m.group(1).strip(), m.group(2)
    return name, ""


def clean_place(raw: str) -> tuple[str, str]:
    """적힌 장소 → (가게 이름, 지점)."""
    s = raw.replace("\n", " ")
    s = re.split(r"\s*[,/·]\s*|\s+및\s+", s)[0]       # 'A, B' → 첫 가게만
    s = _CORP.sub(" ", s)
    s = _TAIL.sub("", s)
    s = re.sub(r"\s*\([^)]*(동|구|로|길)\s*\d*[^)]*\)\s*$", "", s)  # (상남동) 같은 위치 표시
    s = re.sub(r"\s+", " ", s).strip(" -·")
    name, branch = split_branch(s)
    return name, branch


def place_key(name: str) -> str:
    """같은 가게를 하나로 묶을 열쇠: 띄어쓰기·기호를 없애고 소문자로."""
    return re.sub(r"[\s\-·.'\"()\[\]&]", "", name).lower()


def is_food(place: str, purpose: str) -> bool:
    if not place or re.fullmatch(r"[-–—\s]*", place):
        return False
    if NON_FOOD_PLACE.search(place):
        return False
    if NON_FOOD_PURPOSE.search(purpose or ""):
        return False
    return True


CATEGORY_RULES = [
    ("아구찜·해물", r"아구|아귀|해물|해천탕|대게|게장|조개|낙지|쭈꾸미|주꾸미|문어"),
    ("횟집·수산", r"횟집|회센터|수산|씨푸드|횟|물회|활어|전어|도다리|멍게"),
    ("장어·복어", r"장어|복어|복집|복국"),
    ("국밥·면·탕", r"국밥|해장|곰탕|설렁탕|감자탕|추어|순대|탕$|국수|칼국수|밀면|냉면"),
    ("고기", r"갈비|고기|한우|정육|숯불|삼겹|돼지|소고기|생고기|곱창|막창|대창|불고기|오리|닭갈비|양고기"),
    ("한정식·백반", r"한정식|정식|밥상|식당|가든|한식|백반|쌈밥|보리밥|비빔밥|두부"),
    ("중식", r"반점|짬뽕|중화|중국|차이나|마라|양꼬치"),
    ("일식", r"스시|초밥|일식|돈까스|돈카츠|라멘|우동|이자카야|오마카세"),
    ("양식", r"파스타|피자|스테이크|브런치|레스토랑|비스트로"),
    ("카페·베이커리", r"카페|커피|베이커리|제과|빵|cafe|coffee|떡"),
]


def guess_category(name: str, kakao_category: str = "") -> str:
    text = f"{name} {kakao_category}"
    for label, pat in CATEGORY_RULES:
        if re.search(pat, text, re.I):
            return label
    if kakao_category:
        return kakao_category.split(">")[-1].strip()
    return "기타"
