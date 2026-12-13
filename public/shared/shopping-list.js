/**
 * 생활도구 "장바구니(직접 추가한 물건)"를 다른 화면에서도 채울 수 있게 하는 공용 모듈.
 * 저장 위치: 이 브라우저(localStorage). 생활도구(tools.js)와 같은 키를 쓴다.
 *
 * [Look ahead] 메뉴 카드의 "없는 재료"를 한 번에 장바구니로 보내, 사용자가 장 볼 목록을 다시 적지 않게 한다.
 */

import { freshKey, readLocalJson, writeLocalJson } from "./ui-utils.js";

export const SHOPPING_LIST_KEY = "naengteol.shopping.v1";

/**
 * 아직 사지 않은 물건과 겹치지 않게 이름들을 장바구니 맨 위에 더한다. 실제로 더한 개수를 돌려준다.
 */
export function addToShoppingList(names) {
  const stored = readLocalJson(SHOPPING_LIST_KEY, []);
  const current = Array.isArray(stored) ? stored : [];
  const pending = new Set(current.filter((item) => item && !item.done).map((item) => toKey(item.name)));
  const additions = [];
  for (const raw of Array.isArray(names) ? names : []) {
    const name = String(raw ?? "").trim().slice(0, 80);
    const key = toKey(name);
    if (!key || pending.has(key)) {
      continue;
    }
    pending.add(key);
    additions.push({ id: freshKey(), name, done: false });
  }
  if (additions.length && !writeLocalJson(SHOPPING_LIST_KEY, [...additions, ...current])) {
    return 0;
  }
  return additions.length;
}

function toKey(value) {
  return String(value ?? "").replace(/\s+/g, "").toLocaleLowerCase("ko-KR");
}
