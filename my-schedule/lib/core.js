/**
 * 내 검사 일정 — Vercel 서버 (apps-script/Code.gs 를 옮긴 것)
 *
 * ▶ Vercel 환경 변수 (Project → Settings → Environment Variables)
 *   - KAKAO_REST_API_KEY : 카카오 REST API 키 (현장 위치 검색·자동차 길찾기)
 *   - KAKAO_JS_KEY       : 카카오 JavaScript 키 (화면 지도) — 카카오 디벨로퍼스 Web 도메인에 Vercel 주소 등록
 *   - TMAP_APP_KEY       : (선택) 티맵 앱키 — 티맵 길안내 버튼, 카카오 길찾기가 실패한 구간의 거리
 *   - NAVER_MAP_KEY_ID · NAVER_MAP_KEY : (선택) 네이버 클라우드 지도 API(Directions 5) — 있으면 구간 거리를 네이버 「최적」 경로로 (여비입력 기준)
 *   - DATA_GO_KR_KEY     : (선택) 공공데이터포털 인증키 — 검사접수정보·승강기 정보
 *   - 저장소: Vercel Storage의 Redis(REDIS_URL) 또는 Upstash(KV_REST_API_URL·TOKEN / UPSTASH_REDIS_REST_URL·TOKEN)
 * ▶ 키는 저장소에 올리지 않음. 위 환경 변수에만 넣기
 */
'use strict';

const CACHE_SEC = 21600; // 6시간
const LONG_SEC = 100 * 86400; // 구간 거리·현장 위치: 여비입력(지난달)에서 다시 쓰도록 오래 보관
const REGION_KM = 50; // 지사에서 이 거리(km) 밖의 검색 결과는 버림
const SERVER_VER = 'v3.8';
const PAGE_VER = '3.46'; // index.html 의 PAGE_VER 와 같게 — 다르면 화면에 「새로고침」 안내 // 화면 아래에 표시 — 배포가 최신인지 확인용
const RAW = 'https://raw.githubusercontent.com/well8898/-/my-schedule/my-schedule/data/';
const ELV_URL = RAW + 'elv/'; // 건물별 승강기 고유번호
const BOOK_URL = RAW + 'bld/'; // 건물 주소록

const env_ = k => String(process.env[k] || '').trim();

// ── 저장소 (Upstash Redis REST). 환경 변수가 없으면 메모리(시험용) ──
const MEM = new Map();
// 연결할 때 이름 앞에 다른 글자가 붙어도(예: STORAGE_KV_REST_API_URL) 찾음
function envEnd_(...ends) {
  for (const e of ends) {
    if (env_(e)) return env_(e);
    const k = Object.keys(process.env).find(x => x.endsWith('_' + e) && !/READ_ONLY/.test(x) && env_(x));
    if (k) return env_(k);
  }
  return '';
}
function redisConf_() {
  const url = envEnd_('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL');
  const token = envEnd_('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN');
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}
// Vercel 'Redis'(Redis Cloud)를 연결하면 REDIS_URL 하나만 생김 → 그때는 일반 Redis 연결(ioredis)
let IOREDIS = null;
function ioredis_() {
  const url = envEnd_('REDIS_URL', 'KV_URL');
  if (!url) return null;
  if (!IOREDIS) {
    const Redis = require('ioredis');
    IOREDIS = new Redis(url, { maxRetriesPerRequest: 2, connectTimeout: 8000, enableAutoPipelining: true });
    IOREDIS.on('error', () => {}); // 끊김은 다음 요청에서 다시 연결
  }
  return IOREDIS;
}
async function redis_(cmds) {
  const io = !redisConf_() && ioredis_();
  if (io) {
    const out = await io.pipeline(cmds.map(([op, ...a]) => [op.toLowerCase(), ...a.map(String)])).exec();
    return out.map(([err, r]) => { if (err) throw new Error('저장소 오류: ' + err.message); return r; });
  }
  const c = redisConf_();
  if (!c) {
    // 메모리 흉내: GET / SET (EX) / DEL / MGET
    const now = Date.now();
    const get = k => { const v = MEM.get(k); return v && (!v.exp || v.exp > now) ? v.val : null; };
    return cmds.map(([op, ...a]) => {
      op = op.toUpperCase();
      if (op === 'GET') return get(a[0]);
      if (op === 'MGET') return a.map(get);
      if (op === 'SET') { MEM.set(a[0], { val: a[1], exp: a[2] === 'EX' ? now + a[3] * 1000 : 0 }); return 'OK'; }
      if (op === 'DEL') { a.forEach(k => MEM.delete(k)); return a.length; }
      if (op === 'INCR') { const v = (+get(a[0]) || 0) + 1; const o = MEM.get(a[0]); MEM.set(a[0], { val: String(v), exp: o ? o.exp : 0 }); return v; }
      if (op === 'EXPIRE') { const o = MEM.get(a[0]); if (o) o.exp = now + a[1] * 1000; return o ? 1 : 0; }
      if (op === 'SADD') { const o = MEM.get(a[0]); const set = new Set(o ? o.val : []); const n0 = set.size; a.slice(1).forEach(x => set.add(x)); MEM.set(a[0], { val: [...set], exp: o ? o.exp : 0 }); return set.size - n0; }
      if (op === 'SMEMBERS') { const v = get(a[0]); return Array.isArray(v) ? v : []; }
      return null;
    });
  }
  const res = await fetch(c.url + '/pipeline', {
    method: 'POST', headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmds),
  });
  if (!res.ok) throw new Error('저장소 오류(' + res.status + ')');
  const out = await res.json();
  return out.map(r => { if (r.error) throw new Error('저장소 오류: ' + r.error); return r.result; });
}
// 영구 저장 (예전 스크립트 속성)
const props = {
  get: async k => (await redis_([['GET', 'p:' + k]]))[0],
  set: async (k, v) => { await redis_([['SET', 'p:' + k, v]]); },
  del: async k => { await redis_([['DEL', 'p:' + k]]); },
};
// 6시간 캐시 (예전 CacheService)
const cache = {
  getAll: async keys => {
    if (!keys.length) return {};
    const r = (await redis_([['MGET', ...keys.map(k => 'c:' + k)]]))[0] || [];
    const out = {};
    keys.forEach((k, i) => { if (r[i] != null) out[k] = r[i]; });
    return out;
  },
  get: async k => (await redis_([['GET', 'c:' + k]]))[0],
  putAll: async (o, sec) => {
    const ks = Object.keys(o);
    if (ks.length) await redis_(ks.map(k => ['SET', 'c:' + k, o[k], 'EX', sec]));
  },
};

// 결과(값이 있을 때만)를 6시간 캐시
async function cached_(key, fn) {
  const hit = await cache.get(key);
  if (hit) return JSON.parse(hit);
  const v = await fn();
  if (v !== null && v !== undefined) {
    try { await cache.putAll({ [key]: JSON.stringify(v) }, CACHE_SEC); } catch (e) { /* 생략 */ }
  }
  return v;
}

// 날짜 (한국 시간) — Code.gs 의 Utilities.formatDate 대신
function seoul_(d) {
  const p = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).forEach(x => (p[x.type] = x.value));
  return p;
}
const Utilities = {
  formatDate(d, tz, f) {
    const p = seoul_(d);
    if (f === 'yyyy-MM-dd') return p.year + '-' + p.month + '-' + p.day;
    if (f === 'H') return String(Number(p.hour));
    if (f === 'HH:mm') return p.hour + ':' + p.minute;
    if (f === 'M/d HH:mm') return Number(p.month) + '/' + Number(p.day) + ' ' + p.hour + ':' + p.minute;
    throw new Error('지원하지 않는 날짜 형식: ' + f);
  },
};
// 웹앱 주소 (요청마다 정함) — 위젯 화면의 '웹앱 열기'용
let APP_URL = '';
const ScriptApp = { getService: () => ({ getUrl: () => APP_URL }) };

