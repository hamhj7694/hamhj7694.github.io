/* ============================================================
   자연어 일정 파서 (로컬 규칙 기반)
   - LLM API 없이 키워드·패턴 사전으로 일정 유형·중요한 날·만나는 사람·
     장소·활동을 추출하고, 활동별 코디 제약을 매핑합니다.
   - 나중에 LLM을 연결할 때는 ScheduleParser.parseDay/parseWeek의
     구현만 교체하면 됩니다. 반환 형태는 그대로 유지하세요.
     parseDay(text, dateIso) -> { occasion, important, person, place,
       activities: [activityId], tags: [{type, label}] }
     parseWeek(text, dates)  -> { [dateIso]: segmentText }
   ============================================================ */
'use strict';

/* 활동별 코디 제약 — pickOutfit 점수에 반영됩니다.
   minFormality: 격식 하한 / maxFormality: 격식 상한(캐주얼 활동)
   bannedColors·preferColors: 색상 금지·선호
   avoidMaterials·preferMaterials: 소재 회피·선호 (부분 문자열 매칭)
   avoidShoeMaterials·preferShoeFits: 신발 제약
   warmthAdjust: 두께 가중 이동(+ 따뜻하게 / - 가볍게)
   note: 코디 이유 문장에 붙는 활동 팁 */
const ACTIVITY_RULES = {
  swim:    { label: '수영', minFormality: 0, maxFormality: 1, avoidShoeMaterials: ['가죽'], warmthAdjust: -1,
             note: '수영장 가는 날이에요. 수영복과 방수 파우치, 젖어도 되는 신발을 챙기세요' },
  workout: { label: '운동', minFormality: 0, maxFormality: 1, preferShoeFits: ['레트로', '러닝'], avoidShoeMaterials: ['가죽'], warmthAdjust: -1,
             note: '운동하는 날이에요. 움직임 편한 옷과 운동화로 골랐어요' },
  hiking:  { label: '등산·캠핑', minFormality: 0, maxFormality: 2, preferMaterials: ['나일론'], avoidShoeMaterials: ['가죽'], warmthAdjust: 1,
             note: '야외 활동이에요. 방풍 아우터와 편한 신발로 골랐어요' },
  hoesik:  { label: '회식', minFormality: 3, preferColors: ['블랙', '차콜', '네이비'], avoidMaterials: ['울', '캐시미어'],
             note: '회식이라 냄새가 배는 울 소재는 피하고 어두운 색으로 골랐어요' },
  wedding: { label: '결혼식', minFormality: 4, bannedColors: ['화이트'], important: true,
             note: '결혼식 하객 룩이에요. 흰색은 피하고 격식 있게 골랐어요' },
  funeral: { label: '장례식', minFormality: 5, preferColors: ['블랙', '차콜'], bannedColors: ['화이트', '레드', '핑크', '스카이블루', '베이지', '올리브'], important: true,
             note: '장례식이라 검정 위주로 차분하게 골랐어요' },
  meeting: { label: '미팅·발표', minFormality: 4, important: true,
             note: '미팅·발표가 있어 격식 있게 골랐어요' },
  travel:  { label: '여행', minFormality: 1, maxFormality: 3, avoidMaterials: ['린넨'], preferShoeFits: ['미니멀', '레트로'],
             note: '여행이라 오래 걸어도 편한 신발과 구김 적은 소재로 골랐어요' },
  businessTrip: { label: '출장', minFormality: 3, avoidMaterials: ['린넨'],
             note: '출장이라 구김 적고 단정한 옷으로 골랐어요' },
  cafe:    { label: '카페', note: '카페 일정이라 사진 찍기 좋은 무드로 골랐어요' },
  movie:   { label: '영화·공연', warmthAdjust: 1, note: '실내가 쌀쌀할 수 있어 얇은 아우터를 챙기면 좋아요' },
  hospital:{ label: '병원', maxFormality: 2, note: '병원 가는 날이라 편하게 입고 벗기 쉬운 옷으로 골랐어요' },
  rain:    { label: '비', avoidShoeMaterials: ['가죽'], note: '비 소식이 있어 가죽 신발은 피했어요. 우산을 챙기세요' },
  cold:    { label: '추위', warmthAdjust: 1, note: '춥다고 하셔서 따뜻한 소재로 골랐어요' },
  heat:    { label: '더위', warmthAdjust: -1, preferMaterials: ['린넨'], note: '덥다고 하셔서 가볍고 시원한 소재로 골랐어요' },
  photo:   { label: '사진 촬영', note: '사진 찍는 날이라 포인트가 있는 코디로 골랐어요' }
};

