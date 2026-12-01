// 냉장고 재료 기반 메뉴 추천 엔진 (Groq AI + 검증된 카탈로그 폴백)
//
// 핵심 동작:
//   - AI 프롬프트에는 토큰 절약을 위해 냉장고 재료를 최대 20개만 요약 전달하지만,
//     실제 응답 정규화 단계에서는 전체 냉장고 DB(databaseIngredients)와 별칭 매칭을 다시 검사해
//     보유 재료(ownedIngredients)·입력 재료(inputIngredients)·부족 재료(missingIngredients)를 정확히 분류한다.
//   - Groq 응답에는 /no_think 지시를 넣고, 혹시 포함된 <think> 블록·코드 펜스·앞뒤 설명을 걷어 낸 뒤 JSON만 추출한다.
//   - 출처 메타데이터(sourceRefs, reviewedAt 등)는 검증된 식품 카탈로그에서 온 레시피에만 유지하고,
//     AI가 생성한 조리안에는 비검증 안내 문구를 덮어씌운다.

import { flattenCatalog, ingredientNamesMatch } from "../public/food-catalog.js";
import {
  asArray,
  asObject,
  asString,
  asStringArray,
  clampInt,
  normalizeShortText,
  trimTrailingSlash,
  uniqueValues
} from "./shared.js";

export const DEFAULT_DELIVERY_COST = 12000;
export const DEFAULT_HOME_COOKING_COST = 3500;

export function normalizeIngredients(ingredients, ingredientsText) {
  const rawItems = Array.isArray(ingredients)
    ? ingredients
    : String(ingredientsText || "")
        .split(/[,;\n]/)
        .map((item) => item.trim());

  return [...new Set(rawItems.map((item) => normalizeShortText(item, 60)).filter(Boolean))].slice(0, 15);
}

export function normalizePreferences(preferences = {}) {
  const source = asObject(preferences);
  return {
    goal: asString(source.goal, "save_money"),
    servings: clampInt(source.servings, 1, 6, 1),
    maxCookTimeMinutes: clampInt(source.maxCookTimeMinutes, 5, 60, 20),
    priorityNotes: normalizeShortText(source.priorityNotes, 160)
  };
}

// 입력 재료와 냉장고 DB 재료를 별칭 기준으로 대조해 검증됨/입력만/DB 추가 목록으로 정리한다.
export function buildIngredientCheck({ inputIngredients, pantryItems }) {
  const submittedIngredients = uniqueValues(inputIngredients || []).slice(0, 15);
  const databaseIngredients = asArray(pantryItems)
    .map((item) => ({
      name: normalizeShortText(item.name, 80),
      quantity: normalizeShortText(item.quantity, 40),
      expiresAt: item.expiresAt || ""
    }))
    .filter((item) => item.name);

  const verifiedMatches = [];
  const unverifiedInputIngredients = [];
  for (const ingredient of submittedIngredients) {
    const match = databaseIngredients.find((item) => ingredientNamesMatch(item.name, ingredient));
    if (match) {
      verifiedMatches.push({
        input: ingredient,
        name: match.name,
        quantity: match.quantity,
        expiresAt: match.expiresAt
      });
    } else {
      unverifiedInputIngredients.push(ingredient);
    }
  }

  const databaseOnlyIngredients = databaseIngredients.filter(
    (item) => !submittedIngredients.some((ingredient) => ingredientNamesMatch(item.name, ingredient))
  );
  const verifiedIngredients = uniqueValues(verifiedMatches.map((item) => item.name));
  const recommendationIngredients = uniqueValues([
    ...verifiedIngredients,
    ...unverifiedInputIngredients,
    ...databaseOnlyIngredients.map((item) => item.name)
  ]).slice(0, 20);

  return {
    databaseChecked: databaseIngredients.length > 0,
    submittedIngredients,
    databaseIngredients,
    verifiedIngredients,
    verifiedMatches,
    unverifiedInputIngredients,
    databaseOnlyIngredients,
    recommendationIngredients,
    summary: databaseIngredients.length
      ? `DB 확인 ${verifiedIngredients.length}개, 입력만 ${unverifiedInputIngredients.length}개, DB 추가 ${databaseOnlyIngredients.length}개`
      : `입력 재료 ${submittedIngredients.length}개 기준`
  };
}

