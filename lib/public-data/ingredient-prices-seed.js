/**
 * @file ingredient-prices-seed.js
 * @description KAMIS(한국농수산식품유통공사) 농수축산물 일일 소매가격 API 스펙 및 자취생 핵심 식재료 시세 시드 데이터
 * 
 * [KAMIS 일일 소매가격 API 스펙 요약]
 * - API 액션: dailyPriceByCategoryList
 * - 주요 파라메터: p_product_cls_code=01(소매), p_item_category_code(부류코드: 100 식량작물, 200 채소류, 300 축산물, 500 수산물 등), p_cert_key, p_cert_id, p_returntype=json
 * - 응답 구조: parsed.data.error_code ("000" 성공, "001" 결과 없음 등), parsed.data.item (배열)
 * - 개별 품목 행 필드: item_name, kind_name, item_code, unit, dpr1(당일가), dpr2(1일전가), dpr3(1주전가) 등
 * 
 * [Supabase 무료 한도(500MB) 보호 원칙]
 * - 날짜별 히스토리를 누적 INSERT 하는 구조는 데이터 폭증을 유발하여 Supabase 무료 요금제 한도(500MB)를 초과시킵니다.
 * - 본 시스템은 `ingredientKey`를 Primary Key(혹은 UNIQUE 제약)로 하여, 최신 시세 정보로 항상 덮어쓰기(`UPSERT`)하는 방식을 채택합니다.
 * - 이를 통해 테이블 용량을 영구적으로 1MB 미만으로 안전하게 유지합니다.
 */

export const KAMIS_PRICE_SOURCE = Object.freeze({
  id: "kamis_daily_price",
  label: "한국농수산식품유통공사(aT) KAMIS 농수축산물 소매가격",
  url: "https://www.kamis.or.kr/customer/reference/openapi_list.do"
});

/**
 * 40개 이상의 자취 핵심 식재료 시세 시드 배열 (Object.freeze 적용)
 */
