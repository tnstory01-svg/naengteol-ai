/**
 * @file mfds-recipes-seed.js
 * @description 식품의약품안전처 조리식품의 레시피 DB(COOKRCP01) 데이터 시드, 정규화 및 API 파싱 모듈
 * 
 * [식약처 COOKRCP01 API 스펙 요약]
 * - 엔드포인트 패턴: https://openapi.foodsafetykorea.go.kr/api/{KEY}/COOKRCP01/json/{START_IDX}/{END_IDX}
 * - 주요 응답 필드: RCP_SEQ (일련번호), RCP_NM (메뉴명), RCP_PAT2 (분류: 반찬/국&찌개/밥/일품 등),
 *   RCP_WAY2 (조리방법: 볶기/끓이기/굽기 등), INFO_ENG (열량), INFO_CAR (탄수화물),
 *   INFO_PRO (단백질), INFO_FAT (지방), INFO_NA (나트륨), RCP_PARTS_DTLS (재료 정보),
 *   MANUAL01~20 (조리 순서 설명), ATT_FILE_NO_MAIN (대표 이미지 URL)
 * 
 * [Supabase 무료 한도(500MB DB / 5GB 전송량) 보호 원칙]
 * 1. 빈 MANUAL01~20 컬럼 압축: 불필요한 빈 필드나 과도한 공백 데이터를 제거하고 정제된 배열로 압축 저장합니다.
 * 2. 이미지 바이너리 저장 금지: 대용량 이미지 데이터를 직접 저장하지 않고, 식약처 원본의 유효한 http/https 이미지 URL 문자열만 허용합니다(data: URI 등 바이너리/Base64 절대 차단).
 * 3. 배치 UPSERT 및 최적화된 스키마로 불필요한 트래픽과 용량 낭비를 방지합니다.
 */

/**
 * 식약처 조리식품 레시피 오픈API 소스 메타데이터
 */
export const MFDS_RECIPE_SOURCE = Object.freeze({
  id: "mfds_cookrcp01",
  label: "식품의약품안전처 조리식품의 레시피 DB",
  url: "https://www.foodsafetykorea.go.kr/api/openApiInfo.do"
});

/**
 * 24개 이상의 실용적인 한국 자취 1인분 레시피 시드 배열 (Object.freeze 적용)
 */
