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
state.settings.notifyTime = state.settings.notifyTime || '07:30';
state.settings.importantGapDays = state.settings.importantGapDays != null ? state.settings.importantGapDays : 14;
state.settings.lastNotified = state.settings.lastNotified || {};
state.taste = state.taste || { weights: { color: {}, fit: {}, material: {}, formality: {} }, log: [] };
state.dressCodes = state.dressCodes || [];
state.trips = state.trips || [];
state.weatherAlerts = state.weatherAlerts || [];
let ui = {
  tab: 'calendar', calMode: 'week', view: 'look', selDate: todayIso(), weekOffset: 0, calMonthOffset: 0,
  closetQuery: '', closetCat: 'all', closetFilter: 'all', shopCat: 'all', shopSort: 'rec',
  onboardStep: 0, onboardText: '', onboardDays: {}, regTab: 'basic', addedBasics: new Set(),
  tripId: null, pendingSwap: null, lastReplan: null
};

function load() { try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch (e) { return null; } }
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    toast('기기 저장 공간 부족 · 저장 실패');
    return false;
  }
}

function weekDates(offset) { const mon = addDays(mondayOf(todayIso()), (offset || 0) * 7); return Array.from({ length: 7 }, (_, i) => addDays(mon, i)); }
function weekOffsetOf(date) {
  return Math.round((new Date(mondayOf(date)) - new Date(mondayOf(todayIso()))) / 604800000);
}
function dayInfo(dateIso) { return describeDay(dateIso, state.days[dateIso]); }
function describeDay(dateIso, saved = {}) {
  const d = new Date(dateIso + 'T00:00:00');
  const dow = d.getDay();
  const holiday = holidayOf(dateIso);
  const seasonal = seasonalContext(dateIso);
  const occasion = saved.occasion || (holiday ? 'holiday' : (dow === 0 || dow === 6 ? 'daily' : 'work'));
  const autoImportant = !saved.dismissImportant && ((holiday && holiday.important) || (seasonal && seasonal.important));
  const parsed = saved.parsed || null;
  return {
    date: dateIso, dow, occasion, person: saved.person || (parsed && parsed.person) || '', holiday, seasonal,
    text: saved.text || '', parsed,
    dressCode: state.dressCodes.find((d) => d.id === saved.dressCodeId) || null,
    important: occasion !== 'rest' && !saved.dismissImportant &&
      !!(saved.pinned || occasionById(occasion).important || autoImportant || parsed?.important),
    pinned: !!saved.pinned, autoImportant: !!autoImportant
  };
}
function itemById(id) { return state.items.find((i) => i.id === id); }

/* ---------- 날씨 (met.no 공개 API, 실패 시 수동/기본값) ---------- */
async function fetchWeather(manual) {
  const prevWeather = JSON.parse(JSON.stringify(state.weather || {}));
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
    detectWeatherChanges(prevWeather);
    save();
    if (state.onboarded && ui.tab === 'calendar') refreshCalendar();
    if (manual) toast(state.weatherAlerts.length ? '예보가 크게 바뀐 날이 있어요. 배너를 확인하세요' : '날씨를 새로고침했어요');
  } catch (e) { if (manual) toast('날씨를 받아오지 못했어요. 기존 예보를 쓸게요'); }
}
/* 예보 급변 감지: 기온 5° 이상 차이 또는 비 예보 전환 → 해당 날짜만 재계획 제안.
   확정된 날은 건드리지 않는다. */
function detectWeatherChanges(prevWeather) {
  const alerts = [];
  for (const [date, now] of Object.entries(state.weather)) {
    const prev = prevWeather[date];
    if (!prev || date < todayIso()) continue;
    const plan = state.plan[date];
    if (!plan || plan.confirmed || !plan.itemIds.length) continue;
    if (Math.abs(now.temp - prev.temp) >= 5 || now.rain !== prev.rain) {
      alerts.push({ date, oldTemp: prev.temp, newTemp: now.temp, oldRain: prev.rain, newRain: now.rain });
    }
  }
  // 기존 알림 중 아직 유효한 것 유지 + 새 알림 병합
  const kept = (state.weatherAlerts || []).filter((a) => a.date >= todayIso()
    && state.plan[a.date] && !state.plan[a.date].confirmed
    && !alerts.some((x) => x.date === a.date));
  state.weatherAlerts = kept.concat(alerts);
}
function weatherOf(dateIso) {
  if (state.weather[dateIso]) return state.weather[dateIso];
  if (state.settings.manualTemp != null) return { temp: state.settings.manualTemp, rain: false };
  return { temp: typicalTemp(dateIso), rain: false, seasonal: true };
}

/* ---------- 계획 엔진 ----------
   중요한 날 먼저 고정 → 나머지 날 제약(빨래·반복·격식·날씨·코디 가능일·같은 사람) 안에서 최적화 */
function availableOn(item, dateIso) {
  if (item.status === 'laundry') return false;
  if (item.status === 'shipping' || item.status === 'returning') {
    return item.availableFrom && item.availableFrom <= dateIso && item.status !== 'returning';
  }
  if (item.availableFrom && item.availableFrom > dateIso) return false;
  return true;
}
function lastLaundryBefore(dateIso) {
  for (let i = 1; i <= 7; i++) {
    const d = addDays(dateIso, -i);
    if (state.settings.laundryDays.includes(new Date(d + 'T00:00:00').getDay())) return d;
  }
  return '';
}
// 빨래 당일 저녁에 초기화한다. 먼저 배정한 미래의 중요한 날도 같은 구간의 한 자리를 차지한다.
function usesInCycle(dates, date) {
  const cycle = lastLaundryBefore(date);
  return (dates || []).filter((d) => d !== date && lastLaundryBefore(d) === cycle).length;
}
function recordUsage(usage, date, ids) {
  for (const id of ids) (usage[id] ||= []).push(date);
}
function confirmedUsage() {
  const usage = {};
  for (const [date, plan] of Object.entries(state.plan)) {
    if (plan.confirmed) recordUsage(usage, date, plan.itemIds);
  }
  return usage;
}
const ESSENTIALS = ['top', 'bottom', 'shoes'];
function missingCategories(items) {
  return ESSENTIALS.filter((cat) => !items.some((i) => i.category === cat));
}
function eligibleItems(date, usage) {
  const excluded = state.weekExclusions?.[mondayOf(date)] || [];
  return state.items.filter((i) => availableOn(i, date) && !excluded.includes(i.id) &&
    usesInCycle(usage[i.id], date) < state.settings.repeatLimit);
}
function otherUsage(date) {
  const usage = confirmedUsage();
  for (const d of weekDates(weekOffsetOf(date))) {
    const plan = state.plan[d];
    if (d !== date && plan && !plan.confirmed) recordUsage(usage, d, plan.itemIds);
  }
  return usage;
}
// v1에서 저장된 확정과 유효한 교체 결과는 그대로 열고, 입을 수 없는 계획만 다시 계산한다.
function ensureWeek() {
  for (const date of weekDates(ui.weekOffset)) {
    const plan = state.plan[date];
    if (plan?.confirmed) continue;
    const usable = eligibleItems(date, otherUsage(date));
    if (!plan || plan.itemIds.some((id) => !usable.some((i) => i.id === id)) ||
        (!plan.itemIds.length && dayInfo(date).occasion !== 'rest' && !missingCategories(usable).length)) {
      generateWeek();
      return;
    }
  }
}
function generateWeek(opts) {
  opts = opts || {};
  const dates = weekDates(opts.weekOffset != null ? opts.weekOffset : ui.weekOffset);
  const infos = dates.map(dayInfo);
  const usage = confirmedUsage();
  const newPlan = {};
  const today = todayIso();
  const reserved = new Set();
  // 확정 직후에는 지난 일정과 이미 배정한 중요한 날을 유지한다.
  for (const info of infos) {
    const p = state.plan[info.date];
    if (p && (p.confirmed || (opts.afterConfirm &&
        (info.date < today || (info.important && p.itemIds.length))))) {
      newPlan[info.date] = p;
      if (!p.confirmed) recordUsage(usage, info.date, p.itemIds);
      if (info.important) p.itemIds.forEach((id) => reserved.add(id));
    }
  }
  // 사용자 지정 > 중요한 일정 > 공휴일·시즌 자동 표시 > 일반 일정. 지난 미확정일은 마지막이다.
  const priority = (info) => !info.important ? 0 : info.pinned ? 3 :
    (info.parsed?.important || occasionById(info.occasion).important) ? 2 : 1;
  const order = infos.filter((i) => !newPlan[i.date])
    .sort((a, b) => (a.date < today) - (b.date < today) ||
      priority(b) - priority(a) || a.date.localeCompare(b.date));
  const personTops = Object.create(null);      // 사람 -> 입었던 상의 id (과거 기록 포함)
  const personCombos = Object.create(null);    // 사람 -> 입었던 코디 조합 키
  const importantHistory = []; // { date, topId, comboKey } 중요한 날 룩 기록
  const seedHistory = (date, itemIds, person, important) => {
    const top = itemIds.map(itemById).find((i) => i && i.category === 'top');
    if (person && top) (personTops[person] = personTops[person] || []).push(top.id);
    if (person) (personCombos[person] = personCombos[person] || []).push(itemIds.slice().sort().join('+'));
    if (important && top) importantHistory.push({ date, topId: top.id, comboKey: itemIds.slice().sort().join('+') });
  };
  for (const l of state.lookbook) {
    const li = dayInfo(l.date);
    seedHistory(l.date, l.itemIds, l.person || li.person, li.important);
  }
  for (const [date, p] of Object.entries(state.plan)) {
    if (p.confirmed && !dates.includes(date)) {
      const pi = dayInfo(date);
      seedHistory(date, p.itemIds, pi.person, pi.important);
    }
  }
  for (const info of infos) {
    if (newPlan[info.date]) {
      seedHistory(info.date, newPlan[info.date].itemIds, info.person, info.important);
    }
  }
  for (const info of order) {
    const outfit = pickOutfit(info, { usage, reserved, personTops, personCombos, importantHistory });
    if (outfit) {
      newPlan[info.date] = { itemIds: outfit.itemIds, confirmed: false, reason: outfit.reason };
      recordUsage(usage, info.date, outfit.itemIds);
      if (info.important) outfit.itemIds.forEach((id) => reserved.add(id));
      seedHistory(info.date, outfit.itemIds, info.person, info.important);
    } else {
      newPlan[info.date] = { itemIds: [], confirmed: false, reason: '' };
    }
  }
  // 확정 직전과 비교한 결과는 이 화면에서만 사용한다. 다시 계획하면 이전 표시를 지운다.
  if (opts.afterConfirm) {
    const changed = dates.filter((d) => {
      const before = state.plan[d]?.itemIds || [];
      const after = newPlan[d].itemIds;
      return before.length !== after.length || before.some((id) => !after.includes(id));
    });
    ui.lastReplan = { date: ui.selDate, changed };
  } else if (dates.includes(ui.lastReplan?.date)) {
    ui.lastReplan = null;
  }
  state.plan = Object.assign({}, state.plan, newPlan);
  return save();
}
function pickOutfit(info, ctx) {
  ctx = ctx || {};
  const usage = ctx.usage || {}, reserved = ctx.reserved || new Set();
  const personTops = ctx.personTops || Object.create(null), personCombos = ctx.personCombos || Object.create(null);
  const importantHistory = ctx.importantHistory || [];
  const occ = occasionById(info.occasion);
  if (info.occasion === 'rest') return { itemIds: [], reason: '쉬는 날이에요. 편하게 입으세요.' };
  const w = ctx.weather || weatherOf(info.date);
  const repeatLimit = ctx.repeatLimit != null ? ctx.repeatLimit : state.settings.repeatLimit;
  const minFormality = info.dressCode ? Math.max(occ.formality, info.dressCode.minFormality || 0) : 0; // 격식 하한은 드레스코드가 있을 때만 (기본 격식 차이는 점수에서 반영)
  const wornCount = (item) => ctx.preferReuse ? (usage[item.id] || []).length : usesInCycle(usage[item.id], info.date);
  const pool = ctx.preferReuse ? state.items.filter((i) => availableOn(i, info.date)) : eligibleItems(info.date, usage);
  const byCat = (cat) => pool.filter((i) => i.category === cat);
  const tops = byCat('top'), bottoms = byCat('bottom'), shoes = byCat('shoes'), outers = byCat('outer');
  if (!tops.length || !bottoms.length || !shoes.length) return null;
  const needOuter = w.temp < 12 || occ.formality >= 4;

  function itemScore(item) {
    let s = 100 - Math.abs(item.formality - occ.formality) * 22;
    if (item.formality < minFormality) s -= (minFormality - item.formality) * 45; // 드레스코드 격식 하한
    if (info.dressCode && (info.dressCode.bannedColors || []).includes(item.colorName)) s -= 500; // 금지 색상
    const worn = wornCount(item);
    if (worn >= repeatLimit) s -= 500;                           // 빨래 전 반복 한도
    if (ctx.preferReuse && (usage[item.id] || []).length) s += item.category === 'top' ? 8 : 26; // 패킹: 짐 최소화
    else s -= worn * 18;
    const walkCourse = info.parsed && info.parsed.course && (info.parsed.course.some((c) => c.kind === 'walk') || info.parsed.course.length >= 3);
    if (!info.important && reserved.has(item.id) && !(walkCourse && item.category === 'shoes')) s -= 60; // 중요한 날 예약 보호
    const wantWarmth = w.temp < 5 ? 3 : w.temp < 14 ? 2 : 1;
    s -= Math.abs((item.warmth || 1) - wantWarmth) * 8;
    if (info.person && item.category === 'top' && (personTops[info.person] || []).includes(item.id)) s -= 200; // 같은 사람에게 같은 상의 반복 회피
    if (info.important && item.category === 'top' && state.settings.importantGapDays > 0) {
      const gap = state.settings.importantGapDays;
      const recent = importantHistory.some((h) => h.topId === item.id && h.date !== info.date
        && Math.abs((new Date(info.date) - new Date(h.date)) / 86400000) < gap);
      if (recent) s -= 200;                                      // 중요한 날 룩 재사용 간격
    }
    s += tasteScore(item);                                       // 취향 학습 반영
    s += fitSizeScore(item);                                     // 사이즈·핏 선호 반영
    if (info.parsed && info.parsed.activities) {                 // 자연어 활동 제약
      for (const actId of info.parsed.activities) {
        const r = ACTIVITY_RULES[actId]; if (!r) continue;
        if (r.minFormality != null && item.formality < r.minFormality) s -= (r.minFormality - item.formality) * 40;
        if (r.maxFormality != null && item.formality > r.maxFormality) s -= (item.formality - r.maxFormality) * 40;
        if ((r.bannedColors || []).includes(item.colorName)) s -= 500;
        if ((r.preferColors || []).includes(item.colorName)) s += 12;
        if ((r.avoidMaterials || []).some((m) => item.material && item.material.includes(m))) s -= 35;
        if ((r.preferMaterials || []).some((m) => item.material && item.material.includes(m))) s += 10;
        if (item.category === 'shoes' && (r.avoidShoeMaterials || []).includes(item.material)) s -= 45;
        if (item.category === 'shoes' && (r.preferShoeFits || []).includes(item.fit)) s += 16;
        if (r.warmthAdjust) s -= Math.abs((item.warmth || 1) - clamp(wantWarmth + r.warmthAdjust, 1, 3)) * 8;
      }
    }
    if (info.parsed && info.parsed.course && info.parsed.course.length) { // 데이트 코스 제약
      const kinds = info.parsed.course.map((c) => c.kind);
      const walky = kinds.includes('walk') || info.parsed.course.length >= 3;
      if (walky && item.category === 'shoes') {
        if (['미니멀', '레트로'].includes(item.fit)) s += 30;      // 많이 걷는 코스: 편한 신발
        if (['페니 로퍼', '더비'].includes(item.fit)) s -= 35;
      }
      if (kinds.includes('dinner') && item.formality < 3) s -= (3 - item.formality) * 35; // 저녁 식사 격식
      if (kinds.includes('night') && item.category === 'outer') s += (item.warmth || 1) >= 2 ? 12 : -10; // 야외 밤 보온
      if (kinds.every((k) => k === 'indoor' || k === 'dinner') && item.category === 'outer') {
        s -= Math.abs((item.warmth || 1) - clamp(wantWarmth - 1, 1, 3)) * 8; // 실내 위주: 아우터 가볍게
      }
    }
    if (info.parsed && info.parsed.placeInfo && info.parsed.placeInfo.kind) { // 장소 카테고리 제약
      const kind = info.parsed.placeInfo.kind;
      if (kind === 'dinner' && item.formality < 3) s -= (3 - item.formality) * 35;
      if (kind === 'formal' && item.formality < 4) s -= (4 - item.formality) * 30;
      if (kind === 'walk' && item.category === 'shoes') {
        if (['미니멀', '레트로'].includes(item.fit)) s += 16;
        if (['페니 로퍼', '더비'].includes(item.fit)) s -= 20;
      }
      if (kind === 'indoor' && item.category === 'outer') {
        s -= Math.abs((item.warmth || 1) - clamp(wantWarmth - 1, 1, 3)) * 8;
      }
    }
    if (item.status === 'refundable') s -= 6;                    // 환불 가능 기간은 살짝 후순위
    const seasonCtx = info.holiday && info.holiday.pointColors ? info.holiday : info.seasonal;
    if (seasonCtx && seasonCtx.pointColors && seasonCtx.pointColors.includes(item.colorName)) s += 14; // 시즌 포인트 컬러
    const season = seasonOf(info.date);
    if (season === '여름' && item.material && item.material.includes('린넨')) s += 10;
    if (season === '겨울' && item.material && item.material.includes('린넨')) s -= 30;
    if (season === '겨울' && item.material && (item.material.includes('울') || item.material.includes('캐시미어'))) s += 8;
    if (info.seasonal && info.seasonal.rainGear && item.category === 'shoes' && item.material === '가죽') s -= 16;
    if (info.seasonal && info.seasonal.heat && (item.warmth || 1) >= 3) s -= 40;
    if (info.seasonal && info.seasonal.cold && item.category === 'outer' && (item.warmth || 1) >= 3) s += 12;
    return s;
  }
  const ranked = (arr) => arr.map((i) => ({ i, s: itemScore(i) })).sort((a, b) => b.s - a.s);
  let best = null;
  const outerOptions = needOuter && outers.length ? ranked(outers).slice(0, 3) : [{ i: null, s: 0 }];
  const bottomOptions = ranked(bottoms).slice(0, 5), shoeOptions = ranked(shoes).slice(0, 4);
  for (const t of ranked(tops).slice(0, 5)) for (const b of bottomOptions) for (const sh of shoeOptions) {
    for (const o of outerOptions) {
      const ids = [t.i.id, b.i.id, sh.i.id].concat(o.i ? [o.i.id] : []);
      const comboKey = ids.slice().sort().join('+');
      if (ctx.excludeKey && comboKey === ctx.excludeKey) continue;
      let s = t.s + b.s + sh.s + o.s;
      if (info.person && (personCombos[info.person] || []).includes(comboKey)) s -= 160; // 같은 사람에게 같은 코디 반복 회피
      if (info.important && state.settings.importantGapDays > 0
        && importantHistory.some((h) => h.comboKey === comboKey && h.date !== info.date
          && Math.abs((new Date(info.date) - new Date(h.date)) / 86400000) < state.settings.importantGapDays)) s -= 260;
      if (t.i.colorName === b.i.colorName && t.i.colorName !== '블랙') s -= 25;
      if (w.rain && sh.i.material === '가죽') s -= 12;
      if (!best || s > best.s) best = { s, itemIds: ids };
    }
  }
  if (!best) return null;
  return { itemIds: best.itemIds, reason: outfitReason(info, best.itemIds.map(itemById), w) };
}

