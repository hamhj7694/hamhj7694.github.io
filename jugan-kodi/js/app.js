/* 주간 코디 — 독립 웹앱 (PWA). 서버 없이 localStorage에 저장합니다. */
'use strict';

/* ---------- 유틸 ---------- */
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const won = (n) => n.toLocaleString('ko-KR') + '원';
const DOW = ['일', '월', '화', '수', '목', '금', '토'];
function iso(d) { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 10); }
function addDays(dateIso, n) { const d = new Date(dateIso + 'T00:00:00'); d.setDate(d.getDate() + n); return iso(d); }
function mondayOf(dateIso) { const d = new Date(dateIso + 'T00:00:00'); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return iso(d); }
function fmtDate(dateIso) { const d = new Date(dateIso + 'T00:00:00'); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${DOW[d.getDay()]})`; }
const todayIso = () => iso(new Date());

/* ---------- 상태 ---------- */
const STORE_KEY = 'jugan-kodi-v1';
let state = load() || {
  onboarded: false,
  items: [],
  days: {},          // iso -> { occasion, person }
  plan: {},          // iso -> { itemIds, confirmed, reason }
  lookbook: [],      // { date, occasion, itemIds }
  weather: {},       // iso -> { temp, rain }
  generatedCache: {},// 조합 해시 -> 생성 이미지 (FASHN 연결 지점)
  settings: {
    laundryDays: [2, 6],      // 화·토 (0=일)
    repeatLimit: 2,
    model: 'ai',              // ai | full | face
    modelPhoto: null,
    modelConsent: false,
    manualTemp: null
  }
};
state.wishlist = state.wishlist || [];
state.settings.sizeTop = state.settings.sizeTop || '';
state.settings.sizeBottom = state.settings.sizeBottom || '';
state.settings.fitPref = state.settings.fitPref || '레귤러핏';
state.settings.notifyMorning = state.settings.notifyMorning !== false;
state.settings.notifyWeek = state.settings.notifyWeek !== false;
let ui = { tab: 'week', view: 'look', selDate: todayIso(), weekOffset: 0, calMonthOffset: 0, closetQuery: '', closetCat: 'all', shopCat: 'all', shopSort: 'rec', closetFilter: 'all', onboardStep: 0, onboardDays: {}, regTab: 'basic' };

function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { return null; } }
function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { toast('저장 공간이 부족해요. 사진 수를 줄여주세요'); } }

function weekDates(offset) { const mon = addDays(mondayOf(todayIso()), (offset || 0) * 7); return Array.from({ length: 7 }, (_, i) => addDays(mon, i)); }
function dayInfo(dateIso) {
  const d = new Date(dateIso + 'T00:00:00');
  const dow = d.getDay();
  const saved = state.days[dateIso] || {};
  const holiday = holidayOf(dateIso);
  const seasonal = seasonalContext(dateIso);
  const occasion = saved.occasion || (holiday ? 'holiday' : (dow === 0 || dow === 6 ? 'daily' : 'work'));
  const autoImportant = !saved.dismissImportant && ((holiday && holiday.important) || (seasonal && seasonal.important));
  return {
    date: dateIso, dow, occasion, person: saved.person || '', holiday, seasonal,
    important: occasionById(occasion).important || !!autoImportant,
    autoImportant: !!autoImportant, dismissed: !!saved.dismissImportant
  };
}
function itemById(id) { return state.items.find((i) => i.id === id); }

/* ---------- 날씨 (met.no 공개 API, 실패 시 수동/기본값) ---------- */
async function fetchWeather() {
  try {
    const res = await fetch('https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=37.5665&lon=126.9780');
    if (!res.ok) throw new Error('weather');
    const data = await res.json();
    const byDay = {};
    for (const t of data.properties.timeseries) {
      const date = t.time.slice(0, 10);
      const temp = t.data.instant.details.air_temperature;
      const rain = (t.data.next_6_hours && t.data.next_6_hours.details.precipitation_amount) || 0;
      if (!byDay[date]) byDay[date] = { temps: [], rain: 0 };
      byDay[date].temps.push(temp); byDay[date].rain = Math.max(byDay[date].rain, rain);
    }
    for (const [date, v] of Object.entries(byDay)) {
      state.weather[date] = { temp: Math.round(Math.max(...v.temps)), rain: v.rain >= 1 };
    }
    save(); render();
  } catch (e) { /* 오프라인: 캐시된 날씨/수동 기온 사용 */ }
}
function weatherOf(dateIso) {
  if (state.weather[dateIso]) return state.weather[dateIso];
  if (state.settings.manualTemp != null) return { temp: state.settings.manualTemp, rain: false };
  return { temp: typicalTemp(dateIso), rain: false, seasonal: true };
}

/* ---------- 계획 엔진 ----------
   중요한 날 먼저 고정 → 나머지 날 제약(빨래·반복·격식·날씨·코디 가능일·같은 사람) 안에서 최적화 */
function availableOn(item, dateIso) {
  if (item.status === 'shipping' || item.status === 'returning') {
    return item.availableFrom && item.availableFrom <= dateIso && item.status !== 'returning';
  }
  if (item.availableFrom && item.availableFrom > dateIso) return false;
  return true;
}
function lastLaundryBefore(dateIso) {
  for (let i = 1; i <= 14; i++) {
    const d = addDays(dateIso, -i);
    if (state.settings.laundryDays.includes(new Date(d + 'T00:00:00').getDay())) return d;
  }
  return addDays(dateIso, -14);
}
function generateWeek(opts) {
  opts = opts || {};
  const dates = weekDates(opts.weekOffset != null ? opts.weekOffset : ui.weekOffset);
  const infos = dates.map(dayInfo);
  const usage = {}; // itemId -> [dates worn in current plan]
  const newPlan = {};
  // 확정된 날은 유지하고 사용 기록에 반영
  for (const info of infos) {
    const p = state.plan[info.date];
    if (p && p.confirmed && !opts.resetConfirmed) {
      newPlan[info.date] = p;
      p.itemIds.forEach((id) => { (usage[id] = usage[id] || []).push(info.date); });
    }
  }
  const order = infos.filter((i) => !newPlan[i.date])
    .sort((a, b) => (b.important - a.important) || a.date.localeCompare(b.date));
  const reserved = new Set(); // 중요한 날에 예약된 아이템
  const personTops = {};      // 사람 -> 입었던 상의 id
  for (const info of order) {
    const outfit = pickOutfit(info, usage, reserved, personTops, opts.exclude && opts.exclude[info.date]);
    if (outfit) {
      newPlan[info.date] = { itemIds: outfit.itemIds, confirmed: false, reason: outfit.reason };
      outfit.itemIds.forEach((id) => {
        (usage[id] = usage[id] || []).push(info.date);
        if (info.important) reserved.add(id);
      });
      if (info.person) {
        const top = outfit.itemIds.map(itemById).find((i) => i && i.category === 'top');
        if (top) (personTops[info.person] = personTops[info.person] || []).push(top.id);
      }
    } else {
      newPlan[info.date] = { itemIds: [], confirmed: false, reason: '입을 수 있는 코디가 부족해요. 옷을 더 등록하거나 쇼핑 진단을 확인해보세요.' };
    }
  }
  state.plan = Object.assign({}, state.plan, newPlan);
  save();
}
function pickOutfit(info, usage, reserved, personTops, excludeKey) {
  const occ = occasionById(info.occasion);
  if (info.occasion === 'rest') return { itemIds: [], reason: '쉬는 날이에요. 편하게 입으세요.' };
  const w = weatherOf(info.date);
  const laundryReset = lastLaundryBefore(info.date);
  const pool = state.items.filter((i) => availableOn(i, info.date));
  const byCat = (cat) => pool.filter((i) => i.category === cat);
  const tops = byCat('top'), bottoms = byCat('bottom'), shoes = byCat('shoes'), outers = byCat('outer');
  if (!tops.length || !bottoms.length || !shoes.length) return null;
  const needOuter = w.temp < 12 || occ.formality >= 4;

  function itemScore(item) {
    let s = 100 - Math.abs(item.formality - occ.formality) * 22;
    const worn = (usage[item.id] || []).filter((d) => d > laundryReset && d < info.date).length;
    if (worn >= state.settings.repeatLimit) s -= 500;            // 빨래 전 반복 한도
    else s -= worn * 18;
    if (!info.important && reserved.has(item.id)) s -= 60;       // 중요한 날 예약 보호
    const wantWarmth = w.temp < 5 ? 3 : w.temp < 14 ? 2 : 1;
    s -= Math.abs((item.warmth || 1) - wantWarmth) * 8;
    if (info.person && item.category === 'top' && (personTops[info.person] || []).includes(item.id)) s -= 70;
    if (item.status === 'refundable') s -= 6;                    // 환불 가능 기간은 살짝 후순위
    const ctx = info.holiday && info.holiday.pointColors ? info.holiday : info.seasonal;
    if (ctx && ctx.pointColors && ctx.pointColors.includes(item.colorName)) s += 14; // 시즌 포인트 컬러
    const season = seasonOf(info.date);
    if (season === '여름' && item.material && item.material.includes('린넨')) s += 10;
    if (season === '겨울' && item.material && item.material.includes('린넨')) s -= 30;
    if (season === '겨울' && item.material && (item.material.includes('울') || item.material.includes('캐시미어'))) s += 8;
    if (info.seasonal && info.seasonal.rainGear && item.category === 'shoes' && item.material === '가죽') s -= 16;
    if (info.seasonal && info.seasonal.heat && (item.warmth || 1) >= 3) s -= 40;
    if (info.seasonal && info.seasonal.cold && item.category === 'outer' && (item.warmth || 1) >= 3) s += 12;
    s += Math.random() * 4;                                      // 동점 흔들기
    return s;
  }
  const ranked = (arr) => arr.map((i) => ({ i, s: itemScore(i) })).sort((a, b) => b.s - a.s);
  let best = null;
  for (const t of ranked(tops).slice(0, 5)) for (const b of ranked(bottoms).slice(0, 5)) for (const sh of ranked(shoes).slice(0, 4)) {
    const outerOptions = needOuter && outers.length ? ranked(outers).slice(0, 3) : [{ i: null, s: 0 }];
    for (const o of outerOptions) {
      const ids = [t.i.id, b.i.id, sh.i.id].concat(o.i ? [o.i.id] : []);
      if (excludeKey && ids.slice().sort().join('+') === excludeKey) continue;
      let s = t.s + b.s + sh.s + o.s;
      if (t.i.colorName === b.i.colorName && t.i.colorName !== '블랙') s -= 25;
      if (w.rain && sh.i.material === '가죽') s -= 12;
      if (!best || s > best.s) best = { s, itemIds: ids, top: t.i, bottom: b.i };
    }
  }
  if (!best) return null;
  const reasons = [];
  if (info.holiday) reasons.push(`${info.holiday.name}이에요. ${info.holiday.tip}`);
  else if (info.seasonal) reasons.push(info.seasonal.tip);
  if (info.important) reasons.push(`${occ.label}이라 먼저 고정했어요`);
  reasons.push(`${seasonOf(info.date)} 기온 ${w.temp}°${w.rain ? '·비 소식' : ''}에 맞췄어요`);
  const nextLaundry = state.settings.laundryDays.map((d) => DOW[d]).join('·');
  reasons.push(`빨래(${nextLaundry}) 전 반복 한도 안에서 골랐어요`);
  return { itemIds: best.itemIds, reason: reasons.join('. ') + '.' };
}

/* ---------- 병목 진단 ---------- */
function diagnose() {
  const usable = state.items.filter((i) => i.status !== 'returning');
  const count = (cat, minF) => usable.filter((i) => i.category === cat && i.formality >= minF).length;
  const needs = [];
  const checks = [
    { cat: 'bottom', minF: 4, label: '격식 있는 하의', example: '검은 슬랙스' },
    { cat: 'top', minF: 4, label: '격식 있는 상의', example: '흰 셔츠' },
    { cat: 'shoes', minF: 4, label: '격식 있는 신발', example: '검은 로퍼' },
    { cat: 'top', minF: 1, label: '상의', example: '기본 니트' },
    { cat: 'bottom', minF: 1, label: '하의', example: '청바지' },
    { cat: 'shoes', minF: 1, label: '신발', example: '흰 스니커즈' },
    { cat: 'outer', minF: 3, label: '아우터', example: '네이비 블레이저' }
  ];
  const seen = new Set();
  for (const c of checks) {
    const n = count(c.cat, c.minF);
    const key = c.cat + c.minF;
    if (n <= 1 && !seen.has(c.cat)) {
      seen.add(c.cat);
      const others = ['top', 'bottom', 'shoes'].filter((x) => x !== c.cat)
        .reduce((acc, x) => acc * Math.max(1, count(x, 1)), 1);
      needs.push({ ...c, have: n, combos: others, blocked: n === 0 ? 7 : 4 });
    }
  }
  // 사지 마세요: 같은 카테고리+색상 3벌 이상
  const groups = {};
  usable.forEach((i) => { const k = i.category + '|' + i.colorName; (groups[k] = groups[k] || []).push(i); });
  const dontBuy = Object.entries(groups).filter(([, v]) => v.length >= 3)
    .map(([k, v]) => ({ category: k.split('|')[0], colorName: k.split('|')[1], count: v.length }));
  return { needs, dontBuy };
}
function recommendedProducts() {
  const { needs, dontBuy } = diagnose();
  const recs = [];
  for (const need of needs) {
    const matches = SHOP_PRODUCTS.filter((p) => p.category === need.cat && p.formality >= need.minF
      && !dontBuy.some((d) => d.category === p.category && d.colorName === p.colorName));
    matches.slice(0, 2).forEach((p) => recs.push({ product: p, need }));
  }
  return { recs, needs, dontBuy };
}

/* ---------- 렌더링 ---------- */
function toast(msg) {
  $('#toast-root').innerHTML = `<div class="toast">${esc(msg)}</div>`;
  setTimeout(() => { $('#toast-root').innerHTML = ''; }, 2600);
}
function thumbHtml(item, big) {
  if (item.image) return `<img src="${item.image}" alt="${esc(item.name)}">`;
  return `<div class="swatch-big" style="background:${esc(item.color || '#ddd')}"></div>`;
}
function statusBadge(item) {
  if (item.status === 'shipping') return `<span class="badge ship">배송 중 · ${item.availableFrom ? fmtDate(item.availableFrom) + ' 도착 예정' : ''}</span>`;
  if (item.status === 'refundable') {
    const d = item.refundUntil ? Math.ceil((new Date(item.refundUntil) - new Date(todayIso())) / 86400000) : null;
    return `<span class="badge warn">환불 가능${d != null ? ' D-' + Math.max(0, d) : ''} · 태그 주의</span>`;
  }
  if (item.status === 'returning') return `<span class="badge warn">교환·반품 중</span>`;
  if (item.status === 'laundry') return `<span class="badge ship">세탁 중</span>`;
  return '';
}
function sourceLabel(src) {
  return { owned: '보유', external: '외부 구매', affiliate: '제휴 구매', own: '자체 상품' }[src] || '보유';
}

function render() {
  const app = $('#app');
  if (!state.onboarded) { app.innerHTML = onboardHtml(); return; }
  const views = { week: weekHtml, calendar: calendarHtml, closet: closetHtml, register: registerHtml, shop: shopHtml, my: myHtml };
  app.innerHTML = `
    <header class="topbar"><div class="logo">주간 코디<em>중요한 날부터 고정했어요</em></div>
    <button class="small" data-action="install" id="install-btn" hidden>앱 설치</button></header>
    <main>${views[ui.tab]()}</main>
    ${ui.tab === 'week' || ui.tab === 'calendar' ? ctaHtml() : ''}
    <nav class="tabbar">
      ${[['week', '▦', '이번 주'], ['calendar', '▩', '캘린더'], ['register', '', '등록'], ['closet', '▤', '옷장'], ['shop', '◍', '상점'], ['my', '○', '마이']]
        .map(([id, ico, label]) => id === 'register'
          ? `<button data-action="tab" data-tab="register" aria-label="옷 등록" class="${ui.tab === 'register' ? 'on' : ''}"><span class="plus">＋</span><span>등록</span></button>`
          : `<button data-action="tab" data-tab="${id}" class="${ui.tab === id ? 'on' : ''}" aria-current="${ui.tab === id ? 'page' : 'false'}"><span class="ico">${ico}</span>${label}</button>`).join('')}
    </nav>`;
  if (window.__installPrompt) { const b = $('#install-btn'); if (b) b.hidden = false; }
}

function outfitBodyHtml(sel, plan, items) {
  let body = '';
  if (sel.occasion === 'rest') {
    body = `<div class="empty"><div class="big">☁</div><h2>쉬는 날이에요</h2><p class="muted">코디 계획 없이 편하게 입으세요.</p></div>`;
  } else if (!items.length) {
    body = `<div class="empty"><img src="${demoLookFor(sel.occasion)}" alt="" style="width:180px;aspect-ratio:3/4;object-fit:cover;object-position:top;border-radius:4px;margin:0 auto 16px">
      <h2>아직 코디가 없어요</h2><p class="muted">${esc(plan.reason || '옷을 등록하면 주간 코디를 짜드려요.')}</p>
      <p style="margin-top:16px"><button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">옷 등록하기</button></p></div>`;
  } else if (ui.view === 'look') {
    const visual = resolveOutfitVisual(sel, plan, state.generatedCache);
    body = `<div class="look-wrap"><img src="${visual.src}" alt="착장 이미지"><span class="look-label">${visual.label}</span></div>
      ${visual.isDemo ? '<p class="small look-note">데모 착장이에요. 실제 생성 API 연결 후 내 옷 기준으로 교체됩니다.</p>' : ''}
      ${items.some((i) => i.status === 'refundable') ? '<p class="small look-note" style="color:var(--warn);font-weight:700">환불 가능 기간인 옷이 포함돼 있어요. 태그를 떼면 환불이 어려울 수 있어요.</p>' : ''}`;
  } else if (ui.view === 'comp') {
    body = `<div class="comp-grid">${items.map((i) => `
      <button class="comp-card" data-action="item-sheet" data-id="${i.id}">
        <div class="thumb">${thumbHtml(i)}</div>
        <div class="nm">${esc(i.name)}</div>
        <div class="meta">${catLabel(i.category)} · ${esc(i.colorName)} · ${esc(i.fit || '')}<br>${statusBadge(i) || sourceLabel(i.source)}</div>
      </button>`).join('')}</div>
      <p class="small" style="margin-top:10px">아이템을 누르면 교체·고정·제외할 수 있어요.</p>`;
  } else {
    body = `<div class="text-list">${items.map((i) => `
      <div class="text-row"><div class="cat">${catLabel(i.category)}</div>
      <div class="desc">${esc(i.colorName)} ${esc(i.name.replace(/^[^ ]+ /, ''))} <span>· ${esc(i.fit || '')} · ${esc(i.material || '')}</span></div></div>`).join('')}</div>`;
  }
  return body;
}

