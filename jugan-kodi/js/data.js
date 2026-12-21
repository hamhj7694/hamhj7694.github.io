/* ============================================================
   주간 코디 — 데이터 모듈 (단일 관리 지점)
   - SHOP_PRODUCTS: 나중에 실제 제휴 피드로 이 배열만 교체하면
     쇼핑·추천·구매 흐름이 그대로 유지됩니다.
   - resolveOutfitVisual: 나중에 FASHN API 생성 결과를 연결할 지점.
     실제 생성 결과가 있으면 그것을, 없으면 데모 착장 이미지를 반환합니다.
   ============================================================ */

const OCCASIONS = [
  { id: 'work',      label: '출근',     formality: 3, important: false },
  { id: 'interview', label: '면접',     formality: 5, important: true },
  { id: 'date',      label: '데이트',   formality: 3, important: true },
  { id: 'blind',     label: '소개팅',   formality: 4, important: true },
  { id: 'family',    label: '상견례',   formality: 5, important: true },
  { id: 'friends',   label: '친구 모임', formality: 2, important: false },
  { id: 'holiday',   label: '휴일',     formality: 2, important: false },
  { id: 'daily',     label: '일상',     formality: 1, important: false },
  { id: 'rest',      label: '휴식',     formality: 0, important: false }
];
const occasionById = (id) => OCCASIONS.find((o) => o.id === id) || OCCASIONS.find((o) => o.id === 'daily');

const CATEGORIES = [
  { id: 'top',    label: '상의' },
  { id: 'bottom', label: '하의' },
  { id: 'outer',  label: '아우터' },
  { id: 'shoes',  label: '신발' },
  { id: 'bag',    label: '가방' },
  { id: 'hat',    label: '모자' },
  { id: 'acc',    label: '액세서리' }
];
const catLabel = (id) => (CATEGORIES.find((c) => c.id === id) || {}).label || id;

/* 기본템 칩 — 한국 출근 기본템. color는 카드 스와치, formality 1~5, warmth 1(얇음)~3(두꺼움) */
const BASIC_ITEMS = [
  { name: '흰 옥스포드 셔츠', category: 'top',    color: '#f5f5f2', colorName: '화이트', fit: '레귤러핏', material: '코튼',   formality: 4, warmth: 1 },
  { name: '하늘색 셔츠',      category: 'top',    color: '#b9d2e8', colorName: '스카이블루', fit: '레귤러핏', material: '코튼', formality: 4, warmth: 1 },
  { name: '검은 니트',        category: 'top',    color: '#1c1c1e', colorName: '블랙',   fit: '레귤러핏', material: '울 혼방', formality: 3, warmth: 2 },
  { name: '베이지 니트',      category: 'top',    color: '#d8c3a5', colorName: '베이지', fit: '세미오버핏', material: '아크릴 혼방', formality: 3, warmth: 2 },
  { name: '흰 티셔츠',        category: 'top',    color: '#ffffff', colorName: '화이트', fit: '레귤러핏', material: '코튼',   formality: 1, warmth: 1 },
  { name: '네이비 맨투맨',    category: 'top',    color: '#26355d', colorName: '네이비', fit: '오버핏',   material: '코튼',   formality: 1, warmth: 2 },
  { name: '검은 슬랙스',      category: 'bottom', color: '#17181a', colorName: '블랙',   fit: '테이퍼드핏', material: '폴리 혼방', formality: 4, warmth: 1 },
  { name: '차콜 슬랙스',      category: 'bottom', color: '#3d4046', colorName: '차콜',   fit: '스트레이트핏', material: '울 혼방', formality: 4, warmth: 2 },
  { name: '베이지 치노 팬츠', category: 'bottom', color: '#cbb693', colorName: '베이지', fit: '스트레이트핏', material: '코튼', formality: 3, warmth: 1 },
  { name: '인디고 청바지',    category: 'bottom', color: '#2c4468', colorName: '인디고', fit: '스트레이트핏', material: '데님', formality: 2, warmth: 2 },
  { name: '검은 와이드 팬츠', category: 'bottom', color: '#202124', colorName: '블랙',   fit: '와이드핏', material: '폴리',   formality: 3, warmth: 1 },
  { name: '네이비 블레이저',  category: 'outer',  color: '#1f2c4e', colorName: '네이비', fit: '슬림핏',   material: '울 혼방', formality: 5, warmth: 2 },
  { name: '검은 코트',        category: 'outer',  color: '#151517', colorName: '블랙',   fit: '롱핏',     material: '울',     formality: 4, warmth: 3 },
  { name: '올리브 재킷',      category: 'outer',  color: '#5a6148', colorName: '올리브', fit: '레귤러핏', material: '코튼',   formality: 2, warmth: 2 },
  { name: '검은 로퍼',        category: 'shoes',  color: '#1a1a1c', colorName: '블랙',   fit: '페니 로퍼', material: '가죽',   formality: 4, warmth: 1 },
  { name: '흰 스니커즈',      category: 'shoes',  color: '#f2f2ef', colorName: '화이트', fit: '미니멀',   material: '가죽',   formality: 2, warmth: 1 },
  { name: '회색 러닝화',      category: 'shoes',  color: '#9aa0a6', colorName: '그레이', fit: '레트로',   material: '메시',   formality: 1, warmth: 1 },
  { name: '검은 더비 슈즈',   category: 'shoes',  color: '#141416', colorName: '블랙',   fit: '더비',     material: '가죽',   formality: 5, warmth: 1 },
  { name: '검은 백팩',        category: 'bag',    color: '#1d1e20', colorName: '블랙',   fit: '데일리',   material: '나일론', formality: 2, warmth: 1 }
];

