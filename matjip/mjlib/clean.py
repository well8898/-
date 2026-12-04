"""상호명 정리와 식당이 아닌 집행 걸러내기."""
from __future__ import annotations

import re

# 식당·카페가 아닌 곳 (상호에 들어 있으면 제외)
NON_FOOD_PLACE = re.compile(
    r"(꽃|화원|플라워|화훼|마트|슈퍼|편의점|GS25|CU|세븐일레븐|이마트24|다이소|문구|서점|"
    r"주유|약국|병원|의원|우체국|상품권|백화점|기념품|인쇄|사진관|안경|철물|"
    r"주차|택시|버스|고속도로|숙박|호텔|모텔|펜션|구내식당|청사|"
    r"조의|축의|부의|근조|화환|경조|"
    # 단체·회사·가게 (식사 자리가 아닌 곳에 낸 돈)
    r"협회|연합회|부녀회|봉사|지회|협의회|새마을|바르게살기|생활개선|"
    r"유통|상사|통상|물류|쇼핑|롯데몰|비쥬몰|청과|농협|은행|화장품|미용|컴퍼니|유가증권|관내업체|"
    r"연구소|조합|매점|산업|공업|의류|완구|커튼|블라인드|석유|조경|로컬푸드|과일|야쿠르트|"
    r"파이낸셜|자판기|씨앤티|덴탈)"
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
    ("횟집·수산", r"횟집|회집|회센터|수산|씨푸드|횟|물회|활어|전어|도다리|멍게"),
    ("장어·복어", r"장어|복어|복집|복국"),
    ("국밥·면·탕", r"국밥|해장|곰탕|설렁탕|감자탕|삼계탕|추어|순대|시락국|탕$|국수|칼국수|밀면|냉면"),
    ("고기", r"갈비|고기|한우|정육|숯불|삼겹|돼지|소고기|생고기|곱창|막창|대창|불고기|오리|닭갈비|양고기"),
    ("한정식·백반", r"한정식|정식|밥상|식당|가든|한식|백반|쌈밥|보리밥|비빔밥|두부"),
    ("중식", r"반점|짬뽕|중화|중국|차이나|마라|양꼬치"),
    ("일식", r"스시|초밥|일식|돈까스|돈카츠|라멘|우동|이자카야|오마카세"),
    ("양식", r"파스타|피자|스테이크|브런치|레스토랑|비스트로"),
    ("카페·베이커리", r"카페|커피|베이커리|제과|과자점|빵|cafe|coffee|떡|스타벅스|투썸|이디야|메가엠지씨|컴포즈"),
    ("분식·도시락", r"분식|김밥|도시락|떡볶이|한솥"),
    ("패스트푸드", r"맥도날드|버거|롯데리아|맘스터치|써브웨이|토스트|핫도그"),
    ("치킨", r"치킨|통닭"),
]


# 카카오 분류 둘째 칸('음식점 > 치킨 > 교촌치킨'의 '치킨') → 우리 분류
KAKAO_GROUP = {
    "한식": "한정식·백반", "일식": "일식", "중식": "중식", "양식": "양식", "분식": "분식·도시락",
    "도시락": "분식·도시락", "치킨": "치킨", "패스트푸드": "패스트푸드", "술집": "술집",
    "카페": "카페·베이커리", "간식": "카페·베이커리", "뷔페": "뷔페", "아시아음식": "아시아음식",
    "샤브샤브": "샤브샤브", "퓨전요리": "양식", "패밀리레스토랑": "양식",
}


def guess_category(name: str, kakao_category: str = "") -> str:
    text = f"{name} {kakao_category}".strip()
    for label, pat in CATEGORY_RULES:
        if re.search(pat, text, re.I):
            return label
    parts = [x.strip() for x in kakao_category.split(">")] if kakao_category else []
    if len(parts) >= 2 and parts[1] in KAKAO_GROUP:
        return KAKAO_GROUP[parts[1]]
    if parts:
        return parts[-1]
    return "기타"