export const INGREDIENT_PRICES_SEED = Object.freeze([
  {
    ingredientKey: "food-rice",
    ingredientName: "쌀",
    aliases: ["백미", "쌀밥", "잡곡"],
    category: "식량작물",
    unitLabel: "20kg",
    retailPriceKrw: 52000,
    prevWeekPriceKrw: 51500,
    changeRatePct: 0.97,
    servingCostKrw: 450,
    shoppingItemId: "food-rice",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-instant-rice",
    ingredientName: "즉석밥",
    aliases: ["햇반", "오뚜기밥", "공기밥"],
    category: "가공식품",
    unitLabel: "210g x 1개",
    retailPriceKrw: 1800,
    prevWeekPriceKrw: 1800,
    changeRatePct: 0.00,
    servingCostKrw: 1800,
    shoppingItemId: "food-instant-rice",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-ramen",
    ingredientName: "봉지라면",
    aliases: ["라면", "신라면", "진라면"],
    category: "가공식품",
    unitLabel: "1봉지",
    retailPriceKrw: 900,
    prevWeekPriceKrw: 900,
    changeRatePct: 0.00,
    servingCostKrw: 900,
    shoppingItemId: "food-ramen",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-noodle",
    ingredientName: "소면/국수",
    aliases: ["국수면", "소면", "중면"],
    category: "가공식품",
    unitLabel: "900g",
    retailPriceKrw: 3500,
    prevWeekPriceKrw: 3600,
    changeRatePct: -2.78,
    servingCostKrw: 350,
    shoppingItemId: "food-noodle",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-pasta",
    ingredientName: "파스타면",
    aliases: ["스파게티면", "파스타", "면"],
    category: "가공식품",
    unitLabel: "500g",
    retailPriceKrw: 2800,
    prevWeekPriceKrw: 2800,
    changeRatePct: 0.00,
    servingCostKrw: 560,
    shoppingItemId: "food-pasta",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-eggs",
    ingredientName: "계란",
    aliases: ["달걀", "특란", "계란후라이"],
    category: "축산물",
    unitLabel: "특란 30구",
    retailPriceKrw: 6900,
    prevWeekPriceKrw: 7200,
    changeRatePct: -4.17,
    servingCostKrw: 460,
    shoppingItemId: "food-eggs",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-tofu",
    ingredientName: "두부",
    aliases: ["부침용두부", "찌개용두부", "생식용두부"],
    category: "가공식품",
    unitLabel: "300g",
    retailPriceKrw: 1500,
    prevWeekPriceKrw: 1500,
    changeRatePct: 0.00,
    servingCostKrw: 750,
    shoppingItemId: "food-tofu",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-soft-tofu",
    ingredientName: "순두부",
    aliases: ["순두부찌개용"],
    category: "가공식품",
    unitLabel: "350g",
    retailPriceKrw: 1300,
    prevWeekPriceKrw: 1300,
    changeRatePct: 0.00,
    servingCostKrw: 1300,
    shoppingItemId: null,
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-tuna",
    ingredientName: "참치캔",
    aliases: ["참치", "동원참치", "참기름참치"],
    category: "가공식품",
    unitLabel: "150g",
    retailPriceKrw: 2200,
    prevWeekPriceKrw: 2100,
    changeRatePct: 4.76,
    servingCostKrw: 1100,
    shoppingItemId: "food-tuna",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-kimchi",
    ingredientName: "배추김치",
    aliases: ["김치", "포기김치", "맛김치"],
    category: "가공식품",
    unitLabel: "1kg",
    retailPriceKrw: 8500,
    prevWeekPriceKrw: 8500,
    changeRatePct: 0.00,
    servingCostKrw: 850,
    shoppingItemId: "food-kimchi",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-seaweed",
    ingredientName: "조미김",
    aliases: ["도시락김", "김", "파래김"],
    category: "가공식품",
    unitLabel: "1봉",
    retailPriceKrw: 800,
    prevWeekPriceKrw: 800,
    changeRatePct: 0.00,
    servingCostKrw: 400,
    shoppingItemId: "food-seaweed",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-scallion",
    ingredientName: "대파",
    aliases: ["파", "쪽파"],
    category: "채소류",
    unitLabel: "1단",
    retailPriceKrw: 3200,
    prevWeekPriceKrw: 3000,
    changeRatePct: 6.67,
    servingCostKrw: 320,
    shoppingItemId: "food-scallion",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-onion",
    ingredientName: "양파",
    aliases: ["햇양파", "깐양파"],
    category: "채소류",
    unitLabel: "1kg",
    retailPriceKrw: 2100,
    prevWeekPriceKrw: 2200,
    changeRatePct: -4.55,
    servingCostKrw: 350,
    shoppingItemId: "food-onion",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-potato",
    ingredientName: "감자",
    aliases: ["햇감자", "포테이토"],
    category: "채소류",
    unitLabel: "1kg",
    retailPriceKrw: 3800,
    prevWeekPriceKrw: 3700,
    changeRatePct: 2.70,
    servingCostKrw: 760,
    shoppingItemId: "food-potato",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-carrot",
    ingredientName: "당근",
    aliases: ["흙당근", "세척당근"],
    category: "채소류",
    unitLabel: "1kg",
    retailPriceKrw: 4200,
    prevWeekPriceKrw: 4200,
    changeRatePct: 0.00,
    servingCostKrw: 420,
    shoppingItemId: "food-carrot",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-cabbage",
    ingredientName: "양배추",
    aliases: ["봄동", "샐러드양배추"],
    category: "채소류",
    unitLabel: "1포기",
    retailPriceKrw: 4500,
    prevWeekPriceKrw: 4800,
    changeRatePct: -6.25,
    servingCostKrw: 750,
    shoppingItemId: "food-cabbage",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-lettuce",
    ingredientName: "상추",
    aliases: ["적상추", "꽃상추"],
    category: "채소류",
    unitLabel: "100g",
    retailPriceKrw: 1600,
    prevWeekPriceKrw: 1500,
    changeRatePct: 6.67,
    servingCostKrw: 480,
    shoppingItemId: "food-lettuce",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-sesame-leaf",
    ingredientName: "깻잎",
    aliases: ["참깻잎"],
    category: "채소류",
    unitLabel: "묶음(100장)",
    retailPriceKrw: 2800,
    prevWeekPriceKrw: 2800,
    changeRatePct: 0.00,
    servingCostKrw: 280,
    shoppingItemId: "food-sesame-leaf",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-bean-sprouts",
    ingredientName: "콩나물",
    aliases: ["찜용콩나물", "국민콩나물"],
    category: "채소류",
    unitLabel: "300g",
    retailPriceKrw: 1200,
    prevWeekPriceKrw: 1200,
    changeRatePct: 0.00,
    servingCostKrw: 400,
    shoppingItemId: "food-bean-sprouts",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-mung-bean-sprouts",
    ingredientName: "숙주",
    aliases: ["숙주나물"],
    category: "채소류",
    unitLabel: "300g",
    retailPriceKrw: 1500,
    prevWeekPriceKrw: 1400,
    changeRatePct: 7.14,
    servingCostKrw: 500,
    shoppingItemId: null,
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-zucchini",
    ingredientName: "애호박",
    aliases: ["애호박", "호박"],
    category: "채소류",
    unitLabel: "1개",
    retailPriceKrw: 1900,
    prevWeekPriceKrw: 2000,
    changeRatePct: -5.00,
    servingCostKrw: 950,
    shoppingItemId: "food-zucchini",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-cucumber",
    ingredientName: "오이",
    aliases: ["백오이", "취오이"],
    category: "채소류",
    unitLabel: "5개",
    retailPriceKrw: 4500,
    prevWeekPriceKrw: 4300,
    changeRatePct: 4.65,
    servingCostKrw: 900,
    shoppingItemId: "food-cucumber",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-radish",
    ingredientName: "무",
    aliases: ["가을무", "조선무"],
    category: "채소류",
    unitLabel: "1개",
    retailPriceKrw: 2500,
    prevWeekPriceKrw: 2600,
    changeRatePct: -3.85,
    servingCostKrw: 625,
    shoppingItemId: "food-radish",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-garlic",
    ingredientName: "마늘",
    aliases: ["다진마늘", "통마늘", "깐마늘"],
    category: "채소류",
    unitLabel: "1kg",
    retailPriceKrw: 9800,
    prevWeekPriceKrw: 9800,
    changeRatePct: 0.00,
    servingCostKrw: 490,
    shoppingItemId: "food-garlic",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-chili-pepper",
    ingredientName: "청양고추",
    aliases: ["고추", "풋고추", "홍고추"],
    category: "채소류",
    unitLabel: "100g",
    retailPriceKrw: 1800,
    prevWeekPriceKrw: 1700,
    changeRatePct: 5.88,
    servingCostKrw: 360,
    shoppingItemId: "food-chili-pepper",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-pork",
    ingredientName: "돼지고기",
    aliases: ["삼겹살", "목살", "앞다리살"],
    category: "축산물",
    unitLabel: "500g",
    retailPriceKrw: 13500,
    prevWeekPriceKrw: 13000,
    changeRatePct: 3.85,
    servingCostKrw: 3375,
    shoppingItemId: "food-pork",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-beef",
    ingredientName: "소고기",
    aliases: ["한우", "불고기용", "국거리용"],
    category: "축산물",
    unitLabel: "500g",
    retailPriceKrw: 24000,
    prevWeekPriceKrw: 24000,
    changeRatePct: 0.00,
    servingCostKrw: 6000,
    shoppingItemId: "food-beef",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-chicken",
    ingredientName: "닭가슴살",
    aliases: ["닭고기", "생닭가슴살"],
    category: "축산물",
    unitLabel: "1kg",
    retailPriceKrw: 9500,
    prevWeekPriceKrw: 9500,
    changeRatePct: 0.00,
    servingCostKrw: 1900,
    shoppingItemId: "food-chicken",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-spam",
    ingredientName: "스팸",
    aliases: ["햄", "리챔", "캔햄"],
    category: "가공식품",
    unitLabel: "200g",
    retailPriceKrw: 4200,
    prevWeekPriceKrw: 4200,
    changeRatePct: 0.00,
    servingCostKrw: 2100,
    shoppingItemId: "food-spam",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-fishcake",
    ingredientName: "사각어묵",
    aliases: ["어묵", "오뎅", "부산어묵"],
    category: "가공식품",
    unitLabel: "400g",
    retailPriceKrw: 2500,
    prevWeekPriceKrw: 2500,
    changeRatePct: 0.00,
    servingCostKrw: 830,
    shoppingItemId: "food-fishcake",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-dumpling",
    ingredientName: "만두",
    aliases: ["냉동만두", "교자만두", "물만두"],
    category: "가공식품",
    unitLabel: "800g",
    retailPriceKrw: 6900,
    prevWeekPriceKrw: 6900,
    changeRatePct: 0.00,
    servingCostKrw: 1725,
    shoppingItemId: "food-dumpling",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-rice-cake",
    ingredientName: "떡국떡",
    aliases: ["떡", "떡볶이떡", "조랭이떡"],
    category: "식량작물",
    unitLabel: "1kg",
    retailPriceKrw: 4500,
    prevWeekPriceKrw: 4500,
    changeRatePct: 0.00,
    servingCostKrw: 1125,
    shoppingItemId: "food-rice-cake",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-milk",
    ingredientName: "우유",
    aliases: ["흰우유", "저지방우유"],
    category: "축산물",
    unitLabel: "1L",
    retailPriceKrw: 3000,
    prevWeekPriceKrw: 3000,
    changeRatePct: 0.00,
    servingCostKrw: 750,
    shoppingItemId: "food-milk",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-cheese",
    ingredientName: "치즈",
    aliases: ["체다치즈", "슬라이스치즈", "모짜렐라"],
    category: "축산물",
    unitLabel: "200g(10매)",
    retailPriceKrw: 4500,
    prevWeekPriceKrw: 4500,
    changeRatePct: 0.00,
    servingCostKrw: 900,
    shoppingItemId: "food-cheese",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-butter",
    ingredientName: "버터",
    aliases: ["가염버터", "무가염버터"],
    category: "축산물",
    unitLabel: "450g",
    retailPriceKrw: 9800,
    prevWeekPriceKrw: 9500,
    changeRatePct: 3.16,
    servingCostKrw: 980,
    shoppingItemId: "food-butter",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-bread",
    ingredientName: "식빵",
    aliases: ["우유식빵", "토스트식빵"],
    category: "가공식품",
    unitLabel: "1봉",
    retailPriceKrw: 3200,
    prevWeekPriceKrw: 3200,
    changeRatePct: 0.00,
    servingCostKrw: 800,
    shoppingItemId: "food-bread",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-yogurt",
    ingredientName: "요거트",
    aliases: ["플레인요거트", "그릭요거트"],
    category: "축산물",
    unitLabel: "450g",
    retailPriceKrw: 3500,
    prevWeekPriceKrw: 3500,
    changeRatePct: 0.00,
    servingCostKrw: 875,
    shoppingItemId: "food-yogurt",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-soy-sauce",
    ingredientName: "간장",
    aliases: ["진간장", "국간장", "양조간장"],
    category: "양념류",
    unitLabel: "900ml",
    retailPriceKrw: 4800,
    prevWeekPriceKrw: 4800,
    changeRatePct: 0.00,
    servingCostKrw: 240,
    shoppingItemId: "food-soy-sauce",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-red-pepper-paste",
    ingredientName: "고추장",
    aliases: ["태양초고추장"],
    category: "양념류",
    unitLabel: "1kg",
    retailPriceKrw: 9500,
    prevWeekPriceKrw: 9500,
    changeRatePct: 0.00,
    servingCostKrw: 320,
    shoppingItemId: "food-red-pepper-paste",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-soybean-paste",
    ingredientName: "된장",
    aliases: ["재래식된장", "찌개된장"],
    category: "양념류",
    unitLabel: "1kg",
    retailPriceKrw: 8900,
    prevWeekPriceKrw: 8900,
    changeRatePct: 0.00,
    servingCostKrw: 300,
    shoppingItemId: "food-soybean-paste",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-cooking-oil",
    ingredientName: "식용유",
    aliases: ["콩기름", "카놀라유", "포도씨유"],
    category: "양념류",
    unitLabel: "900ml",
    retailPriceKrw: 5200,
    prevWeekPriceKrw: 5200,
    changeRatePct: 0.00,
    servingCostKrw: 260,
    shoppingItemId: "food-cooking-oil",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  },
  {
    ingredientKey: "food-sesame-oil",
    ingredientName: "참기름",
    aliases: ["들기름", "고소한참기름"],
    category: "양념류",
    unitLabel: "300ml",
    retailPriceKrw: 11000,
    prevWeekPriceKrw: 11000,
    changeRatePct: 0.00,
    servingCostKrw: 550,
    shoppingItemId: "food-sesame-oil",
    sourceApi: "kamis_daily_price",
    priceDate: "2026-12-02"
  }
]);