/* 데모 상품 카탈로그 — 자체 6 + 제휴 8. 실제 상품이 아니며 화면에 데모로 표시됩니다.
   실제 제휴 연결 시 이 배열을 피드 응답으로 교체하세요. (link 필드에 어필리에이트 링크) */
const SHOP_PRODUCTS = [
  { id: 'own-1', source: 'own',       name: '검은 테이퍼드 슬랙스', category: 'bottom', color: '#17181a', colorName: '블랙', fit: '테이퍼드핏', material: '폴리 혼방', formality: 4, warmth: 1, price: 39000, link: '' },
  { id: 'own-2', source: 'own',       name: '흰 옥스포드 셔츠',     category: 'top',    color: '#f5f5f2', colorName: '화이트', fit: '레귤러핏', material: '코튼', formality: 4, warmth: 1, price: 34000, link: '' },
  { id: 'own-3', source: 'own',       name: '차콜 울 슬랙스',       category: 'bottom', color: '#3d4046', colorName: '차콜', fit: '스트레이트핏', material: '울 혼방', formality: 4, warmth: 2, price: 49000, link: '' },
  { id: 'own-4', source: 'own',       name: '네이비 블레이저',      category: 'outer',  color: '#1f2c4e', colorName: '네이비', fit: '슬림핏', material: '울 혼방', formality: 5, warmth: 2, price: 89000, link: '' },
  { id: 'own-5', source: 'own',       name: '검은 가죽 로퍼',       category: 'shoes',  color: '#1a1a1c', colorName: '블랙', fit: '페니 로퍼', material: '가죽', formality: 4, warmth: 1, price: 79000, link: '' },
  { id: 'own-6', source: 'own',       name: '베이지 크루넥 니트',   category: 'top',    color: '#d8c3a5', colorName: '베이지', fit: '세미오버핏', material: '울 혼방', formality: 3, warmth: 2, price: 45000, link: '' },
  { id: 'aff-1', source: 'affiliate', name: '하늘색 스트라이프 셔츠', category: 'top',  color: '#b9d2e8', colorName: '스카이블루', fit: '레귤러핏', material: '코튼', formality: 4, warmth: 1, price: 32000, link: '' },
  { id: 'aff-2', source: 'affiliate', name: '인디고 스트레이트 진', category: 'bottom', color: '#2c4468', colorName: '인디고', fit: '스트레이트핏', material: '데님', formality: 2, warmth: 2, price: 42000, link: '' },
  { id: 'aff-3', source: 'affiliate', name: '검은 롱 코트',         category: 'outer',  color: '#151517', colorName: '블랙', fit: '롱핏', material: '울', formality: 4, warmth: 3, price: 129000, link: '' },
  { id: 'aff-4', source: 'affiliate', name: '흰 미니멀 스니커즈',   category: 'shoes',  color: '#f2f2ef', colorName: '화이트', fit: '미니멀', material: '가죽', formality: 2, warmth: 1, price: 59000, link: '' },
  { id: 'aff-5', source: 'affiliate', name: '검은 캐시미어 니트',   category: 'top',    color: '#1c1c1e', colorName: '블랙', fit: '레귤러핏', material: '캐시미어 혼방', formality: 3, warmth: 2, price: 69000, link: '' },
  { id: 'aff-6', source: 'affiliate', name: '베이지 와이드 팬츠',   category: 'bottom', color: '#cbb693', colorName: '베이지', fit: '와이드핏', material: '폴리', formality: 3, warmth: 1, price: 38000, link: '' },
  { id: 'aff-7', source: 'affiliate', name: '올리브 필드 재킷',     category: 'outer',  color: '#5a6148', colorName: '올리브', fit: '레귤러핏', material: '코튼', formality: 2, warmth: 2, price: 72000, link: '' },
  { id: 'aff-8', source: 'affiliate', name: '검은 더비 슈즈',       category: 'shoes',  color: '#141416', colorName: '블랙', fit: '더비', material: '가죽', formality: 5, warmth: 1, price: 98000, link: '' }
];