/* 키워드 사전 — 순서가 우선순위 (구체적인 것 먼저) */
const OCCASION_KEYWORDS = [
  ['interview', ['면접', '인터뷰']],
  ['family', ['상견례', '부모님 인사', '어른들 인사', '처가', '시댁']],
  ['blind', ['소개팅']],
  ['date', ['데이트', '여자친구', '남자친구', '여친', '남친', '애인', '연인']],
  ['work', ['회식', '부장', '팀장', '거래처', '미팅', '회의', '발표', '프레젠테이션', '출장', '출근', '회사', '업무', '야근']],
  ['friends', ['친구', '모임', '술자리', '동창', '결혼식', '축의금', '생일파티', '파티']],
  ['rest', ['쉬어', '쉬는', '휴식', '집에서', '집콕', '넷플릭스', '뒹굴']],
  ['daily', ['재택', '카페', '영화', '쇼핑', '장보기', '산책', '병원', '학교', '수업', '운동', '헬스', '수영', '등산', '여행']]
];
const ACTIVITY_KEYWORDS = [
  ['swim', ['수영장', '수영', '물놀이', '바다', '계곡', '워터파크']],
  ['workout', ['운동', '헬스', '러닝', '조깅', '요가', '필라테스', '축구', '농구', '테니스', '골프', '클라이밍']],
  ['hiking', ['등산', '캠핑', '트레킹', '한강 피크닉', '피크닉']],
  ['hoesik', ['회식', '술자리', '고기', '삼겹살']],
  ['wedding', ['결혼식', '웨딩', '축의금']],
  ['funeral', ['장례식', '조문', '빈소']],
  ['meeting', ['미팅', '회의', '발표', '프레젠테이션', '면접', '인터뷰']],
  ['businessTrip', ['출장']],
  ['travel', ['여행', '놀러', '휴가', '공항', '비행기']],
  ['cafe', ['카페', '커피']],
  ['movie', ['영화', '공연', '콘서트', '뮤지컬', '전시']],
  ['hospital', ['병원', '치과', '검진']],
  ['rain', ['비 와', '비와', '비 온', '우산', '장마']],
  ['cold', ['추워', '추운', '한파', '눈 와', '눈와']],
  ['heat', ['더워', '더운', '폭염']],
  ['photo', ['사진', '촬영', '인생네컷']]
];
const PERSON_ROLES = ['여자친구', '남자친구', '여친', '남친', '부장님', '팀장님', '사장님', '부모님', '어머니', '아버지',
  '엄마', '아빠', '친구들', '친구', '동료', '거래처', '고객', '선배', '후배', '남편', '아내', '와이프',
  '형', '누나', '오빠', '언니', '동생', '아이', '딸', '아들', '할머니', '할아버지'];
const PLACE_KEYWORDS = ['카페', '레스토랑', '식당', '술집', '회사', '학교', '수영장', '헬스장', '바다', '호텔',
  '영화관', '공연장', '병원', '공항', '놀이공원', '공원', '한강', '성수', '홍대', '강남', '을지로', '연남', '이태원', '부산', '제주'];
const IMPORTANT_KEYWORDS = ['크리스마스', '면접', '상견례', '소개팅', '결혼식', '장례식', '생일', '기념일',
  '발표', '중요한', '데이트', '첫 만남', '첫만남', '프로포즈', '졸업식', '입학식'];


/* 데이트 코스 순서 추출 — 동네·활동 수준이면 충분 (정확한 주소·가게명 불필요)
   kind: walk(많이 걸음) / indoor(실내) / dinner(저녁 식사) / night(야외 밤) */
const COURSE_KEYWORDS = [
  ['카페', 'indoor'], ['브런치', 'indoor'], ['점심', 'indoor'], ['디저트', 'indoor'],
  ['영화', 'indoor'], ['전시', 'indoor'], ['쇼핑', 'walk'], ['산책', 'walk'],
  ['한강', 'walk'], ['공원', 'walk'], ['놀이공원', 'walk'], ['등산', 'walk'],
  ['저녁', 'dinner'], ['식사', 'dinner'], ['레스토랑', 'dinner'], ['술', 'dinner'],
  ['야경', 'night'], ['드라이브', 'indoor'], ['공연', 'indoor'], ['수영', 'walk'], ['운동', 'walk']
];
function extractCourse(text) {
  const found = [];
  for (const [word, kind] of COURSE_KEYWORDS) {
    let idx = text.indexOf(word);
    while (idx >= 0) {
      // '저녁' 뒤에 산책/야경이 오면 야외 밤으로 취급
      found.push({ label: word, kind, idx });
      idx = text.indexOf(word, idx + word.length);
    }
  }
  found.sort((a, b) => a.idx - b.idx);
  const steps = [];
  for (const f of found) {
    if (steps.length && steps[steps.length - 1].label === f.label) continue;
    steps.push({ label: f.label, kind: f.kind });
  }
  // 밤/야외 맥락: '밤' 언급 + 야외 단계가 있으면 night로 승격
  if (/밤|야간|저녁 늦게/.test(text)) {
    steps.forEach((st) => { if (st.kind === 'walk') st.kind = 'night'; });
  }
  return steps.length >= 2 ? steps : [];
}