/**
 * KAMIS 가격 문자열을 숫자로 파싱 (콤마 제거, 유효하지 않으면 null 반환)
 * @param {string|number} val - 원본 가격 문자열 또는 숫자
 * @returns {number|null} 파싱된 정수 또는 null
 */
function parsePrice(val) {
  if (val === undefined || val === null) return null;
  const str = String(val).replace(/,/g, "").trim();
  if (!str || str === "-" || str === "0" || str === "") return null;
  const num = Number(str);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

/**
 * KAMIS API 원본 행을 정규화하여 자취생 물가 스키마 객체로 변환합니다.
 * @param {Object} raw - KAMIS API 응답 개별 아이템 행
 * @param {string} priceDate - 기준 일자 (YYYY-MM-DD)
 * @returns {Object|null} 정규화된 시세 객체 또는 무효한 경우 null
 */
export function normalizeKamisPriceRow(raw, priceDate = "2026-12-02") {
  if (!raw || typeof raw !== "object") return null;

  // 당일가(dpr1) 우선, 없으면 1일전가(dpr2) 폴백
  let retail = parsePrice(raw.dpr1);
  if (retail === null) {
    retail = parsePrice(raw.dpr2);
  }
  if (retail === null) {
    return null; // 유효 가격이 없으면 무효 처리
  }

  // 1주전가(dpr3)
  const prevWeek = parsePrice(raw.dpr3) ?? retail;

  // 등락률 계산 및 소수점 둘째 자리 반올림
  const changeRate = prevWeek > 0 ? Number((((retail - prevWeek) / prevWeek) * 100).toFixed(2)) : 0.0;

  const itemName = String(raw.item_name || raw.kind_name || "식재료").trim();
  const kindName = String(raw.kind_name || "").trim();
  const fullName = kindName && kindName !== itemName ? `${itemName} (${kindName})` : itemName;

  // 영문 kebab-case 고유 키 생성 (코드 또는 이름 기반)
  const codePart = raw.item_code || raw.product_code || Math.random().toString(36).substring(2, 8);
  const ingredientKey = `kamis-${String(codePart).toLowerCase()}`;

  // 단위 및 환산 원가 계산 (1인분 환산: 소매가의 약 1/5 ~ 1/15, 최소 150원 ~ 최대 3500원 클램프)
  const unitLabel = String(raw.unit || "개/단").trim();
  let calculatedServingCost = Math.round(retail / 8);
  if (calculatedServingCost < 150) calculatedServingCost = 150;
  if (calculatedServingCost > 3500) calculatedServingCost = 3500;

  // 카테고리 매핑 (KAMIS category_code 또는 이름 기반)
  let category = "채소류";
  const catCode = String(raw.category_code || "").trim();
  if (catCode === "100") category = "식량작물";
  else if (catCode === "200") category = "채소류";
  else if (catCode === "300") category = "축산물";
  else if (catCode === "500") category = "수산물";
  else if (catCode === "400" || catCode === "600") category = "가공식품";

  return {
    ingredientKey,
    ingredientName: itemName,
    aliases: [fullName, kindName].filter(Boolean),
    category,
    unitLabel,
    retailPriceKrw: retail,
    prevWeekPriceKrw: prevWeek,
    changeRatePct: changeRate,
    servingCostKrw: calculatedServingCost,
    shoppingItemId: null,
    sourceApi: KAMIS_PRICE_SOURCE.id,
    priceDate
  };
}

/**
 * KAMIS API 응답 페이로드를 파싱하여 항목 배열을 반환합니다.
 * @param {string} rawText - API 응답 원본 텍스트
 * @returns {Array<Object>} 품목 배열
 * @throws {Error} XML 응답이거나 에러 응답인 경우
 */
export function parseKamisApiPayload(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("KAMIS API 응답이 비어 있습니다.");
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith("<") || trimmed.startsWith("<?xml")) {
    const err = new Error("KAMIS API가 JSON 대신 XML(또는 에러문)을 반환했습니다.");
    err.code = "PUBLIC_API_XML_RESPONSE";
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const parseErr = new Error(`KAMIS API JSON 파싱 실패: ${err.message}`);
    parseErr.code = "PUBLIC_API_JSON_PARSE_ERROR";
    throw parseErr;
  }

  // 에러 코드 체크 ("000" 성공, "001" 결과 없음 등)
  const errorCode = parsed?.data?.error_code || parsed?.error_code;
  if (errorCode && errorCode !== "000") {
    if (errorCode === "001" || errorCode === "INFO-200") {
      return []; // 결과 없음은 빈 배열 반환
    }
    const apiErr = new Error(`KAMIS API 오류 코드 수신: ${errorCode}`);
    apiErr.code = `KAMIS_ERROR_${errorCode}`;
    throw apiErr;
  }

  const items = parsed?.data?.item || parsed?.item;
  if (Array.isArray(items)) {
    return items;
  }
  if (items && typeof items === "object") {
    return [items];
  }

  return [];
}