/* ----- 이번 주 ----- */
function weekHtml() {
  const dates = weekDates(ui.weekOffset);
  if (!dates.includes(ui.selDate)) ui.selDate = dates.includes(todayIso()) ? todayIso() : dates[0];
  if (!dates.some((d) => state.plan[d])) generateWeek();
  const sel = dayInfo(ui.selDate);
  const plan = state.plan[ui.selDate] || { itemIds: [], reason: '' };
  const items = plan.itemIds.map(itemById).filter(Boolean);
  const { needs } = diagnose();
  const laundryCount = state.items.filter((i) => i.status === 'laundry').length;
  const strip = dates.map((date) => {
    const info = dayInfo(date); const p = state.plan[date];
    const isLaundry = state.settings.laundryDays.includes(info.dow);
    return `<button class="day-cell ${date === ui.selDate ? 'sel' : ''} ${date === todayIso() ? 'today' : ''} ${info.holiday ? 'holiday' : ''}" data-action="sel-day" data-date="${date}">
      <div class="dow">${DOW[info.dow]}${date === todayIso() ? ' · 오늘' : ''}</div><div class="dnum">${Number(date.slice(5, 7))}/${Number(date.slice(8))}</div>
      <div class="occ">${info.holiday ? esc(info.holiday.name) : esc(occasionById(info.occasion).label)}</div>
      <div class="marks">${info.important ? '<span class="pin">●</span>' : ''}${p && p.confirmed ? '<span class="check">✓</span>' : ''}${isLaundry ? '<span class="laundry-mark">빨래</span>' : ''}</div>
    </button>`;
  }).join('');
  const body = outfitBodyHtml(sel, plan, items);
  const weekLabel = ui.weekOffset === 0 ? '이번 주' : ui.weekOffset === 1 ? '다음 주' : ui.weekOffset === -1 ? '지난주' : (ui.weekOffset > 0 ? ui.weekOffset + '주 뒤' : (-ui.weekOffset) + '주 전');
  const rangeLabel = `${Number(dates[0].slice(0, 4))}년 ${Number(dates[0].slice(5, 7))}월 ${Number(dates[0].slice(8))}일 – ${Number(dates[6].slice(5, 7))}월 ${Number(dates[6].slice(8))}일`;
  const weekHolidays = dates.map((d) => dayInfo(d)).filter((i) => i.holiday);
  return `
    <p class="eyebrow">${weekLabel} · ${rangeLabel}</p>
    <h1>${weekLabel}, 중요한 날부터<br>고정했어요.</h1>
    <div class="week-nav">
      <button class="chip" data-action="week-nav" data-d="-1">← 지난주</button>
      ${ui.weekOffset !== 0 ? '<button class="chip on" data-action="week-nav" data-d="0">이번 주로</button>' : ''}
      <button class="chip" data-action="week-nav" data-d="1">다음 주 →</button>
    </div>
    ${weekHolidays.length ? `<p class="holiday-note">${weekHolidays.map((i) => `${Number(i.date.slice(5, 7))}/${Number(i.date.slice(8))} ${esc(i.holiday.name)}`).join(' · ')} — 중요한 날로 먼저 고정해뒀어요</p>` : ''}
    <div class="week-strip">${strip}</div>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
      <strong>${fmtDate(ui.selDate)} · ${esc(occasionById(sel.occasion).label)}${sel.holiday ? ' · ' + esc(sel.holiday.name) : ''}${sel.person ? ' · ' + esc(sel.person) : ''}</strong>
      <span class="small">${weatherOf(ui.selDate).temp}°${weatherOf(ui.selDate).rain ? ' · 비' : ''} (서울)</span>
    </div>
    ${(sel.holiday || sel.seasonal) ? `<div class="season-banner">
      <strong>${esc(sel.holiday ? sel.holiday.name : sel.seasonal.label)}</strong>
      <span>${esc(sel.holiday ? sel.holiday.tip : sel.seasonal.tip)}</span>
      ${sel.autoImportant || sel.dismissed ? `<button class="chip ${sel.autoImportant ? 'on' : ''}" data-action="toggle-important">${sel.autoImportant ? '● 중요한 날로 고정됨 (해제)' : '중요한 날로 고정하기'}</button>` : ''}
    </div>` : ''}
    <div class="chips">${OCCASIONS.map((o) => `<button class="chip ${sel.occasion === o.id ? 'on' : ''}" data-action="set-occasion" data-occ="${o.id}">${o.label}${o.important ? ' ●' : ''}</button>`).join('')}</div>
    <div class="seg" role="tablist">
      ${[['look', '착장 전신'], ['comp', '구성 카드'], ['text', '글씨 리스트']].map(([v, l]) =>
        `<button data-action="view" data-view="${v}" class="${ui.view === v ? 'on' : ''}">${l}</button>`).join('')}
    </div>
    ${body}
    ${plan.reason && items.length ? `<p class="reason">${esc(plan.reason)}</p>` : ''}
    ${needs.length ? `<button class="banner" data-action="tab" data-tab="shop"><span><strong>${esc(needs[0].example)}이(가) 없어 코디가 막혀 있어요</strong><span class="small">${esc(needs[0].label)}을 채우면 조합 ${needs[0].combos}개가 열려요</span></span><span class="go">진단 보기 →</span></button>` : ''}
    ${laundryCount ? `<button class="banner" data-action="tab" data-tab="closet"><span><strong>세탁 바구니에 ${laundryCount}벌 있어요</strong><span class="small">빨래 요일: ${state.settings.laundryDays.map((d) => DOW[d] + '요일').join('·')}</span></span><span class="go">옷장 →</span></button>` : ''}
  `;
}
function ctaHtml() {
  const plan = state.plan[ui.selDate];
  const has = plan && plan.itemIds.length;
  return `<div class="cta-bar">
    <button class="btn btn-ghost" data-action="swap-day" ${has ? '' : 'disabled'}>다른 코디</button>
    <button class="btn btn-primary" data-action="confirm-day" ${has ? '' : 'disabled'}>${plan && plan.confirmed ? '확정됨 ✓' : '이대로 입기'}</button>
  </div>`;
}