/* 데모 착장 이미지 — 일정 유형/격식에 매핑. FASHN 연결 후 실제 생성 결과가 우선합니다. */
const DEMO_LOOKS = window.LOOK_DATA; /* js/looks-data.js의 base64 데이터 URI */

function demoLookFor(occasionId, day) {
  if (day && day.holiday && day.holiday.name === '크리스마스') return DEMO_LOOKS.date;
  if (day && day.holiday && (day.holiday.name.includes('설날') || day.holiday.name.includes('추석'))) return DEMO_LOOKS.office;
  if (occasionId === 'interview' || occasionId === 'family') return DEMO_LOOKS.interview;
  if (occasionId === 'work' || occasionId === 'blind') return DEMO_LOOKS.office;
  if (occasionId === 'date') return DEMO_LOOKS.date;
  return DEMO_LOOKS.casual;
}

/* 착장 비주얼 소스 단일 관리 지점.
   TODO(FASHN): API 키 연결 후 여기서 POST https://api.fashn.ai/v1/run
   (model_name: 'product-to-model', face_reference 등) 호출 결과를 캐시해 반환.
   지금은 실제 생성 결과가 없으므로 데모 이미지를 반환합니다. */
function resolveOutfitVisual(day, outfit, generatedCache) {
  const key = outfit ? outfit.itemIds.slice().sort().join('+') : '';
  if (generatedCache && key && generatedCache[key]) {
    return { src: generatedCache[key], isDemo: false, label: 'AI 생성 착장' };
  }
  return { src: demoLookFor(day ? day.occasion : 'daily', day), isDemo: true, label: 'AI 생성 데모 착장' };
}

/* ============================================================
   캘린더·시의성 — 한국 공휴일(2026~2027) + 시즌 맥락
   출처: 관공서의 공휴일에 관한 규정, 우주항공청 2027년 월력요항,
   한국천문연구원 음양력 자료 (2026-12-21 웹 서치로 대조 확인).
   2026년부터 노동절(5/1)·제헌절(7/17)도 공휴일. 임시공휴일·선거일은 미포함.
   important: 중요한 날 후보로 먼저 제안 (사용자가 해제 가능)
   ============================================================ */