// 여러 주소를 한꺼번에 (동시에 최대 n개)
async function pool_(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
async function getText_(url, opt) {
  try {
    const r = await fetch(url, opt);
    return { code: r.status, text: await r.text() };
  } catch (e) {
    return { code: 0, text: '' };
  }
}

// ════════ Code.gs 에서 그대로 옮긴 부분 (관할구역·주소록 키·위젯 화면) ════════
// ── 지사별 관할구역 (한국승강기안전공단 지사 안내 기준) ──
// '시도 시군구,시군구|시도 …'  시군구를 비우면 시도 전체. 창원시처럼 구까지 나뉜 곳은 '창원시 성산구'
const JURIS = {
  '서울남서지사': '서울 관악구,구로구,금천구,영등포구',
  '서울동부지사': '서울 중구,동대문구,성동구,중랑구',
  '서울서부지사': '서울 마포구,서대문구,은평구,용산구',
  '서울북부지사': '서울 종로구,강북구,노원구,도봉구,성북구',
  '서울강남지사': '서울 강남구',
  '서울강동지사': '서울 강동구,송파구,광진구',
  '서울서초지사': '서울 서초구,동작구',
  '서울강서지사': '서울 강서구,양천구',
  '부산서부지사': '부산 강서구,남구,동구,부산진구,사상구,사하구,서구,영도구,중구',
  '부산동부지사': '부산 기장군,연제구,수영구,해운대구',
  '부산북부지사': '부산 금정구,동래구,북구|경남 양산시',
  '울산지사': '울산',
  '경남동부지사': '경남 김해시,밀양시,창녕군,창원시 성산구,창원시 의창구,창원시 진해구',
  '경남서부지사': '경남 거제시,고성군,통영시,함안군,의령군,창원시 마산합포구,창원시 마산회원구',
  '진주출장소': '경남 거창군,남해군,사천시,산청군,진주시,하동군,함양군,합천군',
  '대구서부지사': '대구 달서구,북구,서구,달성군|경북 고령군',
  '대구동부지사': '대구 동구,수성구,중구,남구|경북 경산시,청도군',
  '경북동부지사': '경북 경주시,영덕군,영양군,영천시,울릉군,울진군,청송군,포항시',
  '경북서부지사': '경북 구미시,군위군,김천시,문경시,봉화군,성주군,안동시,상주시,영주시,예천군,의성군,칠곡군|대구 군위군',
  '인천남부지사': '인천 미추홀구,남동구,동구,연수구,옹진군,중구',
  '경기북부지사': '경기 가평군,구리시,남양주시,의정부시',
  '양주출장소': '경기 양주시,동두천시,포천시,연천군',
  '고양파주지사': '경기 고양시,파주시',
  '인천동부지사': '인천 부평구|경기 부천시',
  '안산지사': '경기 시흥시,안산시',
  '인천서부지사': '경기 김포시|인천 계양구,서구,강화군',
  '수원지사': '경기 수원시',
  '성남지사': '경기 성남시,광주시,양평군,하남시',
  '안양지사': '경기 과천시,광명시,군포시,안양시,의왕시',
  '용인지사': '경기 용인시,이천시',
  '평택안성지사': '경기 평택시,안성시',
  '화성오산지사': '경기 화성시,오산시',
  '강원지사': '강원 영월군,원주시,횡성군,정선군,태백시,평창군|경기 여주시|충북 단양군,제천시',
  '강릉출장소': '강원 강릉시,고성군,동해시,삼척시,속초시,양양군',
  '춘천출장소': '강원 양구군,인제군,철원군,춘천시,홍천군,화천군',
  '대전지사': '대전|충남 금산군|충북 영동군,옥천군',
  '세종지사': '세종|충남 계룡시,공주시,보령시,논산시,서천군,부여군,청양군',
  '충북지사': '충북 괴산군,보은군,음성군,증평군,진천군,청주시,충주시',
  '충남지사': '충남 당진시,서산시,아산시,예산군,태안군,홍성군',
  '천안지사': '충남 천안시',
  '광주지사': '광주 남구,동구,북구,서구|전남 담양군,화순군,장성군,곡성군',
  '전북동부지사': '전북 남원시,무주군,순창군,완주군,임실군,장수군,진안군,전주시',
  '전북서부지사': '전북 고창군,군산시,김제시,부안군,익산시,정읍시',
  '전남동부지사': '전남 고흥군,광양시,구례군,순천시,여수시,보성군,장흥군',
  '전남서부지사': '광주 광산구|전남 나주시,목포시,강진군,무안군,신안군,영광군,영암군,완도군,진도군,함평군,해남군',
  '제주지사': '제주',
};

const SIDO = {
  서울특별시: '서울', 부산광역시: '부산', 대구광역시: '대구', 인천광역시: '인천', 광주광역시: '광주',
  대전광역시: '대전', 울산광역시: '울산', 세종특별자치시: '세종', 경기도: '경기', 강원도: '강원',
  강원특별자치도: '강원', 충청북도: '충북', 충청남도: '충남', 전라북도: '전북', 전북특별자치도: '전북',
  전라남도: '전남', 경상북도: '경북', 경상남도: '경남', 제주특별자치도: '제주',
};

// 지사 이름 → [[시도, 시군구(없으면 '')], …]  (관할 정보가 없으면 null)
function juris_(branch) {
  const t = JURIS[String(branch || '')];
  if (!t) return null;
  const out = [];
  t.split('|').forEach(part => {
    const i = part.indexOf(' ');
    const sido = i < 0 ? part : part.slice(0, i);
    const rest = i < 0 ? '' : part.slice(i + 1);
    if (!rest) out.push([sido, '']);
    else rest.split(',').forEach(g => out.push([sido, g.trim()]));
  });
  return out;
}

// 주소가 관할구역 안인지 ('경기도 고양시 …', '경기 고양시 …' 모두)
function inJuris_(addr, J) {
  if (!J) return true;
  const w = String(addr || '').trim().split(/\s+/);
  if (!w.length) return false;
  const sido = SIDO[w[0]] || w[0].replace(/특별자치시|특별자치도|특별시|광역시|도$/, '');
  const a = ' ' + w.slice(1).join(' ') + ' ';
  return J.some(r => r[0] === sido && (!r[1] || a.indexOf(' ' + r[1] + ' ') >= 0));
}

// 검색 결과가 관할 안인지: 관할 정보가 있으면 관할로, 없으면 지사에서 REGION_KM 안
function inArea_(x, o, J) {
  if (J) return inJuris_(x.address_name, J) || inJuris_(x.road_address_name || (x.road_address && x.road_address.address_name), J);
  return !o || km_(o.lat, o.lng, Number(x.y), Number(x.x)) <= REGION_KM;
}

// 주소록 키 → 조각 파일 이름 (data/bld/NNN.json)
function bookFile_(k) {
  if (!k || k.length < 2) return '';
  let v = 5381;
  for (let i = 0; i < k.length; i++) v = (v * 33 + k.charCodeAt(i)) % 4294967296;
  return ('00' + (v % 128)).slice(-3) + '.json';
}

// 건물명 → 주소록 키 (data/bld 를 만든 규칙과 같아야 함)
function bookKey_(n) {
  let x = String(n || '').replace(/\(주\)|㈜/g, '').replace(/\([^)]*$/, '')
    .replace(/\s*[A-Z0-9,\s]+동(,\s*[A-Z0-9]+동)*\s*$/, '').replace(/\s+/g, ' ').trim() || String(n || '');
  return x.replace(/주식회사/g, '').replace(/[\s()·\-_.,#]/g, '').replace(/아파트$/, '');
}

// 접수 주소 → 카카오 주소 검색용 ('(장전동)', '일원', 쉼표 뒤 등 정리)
function cleanAddr_(a) {
  return String(a || '').replace(/\([^)]*\)?/g, ' ').split(',')[0]
    .replace(/일원|번지/g, ' ').replace(/\s+/g, ' ').trim();
}

// 두 좌표 사이 직선거리 (km)
function km_(a, b, c, d) {
  const r = Math.PI / 180;
  const x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}

// 길안내 링크: 카카오맵(앱/웹) · 티맵(앱 실행 링크, 앱키 있을 때) · 네이버지도 앱
function navLinks_(dest, lat, lng) {
  const de = encodeURIComponent(String(dest).replace(/[,/]/g, ' '));
  const tk = env_('TMAP_APP_KEY');
  return {
    kakao: 'https://map.kakao.com/link/to/' + de + ',' + lat + ',' + lng,
    tmap: tk ? 'https://apis.openapi.sk.com/tmap/app/routes?appKey=' + encodeURIComponent(tk)
      + '&name=' + de + '&lon=' + lng + '&lat=' + lat
      : 'tmap://route?goalname=' + de + '&goalx=' + lng + '&goaly=' + lat,
    naver: 'nmap://route/car?dlat=' + lat + '&dlng=' + lng + '&dname=' + de + '&appname=elevator.schedule',
  };
}

// 위젯 화면 (?w=키&view=1): A안 — 오늘 현장 목록, 줄마다 티맵 버튼, 하루 경로
function widgetHtml_(o) {
  const h = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let app = '';
  try { app = ScriptApp.getService().getUrl(); } catch (e) { /* 없음 */ }
  let rows = '';
  for (let i = 1; i <= 8; i++) {
    if (!o['n' + i]) continue;
    const link = o['t' + i] || o['k' + i];
    rows += '<div class="row' + (o['d' + i] === '1' ? ' done' : '') + '">'
      + '<span class="no">' + i + '</span><span class="t">' + h(o['h' + i]) + '</span>'
      + '<span class="n">' + h(o['n' + i]) + '<small>' + h(o['s' + i]) + '</small></span>'
      + (link ? '<a class="go" target="_blank" href="' + h(link) + '">티맵</a>' : '') + '</div>';
  }
  if (o.l8 && /^외 /.test(o.l8)) rows += '<div class="more">' + h(o.l8) + '</div>';
  return '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><style>'
    + '*{box-sizing:border-box}html,body{margin:0;background:#121822;color:#eef3fb;'
    + 'font-family:"Apple SD Gothic Neo","Malgun Gothic",system-ui,sans-serif}'
    + 'body{padding:12px 12px 10px}.top{display:flex;justify-content:space-between;align-items:baseline;gap:8px}'
    + '.top b{font-size:16px}.top span{font-size:11px;color:#9fb0c8;white-space:nowrap}'
    + '.sum{font-size:12.5px;color:#9fb0c8;margin:4px 0 10px}'
    + '.row{display:grid;grid-template-columns:22px 46px minmax(0,1fr) auto;gap:8px;align-items:center;'
    + 'background:rgba(255,255,255,.07);border-radius:14px;padding:8px 8px 8px 10px;margin-bottom:6px}'
    + '.no{width:20px;height:20px;border-radius:50%;background:#4b8df8;display:grid;place-items:center;font-size:11px;font-weight:800}'
    + '.t{font-weight:700;font-size:14px;font-variant-numeric:tabular-nums}'
    + '.n{font-size:14.5px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.n small{display:block;font-size:11.5px;color:#9fb0c8;font-weight:400}'
    + '.go{background:#4b8df8;color:#fff;text-decoration:none;border-radius:11px;padding:9px 12px;font-size:13px;font-weight:800}'
    + '.done{opacity:.45}.more{font-size:12px;color:#9fb0c8;text-align:center;margin:2px 0 6px}'
    + '.bot{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:4px}'
    + '.bot a{display:block;text-align:center;color:#eef3fb;text-decoration:none;border:1px solid rgba(255,255,255,.2);'
    + 'border-radius:12px;padding:9px 0;font-size:13px;font-weight:700}.msg{color:#9fb0c8;font-size:13px;margin-top:8px}'
    + '</style></head><body>'
    + '<div class="top"><b>' + h(o.title) + '</b><span>' + h(o.updated ? o.updated + ' 저장' : '') + '</span></div>'
    + (o.sub ? '<div class="sum">' + h(o.sub) + '</div>' : '<div class="msg">' + h(o.text || '') + '</div>')
    + rows
    + '<div class="bot">' + (o.rk ? '<a target="_blank" href="' + h(o.rk) + '">하루 경로 · 카카오</a>' : '<span></span>')
    + (app ? '<a target="_blank" href="' + h(app) + '">웹앱 열기</a>' : '') + '</div>'
    + '</body></html>';
}

// 저장된 주간 일정 → 지금 보여 줄 하루 (오후 6시 이후거나 오늘 근무가 없으면 다음 근무일)
function widgetView_(data) {
  const tz = 'Asia/Seoul', now = new Date();
  const today = Utilities.formatDate(now, tz, 'yyyy-MM-dd');
  const hour = Number(Utilities.formatDate(now, tz, 'H'));
  const days = data.days || [];
  const t = days.find(d => d.iso === today);
  let main = t && t.stops && t.stops.length && hour < 18 ? t : null;
  if (!main) main = days.find(d => d.iso > today && d.stops && d.stops.length) || null;
  const off = t && t.off && hour < 18;
  const updated = Utilities.formatDate(new Date(data.savedAt || now), tz, 'M/d HH:mm');
  // 위젯 앱에서 ◀ ▶ 로 넘겨 볼 수 있게 일정표의 모든 근무일
  const all = days.filter(d => d.stops && d.stops.length).map(d => {
    const v = dayView_(data, d, today, now);
    return { iso: d.iso, title: v.title, sub: v.sub, lines: v.lines, rk: v.rk || '', rv: v.rv || '', total: v.total, back: v.back };
  });
  if (!main) {
    const title = off ? '오늘은 휴가예요' : '이번 일정표에 남은 근무가 없어요';
    return { ok: true, name: data.name, title: title, sub: '새 일정표를 올려 주세요', lines: [], text: title, updated: updated, days: all, main: '' };
  }
  const v = dayView_(data, main, today, now);
  if (off) v.title = '오늘 휴가 · ' + v.title;
  return Object.assign(v.per, { all: v.rows.join(' / ') }, { ok: true, name: data.name, title: v.title, sub: v.sub, start: v.lines[0] ? v.lines[0].time : '',
    lines: v.lines, count: v.lines.length, text: v.text, rk: v.rk, rv: v.rv, total: v.total, back: v.back, updated: updated, days: all, main: main.iso });
}

// 하루치 위젯 내용: 제목·요약·현장 줄·길안내 링크·하루 경로
// 위젯용 짧은 주소: 「경상남도 창녕군 창녕읍 말흘5길 63」 → 「창녕군 창녕읍 말흘5길 63」
const shortAddr_ = a => String(a || '').replace(/\([^)]*\)/g, ' ').replace(/^\s*(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청북|충청남|충북|충남|전라북|전라남|전북|전남|경상북|경상남|경북|경남|제주)[가-힣]*\s+/, '').replace(/\s+/g, ' ').trim();
function dayView_(data, main, today, now) {
  const tz = 'Asia/Seoul';
  const when = main.iso === today ? '오늘' : main.iso === tomorrow_(today) ? '내일' : '';
  // 완성검사(지사에 따라 「완료」「완성」) = 지금 설치검사
  const kindNm = { '정': '정기', '밀': '정밀', '수': '수시', '완': '설치', '설': '설치', '정기': '정기', '정밀': '정밀', '수시': '수시', '설치': '설치', '완성': '설치', '완료': '설치', '정밀안전': '정밀' };
  const lines = main.stops.map((s, i) => {
    const nav = s.lat ? navLinks_(s.addr ? s.addr.replace(/\([^)]*\)/g, ' ').trim() : s.name, s.lat, s.lng) : null;
    return {
      no: i + 1, time: s.time || '', name: s.name, area: shortAddr_(s.addr) || s.area || '', dong: s.area || '', addr: s.addr || '', unsure: !!s.unsure,
      kind: kindNm[s.kind] || s.kind || '', units: s.units == null ? '' : s.units, nav: nav,
      km: main.legs ? main.legs[i] : null, leg: (s.unsure ? '⚠ 주소 확인 · ' : '') + legText_(main.legs ? main.legs[i] : null, i, data.origin)
        // 마지막 현장: 지사로 돌아가는 거리도
        + (i === main.stops.length - 1 && main.backKm != null ? (main.legs && main.legs[i] != null ? ' / ' : '') + '(복귀) ' + main.backKm + 'km→지사' : ''),
    };
  });
  const units = main.stops.reduce((a, s) => a + (s.units || 0), 0);
  const places = new Set(main.stops.map(s => s.name)).size;
  const nx = monOf_(main.iso) > monOf_(today) ? ' · 다음 주' : '';
  const title = (when ? when + ' ' : '') + main.label + nx + (main.team ? ' · ' + main.team : '');
  const who = main.crew && main.crew.length ? '주검 ' + main.crew[0] + (main.crew.length > 1 ? ' · 보조 ' + main.crew.slice(1).join(', ') : '')
    : main.mates && main.mates.length ? '동행 ' + main.mates.join(', ') : '';
  const sub = [who, places + '현장 ' + units + '대', main.backKm != null ? '복귀 ' + main.backKm + 'km' : ''].filter(Boolean).join(' · ');
  const text = [title, ...lines.map(l => l.no + '. ' + l.time + ' ' + l.name + (l.area ? ' (' + l.area + ')' : '')
    + ' ' + l.kind + ' ' + l.units), sub].join('\n');
  const nowHm = Utilities.formatDate(now, tz, 'HH:mm');
  // 위젯 앱에서 줄마다 따로 쓰기 쉽게 l1~l8 (현장 한 줄씩)
  const rows = text.split('\n').slice(1, -1);
  const per = {};
  // 줄마다 길안내 링크: k1~k8 카카오, t1~t8 티맵, v1~v8 네이버 (좌표를 못 찾은 현장은 카카오 검색)
  for (let i = 0; i < 8; i++) {
    per['l' + (i + 1)] = rows[i] || '';
    const l = lines[i];
    // 위젯 칸용: h 시간, n 현장명, s 동·종류·대수, d 지난 현장이면 1 (흐리게 표시용)
    per['h' + (i + 1)] = l ? l.time : '';
    per['n' + (i + 1)] = l ? l.name : '';
    // 주소가 확실하지 않은 현장: 위젯에도 「주소 확인」 (눌러서 앱에서 맞는 곳 고르기)
    per['s' + (i + 1)] = l ? [l.unsure ? '⚠ 주소 확인 필요' : '', l.leg, l.area, (l.kind + ' ' + l.units).trim()].filter(Boolean).join(' · ') : '';
    per['d' + (i + 1)] = l && when === '오늘' && l.time && l.time < nowHm ? '1' : '0';
    const q = l ? encodeURIComponent(((l.area || '') + ' ' + l.name).trim()) : '';
    per['k' + (i + 1)] = l ? (l.nav ? l.nav.kakao : 'https://map.kakao.com/?eName=' + q) : '';
    per['t' + (i + 1)] = l ? (l.nav ? l.nav.tmap : 'https://map.kakao.com/?eName=' + q) : '';
    per['v' + (i + 1)] = l ? (l.nav ? l.nav.naver : 'https://map.naver.com/p/search/' + q) : '';
  }
  if (rows.length > 8) per.l8 = '외 ' + (rows.length - 7) + '현장 더';
  // 하루 경로 (지사 출발 → 현장들 → 마지막 현장): 카카오 rk, 네이버 rv
  let rk = '', rv = '';
  const pts = lines.filter(l => l.nav).map(l => ({ n: l.name, lat: main.stops[l.no - 1].lat, lng: main.stops[l.no - 1].lng }));
  if (pts.length) {
    const lab = x => encodeURIComponent(String(x).replace(/[,/]/g, ' '));
    const o = data.origin, end = pts[pts.length - 1], via = pts.slice(0, -1).slice(0, 5);
    const bn = data.branch && data.branch[0] ? data.branch[0] : '지사';
    rk = 'https://map.kakao.com/link/by/car/' + (o ? [{ n: bn, lat: o.lat, lng: o.lng }] : [])
      .concat(via, [end]).map(x => lab(x.n) + ',' + x.lat + ',' + x.lng).join('/');
    rv = 'nmap://route/car?dlat=' + end.lat + '&dlng=' + end.lng + '&dname=' + lab(end.n);
    if (o) rv += '&slat=' + o.lat + '&slng=' + o.lng + '&sname=' + lab(bn);
    via.forEach((x, i) => { rv += '&v' + (i + 1) + 'lat=' + x.lat + '&v' + (i + 1) + 'lng=' + x.lng + '&v' + (i + 1) + 'name=' + lab(x.n); });
    rv += '&appname=elevator.schedule';
  }
  return { title: title, sub: sub, lines: lines, rows: rows, text: text, per: per, rk: rk, rv: rv,
    total: main.legKm || main.km || null, back: main.backKm != null ? main.backKm : null };
}