/* ----- 캘린더 ----- */
function calendarHtml() {
  const now = new Date(todayIso() + 'T00:00:00');
  const base = new Date(now.getFullYear(), now.getMonth() + ui.calMonthOffset, 1);
  const year = base.getFullYear(), month = base.getMonth();
  const firstIso = iso(base);
  const gridStart = mondayOf(firstIso);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const sel = dayInfo(ui.selDate);
  const plan = state.plan[ui.selDate] || { itemIds: [], reason: '' };
  const items = plan.itemIds.map(itemById).filter(Boolean);
  const monthHolidays = cells.filter((d) => Number(d.slice(5, 7)) === month + 1 && holidayOf(d));
  return `
    <p class="eyebrow">Calendar</p>
    <div class="cal-head">
      <h1>${year}년 ${month + 1}월</h1>
      <div class="week-nav" style="margin:0">
        <button class="chip" data-action="cal-nav" data-d="-1">← 이전 달</button>
        ${ui.calMonthOffset !== 0 ? '<button class="chip on" data-action="cal-nav" data-d="0">이번 달</button>' : ''}
        <button class="chip" data-action="cal-nav" data-d="1">다음 달 →</button>
      </div>
    </div>
    ${monthHolidays.length ? `<p class="holiday-note">${monthHolidays.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))} ${esc(holidayOf(d).name)}`).join(' · ')}</p>` : ''}
    <div class="cal-dow">${['월', '화', '수', '목', '금', '토', '일'].map((d) => `<span>${d}</span>`).join('')}</div>
    <div class="cal-grid">${cells.map((date) => {
      const info = dayInfo(date); const p = state.plan[date];
      const inMonth = Number(date.slice(5, 7)) === month + 1;
      return `<button class="cal-cell ${inMonth ? '' : 'dim'} ${date === ui.selDate ? 'sel' : ''} ${date === todayIso() ? 'today' : ''} ${info.holiday ? 'holiday' : ''}" data-action="cal-day" data-date="${date}">
        <span class="cal-num">${Number(date.slice(8))}</span>
        ${info.holiday ? `<span class="cal-hol">${esc(info.holiday.name.replace('대체공휴일 ', '대체 '))}</span>` : `<span class="cal-occ">${esc(occasionById(info.occasion).label)}</span>`}
        <span class="marks">${info.important ? '<span class="pin">●</span>' : ''}${p && p.confirmed ? '<span class="check">✓</span>' : ''}</span>
      </button>`;
    }).join('')}</div>
    <div class="cal-detail">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong>${fmtDate(ui.selDate)} · ${esc(occasionById(sel.occasion).label)}${sel.holiday ? ' · ' + esc(sel.holiday.name) : ''}</strong>
        <button class="chip" data-action="goto-week">주간표에서 보기</button>
      </div>
      ${(sel.holiday || sel.seasonal) ? `<div class="season-banner">
        <strong>${esc(sel.holiday ? sel.holiday.name : sel.seasonal.label)}</strong>
        <span>${esc(sel.holiday ? sel.holiday.tip : sel.seasonal.tip)}</span>
        ${sel.autoImportant || sel.dismissed ? `<button class="chip ${sel.autoImportant ? 'on' : ''}" data-action="toggle-important">${sel.autoImportant ? '● 중요한 날로 고정됨 (해제)' : '중요한 날로 고정하기'}</button>` : ''}
      </div>` : ''}
      <p class="small" style="margin-top:12px">이 날 일정 고르기</p>
      <div class="chips">${OCCASIONS.map((o) => `<button class="chip ${sel.occasion === o.id ? 'on' : ''}" data-action="set-occasion" data-occ="${o.id}">${o.label}${o.important ? ' ●' : ''}</button>`).join('')}</div>
      <div class="seg" role="tablist">
        ${[['look', '착장 전신'], ['comp', '구성 카드'], ['text', '글씨 리스트']].map(([v, l]) =>
          `<button data-action="view" data-view="${v}" class="${ui.view === v ? 'on' : ''}">${l}</button>`).join('')}
      </div>
      ${outfitBodyHtml(sel, plan, items)}
      ${plan.reason && items.length ? `<p class="reason">${esc(plan.reason)}</p>` : ''}
      ${state.lookbook.some((l) => l.date === ui.selDate) ? '<p class="holiday-note" style="color:var(--ok)">✓ 이 날 착장이 룩북에 기록돼 있어요</p>' : ''}
    </div>`;
}

/* ----- 옷장 ----- */
function closetHtml() {
  const filters = [['all', '전체'], ['owned', '보유 중'], ['shipping', '배송 중'], ['refundable', '환불 가능 기간'], ['laundry', '세탁 중']];
  const q = ui.closetQuery.trim();
  const list = state.items.filter((i) => (ui.closetFilter === 'all' || i.status === ui.closetFilter
    || (ui.closetFilter === 'owned' && ['owned', 'refundable'].includes(i.status)))
    && (ui.closetCat === 'all' || i.category === ui.closetCat)
    && (!q || i.name.includes(q) || (i.colorName || '').includes(q) || catLabel(i.category).includes(q)));
  const laundry = state.items.filter((i) => i.status === 'laundry');
  return `
    <p class="eyebrow">Wardrobe</p>
    <div class="cal-head"><h1>내 옷장 관리</h1>
      <button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">＋ 옷 등록</button></div>
    <p class="muted" style="margin-top:6px">총 ${state.items.length}벌 · 옷을 눌러 수정·상태 변경·삭제를 할 수 있어요. 출처와 상관없이 전부 코디 대상이에요.</p>
    ${laundry.length ? `<div class="banner"><span><strong>세탁 바구니 ${laundry.length}벌</strong><span class="small">빨래가 끝나면 깨끗한 상태로 돌려놓으세요</span></span><button class="btn btn-primary btn-sm" data-action="laundry-done">빨래 완료</button></div>` : ''}
    <div class="field" style="margin:12px 0 0"><input type="text" id="closet-search" placeholder="옷 이름·색상·카테고리 검색" value="${esc(ui.closetQuery)}"></div>
    <div class="chips">${filters.map(([id, l]) => `<button class="chip ${ui.closetFilter === id ? 'on' : ''}" data-action="closet-filter" data-f="${id}">${l}</button>`).join('')}</div>
    <div class="chips" style="margin-top:0">${[['all', '전 카테고리']].concat(CATEGORIES.map((c) => [c.id, c.label])).map(([id, l]) => `<button class="chip ${ui.closetCat === id ? 'on' : ''}" data-action="closet-cat" data-c="${id}">${l}</button>`).join('')}</div>
    ${list.length ? `<div class="grid">${list.map((i) => `
      <button class="card" data-action="item-sheet" data-id="${i.id}">
        <div class="thumb">${thumbHtml(i)}</div>
        <div class="nm">${esc(i.name)}</div>
        <div class="meta">${catLabel(i.category)} · ${esc(i.colorName)} · 착용 ${i.wearCount || 0}회</div>
        <div style="margin-top:4px">${statusBadge(i) || `<span class="badge aff">${sourceLabel(i.source)}</span>`}</div>
      </button>`).join('')}</div>`
    : state.items.length ? `<div class="empty"><div class="big">▤</div><h2>조건에 맞는 옷이 없어요</h2><p class="muted">검색어나 필터를 바꿔보세요.</p>
       <p style="margin-top:16px"><button class="btn btn-ghost btn-sm" data-action="closet-reset">필터 초기화</button></p></div>`
    : `<div class="empty"><div class="big">▤</div><h2>아직 옷이 없어요</h2><p class="muted">기본템 칩부터 가볍게 등록해보세요.</p>
       <p style="margin-top:16px"><button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">옷 등록하기</button></p></div>`}
  `;
}

/* ----- 등록 ----- */
function registerHtml() {
  const tabs = [['basic', '기본템'], ['photo', '사진'], ['link', '링크·캡처']];
  let body = '';
  if (ui.regTab === 'basic') {
    const owned = new Set(state.items.map((i) => i.name));
    body = `<p class="muted">자주 입는 기본템부터 탭해서 추가하세요. 전체 옷장은 나중에 채워도 돼요.</p>
      <div class="chips">${BASIC_ITEMS.map((b, idx) => `<button class="chip ${owned.has(b.name) ? 'on' : ''}" data-action="add-basic" data-idx="${idx}"><span class="dot" style="background:${b.color}"></span>${b.name}${owned.has(b.name) ? ' ✓' : ''}</button>`).join('')}</div>`;
  } else if (ui.regTab === 'photo') {
    body = `<p class="muted">보유한 옷 사진을 올려주세요. 사진은 이 기기에만 저장돼요. (AI 자동 태깅은 API 연결 후)</p>
      <div class="field"><button class="upload-box" data-action="pick-photo"><strong>사진 선택하기</strong><span class="small">여러 장 한 번에 올릴 수 있어요</span></button>
      <input type="file" id="photo-input" accept="image/*" multiple hidden></div>
      <div class="photo-preview" id="photo-preview"></div>
      <div id="photo-form"></div>`;
  } else {
    body = `<p class="muted">새로 산 옷의 판매 링크나 캡처를 등록하세요. 배송·환불 상태를 물어보고 코디 가능 시점을 정해드려요.</p>
      <form id="link-form">
        <div class="field"><label>판매 링크 (선택)</label><input type="url" name="link" placeholder="https://..."></div>
        <div class="field"><label>상품명</label><input type="text" name="name" required placeholder="예: 검은 슬랙스"></div>
        <div class="field"><label>카테고리</label><select name="category">${CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('')}</select></div>
        <div class="field"><label>색상</label><input type="text" name="colorName" placeholder="예: 블랙" value="블랙"></div>
        <div class="field"><label>지금 상태는요?</label>
          <div class="radio-row" id="link-status">
            ${[['owned', '이미 받았어요'], ['shipping', '배송 중이에요'], ['refundable', '환불 고민 중이에요']].map(([v, l], i) =>
              `<button type="button" class="chip ${i === 0 ? 'on' : ''}" data-action="link-status" data-v="${v}">${l}</button>`).join('')}
          </div></div>
        <div class="field" id="arrival-field" hidden><label>도착 예정일</label><input type="date" name="arrival" value="${addDays(todayIso(), 2)}"></div>
        <div class="field" id="refund-field" hidden><label>받은 날 (환불 마감 = 받은 날 + 7일)</label><input type="date" name="received" value="${todayIso()}"></div>
        <button class="btn btn-primary" style="width:100%" type="submit">옷장에 등록하기</button>
      </form>`;
  }
  return `<p class="eyebrow">Add</p><h1>옷 등록</h1>
    <div class="seg">${tabs.map(([id, l]) => `<button data-action="reg-tab" data-t="${id}" class="${ui.regTab === id ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div style="margin-top:18px">${body}</div>`;
}

/* ----- 쇼핑 ----- */
function productCard(p, need) {
  return `<div class="card">
    <div class="thumb"><div class="swatch-big" style="background:${p.color}"></div></div>
    <div style="margin-top:8px"><span class="badge demo">데모 상품</span><span class="badge ${p.source === 'affiliate' ? 'aff' : ''}">${p.source === 'own' ? '자체 상품' : '제휴 상품 · 수수료 수령'}</span></div>
    <div class="nm">${esc(p.name)}</div>
    <div class="meta">${catLabel(p.category)} · ${esc(p.colorName)} · ${esc(p.fit)}</div>
    ${need ? `<div class="combo">내 옷장과 조합 ${need.combos}개 열림</div>
    <div class="meta">${esc(need.label)}이(가) 부족해서 추천해요</div>` : ''}
    <div class="price">${won(p.price)} <span class="small">데모 가격</span></div>
    <div style="display:flex;gap:6px;margin-top:8px">
      <button class="btn ${need ? 'btn-primary' : 'btn-ghost'} btn-sm" style="flex:1" data-action="buy" data-id="${p.id}">구매하기</button>
      <button class="btn btn-ghost btn-sm" data-action="wish" data-id="${p.id}" aria-label="찜하기">${state.wishlist.includes(p.id) ? '♥ 찜함' : '♡ 찜'}</button>
    </div>
  </div>`;
}
function shopHtml() {
  const { recs, needs, dontBuy } = recommendedProducts();
  return `
    <p class="eyebrow">Shop</p><h1>상점</h1>
    <p class="muted" style="margin-top:6px">부족한 옷을 진단해서 추천하고, 자체 상품과 제휴 상품을 여기서 살 수 있어요.</p>
    <div class="banner" style="cursor:default"><span><strong>지금은 데모 상품이에요</strong><span class="small">실제 제휴 연결 후 교체됩니다. 진단은 광고가 바꾸지 않아요.</span></span></div>
    ${needs.length ? `<h2>병목 진단</h2>${needs.map((n) => `<p class="reason" style="margin-top:10px"><strong>${esc(n.example)}</strong> 같은 ${esc(n.label)}이(가) ${n.have}벌이라 코디 ${n.blocked}개가 막혀 있어요. 채우면 조합 ${n.combos}개가 열려요.</p>`).join('')}` : '<h2>병목 진단</h2><p class="muted">지금 옷장으로 이번 주 코디가 막히는 곳은 없어요.</p>'}
    ${dontBuy.map((d) => `<p class="reason" style="margin-top:10px;border-color:var(--warn)"><strong>사지 마세요.</strong> ${esc(d.colorName)} ${catLabel(d.category)}이(가) 이미 ${d.count}벌 있어요.</p>`).join('')}
    ${recs.length ? `<h2>내 옷장에 맞는 추천</h2><div class="grid">${recs.map((r) => productCard(r.product, r.need)).join('')}</div>` : ''}
    ${state.wishlist.length ? `<h2>위시리스트</h2>
      ${needs.some((n) => state.wishlist.some((id) => { const p = SHOP_PRODUCTS.find((x) => x.id === id); return p && p.category === n.cat; }))
        ? '<p class="reason">찜한 상품 중에 지금 병목을 풀어주는 게 있어요.</p>' : ''}
      <div class="grid">${state.wishlist.map((id) => SHOP_PRODUCTS.find((x) => x.id === id)).filter(Boolean).map((p) => productCard(p, null)).join('')}</div>` : ''}
    <h2>전체 상품</h2>
    <div class="chips">${[['all', '전체']].concat(CATEGORIES.map((c) => [c.id, c.label])).map(([id, l]) => `<button class="chip ${ui.shopCat === id ? 'on' : ''}" data-action="shop-cat" data-c="${id}">${l}</button>`).join('')}</div>
    <div class="chips" style="margin-top:0">${[['rec', '추천순'], ['low', '낮은 가격순'], ['high', '높은 가격순']].map(([id, l]) => `<button class="chip ${ui.shopSort === id ? 'on' : ''}" data-action="shop-sort" data-s="${id}">${l}</button>`).join('')}</div>
    <div class="grid">${SHOP_PRODUCTS.filter((p) => ui.shopCat === 'all' || p.category === ui.shopCat)
      .slice().sort((a, b) => ui.shopSort === 'low' ? a.price - b.price : ui.shopSort === 'high' ? b.price - a.price : 0)
      .map((p) => productCard(p, null)).join('') || '<p class="muted">이 카테고리 상품이 아직 없어요.</p>'}</div>
  `;
}

/* ----- 마이 ----- */
function myHtml() {
  const s = state.settings;
  const confirmed = state.lookbook.length;
  const unworn = state.items.filter((i) => !i.wearCount).length;
  return `
    <p class="eyebrow">My</p><h1>마이</h1>
    <div class="stat-row">
      <div class="stat"><b>${confirmed}</b><span>확정한 착장</span></div>
      <div class="stat"><b>${state.items.length}</b><span>등록한 옷</span></div>
      <div class="stat"><b>${unworn}</b><span>안 입은 옷</span></div>
    </div>
    <h2>착장 모델</h2>
    <div class="chips">${[['ai', '기본 AI 모델'], ['full', '내 전신 사진'], ['face', '내 얼굴 합성']].map(([v, l]) =>
      `<button class="chip ${s.model === v ? 'on' : ''}" data-action="model" data-v="${v}">${l}</button>`).join('')}</div>
    ${s.model !== 'ai' ? `
      <p class="muted">사진은 선택 사항이에요. 등록하면 착장 합성에만 쓰고, 언제든 삭제할 수 있어요. 실제 합성은 생성 API 연결 후 동작해요.</p>
      ${s.modelPhoto ? `<div class="photo-preview"><img src="${s.modelPhoto}" alt="등록한 사진"></div>
        <p style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-action="model-photo-delete">사진 삭제</button></p>`
      : `<div class="field"><button class="upload-box" data-action="pick-model-photo"><strong>${s.model === 'full' ? '전신 사진' : '얼굴 사진'} 등록하기</strong><span class="small">별도 동의 후 이 기기에 저장돼요</span></button>
        <input type="file" id="model-photo-input" accept="image/*" hidden></div>`}
    ` : '<p class="muted">사진 등록 없이 기본 AI 모델로 착장을 보여드려요.</p>'}
    <h2>빨래·반복 설정</h2>
    <div class="field"><label>빨래 요일</label>
      <div class="chips">${DOW.map((d, i) => `<button class="chip ${s.laundryDays.includes(i) ? 'on' : ''}" data-action="laundry-day" data-d="${i}">${d}요일</button>`).join('')}</div></div>
    <div class="field"><label>빨래 전 같은 옷 반복 한도</label>
      <div class="chips">${[1, 2, 3].map((n) => `<button class="chip ${s.repeatLimit === n ? 'on' : ''}" data-action="repeat" data-n="${n}">${n}회까지</button>`).join('')}</div></div>
    <div class="field"><label>수동 기온 (날씨를 못 받아올 때)</label>
      <div class="chips">${[-5, 0, 5, 10, 15, 20, 25].map((t) => `<button class="chip ${s.manualTemp === t ? 'on' : ''}" data-action="manual-temp" data-t="${t}">${t}°</button>`).join('')}</div></div>
    <h2>룩북</h2>
    ${state.lookbook.length ? state.lookbook.slice().reverse().map((l) => `
      <div class="list-row"><span>${fmtDate(l.date)} · ${esc(occasionById(l.occasion).label)}
      <span class="sub">${l.itemIds.map((id) => { const i = itemById(id); return i ? esc(i.name) : ''; }).filter(Boolean).join(' + ')}</span></span></div>`).join('')
    : '<p class="muted">확정한 착장이 여기 쌓여요.</p>'}
    <h2>내 정보</h2>
    <div class="field"><label>상의 사이즈</label>
      <div class="chips">${['S', 'M', 'L', 'XL', 'XXL'].map((v) => `<button class="chip ${s.sizeTop === v ? 'on' : ''}" data-action="size-top" data-v="${v}">${v}</button>`).join('')}</div></div>
    <div class="field"><label>하의 사이즈</label>
      <div class="chips">${['28', '30', '32', '34', '36'].map((v) => `<button class="chip ${s.sizeBottom === v ? 'on' : ''}" data-action="size-bottom" data-v="${v}">${v}</button>`).join('')}</div></div>
    <div class="field"><label>핏 선호</label>
      <div class="chips">${['슬림핏', '레귤러핏', '세미오버핏', '오버핏', '와이드핏'].map((v) => `<button class="chip ${s.fitPref === v ? 'on' : ''}" data-action="fit-pref" data-v="${v}">${v}</button>`).join('')}</div></div>
    <h2>알림 설정</h2>
    <button class="list-row" data-action="notify" data-k="notifyMorning"><span>아침 오늘 코디 알림<span class="sub">매일 아침 오늘 입을 코디를 알려줘요 (앱 알림 연결 전 자리)</span></span><span class="switch ${s.notifyMorning ? 'on' : ''}"></span></button>
    <button class="list-row" data-action="notify" data-k="notifyWeek"><span>일요일 주간표 알림<span class="sub">다음 주 계획이 준비되면 알려줘요</span></span><span class="switch ${s.notifyWeek ? 'on' : ''}"></span></button>
    <h2>도움말</h2>
    <details class="faq"><summary>중요한 날은 어떻게 정해지나요?</summary><p>면접·데이트·상견례·소개팅과 크리스마스·설날·추석 같은 공휴일은 중요한 날 후보로 먼저 고정해요. 캘린더에서 날짜를 눌러 해제할 수 있어요.</p></details>
    <details class="faq"><summary>착장 이미지는 내 옷인가요?</summary><p>지금은 일정 유형에 맞는 AI 생성 데모 착장이에요. 실제 생성 API를 연결하면 내 옷 기준으로 교체됩니다.</p></details>
    <details class="faq"><summary>배송 중인 옷은 코디에 들어가나요?</summary><p>도착 예정일 이후 코디에만 포함돼요. 환불 가능 기간인 옷은 태그 주의 표시가 붙어요.</p></details>
    <details class="faq"><summary>내 데이터는 어디에 저장되나요?</summary><p>이 기기의 브라우저에만 저장돼요. 마이에서 JSON으로 백업할 수 있어요.</p></details>
    <h2>데이터</h2>
    <button class="list-row" data-action="export-data"><span>데이터 내보내기<span class="sub">JSON 파일로 백업</span></span><span>→</span></button>
    <button class="list-row" data-action="reset-data"><span>전체 초기화<span class="sub">옷장·계획·사진을 모두 지워요</span></span><span>→</span></button>
    <p class="small" style="margin-top:18px">착장 이미지에는 "AI 생성" 라벨이 표시됩니다. 제휴 상품에는 수수료 수령 표시가 붙어요. 사진과 옷장 데이터는 이 기기에만 저장됩니다.</p>
  `;
}

/* ----- 온보딩 ----- */
function onboardHtml() {
  const step = ui.onboardStep;
  const dates = weekDates();
  const progress = `<div class="progress">${[0, 1, 2].map((i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>`;
  let body = '';
  if (step === 0) {
    body = `<div class="onboard">
      <p class="eyebrow">Weekly Styling</p>
      <h1 style="font-size:32px;margin-top:8px">이번 주, 중요한 날부터<br>고정해드려요.</h1>
      <p class="muted" style="margin-top:12px">면접·데이트 같은 중요한 날을 먼저 고정하고, 빨래와 반복까지 계산해 나머지 6일을 한 번에 계획해요.</p>
      <div class="look-row">${[DEMO_LOOKS.interview, DEMO_LOOKS.office, DEMO_LOOKS.date, DEMO_LOOKS.casual].map((src) => `<img src="${src}" alt="AI 생성 데모 착장">`).join('')}</div>
      <p class="small">AI 생성 데모 착장</p>
      <button class="btn btn-primary" style="width:100%;margin-top:22px" data-action="onboard-next">시작하기</button>
    </div>`;
  } else if (step === 1) {
    body = `<div class="onboard"><p class="eyebrow">Step 1 · 일정 먼저</p>
      <h1 style="margin-top:8px">이번 주, 어떤 날이<br>중요한가요?</h1>
      <p class="muted" style="margin-top:10px">요일을 눌러 일정을 고르세요. 중요한 날(●)부터 고정해요.</p>
      ${dates.map((date) => {
        const info = { dow: new Date(date + 'T00:00:00').getDay() };
        const occ = ui.onboardDays[date] || (holidayOf(date) ? 'holiday' : (info.dow === 0 || info.dow === 6 ? 'daily' : 'work'));
        const hol = holidayOf(date);
        return `<div class="field"><label>${fmtDate(date)}${hol ? ' · ' + esc(hol.name) : ''}</label>
          <div class="chips" style="margin:0">${OCCASIONS.map((o) => `<button class="chip ${occ === o.id ? 'on' : ''}" data-action="onboard-occ" data-date="${date}" data-occ="${o.id}">${o.label}${o.important ? ' ●' : ''}</button>`).join('')}</div></div>`;
      }).join('')}
      <button class="btn btn-primary" style="width:100%;margin-top:10px" data-action="onboard-next">다음: 옷 등록</button></div>`;
  } else {
    const owned = new Set(state.items.map((i) => i.name));
    body = `<div class="onboard"><p class="eyebrow">Step 2 · 옷 등록</p>
      <h1 style="margin-top:8px">자주 입는 옷부터<br>골라주세요</h1>
      <p class="muted" style="margin-top:10px">전부 등록하지 않아도 돼요. 지금 ${state.items.length}벌 선택됨 · 목표 20벌, 최소 상의·하의·신발 각 1벌</p>
      <div class="chips">${BASIC_ITEMS.map((b, idx) => `<button class="chip ${owned.has(b.name) ? 'on' : ''}" data-action="add-basic" data-idx="${idx}"><span class="dot" style="background:${b.color}"></span>${b.name}${owned.has(b.name) ? ' ✓' : ''}</button>`).join('')}</div>
      <button class="btn btn-primary" style="width:100%;margin-top:14px" data-action="onboard-finish">첫 주간표 만들기</button></div>`;
  }
  return `<header class="topbar"><div class="logo">주간 코디</div></header><main>${progress}${body}</main>`;
}

/* ----- 바텀시트 ----- */
function openSheet(html) {
  $('#sheet-root').innerHTML = `<div class="sheet-backdrop" data-action="close-sheet"><div class="sheet"><div class="grab"></div><button class="sheet-close" data-action="close-sheet" aria-label="닫기">✕</button>${html}</div></div>`;
}
function closeSheet() { $('#sheet-root').innerHTML = ''; }
function itemSheet(id) {
  const i = itemById(id); if (!i) return;
  const inPlan = ui.tab === 'week' && state.plan[ui.selDate] && state.plan[ui.selDate].itemIds.includes(id);
  openSheet(`
    <h3>${esc(i.name)}</h3>
    <p class="muted">${catLabel(i.category)} · ${esc(i.colorName)} · ${esc(i.fit || '')} · ${esc(i.material || '')}</p>
    <div style="margin-top:14px">
      <div class="kv"><span>출처</span><span>${sourceLabel(i.source)}</span></div>
      <div class="kv"><span>상태</span><span>${statusBadge(i) || '보유 중'}</span></div>
      ${i.availableFrom ? `<div class="kv"><span>코디 가능 시작일</span><span>${fmtDate(i.availableFrom)}</span></div>` : ''}
      ${i.refundUntil ? `<div class="kv"><span>환불 마감일</span><span>${fmtDate(i.refundUntil)}</span></div>` : ''}
      <div class="kv"><span>착용 횟수</span><span>${i.wearCount || 0}회</span></div>
      <div class="kv"><span>마지막 착용</span><span>${i.lastWorn ? fmtDate(i.lastWorn) : '아직 없음'}</span></div>
      ${(() => { const hist = state.lookbook.filter((l) => l.itemIds.includes(i.id)); return hist.length
        ? `<div class="kv"><span>착용 기록</span><span>${hist.slice(-5).reverse().map((l) => fmtDate(l.date)).join(', ')}</span></div>` : ''; })()}
    </div>
    <div class="action-list" style="margin-top:10px">
      <button data-action="edit-item" data-id="${i.id}">편집하기 (이름·카테고리·색상·상태) <span>→</span></button>
      ${inPlan ? `<button data-action="swap-item" data-id="${i.id}">이 아이템만 교체하기 <span>→</span></button>
      <button data-action="exclude-item" data-id="${i.id}">이번 주 코디에서 제외하기 <span>→</span></button>` : ''}
      ${i.status === 'shipping' ? `<button data-action="arrived" data-id="${i.id}">도착했어요 (환불 가능 기간 시작) <span>→</span></button>` : ''}
      ${i.status === 'refundable' ? `<button data-action="keep-item" data-id="${i.id}">구매 확정하기 <span>→</span></button>
      <button data-action="return-item" data-id="${i.id}">반품하기로 했어요 <span>→</span></button>` : ''}
      ${i.status === 'owned' || i.status === 'refundable' ? `<button data-action="to-laundry" data-id="${i.id}">세탁 바구니에 넣기 <span>→</span></button>` : ''}
      ${i.status === 'laundry' ? `<button data-action="from-laundry" data-id="${i.id}">빨래 완료로 돌리기 <span>→</span></button>` : ''}
      <button data-action="delete-item-ask" data-id="${i.id}" style="color:var(--accent)">옷장에서 삭제하기 <span>→</span></button>
    </div>`);
}

function editItemSheet(id) {
  const i = itemById(id); if (!i) return;
  openSheet(`
    <h3>옷 편집</h3>
    <form id="edit-item-form" data-id="${i.id}">
      <div class="field"><label>이름</label><input type="text" name="name" required value="${esc(i.name)}"></div>
      <div class="field"><label>카테고리</label><select name="category">${CATEGORIES.map((c) => `<option value="${c.id}" ${i.category === c.id ? 'selected' : ''}>${c.label}</option>`).join('')}</select></div>
      <div class="field"><label>색상</label><input type="text" name="colorName" value="${esc(i.colorName || '')}"></div>
      <div class="field"><label>핏</label><input type="text" name="fit" value="${esc(i.fit || '')}"></div>
      <div class="field"><label>소재</label><input type="text" name="material" value="${esc(i.material || '')}"></div>
      <div class="field"><label>격식 (1 캐주얼 ~ 5 포멀)</label><select name="formality">${[1,2,3,4,5].map((n) => `<option value="${n}" ${i.formality === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field"><label>두께 (1 얇음 ~ 3 두꺼움)</label><select name="warmth">${[1,2,3].map((n) => `<option value="${n}" ${i.warmth === n ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
      <div class="field"><label>상태</label><select name="status">${[['owned','보유 중'],['shipping','배송 중'],['refundable','환불 가능 기간'],['returning','교환·반품 중'],['laundry','세탁 중']].map(([v,l]) => `<option value="${v}" ${i.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <button class="btn btn-primary" style="width:100%" type="submit">저장하기</button>
      <button class="btn btn-ghost" style="width:100%;margin-top:8px" type="button" data-action="close-sheet">취소</button>
    </form>`);
}
function deleteItemSheet(id) {
  const i = itemById(id); if (!i) return;
  openSheet(`
    <h3>${esc(i.name)} 삭제할까요?</h3>
    <p class="muted" style="margin:8px 0 18px">옷장과 코디 계획에서 사라져요. 되돌릴 수 없어요.</p>
    <button class="btn btn-primary" style="width:100%;background:var(--accent)" data-action="delete-item" data-id="${i.id}">삭제하기</button>
    <button class="btn btn-ghost" style="width:100%;margin-top:8px" data-action="close-sheet">취소</button>`);
}
function buySheet(productId) {
  const p = SHOP_PRODUCTS.find((x) => x.id === productId); if (!p) return;
  const arrival = addDays(todayIso(), 2);
  openSheet(`
    <h3>${esc(p.name)}</h3>
    <p class="muted"><span class="badge demo">데모 상품</span> ${p.source === 'own' ? '자체 상품' : '제휴 상품 · 수수료 수령'}</p>
    <div style="margin-top:14px">
      <div class="kv"><span>가격</span><span>${won(p.price)} (데모 가격)</span></div>
      <div class="kv"><span>결제</span><span>실제 결제가 일어나지 않아요</span></div>
      <div class="kv"><span>도착 예정</span><span>${fmtDate(arrival)}</span></div>
      <div class="kv"><span>환불 마감</span><span>${fmtDate(addDays(arrival, 7))} (수령 후 7일)</span></div>
    </div>
    <p class="muted" style="margin:14px 0">데모 구매하면 옷장에 "배송 중"으로 자동 등록되고, 도착 예정일 이후 코디에만 포함돼요.</p>
    <button class="btn btn-primary" style="width:100%" data-action="buy-confirm" data-id="${p.id}">데모 구매하기</button>`);
}
function consentSheet() {
  openSheet(`
    <h3>사진 등록 동의</h3>
    <p class="muted" style="margin-top:8px">얼굴·전신 사진은 착장 합성 목적으로만 사용해요. 지금은 이 기기에만 저장되고, 실제 합성 API 연결 시 처리 위탁·국외 이전 여부를 다시 알려드려요. 동의하지 않아도 기본 AI 모델로 모든 기능을 쓸 수 있어요. 등록한 사진은 마이에서 언제든 삭제할 수 있습니다.</p>
    <button class="btn btn-primary" style="width:100%;margin-top:18px" data-action="consent-agree">동의하고 사진 고르기</button>
    <button class="btn btn-ghost" style="width:100%;margin-top:8px" data-action="close-sheet">동의하지 않기</button>`);
}

/* ---------- 액션 ---------- */
function addItem(fields) {
  const item = Object.assign({
    id: uid(), source: 'owned', status: 'owned', availableFrom: null, refundUntil: null,
    wearCount: 0, lastWorn: null, image: null, fit: '', material: '', formality: 2, warmth: 1
  }, fields);
  state.items.push(item); save(); return item;
}
function replanKeepingConfirmed() { generateWeek(); render(); }

const actions = {
  'tab': (el) => { ui.tab = el.dataset.tab; render(); window.scrollTo(0, 0); },
  'view': (el) => { ui.view = el.dataset.view; render(); },
  'sel-day': (el) => { ui.selDate = el.dataset.date; render(); },
  'week-nav': (el) => {
    const d = Number(el.dataset.d);
    ui.weekOffset = d === 0 ? 0 : ui.weekOffset + d;
    const dates = weekDates(ui.weekOffset);
    ui.selDate = dates.includes(todayIso()) ? todayIso() : dates[0];
    generateWeek(); render();
  },
  'cal-nav': (el) => { const d = Number(el.dataset.d); ui.calMonthOffset = d === 0 ? 0 : ui.calMonthOffset + d; render(); },
  'cal-day': (el) => {
    ui.selDate = el.dataset.date;
    const diff = Math.round((new Date(mondayOf(ui.selDate)) - new Date(mondayOf(todayIso()))) / 604800000);
    ui.weekOffset = diff;
    if (!state.plan[ui.selDate]) generateWeek();
    render();
  },
  'goto-week': () => { ui.tab = 'week'; render(); window.scrollTo(0, 0); },
  'edit-item': (el) => editItemSheet(el.dataset.id),
  'delete-item-ask': (el) => deleteItemSheet(el.dataset.id),
  'toggle-important': () => {
    const prev = state.days[ui.selDate] || {};
    state.days[ui.selDate] = { ...prev, dismissImportant: !prev.dismissImportant };
    save(); generateWeek(); render();
    toast(state.days[ui.selDate].dismissImportant ? '중요한 날 고정을 해제했어요' : '중요한 날로 고정했어요');
  },
  'set-occasion': (el) => {
    ui.weekOffset = Math.round((new Date(mondayOf(ui.selDate)) - new Date(mondayOf(todayIso()))) / 604800000);
    const prev = state.days[ui.selDate] || {};
    state.days[ui.selDate] = { ...prev, occasion: el.dataset.occ };
    if (state.plan[ui.selDate]) state.plan[ui.selDate].confirmed = false;
    save(); replanKeepingConfirmed();
    toast(`${fmtDate(ui.selDate)} 일정을 ${occasionById(el.dataset.occ).label}(으)로 바꿨어요`);
  },
  'confirm-day': () => {
    const plan = state.plan[ui.selDate]; if (!plan || !plan.itemIds.length) return;
    if (plan.confirmed) { toast('이미 확정된 코디예요'); return; }
    const refundable = plan.itemIds.map(itemById).filter((i) => i && i.status === 'refundable');
    plan.confirmed = true;
    plan.itemIds.forEach((id) => { const i = itemById(id); if (i) { i.wearCount = (i.wearCount || 0) + 1; i.lastWorn = ui.selDate; } });
    state.lookbook.push({ date: ui.selDate, occasion: dayInfo(ui.selDate).occasion, itemIds: plan.itemIds.slice() });
    save(); generateWeek(); render();
    toast(refundable.length ? '확정했어요. 환불 기간 옷은 태그를 조심하세요' : '확정했어요. 남은 주는 다시 짰어요');
  },
  'swap-day': () => {
    const plan = state.plan[ui.selDate];
    const key = plan ? plan.itemIds.slice().sort().join('+') : null;
    generateWeek({ exclude: { [ui.selDate]: key } });
    if (state.plan[ui.selDate] && state.plan[ui.selDate].confirmed) state.plan[ui.selDate].confirmed = false;
    save(); render(); toast('다른 코디로 바꿨어요');
  },
  'item-sheet': (el) => itemSheet(el.dataset.id),
  'close-sheet': () => closeSheet(),
  'swap-item': (el) => {
    const plan = state.plan[ui.selDate]; const old = itemById(el.dataset.id);
    const alts = state.items.filter((i) => i.category === old.category && i.id !== old.id
      && availableOn(i, ui.selDate) && !plan.itemIds.includes(i.id));
    if (!alts.length) { toast('교체할 다른 옷이 없어요'); return; }
    const occ = occasionById(dayInfo(ui.selDate).occasion);
    alts.sort((a, b) => Math.abs(a.formality - occ.formality) - Math.abs(b.formality - occ.formality));
    plan.itemIds = plan.itemIds.map((id) => (id === old.id ? alts[0].id : id));
    plan.confirmed = false; save(); closeSheet(); render();
    toast(`${old.name} → ${alts[0].name}(으)로 교체했어요`);
  },
  'exclude-item': (el) => {
    const plan = state.plan[ui.selDate];
    const key = plan.itemIds.slice().sort().join('+');
    closeSheet(); generateWeek({ exclude: { [ui.selDate]: key } }); render();
    toast('그 옷 없이 다시 짰어요');
  },
  'arrived': (el) => { const i = itemById(el.dataset.id); i.status = 'refundable'; i.availableFrom = todayIso(); i.refundUntil = addDays(todayIso(), 7); save(); closeSheet(); replanKeepingConfirmed(); toast('도착을 기록했어요. 환불 마감은 7일 뒤예요'); },
  'keep-item': (el) => { const i = itemById(el.dataset.id); i.status = 'owned'; i.refundUntil = null; save(); closeSheet(); render(); toast('구매 확정했어요'); },
  'return-item': (el) => { const i = itemById(el.dataset.id); i.status = 'returning'; save(); closeSheet(); replanKeepingConfirmed(); toast('반품 중으로 표시하고 코디에서 뺐어요'); },
  'to-laundry': (el) => { itemById(el.dataset.id).status = 'laundry'; save(); closeSheet(); replanKeepingConfirmed(); toast('세탁 바구니에 넣었어요'); },
  'from-laundry': (el) => { itemById(el.dataset.id).status = 'owned'; save(); closeSheet(); replanKeepingConfirmed(); toast('깨끗한 상태로 돌렸어요'); },
  'delete-item': (el) => {
    state.items = state.items.filter((i) => i.id !== el.dataset.id);
    save(); closeSheet(); replanKeepingConfirmed(); toast('삭제했어요');
  },
  'laundry-done': () => { state.items.forEach((i) => { if (i.status === 'laundry') i.status = 'owned'; }); save(); replanKeepingConfirmed(); toast('빨래 완료! 다시 입을 수 있어요'); },
  'closet-filter': (el) => { ui.closetFilter = el.dataset.f; render(); },
  'closet-cat': (el) => { ui.closetCat = el.dataset.c; render(); },
  'closet-reset': () => { ui.closetFilter = 'all'; ui.closetCat = 'all'; ui.closetQuery = ''; render(); },
  'shop-cat': (el) => { ui.shopCat = el.dataset.c; render(); },
  'shop-sort': (el) => { ui.shopSort = el.dataset.s; render(); },
  'wish': (el) => {
    const id = el.dataset.id;
    state.wishlist = state.wishlist.includes(id) ? state.wishlist.filter((x) => x !== id) : state.wishlist.concat(id);
    save(); render(); toast(state.wishlist.includes(id) ? '위시리스트에 담았어요' : '위시리스트에서 뺐어요');
  },
  'size-top': (el) => { state.settings.sizeTop = el.dataset.v; save(); render(); },
  'size-bottom': (el) => { state.settings.sizeBottom = el.dataset.v; save(); render(); },
  'fit-pref': (el) => { state.settings.fitPref = el.dataset.v; save(); render(); },
  'notify': (el) => { const k = el.dataset.k; state.settings[k] = !state.settings[k]; save(); render(); },
  'reg-tab': (el) => { ui.regTab = el.dataset.t; render(); },
  'add-basic': (el) => {
    const b = BASIC_ITEMS[Number(el.dataset.idx)];
    const existing = state.items.find((i) => i.name === b.name);
    if (existing) { state.items = state.items.filter((i) => i.id !== existing.id); toast(`${b.name} 선택을 취소했어요`); }
    else { addItem({ ...b }); toast(`${b.name} 추가했어요`); }
    save(); if (state.onboarded) generateWeek(); render();
  },
  'pick-photo': () => { const inp = $('#photo-input'); if (inp) inp.click(); },
  'link-status': (el) => {
    document.querySelectorAll('#link-status .chip').forEach((c) => c.classList.toggle('on', c === el));
    $('#arrival-field').hidden = el.dataset.v !== 'shipping';
    $('#refund-field').hidden = el.dataset.v !== 'refundable';
    el.closest('form').dataset.status = el.dataset.v;
  },
  'buy': (el) => buySheet(el.dataset.id),
  'buy-confirm': (el) => {
    const p = SHOP_PRODUCTS.find((x) => x.id === el.dataset.id);
    const arrival = addDays(todayIso(), 2);
    addItem({
      name: p.name, category: p.category, color: p.color, colorName: p.colorName, fit: p.fit,
      material: p.material, formality: p.formality, warmth: p.warmth,
      source: p.source === 'own' ? 'own' : 'affiliate', status: 'shipping',
      availableFrom: arrival, refundUntil: addDays(arrival, 7)
    });
    closeSheet(); generateWeek(); ui.tab = 'closet'; ui.closetFilter = 'shipping'; render();
    toast(`데모 구매 완료. ${fmtDate(arrival)} 도착 예정으로 등록했어요`);
  },
  'model': (el) => { state.settings.model = el.dataset.v; save(); render(); },
  'pick-model-photo': () => { if (!state.settings.modelConsent) consentSheet(); else { const inp = $('#model-photo-input'); if (inp) inp.click(); } },
  'consent-agree': () => { state.settings.modelConsent = true; save(); closeSheet(); render(); setTimeout(() => { const inp = $('#model-photo-input'); if (inp) inp.click(); }, 50); },
  'model-photo-delete': () => { state.settings.modelPhoto = null; state.settings.modelConsent = false; save(); render(); toast('사진과 동의를 삭제했어요'); },
  'laundry-day': (el) => {
    const d = Number(el.dataset.d); const arr = state.settings.laundryDays;
    state.settings.laundryDays = arr.includes(d) ? arr.filter((x) => x !== d) : arr.concat(d).sort();
    save(); replanKeepingConfirmed();
  },
  'repeat': (el) => { state.settings.repeatLimit = Number(el.dataset.n); save(); replanKeepingConfirmed(); },
  'manual-temp': (el) => { state.settings.manualTemp = Number(el.dataset.t); save(); replanKeepingConfirmed(); },
  'export-data': () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = 'jugan-kodi-backup.json'; a.click(); URL.revokeObjectURL(a.href);
  },
  'reset-data': () => {
    openSheet(`<h3>전체 초기화할까요?</h3><p class="muted" style="margin:8px 0 18px">옷장·계획·룩북·사진이 모두 지워져요. 되돌릴 수 없어요.</p>
      <button class="btn btn-primary" style="width:100%" data-action="reset-confirm">모두 지우기</button>
      <button class="btn btn-ghost" style="width:100%;margin-top:8px" data-action="close-sheet">취소</button>`);
  },
  'reset-confirm': () => { localStorage.removeItem(STORE_KEY); location.reload(); },
  'install': async () => {
    if (window.__installPrompt) { window.__installPrompt.prompt(); await window.__installPrompt.userChoice; window.__installPrompt = null; render(); }
  },
  'onboard-next': () => { ui.onboardStep += 1; render(); window.scrollTo(0, 0); },
  'onboard-occ': (el) => { ui.onboardDays[el.dataset.date] = el.dataset.occ; render(); },
  'onboard-finish': () => {
    for (const [date, occ] of Object.entries(ui.onboardDays)) state.days[date] = { occasion: occ };
    state.onboarded = true; save(); generateWeek(); ui.tab = 'week'; render();
    toast('첫 주간표가 완성됐어요');
  }
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !actions[el.dataset.action]) return;
  if (el.classList.contains('sheet-backdrop') && e.target !== el) return; // 시트 내부 클릭은 닫지 않음
  actions[el.dataset.action](el, e);
});

/* 사진 업로드: 리사이즈 후 dataURL로 로컬 저장 */
function readPhoto(file, maxSize) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale); canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => resolve(null);
    img.src = URL.createObjectURL(file);
  });
}
document.addEventListener('input', (e) => {
  if (e.target.id === 'closet-search') {
    ui.closetQuery = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const inp = $('#closet-search');
    if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
  }
});
document.addEventListener('change', async (e) => {
  if (e.target.id === 'photo-input') {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const preview = $('#photo-preview'); const form = $('#photo-form');
    preview.innerHTML = ''; form.innerHTML = '';
    for (const [idx, file] of files.entries()) {
      const dataUrl = await readPhoto(file, 800);
      if (!dataUrl) continue;
      preview.insertAdjacentHTML('beforeend', `<img src="${dataUrl}" alt="">`);
      form.insertAdjacentHTML('beforeend', `
        <div class="field" data-photo-row="${idx}">
          <label>사진 ${idx + 1} 이름·카테고리</label>
          <div style="display:flex;gap:8px">
            <input type="text" placeholder="예: 검은 니트" value="" data-photo-name style="flex:1">
            <select data-photo-cat style="width:110px">${CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('')}</select>
          </div>
          <input type="hidden" data-photo-data value="${dataUrl}">
        </div>`);
    }
    form.insertAdjacentHTML('beforeend', `<button class="btn btn-primary" style="width:100%" id="photo-save">사진 옷 등록하기</button>`);
    $('#photo-save').addEventListener('click', () => {
      document.querySelectorAll('[data-photo-row]').forEach((row) => {
        const name = row.querySelector('[data-photo-name]').value.trim() || '사진으로 등록한 옷';
        addItem({ name, category: row.querySelector('[data-photo-cat]').value, colorName: '사진', color: '#cccccc', image: row.querySelector('[data-photo-data]').value, formality: 2 });
      });
      generateWeek(); ui.tab = 'closet'; ui.closetFilter = 'all'; render();
      toast('사진 옷을 등록했어요');
    });
  }
  if (e.target.id === 'model-photo-input') {
    const file = (e.target.files || [])[0]; if (!file) return;
    state.settings.modelPhoto = await readPhoto(file, 800);
    save(); render(); toast('사진을 등록했어요. 합성은 API 연결 후 동작해요');
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'edit-item-form') {
    e.preventDefault();
    const i = itemById(e.target.dataset.id); if (!i) return;
    const fd = new FormData(e.target);
    i.name = fd.get('name'); i.category = fd.get('category'); i.colorName = fd.get('colorName');
    i.fit = fd.get('fit'); i.material = fd.get('material');
    i.formality = Number(fd.get('formality')); i.warmth = Number(fd.get('warmth')); i.status = fd.get('status');
    save(); closeSheet(); generateWeek(); render(); toast('옷 정보를 저장했어요');
    return;
  }
  if (e.target.id !== 'link-form') return;
  e.preventDefault();
  const fd = new FormData(e.target);
  const status = e.target.dataset.status || 'owned';
  const arrival = fd.get('arrival') || addDays(todayIso(), 2);
  const received = fd.get('received') || todayIso();
  addItem({
    name: fd.get('name'), category: fd.get('category'), colorName: fd.get('colorName') || '블랙',
    color: '#333333', source: 'external', status,
    availableFrom: status === 'shipping' ? arrival : null,
    refundUntil: status === 'refundable' ? addDays(received, 7) : status === 'shipping' ? addDays(arrival, 7) : null,
    link: fd.get('link') || '', formality: 3
  });
  generateWeek(); ui.tab = 'closet'; ui.closetFilter = 'all'; render();
  toast(status === 'shipping' ? `배송 중으로 등록했어요. ${fmtDate(arrival)}부터 코디에 들어가요` : '옷장에 등록했어요');
});

/* ---------- 초기화 ---------- */
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; render(); });
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if (state.onboarded && !weekDates(0).some((d) => state.plan[d])) generateWeek({ weekOffset: 0 });
render();
fetchWeather();