const HOLIDAYS = {
  /* 2026 */
  '2026-01-01': { name: '신정', important: false, mood: '새해 첫날', tip: '새해 첫인상이라 단정하게 시작해요' },
  '2026-02-16': { name: '설날 연휴', important: true, mood: '설 연휴', tip: '가족 모임이 많은 설 연휴예요. 단정하고 따뜻하게' },
  '2026-02-17': { name: '설날', important: true, mood: '설날', tip: '설날 인사 자리예요. 격식 있게, 밝은 색 포인트도 좋아요', pointColors: ['레드', '버건디'] },
  '2026-02-18': { name: '설날 연휴', important: true, mood: '설 연휴', tip: '설 연휴 마지막 날이에요. 이동이 많으니 편한 신발로' },
  '2026-03-01': { name: '삼일절', important: false, mood: '공휴일', tip: '삼일절 휴일이에요' },
  '2026-03-02': { name: '대체공휴일 (삼일절)', important: false, mood: '대체공휴일', tip: '삼일절 대체공휴일이에요' },
  '2026-05-01': { name: '노동절', important: false, mood: '공휴일', tip: '노동절 휴일이에요' },
  '2026-05-05': { name: '어린이날', important: false, mood: '공휴일', tip: '어린이날이라 나들이 인파가 많아요. 편하게' },
  '2026-05-24': { name: '부처님오신날', important: false, mood: '공휴일', tip: '부처님오신날 휴일이에요' },
  '2026-05-25': { name: '대체공휴일 (부처님오신날)', important: false, mood: '대체공휴일', tip: '부처님오신날 대체공휴일이에요' },
  '2026-06-06': { name: '현충일', important: false, mood: '공휴일', tip: '현충일이에요. 차분한 색으로' },
  '2026-07-17': { name: '제헌절', important: false, mood: '공휴일', tip: '제헌절 휴일이에요' },
  '2026-08-15': { name: '광복절', important: false, mood: '공휴일', tip: '광복절 휴일이에요' },
  '2026-08-17': { name: '대체공휴일 (광복절)', important: false, mood: '대체공휴일', tip: '광복절 대체공휴일이에요' },
  '2026-09-24': { name: '추석 연휴', important: true, mood: '추석 연휴', tip: '추석 연휴예요. 가족 인사 자리라 단정하게' },
  '2026-09-25': { name: '추석', important: true, mood: '추석', tip: '추석 당일이에요. 격식 있게 차려입어요' },
  '2026-09-26': { name: '추석 연휴', important: true, mood: '추석 연휴', tip: '추석 연휴예요. 이동이 많으니 편한 신발로' },
  '2026-10-03': { name: '개천절', important: false, mood: '공휴일', tip: '개천절 휴일이에요' },
  '2026-10-05': { name: '대체공휴일 (개천절)', important: false, mood: '대체공휴일', tip: '개천절 대체공휴일이에요' },
  '2026-10-09': { name: '한글날', important: false, mood: '공휴일', tip: '한글날 휴일이에요' },
  '2026-12-25': { name: '크리스마스', important: true, mood: '크리스마스', tip: '크리스마스예요. 데이트·모임 무드로, 레드나 그린 포인트 하나면 충분해요', pointColors: ['레드', '버건디', '그린', '올리브'] },
  /* 2027 */
  '2027-01-01': { name: '신정', important: false, mood: '새해 첫날', tip: '새해 첫인상이라 단정하게 시작해요' },
  '2027-02-06': { name: '설날 연휴', important: true, mood: '설 연휴', tip: '설 연휴예요. 가족 모임이 많아요' },
  '2027-02-07': { name: '설날', important: true, mood: '설날', tip: '설날 인사 자리예요. 격식 있게', pointColors: ['레드', '버건디'] },
  '2027-02-08': { name: '설날 연휴', important: true, mood: '설 연휴', tip: '설 연휴예요' },
  '2027-02-09': { name: '대체공휴일 (설날)', important: true, mood: '설 연휴', tip: '설날 대체공휴일이에요. 연휴 마지막 날' },
  '2027-03-01': { name: '삼일절', important: false, mood: '공휴일', tip: '삼일절 휴일이에요' },
  '2027-05-01': { name: '노동절', important: false, mood: '공휴일', tip: '노동절 휴일이에요' },
  '2027-05-03': { name: '대체공휴일 (노동절)', important: false, mood: '대체공휴일', tip: '노동절 대체공휴일이에요' },
  '2027-05-05': { name: '어린이날', important: false, mood: '공휴일', tip: '어린이날이에요' },
  '2027-05-13': { name: '부처님오신날', important: false, mood: '공휴일', tip: '부처님오신날 휴일이에요' },
  '2027-06-06': { name: '현충일', important: false, mood: '공휴일', tip: '현충일이에요. 차분한 색으로' },
  '2027-07-17': { name: '제헌절', important: false, mood: '공휴일', tip: '제헌절 휴일이에요' },
  '2027-07-19': { name: '대체공휴일 (제헌절)', important: false, mood: '대체공휴일', tip: '제헌절 대체공휴일이에요' },
  '2027-08-15': { name: '광복절', important: false, mood: '공휴일', tip: '광복절 휴일이에요' },
  '2027-08-16': { name: '대체공휴일 (광복절)', important: false, mood: '대체공휴일', tip: '광복절 대체공휴일이에요' },
  '2027-09-14': { name: '추석 연휴', important: true, mood: '추석 연휴', tip: '추석 연휴예요. 가족 인사 자리라 단정하게' },
  '2027-09-15': { name: '추석', important: true, mood: '추석', tip: '추석 당일이에요. 격식 있게 차려입어요' },
  '2027-09-16': { name: '추석 연휴', important: true, mood: '추석 연휴', tip: '추석 연휴예요' },
  '2027-10-03': { name: '개천절', important: false, mood: '공휴일', tip: '개천절 휴일이에요' },
  '2027-10-04': { name: '대체공휴일 (개천절)', important: false, mood: '대체공휴일', tip: '개천절 대체공휴일이에요' },
  '2027-10-09': { name: '한글날', important: false, mood: '공휴일', tip: '한글날 휴일이에요' },
  '2027-10-11': { name: '대체공휴일 (한글날)', important: false, mood: '대체공휴일', tip: '한글날 대체공휴일이에요' },
  '2027-12-25': { name: '크리스마스', important: true, mood: '크리스마스', tip: '크리스마스예요. 데이트·모임 무드로, 레드나 그린 포인트 하나면 충분해요', pointColors: ['레드', '버건디', '그린', '올리브'] },
  '2027-12-27': { name: '대체공휴일 (크리스마스)', important: false, mood: '대체공휴일', tip: '크리스마스 대체공휴일이에요' }
};
const holidayOf = (dateIso) => HOLIDAYS[dateIso] || null;