// 레시피의 필수 재료를 전체 냉장고 DB 보유(owned)·이번 입력(input)·부족(missing)으로 분류한다.
// AI 프롬프트에 20개까지만 잘려 들어간 재료라도 전체 databaseIngredients를 기준으로 다시 확인한다.
export function classifyRecipeIngredients(
  requiredIngredients,
  ingredientCheck = {},
  fallbackSubmittedIngredients = []
) {
  const pantryNames = (ingredientCheck.databaseIngredients || []).map((item) => item.name);
  const submittedNames = ingredientCheck.submittedIngredients || fallbackSubmittedIngredients;
  const ownedIngredients = [];
  const inputIngredients = [];
  const missingIngredients = [];

  for (const entry of requiredIngredients) {
    if (pantryNames.some((name) => ingredientNamesMatch(name, entry.name))) {
      ownedIngredients.push(entry.name);
    } else if (submittedNames.some((name) => ingredientNamesMatch(name, entry.name))) {
      inputIngredients.push(entry.name);
    } else {
      missingIngredients.push(entry.name);
    }
  }

  return { ownedIngredients, inputIngredients, missingIngredients };
}

export async function createAiRecommendation({ ingredients, preferences, anonymousId, ingredientCheck }) {
  const apiKey = process.env.GROQ_API_KEY;
  const model = process.env.GROQ_MODEL;
  const baseUrl = trimTrailingSlash(process.env.GROQ_API_BASE_URL || "https://api.groq.com/openai/v1");

  if (!apiKey || !model) {
    return null;
  }

  const body = {
    model,
    messages: [
      {
        role: "system",
        content: [
          "You are 자취생의 모든것, a Korean living-alone home-cooking assistant.",
          "Return only a valid JSON object. Do not include reasoning, markdown, code fences, or <think> tags.",
          "Recommend realistic meals from owned ingredients.",
          "Keep missing ingredients optional and cheap.",
          "Estimate savings in KRW compared with delivery food.",
          // Qwen 등 추론 모델이 <think> 블록에 토큰을 쓰지 않도록 /no_think 지시를 포함한다.
          "/no_think"
        ].join(" ")
      },
      {
        role: "user",
        content: JSON.stringify({
          ingredients,
          submittedIngredients: ingredientCheck.submittedIngredients,
          databaseIngredients: ingredientCheck.databaseIngredients?.slice(0, 20),
          verifiedIngredients: ingredientCheck.verifiedIngredients,
          unverifiedInputIngredients: ingredientCheck.unverifiedInputIngredients,
          databaseOnlyIngredients: ingredientCheck.databaseOnlyIngredients?.slice(0, 20),
          preferences,
          requiredLanguage: "ko-KR",
          outputShape: {
            recipes: [
              {
                name: "string",
                reason: "string",
                ownedIngredients: ["string"],
                inputIngredients: ["string"],
                missingIngredients: ["string"],
                requiredIngredients: [{ name: "string", amount: "string" }],
                optionalIngredients: [{ name: "string", amount: "string" }],
                equipment: ["string"],
                cookTimeMinutes: "number",
                difficulty: "easy | medium | hard",
                steps: ["string"],
                doneness: "string",
                estimatedDeliveryCost: "number",
                estimatedHomeCookingCost: "number",
                estimatedSavings: "number"
              }
            ],
            priorityIngredients: ["string"],
            summary: "string"
          },
          rules: [
            "Return exactly 3 recipes.",
            "Use only JSON. No prose outside the JSON object.",
            "Use camelCase property names exactly as shown.",
            "Prioritize verifiedIngredients and databaseIngredients when possible.",
            "Treat unverifiedInputIngredients as usable but less reliable than database-verified ingredients.",
            "List every ingredient needed for the dish in requiredIngredients with a practical one-serving amount.",
            "ownedIngredients may contain only ingredients present in databaseIngredients. Put submitted-only matches in inputIngredients.",
            "Do not reduce cookTimeMinutes to fit the preference; recommend another dish or report the honest time.",
            "Give ordered heat/time/doneness steps and name the required equipment.",
            "Reflect the delivery-vs-home-cooking cost difference in every recipe."
          ],
          savingsRule: {
            deliveryCostKrw: DEFAULT_DELIVERY_COST,
            defaultHomeCookingCostKrw: DEFAULT_HOME_COOKING_COST
          }
        })
      }
    ],
    temperature: 0.2,
    max_tokens: clampInt(process.env.GROQ_MAX_TOKENS, 512, 4096, 2200),
    user: anonymousId
  };

  const groqResponse = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  const data = await groqResponse.json().catch(() => ({}));

  if (!groqResponse.ok) {
    const message = data?.error?.message || `Groq request failed with ${groqResponse.status}`;
    throw new Error(message);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("Groq returned an empty recommendation.");
  }

  return parseAiJsonContent(content);
}

