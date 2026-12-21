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
  { id: 'daily',     label: '일상',     formality: 1, important: false },
  { id: 'rest',      label: '휴식',     formality: 0, important: false }
];
const occasionById = (id) => OCCASIONS.find((o) => o.id === id) || OCCASIONS[6];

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

function demoLookFor(occasionId) {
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
  return { src: demoLookFor(day ? day.occasion : 'daily'), isDemo: true, label: 'AI 생성 데모 착장' };
}
