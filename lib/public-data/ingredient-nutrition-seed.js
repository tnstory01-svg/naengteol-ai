/**
 * @file ingredient-nutrition-seed.js
 * @description 식품의약품안전처 식품영양성분 DB(FoodNtrCpntDbInfo02) 오픈API 스펙 및 자취생 핵심 식재료 영양성분·소비기한·보관법 시드 데이터
 * 
 * [식약처 식품영양성분 DB (FoodNtrCpntDbInfo02) 오픈API 스펙 요약]
 * - API 경로: /1471000/FoodNtrCpntDbInfo02/getFoodNtrCpntDbInq02
 * - 주요 파라미터: serviceKey (디코딩 인증키 권장), type=json, pageNo, numOfRows
 * - 응답 구조: body.items (또는 body.items.item) 배열 형태
 * - 주요 필드: FOOD_CD (식품코드), DESC_KOR 또는 FOOD_NM_KR (식품명), GROUP_NM 또는 FOOD_CAT1_NM (식품분류),
 *   SERVING_SIZE (1회제공량), NUTR_CONT1 (열량 kcal), NUTR_CONT2 (탄수화물 g), NUTR_CONT3 (단백질 g), NUTR_CONT4 (지방 g), NUTR_CONT6 (나트륨 mg) 등
 * 
 * [Supabase 무료 한도(500MB) 보호 원칙]
 * - 식약처 원본 영양성분 데이터는 시중 과자, 음료, 가공식품 등을 포함해 20만~30만 건에 달하므로, 
 *   이를 무차별 전수 덤프할 경우 Supabase 무료 플랜 용량 한도(500MB)와 대역폭(5GB)을 순식간에 초과하게 됩니다.
 * - 본 시스템은 자취생이 실제로 자주 요리하고 소비하는 핵심 원재료 및 필수 식품 50여 가지를 엄선한
 *   화이트리스트 기반 선별 적재 원칙을 적용하여, 전체 DB 용량을 3~5MB 이내로 안전하게 유지합니다.
 */

/**
 * 식약처 영양성분/소비기한 소스 메타데이터 정보
 */
export const MFDS_NUTRITION_SOURCE = Object.freeze({
  id: "mfds_food_nutr",
  label: "식품의약품안전처 식품영양성분 DB 및 보관·소비기한 참고기준",
  url: "https://www.data.go.kr/data/15127578/openapi.do"
});

/**
 * 자취생 빈출 핵심 식재료 50개 이상의 영양성분, 권장 소비기한(일), 보관법 시드 배열
 * (storageMethod는 "refrigerated" | "frozen" | "room_temp" 중 하나로 정규화)
 */