// 모델 응답에 <think> 추론 태그나 마크다운 코드 펜스가 섞여 나와도 JSON 본문만 복구해 파싱한다.
export function parseAiJsonContent(content) {
  const raw = String(content || "").trim();
  const cleaned = stripAiReasoning(raw);
  const candidates = [raw, cleaned, extractJsonObject(cleaned), extractJsonObject(raw)].filter(Boolean);

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // 다음 후보 문자열로 파싱을 재시도한다.
    }
  }

  throw new Error("Groq returned a non-JSON recommendation.");
}

export function stripAiReasoning(value) {
  return String(value || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

export function extractJsonObject(value) {
  const text = String(value || "");
  const start = text.indexOf("{");
  if (start === -1) {
    return "";
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "\"") {
      inString = !inString;
      continue;
    }

    if (inString) {
      continue;
    }

    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, index + 1);
      }
    }
  }

  return "";
}

export function createFallbackRecommendation(ingredients, preferences, ingredientCheck = {}) {
  const maxCookTime = preferences.maxCookTimeMinutes || 20;
  const candidates = flattenCatalog()
    .flatMap((item) => item.recipes)
    .map((recipe) => {
      const required = normalizeIngredientEntries(recipe.requiredIngredients);
      const classification = classifyRecipeIngredients(required, ingredientCheck, ingredients);
      const missing = classification.missingIngredients.length;
      const matched = required.length - missing;
      const withinPreference = recipe.cookTimeMinutes <= maxCookTime;
      return {
        recipe,
        required,
        classification,
        score: matched * 8 - missing * 4,
        withinPreference
      };
    });

  const rank = (left, right) => right.score - left.score || left.recipe.cookTimeMinutes - right.recipe.cookTimeMinutes;
  const rankedCandidates = [
    ...candidates.filter((candidate) => candidate.withinPreference).sort(rank),
    ...candidates.filter((candidate) => !candidate.withinPreference).sort(rank)
  ];

  const recipes = [];
  for (const candidate of rankedCandidates) {
    if (recipes.some((recipe) => recipe.name === candidate.recipe.name)) {
      continue;
    }
    const { recipe, required, classification } = candidate;
    const { ownedIngredients, inputIngredients, missingIngredients } = classification;
    recipes.push({
      ...recipe,
      reason: `${recipe.reason} 필수 재료 ${required.length}개 중 현재 입력과 DB에서 ${required.length - missingIngredients.length}개를 확인했습니다.`,
      ownedIngredients,
      inputIngredients,
      missingIngredients,
      estimatedDeliveryCost: DEFAULT_DELIVERY_COST,
      estimatedHomeCookingCost: DEFAULT_HOME_COOKING_COST,
      estimatedSavings: DEFAULT_DELIVERY_COST - DEFAULT_HOME_COOKING_COST,
      savingsDifference: DEFAULT_DELIVERY_COST - DEFAULT_HOME_COOKING_COST,
      costEstimateNote: "가격은 1인분 예시이며 실제 구매가·사용량·배달비에 따라 달라집니다."
    });
    if (recipes.length === 3) {
      break;
    }
  }

  const priorityIngredients = ingredients
    .filter((item) => ["두부", "콩나물", "버섯", "상추", "시금치", "대파", "파"].includes(item))
    .slice(0, 3);

  return {
    recipes,
    priorityIngredients: priorityIngredients.length ? priorityIngredients : ingredients.slice(0, 2),
    summary: recipes.some((recipe) => recipe.cookTimeMinutes > maxCookTime)
      ? `요청 시간 ${maxCookTime}분 안의 후보가 부족해 실제 조리 시간이 더 긴 메뉴도 표시했습니다.`
      : `요청 시간 ${maxCookTime}분 안에서 입력 재료와 겹치는 순서로 메뉴를 골랐습니다.`
  };
}