// 점수에서 우선한 조건과 실제로 선택된 옷을 구분한다.
function outfitReason(info, items, w) {
  const reasons = [];
  if (info.important) reasons.push('중요한 날이라 먼저 고정했어요');
  for (const id of info.parsed?.activities || []) {
    const rule = ACTIVITY_RULES[id];
    if (!rule) continue;
    const conflicts = items.filter((i) => rule.bannedColors?.includes(i.colorName) ||
      rule.avoidMaterials?.some((m) => i.material?.includes(m)) ||
      (i.category === 'shoes' && rule.avoidShoeMaterials?.includes(i.material)));
    if (conflicts.length) {
      const names = conflicts.map((i) => i.name).join(' · ');
      reasons.push(id === 'hoesik' ? `회식 때 ${names}에 냄새가 밸 수 있어요` : `${rule.label}에 맞지 않을 수 있는 옷은 ${names}예요`);
    } else if (rule.note) reasons.push(rule.note);
  }
  const course = info.parsed?.course || [];
  if (course.length >= 2) reasons.push(`${course.map((c) => c.label).join(' → ')} 순서로 이동하는 일정이에요`);
  if (info.dressCode) {
    const code = info.dressCode;
    const fits = items.every((i) => i.formality >= code.minFormality && !code.bannedColors?.includes(i.colorName));
    reasons.push(`‘${code.name}’ 드레스코드${fits ? '에 맞췄어요' : '에 맞지 않는 옷이 있어요'}`);
  }
  if (w.temp < 12 && !items.some((i) => i.category === 'outer')) reasons.push(`${w.temp}°인데 입을 수 있는 아우터가 없어요`);
  if (reasons.length < 2 && items.slice(0, 2).reduce((s, i) => s + tasteScore(i), 0) >= 18) {
    reasons.push('선호하는 색상과 핏을 반영했어요');
  }
  const season = info.holiday || info.seasonal;
  const accent = items.find(i => season?.pointColors?.includes(i.colorName));
  if (!reasons.length && accent) reasons.push(`${season.name || season.label}에 어울리는 ${accent.colorName} 색상을 골랐어요`);
  const outer = items.find(i => i.category === 'outer');
  if (!reasons.length && outer && w.temp < 12) reasons.push(`${w.temp}°로 쌀쌀해 ${displayName(outer)}까지 챙겼어요`);
  if (!reasons.length) reasons.push(`${seasonOf(info.date)} 기온 ${w.temp}°${w.rain ? '·비 소식' : ''}에 맞췄어요`);
  return reasons.join('. ') + '.';
}