// 줄에 붙일 구간 거리 글자: 첫 현장은 '지사→12.3km', 다음부터 '↑4.0km'(바로 위 현장에서), 같은 곳이면 '같은 곳'
function legText_(km, i, origin) {
  if (km == null) return '';
  if (km === 0) return '같은 현장';
  return (i === 0 && origin ? '지사→' : '→') + km + 'km';
}

function tomorrow_(iso) {
  const d = new Date(iso + 'T12:00:00+09:00');
  d.setDate(d.getDate() + 1);
  return Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM-dd');
}


// ════════ 카카오 ════════
function getKakaoKey_() {
  const key = env_('KAKAO_REST_API_KEY');
  if (!key) throw new Error('환경 변수에 KAKAO_REST_API_KEY가 없습니다.');
  return key;
}
async function kakaoGet_(url) {
  const r = await getText_(url, { headers: { Authorization: 'KakaoAK ' + getKakaoKey_() } });
  if (r.code === 401 || r.code === 403) throw new Error('카카오 API 권한 오류(' + r.code + '). REST API 키와 카카오맵·카카오모빌리티 API 사용 설정을 확인하세요.');
  if (r.code !== 200) throw new Error('카카오 API 오류(' + r.code + '): ' + r.text.slice(0, 200));
  return JSON.parse(r.text);
}

// 화면 시작 시: 지도 키
async function getConfig() {
  return { ok: true, kakaoJsKey: env_('KAKAO_JS_KEY'), tmapKey: env_('TMAP_APP_KEY'), webUrl: APP_URL,
    ver: SERVER_VER + (redisConf_() || envEnd_('REDIS_URL', 'KV_URL') ? '' : ' (저장소 연결 안 됨)') };
}

// 최신 버전 확인: 화면·서버·앱(깃허브 릴리스 설명의 versionName=)
let appVer_ = { at: 0, v: '' };
async function latestVer() {
  if (Date.now() - appVer_.at > 10 * 60 * 1000) {
    try {
      const r = await getText_('https://api.github.com/repos/well8898/-/releases/tags/widget-apk',
        { headers: { 'User-Agent': 'my-schedule', Accept: 'application/vnd.github+json' } });
      const m = r.code === 200 && /versionName=([\w.]+)/.exec(JSON.parse(r.text).body || '');
      appVer_ = { at: Date.now(), v: m ? m[1] : appVer_.v };
    } catch (e) { appVer_.at = Date.now(); }
  }
  return { page: PAGE_VER, server: SERVER_VER, app: appVer_.v };
}