export function normalizeRecommendation(
  recommendation,
  ingredients,
  ingredientCheck = {},
  preferences = {},
  sourceKind = "fallback"
) {
  const source = recommendation && typeof recommendation === "object" ? recommendation : {};
  const fallback = createFallbackRecommendation(ingredients, preferences, ingredientCheck);
  const recipes = Array.isArray(source.recipes) ? source.recipes : [];
  const normalizedRecipes = recipes.slice(0, 3).map((recipe, index) => {
    const fallbackRecipe = fallback.recipes[index] || fallback.recipes[0];
    const usesFallback = !isCompleteStructuredRecipe(recipe);
    const baseRecipe = usesFallback ? fallbackRecipe : recipe;
    // 카탈로그 폴백 레시피일 때만 검토 출처(sourceRefs·reviewedAt 등)를 유지하고, AI 생성 결과는 비검증 안내로 대체한다.
    const hasTrustedCatalogProvenance = sourceKind === "fallback" || usesFallback;
    const estimatedDeliveryCost = clampInt(baseRecipe.estimatedDeliveryCost, 8000, 30_000, DEFAULT_DELIVERY_COST);
    const rawSavings = clampInt(
      baseRecipe.estimatedSavings,
      0,
      estimatedDeliveryCost,
      fallbackRecipe.estimatedSavings
    );
    const estimatedHomeCookingCost = clampInt(
      baseRecipe.estimatedHomeCookingCost,
      0,
      estimatedDeliveryCost,
      Math.max(0, estimatedDeliveryCost - rawSavings)
    );
    const savingsDifference = Math.max(0, estimatedDeliveryCost - estimatedHomeCookingCost);

    const requiredIngredients = normalizeIngredientEntries(baseRecipe.requiredIngredients).slice(0, 16);
    const optionalIngredients = normalizeIngredientEntries(baseRecipe.optionalIngredients).slice(0, 8);
    const { ownedIngredients, inputIngredients, missingIngredients } = classifyRecipeIngredients(
      requiredIngredients,
      ingredientCheck,
      ingredients
    );

    return {
      name: asString(baseRecipe.name, fallbackRecipe.name),
      reason: asString(baseRecipe.reason, fallbackRecipe.reason),
      ownedIngredients,
      inputIngredients,
      missingIngredients,
      requiredIngredients,
      optionalIngredients,
      equipment: asStringArray(baseRecipe.equipment, []).slice(0, 8),
      cookTimeMinutes: clampInt(baseRecipe.cookTimeMinutes, 5, 60, fallbackRecipe.cookTimeMinutes),
      difficulty: ["easy", "medium", "hard"].includes(baseRecipe.difficulty) ? baseRecipe.difficulty : "easy",
      steps: asStringArray(baseRecipe.steps, []).slice(0, 12),
      doneness: asString(baseRecipe.doneness, "완성 상태를 단계 설명과 제품 표시에서 확인하세요."),
      sourceRefs: hasTrustedCatalogProvenance ? asStringArray(baseRecipe.sourceRefs, []).slice(0, 8) : [],
      reviewedAt: hasTrustedCatalogProvenance ? asString(baseRecipe.reviewedAt, "") : "",
      adaptationNote: hasTrustedCatalogProvenance
        ? asString(baseRecipe.adaptationNote, "")
        : "AI가 입력 재료를 바탕으로 생성한 조리안입니다.",
      sourceScope: hasTrustedCatalogProvenance
        ? asString(baseRecipe.sourceScope, "")
        : "별도 요리 출처로 검증되지 않은 생성 결과입니다. 제품 표시와 안전한 익힘 상태를 우선하세요.",
      estimateNote: hasTrustedCatalogProvenance
        ? asString(baseRecipe.estimateNote, "")
        : "분량과 시간은 생성된 1인분 예상값이며 실제 조리로 검증한 표준값이 아닙니다.",
      costEstimateNote: asString(
        baseRecipe.costEstimateNote,
        "가격은 1인분 예시이며 실제 구매가·사용량·배달비에 따라 달라집니다."
      ),
      estimatedDeliveryCost,
      estimatedHomeCookingCost,
      estimatedSavings: savingsDifference,
      savingsDifference
    };
  });

  while (normalizedRecipes.length < 3) {
    const fallbackRecipe = fallback.recipes[normalizedRecipes.length];
    normalizedRecipes.push({
      ...fallbackRecipe,
      estimatedDeliveryCost: DEFAULT_DELIVERY_COST,
      estimatedHomeCookingCost: DEFAULT_HOME_COOKING_COST,
      savingsDifference: fallbackRecipe.estimatedSavings
    });
  }

  return {
    recipes: normalizedRecipes,
    priorityIngredients: asStringArray(source.priorityIngredients, fallback.priorityIngredients).slice(0, 5),
    summary: asString(source.summary, fallback.summary),
    totals: {
      bestSavings: Math.max(...normalizedRecipes.map((recipe) => recipe.estimatedSavings)),
      averageDeliveryCost: DEFAULT_DELIVERY_COST,
      estimatedHomeCookingCost: DEFAULT_HOME_COOKING_COST
    }
  };
}