/* 장소 검색어 추출 — 동네+업종, 고유 장소명, "X에서" 패턴.
   상세 주소·가게명을 넣어도 되고, 동네·활동 수준이어도 됩니다. */
const NEIGHBORHOODS = ['성수', '홍대', '강남', '을지로', '연남', '이태원', '압구정', '청담', '여의도',
  '잠실', '건대', '신촌', '합정', '망원', '북촌', '서촌', '익선동', '해운대', '광안리', '서면', '전포'];
const NAMED_PLACES = ['서울숲', '한강공원', '경복궁', '창덕궁', '롯데월드', '코엑스', '더현대', '남산타워',
  '북촌한옥마을', '광화문', '청계천', '올림픽공원', '월드컵공원', '여의도공원', '반포한강공원', '뚝섬한강공원'];
function extractPlaceQuery(text, place) {
  const named = NAMED_PLACES.find((n) => text.includes(n));
  if (named) return named;
  const hood = NEIGHBORHOODS.find((n) => text.includes(n));
  const venue = ['카페', '레스토랑', '식당', '술집', '공원', '전시장', '미술관', '호텔'].find((v) => text.includes(v));
  if (hood && venue) return hood + ' ' + venue;
  if (hood) return hood;
  const m = text.match(/([가-힣A-Za-z0-9]{2,12})(?:에서|으로|로)\s*(?:만나|가|모이|봐)/);
  if (m && !['오늘', '내일', '집', '회사'].includes(m[1])) return m[1];
  if (place && !['집'].includes(place)) return place;
  return '';
}

function extractPerson(text) {
  for (const role of PERSON_ROLES) {
    if (text.includes(role + '랑') || text.includes(role + '이랑') || text.includes(role + '와')
      || text.includes(role + '과') || text.includes(role + '하고') || text.includes(role + ' 만나')
      || text.includes(role + '을 만나') || text.includes(role + '를 만나')) return role;
  }
  // 역할 사전에 없는 이름: "지민이랑", "민수랑" 패턴 (2~3자 + (이)랑/와/과)
  const m = text.match(/([가-힣]{2,3})이랑\s/) || text.match(/([가-힣]{2,3})(?:랑|와|과)\s/);
  if (m && !['오늘', '내일', '모레', '주말', '평일', '매일', '크리스마스'].includes(m[1])) return m[1];
  if (/여자친구|여친/.test(text)) return '여자친구';
  if (/남자친구|남친/.test(text)) return '남자친구';
  return '';
}