// ════════ 지사 좌표 ════════
async function getOrigin(name, address) {
  try {
    const p = await branchPoint_(name, address);
    if (!p) throw new Error('지사 주소를 찾지 못했습니다: ' + address);
    return { ok: true, origin: { lat: p.lat, lng: p.lng, name: name }, juris: JURIS[name] || '' };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
async function branchPoints_() { return JSON.parse((await props.get('BRANCH_POINTS')) || '{}'); }
async function branchPoint_(name, address) {
  const all = await branchPoints_();
  if (all[name]) return all[name];
  const q = String(address || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const ad = await kakaoGet_('https://dapi.kakao.com/v2/local/search/address.json?size=1&query=' + encodeURIComponent(q));
  let d = (ad.documents || [])[0];
  if (!d) {
    const kw = await kakaoGet_('https://dapi.kakao.com/v2/local/search/keyword.json?size=1&query=' + encodeURIComponent('한국승강기안전공단 ' + name));
    d = (kw.documents || [])[0];
  }
  if (!d) return null;
  const fresh = await branchPoints_();
  fresh[name] = { lat: Number(d.y), lng: Number(d.x) };
  await props.set('BRANCH_POINTS', JSON.stringify(fresh));
  return fresh[name];
}
async function prefetchBranches_(branches) {
  const all = await branchPoints_();
  const miss = (Array.isArray(branches) ? branches : []).filter(b => !all[b[0]]);
  if (!miss.length) return all;
  const key = getKakaoKey_();
  await pool_(miss, 8, async b => {
    const r = await getText_('https://dapi.kakao.com/v2/local/search/address.json?size=1&query='
      + encodeURIComponent(String(b[1] || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()),
    { headers: { Authorization: 'KakaoAK ' + key } });
    try { const d = (JSON.parse(r.text).documents || [])[0]; if (d) all[b[0]] = { lat: Number(d.y), lng: Number(d.x) }; } catch (e) {}
  });
  await props.set('BRANCH_POINTS', JSON.stringify(all));
  return all;
}

// 현장이 많은 동네 이름들 → 그 동네들과 가장 잘 맞는 지사
async function guessBranch(areas, branches) {
  try {
    const list = (Array.isArray(areas) ? areas : []).slice(0, 10);
    const cands = await Promise.all(list.map(async a => (await cached_('area2:' + a, async () => {
      const r = await kakaoGet_('https://dapi.kakao.com/v2/local/search/address.json?size=30&query=' + encodeURIComponent(a));
      return (r.documents || []).filter(d => (d.address_name || '').split(' ').pop() === a)
        .map(d => [Number(d.y), Number(d.x), d.address_name]);
    })) || []));
    const pts = await prefetchBranches_(branches);
    let best = null;
    (Array.isArray(branches) ? branches : []).forEach(b => {
      const J = juris_(b[0]);
      const p = pts[b[0]] || null;
      if (!p && !J) return;
      let inj = 0, hits = 0, sum = 0;
      cands.forEach(c => {
        if (J && c.some(x => inJuris_(x[2], J))) inj++;
        const m = p && c.length ? Math.min.apply(null, c.map(x => km_(p.lat, p.lng, x[0], x[1]))) : 999;
        if (m <= 35) hits++;
        sum += Math.min(m, 200);
      });
      const better = !best || inj > best.inj || (inj === best.inj && (hits > best.hits || (hits === best.hits && sum < best.sum)));
      if (better) best = { branch: b[0], inj: inj, hits: hits, sum: sum };
    });
    if (!best || !(best.inj || best.hits)) return { ok: false, message: '추측할 수 없음' };
    return { ok: true, branch: best.branch, hits: Math.max(best.inj, best.hits) };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// ════════ 현장 위치 ════════
// sites: [{ q, region, area, name, addr? }] → { ok, places: { q: { lat, lng, name, addr? } } }
async function geocodeSites(sites, origin, branch) {
  try {
    const places = {};
    const o = origin && origin.lat ? origin : null;
    const J = juris_(branch || (o && o.name));
    const list = (Array.isArray(sites) ? sites : []).slice(0, 60);
    const ckOf = s => 'site7:' + String((s && s.q) || '').trim() + '|' + (s.addr || '') + '|' + (s.units || '') + '@' + (J ? JSON.stringify(J) : o ? o.lat.toFixed(3) + ',' + o.lng.toFixed(3) : '');
    const fixes = await siteFixes_(list.map(s => [s.name || s.q, s.area]));
    const todo = [];
    list.forEach((s, i) => {
      const q = String((s && s.q) || '').trim();
      if (!q || q in places) return;
      if (fixes[i]) { places[q] = fixes[i]; return; } // 누군가 직접 넣어 둔 주소
      places[q] = null;
      todo.push(s);
    });
    const hit = await cache.getAll(todo.map(ckOf));
    const miss = todo.filter(s => !hit[ckOf(s)]);
    todo.forEach(s => { const h = hit[ckOf(s)]; if (h) places[String(s.q).trim()] = JSON.parse(h); });
    // 주소록 조각을 한꺼번에 받아 두고, 현장들을 동시에 찾기
    const book = {};
    await prefetchBook_(miss, book);
    const put = {};
    await pool_(miss, 6, async s => {
      let p = null;
      try { p = await findSite_(s, o, J, book); } catch (e) { /* 이 현장만 건너뜀 */ }
      if (p) { places[String(s.q).trim()] = p; put[ckOf(s)] = JSON.stringify(p); }
    });
    try { await cache.putAll(put, LONG_SEC); } catch (e) {}
    Object.keys(places).forEach(q => { if (!places[q]) delete places[q]; });
    return { ok: true, places: places };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// 상호 검색 결과 중 일정표의 동·읍·면에 있고, 지사 관할구역 안인 곳
async function findSite_(s, o, J, book) {
  const base = 'https://dapi.kakao.com/v2/local/search/';
  const area = String(s.area || '').trim();
  const name = String(s.name || '').trim();
  const near = o ? '&x=' + o.lng + '&y=' + o.lat + '&sort=distance' : '';
  const ok = d => {
    const a = ' ' + (d.address_name || '') + ' ' + (d.road_address_name || '');
    if (area && a.indexOf(' ' + area) < 0) return false;
    return inArea_(d, o, J);
  };
  if (!s.addr) {
    const all = await bookCandidates_(name, area, book);
    const cands = await rankCands_(name, s.units, J ? all.filter(a => inJuris_(a, J)) : all);
    // 같은 동·읍·면에 같은 이름 주소가 여럿이고 승강기 수로도 못 가리면 후보를 함께 보냄 (「맞는 곳 고르기」)
    const alts = cands.tie && cands.tie.length > 1 ? cands.tie.slice(0, 5).map(a => ({ a, n: cands.cnt[cands.indexOf(a)] || 0 })) : null;
    for (let i = 0; i < Math.min(cands.length, 5); i++) {
      const p = await addrPoint_(cands[i], o, J);
      if (p) return Object.assign({ lat: p.lat, lng: p.lng, name: name, addr: cands[i] }, alts ? { alts } : {});
    }
  }
  if (s.addr) {
    const ad = await kakaoGet_(base + 'address.json?size=3&query=' + encodeURIComponent(cleanAddr_(s.addr)));
    const d = (ad.documents || []).find(x => inArea_(x, o, J));
    if (d) return { lat: Number(d.y), lng: Number(d.x), name: name, addr: s.addr };
    const kw = await kakaoGet_(base + 'keyword.json?size=5&query=' + encodeURIComponent(cleanAddr_(s.addr)) + near);
    const k = (kw.documents || []).find(x => inArea_(x, o, J));
    if (k) return { lat: Number(k.y), lng: Number(k.x), name: name, addr: s.addr };
  }
  const queries = [String(s.q || ''), area + ' ' + name, name].filter(Boolean);
  for (let i = 0; i < queries.length; i++) {
    const kw = await kakaoGet_(base + 'keyword.json?size=15&query=' + encodeURIComponent(queries[i]) + near);
    const d = (kw.documents || []).find(ok);
    if (d) return { lat: Number(d.y), lng: Number(d.x), name: d.place_name || name, addr: d.road_address_name || d.address_name || '' };
  }
  if (/\d/.test(name)) {
    const q = [s.region, area, name.indexOf(area) === 0 ? name.slice(area.length) : name].filter(Boolean).join(' ');
    const ad = await kakaoGet_(base + 'address.json?size=5&query=' + encodeURIComponent(q));
    const d = (ad.documents || []).find(ok);
    if (d) return { lat: Number(d.y), lng: Number(d.x), name: name, addr: (d.road_address && d.road_address.address_name) || d.address_name || '' };
  }
  return null;
}

// 이름이 같은 건물이 여럿일 때 (예: 오주하이츠 · 오주하이츠A동 · 오주하이츠B동 → 같은 이름으로 묶임)
// 일정표 대수와 그 주소의 승강기 수가 맞는 곳, 주소 괄호 속 건물명이 다르지 않은 곳을 먼저
async function rankCands_(name, units, cands) {
  if (cands.length < 2) return cands;
  let counts = {};
  try { counts = ((await shard_('elv', bookFile_(bookKey_(name)))) || {})[bookKey_(name)] || {}; } catch (e) {}
  const nk = bookKey_(name), u = Number(units) || 0;
  const score = a => {
    let sc = 0;
    const n = (counts[a] || []).length;
    if (u && n) sc += n === u ? 3 : n > u ? 1 : -1; // 정기검사면 대수 = 승강기 수, 일부만 보면 승강기가 더 많음
    const bn = (String(a).match(/\(([^)]*)\)\s*$/) || [])[1];
    if (bn && !/[A-Z0-9]동$/.test(name)) sc += bookKey_(bn.split(',').pop()) === nk ? 1 : -2; // 괄호 속 건물명이 다른 건물이면 뒤로
    return sc;
  };
  const r = cands.map((a, i) => ({ a, i, sc: score(a) })).sort((x, y) => y.sc - x.sc || x.i - y.i);
  const out = r.map(x => x.a);
  // 확실한 경우만 그대로: 승강기 수가 대수와 딱 맞는 주소가 하나뿐이고, 그보다 승강기가 많은 주소(일부만 검사할 수 있음)도 없을 때
  // 그 밖에는 후보를 함께 보내 화면에서 「맞는 곳 고르기」
  const n = a => (counts[a] || []).length;
  const exact = cands.filter(a => u && n(a) === u).length;
  const more = cands.filter(a => u && n(a) > u).length;
  out.tie = exact === 1 && !more ? [] : out.slice(0, 5);
  out.cnt = out.map(n);
  return out;
}
async function addrPoint_(addr, o, J) {
  const ad = await kakaoGet_('https://dapi.kakao.com/v2/local/search/address.json?size=3&query=' + encodeURIComponent(cleanAddr_(addr)));
  const d = (ad.documents || []).find(x => inArea_(x, o, J));
  return d ? { lat: Number(d.y), lng: Number(d.x) } : null;
}

// 주소록·설치현황 조각 (data/bld, data/elv) — 서버가 켜져 있는 동안 기억
const SHARD_MEMO = { bld: new Map(), elv: new Map() };
async function shard_(kind, file) {
  const m = SHARD_MEMO[kind];
  if (m.has(file)) return m.get(file);
  const r = await getText_((kind === 'bld' ? BOOK_URL : ELV_URL) + file);
  let v = null;
  try { if (r.code === 200) v = JSON.parse(r.text); } catch (e) {}
  if (v) { if (m.size > 60) m.delete(m.keys().next().value); m.set(file, v); }
  return v;
}
async function prefetchBook_(list, book) {
  const files = [];
  list.forEach(s => { const f = bookFile_(bookKey_(s.name || '')); if (f && files.indexOf(f) < 0) files.push(f); });
  await pool_(files, 8, async f => { book[f] = await shard_('bld', f); });
}
async function bookCandidates_(name, area, book) {
  const k = bookKey_(name);
  if (k.length < 2) return [];
  const file = bookFile_(k);
  const shard = (book && book[file]) || (await shard_('bld', file));
  const list = (shard && shard[k]) || [];
  if (!area) return list;
  const hit = list.filter(a => a.indexOf(area) >= 0);
  return hit.length ? hit : list;
}

// ════════ 현장 주소 직접 지정 (모두 함께 씀) ════════
const FIX_SHARDS = 8;
function fixKey_(name, area) { return bookKey_(name) + '|' + String(area || '').trim(); }
function fixProp_(k) {
  let v = 5381;
  for (let i = 0; i < k.length; i++) v = (v * 33 + k.charCodeAt(i)) % 4294967296;
  return 'SITE_FIX_' + (v % FIX_SHARDS);
}
// [[name, area], …] → [fix | null, …]
async function siteFixes_(pairs) {
  const keys = pairs.map(p => fixKey_(p[0], p[1]));
  const propsNeeded = [...new Set(keys.filter(k => k.length >= 3).map(fixProp_))];
  const vals = propsNeeded.length ? (await redis_([['MGET', ...propsNeeded.map(p => 'p:' + p)]]))[0] : [];
  const m = {};
  propsNeeded.forEach((p, i) => { try { m[p] = JSON.parse(vals[i] || '{}'); } catch (e) { m[p] = {}; } });
  return keys.map((k, i) => {
    if (k.length < 3) return null;
    const f = (m[fixProp_(k)] || {})[k];
    return f ? { lat: f.y, lng: f.x, name: String(pairs[i][0] || ''), addr: f.a, fixed: true } : null;
  });
}
async function setSiteAddr(name, area, text, origin, branch) {
  try {
    name = String(name || '').trim();
    text = String(text || '').trim().slice(0, 120);
    if (!name) return { ok: false, message: '현장 이름을 알 수 없어요. 일정표를 다시 올려 주세요.' };
    if (text.length < 2) return { ok: false, message: '주소를 입력해 주세요.' };
    const o = origin && origin.lat ? origin : null;
    const J = juris_(branch || (o && o.name));
    const base = 'https://dapi.kakao.com/v2/local/search/';
    const near = x => inArea_(x, o, J);
    let hit = null;
    const ad = await kakaoGet_(base + 'address.json?size=5&query=' + encodeURIComponent(cleanAddr_(text)));
    const d = (ad.documents || []).find(near);
    if (d) {
      const road = d.road_address && d.road_address.address_name;
      hit = { y: Number(d.y), x: Number(d.x), a: road || d.address_name || text };
    } else {
      const nq = o ? '&x=' + o.lng + '&y=' + o.lat + '&sort=distance' : '';
      const kw = await kakaoGet_(base + 'keyword.json?size=5&query=' + encodeURIComponent(text) + nq);
      const k = (kw.documents || []).find(near);
      if (k) hit = { y: Number(k.y), x: Number(k.x), a: k.road_address_name || k.address_name || text };
    }
    if (!hit) return { ok: false, message: J ? '관할구역(' + JURIS[branch || o.name] + ') 안에서 그 주소를 찾지 못했어요. 도로명·지번 주소로 다시 넣어 주세요.' : '그 주소를 지도에서 찾지 못했어요. 도로명·지번 주소로 다시 넣어 주세요.' };
    hit.t = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    const k = fixKey_(name, area);
    const prop = fixProp_(k);
    const m = JSON.parse((await props.get(prop)) || '{}');
    m[k] = hit;
    await props.set(prop, JSON.stringify(m));
    return { ok: true, place: { lat: hit.y, lng: hit.x, name: name, addr: hit.a, fixed: true } };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
async function clearSiteAddr(name, area) {
  try {
    const k = fixKey_(name, area);
    const prop = fixProp_(k);
    const m = JSON.parse((await props.get(prop)) || '{}');
    delete m[k];
    await props.set(prop, JSON.stringify(m));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// 하루 보기에 필요한 것을 한 번에 — 현장 위치 + 방문 순서대로 구간 거리
async function dayBundle(need, origin, branch, order) {
  try {
    const g = await geocodeSites(need || [], origin, branch);
    if (!g.ok) return g;
    const key = p => Number(p.lat).toFixed(5) + ',' + Number(p.lng).toFixed(5);
    const stops = [];
    (Array.isArray(order) ? order : []).forEach(x => {
      const p = x && x.lat != null ? x : g.places[x && x.q];
      if (!p || !p.lat) return;
      const last = stops[stops.length - 1];
      if (last && key(last) === key(p)) return;
      stops.push({ lat: Number(p.lat), lng: Number(p.lng) });
    });
    const o = origin && origin.lat ? { lat: Number(origin.lat), lng: Number(origin.lng) } : null;
    const pts = o ? [o].concat(stops, [o]) : stops;
    const keys = [], pairs = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const k = key(pts[i]) + '>' + key(pts[i + 1]);
      if (keys.indexOf(k) >= 0) continue;
      keys.push(k);
      pairs.push([pts[i].lat, pts[i].lng, pts[i + 1].lat, pts[i + 1].lng]);
    }
    const legs = {};
    let src = '';
    if (pairs.length) {
      const r = await routeLegs(pairs);
      if (r.ok) {
        keys.forEach((k, i) => (legs[k] = { km: r.km[i], min: r.min ? r.min[i] : null }));
        src = r.src;
      }
    }
    return { ok: true, places: g.places, legs: legs, src: src };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// 자동차 구간 거리: 티맵(앱키 있으면) → 실패 구간은 카카오내비. 6시간 캐시
async function routeLegs(pairs) {
  try {
    // 구간 거리: 카카오 자동차 길찾기(추천경로)가 기본 — 무료 쿼터 안에서
    // (네이버 키가 있으면 네이버 「최적」, 카카오가 실패한 구간만 티맵)
    const tmapKey = env_('TMAP_APP_KEY');
    const nvId = env_('NAVER_MAP_KEY_ID'), nvKey = env_('NAVER_MAP_KEY');
    const nv = !!(nvId && nvKey);
    const list = (Array.isArray(pairs) ? pairs : []).slice(0, 30);
    const ids = list.map(p => (nv ? 'legN:' : 'legK:') + p.map(v => Number(v).toFixed(5)).join(','));
    const hit = await cache.getAll(ids);
    const out = list.map((p, i) => (hit[ids[i]] ? JSON.parse(hit[ids[i]]) : null));
    const used = new Set();
    const todo = () => out.map((r, i) => (r ? -1 : i)).filter(i => i >= 0);
    todo().forEach(i => {
      const p = list[i];
      if (Math.abs(p[0] - p[2]) < 1e-5 && Math.abs(p[1] - p[3]) < 1e-5) out[i] = { km: 0, min: 0 };
    });
    if (nv && todo().length) {
      await pool_(todo(), 6, async i => {
        const q = 'start=' + list[i][1] + ',' + list[i][0] + '&goal=' + list[i][3] + ',' + list[i][2] + '&option=traoptimal';
        const hd = { headers: { 'x-ncp-apigw-api-key-id': nvId, 'x-ncp-apigw-api-key': nvKey } };
        for (const host of ['https://maps.apigw.ntruss.com', 'https://naveropenapi.apigw.ntruss.com']) {
          const r = await getText_(host + '/map-direction/v1/driving?' + q, hd);
          try {
            if (r.code !== 200) continue;
            const j = JSON.parse(r.text);
            if (j.code === 1) { out[i] = { km: 0, min: 0 }; return; } // 출발지 = 도착지
            const sm = j.route && j.route.traoptimal && j.route.traoptimal[0] && j.route.traoptimal[0].summary;
            if (sm) { out[i] = { km: Math.round(sm.distance / 100) / 10, min: Math.round(sm.duration / 60000) }; used.add('네이버'); return; }
          } catch (e) { /* 다음 주소로 */ }
        }
      });
    }
    if (todo().length) {
      const key = getKakaoKey_();
      await pool_(todo(), 6, async i => {
        const r = await getText_('https://apis-navi.kakaomobility.com/v1/directions?origin=' + list[i][1] + ',' + list[i][0]
          + '&destination=' + list[i][3] + ',' + list[i][2] + '&priority=RECOMMEND', { headers: { Authorization: 'KakaoAK ' + key } });
        try {
          const route = (JSON.parse(r.text).routes || [])[0];
          if (!route) return;
          if (route.result_code === 104) out[i] = { km: 0, min: 0 };
          else if (route.result_code === 0) { out[i] = { km: Math.round(route.summary.distance / 100) / 10, min: Math.round(route.summary.duration / 60) }; used.add('카카오'); }
        } catch (e) { /* 티맵으로 */ }
      });
    }
    if (tmapKey && todo().length) {
      await pool_(todo(), 6, async i => {
        const r = await getText_('https://apis.openapi.sk.com/tmap/routes?version=1&format=json', {
          method: 'POST', headers: { appKey: tmapKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ startX: String(list[i][1]), startY: String(list[i][0]), endX: String(list[i][3]), endY: String(list[i][2]),
            reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO', searchOption: '0' }),
        });
        try {
          if (r.code !== 200) return;
          const f = (JSON.parse(r.text).features || [])[0];
          const pr = f && f.properties;
          if (pr && pr.totalDistance != null) { out[i] = { km: Math.round(pr.totalDistance / 100) / 10, min: Math.round((pr.totalTime || 0) / 60) }; used.add('TMAP'); }
        } catch (e) { /* 계산 실패 구간 */ }
      });
    }
    const src = used.size ? [...used].join('·') : nv ? '네이버' : '카카오';
    const put = {};
    out.forEach((r, i) => { if (r && !hit[ids[i]]) put[ids[i]] = JSON.stringify(r); });
    try { await cache.putAll(put, LONG_SEC); } catch (e) {}
    return { ok: true, km: out.map(r => (r ? r.km : null)), min: out.map(r => (r ? r.min : null)), src: src };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// ════════ 공공데이터: 검사접수정보 · 승강기 정보 ════════
async function recptnList(st, en, branch) {
  try {
    const key = env_('DATA_GO_KR_KEY');
    if (!key) return { ok: true, list: [], note: 'DATA_GO_KR_KEY 없음' };
    if (!/^\d{8}$/.test(String(st)) || !/^\d{8}$/.test(String(en))) return { ok: false, message: '날짜 형식 오류' };
    const list = await cached_('recptn5:' + st + '-' + en + ':' + (branch || ''), async () => {
      const out = [];
      for (let page = 1; page <= 10; page++) {
        const r = await getText_('https://apis.data.go.kr/B553664/ElevatorRecptnService/getRecptnV1?serviceKey=' + encodeURIComponent(key)
          + '&_type=json&numOfRows=1000&pageNo=' + page + '&inspct_st_de=' + st + '&inspct_en_de=' + en);
        if (r.code !== 200) throw new Error('검사접수정보 오류(' + r.code + ')');
        const body = (JSON.parse(r.text).response || {}).body || {};
        let items = (body.items && body.items.item) || [];
        if (!Array.isArray(items)) items = [items];
        items.forEach(it => {
          if (branch && String(it.inspctInsttNm || '') !== branch) return;
          out.push({ d: String(it.inspctDt), nm: String(it.buldNm || '').trim(), addr: String(it.address || '').trim(),
            kind: String(it.inspctKindNm || ''), inst: String(it.inspctInsttNm || '').trim(),
            mnt: String(it.ledgMntCompanyNm || '').trim(), tel: String(it.ledgMntHedofcTelno || '').trim(),
            mfr: String(it.ledgMnfcturCompanyNm || '').trim(),
            mfrTel: String(it.ledgMnfcturHedofcTelno || it.reqstMnfcturCompanyTelno || '').trim(),
            form: [it.ledgElvtrDiv, it.ledgElvtrForm].map(x => String(x || '').trim()).filter(Boolean).join(' · '),
            no: String(it.elvtrUniqueNo || '') });
        });
        if (page * 1000 >= Number(body.totalCount || 0)) break;
      }
      return out;
    });
    return { ok: true, list: list || [] };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

async function siteElevators(list, branch) {
  try {
    const key = env_('DATA_GO_KR_KEY');
    if (!key) return { ok: true, info: {}, note: 'DATA_GO_KR_KEY 없음' };
    const J = juris_(branch);
    list = (Array.isArray(list) ? list : []).slice(0, 25);
    const files = [];
    list.forEach(s => { const f = bookFile_(bookKey_(s.name || '')); if (f && files.indexOf(f) < 0) files.push(f); });
    const shards = {};
    await pool_(files, 8, async f => { shards[f] = await shard_('elv', f); });
    const norm = a => cleanAddr_(a).replace(/\s/g, '');
    const want = {};
    list.forEach(s => {
      const k = bookKey_(s.name || '');
      const m = (shards[bookFile_(k)] || {})[k] || {};
      let addrs = Object.keys(m).filter(a => inJuris_(a, J));
      if (s.addr) {
        const hit = addrs.filter(a => norm(a) === norm(s.addr) || norm(a).indexOf(norm(s.addr)) === 0 || norm(s.addr).indexOf(norm(a)) === 0);
        if (hit.length) addrs = hit;
        else if (s.area) addrs = addrs.filter(a => a.indexOf(s.area) >= 0);
      } else if (s.area) addrs = addrs.filter(a => a.indexOf(s.area) >= 0);
      const nos = (addrs.length === 1 ? m[addrs[0]] : []).concat(s.nos || []);
      want[s.q] = nos.filter((x, i) => x && nos.indexOf(x) === i).slice(0, 60);
    });
    const all = [];
    Object.keys(want).forEach(q => want[q].forEach(n => { if (all.indexOf(n) < 0) all.push(n); }));
    const hit = await cache.getAll(all.map(n => 'elv1:' + n));
    const info = {};
    const miss = all.filter(n => { const h = hit['elv1:' + n]; if (h) info[n] = JSON.parse(h); return !h; }).slice(0, 150);
    const base = 'https://apis.data.go.kr/B553664/ElevatorInformationService/getElevatorViewM?serviceKey=' + encodeURIComponent(key) + '&elevator_no=';
    const put = {};
    await pool_(miss, 10, async n => {
      const t = (await getText_(base + n)).text;
      if (!/<item>/.test(t)) return;
      const g = tag => ((t.match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>')) || [])[1] || '').trim();
      const v = { no: n, ho: g('elvtrAsignNo'), mr: g('mrYn'), form: g('elvtrFormNm'), kind: g('elvtrKindNm'),
        cap: g('ratedCap').replace(/\s+/g, ''), load: g('liveLoad').replace(/\s+/g, ''), floors: g('shuttleFloorCnt'),
        year: g('installationDe').slice(0, 4), model: g('elvtrModel'), stts: g('elvtrStts') };
      info[n] = v;
      put['elv1:' + n] = JSON.stringify(v);
    });
    try { await cache.putAll(put, CACHE_SEC); } catch (e) {}
    const out = {};
    Object.keys(want).forEach(q => {
      const L = want[q].map(n => info[n]).filter(Boolean).filter(v => v.stts !== '철거' && v.stts !== '말소');
      if (!L.length) return;
      const uniq = f => L.map(f).filter((x, i, a) => x && a.indexOf(x) === i);
      out[q] = {
        n: L.length, mr: L.filter(v => v.mr === 'Y').length, mrl: L.filter(v => v.mr === 'N').length,
        forms: uniq(v => v.form), kinds: uniq(v => v.kind), caps: uniq(v => v.cap),
        floors: uniq(v => v.floors), years: uniq(v => v.year).sort(),
        list: L.map(v => ({ no: v.no, ho: v.ho, mr: v.mr, form: v.form, cap: v.cap, year: v.year, model: v.model, floors: v.floors }))
          .sort((a, b) => (parseInt(a.ho, 10) || 999) - (parseInt(b.ho, 10) || 999)),
      };
    });
    return { ok: true, info: out };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// ════════ 지사 공유 일정표 ════════
const BRANCH_RE = /^[가-힣]{2,12}(지사|출장소)$/;
// 주마다 따로 보관: p:WEEK:지사@월요일 (+ :meta, :prev, :prev:meta), 목록은 p:WEEKIDX:지사
// 다음 주 일정표를 올려도 이번 주는 그대로 — 화면은 「이번 주 + 다음 주」를 함께 받음
const monOf_ = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() || 7) - 1)); return d.toISOString().slice(0, 10); };
const addDays_ = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const wkK_ = (b, mon) => 'p:WEEK:' + b + '@' + mon;
async function shareWeek(branch, data, force, by, ctx) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch)) throw new Error('지사를 먼저 골라 주세요.');
    if (!data || !Array.isArray(data.days) || !data.days.length) throw new Error('일정표가 비어 있어요.');
    const isos = data.days.map(d => d.iso).filter(Boolean).sort();
    if (!isos.length) throw new Error('일정표 날짜를 찾지 못했어요.');
    const mon = monOf_(isos[0]), last = isos[isos.length - 1];
    const thisMon = monOf_(kstToday_());
    const json = JSON.stringify({ source: data.source || '', days: data.days });
    if (json.length > 400000) throw new Error('일정표가 너무 커서 공유하지 못했어요.');
    const at = Date.now();
    const k = wkK_(branch, mon), ik = 'p:WEEKIDX:' + branch, lk = 'p:WEEK:' + branch;
    // 바로 전 일정표 하나는 남겨 둠 (잘못 올렸을 때 「이전 일정표로 되돌리기」) — 주마다
    const [curJson, curMeta, idxJ, lj, lm, lpj, lpm] = await redis_([['GET', k], ['GET', k + ':meta'], ['GET', ik], ['GET', lk], ['GET', lk + ':meta'], ['GET', lk + ':prev'], ['GET', lk + ':prev:meta']]);
    let idx = JSON.parse(idxJ || '[]');
    const cmds = [];
    // 예전 방식(한 칸)으로 올라가 있던 일정표는 그 주 칸으로 옮겨 둠
    if (!idxJ && lj) {
      try {
        const om = monOf_(JSON.parse(lj).days.map(d => d.iso).sort()[0]);
        if (om !== mon) {
          cmds.push(['SET', wkK_(branch, om), lj], ['SET', wkK_(branch, om) + ':meta', lm || '{}']);
          if (lpj) cmds.push(['SET', wkK_(branch, om) + ':prev', lpj], ['SET', wkK_(branch, om) + ':prev:meta', lpm || '{}']);
          idx.push(om);
        }
      } catch (e) {}
    }
    const meta = { branch, at, source: data.source || '', last, mon, by: String(by || '').trim().slice(0, 20), email: (ctx && ctx.email) || '' };
    cmds.push(['SET', k, json], ['SET', k + ':meta', JSON.stringify(meta)]);
    const prevJ = curJson || (!idxJ && lj && monOf_(JSON.parse(lj).days.map(d => d.iso).sort()[0]) === mon ? lj : null);
    const prevM = curJson ? curMeta : lm;
    if (prevJ) cmds.push(['SET', k + ':prev', prevJ], ['SET', k + ':prev:meta', prevM || '{}']);
    if (idx.indexOf(mon) < 0) idx.push(mon);
    idx.sort();
    // 3주보다 오래된 주는 지움 (여비입력용 기록은 따로 있음)
    const keep = addDays_(thisMon, -21);
    idx.filter(m => m < keep).forEach(m => cmds.push(['DEL', wkK_(branch, m), wkK_(branch, m) + ':meta', wkK_(branch, m) + ':prev', wkK_(branch, m) + ':prev:meta']));
    idx = idx.filter(m => m >= keep);
    cmds.push(['SET', ik, JSON.stringify(idx)]);
    // 지사 목록(「일정표 있음」)용 한 칸은 가장 늦은 주로
    if (mon >= idx[idx.length - 1]) cmds.push(['SET', lk, json], ['SET', lk + ':meta', JSON.stringify(meta)]);
    await redis_(cmds);
    await archiveWeek_(branch, data);
    const all = JSON.parse((await props.get('WEEKS')) || '[]');
    if (all.indexOf(branch) < 0) { all.push(branch); await props.set('WEEKS', JSON.stringify(all)); }
    return { ok: true, at, by: meta.by, hasPrev: !!prevJ, mon, past: mon < thisMon, next: mon > thisMon };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
// ════════ 지사 일정표 고치기 (내 조만) ════════
// patch = { members: [...], stops: [{ time, name, area, kind, units, ed }] } — 그날 우리 조를 통째로 바꿈
// 처음 고칠 때 원래 내용(orig)을 남겨 두고 「고치기 전으로 되돌리기」로 돌아감
async function weekKeyFor_(branch, iso) {
  const idx = JSON.parse((await redis_([['GET', 'p:WEEKIDX:' + branch]]))[0] || '[]');
  const m = monOf_(iso);
  return idx.indexOf(m) >= 0 ? wkK_(branch, m) : 'p:WEEK:' + branch;
}
async function editTeam(branch, by, iso, team, patch, force, ctx) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch)) throw new Error('지사가 올바르지 않아요.');
    const me = nmKey_(by);
    if (!me) throw new Error('이름을 먼저 넣어 주세요.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) throw new Error('날짜가 올바르지 않아요.');
    const k = await weekKeyFor_(branch, iso);
    const [json, metaJ] = await redis_([['GET', k], ['GET', k + ':meta']]);
    if (!json) throw new Error('그 주 일정표가 없어요.');
    const w = JSON.parse(json);
    const d = (w.days || []).find(x => x.iso === iso);
    const t = d && (d.teams || []).find(x => x.team === team);
    if (!t) throw new Error('그날 ' + team + ' 일정을 찾지 못했어요. 새로고침해 주세요.');
    // 내 조만 (지금 조원이거나, 고치기 전 원래 조원)
    const mine = x => (x || []).some(m => nmKey_(m) === me);
    if (!mine(t.members) && !mine(t.orig && t.orig.members)) throw new Error('우리 조 일정만 고칠 수 있어요.');
    const clean = v => String(v == null ? '' : v).replace(/[<>]/g, '').trim();
    const members = (patch && Array.isArray(patch.members) ? patch.members : t.members).map(clean).filter(Boolean).slice(0, 6);
    if (!members.length) throw new Error('조원을 한 명 이상 넣어 주세요.');
    const stops = (patch && Array.isArray(patch.stops) ? patch.stops : t.stops).slice(0, 12).map(x => ({
      time: clean(x.time).slice(0, 5), name: clean(x.name).slice(0, 40), area: clean(x.area).slice(0, 12),
      kind: clean(x.kind).slice(0, 4), units: x.units === '' || x.units == null ? null : Math.max(0, Math.min(99, Number(x.units) || 0)),
      ed: x.ed ? 1 : undefined,
    })).filter(x => x.name);
    // 처음 보는 이름: 이번 주 일정표 어디에도 없는 이름이면 한 번 확인
    if (!force) {
      const all = new Set();
      (w.days || []).forEach(x => { (x.teams || []).forEach(tm => (tm.members || []).forEach(m => all.add(nmKey_(m)))); (x.vacation || []).forEach(v => all.add(nmKey_(v))); });
      (t.orig ? t.orig.members : []).forEach(m => all.add(nmKey_(m)));
      const unknown = members.filter(m => !all.has(nmKey_(m))).map(bare_);
      if (unknown.length) return { ok: false, unknown, message: '이번 주 일정표에 없는 이름이에요: ' + unknown.join(', ') };
    }
    if (!t.orig) t.orig = { members: t.members, stops: t.stops };
    const what = [];
    if (JSON.stringify(members.map(nmKey_)) !== JSON.stringify((t.members || []).map(nmKey_))) what.push('조원');
    if (JSON.stringify(stops.map(x => [x.time, x.name, x.area, x.kind, x.units])) !== JSON.stringify((t.stops || []).map(x => [x.time, x.name, x.area, x.kind, x.units]))) what.push('현장');
    t.members = members;
    t.stops = stops;
    t.sites = new Set(stops.map(x => x.name)).size;
    t.edit = { at: Date.now(), by: bare_(by).slice(0, 20), what: what.join('·') || '내용' };
    const meta = JSON.parse(metaJ || '{}');
    meta.rev = Date.now();
    await redis_([['SET', k, JSON.stringify(w)], ['SET', k + ':meta', JSON.stringify(meta)],
      ['SET', k + ':editlog', JSON.stringify([{ iso, team, at: t.edit.at, by: t.edit.by, email: (ctx && ctx.email) || '', what: t.edit.what }].concat(JSON.parse((await redis_([['GET', k + ':editlog']]))[0] || '[]')).slice(0, 200))]]);
    await archiveWeek_(branch, w);
    return { ok: true, edit: t.edit };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
// 고치기 전으로 되돌리기 (처음 올린 일정표 내용으로)
async function undoTeamEdit(branch, by, iso, team, ctx) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch)) throw new Error('지사가 올바르지 않아요.');
    const me = nmKey_(by);
    const k = await weekKeyFor_(branch, iso);
    const [json, metaJ] = await redis_([['GET', k], ['GET', k + ':meta']]);
    if (!json) throw new Error('그 주 일정표가 없어요.');
    const w = JSON.parse(json);
    const d = (w.days || []).find(x => x.iso === iso);
    const t = d && (d.teams || []).find(x => x.team === team);
    if (!t || !t.orig) return { ok: false, message: '되돌릴 고친 내용이 없어요.' };
    const mine = x => (x || []).some(m => nmKey_(m) === me);
    if (!mine(t.members) && !mine(t.orig.members)) throw new Error('우리 조 일정만 되돌릴 수 있어요.');
    t.members = t.orig.members;
    t.stops = t.orig.stops;
    t.sites = new Set(t.stops.map(x => x.name)).size;
    delete t.orig;
    delete t.edit;
    const meta = JSON.parse(metaJ || '{}');
    meta.rev = Date.now();
    await redis_([['SET', k, JSON.stringify(w)], ['SET', k + ':meta', JSON.stringify(meta)]]);
    await archiveWeek_(branch, w);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// 지사에 올라온 주들 중 화면에 보일 것: 이번 주(없으면 가장 가까운 지난 주) + 다음 주
async function weekSlots_(branch) {
  const thisMon = monOf_(kstToday_()), nextMon = addDays_(thisMon, 7);
  const idx = JSON.parse((await redis_([['GET', 'p:WEEKIDX:' + branch]]))[0] || '[]');
  if (!idx.length) {
    // 예전 방식(한 칸)
    const lk = 'p:WEEK:' + branch;
    const [json, meta, pm] = await redis_([['GET', lk], ['GET', lk + ':meta'], ['GET', lk + ':prev:meta']]);
    if (!json) return [];
    const d = JSON.parse(json);
    return [{ mon: monOf_(d.days.map(x => x.iso).sort()[0]), d, m: JSON.parse(meta || '{}'), p: pm ? JSON.parse(pm) : null, legacy: true }];
  }
  const cur = idx.indexOf(thisMon) >= 0 ? thisMon : idx.filter(m => m < thisMon).pop();
  const pick = [cur, idx.indexOf(nextMon) >= 0 ? nextMon : null].filter(Boolean);
  if (!pick.length && idx.length) pick.push(idx[0]); // 앞으로 올 주만 있으면 가장 가까운 것
  const ks = [];
  pick.forEach(m => ks.push(wkK_(branch, m), wkK_(branch, m) + ':meta', wkK_(branch, m) + ':prev:meta'));
  const v = (await redis_([['MGET', ...ks]]))[0] || [];
  return pick.map((m, i) => v[i * 3] ? { mon: m, d: JSON.parse(v[i * 3]), m: JSON.parse(v[i * 3 + 1] || '{}'), p: v[i * 3 + 2] ? JSON.parse(v[i * 3 + 2]) : null } : null).filter(Boolean);
}

// ════════ 지난 일정표 기록 (여비입력용: 지난달 1일 ~ 이번 달) ════════
// 주마다 p:HIST:지사:첫날 에 압축해 두고, 지난달보다 오래된 주는 지움
const zlib = require('zlib');
const kstToday_ = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const prevMonth1_ = () => { const t = kstToday_(); const y = +t.slice(0, 4), m = +t.slice(5, 7); return (m === 1 ? y - 1 + '-12' : y + '-' + String(m - 1).padStart(2, '0')) + '-01'; };
async function archiveWeek_(branch, data, strict) {
  try {
    const isos = (data.days || []).map(d => d.iso).filter(Boolean).sort();
    if (!isos.length) return;
    const ik = 'p:HIST:' + branch;
    const idx = JSON.parse((await redis_([['GET', ik]]))[0] || '[]');
    const first = isos[0], keep = prevMonth1_();
    const z = zlib.gzipSync(JSON.stringify({ source: data.source || '', days: data.days, by: data.by || '', email: data.email || '', at: data.at || Date.now() })).toString('base64');
    let list = idx.filter(x => x.first !== first);
    list.push({ first, last: isos[isos.length - 1] });
    const drop = list.filter(x => x.last < keep);
    list = list.filter(x => x.last >= keep).sort((a, b) => (a.first < b.first ? -1 : 1));
    const cmds = [['SET', ik + ':' + first, z, 'EX', 75 * 86400], ['SET', ik, JSON.stringify(list)]];
    drop.forEach(x => cmds.push(['DEL', ik + ':' + x.first]));
    await redis_(cmds);
  } catch (e) {
    if (strict) throw e; // 기록 실패해도 공유는 그대로
  }
}
// 지난 일정표 올리기 (여비입력): 기록에만 넣고, 지금 보고 있는 일정표는 그대로
async function archiveUpload(branch, data, by, ctx) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch)) throw new Error('지사를 먼저 골라 주세요.');
    if (!data || !Array.isArray(data.days) || !data.days.length) throw new Error('일정표가 비어 있어요.');
    const isos = data.days.map(d => d.iso).filter(Boolean).sort();
    const keep = prevMonth1_(), today = kstToday_();
    if (!isos.length || isos[isos.length - 1] < keep) return { ok: false, old: true, message: '지난달 1일보다 이전 일정표는 올릴 수 없어요 (' + isos[0] + ' ~).' };
    if (isos[0] > today) return { ok: false, message: '아직 오지 않은 주의 일정표예요. 「내 정보 → 일정표 바꾸기」로 올려 주세요.' };
    const json = JSON.stringify({ source: data.source || '', days: data.days });
    if (json.length > 400000) throw new Error('일정표가 너무 커서 올리지 못했어요.');
    await archiveWeek_(branch, { source: data.source || '', days: data.days, by: String(by || '').trim().slice(0, 20), email: (ctx && ctx.email) || '', at: Date.now() }, true);
    return { ok: true, first: isos[0], last: isos[isos.length - 1] };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
// 한 달 동안 지사 일정표의 날들 (기록 + 지금 올라가 있는 주)
async function monthDays_(branch, ym) {
  const byIso = {};
  const add = d => (d.days || []).forEach(x => { if (x.iso && x.iso.slice(0, 7) === ym) byIso[x.iso] = x; });
  // 바로 전 일정표(기록 기능 전에 올린 주일 수 있음) → 기록 → 지금 것 순으로 덮어씀
  const [pj] = await redis_([['GET', 'p:WEEK:' + branch + ':prev']]);
  try { if (pj) add(JSON.parse(pj)); } catch (e) {}
  const idx = JSON.parse((await redis_([['GET', 'p:HIST:' + branch]]))[0] || '[]').filter(x => x.last.slice(0, 7) >= ym && x.first.slice(0, 7) <= ym);
  if (idx.length) {
    const vals = (await redis_([['MGET', ...idx.map(x => 'p:HIST:' + branch + ':' + x.first)]]))[0] || [];
    vals.forEach(v => { try { if (v) add(JSON.parse(zlib.gunzipSync(Buffer.from(v, 'base64')).toString())); } catch (e) {} });
  }
  const cur = await getWeek(branch);
  if (cur.ok) add(cur);
  return Object.keys(byIso).sort().map(k => byIso[k]);
}
// 여비입력: 그 달 내 근무일·휴가 (ym: 'YYYY-MM' — 지난달·이번 달만)
async function travelMonth(branch, name, ym) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch) && !(branch === DEMO_BRANCH && demoOn_())) return { ok: false, message: '지사가 올바르지 않아요.' };
    const t = kstToday_();
    const okYm = [t.slice(0, 7), prevMonth1_().slice(0, 7)];
    if (okYm.indexOf(String(ym)) < 0) return { ok: false, message: '지난달과 이번 달만 볼 수 있어요.' };
    const n = nmKey_(name);
    if (!n) return { ok: false, needName: true, message: '이름을 넣어 주세요.' };
    const all = branch === DEMO_BRANCH ? demoWeek_().days.filter(d => d.iso.slice(0, 7) === ym) : await monthDays_(branch, ym);
    const days = [];
    all.forEach(d => {
      const me = (d.teams || []).find(tm => (tm.members || []).some(m => nmKey_(m) === n));
      const off = (d.vacation || []).some(v => nmKey_(v) === n);
      if (me) days.push({ iso: d.iso, label: d.label, team: me.team, members: me.members, stops: me.stops || [] });
      else if (off) days.push({ iso: d.iso, label: d.label, off: true });
    });
    return { ok: true, ym, days };
  } catch (e) {
    return { ok: false, message: '여비 기록을 읽지 못했어요: ' + e.message };
  }
}

// 이전 일정표로 되돌리기 (지금 것과 맞바꿈 → 한 번 더 누르면 원래대로)
async function restoreWeek(branch, by, mon, ctx) {
  try {
    branch = String(branch || '').trim();
    if (!BRANCH_RE.test(branch)) throw new Error('지사가 올바르지 않아요.');
    const slots = await weekSlots_(branch);
    const sl = slots.find(x => x.mon === mon) || slots[0];
    if (!sl) return { ok: false, message: '되돌릴 이전 일정표가 없어요.' };
    const k = sl.legacy ? 'p:WEEK:' + branch : wkK_(branch, sl.mon);
    const [cj, cm, pj, pm] = await redis_([['GET', k], ['GET', k + ':meta'], ['GET', k + ':prev'], ['GET', k + ':prev:meta']]);
    if (!pj) return { ok: false, message: '되돌릴 이전 일정표가 없어요.' };
    const m = Object.assign(JSON.parse(pm || '{}'), { restored: { at: Date.now(), by: String(by || '').trim().slice(0, 20), email: (ctx && ctx.email) || '' } });
    await redis_([['SET', k, pj], ['SET', k + ':meta', JSON.stringify(m)], ['SET', k + ':prev', cj], ['SET', k + ':prev:meta', cm || '{}']]);
    await archiveWeek_(branch, JSON.parse(pj));
    return { ok: true, source: m.source };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
// 플레이스토어 심사용 예시 지사 (REVIEW_LOGIN 이 있을 때만): 가상 이름 일정표를 이번 주 날짜로
const DEMO_BRANCH = '심사용지사';
const demoOn_ = () => !!env_('REVIEW_LOGIN');
function demoWeek_() {
  const d = require('./demo-week.json');
  const now = new Date(Date.now() + 9 * 3600e3), dow = now.getUTCDay() || 7;
  const mon = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow + 1));
  const days = d.days.map((x, i) => {
    const t = new Date(mon.getTime() + i * 864e5), m = t.getUTCMonth() + 1, dd = t.getUTCDate();
    return Object.assign({}, x, { iso: t.toISOString().slice(0, 10), label: m + '/' + dd + ' (' + '일월화수목금토'[t.getUTCDay()] + ')' });
  });
  return { ok: true, branch: DEMO_BRANCH, source: d.source, days, at: mon.getTime(), last: days[days.length - 1].iso, by: '', hasPrev: false, prevSource: '' };
}
async function getWeek(branch) {
  try {
    branch = String(branch || '').trim();
    if (branch === DEMO_BRANCH && demoOn_()) return demoWeek_();
    if (!BRANCH_RE.test(branch)) return { ok: false, message: '지사 이름이 올바르지 않아요.' };
    const slots = await weekSlots_(branch);
    if (!slots.length) return { ok: false, message: branch + '에 공유된 일정표가 아직 없어요.' };
    const thisMon = monOf_(kstToday_());
    const byIso = {};
    slots.forEach(x => (x.d.days || []).forEach(d => { if (d.iso) byIso[d.iso] = d; }));
    const days = Object.keys(byIso).sort().map(k => byIso[k]);
    const weeks = slots.map(x => ({ mon: x.mon, next: x.mon > thisMon, source: x.d.source || '', at: x.m.at, rev: x.m.rev || 0, by: x.m.by || '', hasPrev: !!x.p, prevSource: x.p ? x.p.source || '' : '' }));
    const c = weeks[0];
    return { ok: true, branch, source: c.source, days, at: Math.max(...weeks.map(w => w.at || 0)), last: days[days.length - 1].iso, by: c.by, hasPrev: c.hasPrev, prevSource: c.prevSource, weeks };
  } catch (e) {
    return { ok: false, message: '공유 일정표를 읽지 못했어요: ' + e.message };
  }
}

// 이름으로 내 일정만: 내 조 + 같은 날 같은 현장에 가는 다른 조(그 현장만) + 내 휴가·지원
// (지사 전체 명단·휴가자는 보내지 않음)
const nmKey_ = s => bare_(s).replace(/\s/g, '');
async function myWeek(branch, name, ctx) {
  const wk = await getWeek(branch);
  if (!wk.ok) return Object.assign({}, wk, { noWeek: true });
  const n = nmKey_(name);
  if (!n) return { ok: false, needName: true, message: '이름을 넣어 주세요.' };
  const site = s => placeName_(s.name).replace(/\s/g, '');
  let me0 = '';
  const days = wk.days.map(d => {
    const teams = d.teams || [];
    const me = teams.find(t => (t.members || []).some(m => nmKey_(m) === n));
    if (me && !me0) me0 = bare_(me.members.find(m => nmKey_(m) === n));
    const vacation = (d.vacation || []).filter(v => nmKey_(v) === n);
    if (vacation.length && !me0) me0 = bare_(vacation[0]);
    const support = (d.support || []).filter(x => String(x).replace(/\s/g, '').includes(n));
    const mine = new Set(me ? (me.stops || []).map(site) : []);
    const others = me ? teams.filter(t => t !== me)
      .map(t => Object.assign({}, t, { stops: (t.stops || []).filter(s => mine.has(site(s))) }))
      .filter(t => t.stops.length) : [];
    const strip = t => { const o = Object.assign({}, t); delete o.orig; return o; };
    return { label: d.label, iso: d.iso, teams: me ? [strip(me)].concat(others.map(strip)) : [], vacation, support };
  });
  if (!me0) return { ok: false, notFound: true, message: '이번 주 ' + wk.branch + ' 일정표에 \'' + bare_(name) + '\' 님이 없어요. 이름을 확인해 주세요.' };
  await recordUse_(wk.branch, me0, ctx && ctx.app ? 'app' : 'web');
  return { ok: true, branch: wk.branch, name: me0, source: wk.source, days, at: wk.at, by: wk.by || '', hasPrev: !!wk.hasPrev, prevSource: wk.prevSource || '', weeks: wk.weeks || [] };
}

// ════════ 홈 화면 위젯 ════════
const W_KEY_RE = /^[a-z0-9]{12,32}$/;

// 위젯에 보여 줄 날의 현장 좌표·구간 거리가 없으면 찾아서 저장 (처음 한 번만)
const fixesHas_ = (s, all, fixes) => !!fixes[all.indexOf(s)];
async function withCoords_(key, data) {
  try {
    const today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    const targets = (data.days || []).filter(d => d.iso >= monOf_(today) && d.stops && d.stops.length).slice(0, 12);
    const need = [];
    let changed = false;
    const all = [];
    targets.forEach(d => d.stops.forEach(s => all.push(s)));
    const fixes = await siteFixes_(all.map(s => [s.name, s.area]));
    all.forEach((s, i) => {
      const fx = s.name ? fixes[i] : null;
      if (fx && (s.lat !== fx.lat || s.lng !== fx.lng || s.unsure)) { s.lat = fx.lat; s.lng = fx.lng; s.addr = fx.addr; s.unsure = false; changed = true; }
    });
    all.forEach(s => {
      // 주소가 확실한지(unsure) 모르는 예전 저장분도 한 번 다시 확인 (서버 캐시라 가벼움)
      if ((s.lat == null || (s.lat !== false && s.unsure === undefined)) && s.name && !need.some(x => x.q === s.name + '|' + (s.area || ''))) {
        need.push({ q: s.name + '|' + (s.area || ''), area: s.area || '', name: s.name, region: '', units: s.units });
      }
    });
    let origin = data.origin || null;
    if (data.branch && data.branch[0] && (need.length || !origin)) {
      const o = await getOrigin(data.branch[0], data.branch[1] || '');
      if (o.ok) { origin = o.origin; data.origin = origin; changed = true; }
    }
    if (need.length) {
      const r = await geocodeSites(need, origin, data.branch && data.branch[0]);
      if (r.ok) {
        all.forEach(s => {
          const p = r.places[s.name + '|' + (s.area || '')];
          if (p) { if (!fixesHas_(s, all, fixes)) { s.lat = p.lat; s.lng = p.lng; if (p.addr) s.addr = p.addr; } s.unsure = !!(p.alts && !p.fixed) && !fixesHas_(s, all, fixes); } else if (s.lat == null) s.lat = false;
        });
        changed = true;
      }
    }
    if (await addLegs_(data, targets)) changed = true;
    if (changed) await props.set('W_' + key, JSON.stringify(data));
  } catch (e) { /* 좌표 없이 보여 줌 */ }
  return data;
}

// 구간 거리: 지사→1번, 1번→2번, …, 마지막→지사. 현장 좌표가 바뀌었을 때만 다시 계산
async function addLegs_(data, targets) {
  const o = data.origin && data.origin.lat ? { lat: +data.origin.lat, lng: +data.origin.lng } : null;
  const key = p => (+p.lat).toFixed(5) + ',' + (+p.lng).toFixed(5);
  let changed = false;
  for (const d of targets) {
    const sig = (o ? key(o) : '') + '|' + d.stops.map(s => (s.lat ? key(s) : 'x')).join(';');
    if (d.legSig === sig) continue;
    let prev = o;
    const pairs = [], map = [];
    d.stops.forEach((s, i) => {
      if (!s.lat) { map[i] = null; return; }
      const p = { lat: +s.lat, lng: +s.lng };
      if (prev && key(prev) === key(p)) { map[i] = 'same'; return; }
      if (!prev) { map[i] = null; prev = p; return; }
      map[i] = pairs.length; pairs.push([prev.lat, prev.lng, p.lat, p.lng]); prev = p;
    });
    let back = null;
    if (o && prev && prev !== o) { back = pairs.length; pairs.push([prev.lat, prev.lng, o.lat, o.lng]); }
    const r = pairs.length ? await routeLegs(pairs) : { ok: true, km: [] };
    if (!r.ok) continue;
    d.legs = map.map(m => (m === null ? null : m === 'same' ? 0 : r.km[m]));
    d.backKm = back != null ? r.km[back] : null;
    d.legKm = Math.round((d.legs.reduce((a, x) => a + (x || 0), 0) + (d.backKm || 0)) * 10) / 10 || null;
    d.legSig = sig;
    changed = true;
  }
  return changed;
}


// ════════ 앱용: 지사 목록 · 이름으로 위젯 데이터 ════════
// 지사 이름·주소 (index.html 의 BRANCHES 와 같게)
const BRANCHES = [
  ['서울남서지사', '서울 구로구 디지털로31길 53'],
  ['서울동부지사', '서울 성동구 천호대로 376'],
  ['서울서부지사', '서울 마포구 토정로 318'],
  ['서울북부지사', '서울 도봉구 삼양로 538-5'],
  ['서울강남지사', '서울 강남구 영동대로 316'],
  ['서울강동지사', '서울 강동구 양재대로 1473'],
  ['서울서초지사', '서울 서초구 서초대로 67'],
  ['서울강서지사', '서울 강서구 공항대로 287'],
  ['부산서부지사', '부산 부산진구 황령대로 24'],
  ['부산동부지사', '부산 해운대구 센텀중앙로 90'],
  ['부산북부지사', '부산 금정구 금정로 252'],
  ['울산지사', '울산 중구 종가로 362-11'],
  ['경남동부지사', '경남 창원시 성산구 원이대로 362'],
  ['경남서부지사', '경남 창원시 마산회원구 3·15대로 685'],
  ['진주출장소', '경남 진주시 신안로 94'],
  ['대구서부지사', '대구 달서구 계대동문로 124'],
  ['대구동부지사', '대구 동구 동대구로 471'],
  ['경북동부지사', '경북 포항시 북구 삼흥로 95'],
  ['경북서부지사', '경북 구미시 이계북로 7'],
  ['인천남부지사', '인천 남동구 논현로46번길 23'],
  ['경기북부지사', '경기 구리시 산마루로 19'],
  ['양주출장소', '경기 양주시 옥정동로7가길 30'],
  ['고양파주지사', '경기 고양시 일산서구 킨텍스로 217-59'],
  ['인천동부지사', '인천 부평구 무네미로 478'],
  ['안산지사', '경기 안산시 상록구 해안로 705'],
  ['인천서부지사', '인천 서구 원당대로 676'],
  ['수원지사', '경기 수원시 영통구 광교로 146'],
  ['성남지사', '경기 성남시 분당구 백현로 97'],
  ['안양지사', '경기 안양시 만안구 안양로 119'],
  ['용인지사', '경기 용인시 기흥구 관곡로64번길 18'],
  ['평택안성지사', '경기 평택시 경기대로 1377'],
  ['화성오산지사', '경기 화성시 병점2로 12'],
  ['강원지사', '강원 원주시 호저로 47'],
  ['강릉출장소', '강원 강릉시 강릉대로 317'],
  ['춘천출장소', '강원 춘천시 안마산로 99'],
  ['대전지사', '대전 유성구 도안북로 57'],
  ['세종지사', '세종특별자치시 한누리대로 169'],
  ['충북지사', '충북 청주시 상당구 중흥로 16'],
  ['충남지사', '충남 아산시 배방읍 희망로46번길 45-31'],
  ['천안지사', '충남 천안시 동남구 신촌2길 5-4'],
  ['광주지사', '광주 서구 죽봉대로 52'],
  ['전북동부지사', '전북특별자치도 전주시 덕진구 팔과정로 164'],
  ['전북서부지사', '전북 익산시 익산대로16길 39'],
  ['전남동부지사', '전남 순천시 중앙로 260'],
  ['전남서부지사', '광주 광산구 무진대로 282'],
  ['제주지사', '제주 제주시 연삼로 473']
];

// 일정이 공유된 지사들 → [{ branch, source, last, at }] (최신 순)
async function listWeeks() {
  try {
    const list = JSON.parse((await props.get('WEEKS')) || '[]');
    const metas = list.length ? (await redis_([['MGET', ...list.map(b => 'p:WEEK:' + b + ':meta')]]))[0] : [];
    const out = list.map((b, i) => Object.assign({ branch: b }, JSON.parse(metas[i] || '{}'))).filter(x => x.last);
    out.sort((a, b) => (b.at || 0) - (a.at || 0));
    if (demoOn_()) out.push({ branch: DEMO_BRANCH, demo: true });
    return { ok: true, list: out };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// ════════ 이용 현황 (숫자만 · 이름은 알아볼 수 없게 바꾼 값) ════════
// 날마다 use:<날짜> 에 「쓴 사람」을, use:<날짜>:app|web|widget 에 쓴 방법을, useb:<날짜>:<지사> 에 지사별로 모음 (40일 보관)
const useId_ = (branch, name) => require('crypto').createHash('sha1').update(branch + '|' + nmKey_(name)).digest('hex').slice(0, 12);
async function recordUse_(branch, name, kind) {
  try {
    if (!branch || !nmKey_(name) || branch === DEMO_BRANCH) return;
    const d = kstToday_(), id = useId_(branch, name), ttl = 40 * 86400;
    const ks = ['use:' + d, 'use:' + d + ':' + kind, 'useb:' + d + ':' + branch];
    // 횟수: usen:<날짜>:<방법>, usenb:<날짜>:<지사> (앱·웹만 — 위젯은 30분마다 저절로 불러서 따로)
    const ns = ['usen:' + d + ':' + kind].concat(kind === 'widget' ? [] : ['usenb:' + d + ':' + branch]);
    await redis_(ks.flatMap(k => [['SADD', 'p:' + k, id], ['EXPIRE', 'p:' + k, ttl]])
      .concat(ns.flatMap(k => [['INCR', 'p:' + k], ['EXPIRE', 'p:' + k, ttl]])));
  } catch (e) { /* 기록 실패해도 일정은 그대로 */ }
}
// 담당자만: Vercel 환경 변수 STATS_ADMINS 에 넣은 회사 메일(쉼표로 여러 개)로 인증한 휴대폰만 볼 수 있음
const statsAdmin_ = email => {
  const list = String(process.env.STATS_ADMINS || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
  return !!email && list.includes(String(email).toLowerCase());
};
// 또는 담당자 비밀번호: Vercel 환경 변수 STATS_PIN (공개 저장소라 코드에는 안 적음) · 10분에 5번 틀리면 잠깐 막음
async function statsPinOk_(pin, ctx) {
  const want = String(process.env.STATS_PIN || '').trim();
  pin = String(pin || '').trim();
  if (!want || !pin) return false;
  const who = 'p:pinfail:' + require('crypto').createHash('sha1').update((ctx && (ctx.email || ctx.ip)) || 'x').digest('hex').slice(0, 16);
  const fails = +((await redis_([['GET', who]]))[0] || 0);
  if (fails >= 5) return 'locked';
  const a = Buffer.from(pin), b = Buffer.from(want);
  if (a.length === b.length && require('crypto').timingSafeEqual(a, b)) return true;
  await redis_([['INCR', who], ['EXPIRE', who, 600]]);
  return false;
}
// 담당자 확인: 통과면 null, 아니면 화면에 돌려줄 답
async function statsGate_(pin, ctx) {
  if (statsAdmin_(ctx && ctx.email)) return null;
  if (!String(process.env.STATS_PIN || '').trim()) return { ok: false, denied: true, wrong: true, noPin: true, message: '서버에 담당자 비밀번호가 아직 없어요. Vercel 환경 변수 STATS_PIN 을 넣고 Redeploy 해 주세요.' };
  const ok = await statsPinOk_(pin, ctx);
  if (ok === 'locked') return { ok: false, denied: true, locked: true, message: '비밀번호를 여러 번 틀렸어요. 10분 뒤에 다시 해 주세요.' };
  if (!ok) return { ok: false, denied: true, wrong: !!pin, message: pin ? '비밀번호가 맞지 않아요.' : '담당자 비밀번호를 넣어 주세요.' };
  return null;
}
async function usageStats(pin, ctx) {
  const no = await statsGate_(pin, ctx);
  if (no) return no;
  try {
    const t = kstToday_();
    const dates = Array.from({ length: 30 }, (_, i) => addDays_(t, -i)); // 오늘부터 거꾸로
    const d7 = dates.slice(0, 7);
    const names = BRANCHES.map(b => b[0]);
    const cmds = dates.map(d => ['SMEMBERS', 'p:use:' + d]);
    const cmds2 = [];
    ['app', 'web', 'widget'].forEach(k => d7.forEach(d => cmds.push(['SMEMBERS', 'p:use:' + d + ':' + k])));
    names.forEach(b => d7.forEach(d => cmds.push(['SMEMBERS', 'p:useb:' + d + ':' + b])));
    const r = await redis_(cmds);
    let i = 0;
    const day = dates.map(() => r[i++] || []);
    const uni = arrs => new Set([].concat(...arrs)).size;
    const kind = {};
    ['app', 'web', 'widget'].forEach(k => { kind[k] = uni(d7.map(() => r[i++] || [])); });
    dates.forEach(d => ['app', 'web', 'widget'].forEach(k => cmds2.push('p:usen:' + d + ':' + k)));
    names.forEach(b => d7.forEach(d => cmds2.push('p:usenb:' + d + ':' + b)));
    const nv = (await redis_([['MGET', ...cmds2]]))[0].map(x => +x || 0);
    const opens = dates.map((d, j) => ({ app: nv[j * 3], web: nv[j * 3 + 1], widget: nv[j * 3 + 2] }));
    const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);
    const op = x => x.app + x.web;
    const bOpen = names.map((b, bi) => d7.map((d, j) => nv[dates.length * 3 + bi * 7 + j]));
    const wk = await listWeeks();
    const up = {};
    (wk.list || []).forEach(x => { if (!x.demo) up[x.branch] = x; });
    const byBranch = names.map((b, bi) => {
      const per = d7.map(() => r[i++] || []);
      return { branch: b, today: (per[0] || []).length, d7: uni(per), open0: bOpen[bi][0], open7: bOpen[bi].reduce((a, x) => a + x, 0), uploadedAt: up[b] ? up[b].at || 0 : 0, last: up[b] ? up[b].last || '' : '' };
    });
    return {
      ok: true, today: day[0].length, d7: uni(day.slice(0, 7)), d30: uni(day),
      trend: dates.slice(0, 14).map((d, j) => ({ date: d, n: day[j].length, open: op(opens[j]) })).reverse(),
      app7: kind.app, web7: kind.web, widget7: kind.widget,
      open0: op(opens[0]), open7: sum(opens.slice(0, 7), op), open30: sum(opens, op),
      appOpen7: sum(opens.slice(0, 7), x => x.app), webOpen7: sum(opens.slice(0, 7), x => x.web), widgetOpen7: sum(opens.slice(0, 7), x => x.widget),
      branches: byBranch, branchesUsing7: byBranch.filter(x => x.d7).length, branchesUploaded: Object.keys(up).length, branchTotal: names.length,
    };
  } catch (e) {
    return { ok: false, message: '이용 현황을 읽지 못했어요: ' + e.message };
  }
}

// ════════ 의견·오류 보내기 (90일 보관) ════════
// p:fb:<id> 에 한 건씩, 목록은 p:FBIDX (최근 것부터 id 배열)
const FB_KINDS = { bug: '오류', loc: '주소 틀림', idea: '바라는 기능', etc: '기타' };
const FB_TTL = 90 * 86400;
const cut_ = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
async function sendFeedback(branch, kind, text, name, meta, ctx) {
  try {
    kind = FB_KINDS[kind] ? kind : 'etc';
    text = cut_(text, 600);
    meta = meta && typeof meta === 'object' ? meta : {};
    const site = meta.site && typeof meta.site === 'object' ? { name: cut_(meta.site.name, 60), addr: cut_(meta.site.addr, 120), why: cut_(meta.site.why, 40), fix: cut_(meta.site.fix, 120), date: cut_(meta.site.date, 10) } : null;
    if (!text && !site) return { ok: false, message: '내용을 한 줄이라도 적어 주세요.' };
    // 한 휴대폰(또는 같은 곳)에서 하루 20건까지
    const who = 'p:fbn:' + require('crypto').createHash('sha1').update((ctx && (ctx.email || ctx.ip)) || 'x').digest('hex').slice(0, 16) + ':' + kstToday_();
    const n = (await redis_([['INCR', who], ['EXPIRE', who, 86400]]))[0];
    if (+n > 20) return { ok: false, message: '오늘은 더 보낼 수 없어요. 내일 다시 보내 주세요.' };
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const item = { id, at: Date.now(), kind, text, name: cut_(name, 20), branch: cut_(branch, 14),
      app: cut_(meta.app, 10), page: cut_(meta.page, 10), os: cut_(meta.os, 10), screen: cut_(meta.screen, 20), site, done: 0 };
    const idx = JSON.parse((await props.get('FBIDX')) || '[]');
    idx.unshift(id);
    await redis_([['SET', 'p:fb:' + id, JSON.stringify(item), 'EX', FB_TTL], ['SET', 'p:FBIDX', JSON.stringify(idx.slice(0, 2000))]]);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: '보내지 못했어요: ' + e.message };
  }
}
async function feedbackList(pin, ctx) {
  const no = await statsGate_(pin, ctx);
  if (no) return no;
  try {
    const idx = JSON.parse((await props.get('FBIDX')) || '[]');
    const vals = idx.length ? (await redis_([['MGET', ...idx.slice(0, 500).map(id => 'p:fb:' + id)]]))[0] : [];
    const list = vals.map(v => { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } }).filter(Boolean);
    // 90일 지나 지워진 것은 목록에서도 정리
    if (list.length < Math.min(idx.length, 500)) { const keep = new Set(list.map(x => x.id)); await props.set('FBIDX', JSON.stringify(idx.filter((id, i) => i >= 500 || keep.has(id)))); }
    return { ok: true, list, kinds: FB_KINDS };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}
async function feedbackDone(pin, id, done, ctx) {
  const no = await statsGate_(pin, ctx);
  if (no) return no;
  try {
    const k = 'p:fb:' + String(id || '').replace(/[^a-z0-9]/g, '');
    const v = (await redis_([['GET', k]]))[0];
    if (!v) return { ok: false, message: '없는 의견이에요.' };
    const item = Object.assign(JSON.parse(v), { done: done ? Date.now() : 0 });
    await redis_([['SET', k, JSON.stringify(item), 'EX', FB_TTL]]);
    return { ok: true, item };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

// 화면(index.html)의 mine()·mdow() 와 같은 규칙으로 한 사람의 주간 일정 → 위젯 저장 형식
const bare_ = s => String(s || '').replace(/\(.*?\)/g, '').trim();
const placeName_ = n => {
  n = String(n || '');
  return n.replace(/\(주\)|㈜/g, '').replace(/\([^)]*$/, '').replace(/\s*[A-Z0-9,\s]+동(,\s*[A-Z0-9]+동)*\s*$/, '')
    .replace(/\s+/g, ' ').trim() || n;
};
function personWeek_(week, branch, name) {
  const dows = '일월화수목금토';
  const b = BRANCHES.find(x => x[0] === branch) || [branch, ''];
  return {
    name, branch: [b[0], b[1]], src: 'week:' + (week.at || ''),
    days: (week.days || []).map(d => {
      const t = (d.teams || []).find(t => (t.members || []).some(m => bare_(m) === name));
      const [y, m, dd] = d.iso.split('-').map(Number);
      return {
        iso: d.iso, label: m + '/' + dd + '(' + dows[new Date(Date.UTC(y, m - 1, dd)).getUTCDay()] + ')',
        off: (d.vacation || []).some(v => bare_(v) === name),
        team: t ? t.team : '', mates: t ? t.members.map(bare_).filter(x => x !== name) : [],
        crew: t ? t.members.map(bare_) : [], // 일정표 순서: 앞 = 주검, 뒤 = 보조
        stops: t ? t.stops.map(s => ({ time: s.time, kind: s.kind, area: s.area, name: placeName_(s.name), units: s.units })) : [],
      };
    }),
  };
}
function nameKey_(branch, name) {
  return 'n' + require('crypto').createHash('sha1').update(branch + '|' + name).digest('hex').slice(0, 24);
}
// GET /api/w?b=지사&n=이름 → 공유된 일정표에서 그 사람 일정으로 위젯 (좌표·거리는 처음 한 번 찾아 저장)
async function widgetByName(branch, name, fmt) {
  const wk = await getWeek(branch);
  name = String(name || '').trim().slice(0, 20);
  if (!wk.ok || !name) return { type: 'application/json; charset=utf-8', body: JSON.stringify({ ok: false, title: wk.ok ? '이름이 없어요' : '아직 공유된 일정표가 없어요', text: wk.ok ? '앱에서 이름을 다시 골라 주세요.' : '지사에서 누군가 일정표를 올리면 나와요.' }) };
  await recordUse_(branch, name, 'widget');
  const key = nameKey_(branch, name);
  const raw = await props.get('W_' + key);
  const old = raw ? JSON.parse(raw) : null;
  const src = 'w2:' + (wk.weeks ? wk.weeks.map(w => w.mon + '.' + (w.at || '') + '.' + (w.rev || '')).join('|') : wk.at || '');
  if (!old || old.src !== src) {
    const data = personWeek_(wk, branch, name);
    data.src = src; // 같은 일정표면 다음에 다시 만들지 않게
    // 같은 현장 좌표는 예전 것을 그대로 써서 다시 찾지 않음
    if (old) {
      const memo = {};
      (old.days || []).forEach(d => (d.stops || []).forEach(s => { if (s.lat) memo[s.name + '|' + (s.area || '')] = s; }));
      data.days.forEach(d => d.stops.forEach(s => { const m = memo[s.name + '|' + (s.area || '')]; if (m) { s.lat = m.lat; s.lng = m.lng; s.addr = m.addr; } }));
      if (old.origin) data.origin = old.origin;
    }
    data.savedAt = wk.at || Date.now();
    await props.set('W_' + key, JSON.stringify(data));
  }
  return widget(key, fmt);
}

// GET /?w=키 → 위젯 JSON (fmt=text 줄글, view=1 화면)
async function widget(key, fmt) {
  const raw = W_KEY_RE.test(key) ? await props.get('W_' + key) : null;
  const out = raw ? widgetView_(await withCoords_(key, JSON.parse(raw)))
    : { ok: false, title: '위젯 주소가 올바르지 않아요', text: '웹앱에서 일정표를 올린 뒤 위젯 주소를 다시 복사하세요.' };
  if (fmt === 'view') return { type: 'text/html; charset=utf-8', body: widgetHtml_(out) };
  if (fmt === 'text') return { type: 'text/plain; charset=utf-8', body: out.text || out.title };
  return { type: 'application/json; charset=utf-8', body: JSON.stringify(out) };
}

// 화면이 부를 수 있는 함수 (google.script.run 대신 /api/rpc)
const RPC = { sendFeedback, feedbackList, feedbackDone, usageStats, editTeam, undoTeamEdit, travelMonth, archiveUpload, listWeeks, getConfig, latestVer, getOrigin, guessBranch, geocodeSites, setSiteAddr, clearSiteAddr, dayBundle, routeLegs,
  recptnList, siteElevators, shareWeek, restoreWeek, myWeek };

// 웹앱 주소: 미리보기 주소로 열어도 위젯·공유 링크는 정식 주소로 (Vercel이 넣어 주는 VERCEL_PROJECT_PRODUCTION_URL)
function setAppUrl(u) {
  const prod = env_('APP_URL') || (env_('VERCEL_PROJECT_PRODUCTION_URL') ? 'https://' + env_('VERCEL_PROJECT_PRODUCTION_URL') + '/' : '');
  APP_URL = prod ? prod.replace(/\/?$/, '/') : u;
}

module.exports = { RPC, widget, widgetByName, setAppUrl, SERVER_VER, redis_,
  _t: { juris_, inJuris_, bookKey_, bookFile_, widgetView_, addLegs_, redis_, MEM } };
