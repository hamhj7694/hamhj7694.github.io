/* ============================================================
   장소 검색 모듈 — 자연어 일정에서 추출한 장소명을 조회해 정리합니다.
   - 기본 제공자: OpenStreetMap Nominatim (API 키 없는 공개 API)
   - 나중에 네이버 지도·카카오맵 API로 교체할 때는 PlaceSearch.search의
     구현만 바꾸면 됩니다. 반환 형태는 그대로 유지하세요.
     search(query) -> { name, address, category, kind, lat, lon, mapUrl } | null
     kind: 'dinner' | 'walk' | 'indoor' | 'formal' | ''  (코디 제약 매핑용)
   - 검색 실패 시 null을 반환하고, 화면은 입력한 장소명 태그와
     지도 검색 링크만으로 폴백합니다 (제품이 깨지지 않음).
   - 개인정보: 사용자가 입력한 장소명만 검색어로 외부 전송됩니다.
   ============================================================ */
'use strict';

const PlaceSearch = {
  provider: 'openstreetmap-nominatim',

  categoryKind(type, cls) {
    const t = String(type || ''), c = String(cls || '');
    if (['restaurant', 'bar', 'pub'].includes(t)) return 'dinner';
    if (['cafe', 'bakery', 'fast_food'].includes(t)) return 'indoor';
    if (['park', 'garden', 'nature_reserve', 'beach', 'peak'].includes(t) || c === 'leisure' && t !== 'sports_centre') return 'walk';
    if (['museum', 'gallery', 'theatre', 'cinema', 'arts_centre', 'library', 'mall', 'department_store'].includes(t)) return 'indoor';
    if (['hotel', 'attraction', 'viewpoint', 'monument', 'castle'].includes(t)) return 'formal';
    if (c === 'amenity' || c === 'shop' || c === 'tourism') return 'indoor';
    return '';
  },
  categoryLabel(type, cls) {
    const map = { cafe: '카페', restaurant: '식당', bar: '술집', pub: '술집', bakery: '베이커리',
      park: '공원', garden: '공원', museum: '전시장·박물관', gallery: '전시장', theatre: '공연장',
      cinema: '영화관', hotel: '호텔', mall: '쇼핑몰', department_store: '백화점',
      attraction: '명소', viewpoint: '전망 명소', beach: '해변', peak: '산' };
    return map[type] || (cls === 'leisure' ? '야외 공간' : cls === 'amenity' ? '장소' : '장소');
  },

  async search(query) {
    const q = String(query || '').trim();
    if (!q) return null;
    try {
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&accept-language=ko&q='
        + encodeURIComponent(q);
      const res = await fetch(url, { headers: { 'Accept': 'application/json' } });
      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data) || !data.length) return null;
      const hit = data[0];
      const name = (hit.name || hit.display_name.split(',')[0] || q).trim();
      return {
        name,
        address: hit.display_name || '',
        category: this.categoryLabel(hit.type, hit.class),
        kind: this.categoryKind(hit.type, hit.class),
        lat: hit.lat, lon: hit.lon,
        mapUrl: 'https://www.openstreetmap.org/?mlat=' + hit.lat + '&mlon=' + hit.lon + '#map=17/' + hit.lat + '/' + hit.lon
      };
    } catch (e) {
      return null; // 오프라인·차단 시 폴백
    }
  },

  /* 검색 실패 폴백: 입력한 장소명 + 지도 검색 링크 */
  fallback(query) {
    return {
      name: query, address: '', category: '', kind: '', fallback: true,
      mapUrl: 'https://map.kakao.com/?q=' + encodeURIComponent(query)
    };
  }
};