export const MFDS_RECIPES_SEED = Object.freeze([
  {
    externalId: "mfds-1001",
    sourceApi: "mfds_cookrcp01",
    name: "애호박새우젓볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 12,
    difficulty: "easy",
    servings: 1,
    reason: "애호박과 새우젓만으로 감칠맛을 내는 간단한 자취 밑반찬입니다.",
    requiredIngredients: [
      { name: "애호박", amount: "1/2개(150g)" },
      { name: "새우젓", amount: "1/2큰술(8g)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "식용유", amount: "1작은술(5ml)" }
    ],
    optionalIngredients: [
      { name: "통깨", amount: "약간" },
      { name: "대파", amount: "10g" }
    ],
    equipment: ["프라이팬", "뒤집개", "도마", "칼"],
    steps: [
      "1. 애호박은 깨끗이 씻어 반달 모양으로 0.5cm 두께로 썹니다.",
      "2. 팬에 식용유를 두르고 중불에서 다진마늘과 애호박을 넣고 2분간 볶습니다.",
      "3. 새우젓을 다져서 넣고 골고루 섞어줍니다.",
      "4. 물 2큰술을 넣고 중약불에서 5분간 뚜껑을 덮어 부드럽게 익힌 후 통깨를 뿌려 완성합니다."
    ],
    doneness: "애호박 가장자리가 반투명하게 익고 수분이 자작하게 줄어든 상태",
    nutrition: { caloriesKcal: 115, carbsG: 9.2, proteinG: 4.8, fatG: 6.5, sodiumMg: 420 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1002",
    sourceApi: "mfds_cookrcp01",
    name: "숙주나물무침",
    category: "반찬",
    cookingMethod: "무치기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "아삭한 식감과 풍부한 영양을 자랑하는 초간단 자취 반찬입니다.",
    requiredIngredients: [
      { name: "숙주", amount: "1봉지(200g)" },
      { name: "소금", amount: "1/3작은술(2g)" },
      { name: "참기름", amount: "1/2큰술(4ml)" },
      { name: "다진마늘", amount: "1/3작은술(2g)" }
    ],
    optionalIngredients: [
      { name: "쪽파", amount: "1줄기" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["냄비", "채반", "볼"],
    steps: [
      "1. 숙주는 껍질과 상한 부분을 골라내고 흐르는 물에 2~3회 깨끗이 씻어 채반에 받칩니다.",
      "2. 냄비에 물을 넉넉히 붓고 소금 약간을 넣은 뒤 물이 끓어오르면 숙주를 넣습니다.",
      "3. 센 불에서 1분 30초간 데친 후 찬물에 바로 헹궈 열기를 식히고 물기를 꼭 짭니다.",
      "4. 볼에 숙주와 소금, 다진마늘, 참기름, 통깨를 넣고 가볍게 조물조물 무쳐 완성합니다."
    ],
    doneness: "숙주의 풋내가 사라지고 아삭한 식감이 살아있는 상태",
    nutrition: { caloriesKcal: 68, carbsG: 5.4, proteinG: 4.2, fatG: 3.5, sodiumMg: 280 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1003",
    sourceApi: "mfds_cookrcp01",
    name: "오이부추무침",
    category: "반찬",
    cookingMethod: "무치기",
    cookTimeMinutes: 12,
    difficulty: "easy",
    servings: 1,
    reason: "상큼한 오이와 향긋한 부추가 입맛을 돋우는 즉석 무침입니다.",
    requiredIngredients: [
      { name: "오이", amount: "1/2개(100g)" },
      { name: "부추", amount: "30g" },
      { name: "고춧가루", amount: "1/2큰술(4g)" },
      { name: "식초", amount: "1/2큰술(7ml)" },
      { name: "설탕", amount: "1/3작은술(2g)" },
      { name: "소금", amount: "1/4작은술(1.5g)" }
    ],
    optionalIngredients: [
      { name: "다진마늘", amount: "1/4작은술" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["도마", "칼", "볼"],
    steps: [
      "1. 오이는 소금으로 껍질을 문질러 씻은 뒤 반달썰기 하고, 부추는 4cm 길이로 썹니다.",
      "2. 볼에 오이와 소금을 넣고 5분간 절인 후 물기를 살짝 짭니다.",
      "3. 절인 오이에 고춧가루, 식초, 설탕, 다진마늘을 넣고 먼저 버무려 색을 냅니다.",
      "4. 부추와 통깨를 넣고 풋내가 나지 않도록 살살 버무려 완성합니다."
    ],
    doneness: "양념이 골고루 배고 오이가 아삭하게 절여진 상태",
    nutrition: { caloriesKcal: 75, carbsG: 12.1, proteinG: 2.3, fatG: 1.1, sodiumMg: 350 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1004",
    sourceApi: "mfds_cookrcp01",
    name: "두부간장조림",
    category: "반찬",
    cookingMethod: "조리기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "냉장고 속 필수 식재료 두부로 짭조름하게 만드는 밥도둑 반찬입니다.",
    requiredIngredients: [
      { name: "두부", amount: "1/2모(200g)" },
      { name: "간장", amount: "1.5큰술(22ml)" },
      { name: "설탕", amount: "1/2작은술(3g)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "참기름", amount: "1작은술(5ml)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "15g" },
      { name: "홍고추", amount: "약간" },
      { name: "물", amount: "3큰술" }
    ],
    equipment: ["프라이팬", "뒤집개"],
    steps: [
      "1. 두부는 1cm 두께로 네모나게 썰어 키친타월로 물기를 제거합니다.",
      "2. 팬에 식용유를 두르고 중불에서 두부 양면이 노릇해질 때까지 4~5분간 부칩니다.",
      "3. 간장, 설탕, 다진마늘, 물을 섞어 양념장을 만듭니다.",
      "4. 부어둔 두부 위에 양념장을 끼얹고 약불에서 5분간 국물이 자작해지도록 조린 뒤 참기름을 둘러 마무리합니다."
    ],
    doneness: "두부 겉면에 간장 양념이 배어들고 바닥에 국물이 자작하게 남은 상태",
    nutrition: { caloriesKcal: 195, carbsG: 6.5, proteinG: 14.2, fatG: 12.8, sodiumMg: 510 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1005",
    sourceApi: "mfds_cookrcp01",
    name: "감자채볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "고소하고 담백하게 볶아내는 남녀노소 인기 만점 밑반찬입니다.",
    requiredIngredients: [
      { name: "감자", amount: "1개(150g)" },
      { name: "양파", amount: "1/4개(50g)" },
      { name: "소금", amount: "1/3작은술(2g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "당근", amount: "20g" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 감자와 양파, 당근을 얇은 채로 썹니다.",
      "2. 썬 감자는 찬물에 10분간 담가 전분기를 뺀 후 체에 받쳐 물기를 완전히 제거합니다.",
      "3. 팬에 식용유를 두르고 중불에서 감자채와 당근채를 먼저 넣고 3분간 볶습니다.",
      "4. 양파채와 소금을 넣고 감자가 투명하고 부드럽게 익을 때까지 5~7분간 달달 볶아 완성합니다."
    ],
    doneness: "감자채가 부드럽게 익고 투명해진 상태",
    nutrition: { caloriesKcal: 160, carbsG: 22.4, proteinG: 3.1, fatG: 6.8, sodiumMg: 380 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1006",
    sourceApi: "mfds_cookrcp01",
    name: "콩나물김치국",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "시원하고 얼큰한 국물이 해장으로도 제격인 초간단 국입니다.",
    requiredIngredients: [
      { name: "콩나물", amount: "1줌(100g)" },
      { name: "배추김치", amount: "1/4컵(60g)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "국간장", amount: "1/2큰술(7ml)" },
      { name: "물", amount: "2컵(400ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "15g" },
      { name: "고춧가루", amount: "1/2작은술" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 콩나물은 씻고, 배추김치는 먹기 좋은 크기로 송송 썹니다.",
      "2. 냄비에 물 2컵과 썰어둔 김치를 넣고 센 불에서 5분간 끓입니다.",
      "3. 국물이 끓어오르면 콩나물을 넣고 뚜껑을 연 채로 4분간 끓여 비린내를 날립니다.",
      "4. 다진마늘과 국간장, 대파를 넣고 한소끔 더 끓여 완성합니다."
    ],
    doneness: "콩나물이 아삭하게 잘 익고 김치 국물이 시원하게 우러난 상태",
    nutrition: { caloriesKcal: 65, carbsG: 9.8, proteinG: 5.1, fatG: 1.2, sodiumMg: 620 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1007",
    sourceApi: "mfds_cookrcp01",
    name: "팽이버섯전",
    category: "반찬",
    cookingMethod: "굽기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "저렴한 팽이버섯으로 쫄깃하고 고소한 식감을 살린 초간단 전입니다.",
    requiredIngredients: [
      { name: "팽이버섯", amount: "1봉지(100g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "소금", amount: "1/4작은술(1.5g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "쪽파", amount: "10g" },
      { name: "홍고추", amount: "약간" }
    ],
    equipment: ["도마", "칼", "볼", "프라이팬", "뒤집개"],
    steps: [
      "1. 팽이버섯은 밑동을 잘라내고 2등분으로 썬 뒤 결대로 살짝 뜯어줍니다.",
      "2. 볼에 계란을 풀고 소금과 송송 썬 쪽파를 섞습니다.",
      "3. 팽이버섯을 계란물에 듬뿍 적셔줍니다.",
      "4. 팬에 식용유를 두르고 한 숟가락씩 먹기 좋게 떠서 중약불에서 노릇하게 양면을 부쳐 완성합니다."
    ],
    doneness: "계란옷이 노릇하게 익고 버섯의 숨이 적당히 죽은 상태",
    nutrition: { caloriesKcal: 130, carbsG: 6.2, proteinG: 7.8, fatG: 8.5, sodiumMg: 340 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1008",
    sourceApi: "mfds_cookrcp01",
    name: "가지간장볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 12,
    difficulty: "easy",
    servings: 1,
    reason: "부드러운 가지에 단짠 양념이 쏙 배어 밥과 함께 먹기 좋은 반찬입니다.",
    requiredIngredients: [
      { name: "가지", amount: "1개(120g)" },
      { name: "간장", amount: "1큰술(15ml)" },
      { name: "올리고당", amount: "1/2큰술(7g)" },
      { name: "다진마늘", amount: "1/3작은술(2g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "10g" },
      { name: "참기름", amount: "1작은술" }
    ],
    equipment: ["도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 가지는 깨끗이 씻어 꼭지를 떼고 어슷하게 0.8cm 두께로 썹니다.",
      "2. 팬에 식용유를 두르고 중불에서 가지를 넣고 2분간 살짝 볶아 숨을 죽입니다.",
      "3. 간장, 올리고당, 다진마늘을 섞은 양념장을 넣고 골고루 볶습니다.",
      "4. 양념이 가지에 고루 배어들면 대파를 넣고 1분간 더 볶은 뒤 참기름으로 마무리합니다."
    ],
    doneness: "가지가 부드럽게 숨이 죽고 양념이 촉촉하게 스며든 상태",
    nutrition: { caloriesKcal: 110, carbsG: 9.5, proteinG: 1.8, fatG: 7.9, sodiumMg: 410 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1009",
    sourceApi: "mfds_cookrcp01",
    name: "어묵매콤볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 12,
    difficulty: "easy",
    servings: 1,
    reason: "매콤달콤한 양념으로 볶아낸 자취생 최애 밑반찬 어묵볶음입니다.",
    requiredIngredients: [
      { name: "사각어묵", amount: "2장(100g)" },
      { name: "양파", amount: "1/4개(50g)" },
      { name: "고추장", amount: "1/2큰술(10g)" },
      { name: "간장", amount: "1/2큰술(7ml)" },
      { name: "올리고당", amount: "1/2큰술(7g)" },
      { name: "식용유", amount: "1작은술(5ml)" }
    ],
    optionalIngredients: [
      { name: "다진마늘", amount: "1/3작은술" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 사각어묵은 먹기 좋은 한 입 크기로 네모지게 썰고, 양파는 채 썹니다.",
      "2. 팬에 식용유를 두르고 양파를 먼저 볶아 향을 냅니다.",
      "3. 어묵을 넣고 고추장, 간장, 올리고당, 다진마늘을 넣어 중약불에서 타지 않게 볶습니다.",
      "4. 물 2큰술을 살짝 부어가며 어묵이 말랑해질 때까지 3분간 볶은 뒤 통깨를 뿌립니다."
    ],
    doneness: "어묵이 말랑해지고 매콤한 양념이 골고루 코팅된 상태",
    nutrition: { caloriesKcal: 175, carbsG: 14.5, proteinG: 8.2, fatG: 9.1, sodiumMg: 530 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1010",
    sourceApi: "mfds_cookrcp01",
    name: "소고기미역국",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 25,
    difficulty: "medium",
    servings: 1,
    reason: "진하고 깊은 국물 맛이 일품인 생일 및 보양식 미역국입니다.",
    requiredIngredients: [
      { name: "소고기(국거리)", amount: "50g" },
      { name: "불린미역", amount: "1컵(100g)" },
      { name: "참기름", amount: "1큰술(15ml)" },
      { name: "국간장", amount: "1큰술(15ml)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "물", amount: "2.5컵(500ml)" }
    ],
    optionalIngredients: [
      { name: "소금", amount: "약간" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 건미역은 물에 10분간 불린 후 바락바락 씻어 먹기 좋은 길이로 썹니다.",
      "2. 냄비에 참기름을 두르고 소고기와 불린 미역을 넣고 고기가 익을 때까지 3분간 볶습니다.",
      "3. 국간장과 다진마늘을 넣고 골고루 볶아줍니다.",
      "4. 물 2.5컵을 붓고 센 불에서 끓이다가 중불로 줄여 15분간 깊게 푹 끓여 완성합니다."
    ],
    doneness: "미역이 부드럽게 퍼지고 국물이 뽀얗게 우러난 상태",
    nutrition: { caloriesKcal: 180, carbsG: 6.8, proteinG: 12.4, fatG: 11.5, sodiumMg: 590 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1011",
    sourceApi: "mfds_cookrcp01",
    name: "닭가슴살양배추볶음",
    category: "일품",
    cookingMethod: "볶기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "단백질과 식이섬유가 풍부해 가볍고 건강하게 즐기는 한 끼입니다.",
    requiredIngredients: [
      { name: "닭가슴살", amount: "1쪽(100g)" },
      { name: "양배추", amount: "2줌(120g)" },
      { name: "굴소스", amount: "1큰술(15ml)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "식용유", amount: "1작은술(5ml)" }
    ],
    optionalIngredients: [
      { name: "후추", amount: "약간" },
      { name: "대파", amount: "10g" }
    ],
    equipment: ["도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 닭가슴살과 양배추는 한 입 크기로 먹기 좋게 썹니다.",
      "2. 팬에 식용유를 두르고 다진마늘과 닭가슴살을 넣어 겉면이 하얗게 익을 때까지 볶습니다.",
      "3. 양배추를 넣고 숨이 살짝 죽을 때까지 함께 볶습니다.",
      "4. 굴소스와 후추를 넣고 센 불에서 빠르게 볶아내어 완성합니다."
    ],
    doneness: "닭가슴살이 완전히 익고 양배추가 아삭하게 숨이 죽은 상태",
    nutrition: { caloriesKcal: 210, carbsG: 9.2, proteinG: 26.5, fatG: 7.2, sodiumMg: 540 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1012",
    sourceApi: "mfds_cookrcp01",
    name: "부추계란볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "초고속으로 완성되는 향긋하고 부드러운 부추 계란 요리입니다.",
    requiredIngredients: [
      { name: "계란", amount: "2개(100g)" },
      { name: "부추", amount: "40g" },
      { name: "소금", amount: "1/4작은술(1.5g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "참기름", amount: "1작은술" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["볼", "젓가락", "프라이팬", "뒤집개"],
    steps: [
      "1. 부추는 3cm 길이로 썰고, 볼에 계란을 깨어 소금과 함께 잘 풀어줍니다.",
      "2. 팬에 식용유를 두르고 중불에서 풀어둔 계란물을 부어 스크램블 에그를 만들어 줍니다.",
      "3. 계란이 80% 정도 익으면 썰어둔 부추를 넣습니다.",
      "4. 센 불에서 30초간 빠르게 볶은 후 참기름을 두르고 불을 끕니다."
    ],
    doneness: "계란은 촉촉하고 부추는 숨이 살짝 죽은 상태",
    nutrition: { caloriesKcal: 175, carbsG: 2.1, proteinG: 13.8, fatG: 12.5, sodiumMg: 360 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1013",
    sourceApi: "mfds_cookrcp01",
    name: "참치김치찌개",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 20,
    difficulty: "easy",
    servings: 1,
    reason: "자취생의 영원한 소울푸드, 실패 없는 참치김치찌개입니다.",
    requiredIngredients: [
      { name: "참치캔", amount: "1캔(100g)" },
      { name: "배추김치", amount: "1컵(120g)" },
      { name: "대파", amount: "15g" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "고춧가루", amount: "1/2큰술(4g)" },
      { name: "물", amount: "1.5컵(300ml)" }
    ],
    optionalIngredients: [
      { name: "설탕", amount: "1/3작은술(신맛 조절용)" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 냄비에 송송 썬 김치와 참치캔 기름을 살짝 넣어 2분간 볶아줍니다.",
      "2. 물 1.5컵과 참치 살코기를 넣고 센 불에서 끓입니다.",
      "3. 국물이 끓어오르면 다진마늘, 고춧가루, 설탕을 넣고 중불로 줄여 10분간 끓입니다.",
      "4. 대파를 썰어 넣고 한소끔 더 끓여 완성합니다."
    ],
    doneness: "김치가 푹 익고 칼칼한 참치 기름이 국물에 잘 어우러진 상태",
    nutrition: { caloriesKcal: 230, carbsG: 8.5, proteinG: 16.2, fatG: 15.1, sodiumMg: 680 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1014",
    sourceApi: "mfds_cookrcp01",
    name: "순두부계란탕",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "자극적이지 않고 부드럽게 속을 달래주는 맑은 순두부탕입니다.",
    requiredIngredients: [
      { name: "순두부", amount: "1/2봉지(200g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "국간장", amount: "1/2큰술(7ml)" },
      { name: "다진마늘", amount: "1/4작은술(2g)" },
      { name: "물", amount: "1.5컵(300ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "10g" },
      { name: "소금", amount: "약간" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 냄비에 물 1.5컵을 붓고 순두부를 큼직하게 숟가락으로 떠서 넣습니다.",
      "2. 국간장과 다진마늘을 넣고 센 불에서 끓입니다.",
      "3. 국물이 끓으면 풀어놓은 계란물을 원을 그리며 붓습니다.",
      "4. 대파를 넣고 30초간 끓인 뒤 소금으로 간을 맞춰 완성합니다."
    ],
    doneness: "순두부가 따뜻하게 데워지고 계란이 부드럽게 익은 상태",
    nutrition: { caloriesKcal: 125, carbsG: 4.1, proteinG: 11.5, fatG: 7.2, sodiumMg: 450 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1015",
    sourceApi: "mfds_cookrcp01",
    name: "양파간장절임덮밥",
    category: "일품",
    cookingMethod: "조리기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "달고 짭조름한 양파 조림에 계란을 얹어 먹는 든든한 한 그릇 요리입니다.",
    requiredIngredients: [
      { name: "양파", amount: "1개(150g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "간장", amount: "1.5큰술(22ml)" },
      { name: "설탕", amount: "1/2큰술(6g)" },
      { name: "물", amount: "1/2컵(100ml)" },
      { name: "밥", amount: "1공기(200g)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "15g" },
      { name: "참기름", amount: "1작은술" }
    ],
    equipment: ["프라이팬", "주걱"],
    steps: [
      "1. 양파는 도톰하게 채 썰고 대파도 송송 썹니다.",
      "2. 팬에 간장, 설탕, 물, 양파를 넣고 중불에서 5분간 양파가 투명해질 때까지 조립니다.",
      "3. 풀어놓은 계란물을 양파 주변으로 부어줍니다.",
      "4. 계란이 반숙 상태가 되면 밥 위에 그대로 얹고 참기름을 둘러 완성합니다."
    ],
    doneness: "양파가 흐물흐물하게 익고 간장소스가 자작하게 졸아든 상태",
    nutrition: { caloriesKcal: 380, carbsG: 65.2, proteinG: 10.5, fatG: 8.1, sodiumMg: 590 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1016",
    sourceApi: "mfds_cookrcp01",
    name: "새송이버섯버터구이",
    category: "반찬",
    cookingMethod: "굽기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "버터의 풍미와 버섯의 쫄깃한 식감이 일품인 고급스러운 반찬입니다.",
    requiredIngredients: [
      { name: "새송이버섯", amount: "2개(150g)" },
      { name: "버터", amount: "1조각(15g)" },
      { name: "소금", amount: "1/4작은술(1.5g)" },
      { name: "후추", amount: "약간" }
    ],
    optionalIngredients: [
      { name: "파슬리가루", amount: "약간" }
    ],
    equipment: ["도마", "칼", "프라이팬", "집게"],
    steps: [
      "1. 새송이버섯은 0.7cm 두께로 동글동글하게 썹니다.",
      "2. 팬을 달군 후 버터를 녹여줍니다.",
      "3. 썬 새송이버섯을 팬에 올리고 중약불에서 노릇하게 앞뒤로 굽습니다.",
      "4. 소금과 후추를 골고루 뿌려 간을 한 뒤 접시에 담아 완성합니다."
    ],
    doneness: "버섯 단면에 버터가 잘 스며들고 노릇하게 구워진 상태",
    nutrition: { caloriesKcal: 140, carbsG: 7.5, proteinG: 3.8, fatG: 11.2, sodiumMg: 390 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1017",
    sourceApi: "mfds_cookrcp01",
    name: "감자계란국",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "포슬포슬한 감자와 계란이 어우러져 아침 식사로 좋은 맑은 국입니다.",
    requiredIngredients: [
      { name: "감자", amount: "1/2개(80g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "국간장", amount: "1/2큰술(7ml)" },
      { name: "다진마늘", amount: "1/4작은술(2g)" },
      { name: "물", amount: "1.5컵(300ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "10g" },
      { name: "소금", amount: "약간" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 감자는 한 입 크기로 납작하게 썰고, 대파는 송송 썹니다.",
      "2. 냄비에 물 1.5컵과 감자, 국간장을 넣고 센 불에서 8분간 끓입니다.",
      "3. 감자가 투명하게 익으면 풀어둔 계란물을 부어줍니다.",
      "4. 대파를 넣고 1분간 더 끓인 뒤 소금으로 간을 맞춰 완성합니다."
    ],
    doneness: "감자가 부드럽게 익고 국물이 깔끔하게 우러난 상태",
    nutrition: { caloriesKcal: 115, carbsG: 14.2, proteinG: 6.8, fatG: 3.9, sodiumMg: 410 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1018",
    sourceApi: "mfds_cookrcp01",
    name: "깻잎참치전",
    category: "반찬",
    cookingMethod: "굽기",
    cookTimeMinutes: 15,
    difficulty: "medium",
    servings: 1,
    reason: "향긋한 깻잎 속에 참치 속소를 채워 노릇하게 부쳐낸 명절 느낌 반찬입니다.",
    requiredIngredients: [
      { name: "깻잎", amount: "6장" },
      { name: "참치캔", amount: "1/2캔(50g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "부침가루", amount: "1큰술(10g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "다진마늘", amount: "1/3작은술" },
      { name: "소금", amount: "약간" }
    ],
    equipment: ["도마", "볼", "프라이팬", "뒤집개"],
    steps: [
      "1. 참치캔은 기름기를 꾹 짜내고 다진마늘과 함께 볼에 섞어 소를 만듭니다.",
      "2. 깻잎은 반으로 접어 안쪽에 부침가루를 살짝 묻힌 뒤 참치소를 채워 반으로 접습니다.",
      "3. 속을 채운 깻잎에 부침가루를 얇게 입힌 후 풀어둔 계란물에 적십니다.",
      "4. 팬에 식용유를 두르고 중약불에서 노릇하게 앞뒤로 부쳐 완성합니다."
    ],
    doneness: "계란옷이 노릇하게 익고 깻잎 향이 은은하게 퍼지는 상태",
    nutrition: { caloriesKcal: 185, carbsG: 8.5, proteinG: 14.2, fatG: 10.8, sodiumMg: 430 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1019",
    sourceApi: "mfds_cookrcp01",
    name: "무생채비빔밥",
    category: "일품",
    cookingMethod: "무치기",
    cookTimeMinutes: 12,
    difficulty: "easy",
    servings: 1,
    reason: "새콤달콤 아삭한 무생채에 밥과 계란후라이를 비벼 먹는 별미입니다.",
    requiredIngredients: [
      { name: "무", amount: "1토막(120g)" },
      { name: "고춧가루", amount: "1/2큰술(4g)" },
      { name: "식초", amount: "1/2큰술(7ml)" },
      { name: "설탕", amount: "1/2큰술(6g)" },
      { name: "소금", amount: "1/4작은술(1.5g)" },
      { name: "밥", amount: "1공기(200g)" }
    ],
    optionalIngredients: [
      { name: "계란후라이", amount: "1개" },
      { name: "참기름", amount: "1큰술" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["도마", "칼", "볼", "숟가락"],
    steps: [
      "1. 무는 얇게 채 썹니다.",
      "2. 볼에 채 썬 무와 소금을 넣고 5분간 절인 후 물기를 가볍게 짭니다.",
      "3. 고춧가루, 식초, 설탕을 넣고 조물조물 무쳐 무생채를 만듭니다.",
      "4. 그릇에 밥을 담고 무생채와 계란후라이, 참기름, 통깨를 올려 비벼 먹습니다."
    ],
    doneness: "무생채가 새콤달콤하게 절여지고 밥과 조화롭게 어우러진 상태",
    nutrition: { caloriesKcal: 310, carbsG: 62.5, proteinG: 7.8, fatG: 3.5, sodiumMg: 490 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1020",
    sourceApi: "mfds_cookrcp01",
    name: "청경채굴소스볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "아삭한 청경채를 굴소스로 감칠맛 있게 볶아내는 초간단 중식풍 반찬입니다.",
    requiredIngredients: [
      { name: "청경채", amount: "2포기(100g)" },
      { name: "굴소스", amount: "1/2큰술(8ml)" },
      { name: "다진마늘", amount: "1/3작은술(2g)" },
      { name: "식용유", amount: "1작은술(5ml)" }
    ],
    optionalIngredients: [
      { name: "참기름", amount: "1작은술" },
      { name: "통깨", amount: "약간" }
    ],
    equipment: ["도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 청경채는 깨끗이 씻어 큰 것은 길게 2등분 또는 4등분으로 썹니다.",
      "2. 팬에 식용유를 두르고 다진마늘을 볶아 향을 냅니다.",
      "3. 청경채를 넣고 센 불에서 2분간 빠르게 볶습니다.",
      "4. 굴소스를 넣고 1분간 살짝 볶은 후 참기름을 둘러 마무리합니다."
    ],
    doneness: "청경채 줄기는 아삭하고 잎은 부드럽게 숨이 죽은 상태",
    nutrition: { caloriesKcal: 75, carbsG: 5.2, proteinG: 2.1, fatG: 5.1, sodiumMg: 390 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1021",
    sourceApi: "mfds_cookrcp01",
    name: "브로콜리마늘볶음",
    category: "반찬",
    cookingMethod: "볶기",
    cookTimeMinutes: 10,
    difficulty: "easy",
    servings: 1,
    reason: "비타민이 풍부한 브로콜리를 편마늘과 함께 고소하게 볶아낸 반찬입니다.",
    requiredIngredients: [
      { name: "브로콜리", amount: "1/2송이(100g)" },
      { name: "마늘", amount: "3쪽(20g)" },
      { name: "소금", amount: "1/4작은술(1.5g)" },
      { name: "식용유", amount: "1큰술(15ml)" }
    ],
    optionalIngredients: [
      { name: "굴소스", amount: "1/2작은술" },
      { name: "참기름", amount: "1작은술" }
    ],
    equipment: ["냄비", "도마", "칼", "프라이팬", "뒤집개"],
    steps: [
      "1. 브로콜리는 한 입 크기로 송이송이 떼어내고, 마늘은 편으로 썹니다.",
      "2. 끓는 물에 소금을 살짝 넣고 브로콜리를 1분간 데친 후 찬물에 헹굽니다.",
      "3. 팬에 식용유를 두르고 편마늘을 노릇하게 볶아 마늘 기름을 냅니다.",
      "4. 데친 브로콜리를 넣고 소금(또는 굴소스)을 더해 센 불에서 2분간 볶아 완성합니다."
    ],
    doneness: "마늘이 노릇하고 브로콜리가 아삭하게 볶아진 상태",
    nutrition: { caloriesKcal: 110, carbsG: 7.8, proteinG: 4.1, fatG: 7.5, sodiumMg: 350 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1022",
    sourceApi: "mfds_cookrcp01",
    name: "시금치된장국",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "구수한 된장과 달달한 시금치가 어우러져 속이 편안해지는 국입니다.",
    requiredIngredients: [
      { name: "시금치", amount: "1줌(80g)" },
      { name: "된장", amount: "1큰술(15g)" },
      { name: "다진마늘", amount: "1/3작은술(2g)" },
      { name: "물", amount: "1.5컵(300ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "10g" },
      { name: "멸치다시마육수", amount: "1.5컵" }
    ],
    equipment: ["냄비", "국자", "체"],
    steps: [
      "1. 시금치는 뿌리를 다듬고 깨끗이 씻어 먹기 좋게 2등분 합니다.",
      "2. 냄비에 물 1.5컵(또는 육수)을 붓고 된장을 체에 풀어가며 풉니다.",
      "3. 다진마늘을 넣고 국물이 끓어오르면 시금치를 넣습니다.",
      "4. 중불에서 5분간 끓인 후 대파를 넣고 한소끔 더 끓여 완성합니다."
    ],
    doneness: "된장 국물이 구수하게 우러나고 시금치가 부드럽게 익은 상태",
    nutrition: { caloriesKcal: 85, carbsG: 9.5, proteinG: 5.8, fatG: 2.4, sodiumMg: 580 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1023",
    sourceApi: "mfds_cookrcp01",
    name: "돼지고기고추장찌개",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 25,
    difficulty: "medium",
    servings: 1,
    reason: "칼칼하고 진한 고추장 국물에 돼지고기와 감자가 듬뿍 들어간 찌개입니다.",
    requiredIngredients: [
      { name: "돼지고기(찌개용)", amount: "70g" },
      { name: "감자", amount: "1/2개(80g)" },
      { name: "양파", amount: "1/4개(50g)" },
      { name: "고추장", amount: "1큰술(15g)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "물", amount: "1.5컵(300ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "15g" },
      { name: "청양고추", amount: "1/2개" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 감자와 양파는 한 입 크기로 깍둑 썰고, 돼지고기는 먹기 좋게 준비합니다.",
      "2. 냄비에 돼지고기와 고추장을 넣고 중불에서 2분간 가볍게 볶아줍니다.",
      "3. 물 1.5컵과 썰어둔 감자를 넣고 센 불에서 끓입니다.",
      "4. 국물이 끓으면 양파, 다진마늘, 청양고추, 대파를 넣고 감자가 익을 때까지 12분간 끓여 완성합니다."
    ],
    doneness: "돼지고기가 푹 익고 감자가 포슬포슬하며 국물이 걸쭉해진 상태",
    nutrition: { caloriesKcal: 245, carbsG: 16.5, proteinG: 15.2, fatG: 13.1, sodiumMg: 710 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  },
  {
    externalId: "mfds-1024",
    sourceApi: "mfds_cookrcp01",
    name: "떡만둣국",
    category: "국&찌개",
    cookingMethod: "끓이기",
    cookTimeMinutes: 15,
    difficulty: "easy",
    servings: 1,
    reason: "쫄깃한 떡과 만두가 들어가 든든하게 한 끼를 해결할 수 있는 국입니다.",
    requiredIngredients: [
      { name: "떡국떡", amount: "1컵(100g)" },
      { name: "만두", amount: "3개(90g)" },
      { name: "계란", amount: "1개(50g)" },
      { name: "국간장", amount: "1큰술(15ml)" },
      { name: "다진마늘", amount: "1/2작은술(3g)" },
      { name: "물", amount: "2컵(400ml)" }
    ],
    optionalIngredients: [
      { name: "대파", amount: "15g" },
      { name: "김가루", amount: "약간" }
    ],
    equipment: ["냄비", "국자"],
    steps: [
      "1. 떡국떡은 물에 10분간 불려두고, 만두와 대파를 준비합니다.",
      "2. 냄비에 물 2컵과 국간장을 넣고 센 불에서 끓입니다.",
      "3. 물이 끓으면 불린 떡과 만두를 넣고 5분간 끓입니다.",
      "4. 떡과 만두가 떠오르면 풀어둔 계란물과 다진마늘, 대파를 넣고 1분간 더 끓인 뒤 김가루를 올려 완성합니다."
    ],
    doneness: "떡이 말랑하고 만두 속까지 뜨겁게 잘 익은 상태",
    nutrition: { caloriesKcal: 390, carbsG: 64.2, proteinG: 14.5, fatG: 8.9, sodiumMg: 650 },
    thumbnailUrl: null,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: "2026-12-02",
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  }
]);

/**
 * 식약처 COOKRCP01 원본 JSON 행을 정규화된 레시피 스키마로 변환합니다.
 * @param {Object} raw - 식약처 API의 raw row 객체
 * @returns {Object|null} 정규화된 레시피 객체 또는 유효하지 않은 경우 null
 */
export function normalizeMfdsRecipeRow(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const externalId = raw.RCP_SEQ ? `mfds-${raw.RCP_SEQ}` : null;
  const name = raw.RCP_NM ? String(raw.RCP_NM).trim() : null;

  if (!externalId || !name) {
    return null;
  }

  // 카테고리 매핑 (RCP_PAT2)
  let category = "반찬";
  const pat2 = String(raw.RCP_PAT2 || "").trim();
  if (pat2.includes("밥")) {
    category = "밥";
  } else if (pat2.includes("국") || pat2.includes("찌개") || pat2.includes("탕")) {
    category = "국&찌개";
  } else if (pat2.includes("일품") || pat2.includes("면") || pat2.includes("만두")) {
    category = "일품";
  } else {
    category = "반찬";
  }

  // 조리방법 매핑 (RCP_WAY2)
  let cookingMethod = "볶기";
  const way2 = String(raw.RCP_WAY2 || "").trim();
  if (way2.includes("끓이") || way2.includes("삶기")) {
    cookingMethod = "끓이기";
  } else if (way2.includes("볶")) {
    cookingMethod = "볶기";
  } else if (way2.includes("굽")) {
    cookingMethod = "굽기";
  } else if (way2.includes("무치") || way2.includes("무침")) {
    cookingMethod = "무치기";
  } else if (way2.includes("찌기") || way2.includes(" 찜")) {
    cookingMethod = "찌기";
  } else if (way2.includes("조리") || way2.includes("졸이")) {
    cookingMethod = "조리기";
  } else {
    cookingMethod = "볶기";
  }

  // 영양 성분 파싱
  const caloriesKcal = parseFloat(raw.INFO_ENG) || 150;
  const carbsG = parseFloat(raw.INFO_CAR) || 15;
  const proteinG = parseFloat(raw.INFO_PRO) || 10;
  const fatG = parseFloat(raw.INFO_FAT) || 5;
  const sodiumMg = parseFloat(raw.INFO_NA) || 500;

  // 조리 시간 및 난이도 설정 (기본 15분, easy)
  const cookTimeMinutes = 15;
  const difficulty = "easy";

  // 조리 단계 추출 (MANUAL01 ~ MANUAL20, 빈 컬럼 제거 및 앞 번호 중복 정리)
  const steps = [];
  for (let i = 1; i <= 20; i++) {
    const key = `MANUAL${i < 10 ? "0" + i : i}`;
    const val = raw[key];
    if (val && typeof val === "string") {
      const cleaned = val.replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim();
      if (cleaned.length > 0) {
        steps.push(cleaned);
      }
    }
  }

  // 조리 단계가 3단계 미만인 불완전 행은 적재하지 않고 건너뛴다(용량 및 품질 보호)
  if (steps.length < 3) {
    return null;
  }

  // 재료 파싱 (RCP_PARTS_DTLS)
  const requiredIngredients = [];
  const partsText = String(raw.RCP_PARTS_DTLS || "").trim();
  
  if (partsText) {
    const lines = partsText.split(/[\n,;]+/);
    for (let line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      
      const match = trimmed.match(/^(.+?)[:\s]+([\d\/\.\~\-\w가-힣()]+)$/);
      if (match) {
        requiredIngredients.push({
          name: match[1].trim(),
          amount: match[2].trim()
        });
      } else {
        requiredIngredients.push({
          name: trimmed,
          amount: "적당량"
        });
      }
    }
  }

  if (requiredIngredients.length === 0) {
    requiredIngredients.push({ name: "주재료", amount: "1인분" });
  }

  // 이미지 URL 검증 (ATT_FILE_NO_MAIN)
  let thumbnailUrl = null;
  const rawImg = raw.ATT_FILE_NO_MAIN ? String(raw.ATT_FILE_NO_MAIN).trim() : null;
  if (rawImg && (rawImg.startsWith("http://") || rawImg.startsWith("https://")) && rawImg.length <= 500) {
    thumbnailUrl = rawImg;
  }

  return {
    externalId,
    sourceApi: "mfds_cookrcp01",
    name,
    category,
    cookingMethod,
    cookTimeMinutes,
    difficulty,
    servings: 1,
    reason: `${name}은(는) 식약처 레시피 DB를 1인분 자취 기준으로 정제한 실용 메뉴입니다.`,
    requiredIngredients,
    optionalIngredients: [],
    equipment: ["프라이팬", "냄비", "도마", "칼"],
    steps,
    doneness: "재료가 알맞게 익고 고유의 풍미가 살아난 상태",
    nutrition: {
      caloriesKcal: Math.round(caloriesKcal),
      carbsG: Math.round(carbsG * 10) / 10,
      proteinG: Math.round(proteinG * 10) / 10,
      fatG: Math.round(fatG * 10) / 10,
      sodiumMg: Math.round(sodiumMg)
    },
    thumbnailUrl,
    sourceRefs: ["mfds-cookrcp01"],
    reviewedAt: new Date().toISOString().slice(0, 10),
    adaptationNote: "식품의약품안전처 조리식품 레시피 DB(COOKRCP01)를 1인분 자취 조리 기준으로 정제한 레시피입니다."
  };
}

/**
 * 식약처 공공 API 페이로드(텍스트)를 파싱하고 XML 에러 응답 및 오류 코드를 방어합니다.
 * @param {string} rawText - API 응답 원본 텍스트
 * @returns {Array} 레시피 로우 배열
 * @throws {Error} XML 응답이거나 API 에러 코드("INFO-000" 아님)인 경우
 */
export function parseMfdsApiPayload(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("PUBLIC_API_EMPTY_RESPONSE: 응답 데이터가 비어 있습니다.");
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith("<") || trimmed.includes("<?xml") || trimmed.includes("<RESULT>")) {
    const err = new Error("PUBLIC_API_XML_RESPONSE: 공공 API가 JSON 대신 XML 에러 응답을 반환했습니다 (인증키 오류 또는 트래픽 초과 가능성).");
    err.code = "PUBLIC_API_XML_RESPONSE";
    throw err;
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    throw new Error(`PUBLIC_API_JSON_PARSE_ERROR: JSON 파싱 실패 - ${e.message}`);
  }

  const cookrcp = parsed?.COOKRCP01;
  if (!cookrcp) {
    return [];
  }

  const resultCode = cookrcp?.RESULT?.CODE;
  if (resultCode && resultCode !== "INFO-000") {
    if (resultCode === "INFO-200") {
      return [];
    }
    const msg = cookrcp?.RESULT?.MSG || "알 수 없는 공공 API 오류";
    const err = new Error(`PUBLIC_API_ERROR [${resultCode}]: ${msg}`);
    err.code = resultCode;
    throw err;
  }

  return Array.isArray(cookrcp.row) ? cookrcp.row : [];
}