/* ---------- 병목 진단 ---------- */
function diagnose() {
  const usable = state.items.filter((i) => i.status !== 'returning');
  // 선택한 주에 실제로 비어 있는 날만 센다. 세탁으로 해결되는 경우를 먼저 보여준다.
  const needs = [];
  const dates = weekDates(ui.weekOffset).filter((date) => date >= todayIso() &&
    dayInfo(date).occasion !== 'rest' && !state.plan[date]?.itemIds.length);
  for (const date of dates) {
    const pool = eligibleItems(date, otherUsage(date));
    for (const cat of missingCategories(pool)) {
      let need = needs.find((n) => n.cat === cat);
      if (!need) {
        need = { cat, label: catLabel(cat), minF: 1, combos: 0, dates: [],
          laundry: state.items.some((i) => i.category === cat && i.status === 'laundry') };
        needs.push(need);
      }
      need.dates.push(date);
      const combos = ESSENTIALS.filter((c) => c !== cat)
        .reduce((n, c) => n * pool.filter((i) => i.category === c).length, 1);
      need.combos = Math.max(need.combos, combos);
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
    if (need.laundry) continue;
    const matches = SHOP_PRODUCTS.filter((p) => p.category === need.cat && p.formality >= need.minF
      && !dontBuy.some((d) => d.category === p.category && d.colorName === p.colorName));
    matches.slice(0, 2).forEach((p) => recs.push({ product: p, need }));
  }
  return { recs, needs, dontBuy };
}

/* ---------- 렌더링 ---------- */
let toastTimer;
function toast(msg) {
  clearTimeout(toastTimer);
  $('#toast-root').innerHTML = `<div class="toast">${esc(msg)}</div>`;
  toastTimer = setTimeout(() => { $('#toast-root').innerHTML = ''; }, 2300);
}
function colorValue(name) {
  const color = BASIC_ITEMS.find(b => b.colorName === name)?.color;
  if (color) return color;
  const other = { 검정: '#1c1c1e', 흰색: '#fafafa', 회색: '#9aa0a6', 빨강: '#b33631',
    레드: '#b33631', 버건디: '#6b2332', 브라운: '#835b43', 그린: '#376b50', 핑크: '#e8b1b8',
    블루: '#476aaa', 아이보리: '#ece7d9', 옐로우: '#e9c74c', 카키: '#75724f' };
  return Object.hasOwn(other, name) ? other[name] : '#b6b7b8';
}
function thumbHtml(item) {
  if (item.image) return `<img src="${esc(item.image)}" alt="">`;
  return garmentIcon(item);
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
function isDemoProduct(item) { return item.demo || ['own', 'affiliate'].includes(item.source); }
function displayName(item) { return (isDemoProduct(item) ? '[데모 상품] ' : '') + item.name; }
function demoBadge(item) {
  return isDemoProduct(item) ? '<span class="badge demo">데모 상품</span>' : '';
}
function sourceLabel(src) {
  return { owned: '보유', external: '외부 구매', affiliate: '제휴 구매', own: '자체 상품' }[src] || '보유';
}

const TAB_PATHS = {
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 15h3',
  closet: 'M9 6a3 3 0 1 1 4 2.83L12 9.5V12l9.2 5.5a1.3 1.3 0 0 1-.7 2.5h-17a1.3 1.3 0 0 1-.7-2.5L12 12',
  shop: 'M5 8h14l1.5 13h-17ZM8.5 10V6.5a3.5 3.5 0 0 1 7 0V10',
  my: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0'
};
function iconHtml(key) {
  const paths = {
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
    look: TAB_PATHS.closet,
    comp: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    text: 'M4 5h16M4 12h16M4 19h11',
    week: 'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16',
    next: 'M9 5l7 7-7 7',
    prev: 'M15 5l-7 7 7 7'
  };
  return `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
}
function render() {
  const app = $('#app');
  if (!state.onboarded) { app.innerHTML = onboardHtml(); return; }
  const views = { calendar: calendarTabHtml, closet: closetHtml, register: registerHtml, shop: shopHtml, my: myHtml };
  app.innerHTML = `
    <header class="topbar"><div class="logo"><img src="icons/icon.svg" alt="" width="25" height="25">주간 코디</div>
      <button class="small" data-action="install" id="install-btn" hidden>앱 설치</button>
      ${ui.tab === 'calendar' ? calendarToggleHtml() : ''}</header>
    <main>${views[ui.tab]()}</main>
    ${ui.tab === 'calendar' ? ctaHtml() : ''}
    <nav class="tabbar">
      ${[['calendar', '캘린더'], ['closet', '옷장'], ['register', '등록'], ['shop', '상점'], ['my', '마이']]
        .map(([id, label]) => id === 'register'
          ? `<button data-action="tab" data-tab="register" aria-label="옷 등록" aria-current="${ui.tab === 'register' ? 'page' : 'false'}" class="${ui.tab === 'register' ? 'on' : ''}"><span class="plus" aria-hidden="true">＋</span><span>등록</span></button>`
          : `<button data-action="tab" data-tab="${id}" class="${ui.tab === id ? 'on' : ''}" aria-current="${ui.tab === id ? 'page' : 'false'}"><svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${TAB_PATHS[id]}"/></svg>${label}</button>`).join('')}
    </nav>`;
  if (window.__installPrompt) { const b = $('#install-btn'); if (b) b.hidden = false; }
}

function missingOutfitHtml(sel) {
  const usable = state.items.filter((i) => availableOn(i, sel.date));
  const missing = missingCategories(usable);
  const laundry = missing.filter((c) => state.items.some((i) => i.category === c && i.status === 'laundry'));
  const limited = missingCategories(eligibleItems(sel.date, otherUsage(sel.date)));
  const categoryNames = (list) => list.map(catLabel).join(' · ');
  const excluded = state.weekExclusions?.[mondayOf(sel.date)] || [];
  const skipped = missingCategories(usable.filter((i) => !excluded.includes(i.id)));
  const issue = laundry.length ? `${categoryNames(laundry)} 세탁 중` :
    missing.length ? `${categoryNames(missing)} 필요` :
    skipped.length ? `${categoryNames(skipped)} 이번 주 제외` :
    `${categoryNames(limited)} 착용 한도 도달`;
  const canPrioritize = !skipped.length && !sel.pinned && !missingCategories(eligibleItems(sel.date, confirmedUsage())).length;
  return `<div class="empty outfit-empty">
    <h2>${issue}</h2>
    ${canPrioritize ? `<button class="btn btn-primary btn-sm" data-action="prioritize-day">${sel.date === todayIso() ? '오늘' : '이 날'} 우선 고정</button>` : ''}
    ${laundry.length ? '<button class="btn btn-ghost btn-sm" data-action="tab" data-tab="closet">세탁 바구니</button>' :
      !missing.length ? '<button class="btn btn-ghost btn-sm" data-action="laundry-settings">빨래·반복 설정</button>' : ''}
    ${canPrioritize ? '' : '<button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">옷 등록하기</button>'}
  </div>`;
}
function outfitBodyHtml(sel, plan, items) {
  if (!items.length) {
    if (plan.confirmed) return '<div class="empty outfit-empty"><h2>확정한 옷이 옷장에 없어요</h2></div>';
    if (sel.occasion === 'rest') return '<div class="empty outfit-empty"><h2>쉬는 날이에요</h2></div>';
    return missingOutfitHtml(sel);
  }
  let body = '';
  if (ui.view === 'look') {
    const visual = resolveOutfitVisual(sel, plan, state.generatedCache);
    body = `<div class="look">
      <figure class="look-wrap">
        <img src="${visual.src}" alt="${visual.label}">
        <figcaption class="look-label">${visual.label}</figcaption>
      </figure>
      <div class="look-items"><h2>내 옷장</h2>
        ${items.map((i) => `<button data-action="item-sheet" data-id="${i.id}">
          <span class="mini-thumb">${thumbHtml(i)}</span>
          <span><small>${catLabel(i.category)}${demoBadge(i)}</small><span class="look-name">${esc(i.name)}</span></span>${iconHtml('next')}
        </button>`).join('')}
      </div></div>`;
  } else if (ui.view === 'comp') {
    body = `<div class="comp-grid">${items.map((i) => `
      <button class="comp-card" data-action="item-sheet" data-id="${i.id}">
        <div class="thumb">${thumbHtml(i)}</div>
        <div class="nm">${esc(i.name)}</div>
        <div class="meta">${catLabel(i.category)} · ${esc(i.colorName)}<br>${demoBadge(i)}${statusBadge(i) || sourceLabel(i.source)}</div>
      </button>`).join('')}</div>`;
  } else {
    body = `<div class="text-list">${items.map((i) => `
      <div class="text-row"><div class="cat">${catLabel(i.category)}</div>
      <div class="desc">${esc(i.name)} ${demoBadge(i)}<span>${esc([i.fit, i.material].filter(Boolean).join(' · '))}</span></div></div>`).join('')}</div>`;
  }
  return body + (items.some((i) => i.status === 'refundable') ? '<p class="weather-warn">환불 가능 기간 · 태그 주의</p>' : '');
}
function selectedDayHtml(sel, plan, items) {
  return `${items.length ? `<div class="view-tabs" role="group" aria-label="코디 보기">
    ${[['look', '전신'], ['comp', '구성'], ['text', '목록']].map(([v, l]) =>
      `<button data-action="view" data-view="${v}" class="${ui.view === v ? 'on' : ''}" aria-pressed="${ui.view === v}">${iconHtml(v)}${l}</button>`).join('')}
  </div>` : ''}
  ${outfitBodyHtml(sel, plan, items)}
  ${swapReasonHtml()}
  ${weatherAlertHtml(sel, plan)}
  ${plan.reason && items.length ? `<p class="reason">${esc(plan.reason)}</p>` : ''}
  ${ratingRowHtml(sel, plan, items)}
  ${scheduleEditorHtml(sel, plan)}
  ${state.weekExclusions?.[mondayOf(sel.date)]?.length ?
    '<button class="chip" data-action="clear-exclusions">이번 주 제외한 옷 복구</button>' : ''}`;
}

/* ----- 이번 주 ----- */
function shortDate(date) {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8))}`;
}
function weekRange(dates) {
  return `${shortDate(dates[0])} – ${shortDate(dates[6])}`;
}
function outfitGap(info, plan) {
  return plan && !plan.confirmed && !plan.itemIds.length && info.occasion !== 'rest';
}
function dayMarks(info, plan, laundry) {
  const gap = outfitGap(info, plan);
  return `<span class="marks">${info.important ? '<span class="pin" aria-label="중요">●</span>' : ''}${plan?.confirmed ? '<span class="check" aria-label="확정">✓</span>' : gap ? '<span class="shortage" aria-label="코디 부족">!</span>' : ''}${laundry ? '<span class="laundry-mark">빨래</span>' : ''}</span>`;
}
function changeLabel(replan) {
  return replan.changed.length ? `코디 ${replan.changed.length}건 변경` : '다른 날 코디 유지';
}
function weekSheet() {
  const dates = weekDates(ui.weekOffset);
  const replan = dates.includes(ui.lastReplan?.date) ? ui.lastReplan : null;
  const rows = dates.map((date) => {
    const info = dayInfo(date);
    const plan = state.plan[date];
    const items = (plan?.itemIds || []).map(itemById).filter(Boolean);
    const empty = plan?.confirmed ? '기록만 남음' : info.occasion === 'rest' ? '—' : '코디 부족';
    const changed = replan?.changed.includes(date);
    const labels = [
      info.important && '<span class="pin">● 중요</span>',
      plan?.confirmed && '<span class="check">✓ 확정</span>',
      state.settings.laundryDays.includes(info.dow) && '<span class="laundry-mark">빨래</span>',
      changed && '<strong class="changed">변경</strong>'
    ].filter(Boolean).join(' ');
    return `<button class="plan-row" data-action="open-day" data-date="${date}" aria-pressed="${date === ui.selDate}">
        <span class="plan-date">${date === todayIso() ? '오늘' : DOW[info.dow]}<b>${Number(date.slice(8))}</b></span>
        <span class="plan-info">${esc(occasionById(info.occasion).label)}
          ${labels ? `<small>${labels}</small>` : ''}
        </span>
        ${items.length ? `<span class="plan-items">
          ${items.map(i => `<span class="mini-thumb" role="img" aria-label="${esc(displayName(i))}">${thumbHtml(i)}</span>`).join('')}
          ${items.some(isDemoProduct) ? '<small>데모 상품 포함</small>' : ''}
        </span>` : `<span class="plan-empty">${empty}</span>`}
        ${iconHtml('next')}
      </button>`;
  }).join('');
  $('#toast-root').replaceChildren();
  openSheet(`<h3 id="plan-title">주간 코디표 <small>${weekRange(dates)}</small></h3>
    ${replan ? `<p class="replan-note">${shortDate(replan.date)} 확정 · ${changeLabel(replan)}</p>` : ''}
    <div class="plan-rows">${rows}</div>
    <button class="btn btn-primary" data-action="edit-week">한 주 일정 편집</button>`);
}
function weekHtml() {
  const dates = weekDates(ui.weekOffset);
  if (!dates.includes(ui.selDate)) ui.selDate = dates.includes(todayIso()) ? todayIso() : dates[0];
  if (!dates.some((d) => state.plan[d])) generateWeek();
  const sel = dayInfo(ui.selDate);
  const plan = state.plan[ui.selDate] || { itemIds: [], reason: '' };
  const items = plan.itemIds.map(itemById).filter(Boolean);
  const weather = weatherOf(sel.date);
  const activity = sel.parsed?.activities?.map((id) => ACTIVITY_RULES[id]?.label).find(Boolean);
  const dayLabel = [occasionById(sel.occasion).label, sel.person || activity].filter(Boolean).join(' · ');
  const laundryCount = state.items.filter((i) => i.status === 'laundry').length;
  const strip = dates.map((date) => {
    const info = dayInfo(date); const p = state.plan[date];
    const isLaundry = state.settings.laundryDays.includes(info.dow);
    const gap = outfitGap(info, p);
    return `<button class="day-cell ${date === ui.selDate ? 'sel' : ''} ${date === todayIso() ? 'today' : ''} ${info.holiday ? 'holiday' : ''}" data-action="sel-day" data-date="${date}" aria-pressed="${date === ui.selDate}" aria-label="${fmtDate(date)} ${esc(occasionById(info.occasion).label)}${info.important ? ' 중요' : ''}${p?.confirmed ? ' 확정' : ''}${isLaundry ? ' 빨래' : ''}${gap ? ' 코디 부족' : ''}">
      <div class="dow">${date === todayIso() ? '오늘' : DOW[info.dow]}</div><div class="dnum">${Number(date.slice(8))}</div>
      <div class="occ">${esc(info.holiday && !state.days[date]?.occasion ? info.holiday.name : occasionById(info.occasion).label)}</div>
      ${dayMarks(info, p, isLaundry)}
    </button>`;
  }).join('');
  const weekLabel = ui.weekOffset === 0 ? '이번 주' : ui.weekOffset === 1 ? '다음 주' : ui.weekOffset === -1 ? '지난주' : (ui.weekOffset > 0 ? ui.weekOffset + '주 뒤' : (-ui.weekOffset) + '주 전');
  const rangeLabel = weekRange(dates);
  const isToday = ui.selDate === todayIso();
  const dayTitle = isToday ? '오늘 입을 옷' : `${Number(ui.selDate.slice(5, 7))}월 ${Number(ui.selDate.slice(8))}일 코디`;
  return `
    <div class="week-head">
      <div><p class="eyebrow">${weekLabel} · ${rangeLabel}</p>
      <h1 class="week-title">${dayTitle}</h1></div>
      <div class="week-nav">
        <button class="chip" data-action="week-nav" data-d="-1" aria-label="지난주">${iconHtml('prev')}</button>
        ${ui.weekOffset !== 0 ? '<button class="chip on" data-action="week-nav" data-d="0">이번 주</button>' : ''}
        <button class="chip" data-action="week-nav" data-d="1" aria-label="다음 주">${iconHtml('next')}</button>
      </div>
    </div>
    <div class="week-strip" aria-label="주간 일정">${strip}</div>
    <div class="day-line">
      <button class="day-jump" data-action="edit-schedule" aria-label="${plan.confirmed ? '일정 보기' : '일정 수정'}">
        ${esc(dayLabel)}${sel.important ? ' <span class="pin">● 중요한 날</span>' : ''}
        <span aria-hidden="true">${plan.confirmed ? '일정' : '수정'} ›</span>
      </button>
      <button class="weather-now" data-action="weather-refresh" aria-label="날씨 새로고침">
        ${weather.seasonal ? '평년' : state.weather[sel.date] ? '서울' : '수동'} ${weather.temp}°${weather.rain ? ' · 비' : ''} ↻
      </button>
    </div>
    ${selectedDayHtml(sel, plan, items)}
    ${laundryCount ? `<button class="banner" data-action="tab" data-tab="closet"><span><strong>세탁 바구니에 ${laundryCount}벌 있어요</strong><span class="small">빨래 요일: ${state.settings.laundryDays.map((d) => DOW[d] + '요일').join('·')}</span></span><span class="go">옷장 →</span></button>` : ''}
  `;
}
function ctaHtml() {
  const plan = state.plan[ui.selDate];
  if (!plan?.itemIds.length && !plan?.confirmed) return '';
  const label = ui.selDate === todayIso() && ui.calMode === 'week' ? '' :
    `${Number(ui.selDate.slice(5, 7))}/${Number(ui.selDate.slice(8))} `;
  if (plan.confirmed) return `<div class="cta-bar">
    <button class="btn btn-ghost" data-action="undo-confirm">확정 취소</button>
    <button class="confirmed" data-action="week-sheet">
      <strong>${label}확정됨 ✓</strong>
      <small>${ui.lastReplan?.date === ui.selDate ? changeLabel(ui.lastReplan) : '주간 코디표'} ›</small>
    </button>
  </div>`;
  return `<div class="cta-bar">
    <button class="btn btn-ghost" data-action="swap-day">다른 코디</button>
    <button class="btn btn-primary" data-action="confirm-day">${label}이대로 입기</button>
  </div>`;
}

/* ----- 캘린더 (1주/1달 토글) ----- */
function calendarToggleHtml() {
  return `<div class="calendar-tools">
    <button data-action="week-sheet" aria-haspopup="dialog">${iconHtml('week')}주간표</button>
    <div class="cal-mode-seg" role="group" aria-label="캘린더 보기 방식">
    ${[['week', '1주'], ['month', '1달']].map(([m, l]) =>
      `<button data-action="cal-mode" data-mode="${m}" class="${ui.calMode === m ? 'on' : ''}" aria-pressed="${ui.calMode === m}">${l}</button>`).join('')}
    </div></div>`;
}
function calendarTabHtml() { return ui.calMode === 'month' ? monthHtml() : weekHtml(); }
function monthHtml() {
  const now = new Date(todayIso() + 'T00:00:00');
  const base = new Date(now.getFullYear(), now.getMonth() + ui.calMonthOffset, 1);
  const year = base.getFullYear(), month = base.getMonth();
  const firstIso = iso(base);
  const gridStart = mondayOf(firstIso);
  const leading = (base.getDay() + 6) % 7;
  const rows = Math.ceil((leading + new Date(year, month + 1, 0).getDate()) / 7);
  const cells = Array.from({ length: rows * 7 }, (_, i) => addDays(gridStart, i));
  const sel = dayInfo(ui.selDate);
  const plan = state.plan[ui.selDate] || { itemIds: [], reason: '' };
  const items = plan.itemIds.map(itemById).filter(Boolean);
  const monthHolidays = cells.filter((d) => Number(d.slice(5, 7)) === month + 1 && holidayOf(d));
  return `
    <p class="eyebrow">Calendar</p>
    <div class="cal-head">
      <h1>${year}년 ${month + 1}월</h1>
      <div class="week-nav" style="margin:0">
        <button class="chip" data-action="cal-nav" data-d="-1" aria-label="이전 달">${iconHtml('prev')}</button>
        ${ui.calMonthOffset !== 0 ? '<button class="chip on" data-action="cal-nav" data-d="0">이번 달</button>' : ''}
        <button class="chip" data-action="cal-nav" data-d="1" aria-label="다음 달">${iconHtml('next')}</button>
      </div>
    </div>
    ${monthHolidays.length ? `<p class="holiday-note">${monthHolidays.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))} ${esc(holidayOf(d).name)}`).join(' · ')}</p>` : ''}
    <div class="cal-dow">${['월', '화', '수', '목', '금', '토', '일'].map((d) => `<span>${d}</span>`).join('')}</div>
    <div class="cal-grid">${cells.map((date) => {
      const info = dayInfo(date); const p = state.plan[date];
      const inMonth = Number(date.slice(5, 7)) === month + 1;
      return `<button class="cal-cell ${inMonth ? '' : 'dim'} ${date === ui.selDate ? 'sel' : ''} ${date === todayIso() ? 'today' : ''} ${info.holiday ? 'holiday' : ''}" data-action="cal-day" data-date="${date}" aria-pressed="${date === ui.selDate}">
        <span class="cal-num">${Number(date.slice(8))}</span>
        ${info.holiday ? `<span class="cal-hol">${esc(info.holiday.name.replace('대체공휴일 ', '대체 '))}</span>` : `<span class="cal-occ">${esc(occasionById(info.occasion).label)}</span>`}
        ${dayMarks(info, p, false)}
      </button>`;
    }).join('')}</div>
    <div class="cal-detail">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong>${fmtDate(ui.selDate)} · ${esc(occasionById(sel.occasion).label)}${sel.holiday ? ' · ' + esc(sel.holiday.name) : ''}</strong>
        <button class="chip" data-action="cal-mode" data-mode="week">1주로 보기</button>
      </div>
      ${selectedDayHtml(sel, plan, items)}
    </div>`;
}

/* ----- 옷장 ----- */
function filterOptions(choices, selected) {
  return choices.map(([id, label]) =>
    `<option value="${id}" ${id === selected ? 'selected' : ''}>${label}</option>`).join('');
}
function categoryFilter(selected) {
  return filterOptions([['all', '모든 종류'], ...CATEGORIES.map((c) => [c.id, c.label])], selected);
}
function closetHtml() {
  const filters = [['all', '모든 상태'], ['owned', '보유 중'], ['shipping', '배송 중'], ['refundable', '환불 가능'], ['returning', '교환·반품 중'], ['laundry', '세탁 중']];
  const laundry = state.items.filter((i) => i.status === 'laundry');
  return `
    <p class="eyebrow">Wardrobe</p>
    <div class="cal-head"><h1>내 옷장 <span class="closet-total">${state.items.length}벌</span></h1>
      <button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">＋ 옷 등록</button></div>
    ${laundry.length ? `<div class="banner"><span><strong>세탁 바구니 ${laundry.length}벌</strong></span><button class="btn btn-primary btn-sm" data-action="laundry-done">빨래 완료</button></div>` : ''}
    <label class="closet-search">${iconHtml('search')}<input type="search" id="closet-search" aria-label="옷장 검색" placeholder="옷 이름·색상·카테고리 검색" value="${esc(ui.closetQuery)}"></label>
    <div class="closet-filters">
      <select id="closet-cat" aria-label="옷 종류">${categoryFilter(ui.closetCat)}</select>
      <select id="closet-filter" aria-label="옷 상태">${filterOptions(filters, ui.closetFilter)}</select>
      <button data-action="closet-reset" class="text-action" ${closetFiltered() ? '' : 'hidden'}>초기화</button>
    </div>
    <div id="closet-results">${closetResultsHtml()}</div>`;
}
function closetFiltered() {
  return ui.closetCat !== 'all' || ui.closetFilter !== 'all' || !!ui.closetQuery.trim();
}
function refreshCloset() {
  $('.closet-filters button').hidden = !closetFiltered();
  $('#closet-results').innerHTML = closetResultsHtml();
}
function closetResultsHtml() {
  const q = ui.closetQuery.trim();
  const list = state.items.filter((i) => (ui.closetFilter === 'all' || i.status === ui.closetFilter
    || (ui.closetFilter === 'owned' && ['owned', 'refundable'].includes(i.status)))
    && (ui.closetCat === 'all' || i.category === ui.closetCat)
    && (!q || i.name.includes(q) || (i.colorName || '').includes(q) || catLabel(i.category).includes(q)));
  return `
    <span class="closet-count" role="status" ${closetFiltered() ? '' : 'hidden'}>검색 결과 ${list.length}벌</span>
    ${list.length ? `<div class="grid">${list.reverse().map((i) => `
      <button class="card" data-action="item-sheet" data-id="${i.id}">
        <div class="thumb">${thumbHtml(i)}</div>
        <div class="nm">${esc(i.name)}</div>
        <div class="meta">${catLabel(i.category)} · ${esc(i.colorName)} · 착용 ${i.wearCount || 0}회</div>
        <div style="margin-top:4px">${demoBadge(i)}${statusBadge(i) || `<span class="badge aff">${sourceLabel(i.source)}</span>`}</div>
      </button>`).join('')}</div>`
    : state.items.length ? `<div class="empty"><div class="big">▤</div><h2>조건에 맞는 옷이 없어요</h2>
       <p style="margin-top:16px"><button class="btn btn-ghost btn-sm" data-action="closet-reset">필터 초기화</button></p></div>`
    : `<div class="empty"><div class="big">▤</div><h2>아직 옷이 없어요</h2>
       <p style="margin-top:16px"><button class="btn btn-primary btn-sm" data-action="tab" data-tab="register">옷 등록하기</button></p></div>`}
  `;
}

/* ----- 등록 ----- */
function basicPickerHtml() {
  const usable = state.items.filter((i) => availableOn(i, ui.selDate));
  const missing = missingCategories(usable);
  const counts = ESSENTIALS.map((cat) => {
    const n = usable.filter((i) => i.category === cat).length;
    return `<span class="${n ? 'ready' : ''}">${n ? '✓' : '○'} ${catLabel(cat)} ${n}</span>`;
  }).join('');
  const groups = [...ESSENTIALS, 'outer', 'bag'].map((cat) => {
    const choices = BASIC_ITEMS.map((b, idx) => {
      if (b.category !== cat) return '';
      const item = state.items.find((i) => i.name === b.name && i.category === cat);
      const locked = item && !ui.addedBasics.has(item.id);
      return `<button class="basic-choice ${item ? 'on' : ''}" data-action="add-basic" data-idx="${idx}"
          aria-pressed="${!!item}" ${locked ? 'disabled' : ''}>
        <span class="mini-thumb">${thumbHtml(b)}</span><span>${esc(b.name)}</span>${item ? '<span class="chosen">✓</span>' : ''}
      </button>`;
    }).join('');
    return `<h2>${catLabel(cat)}</h2><div class="basic-choices">${choices}</div>`;
  }).join('');
  const done = state.onboarded ? `<button class="btn btn-primary" data-action="tab" data-tab="${missing.length ? 'closet' : 'calendar'}">${missing.length ? '옷장 보기' : '코디 보기'}</button>` :
    `<button class="btn btn-ghost" data-action="onboard-register">사진·링크 등록</button>
     <button class="btn btn-primary" data-action="onboard-finish" ${missing.length ? 'disabled' : ''}>첫 주간표 만들기</button>`;
  return `<div class="basic-picker">${groups}
    <div class="setup-actions ${state.onboarded ? 'with-tabs' : ''}">
      <div class="basic-counts" role="status">${counts}</div>${done}
    </div></div>`;
}
function registerHtml() {
  const tabs = [['basic', '기본템'], ['photo', '사진'], ['link', '링크·캡처']];
  let body = '';
  if (ui.regTab === 'basic') {
    body = basicPickerHtml();
  } else if (ui.regTab === 'photo') {
    body = `<form id="photo-form">
      <button type="button" class="upload-box" data-action="pick-photo"><strong>＋ 사진 선택</strong></button>
      <input type="file" id="photo-input" accept="image/*" multiple hidden>
      <div id="photo-rows"></div>
      <button class="btn btn-primary" type="submit" id="photo-save" hidden></button>
    </form>`;
  } else {
    body = `<form id="link-form">
        <div class="field"><label for="product-link">판매 링크 (선택)</label><input type="url" id="product-link" name="link" placeholder="https://…"></div>
        <div class="capture-row">
          <button type="button" class="upload-box" data-action="pick-capture">＋ 상품 캡처 (선택)</button>
          <input type="file" id="capture-input" accept="image/*" hidden>
          <img alt="상품 캡처" id="capture-preview" hidden>
          <button type="button" class="text-action" data-action="clear-capture" hidden>삭제</button>
        </div>
        <div class="field"><label for="product-name">상품명</label><input type="text" id="product-name" name="name" required placeholder="검은 슬랙스"></div>
        <div class="field-pair">
          <div class="field"><label for="product-category">카테고리</label><select id="product-category" name="category">${categoryOptions()}</select></div>
          <div class="field"><label for="product-color">색상</label><input type="text" id="product-color" name="colorName" placeholder="블랙"></div>
        </div>
        <div class="field"><label>상태</label>
          <div class="radio-row" id="link-status">
            ${[['owned', '이미 받았어요'], ['shipping', '배송 중이에요'], ['refundable', '환불 고민 중이에요']].map(([v, l], i) =>
              `<button type="button" class="chip ${i === 0 ? 'on' : ''}" data-action="link-status" data-v="${v}">${l}</button>`).join('')}
          </div></div>
        <div class="field" id="arrival-field" hidden><label>도착 예정일</label><input type="date" name="arrival" value="${addDays(todayIso(), 2)}"></div>
        <div class="field" id="refund-field" hidden><label>받은 날</label><input type="date" name="received" value="${todayIso()}"></div>
        <button class="btn btn-primary" style="width:100%" type="submit">옷장에 등록하기</button>
      </form>`;
  }
  return `<p class="eyebrow">Add item</p><h1>옷 등록</h1>
    <div class="view-tabs reg-tabs">${tabs.map(([id, l]) => `<button data-action="reg-tab" aria-pressed="${ui.regTab === id}" data-t="${id}" class="${ui.regTab === id ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div style="margin-top:18px">${body}</div>`;
}

/* ----- 쇼핑 ----- */
function productCard(p, need) {
  return `<div class="card product-card">
    <div class="thumb">${thumbHtml(p)}</div>
    <div style="margin-top:8px"><span class="badge demo">데모 상품</span><span class="badge ${p.source === 'affiliate' ? 'aff' : ''}">${p.source === 'own' ? '자체 상품' : '제휴 상품 · 수수료 수령'}</span></div>
    <div class="nm">${esc(p.name)}</div>
    <div class="meta">${catLabel(p.category)} · ${esc(p.colorName)} · ${esc(p.fit)}${fitMatches(p.fit) ? ' <span class="badge ok">선호 핏</span>' : ''}</div>
    ${need?.combos ? `<div class="combo">하루 조합 후보 최대 ${need.combos}개</div>` : ''}
    <div class="price">${won(p.price)} <span class="small">데모 가격</span></div>
    <div style="display:flex;gap:6px;margin-top:8px">
      <button class="btn ${need ? 'btn-primary' : 'btn-ghost'} btn-sm" style="flex:1" data-action="buy" data-id="${p.id}">데모 구매</button>
      <button class="btn btn-ghost btn-sm" data-action="wish" data-id="${p.id}" aria-label="찜하기">${state.wishlist.includes(p.id) ? '♥ 찜함' : '♡ 찜'}</button>
    </div>
  </div>`;
}
function shopHtml() {
  const { recs, needs, dontBuy } = recommendedProducts();
  return `
    <p class="eyebrow">Shop</p><h1>상점</h1>
    <h2>한 주 코디 점검 <span class="small">${weekRange(weekDates(ui.weekOffset))}</span></h2>
    ${needs.length ? `${needs.map((n) => `<p class="reason"><strong>${esc(n.label)} ${n.laundry ? '세탁 중' : '부족'}</strong> · ${n.dates.map((d) => fmtDate(d)).join(', ')}</p>`).join('')}
      <div class="chips">
        ${needs.some((n) => n.laundry) ? '<button class="chip" data-action="tab" data-tab="closet">세탁 바구니</button>' : ''}
        <button class="chip" data-action="laundry-settings">빨래·반복 설정</button>
        <button class="chip" data-action="tab" data-tab="register">옷 등록</button>
      </div>` : '<p class="muted">선택한 주에 남은 일정 중 코디가 비어 있는 날이 없어요.</p>'}
    <p class="small" style="margin-top:16px">데모 상품 · 데모 가격 · 실제 결제 없음</p>
    ${dontBuy.map((d) => `<p class="reason" style="margin-top:10px;border-color:var(--warn)"><strong>이미 ${d.count}벌 보유 중</strong> · ${esc(d.colorName)} ${catLabel(d.category)}</p>`).join('')}
    ${recs.length ? `<h2>내 옷장에 맞는 추천</h2><div class="grid">${recs.map((r) => productCard(r.product, r.need)).join('')}</div>` : ''}
    ${state.wishlist.length ? `<h2>위시리스트</h2>
      ${needs.some((n) => state.wishlist.some((id) => { const p = SHOP_PRODUCTS.find((x) => x.id === id); return p && p.category === n.cat; }))
        ? '<p class="reason">부족한 종류의 옷이 위시리스트에 있어요.</p>' : ''}
      <div class="grid">${state.wishlist.map((id) => SHOP_PRODUCTS.find((x) => x.id === id)).filter(Boolean).map((p) => productCard(p, null)).join('')}</div>` : ''}
    <h2>데모 상품</h2>
    <div class="catalog-filters">
      <select id="shop-cat" aria-label="데모 상품 종류">${categoryFilter(ui.shopCat)}</select>
      <select id="shop-sort" aria-label="데모 상품 정렬">${filterOptions([['rec', '추천순'], ['low', '낮은 가격순'], ['high', '높은 가격순']], ui.shopSort)}</select>
    </div>
    <div class="grid">${SHOP_PRODUCTS.filter((p) => ui.shopCat === 'all' || p.category === ui.shopCat)
      .slice().sort((a, b) => ui.shopSort === 'low' ? a.price - b.price : ui.shopSort === 'high' ? b.price - a.price : 0)
      .map((p) => productCard(p, null)).join('') || '<p class="muted">이 카테고리 상품이 아직 없어요.</p>'}</div>
  `;
}

/* ----- 마이 ----- */
function myHtml() {
  if (ui.tripId) return tripHtml();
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
    <h2 id="laundry-settings">빨래·반복 설정</h2>
    <div class="field"><label>빨래 요일</label>
      <div class="laundry-days">${[1, 2, 3, 4, 5, 6, 0].map((i) => `<button aria-label="${DOW[i]}요일" aria-pressed="${s.laundryDays.includes(i)}" data-action="laundry-day" data-d="${i}">${DOW[i]}</button>`).join('')}</div></div>
    <div class="field"><label>빨래 전 같은 옷 반복 한도</label>
      <div class="chips">${[1, 2, 3].map((n) => `<button class="chip ${s.repeatLimit === n ? 'on' : ''}" data-action="repeat" aria-pressed="${s.repeatLimit === n}" data-n="${n}">${n}회까지</button>`).join('')}</div></div>
    <div class="field"><label>중요한 날 룩 재사용 간격</label>
      <div class="chips">${[[0, '제한 없음'], [7, '7일'], [14, '14일'], [30, '30일']].map(([n, l]) => `<button class="chip ${s.importantGapDays === n ? 'on' : ''}" data-action="important-gap" aria-pressed="${s.importantGapDays === n}" data-n="${n}">${l}</button>`).join('')}</div>
    </div>
    <div class="field"><label>수동 기온 (날씨를 못 받아올 때)</label>
      <div class="chips">${[-5, 0, 5, 10, 15, 20, 25].map((t) => `<button class="chip ${s.manualTemp === t ? 'on' : ''}" data-action="manual-temp" data-t="${t}">${t}°</button>`).join('')}</div></div>
    <h2>착장 모델</h2>
    <div class="chips">${[['ai', '기본 AI 모델'], ['full', '내 전신 사진'], ['face', '내 얼굴 합성']].map(([v, l]) =>
      `<button class="chip ${s.model === v ? 'on' : ''}" data-action="model" data-v="${v}">${l}</button>`).join('')}</div>
    ${s.model !== 'ai' ? `
      <p class="muted">사진 합성 미연결 · 기기 내 저장</p>
      ${s.modelPhoto ? `<div class="photo-preview"><img src="${s.modelPhoto}" alt="등록한 사진"></div>
        <p style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-action="model-photo-delete">사진 삭제</button></p>`
      : `<div class="field"><button class="upload-box" data-action="pick-model-photo"><strong>${s.model === 'full' ? '전신 사진' : '얼굴 사진'} 등록하기</strong><span class="small">별도 동의 후 이 기기에 저장돼요</span></button>
        <input type="file" id="model-photo-input" accept="image/*" hidden></div>`}
    ` : '<p class="muted">AI 생성 데모 착장</p>'}
    ${tasteProfileHtml()}
    ${dressCodeSectionHtml()}
    ${packingSectionHtml()}
    <h2>룩북</h2>
    ${state.lookbook.length ? state.lookbook.slice().reverse().map((l) => `
      <div class="list-row"><span>${fmtDate(l.date)} · ${esc(occasionById(l.occasion).label)}
      <span class="sub">${l.itemIds.map((id) => { const i = itemById(id); return i ? esc(displayName(i)) : ''; }).filter(Boolean).join(' + ')}</span></span></div>`).join('')
    : '<p class="muted">확정한 착장이 여기 쌓여요.</p>'}
    <h2>내 정보</h2>
    <div class="field"><label>상의 사이즈</label>
      <div class="chips">${['S', 'M', 'L', 'XL', 'XXL'].map((v) => `<button class="chip ${s.sizeTop === v ? 'on' : ''}" data-action="size-top" data-v="${v}">${v}</button>`).join('')}</div></div>
    <div class="field"><label>하의 사이즈</label>
      <div class="chips">${['28', '30', '32', '34', '36'].map((v) => `<button class="chip ${s.sizeBottom === v ? 'on' : ''}" data-action="size-bottom" data-v="${v}">${v}</button>`).join('')}</div></div>
    <div class="field"><label>핏 선호</label>
      <div class="chips">${['슬림핏', '레귤러핏', '세미오버핏', '오버핏', '와이드핏'].map((v) => `<button class="chip ${s.fitPref === v ? 'on' : ''}" data-action="fit-pref" data-v="${v}">${v}</button>`).join('')}</div></div>
    <h2>알림 설정</h2>
    <button class="list-row" data-action="notify" data-k="notifyMorning"><span>아침 오늘 코디 알림<span class="sub">설정한 시간에 오늘 입을 코디를 알려줘요</span></span><span class="switch ${s.notifyMorning ? 'on' : ''}"></span></button>
    <div class="field"><label>아침 알림 시간</label><input type="time" id="notify-time" value="${esc(s.notifyTime)}"></div>
    <button class="list-row" data-action="notify" data-k="notifyWeek"><span>일요일 주간표 알림<span class="sub">일요일 저녁 8시에 다음 주 계획을 알려줘요</span></span><span class="switch ${s.notifyWeek ? 'on' : ''}"></span></button>
    ${notifyPermissionHtml()}
    <details class="fold fold-section"><summary>도움말</summary>
    <details class="faq"><summary>중요한 날은 어떻게 정해지나요?</summary><p>면접·데이트·상견례·소개팅과 크리스마스·설날·추석 같은 공휴일은 중요한 날 후보로 먼저 고정해요. 캘린더에서 날짜를 눌러 해제할 수 있어요.</p></details>
    <details class="faq"><summary>착장 이미지는 내 옷인가요?</summary><p>지금은 일정 유형에 맞는 AI 생성 데모 착장이에요. 실제 생성 API를 연결하면 내 옷 기준으로 교체됩니다.</p></details>
    <details class="faq"><summary>배송 중인 옷은 코디에 들어가나요?</summary><p>도착 예정일 이후 코디에만 포함돼요. 환불 가능 기간인 옷은 태그 주의 표시가 붙어요.</p></details>
    <details class="faq"><summary>내 데이터는 어디에 저장되나요?</summary><p>이 기기의 브라우저에만 저장돼요. 마이에서 JSON으로 백업할 수 있어요.</p></details>
    </details>
    <details class="fold fold-section"><summary>데이터</summary>
    <button class="list-row" data-action="export-data"><span>데이터 내보내기<span class="sub">JSON 파일로 백업</span></span><span>→</span></button>
    <button class="list-row" data-action="reset-data"><span>전체 초기화<span class="sub">옷장·계획·사진을 모두 지워요</span></span><span>→</span></button>
    </details>
    <p class="small" style="margin-top:18px">착장 이미지에는 "AI 생성" 라벨이 표시됩니다. 제휴 상품에는 수수료 수령 표시가 붙어요. 사진과 옷장 데이터는 이 기기에만 저장됩니다.</p>
  `;
}

/* ----- 온보딩 ----- */
function onboardingSchedule() {
  const text = ui.onboardText.trim();
  const map = ScheduleParser.weekEntries(text, weekDates());
  if (text && !Object.keys(map).length && !/요일|주말|평일|크리스마스|내일|\d+\s*(월|\/)/.test(text)) {
    map[todayIso()] = { text, specific: text };
  }
  return map;
}
function onboardingRowsHtml() {
  const map = onboardingSchedule();
  return weekDates().map((date) => {
    const entry = map[date];
    const parsed = ScheduleParser.parseDay(entry?.text, date, entry?.specific);
    const occ = ui.onboardDays[date] || parsed.occasion;
    if (ui.onboardDays[date]) parsed.important = parsed.activities.some((a) => ACTIVITY_RULES[a]?.important);
    const day = describeDay(date, { occasion: occ, parsed });
    const detail = parsed.activities.filter(a => a !== 'meeting' || day.occasion !== 'interview')
      .map(a => ACTIVITY_RULES[a].label)[0] || day.holiday?.name;
    return `<label class="onboard-day">
      <span class="setup-date"><b class="${date === todayIso() ? 'today' : ''}">${DOW[day.dow]}</b>${shortDate(date)}</span>
      <span class="small">${day.important ? '<span class="pin">● 중요</span> ' : ''}${esc(detail || day.person || '')}</span>
      <select data-onboard-day="${date}" aria-label="${fmtDate(date)} 일정 종류">
        ${OCCASIONS.map((o) => `<option value="${o.id}" ${day.occasion === o.id ? 'selected' : ''}>${o.label}</option>`).join('')}
      </select>
    </label>`;
  }).join('');
}
function onboardHtml() {
  const clothes = ui.onboardStep === 1;
  return `<header class="topbar"><div class="logo"><img src="icons/icon.svg" alt="" width="25" height="25">주간 코디</div>
      <span class="eyebrow">${clothes ? '옷 등록 · 02' : '일정 · 01'} / 02</span></header>
    <main class="onboard">
      <div class="progress"><i class="on"></i><i class="${clothes ? 'on' : ''}"></i></div>
      ${clothes ? `<div class="cal-head"><h1>자주 입는 옷</h1>
        <button class="text-action" data-action="onboard-back">← 일정 수정</button></div>
        ${basicPickerHtml()}` :
      `<h1>이번 주, 어떤 일정이 있나요?</h1>
        <textarea id="onboard-text" aria-label="이번 주 일정" placeholder="${WEEK_EXAMPLE}" rows="3">${esc(ui.onboardText)}</textarea>
        <div id="onboard-days">${onboardingRowsHtml()}</div>
        <div class="setup-actions"><button class="btn btn-primary" data-action="onboard-next">옷 등록으로</button></div>`}
    </main>`;
}
function finishOnboarding(regTab) {
  for (const [date, entry] of Object.entries(onboardingSchedule())) applyDayText(date, entry.text, entry.specific);
  for (const [date, occ] of Object.entries(ui.onboardDays)) changeOccasion(date, occ);
  state.onboarded = true;
  ui.addedBasics.clear();
  ui.tab = regTab ? 'register' : 'calendar';
  ui.regTab = regTab || 'basic';
  generateWeek(); render(); window.scrollTo(0, 0);
}

/* ----- 바텀시트 ----- */
let sheetOpener;
function openSheet(html) {
  if (!$('.sheet')) sheetOpener = document.activeElement;
  $('#app').inert = true;
  $('#sheet-root').innerHTML = `<div class="sheet-backdrop" data-action="close-sheet"><div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div><button class="sheet-close" data-action="close-sheet" aria-label="닫기">✕</button>${html}</div></div>`;
  $('.sheet').setAttribute('aria-label', $('.sheet h3')?.textContent || '상세');
  $('.sheet-close').focus({ preventScroll: true });
}
function closeSheet() {
  $('#sheet-root').replaceChildren();
  $('#app').inert = false;
  sheetOpener?.focus({ preventScroll: true });
  sheetOpener = null;
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('.sheet')) closeSheet();
});
function itemSheet(id) {
  const i = itemById(id); if (!i) return;
  const inPlan = ui.tab === 'calendar' && state.plan[ui.selDate] && !state.plan[ui.selDate].confirmed && state.plan[ui.selDate].itemIds.includes(id);
  openSheet(`
    <div class="item-preview"><span class="mini-thumb">${thumbHtml(i)}</span>
      <div><h3>${esc(i.name)} ${demoBadge(i)}</h3>
      <p class="muted">${esc([catLabel(i.category), i.colorName, i.fit, i.material].filter(Boolean).join(' · '))}</p></div>
    </div>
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
      <div class="field"><label>사이즈 (선택)</label><input type="text" name="size" value="${esc(i.size || '')}" placeholder="예: L, 32"></div>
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
      <div class="kv"><span>데모 가격</span><span>${won(p.price)}</span></div>
      <div class="kv"><span>결제</span><span>실제 결제가 일어나지 않아요</span></div>
      <div class="kv"><span>도착 예정</span><span>${fmtDate(arrival)}</span></div>
      <div class="kv"><span>환불 마감</span><span>${fmtDate(addDays(arrival, 7))} (수령 후 7일)</span></div>
    </div>
    <div class="kv"><span>옷장</span><span>데모 상품 · 배송 중 등록</span></div>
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
  state.items.push(item);
  return item;
}
function replanKeepingConfirmed() { generateWeek(); render(); }
function saveRegistration(count, filter = 'all') {
  const previousPlan = state.plan;
  if (!generateWeek()) {
    state.plan = previousPlan;
    state.items.splice(-count);
    return false;
  }
  ui.closetFilter = filter;
  ui.closetQuery = '';
  ui.closetCat = 'all';
  ui.addedBasics.clear();
  ui.tab = 'closet';
  render(); window.scrollTo(0, 0);
  return true;
}

// 사진 데이터는 복사하지 않고 확정으로 바뀌는 값만 보관한다.
function confirmationSnapshot() {
  const date = ui.selDate;
  const previous = {
    plan: { ...state.plan, [date]: { ...state.plan[date] } },
    items: state.items.map(i => ({ ...i })),
    lookbook: state.lookbook.slice(),
    taste: JSON.parse(JSON.stringify(state.taste))
  };
  const { lastReplan, pendingSwap } = ui;
  return () => {
    Object.assign(state, previous);
    Object.assign(ui, { lastReplan, pendingSwap });
  };
}

const actions = {
  'tab': (el) => {
    if (ui.tab === el.dataset.tab) { window.scrollTo(0, 0); return; }
    ui.addedBasics.clear();
    $('#toast-root').replaceChildren();
    ui.tab = el.dataset.tab;
    if (ui.tab === 'register') ui.regTab = 'basic';
    render(); window.scrollTo(0, 0);
  },
  'view': (el) => { ui.view = el.dataset.view; render(); },
  'week-sheet': weekSheet,
  'open-day': (el) => {
    closeSheet(); ui.selDate = el.dataset.date; ui.calMode = 'week';
    render(); window.scrollTo(0, 0);
  },
  'edit-week': () => {
    closeSheet();
    $('#week-options').open = true;
    $('#week-text').focus({ preventScroll: true });
    $('#week-text-form').scrollIntoView({ block: 'center' });
  },
  'sel-day': (el) => { ui.selDate = el.dataset.date; render(); },
  'week-nav': (el) => {
    const d = Number(el.dataset.d);
    ui.weekOffset = d === 0 ? 0 : ui.weekOffset + d;
    const dates = weekDates(ui.weekOffset);
    ui.selDate = dates.includes(todayIso()) ? todayIso() : dates[0];
    ensureWeek(); render();
  },
  'cal-nav': (el) => {
    const d = Number(el.dataset.d);
    ui.calMonthOffset = d === 0 ? 0 : ui.calMonthOffset + d;
    const now = new Date();
    ui.selDate = ui.calMonthOffset === 0 ? todayIso() : iso(new Date(now.getFullYear(), now.getMonth() + ui.calMonthOffset, 1));
    ui.weekOffset = weekOffsetOf(ui.selDate);
    ensureWeek(); render();
  },
  'cal-day': (el) => {
    ui.selDate = el.dataset.date;
    ui.weekOffset = weekOffsetOf(ui.selDate);
    ensureWeek(); render();
  },
  'cal-mode': (el) => {
    ui.calMode = el.dataset.mode;
    // 모드를 바꿔도 선택 날짜를 유지하고, 그 날짜가 보이는 주/달로 맞춘다
    if (ui.calMode === 'week') {
      ui.weekOffset = weekOffsetOf(ui.selDate);
      ensureWeek();
    } else {
      const sel = new Date(ui.selDate + 'T00:00:00'); const now = new Date(todayIso() + 'T00:00:00');
      ui.calMonthOffset = (sel.getFullYear() - now.getFullYear()) * 12 + (sel.getMonth() - now.getMonth());
    }
    render();
  },
  'edit-item': (el) => editItemSheet(el.dataset.id),
  'delete-item-ask': (el) => deleteItemSheet(el.dataset.id),
  'see-outfit': () => {
    if (ui.calMode === 'week') window.scrollTo(0, 0);
    else $('.cal-detail').scrollIntoView();
  },
  'edit-schedule': () => { showEditor(); $('#day-text-form textarea')?.focus({ preventScroll: true }); },
  'laundry-settings': () => { ui.tab = 'my'; ui.tripId = null; render(); $('#laundry-settings').scrollIntoView(); },
  'prioritize-day': () => {
    state.days[ui.selDate] = { ...state.days[ui.selDate], pinned: true, dismissImportant: false };
    syncImportantTag(ui.selDate);
    replanKeepingConfirmed();
  },
  'toggle-important': () => {
    const date = ui.selDate;
    const pinned = !dayInfo(date).important;
    const day = state.days[date] ||= {};
    day.pinned = pinned;
    day.dismissImportant = !pinned;
    syncImportantTag(date);
    finishEdit();
  },
  'set-occasion': (el) => {
    changeOccasion(ui.selDate, el.dataset.occ);
    finishEdit();
  },
  'confirm-day': () => {
    const plan = state.plan[ui.selDate]; if (!plan || !plan.itemIds.length) return;
    if (plan.confirmed) return;
    const items = plan.itemIds.map(itemById).filter(Boolean);
    if (items.length !== plan.itemIds.length || items.some((i) => !availableOn(i, ui.selDate))) {
      replanKeepingConfirmed(); toast('입을 수 있는 옷이 바뀌었어요'); return;
    }
    const rollback = confirmationSnapshot();
    plan.confirmed = true;
    ui.pendingSwap = null;
    for (const item of items) {
      item.wearCount = (item.wearCount || 0) + 1;
      if (!item.lastWorn || item.lastWorn < ui.selDate) item.lastWorn = ui.selDate;
    }
    const day = dayInfo(ui.selDate);
    state.lookbook.push({ date: day.date, occasion: day.occasion, person: day.person, itemIds: plan.itemIds.slice() });
    updateTaste(items, 1, 'confirm');
    if (!generateWeek({ afterConfirm: true })) { rollback(); return; }
    render();
    toast(items.some((i) => i.status === 'refundable')
      ? '확정 완료 · 환불 태그 주의' : `확정 완료 · ${changeLabel(ui.lastReplan)}`);
  },
  'undo-confirm': () => {
    const plan = state.plan[ui.selDate];
    if (!plan?.confirmed) return;
    const rollback = confirmationSnapshot();
    const index = state.lookbook.map((l) => l.date).lastIndexOf(ui.selDate);
    if (index >= 0) {
      const [record] = state.lookbook.splice(index, 1);
      const items = record.itemIds.map(itemById).filter(Boolean);
      for (const item of items) {
        item.wearCount = Math.max(0, (item.wearCount || 0) - 1);
        if (item.lastWorn === ui.selDate) {
          item.lastWorn = state.lookbook.filter((l) => l.itemIds.includes(item.id)).map((l) => l.date).sort().pop() || null;
        }
      }
      updateTaste(items, -1, 'confirm-undo');
    }
    plan.confirmed = false;
    ui.lastReplan = null;
    if (!save()) { rollback(); return; }
    ensureWeek(); render(); toast('확정을 취소했어요');
  },
  'swap-day': () => {
    const plan = state.plan[ui.selDate];
    if (!plan?.itemIds.length || plan.confirmed) return;
    const oldIds = plan.itemIds.slice();
    if (!replaceOutfit(ui.selDate)) { toast('가능한 다른 코디가 없어요'); return; }
    learnFrom(oldIds.map(itemById).filter(Boolean), -0.6, 'swap-all');
    ui.pendingSwap = { date: ui.selDate, oldIds, type: 'swap-all' };
    render(); toast('코디를 바꿨어요');
  },
  'item-sheet': (el) => itemSheet(el.dataset.id),
  'close-sheet': () => closeSheet(),
  'swap-item': (el) => {
    const plan = state.plan[ui.selDate]; const old = itemById(el.dataset.id);
    if (!old || !plan || plan.confirmed) return;
    const alts = eligibleItems(ui.selDate, otherUsage(ui.selDate))
      .filter((i) => i.category === old.category && !plan.itemIds.includes(i.id));
    if (!alts.length) { toast('교체할 다른 옷이 없어요'); return; }
    const occ = occasionById(dayInfo(ui.selDate).occasion);
    alts.sort((a, b) => Math.abs(a.formality - occ.formality) - Math.abs(b.formality - occ.formality));
    learnFrom([old], -0.5, 'swap-item'); learnFrom([alts[0]], 0.5, 'swap-item');
    ui.pendingSwap = { date: ui.selDate, oldIds: [old.id], type: 'swap-item' };
    ui.lastReplan = null;
    plan.itemIds = plan.itemIds.map((id) => (id === old.id ? alts[0].id : id));
    plan.reason = outfitReason(dayInfo(ui.selDate), plan.itemIds.map(itemById), weatherOf(ui.selDate));
    delete plan.rating; save(); closeSheet(); render();
    toast(`${old.name} → ${alts[0].name}(으)로 교체했어요`);
  },
  'exclude-item': (el) => {
    learnFrom([itemById(el.dataset.id)].filter(Boolean), -0.8, 'exclude');
    state.weekExclusions ||= {};
    (state.weekExclusions[mondayOf(ui.selDate)] ||= []).push(el.dataset.id);
    closeSheet(); replanKeepingConfirmed(); toast('이 주의 미확정 코디에서 뺐어요');
  },
  'clear-exclusions': () => {
    delete state.weekExclusions[mondayOf(ui.selDate)];
    replanKeepingConfirmed();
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
  'closet-reset': () => { ui.closetFilter = 'all'; ui.closetCat = 'all'; ui.closetQuery = ''; render(); },
  'wish': (el) => {
    const id = el.dataset.id;
    state.wishlist = state.wishlist.includes(id) ? state.wishlist.filter((x) => x !== id) : state.wishlist.concat(id);
    save(); render(); toast(state.wishlist.includes(id) ? '위시리스트에 담았어요' : '위시리스트에서 뺐어요');
  },
  'size-top': (el) => { state.settings.sizeTop = el.dataset.v; save(); render(); },
  'size-bottom': (el) => { state.settings.sizeBottom = el.dataset.v; save(); render(); },
  'fit-pref': (el) => { state.settings.fitPref = el.dataset.v; save(); render(); },
  'notify': (el) => { const k = el.dataset.k; state.settings[k] = !state.settings[k]; save(); render(); },
  'reg-tab': (el) => { if (ui.regTab !== el.dataset.t) { ui.regTab = el.dataset.t; render(); } },
  'add-basic': (el) => {
    const b = BASIC_ITEMS[Number(el.dataset.idx)];
    const oldItems = state.items.slice(), oldPlan = state.plan;
    const oldSelection = new Set(ui.addedBasics);
    const existing = state.items.find((i) => i.name === b.name && i.category === b.category);
    if (existing) {
      if (!ui.addedBasics.delete(existing.id)) return;
      state.items = state.items.filter((i) => i.id !== existing.id);
    } else {
      ui.addedBasics.add(addItem(b).id);
    }
    if (!(state.onboarded ? generateWeek() : save())) {
      state.items = oldItems;
      state.plan = oldPlan;
      ui.addedBasics = oldSelection;
    }
    render();
    $(`[data-idx="${el.dataset.idx}"]`)?.focus({ preventScroll: true });
  },
  'pick-photo': () => { const inp = $('#photo-input'); if (inp) inp.click(); },
  'remove-photo': (el) => {
    el.closest('[data-photo-row]').remove();
    updatePhotoCount();
  },
  'pick-capture': () => $('#capture-input').click(),
  'clear-capture': (el) => {
    $('#capture-input').value = '';
    $('#capture-preview').removeAttribute('src');
    $('#capture-preview').hidden = el.hidden = true;
  },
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
    if (!saveRegistration(1, 'shipping')) return;
    closeSheet();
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
  'onboard-next': () => { ui.onboardStep = 1; render(); window.scrollTo(0, 0); },
  'onboard-back': () => { ui.onboardStep = 0; render(); window.scrollTo(0, 0); },
  'onboard-finish': () => finishOnboarding(),
  'onboard-register': () => finishOnboarding('photo')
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
    img.onerror = () => { URL.revokeObjectURL(img.src); resolve(null); };
    img.src = URL.createObjectURL(file);
  });
}
function categoryOptions() {
  return CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('');
}
function categoryForName(name) {
  const rules = [
    ['shoes', /스니커즈|운동화|러닝화|구두|로퍼|부츠|슈즈|샌들|신발/],
    ['outer', /아우터|코트|재킷|자켓|패딩|점퍼|블레이저|바람막이/],
    ['bottom', /팬츠|슬랙스|바지|데님|스커트|치마|진$/],
    ['bag', /가방|백팩|토트백|크로스백/],
    ['hat', /모자|볼캡|비니/]
  ];
  return rules.find(([, pattern]) => pattern.test(name))?.[0] || 'top';
}
function updatePhotoCount() {
  const count = document.querySelectorAll('[data-photo-row]').length;
  $('#photo-save').hidden = !count;
  $('#photo-save').textContent = `${count}벌 등록하기`;
}
document.addEventListener('input', (e) => {
  if (e.target.matches('[data-photo-name], #product-name')) {
    const select = $('select', e.target.closest('[data-photo-row], #link-form'));
    if (!select.dataset.manual) select.value = categoryForName(e.target.value);
  }
  if (e.target.id === 'onboard-text') {
    const before = onboardingSchedule();
    ui.onboardText = e.target.value;
    const after = onboardingSchedule();
    for (const date of Object.keys(ui.onboardDays)) {
      if (before[date]?.text !== after[date]?.text) delete ui.onboardDays[date];
    }
    $('#onboard-days').innerHTML = onboardingRowsHtml();
  }
  if (e.target.id === 'closet-search' && !e.isComposing) {
    ui.closetQuery = e.target.value;
    refreshCloset();
  }
});
document.addEventListener('change', async (e) => {
  if (e.target.id === 'shop-cat' || e.target.id === 'shop-sort') {
    if (e.target.id === 'shop-cat') ui.shopCat = e.target.value;
    else ui.shopSort = e.target.value;
    render();
    $('#' + e.target.id).focus({ preventScroll: true });
  }
  if (e.target.id === 'closet-cat' || e.target.id === 'closet-filter') {
    if (e.target.id === 'closet-cat') ui.closetCat = e.target.value;
    else ui.closetFilter = e.target.value;
    refreshCloset();
  }
  if (e.target.dataset.onboardDay) {
    ui.onboardDays[e.target.dataset.onboardDay] = e.target.value;
    $('#onboard-days').innerHTML = onboardingRowsHtml();
  }
  if (e.target.matches('[data-photo-cat], #product-category')) e.target.dataset.manual = 'true';
  if (e.target.id === 'photo-input') {
    const files = Array.from(e.target.files);
    const pick = $('[data-action="pick-photo"]'), saveButton = $('#photo-save');
    e.target.value = '';
    pick.disabled = saveButton.disabled = true;
    for (const file of files) {
      const src = await readPhoto(file, 800);
      if (!e.target.isConnected) return;
      if (!src) { toast('읽을 수 없는 사진이 있어요'); continue; }
      $('#photo-rows').insertAdjacentHTML('beforeend', `<div class="photo-row field" data-photo-row>
        <img src="${src}" alt="선택한 옷">
        <div><input type="text" placeholder="검은 니트" aria-label="옷 이름" data-photo-name>
          <select aria-label="카테고리" data-photo-cat>${categoryOptions()}</select></div>
        <button type="button" aria-label="사진 제거" data-action="remove-photo">×</button>
      </div>`);
      updatePhotoCount();
    }
    pick.disabled = saveButton.disabled = false;
  }
  if (e.target.id === 'capture-input' && e.target.files[0]) {
    const form = e.target.form;
    const saveButton = $('button[type=submit]', form);
    e.target.disabled = saveButton.disabled = $('[data-action="clear-capture"]').disabled = true;
    const src = await readPhoto(e.target.files[0], 800);
    if (!form.isConnected) return;
    e.target.disabled = saveButton.disabled = $('[data-action="clear-capture"]').disabled = false;
    if (!src) { toast('캡처를 읽을 수 없어요'); return; }
    $('#capture-preview').src = src;
    $('#capture-preview').hidden = $('[data-action="clear-capture"]').hidden = false;
  }
  if (e.target.id === 'model-photo-input') {
    const file = (e.target.files || [])[0]; if (!file) return;
    const photo = await readPhoto(file, 800);
    if (!photo || !state.settings.modelConsent) { toast('사진을 등록하지 못했어요'); return; }
    state.settings.modelPhoto = photo;
    if (!save()) { state.settings.modelPhoto = null; return; }
    render(); toast('사진 저장 완료 · 합성 미연결');
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'edit-item-form') {
    e.preventDefault();
    const i = itemById(e.target.dataset.id); if (!i) return;
    const fd = new FormData(e.target);
    i.name = fd.get('name'); i.category = fd.get('category');
    const nextColor = fd.get('colorName').trim();
    if (nextColor !== i.colorName) i.color = colorValue(nextColor);
    i.colorName = nextColor;
    i.fit = fd.get('fit'); i.material = fd.get('material'); i.size = fd.get('size') || '';
    i.formality = Number(fd.get('formality')); i.warmth = Number(fd.get('warmth')); i.status = fd.get('status');
    save(); closeSheet(); generateWeek(); render(); toast('옷 정보를 저장했어요');
    return;
  }
  if (e.target.id === 'photo-form') {
    e.preventDefault();
    const rows = [...e.target.querySelectorAll('[data-photo-row]')];
    if (!rows.length || $('#photo-save').disabled) return;
    for (const row of rows) {
      const category = $('[data-photo-cat]', row).value;
      const name = $('[data-photo-name]', row).value.trim() || catLabel(category);
      addItem({ name, category, colorName: '사진', color: '#ccc', image: $('img', row).src });
    }
    if (saveRegistration(rows.length)) toast(`${rows.length}벌 등록 완료`);
    return;
  }
  if (e.target.id !== 'link-form') return;
  e.preventDefault();
  if ($('button[type=submit]', e.target).disabled) return;
  const fd = new FormData(e.target);
  if (!fd.get('name').trim()) { $('#product-name').focus(); return; }
  const status = e.target.dataset.status || 'owned';
  const arrival = fd.get('arrival') || addDays(todayIso(), 2);
  const received = fd.get('received') || todayIso();
  addItem({
    name: fd.get('name').trim(), category: fd.get('category'), colorName: fd.get('colorName').trim() || '미지정',
    color: colorValue(fd.get('colorName').trim()),
    image: $('#capture-preview').getAttribute('src'), source: 'external', status,
    availableFrom: status === 'shipping' ? arrival : null,
    refundUntil: status === 'refundable' ? addDays(received, 7) : status === 'shipping' ? addDays(arrival, 7) : null,
    link: fd.get('link') || '', formality: 3
  });
  if (!saveRegistration(1)) return;
  toast(status === 'shipping' ? `배송 중 · ${fmtDate(arrival)} 도착 예정` : '옷장에 등록했어요');
});