export const INGREDIENT_NUTRITION_SEED = Object.freeze([
  {
    ingredientKey: "food-rice",
    foodCode: "D000101",
    ingredientName: "쌀",
    aliases: ["백미", "쌀밥"],
    category: "식량작물",
    servingSizeG: 100,
    caloriesKcal: 356,
    carbsG: 78.0,
    proteinG: 6.5,
    fatG: 0.5,
    sodiumMg: 2,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 365,
    storageTip: "직사광선을 피해 서늘하고 건조한 곳에 밀폐하여 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "food-instant-rice",
    foodCode: "D000102",
    ingredientName: "즉석밥",
    aliases: ["햇반", "오뚜기밥", "공기밥"],
    category: "가공식품",
    servingSizeG: 210,
    caloriesKcal: 315,
    carbsG: 70.0,
    proteinG: 6.0,
    fatG: 0.8,
    sodiumMg: 5,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 270,
    storageTip: "상온 보관 가능하며 개봉 후에는 즉시 섭취하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "food-ramen",
    foodCode: "D000103",
    ingredientName: "봉지라면",
    aliases: ["라면", "유탕면"],
    category: "가공식품",
    servingSizeG: 120,
    caloriesKcal: 500,
    carbsG: 75.0,
    proteinG: 9.0,
    fatG: 18.0,
    sodiumMg: 1700,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 180,
    storageTip: "습기나 직사광선을 피해 서늘한 곳에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "tofu",
    foodCode: "D000104",
    ingredientName: "두부",
    aliases: ["부침두부", "찌개두부", "모두부"],
    category: "두류/가공품",
    servingSizeG: 100,
    caloriesKcal: 84,
    carbsG: 2.8,
    proteinG: 8.5,
    fatG: 4.6,
    sodiumMg: 7,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 4,
    storageTip: "개봉 후 남은 두부는 끓여서 식힌 물에 잠기게 담아 냉장(4°C 이하) 보관하고 매일 물을 갈아줍니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "egg",
    foodCode: "D000105",
    ingredientName: "계란",
    aliases: ["달걀", "특란", "유정란"],
    category: "난류",
    servingSizeG: 50,
    caloriesKcal: 72,
    carbsG: 0.4,
    proteinG: 6.3,
    fatG: 4.8,
    sodiumMg: 70,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 21,
    storageTip: "뾰족한 부분이 아래로 향하도록 하여 냉장고 안쪽에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "pork",
    foodCode: "D000106",
    ingredientName: "돼지고기(삼겹살/앞다리)",
    aliases: ["돼지목살", "삼겹살", "앞다리살"],
    category: "육류",
    servingSizeG: 100,
    caloriesKcal: 242,
    carbsG: 0.0,
    proteinG: 17.2,
    fatG: 18.9,
    sodiumMg: 55,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 3,
    storageTip: "밀폐용기에 담아 냉장 보관하거나 장기 보관 시 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "beef",
    foodCode: "D000107",
    ingredientName: "소고기(우삼겹/국거리)",
    aliases: ["소고기", "한우", "불고기용"],
    category: "육류",
    servingSizeG: 100,
    caloriesKcal: 186,
    carbsG: 0.0,
    proteinG: 20.1,
    fatG: 11.2,
    sodiumMg: 60,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 3,
    storageTip: "키친타올로 핏물을 제거한 후 밀폐하여 냉장 또는 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "chicken-breast",
    foodCode: "D000108",
    ingredientName: "닭가슴살",
    aliases: ["생닭가슴살", "냉동닭가슴살"],
    category: "육류",
    servingSizeG: 100,
    caloriesKcal: 109,
    carbsG: 0.0,
    proteinG: 23.1,
    fatG: 1.2,
    sodiumMg: 65,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 2,
    storageTip: "냉장 보관은 2일 이내 소비하시고, 장기 보관 시 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "canned-tuna",
    foodCode: "D000109",
    ingredientName: "참치캔",
    aliases: ["참치통조림", "동원참치"],
    category: "수산가공품",
    servingSizeG: 100,
    caloriesKcal: 120,
    carbsG: 0.1,
    proteinG: 24.0,
    fatG: 2.5,
    sodiumMg: 350,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 365,
    storageTip: "서늘한 상온에 보관하며, 개봉 후에는 다른 용기에 옮겨 담아 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "spam",
    foodCode: "D000110",
    ingredientName: "스팸(햄)",
    aliases: ["캔햄", "리챔", "프레스햄"],
    category: "육가공품",
    servingSizeG: 100,
    caloriesKcal: 320,
    carbsG: 3.0,
    proteinG: 12.0,
    fatG: 29.0,
    sodiumMg: 840,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 365,
    storageTip: "개봉 전 상온 보관 가능하며, 개봉 후 랩으로 감싸 냉장 보관 후 빠른 소비 권장.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "kimchi",
    foodCode: "D000111",
    ingredientName: "배추김치",
    aliases: ["포기김치", "잘익은김치", "신김치"],
    category: "채소차가공품",
    servingSizeG: 100,
    caloriesKcal: 32,
    carbsG: 5.6,
    proteinG: 2.0,
    fatG: 0.6,
    sodiumMg: 650,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 30,
    storageTip: "김치냉장고 또는 냉장고 안쪽에 밀폐하여 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "onion",
    foodCode: "D000112",
    ingredientName: "양파",
    aliases: ["깐양파", "햇양파"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 36,
    carbsG: 8.5,
    proteinG: 1.1,
    fatG: 0.1,
    sodiumMg: 3,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 14,
    storageTip: "망에 담아 통풍이 잘되는 서늘한 곳에 보관하거나 껍질을 까서 밀폐용기에 담아 냉장 보관.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "green-onion",
    foodCode: "D000113",
    ingredientName: "대파",
    aliases: ["파", "쪽파"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 25,
    carbsG: 5.4,
    proteinG: 1.4,
    fatG: 0.3,
    sodiumMg: 15,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "세척 후 썰어서 밀폐용기나 지퍼백에 담아 냉동 또는 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "garlic",
    foodCode: "D000114",
    ingredientName: "마늘",
    aliases: ["통마늘", "다진마늘", "간마늘"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 123,
    carbsG: 26.5,
    proteinG: 5.9,
    fatG: 0.3,
    sodiumMg: 18,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "다진 마늘은 냉동실에 소분하여 얼려두면 오래 사용할 수 있습니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "potato",
    foodCode: "D000115",
    ingredientName: "감자",
    aliases: ["햇감자", "수미감자"],
    category: "서류",
    servingSizeG: 100,
    caloriesKcal: 77,
    carbsG: 17.5,
    proteinG: 2.1,
    fatG: 0.1,
    sodiumMg: 4,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 20,
    storageTip: "사과와 함께 박스에 보관하면 싹이 트는 것을 억제할 수 있습니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "carrot",
    foodCode: "D000116",
    ingredientName: "당근",
    aliases: ["흙당근", "세척당근"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 37,
    carbsG: 8.7,
    proteinG: 0.9,
    fatG: 0.2,
    sodiumMg: 28,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "흙이 묻은 채로 신문지에 싸서 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "cabbage",
    foodCode: "D000117",
    ingredientName: "양배추",
    aliases: ["적배추", "알배추"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 25,
    carbsG: 5.8,
    proteinG: 1.3,
    fatG: 0.1,
    sodiumMg: 18,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "심지를 도려낸 후 젖은 키친타올을 채워 밀폐용기에 넣으면 신선함이 오래갑니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "bean-sprouts",
    foodCode: "D000118",
    ingredientName: "콩나물",
    aliases: ["찜용콩나물", "일반콩나물"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 30,
    carbsG: 3.8,
    proteinG: 3.5,
    fatG: 1.0,
    sodiumMg: 10,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 4,
    storageTip: "밀폐용기에 담고 물을 채워 냉장 보관하면 물러지는 것을 막을 수 있습니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "mung-bean-sprouts",
    foodCode: "D000119",
    ingredientName: "숙주",
    aliases: ["숙주나물"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 24,
    carbsG: 4.2,
    proteinG: 3.1,
    fatG: 0.2,
    sodiumMg: 6,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 2,
    storageTip: "수분이 쉽게 빠지므로 구매 즉시 물기를 제거하고 밀폐하여 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "zucchini",
    foodCode: "D000120",
    ingredientName: "애호박",
    aliases: ["애호박전", "쥬키니호박"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 38,
    carbsG: 8.0,
    proteinG: 1.6,
    fatG: 0.3,
    sodiumMg: 2,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "꼭지 부위를 제거하고 키친타올로 감싼 뒤 비닐팩에 넣어 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "cucumber",
    foodCode: "D000121",
    ingredientName: "오이",
    aliases: ["백오이", "가시오이"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 11,
    carbsG: 2.6,
    proteinG: 0.7,
    fatG: 0.1,
    sodiumMg: 2,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "물기를 완전히 제거한 후 키친타올에 감싸 밀폐용기에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "radish",
    foodCode: "D000122",
    ingredientName: "무",
    aliases: ["알무", "조선무"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 18,
    carbsG: 4.1,
    proteinG: 0.8,
    fatG: 0.1,
    sodiumMg: 52,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "청(잎사귀) 부분을 잘라낸 후 랩으로 밀봉하여 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "spinach",
    foodCode: "D000123",
    ingredientName: "시금치",
    aliases: ["섬초", "포항초"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 23,
    carbsG: 3.6,
    proteinG: 2.8,
    fatG: 0.4,
    sodiumMg: 35,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 4,
    storageTip: "신문지나 키친타올에 감싸 세워진 상태로 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "broccoli",
    foodCode: "D000124",
    ingredientName: "브로콜리",
    aliases: ["데친브로콜리"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 28,
    carbsG: 5.4,
    proteinG: 3.6,
    fatG: 0.4,
    sodiumMg: 24,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 5,
    storageTip: "살짝 데쳐서 물기를 짠 후 밀폐용기에 담아 냉장 또는 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "enoki-mushroom",
    foodCode: "D000125",
    ingredientName: "팽이버섯",
    aliases: ["팽이"],
    category: "버섯류",
    servingSizeG: 100,
    caloriesKcal: 37,
    carbsG: 7.9,
    proteinG: 2.8,
    fatG: 0.3,
    sodiumMg: 2,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "밑동을 자르지 않은 채로 포장지 채 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "king-oyster-mushroom",
    foodCode: "D000126",
    ingredientName: "새송이버섯",
    aliases: ["새송이"],
    category: "버섯류",
    servingSizeG: 100,
    caloriesKcal: 38,
    carbsG: 8.1,
    proteinG: 3.1,
    fatG: 0.4,
    sodiumMg: 3,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "키친타올로 감싼 후 비닐팩에 넣어 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "cheongyang-pepper",
    foodCode: "D000127",
    ingredientName: "청양고추",
    aliases: ["풋고추", "매운고추"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 32,
    carbsG: 7.0,
    proteinG: 1.8,
    fatG: 0.4,
    sodiumMg: 2,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 10,
    storageTip: "꼭지를 따고 물기를 닦은 후 밀폐용기에 담아 냉장 또는 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "milk",
    foodCode: "D000128",
    ingredientName: "우유",
    aliases: ["흰우유", "저지방우유"],
    category: "유제품",
    servingSizeG: 200,
    caloriesKcal: 130,
    carbsG: 10.0,
    proteinG: 6.5,
    fatG: 7.0,
    sodiumMg: 100,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 10,
    storageTip: "냉장고 문쪽보다는 온도가 일정한 안쪽에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "cheese",
    foodCode: "D000129",
    ingredientName: "슬라이스치즈",
    aliases: ["체다치즈", "모짜렐라치즈"],
    category: "유제품",
    servingSizeG: 20,
    caloriesKcal: 65,
    carbsG: 0.5,
    proteinG: 4.5,
    fatG: 5.0,
    sodiumMg: 180,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 30,
    storageTip: "개봉 후 랩으로 밀봉하여 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "yogurt",
    foodCode: "D000130",
    ingredientName: "요거트",
    aliases: ["플레인요거트", "그릭요거트"],
    category: "유제품",
    servingSizeG: 100,
    caloriesKcal: 60,
    carbsG: 7.0,
    proteinG: 4.0,
    fatG: 2.0,
    sodiumMg: 50,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "밀폐하여 냉장 보관하고 유통기한 내에 섭취하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "butter",
    foodCode: "D000131",
    ingredientName: "버터",
    aliases: ["가염버터", "무염버터"],
    category: "유제품",
    servingSizeG: 10,
    caloriesKcal: 74,
    carbsG: 0.1,
    proteinG: 0.1,
    fatG: 8.2,
    sodiumMg: 60,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 60,
    storageTip: "소분하여 냉동 보관하면 장기간 풍미를 유지할 수 있습니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "pasta-noodle",
    foodCode: "D000132",
    ingredientName: "파스타면",
    aliases: ["스파게티면", "파스타"],
    category: "가공식품",
    servingSizeG: 100,
    caloriesKcal: 360,
    carbsG: 75.0,
    proteinG: 12.0,
    fatG: 1.5,
    sodiumMg: 5,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 730,
    storageTip: "건조하고 서늘한 실온에 밀폐하여 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "noodle",
    foodCode: "D000133",
    ingredientName: "소면/국수",
    aliases: ["국수면", "소면", "중면"],
    category: "가공식품",
    servingSizeG: 100,
    caloriesKcal: 350,
    carbsG: 76.0,
    proteinG: 10.0,
    fatG: 1.0,
    sodiumMg: 450,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 365,
    storageTip: "습기 없는 건조한 곳에 밀폐하여 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "sliced-bread",
    foodCode: "D000134",
    ingredientName: "식빵",
    aliases: ["샌드위치식빵", "모닝빵"],
    category: "베이커리",
    servingSizeG: 50,
    caloriesKcal: 140,
    carbsG: 27.0,
    proteinG: 4.5,
    fatG: 1.5,
    sodiumMg: 230,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 3,
    storageTip: "실온 보관 시 곰팡이가 피기 쉬우므로 남은 것은 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "tortilla",
    foodCode: "D000135",
    ingredientName: "또띠아",
    aliases: ["밀또띠아", "타코피"],
    category: "베이커리",
    servingSizeG: 50,
    caloriesKcal: 150,
    carbsG: 26.0,
    proteinG: 4.0,
    fatG: 3.0,
    sodiumMg: 280,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "밀폐하여 냉장 보관하거나 냉동하여 사용 전 해동하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "rice-cake",
    foodCode: "D000136",
    ingredientName: "떡국떡",
    aliases: ["떡볶이떡", "가락국수떡"],
    category: "곡류가공품",
    servingSizeG: 100,
    caloriesKcal: 230,
    carbsG: 51.0,
    proteinG: 4.5,
    fatG: 0.5,
    sodiumMg: 200,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "개봉 후 곰팡이가 생기기 쉬우므로 즉시 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "dumpling",
    foodCode: "D000137",
    ingredientName: "냉동만두",
    aliases: ["물만두", "교자만두", "군만두"],
    category: "육가공품",
    servingSizeG: 100,
    caloriesKcal: 210,
    carbsG: 25.0,
    proteinG: 8.0,
    fatG: 9.0,
    sodiumMg: 420,
    storageMethod: "frozen",
    recommendedShelfLifeDays: 180,
    storageTip: "냉동실(-18°C 이하)에 밀봉하여 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "fish-cake",
    foodCode: "D000138",
    ingredientName: "사각어묵",
    aliases: ["오뎅", "부산어묵"],
    category: "수산가공품",
    servingSizeG: 100,
    caloriesKcal: 140,
    carbsG: 16.0,
    proteinG: 11.0,
    fatG: 4.0,
    sodiumMg: 600,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "개봉 후 밀폐하여 냉장 보관하시고, 장기 보관 시 냉동하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "pork-cutlet",
    foodCode: "D000139",
    ingredientName: "돈가스",
    aliases: ["냉동돈가스", "치즈돈가스"],
    category: "육가공품",
    servingSizeG: 100,
    caloriesKcal: 260,
    carbsG: 18.0,
    proteinG: 12.0,
    fatG: 15.0,
    sodiumMg: 480,
    storageMethod: "frozen",
    recommendedShelfLifeDays: 180,
    storageTip: "냉동실에 보관하고 기름에 튀기거나 에어프라이어로 조리하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "chicken-nugget",
    foodCode: "D000140",
    ingredientName: "치킨너겟",
    aliases: ["너겟", "용가리너겟"],
    category: "육가공품",
    servingSizeG: 100,
    caloriesKcal: 250,
    carbsG: 14.0,
    proteinG: 13.0,
    fatG: 16.0,
    sodiumMg: 520,
    storageMethod: "frozen",
    recommendedShelfLifeDays: 180,
    storageTip: "냉동 보관하며 에어프라이어에 조리하면 간편합니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "frozen-pizza",
    foodCode: "D000141",
    ingredientName: "냉동피자",
    aliases: ["오뚜기피자", "냉동조리피자"],
    category: "가공식품",
    servingSizeG: 100,
    caloriesKcal: 270,
    carbsG: 30.0,
    proteinG: 11.0,
    fatG: 12.0,
    sodiumMg: 580,
    storageMethod: "frozen",
    recommendedShelfLifeDays: 180,
    storageTip: "냉동실에 보관하고 오븐이나 전자레인지로 조리하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "canned-mackerel",
    foodCode: "D000142",
    ingredientName: "고등어통조림",
    aliases: ["고등어캔"],
    category: "수산가공품",
    servingSizeG: 100,
    caloriesKcal: 195,
    carbsG: 0.0,
    proteinG: 18.5,
    fatG: 13.0,
    sodiumMg: 400,
    storageMethod: "room_temp",
    recommendedShelfLifeDays: 365,
    storageTip: "실온 보관 가능하며 김치찌개나 조림에 활용하기 좋습니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "radish-kimchi",
    foodCode: "D000143",
    ingredientName: "깍두기",
    aliases: ["석박지"],
    category: "채소차가공품",
    servingSizeG: 100,
    caloriesKcal: 30,
    carbsG: 5.2,
    proteinG: 1.8,
    fatG: 0.5,
    sodiumMg: 620,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 30,
    storageTip: "밀폐용기에 담아 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "yeolmu-kimchi",
    foodCode: "D000144",
    ingredientName: "열무김치",
    aliases: ["열무물김치"],
    category: "채소차가공품",
    servingSizeG: 100,
    caloriesKcal: 26,
    carbsG: 4.5,
    proteinG: 1.9,
    fatG: 0.3,
    sodiumMg: 580,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 20,
    storageTip: "시원한 냉장고 안쪽에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "anchovy-stir-fry",
    foodCode: "D000145",
    ingredientName: "멸치볶음",
    aliases: ["잔멸치볶음", "볶음멸치"],
    category: "수산가공품",
    servingSizeG: 50,
    caloriesKcal: 190,
    carbsG: 10.0,
    proteinG: 22.0,
    fatG: 7.0,
    sodiumMg: 850,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 30,
    storageTip: "밀폐용기에 담아 냉장 보관하면 바삭함이 유지됩니다.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "dried-squid",
    foodCode: "D000146",
    ingredientName: "진미채",
    aliases: ["오징어진미채", "진미채무침"],
    category: "수산가공품",
    servingSizeG: 50,
    caloriesKcal: 175,
    carbsG: 18.0,
    proteinG: 20.0,
    fatG: 3.5,
    sodiumMg: 900,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 45,
    storageTip: "밀폐하여 냉장 또는 냉동 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "pickled-radish",
    foodCode: "D000147",
    ingredientName: "단무지",
    aliases: ["김밥단무지", "치킨단무지"],
    category: "채소차가공품",
    servingSizeG: 50,
    caloriesKcal: 20,
    carbsG: 4.8,
    proteinG: 0.2,
    fatG: 0.1,
    sodiumMg: 450,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 14,
    storageTip: "국물과 함께 밀폐하여 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "lettuce",
    foodCode: "D000148",
    ingredientName: "상추",
    aliases: ["꽃상추", "적상추"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 14,
    carbsG: 2.8,
    proteinG: 1.3,
    fatG: 0.2,
    sodiumMg: 6,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 5,
    storageTip: "씻지 않은 상태로 키친타올에 감싸 밀폐용기에 넣고 눕히지 말고 세워 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "perilla-leaves",
    foodCode: "D000149",
    ingredientName: "깻잎",
    aliases: ["참깻잎"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 41,
    carbsG: 7.2,
    proteinG: 4.1,
    fatG: 0.8,
    sodiumMg: 4,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 5,
    storageTip: "꼭지 부분에 물을 적신 키친타올을 대어 밀폐용기에 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "chives",
    foodCode: "D000150",
    ingredientName: "부추",
    aliases: ["솔부추", "영양부추"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 29,
    carbsG: 5.8,
    proteinG: 2.5,
    fatG: 0.4,
    sodiumMg: 8,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 5,
    storageTip: "신문지에 싸서 수분이 마르지 않도록 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "eggplant",
    foodCode: "D000151",
    ingredientName: "가지",
    aliases: ["보라가지"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 16,
    carbsG: 3.8,
    proteinG: 0.8,
    fatG: 0.2,
    sodiumMg: 2,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "수분에 약하므로 키친타올에 감싸 비닐팩에 넣어 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "bok-choy",
    foodCode: "D000152",
    ingredientName: "청경채",
    aliases: ["청경채볶음용"],
    category: "채소류",
    servingSizeG: 100,
    caloriesKcal: 13,
    carbsG: 2.2,
    proteinG: 1.5,
    fatG: 0.2,
    sodiumMg: 40,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 5,
    storageTip: "비닐팩에 작은 구멍을 뚫어 통풍이 되게 한 후 냉장 보관하세요.",
    sourceApi: "mfds_food_nutr"
  },
  {
    ingredientKey: "soft-tofu",
    foodCode: "D000153",
    ingredientName: "순두부",
    aliases: ["봉순두부"],
    category: "두류/가공품",
    servingSizeG: 100,
    caloriesKcal: 50,
    carbsG: 2.0,
    proteinG: 6.0,
    fatG: 2.5,
    sodiumMg: 80,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 3,
    storageTip: "냉장 보관하시고 개봉 후에는 당일 모두 섭취하는 것이 좋습니다.",
    sourceApi: "mfds_food_nutr"
  }
]);

/**
 * 자취 핵심 식재료 화이트리스트 키워드 목록 (20만건 전체 덤프 방지용 필터)
 */
const INGREDIENT_WHITELIST_KEYWORDS = [
  "쌀", "밥", "면", "빵", "떡", "만두", "어묵", "참치", "햄", "닭", "고기",
  "돈육", "우육", "김치", "멸치", "콩나물", "숙주", "양배추", "상추", "깻잎",
  "감자", "당근", "양파", "대파", "파", "애호박", "호박", "오이", "무", "부추",
  "가지", "시금치", "청경채", "브로콜리", "버섯", "마늘", "고추", "계란", "달걀",
  "두부", "순두부", "치즈", "우유", "요거트", "버터"
];

/**
 * 식약처 FoodNtrCpntDbInfo02 원본 행을 정규화합니다.
 * @param {Object} raw - 원본 API 행 데이터
 * @returns {Object|null} 정규화된 영양성분 객체 또는 화이트리스트에 해당하지 않으면 null
 */
export function normalizeMfdsNutritionRow(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const foodName = String(raw.DESC_KOR || raw.FOOD_NM_KR || raw.foodName || "").trim();
  const foodCode = String(raw.FOOD_CD || raw.foodCode || "").trim();

  if (!foodName) {
    return null;
  }

  // 화이트리스트 필터링 (bypassWhitelist가 true가 아닌 경우 키워드 매칭 검사)
  if (!raw.bypassWhitelist) {
    const matched = INGREDIENT_WHITELIST_KEYWORDS.some(keyword => foodName.includes(keyword));
    if (!matched) {
      return null;
    }
  }

  const ingredientKey = foodCode ? `mfds-${foodCode.toLowerCase()}` : `mfds-${Buffer.from(foodName).toString("hex").slice(0, 16)}`;
  const category = String(raw.GROUP_NM || raw.FOOD_CAT1_NM || raw.category || "가공식품").trim();
  const servingSizeG = parseFloat(raw.SERVING_SIZE || raw.servingSizeG || 100) || 100;
  
  const caloriesKcal = parseFloat(raw.NUTR_CONT1 || raw.AMT_NUM1 || raw.caloriesKcal || 0) || 0;
  const carbsG = parseFloat(raw.NUTR_CONT2 || raw.AMT_NUM6 || raw.carbsG || 0) || 0;
  const proteinG = parseFloat(raw.NUTR_CONT3 || raw.AMT_NUM3 || raw.proteinG || 0) || 0;
  const fatG = parseFloat(raw.NUTR_CONT4 || raw.AMT_NUM4 || raw.fatG || 0) || 0;
  const sodiumMg = parseFloat(raw.NUTR_CONT6 || raw.AMT_NUM13 || raw.sodiumMg || 0) || 0;

  return {
    ingredientKey,
    foodCode: foodCode || "D999999",
    ingredientName: foodName,
    aliases: [foodName],
    category,
    servingSizeG,
    caloriesKcal,
    carbsG,
    proteinG,
    fatG,
    sodiumMg,
    storageMethod: "refrigerated",
    recommendedShelfLifeDays: 7,
    storageTip: "밀폐하여 적정 온도(냉장/냉동/상온)에서 보관하세요.",
    sourceApi: "mfds_food_nutr"
  };
}

/**
 * 식약처 오픈API 응답 페이로드를 파싱합니다.
 * @param {string} rawText - API 응답 원본 텍스트
 * @returns {Array<Object>} 파싱된 레코드 배열
 */
export function parseMfdsNutritionPayload(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("parseMfdsNutritionPayload: empty response text");
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith("<") || trimmed.startsWith("<?xml")) {
    const err = new Error("parseMfdsNutritionPayload: received XML response instead of JSON (auth or quota error)");
    err.code = "PUBLIC_API_XML_RESPONSE";
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const syntaxErr = new Error(`parseMfdsNutritionPayload: JSON parse error - ${err.message}`);
    syntaxErr.code = "PUBLIC_API_JSON_PARSE_ERROR";
    throw syntaxErr;
  }

  // 응답 코드 확인
  const header = parsed?.I2790?.HEADER || parsed?.header || {};
  const resultCode = String(header.resultCode || header.RESULT_CODE || "00");
  if (resultCode && resultCode !== "00" && resultCode !== "INFO-000") {
    const apiErr = new Error(`MFDS Nutrition API Error code: ${resultCode} (${header.resultMsg || header.RESULT_MSG || "unknown"})`);
    apiErr.code = "PUBLIC_API_RESPONSE_ERROR";
    throw apiErr;
  }

  const body = parsed?.I2790 || parsed?.body || parsed;
  const items = body?.row || body?.items || body?.items?.item || [];

  if (Array.isArray(items)) {
    return items;
  }
  if (items && typeof items === "object") {
    return [items];
  }

  return [];
}