const ScheduleParser = {
  isImportant(text, occasion, activities) {
    return IMPORTANT_KEYWORDS.some((w) => text?.includes(w))
      || activities.some((a) => ACTIVITY_RULES[a]?.important)
      || ['interview', 'family', 'blind', 'date'].includes(occasion);
  },
  /* 하루 자연어 → 구조화 결과 */
  parseDay(text, dateIso, specific = '') {
    const t = String(text || '').trim();
    const result = { occasion: null, important: false, person: '', place: '', activities: [], course: [], placeQuery: '', tags: [] };
    if (!t) return result;
    // 요일별 예외가 있으면 반복 일정에 앞서 종류를 결정한다. 원문과 활동은 모두 남긴다.
    const occasionOf = s => OCCASION_KEYWORDS.find(([, words]) => words.some(w => s.includes(w)))?.[0];
    result.occasion = (specific && occasionOf(specific)) || occasionOf(t) || null;
    for (const [act, words] of ACTIVITY_KEYWORDS) {
      if (words.some((w) => t.includes(w))) result.activities.push(act);
    }
    result.person = extractPerson(t);
    result.place = PLACE_KEYWORDS.find((p) => t.includes(p)) || '';
    result.placeQuery = extractPlaceQuery(t, result.place);
    result.important = this.isImportant(t, result.occasion, result.activities);
    // 태그 구성 (사용자 확인·수정용)
    if (result.occasion) result.tags.push({ type: 'occasion', label: (typeof occasionById === 'function' ? occasionById(result.occasion).label : result.occasion) });
    if (result.important) result.tags.push({ type: 'important', label: '중요한 날' });
    if (result.person) result.tags.push({ type: 'person', label: '만나는 사람: ' + result.person });
    if (result.placeQuery || result.place) result.tags.push({ type: 'place', label: '장소: ' + (result.placeQuery || result.place) });
    result.activities.forEach((a) => result.tags.push({ type: 'activity:' + a, label: ACTIVITY_RULES[a].label }));
    result.course = extractCourse(t);
    if (result.course.length >= 2) {
      result.tags.push({ type: 'course', label: '코스: ' + result.course.map((c) => c.label).join(' → ') });
    }
    return result;
  },

  /* 한 주 통째 입력 → 날짜별 구간 텍스트 배분
     예: "월~금 출근, 수요일 회식, 금요일 데이트, 주말은 집에서 쉬어" */
  parseWeek(text, dates) {
    const entries = this.weekEntries(text, dates);
    return Object.fromEntries(Object.entries(entries).map(([date, entry]) => [date, entry.text]));
  },
  weekEntries(text, dates) {
    const t = String(text || '').trim();
    const out = {};
    if (!t || !dates || !dates.length) return out;
    const dowOf = (isoDate) => new Date(isoDate + 'T00:00:00').getDay();
    const byDow = {};
    dates.forEach((d) => { byDow[dowOf(d)] = d; });
    const DOW_NAMES = { '일': 0, '월': 1, '화': 2, '수': 3, '목': 4, '금': 5, '토': 6 };
    const segments = t.split(/[,，\n·]|\s+그리고\s+/).map((s) => s.trim()).filter(Boolean);
    for (const seg of segments) {
      let targets = [];
      let rest = seg;
      const range = seg.match(/([월화수목금토일])(?:요일)?\s*[~\-–]\s*([월화수목금토일])(?:요일)?/);
      const md = seg.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/) || seg.match(/(\d{1,2})\/(\d{1,2})/);
      if (range) {
        let a = DOW_NAMES[range[1]], b = DOW_NAMES[range[2]];
        if (a === 0) a = 7; if (b === 0) b = 7;
        for (let d = a; d <= b; d++) if (byDow[d % 7]) targets.push(byDow[d % 7]);
        rest = seg.replace(range[0], '').replace(/요일/g, '').trim();
      } else if (/주말/.test(seg)) {
        targets = [byDow[6], byDow[0]].filter(Boolean);
        rest = seg.replace(/주말(에는|은|에)?/g, '').trim();
      } else if (/평일/.test(seg)) {
        targets = [1, 2, 3, 4, 5].map((d) => byDow[d]).filter(Boolean);
        rest = seg.replace(/평일(에는|은|에)?/g, '').trim();
      } else if (/매일/.test(seg)) {
        targets = dates.slice();
        rest = seg.replace(/매일/g, '').trim();
      } else if (/크리스마스/.test(seg)) {
        const xmas = dates.find((d) => d.slice(5) === '12-25');
        targets = xmas ? [xmas] : [];
        rest = seg; // 크리스마스 키워드는 중요도 추출에 필요하므로 유지
      } else if (md) {
        const mm = String(md[1]).padStart(2, '0'), dd = String(md[2]).padStart(2, '0');
        const found = dates.find((d) => d.slice(5) === mm + '-' + dd);
        targets = found ? [found] : [];
        rest = seg.replace(md[0], '').trim();
      } else {
        const dowMatch = seg.match(/([월화수목금토일])요일/) || seg.match(/^([월화수목금토일])(?=\s)/);
        if (dowMatch) {
          targets = [byDow[DOW_NAMES[dowMatch[1]]]].filter(Boolean);
          rest = seg.replace(dowMatch[0], '').replace(/^(에는|은|에)\s*/, '').trim();
        } else if (/오늘/.test(seg)) {
          const today = dates.find((d) => d === (typeof todayIso === 'function' ? todayIso() : ''));
          targets = today ? [today] : [];
          rest = seg.replace(/오늘(은|에는|에)?/g, '').trim();
        } else if (/내일/.test(seg)) {
          const today = typeof todayIso === 'function' ? todayIso() : '';
          const idx = dates.indexOf(today);
          targets = idx >= 0 && dates[idx + 1] ? [dates[idx + 1]] : [];
          rest = seg.replace(/내일(은|에는|에)?/g, '').trim();
        }
      }
      if (!targets.length) continue;
      const clean = rest.replace(/^(에는|은|는|에)\s*/, '').trim() || seg;
      for (const date of targets) {
        const entry = out[date] ||= { text: '', specific: '' };
        entry.text = [entry.text, clean].filter(Boolean).join(' ');
        if (targets.length === 1) entry.specific = [entry.specific, clean].filter(Boolean).join(' ');
      }
    }
    return out;
  }
};
