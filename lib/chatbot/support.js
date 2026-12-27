// 문의 챗봇 응답 생성 및 웹 검색 폴백 유틸리티
//
// 문의 챗봇 답변 순서:
//   1) Gemini 하네스(lib/chatbot/harness.js) — GEMINI_API_KEY가 있을 때. 앱 전체 지식 + 대화 기록으로 짧게 답한다.
//   2) 키워드 안내(lib/chatbot/intents.js) — 키가 없거나 Gemini 호출이 실패했을 때
//   3) 웹 검색 요약(DuckDuckGo) → 4) 기본 안내 + 검색 링크

import https from "node:https";
import { matchSupportIntent } from "./intents.js";
import { normalizeShortText } from "../shared.js";

export async function createSupportReply(message, history = [], { chatbot = null, storageDisabled = false } = {}) {
  const aiReply = chatbot ? await chatbot.reply({ message, history }) : null;
  if (aiReply) {
    return aiReply;
  }

  // [버그 수정] 예전에는 웹 검색(DuckDuckGo)을 먼저 하고 결과가 있으면 그걸 답했다.
  // 그래서 "로그인 어떻게 해?"처럼 앱 사용법을 물어도 엉뚱한 웹 요약이 먼저 나왔다.
  // 앱 안내 키워드가 맞으면 그걸 먼저 답하고, 맞는 게 없을 때만 웹 검색한다.
  const matched = matchSupportIntent(message, { storageDisabled });
  if (matched) {
    return {
      intent: matched.id,
      answer: matched.answer,
      suggestions: matched.suggestions,
      links: []
    };
  }

  const search = await searchWebSummary(message);
  if (search.answer) {
    return {
      intent: "search",
      answer: search.answer,
      suggestions: ["냉장고 재료 털기는 어떻게 해?", "요리 꿀팁 알려줘"],
      links: search.links
    };
  }

  return {
    intent: "fallback",
    answer:
      "그 질문은 아직 자동으로 답하기 어렵습니다. 아래 검색 링크를 확인하거나, 냉장고 털기·재료 저장·로그인·장바구니·메모·요리 꿀팁 중 하나를 물어보세요.",
    suggestions: ["냉장고 재료 털기는 어떻게 해?", "요리 꿀팁 알려줘", "자취 필수품 알려줘"],
    links: createSearchLinks(message)
  };
}

const MAX_SEARCH_RESPONSE_BYTES = 512 * 1024;

function isSafeHttpUrl(url) {
  return /^https?:\/\//i.test(String(url || "").trim());
}

export async function searchWebSummary(query) {
  const encoded = encodeURIComponent(query);
  const url = `https://api.duckduckgo.com/?q=${encoded}&format=json&no_html=1&skip_disambig=1`;

  try {
    const data = JSON.parse(await requestTextWithTimeout(url, 3500));
    const related = extractDuckDuckGoRelatedTopic(data.RelatedTopics);
    const answer = normalizeShortText(data.AbstractText || data.Answer || related?.text || "", 900);
    const links = uniqueSearchLinks([
      isSafeHttpUrl(data.AbstractURL) ? { name: data.Heading || "DuckDuckGo result", url: data.AbstractURL } : null,
      isSafeHttpUrl(related?.url) ? { name: "Related result", url: related.url } : null,
      ...createSearchLinks(query)
    ]);

    return {
      answer,
      links
    };
  } catch {
    return { answer: "", links: createSearchLinks(query) };
  }
}

export function requestTextWithTimeout(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishError = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const request = https.get(
      url,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "curl/8.0"
        },
        timeout: timeoutMs
      },
      (response) => {
        if (response.statusCode && response.statusCode >= 400) {
          response.resume();
          finishError(new Error(`Search request failed with ${response.statusCode}`));
          return;
        }

        let body = "";
        let totalBytes = 0;
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          totalBytes += Buffer.byteLength(chunk, "utf8");
          if (totalBytes > MAX_SEARCH_RESPONSE_BYTES) {
            response.destroy();
            request.destroy();
            finishError(new Error("Search response exceeded size limit."));
            return;
          }
          body += chunk;
        });
        response.on("end", () => {
          if (!settled) {
            settled = true;
            resolve(body);
          }
        });
      }
    );

    request.on("timeout", () => {
      request.destroy();
      finishError(new Error("Search request timed out."));
    });
    request.on("error", finishError);
  });
}

export function extractDuckDuckGoRelatedTopic(topics) {
  if (!Array.isArray(topics)) {
    return null;
  }

  for (const topic of topics) {
    if (topic?.Text && topic?.FirstURL) {
      return {
        text: topic.Text,
        url: topic.FirstURL
      };
    }

    const nested = extractDuckDuckGoRelatedTopic(topic?.Topics);
    if (nested) {
      return nested;
    }
  }

  return null;
}

export function createSearchLinks(query) {
  const encoded = encodeURIComponent(query);
  return [
    {
      name: "네이버 검색",
      url: `https://search.naver.com/search.naver?query=${encoded}`
    },
    {
      name: "Google 검색",
      url: `https://www.google.com/search?q=${encoded}`
    },
    {
      name: "DuckDuckGo 검색",
      url: `https://duckduckgo.com/?q=${encoded}`
    }
  ];
}

export function uniqueSearchLinks(links) {
  const seen = new Set();
  return links.filter((link) => {
    if (!link?.url || seen.has(link.url)) {
      return false;
    }
    seen.add(link.url);
    return true;
  });
}