/* 서울 월별 평년 최고기온 근사 — 날씨 API가 없을 때 계절감 기준 */
const MONTHLY_HIGH = { 1: 2, 2: 6, 3: 12, 4: 19, 5: 25, 6: 29, 7: 30, 8: 31, 9: 27, 10: 21, 11: 13, 12: 4 };
function seasonOf(dateIso) {
  const m = Number(dateIso.slice(5, 7));
  return m === 12 || m <= 2 ? '겨울' : m <= 5 ? '봄' : m <= 8 ? '여름' : '가을';
}
function typicalTemp(dateIso) { return MONTHLY_HIGH[Number(dateIso.slice(5, 7))] ?? 15; }

/* 시의성 시즌 맥락 — 날짜만으로 판단하는 이벤트·시즌 */
function seasonalContext(dateIso) {
  const m = Number(dateIso.slice(5, 7)), d = Number(dateIso.slice(8, 10));
  const md = m * 100 + d;
  if (md >= 1220 && md <= 1226) return { label: '크리스마스 시즌', tip: '크리스마스 주간이에요. 모임이 많으니 레드·그린 포인트를 살려요', pointColors: ['레드', '버건디', '그린', '올리브'], important: md === 1224 || md === 1225 };
  if (md >= 1227 || md === 1231) return { label: '연말', tip: '연말 모임 시즌이에요. 평소보다 격식 한 단계 올려요', formalityBoost: 1 };
  if (m === 12) return { label: '연말 모임 시즌', tip: '연말 모임이 많은 12월이에요. 코트와 니트로 따뜻하게', pointColors: ['버건디', '네이비'] };
  if (md >= 101 && md <= 107) return { label: '새해 첫 주', tip: '새해 첫 출근 주간이에요. 첫인상이라 단정하게', formalityBoost: 1 };
  if (md === 214) return { label: '발렌타인데이', tip: '발렌타인데이예요. 데이트 무드로 부드럽게', pointColors: ['버건디', '핑크', '베이지'], important: true };
  if (md === 314) return { label: '화이트데이', tip: '화이트데이예요. 밝고 깨끗한 색이 어울려요', pointColors: ['화이트', '스카이블루'], important: true };
  if (md >= 327 && md <= 410) return { label: '벚꽃 시즌', tip: '벚꽃 시즌이에요. 밝은 색과 가벼운 아우터가 어울려요', pointColors: ['핑크', '화이트', '베이지', '스카이블루'] };
  if (md >= 620 && md <= 725) return { label: '장마철', tip: '장마철이에요. 가죽 신발은 피하고 여벌을 챙기세요', rainGear: true };
  if (md >= 720 && md <= 820) return { label: '폭염 시즌', tip: '폭염 시즌이에요. 린넨·얇은 소재로 시원하게', heat: true };
  if (md >= 1215 || md <= 115) return { label: '한파 시즌', tip: '한파 시즌이에요. 코트와 두꺼운 니트로 단단히', cold: true };
  return null;
}