export function isCompleteStructuredRecipe(recipe) {
  if (!recipe || typeof recipe !== "object") {
    return false;
  }
  const normalizedRequired = normalizeIngredientEntries(recipe.requiredIngredients);
  return Boolean(
    normalizeShortText(recipe.name, 120) &&
      Array.isArray(recipe.requiredIngredients) &&
      recipe.requiredIngredients.length > 0 &&
      normalizedRequired.length === recipe.requiredIngredients.length &&
      normalizedRequired.every((entry) => entry.name && entry.amount) &&
      Array.isArray(recipe.equipment) &&
      recipe.equipment.length > 0 &&
      Array.isArray(recipe.steps) &&
      recipe.steps.length >= 3 &&
      normalizeShortText(recipe.doneness, 300) &&
      Number.isFinite(Number(recipe.cookTimeMinutes))
  );
}

export function isCompleteRecommendation(recommendation) {
  return (
    recommendation &&
    Array.isArray(recommendation.recipes) &&
    recommendation.recipes.length === 3 &&
    recommendation.recipes.every(isCompleteStructuredRecipe)
  );
}

export function normalizeIngredientEntries(value, fallback = []) {
  const source = Array.isArray(value) && value.length ? value : fallback;
  return asArray(source)
    .map((entry) => {
      if (typeof entry === "string") {
        return { name: normalizeShortText(entry, 80), amount: "" };
      }
      const item = asObject(entry);
      return {
        name: normalizeShortText(item.name, 80),
        amount: normalizeShortText(item.amount, 80)
      };
    })
    .filter((entry) => entry.name);
}