/* ============================================================
   2단계: 결정 품질 — 취향 학습 · 평가 · 날씨 급변 · 중복 회피 ·
   여행 패킹 · 드레스코드 · 사이즈/핏 반영 · 아침 알림
   ============================================================ */

/* ----- 취향 학습 -----
   신호: 확정 +1, 좋아요 +1.2, 별로 -1.2, 전체 교체 -0.6, 부분 교체 -0.5/+0.5, 제외 -0.8.
   무응답은 기록하지 않는다 (결측을 0으로 학습 금지).
   속성(색상·핏·소재·격식) 가중합을 코디 순위에 반영한다. */
function learnFrom(items, delta, type, dimMul) {
  updateTaste(items, delta, type, dimMul);
  save();
}
function updateTaste(items, delta, type, dimMul) {
  if (!items.length || !delta) return;
  const w = state.taste.weights;
  const mul = dimMul || {};
  for (const item of items) {
    const add = (dim, key, m) => { if (key) w[dim][key] = (w[dim][key] || 0) + delta * (m != null ? m : 1); };
    add('color', item.colorName, mul.color);
    add('fit', item.fit, mul.fit);
    add('material', item.material, mul.material);
    add('formality', String(item.formality), mul.formality);
  }
  state.taste.log.push({ date: todayIso(), type, delta, itemIds: items.map((i) => i.id) });
  if (state.taste.log.length > 300) state.taste.log = state.taste.log.slice(-300);
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function tasteScore(item) {
  const w = state.taste.weights;
  let s = 0;
  s += clamp((w.color[item.colorName] || 0) * 7, -42, 42);
  s += clamp((w.fit[item.fit] || 0) * 5, -25, 25);
  s += clamp((w.material[item.material] || 0) * 4, -20, 20);
  s += clamp((w.formality[String(item.formality)] || 0) * 3, -15, 15);
  return clamp(s, -55, 55);
}
function topWeights(dim, n) {
  return Object.entries(state.taste.weights[dim])
    .filter(([, v]) => Math.abs(v) >= 0.5)
    .sort((a, b) => b[1] - a[1]).slice(0, n || 4);
}
function tasteProfileHtml() {
  const count = state.taste.log.length;
  const row = (label, dim, suffix) => {
    const tops = topWeights(dim);
    if (!tops.length) return '';
    return `<div class="kv"><span>${label}</span><span>${tops.map(([k, v]) =>
      `${esc(k)}${suffix || ''} ${v > 0 ? '선호' : '기피'}`).join(' · ')}</span></div>`;
  };
  const rows = row('색상', 'color') + row('핏', 'fit') + row('소재', 'material') + row('격식', 'formality', '단계');
  return `<h2>취향 프로필</h2>
    ${count ? `<p class="muted">확정·평가·교체 신호 ${count}개를 학습했어요. 코디 순위에 반영 중이에요.</p>
      <div style="margin-top:8px">${rows || '<p class="muted">아직 뚜렷한 취향이 없어요. 코디를 확정하고 평가할수록 정확해져요.</p>'}</div>
      <p style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-action="taste-reset-ask">학습 초기화</button></p>`
    : '<p class="muted">아직 취향 기록이 없어요.</p>'}`;
}

/* ----- 사이즈·핏 선호 반영 ----- */
const FIT_RELATED = {
  '슬림핏': ['테이퍼드핏', '스트레이트핏'], '레귤러핏': ['스트레이트핏', '테이퍼드핏'],
  '세미오버핏': ['오버핏', '와이드핏'], '오버핏': ['세미오버핏', '와이드핏'], '와이드핏': ['세미오버핏', '오버핏']
};
function fitMatches(fit) {
  const pref = state.settings.fitPref;
  if (!fit || !pref) return false;
  return fit.includes(pref) || pref.includes(fit);
}
function fitSizeScore(item) {
  let s = 0;
  if (fitMatches(item.fit)) s += 12;
  else if ((FIT_RELATED[state.settings.fitPref] || []).includes(item.fit)) s += 5;
  const mySize = item.category === 'top' || item.category === 'outer' ? state.settings.sizeTop
    : item.category === 'bottom' ? state.settings.sizeBottom : '';
  if (item.size && mySize) s += String(item.size).toUpperCase() === String(mySize).toUpperCase() ? 8 : -8;
  return s;
}

/* ----- 코디 평가 · 교체 이유 ----- */
function ratingRowHtml(sel, plan, items) {
  if (!items.length || sel.occasion === 'rest') return '';
  return `<div class="rating-row">
    <span class="small">이 코디 어때요?</span>
    <button class="chip ${plan.rating === 'like' ? 'on' : ''}" data-action="rate" data-v="like">좋아요</button>
    <button class="chip ${plan.rating === 'dislike' ? 'on' : ''}" data-action="rate" data-v="dislike">별로예요</button>
  </div>`;
}
function swapReasonHtml() {
  const p = ui.pendingSwap;
  if (!p || p.date !== ui.selDate) return '';
  return `<div class="swap-reason">
    <span class="small">교체 이유 (선택)</span>
    <div class="chips" style="margin:8px 0 0">
      ${[['color', '색상이 별로'], ['fit', '핏이 별로'], ['weather', '날씨랑 안 맞아'], ['mood', '기분이 안 땡겨'], ['skip', '그냥']]
        .map(([v, l]) => `<button class="chip" data-action="swap-reason" data-v="${v}">${l}</button>`).join('')}
    </div>
  </div>`;
}

/* ----- 일별·주간 일정 편집 ----- */
const WEEK_EXAMPLE = '월~금 출근, 수요일 회식, 금요일 데이트, 주말은 집에서 쉬어';
function tagHtml(tag) {
  const editable = ['person', 'place', 'occasion'].includes(tag.type);
  const label = esc(tag.label), type = esc(tag.type);
  return `<span class="tag-chip">
    ${editable ? `<button data-action="tag-edit" data-type="${type}" aria-label="${label} 수정">${label} <span aria-hidden="true">✎</span></button>` : `<span>${label}</span>`}
    <button data-action="tag-remove" data-type="${type}" aria-label="${label} 태그 제거">×</button>
  </span>`;
}
function scheduleEditorHtml(sel, plan) {
  const tags = sel.parsed?.tags || [];
  const day = `<form id="day-text-form" class="person-form">
      <textarea name="text" rows="2" placeholder="여자친구랑 성수 카페 갔다가 한강 산책" aria-label="이 날 일정 자연어 입력">${esc(sel.text)}</textarea>
      <button class="btn btn-primary btn-sm" type="submit">적용</button>
    </form>
    ${tags.length ? `<div class="chips tags">${tags.map(tagHtml).join('')}</div>` : ''}
    <div id="place-result">${placeCardHtml(sel)}</div>
    ${state.dressCodes.length ? `<div class="chips"><span class="small">드레스코드</span>
      <button class="chip ${!sel.dressCode ? 'on' : ''}" data-action="set-dresscode" data-id="">없음</button>
      ${state.dressCodes.map((d) => `<button class="chip ${sel.dressCode?.id === d.id ? 'on' : ''}" data-action="set-dresscode" data-id="${d.id}">${esc(d.name)}</button>`).join('')}
    </div>` : ''}
    <details class="fold" id="occasion-options">
      <summary>일정 종류 직접 고르기</summary>
      <div class="chips">${OCCASIONS.map((o) => `<button class="chip ${sel.occasion === o.id ? 'on' : ''}" data-action="set-occasion" data-occ="${o.id}">${o.label}${o.important ? ' ●' : ''}</button>`).join('')}</div>
    </details>`;
  return `<section class="day-edit">
    <div class="edit-head">
      <h2 class="section-title">${fmtDate(sel.date)} 일정</h2>
      ${plan.itemIds.length ? '<button class="text-action" data-action="see-outfit">코디 보기 ↑</button>' : ''}
      ${plan.confirmed || sel.occasion === 'rest' || tags.some((t) => t.type === 'important') ? '' :
        `<button data-action="toggle-important" aria-pressed="${sel.important}" class="pin-toggle ${sel.important ? 'pin' : ''}">${sel.important ? '● 중요 해제' : '○ 중요한 날'}</button>`}
    </div>
    ${plan.confirmed ? `<p class="muted">${esc(sel.text || occasionById(sel.occasion).label)}</p>` : day}
    <details class="fold" id="week-options">
      <summary>한 주 일정 한 번에 적기</summary>
      <form id="week-text-form" class="person-form">
        <textarea id="week-text" name="text" rows="3" required aria-label="한 주 일정" placeholder="${WEEK_EXAMPLE}"></textarea>
        <button class="btn btn-primary btn-sm" type="submit">적용</button>
      </form>
    </details>
  </section>`;
}
function showEditor() {
  $('.day-edit').scrollIntoView({ block: 'start' });
}
function finishEdit() {
  generateWeek(); render(); showEditor();
}
// 장소·날씨 응답이 늦어도 작성 중인 원문이나 한글 조합을 건드리지 않는다.
function refreshCalendar() {
  if (!state.onboarded || ui.tab !== 'calendar') return;
  const editor = $('.day-edit');
  if (editor && (editor.contains(document.activeElement) || $('details[open]', editor) ||
      ($('#day-text-form textarea') && $('#day-text-form textarea').value !== dayInfo(ui.selDate).text))) {
    if ($('#place-result')) $('#place-result').innerHTML = placeCardHtml(dayInfo(ui.selDate));
    return;
  }
  const y = editor?.getBoundingClientRect().top;
  render();
  if (y < window.innerHeight / 2) window.scrollBy(0, $('.day-edit').getBoundingClientRect().top - y);
}

/* ----- 날씨 급변 배너 · 비/한파 경고 ----- */
function weatherAlertHtml(sel, plan) {
  const w = weatherOf(sel.date);
  const alert = state.weatherAlerts.find((a) => a.date === sel.date);
  let html = '';
  if (alert && plan && !plan.confirmed && plan.itemIds.length) {
    const change = alert.oldRain !== alert.newRain
      ? (alert.newRain ? '비 예보가 새로 생겼어요' : '비 예보가 사라졌어요')
      : `기온 예보가 ${alert.oldTemp}°에서 ${alert.newTemp}°로 바뀌었어요`;
    html += `<div class="weather-banner">
      <strong>예보가 크게 바뀌었어요</strong>
      <span>${change}. 이 날 코디만 다시 짤까요? 확정된 날은 건드리지 않아요.</span>
      <div style="display:flex;gap:8px;margin-top:8px">
        <button class="btn btn-primary btn-sm" data-action="weather-replan">이 날만 다시 짜기</button>
        <button class="btn btn-ghost btn-sm" data-action="weather-dismiss">그대로 둘게요</button>
      </div>
    </div>`;
  }
  if (plan && plan.itemIds.length && sel.occasion !== 'rest') {
    const items = plan.itemIds.map(itemById).filter(Boolean);
    const leatherShoes = items.some((i) => i.category === 'shoes' && i.material === '가죽');
    if (w.rain) html += `<p class="weather-warn">비 예보예요. 방수 신발과 우산을 챙기세요.${leatherShoes ? ' 지금 코디의 가죽 신발은 비에 약해요.' : ''}</p>`;
    if (w.temp <= 0) html += `<p class="weather-warn">한파예요 (${w.temp}°). 히트텍·목도리로 레이어링하고 코트를 챙기세요.</p>`;
    else if (w.temp >= 30) html += `<p class="weather-warn">폭염이에요 (${w.temp}°). 얇고 통풍 좋은 소재가 좋아요.</p>`;
  }
  return html;
}
function replaceOutfit(date) {
  const plan = state.plan[date];
  if (!plan || plan.confirmed) return false;
  const outfit = pickOutfit(dayInfo(date), {
    usage: otherUsage(date), excludeKey: plan.itemIds.slice().sort().join('+')
  });
  if (!outfit?.itemIds.length) return false;
  ui.lastReplan = null;
  state.plan[date] = { ...outfit, confirmed: false };
  return true;
}
function replanSingleDate(date) {
  toast(replaceOutfit(date) ? '이 날 예보를 반영했어요' : '가능한 다른 코디가 없어요');
  state.weatherAlerts = state.weatherAlerts.filter((a) => a.date !== date);
  save(); render();
}

/* ----- 드레스코드 ----- */
function dressCodeSectionHtml() {
  return `<h2>드레스코드</h2>
    ${state.dressCodes.length ? state.dressCodes.map((d) => `
      <div class="list-row"><span>${esc(d.name)}<span class="sub">격식 ${d.minFormality} 이상${(d.bannedColors || []).length ? ' · ' + d.bannedColors.join('·') + ' 금지' : ''}</span></span>
      <button class="chip" data-action="dresscode-delete" data-id="${d.id}">삭제</button></div>`).join('')
    : ''}
    <p style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-action="dresscode-new">＋ 드레스코드 만들기</button></p>`;
}
function dressCodeSheet() {
  openSheet(`<h3>드레스코드 만들기</h3>
    <form id="dresscode-form">
      <div class="field"><label>이름</label><input type="text" name="name" required placeholder="예: 회사, 거래처 미팅"></div>
      <div class="field"><label>격식 하한 (이 단계 이상만)</label>
        <select name="minFormality">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${n === 3 ? 'selected' : ''}>${n}단계 이상</option>`).join('')}</select></div>
      <div class="field"><label>금지 색상 (쉼표로 구분, 선택)</label><input type="text" name="banned" placeholder="예: 레드, 핑크"></div>
      <button class="btn btn-primary" style="width:100%" type="submit">저장하기</button>
    </form>`);
}

/* ----- 여행 패킹 ----- */
function packingSectionHtml() {
  return `<h2>여행 패킹</h2>
    ${state.trips.length ? state.trips.slice().reverse().map((t) => `
      <button class="list-row" data-action="trip-open" data-id="${t.id}"><span>${esc(t.name)}<span class="sub">${esc(t.destination || '')} · ${fmtDate(t.start)} – ${fmtDate(t.end)} · 짐 ${Object.keys(t.checked || {}).filter((k) => t.checked[k]).length}/${tripItems(t).length} 챙김</span></span><span>→</span></button>`).join('')
    : ''}
    <p style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-action="trip-new">＋ 패킹 만들기</button></p>`;
}
function tripItems(trip) {
  const ids = [];
  Object.values(trip.plan || {}).forEach((list) => list.forEach((id) => { if (!ids.includes(id)) ids.push(id); }));
  return ids.map(itemById).filter(Boolean);
}
function tripSheet() {
  openSheet(`<h3>여행 패킹 만들기</h3>
    <form id="trip-form">
      <div class="field"><label>여행 이름</label><input type="text" name="name" required placeholder="예: 부산 2박 3일"></div>
      <div class="field"><label>목적지</label><input type="text" name="destination" placeholder="예: 부산"></div>
      <div style="display:flex;gap:8px">
        <div class="field" style="flex:1"><label>출발일</label><input type="date" name="start" required value="${addDays(todayIso(), 7)}"></div>
        <div class="field" style="flex:1"><label>돌아오는 날</label><input type="date" name="end" required value="${addDays(todayIso(), 9)}"></div>
      </div>
      <div class="field"><label>주로 어떤 일정인가요?</label>
        <select name="occasion">${OCCASIONS.filter((o) => o.id !== 'rest').map((o) => `<option value="${o.id}" ${o.id === 'daily' ? 'selected' : ''}>${o.label}</option>`).join('')}</select></div>
      <div style="display:flex;gap:8px">
        <div class="field" style="flex:1"><label>목적지 기온 (°)</label><input type="number" name="temp" placeholder="예: 18"></div>
        <div class="field" style="flex:1"><label>비 예보</label>
          <select name="rain"><option value="">없음/모름</option><option value="1">비 와요</option></select></div>
      </div>
      <button class="btn btn-primary" style="width:100%" type="submit">날짜별 코디 + 짐 목록 만들기</button>
    </form>`);
}
function generateTrip(trip) {
  const dates = [];
  for (let d = trip.start; d <= trip.end && dates.length < 21; d = addDays(d, 1)) dates.push(d);
  const usage = {};
  const plan = {};
  for (const date of dates) {
    const info = { date, dow: new Date(date + 'T00:00:00').getDay(), occasion: trip.occasion,
      person: '', holiday: holidayOf(date), seasonal: seasonalContext(date), important: false, dressCode: null };
    const weather = trip.temp != null ? { temp: trip.temp, rain: !!trip.rain } : weatherOf(date);
    const outfit = pickOutfit(info, { usage, weather, repeatLimit: 3,
      laundryReset: addDays(trip.start, -1), preferReuse: true });
    plan[date] = outfit ? outfit.itemIds : [];
    plan[date].forEach((id) => { (usage[id] = usage[id] || []).push(date); });
  }
  trip.plan = plan;
  return trip;
}
function tripHtml() {
  const trip = state.trips.find((t) => t.id === ui.tripId);
  if (!trip) { ui.tripId = null; return myHtml(); }
  const dates = Object.keys(trip.plan || {}).sort();
  const items = tripItems(trip);
  const checkedCount = items.filter((i) => trip.checked && trip.checked[i.id]).length;
  return `
    <p class="eyebrow">Packing</p>
    <div class="cal-head"><h1>${esc(trip.name)}</h1>
      <button class="chip" data-action="trip-back">← 마이로</button></div>
    <p class="muted" style="margin-top:6px">${esc(trip.destination || '')} · ${fmtDate(trip.start)} – ${fmtDate(trip.end)} · ${esc(occasionById(trip.occasion).label)}${trip.temp != null ? ' · ' + trip.temp + '°' : ''}${trip.rain ? ' · 비 예보' : ''}</p>
    <h2>날짜별 코디</h2>
    ${dates.map((date) => {
      const list = (trip.plan[date] || []).map(itemById).filter(Boolean);
      return `<div class="list-row" style="align-items:flex-start"><span>${fmtDate(date)}
        <span class="sub">${list.length ? list.map((i) => esc(displayName(i))).join(' + ') : '입을 수 있는 코디가 부족해요. 옷을 더 등록해보세요'}</span></span></div>`;
    }).join('')}
    <h2>짐 목록 (${checkedCount}/${items.length} 챙김)</h2>
    <p class="muted">반복 착용을 최대화해서 ${items.length}벌로 ${dates.length}일을 버티는 구성이에요. 챙긴 옷은 눌러서 체크하세요.</p>
    ${items.map((i) => {
      const wornDates = dates.filter((d) => (trip.plan[d] || []).includes(i.id));
      const done = trip.checked && trip.checked[i.id];
      return `<button class="list-row" data-action="trip-check" data-id="${i.id}">
        <span style="${done ? 'text-decoration:line-through;color:var(--muted)' : ''}">${done ? '✓ ' : ''}${esc(displayName(i))}
        <span class="sub">${catLabel(i.category)} · ${wornDates.map((d) => Number(d.slice(5, 7)) + '/' + Number(d.slice(8))).join(', ')} 착용</span></span>
        <span class="switch ${done ? 'on' : ''}"></span></button>`;
    }).join('')}
    <p style="margin-top:16px;display:flex;gap:8px">
      <button class="btn btn-ghost btn-sm" data-action="trip-regen">코디 다시 짜기</button>
      <button class="btn btn-ghost btn-sm" data-action="trip-delete" style="color:var(--accent)">패킹 삭제</button>
    </p>`;
}

/* ----- 아침 알림 (PWA 한계 내) ----- */
function notifyPermissionHtml() {
  if (!('Notification' in window)) {
    return '<p class="small" style="margin-top:10px">이 브라우저는 알림을 지원하지 않아요.</p>';
  }
  const perm = Notification.permission;
  if (perm === 'granted') {
    return `<p class="small" style="margin-top:10px">알림 권한이 켜져 있어요. 앱이 열려 있거나 설치된 PWA가 백그라운드에 있을 때 설정 시간에 알려드려요. 앱을 완전히 닫으면 브라우저 정책상 알림이 보장되지 않아요 (푸시 서버 연결 시 해결).</p>
      <p style="margin-top:10px"><button class="btn btn-ghost btn-sm" data-action="notify-test">테스트 알림 보내기</button></p>`;
  }
  if (perm === 'denied') {
    return '<p class="small" style="margin-top:10px">알림 권한이 차단돼 있어요. 브라우저 사이트 설정에서 알림을 허용해주세요.</p>';
  }
  return `<p style="margin-top:10px"><button class="btn btn-primary btn-sm" data-action="notify-permission">알림 권한 요청하기</button></p>
    <p class="small" style="margin-top:8px">권한을 허용하면 설정 시간에 오늘 코디를 알려드려요. 앱을 완전히 닫으면 브라우저 정책상 보장되지 않아요.</p>`;
}
function todayOutfitSummary() {
  const plan = state.plan[todayIso()];
  const info = dayInfo(todayIso());
  if (!plan || !plan.itemIds.length) return '오늘 코디를 확인해보세요.';
  const names = plan.itemIds.map(itemById).filter(Boolean).map(displayName).join(' + ');
  return `오늘 ${occasionById(info.occasion).label}: ${names}`;
}
async function showAppNotification(title, body) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      await reg.showNotification(title, { body, icon: 'icons/icon.svg', tag: 'jugan-kodi' });
      return true;
    }
  } catch (e) { /* 폴백 아래 */ }
  try { new Notification(title, { body, icon: 'icons/icon.svg' }); return true; } catch (e) { return false; }
}
let notifyTimer = null;
function scheduleNotifications() {
  if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; }
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const now = new Date();
  const check = async () => {
    const s = state.settings;
    const today = todayIso();
    const [hh, mm] = (s.notifyTime || '07:30').split(':').map(Number);
    const due = new Date(); due.setHours(hh, mm, 0, 0);
    if (s.notifyMorning && now >= due && now - due < 30 * 60000 && s.lastNotified.morning !== today) {
      if (await showAppNotification('주간 코디 — 오늘 입을 코디', todayOutfitSummary())) {
        s.lastNotified.morning = today; save();
      }
    }
    if (s.notifyWeek && now.getDay() === 0 && now.getHours() >= 20 && s.lastNotified.week !== today) {
      if (await showAppNotification('주간 코디 — 다음 주 계획', '다음 주 중요한 날부터 고정해뒀어요. 확인해보세요.')) {
        s.lastNotified.week = today; save();
      }
    }
  };
  check();
  // 다음 알림 시각까지 타이머 (앱이 열려 있는 동안)
  const [hh, mm] = (state.settings.notifyTime || '07:30').split(':').map(Number);
  const next = new Date(); next.setHours(hh, mm, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  notifyTimer = setTimeout(() => { scheduleNotifications(); }, Math.min(next - now, 6 * 3600000));
}

/* ----- 2단계 액션 ----- */
Object.assign(actions, {
  'rate': (el) => {
    const plan = state.plan[ui.selDate];
    if (!plan || !plan.itemIds.length) return;
    const items = plan.itemIds.map(itemById).filter(Boolean);
    const v = el.dataset.v;
    if (plan.rating === v) { // 같은 평가 다시 누르면 취소 (학습 되돌림)
      learnFrom(items, v === 'like' ? -1.2 : 1.2, 'rate-undo');
      plan.rating = null; save(); render(); toast('평가를 취소했어요'); return;
    }
    if (plan.rating) learnFrom(items, plan.rating === 'like' ? -1.2 : 1.2, 'rate-undo');
    learnFrom(items, v === 'like' ? 1.2 : -1.2, 'rate-' + v);
    plan.rating = v; save(); render();
    toast(v === 'like' ? '좋아요를 학습했어요. 비슷한 코디를 더 자주 골라요' : '별로를 학습했어요. 다음엔 다르게 골라요');
  },
  'swap-reason': (el) => {
    const p = ui.pendingSwap; if (!p) return;
    const oldItems = p.oldIds.map(itemById).filter(Boolean);
    const reason = el.dataset.v;
    if (reason === 'color') learnFrom(oldItems, -0.8, 'reason-color', { color: 1, fit: 0, material: 0, formality: 0 });
    else if (reason === 'fit') learnFrom(oldItems, -0.8, 'reason-fit', { color: 0, fit: 1, material: 0, formality: 0 });
    else if (reason === 'mood') learnFrom(oldItems, -0.3, 'reason-mood');
    ui.pendingSwap = null; save();
    render();
    toast(reason === 'skip' ? '알겠어요' : '이유를 학습했어요');
  },
  'weather-refresh': () => fetchWeather(true),
  'weather-replan': () => replanSingleDate(ui.selDate),
  'weather-dismiss': () => {
    state.weatherAlerts = state.weatherAlerts.filter((a) => a.date !== ui.selDate);
    save(); render(); toast('기존 코디를 유지해요');
  },
  'set-dresscode': (el) => {
    const prev = state.days[ui.selDate] || {};
    state.days[ui.selDate] = { ...prev, dressCodeId: el.dataset.id || null };
    finishEdit();
    const dc = state.dressCodes.find((d) => d.id === el.dataset.id);
    toast(dc ? `드레스코드 "${dc.name}"를 적용했어요` : '드레스코드를 해제했어요');
  },
  'dresscode-new': () => dressCodeSheet(),
  'dresscode-delete': (el) => {
    state.dressCodes = state.dressCodes.filter((d) => d.id !== el.dataset.id);
    Object.values(state.days).forEach((d) => { if (d.dressCodeId === el.dataset.id) d.dressCodeId = null; });
    save(); generateWeek(); render(); toast('드레스코드를 삭제했어요');
  },
  'important-gap': (el) => { state.settings.importantGapDays = Number(el.dataset.n); save(); generateWeek(); render(); },
  'taste-reset-ask': () => {
    openSheet(`<h3>학습을 초기화할까요?</h3><p class="muted" style="margin:8px 0 18px">지금까지 학습한 취향이 모두 지워져요.</p>
      <button class="btn btn-primary" style="width:100%" data-action="taste-reset">초기화하기</button>
      <button class="btn btn-ghost" style="width:100%;margin-top:8px" data-action="close-sheet">취소</button>`);
  },
  'taste-reset': () => {
    state.taste = { weights: { color: {}, fit: {}, material: {}, formality: {} }, log: [] };
    save(); closeSheet(); generateWeek(); render(); toast('취향 학습을 초기화했어요');
  },
  'trip-new': () => tripSheet(),
  'trip-open': (el) => { ui.tripId = el.dataset.id; render(); window.scrollTo(0, 0); },
  'trip-back': () => { ui.tripId = null; render(); window.scrollTo(0, 0); },
  'trip-check': (el) => {
    const trip = state.trips.find((t) => t.id === ui.tripId); if (!trip) return;
    trip.checked = trip.checked || {};
    trip.checked[el.dataset.id] = !trip.checked[el.dataset.id];
    save(); render();
  },
  'trip-regen': () => {
    const trip = state.trips.find((t) => t.id === ui.tripId); if (!trip) return;
    generateTrip(trip); save(); render(); toast('패킹 코디를 다시 짰어요');
  },
  'trip-delete': () => {
    state.trips = state.trips.filter((t) => t.id !== ui.tripId);
    ui.tripId = null; save(); render(); toast('패킹을 삭제했어요');
  },
  'notify-permission': async () => {
    if (!('Notification' in window)) { toast('이 브라우저는 알림을 지원하지 않아요'); return; }
    const perm = await Notification.requestPermission();
    render();
    if (perm === 'granted') { scheduleNotifications(); toast('알림 권한이 켜졌어요'); }
    else toast('알림 권한이 허용되지 않았어요');
  },
  'notify-test': async () => {
    const ok = await showAppNotification('주간 코디 — 오늘 입을 코디', todayOutfitSummary());
    toast(ok ? '테스트 알림을 보냈어요' : '알림을 보내지 못했어요. 권한을 확인하세요');
  }
});


/* ----- 자연어 일정 적용 ----- */
function setTag(parsed, type, label) {
  if (!parsed) return;
  parsed.tags ||= [];
  const tag = parsed.tags.find((t) => t.type === type);
  if (!label) parsed.tags = parsed.tags.filter((t) => t.type !== type);
  else if (tag) tag.label = label;
  else parsed.tags.push({ type, label });
}
function syncImportantTag(date) {
  const day = state.days[date];
  setTag(day.parsed, 'important', dayInfo(date).important ? '중요한 날' : '');
}
function changeOccasion(date, occasion) {
  const day = state.days[date] ||= {};
  day.occasion = occasion || 'daily';
  if (day.parsed) {
    day.parsed.occasion = occasion || null;
    day.parsed.important = !!day.parsed.activities?.some((a) => ACTIVITY_RULES[a]?.important);
    setTag(day.parsed, 'occasion', occasion ? occasionById(occasion).label : '');
    syncImportantTag(date);
  }
}
function applyDayText(date, text, specific) {
  const prev = state.days[date] || {};
  if (prev.text === text && text) return; // 같은 문장을 다시 적용해도 수정한 태그를 되살리지 않는다.
  const parsed = text ? ScheduleParser.parseDay(text, date, specific) : null;
  state.days[date] = {
    ...prev, text, parsed, person: parsed?.person || '', occasion: parsed?.occasion || null,
    dismissImportant: false, pinned: !!prev.pinned
  };
  syncImportantTag(date);
  if (parsed?.placeQuery) lookupPlace(date, parsed.placeQuery);
}
async function lookupPlace(date, query) {
  const parsed = state.days[date].parsed;
  const info = await PlaceSearch.search(query);
  if (state.days[date]?.parsed !== parsed || parsed.placeQuery !== query) return;
  parsed.placeInfo = info || PlaceSearch.fallback(query);
  if (parsed.placeInfo.kind && !state.plan[date]?.confirmed) generateWeek({ weekOffset: weekOffsetOf(date) });
  else save();
  if (ui.selDate === date || weekOffsetOf(date) === ui.weekOffset) refreshCalendar();
}
function placeCardHtml(sel) {
  const info = sel.parsed?.placeInfo;
  if (!info) return '';
  return `<div class="place-card">
    <div><strong>${esc(info.name)}</strong>${info.category ? ` <span class="badge aff">${esc(info.category)}</span>` : ''}
    ${info.address ? `<span class="sub">${esc(info.address)}</span>` : ''}</div>
    <a class="chip" href="${esc(info.mapUrl)}" target="_blank" rel="noopener">지도에서 보기</a>
  </div>`;
}
function updateTag(type, value = '') {
  const day = state.days[ui.selDate];
  if (!day?.parsed) return;
  const parsed = day.parsed;
  if (type === 'person') {
    parsed.person = day.person = value;
    setTag(parsed, type, value && '만나는 사람: ' + value);
  } else if (type === 'place') {
    parsed.place = parsed.placeQuery = value;
    parsed.placeInfo = null;
    setTag(parsed, type, value && '장소: ' + value);
    if (value) lookupPlace(ui.selDate, value);
  } else {
    setTag(parsed, type, '');
    if (type === 'occasion') changeOccasion(ui.selDate, null);
    if (type === 'important') {
      parsed.important = day.pinned = false;
      day.dismissImportant = true;
    }
    if (type === 'course') parsed.course = [];
    if (type.startsWith('activity:')) {
      parsed.activities = parsed.activities.filter((a) => a !== type.slice(9));
      parsed.important = ScheduleParser.isImportant(day.text, day.occasion, parsed.activities);
      syncImportantTag(ui.selDate);
    }
  }
  finishEdit();
}
Object.assign(actions, {
  'tag-remove': (el) => updateTag(el.dataset.type),
  'tag-edit': (el) => {
    const type = el.dataset.type;
    if (type === 'occasion') {
      const options = $('#occasion-options');
      options.open = true;
      options.scrollIntoView({ block: 'center' });
      return;
    }
    const day = dayInfo(ui.selDate);
    const person = type === 'person';
    const value = person ? day.person : day.parsed.placeQuery || day.parsed.place;
    const label = person ? '만나는 사람' : '장소';
    openSheet(`<h3>${label} 수정</h3>
      <form class="person-form" id="tag-form" data-type="${type}">
        <input type="text" name="value" aria-label="${label}" value="${esc(value)}" placeholder="${person ? '지민' : '성수 카페'}" autocomplete="off">
        <button class="btn btn-primary btn-sm" type="submit">적용</button>
      </form>`);
    $('#tag-form input').select();
  }
});
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.id === 'tag-form') {
    e.preventDefault();
    const value = new FormData(form).get('value').trim();
    closeSheet(); updateTag(form.dataset.type, value);
  } else if (form.id === 'day-text-form') {
    e.preventDefault();
    applyDayText(ui.selDate, new FormData(form).get('text').trim());
    finishEdit();
  } else if (form.id === 'week-text-form') {
    e.preventDefault();
    const text = new FormData(form).get('text').trim();
    const map = ScheduleParser.weekEntries(text, weekDates(ui.weekOffset));
    const dates = Object.keys(map);
    if (!dates.length) { toast('인식된 날짜가 없어요'); return; }
    const editable = dates.filter((d) => !state.plan[d]?.confirmed);
    if (!editable.length) { toast('이미 확정된 날짜예요'); return; }
    for (const date of editable) applyDayText(date, map[date].text, map[date].specific);
    if (!editable.includes(ui.selDate)) ui.selDate = editable.find((d) => dayInfo(d).important) || editable[0];
    finishEdit();
    toast(`${editable.length}일 반영${editable.length < dates.length ? ' · 확정일 유지' : ''}`);
  }
});

/* 2단계 폼 제출 */
document.addEventListener('submit', (e) => {
  if (e.target.id === 'dresscode-form') {
    e.preventDefault();
    const fd = new FormData(e.target);
    state.dressCodes.push({
      id: uid(), name: fd.get('name').trim(),
      minFormality: Number(fd.get('minFormality')),
      bannedColors: (fd.get('banned') || '').split(',').map((x) => x.trim()).filter(Boolean)
    });
    save(); closeSheet(); render(); toast('드레스코드를 저장했어요. 날짜에서 연결할 수 있어요');
  }
  if (e.target.id === 'trip-form') {
    e.preventDefault();
    const fd = new FormData(e.target);
    let start = fd.get('start'), end = fd.get('end');
    if (end < start) { const t = start; start = end; end = t; }
    const trip = generateTrip({
      id: uid(), name: fd.get('name').trim(), destination: (fd.get('destination') || '').trim(),
      start, end, occasion: fd.get('occasion'),
      temp: fd.get('temp') === '' ? null : Number(fd.get('temp')),
      rain: !!fd.get('rain'), plan: {}, checked: {}, createdAt: todayIso()
    });
    state.trips.push(trip);
    save(); closeSheet(); ui.tripId = trip.id; ui.tab = 'my'; render(); window.scrollTo(0, 0);
    toast('패킹 코디와 짐 목록을 만들었어요');
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'notify-time') {
    state.settings.notifyTime = e.target.value || '07:30';
    save(); scheduleNotifications(); toast(`아침 알림 시간을 ${state.settings.notifyTime}로 바꿨어요`);
  }
});


/* ---------- 초기화 ---------- */
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); window.__installPrompt = e; if ($('#install-btn')) $('#install-btn').hidden = false; });
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if (state.onboarded) ensureWeek();
render();
fetchWeather();
scheduleNotifications();
