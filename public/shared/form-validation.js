/**
 * 비밀번호 규칙 실시간 안내 및 폼 단일 필드 빨간줄 검증 유틸리티.
 *
 * - 비밀번호 규칙은 서버(lib/auth.js)와 동일하게 10~128자, 영문자 포함, 숫자 포함을 사용한다.
 * - 입력 중 빠진 규칙은 빨간색(--danger)으로 즉시 표시하고, 모두 충족하면 사라진다.
 * - 가입/인증 에러 시 위에서부터 검사해 첫 번째 미충족 필드 하나에만 빨간 밑줄(.is-invalid)과 안내를 띄운다.
 */

export const PASSWORD_RULES = Object.freeze([
  Object.freeze({ id: "minLength", label: "10자 이상", test: (value) => value.length >= 10, display: true }),
  Object.freeze({ id: "letter", label: "영문자 포함", test: (value) => /[A-Za-z]/.test(value), display: true }),
  Object.freeze({ id: "number", label: "숫자 포함", test: (value) => /[0-9]/.test(value), display: true }),
  Object.freeze({ id: "maxLength", label: "128자 이하", test: (value) => value.length <= 128, display: false })
]);

export function getMissingPasswordRules(value) {
  const text = String(value || "");
  return PASSWORD_RULES.filter((rule) => !rule.test(text));
}

export function formatMissingPasswordMessage(value) {
  const missing = getMissingPasswordRules(value);
  if (!missing.length) {
    return "";
  }
  return `빠진 규칙: ${missing.map((rule) => rule.label).join(", ")}`;
}

export function validateEmailValue(value) {
  const trimmed = String(value || "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed) && trimmed.length <= 254;
}

function getFieldVisualTarget(input) {
  if (!input) {
    return null;
  }
  if (input.type === "checkbox" || input.type === "radio") {
    return input.closest(".consent-check") || input.closest("label") || input;
  }
  return input;
}

function fieldErrorKey(input) {
  return input?.id || input?.name || "field";
}

function findFieldErrorNode(input) {
  const target = getFieldVisualTarget(input);
  if (!target || !target.parentElement) {
    return null;
  }
  const key = fieldErrorKey(input);
  const next = target.nextElementSibling;
  if (next && next.matches(`[data-field-error-for="${CSS.escape(key)}"]`)) {
    return next;
  }
  return target.parentElement.querySelector(`[data-field-error-for="${CSS.escape(key)}"]`);
}

export function clearFieldError(input) {
  if (!input) {
    return;
  }
  const target = getFieldVisualTarget(input);
  target?.classList.remove("is-invalid");
  input.classList.remove("is-invalid");
  input.removeAttribute("aria-invalid");
  const errorNode = findFieldErrorNode(input);
  if (errorNode) {
    errorNode.remove();
  }
}

export function setFieldError(input, message) {
  if (!input) {
    return;
  }
  const target = getFieldVisualTarget(input);
  target?.classList.add("is-invalid");
  input.setAttribute("aria-invalid", "true");

  let errorNode = findFieldErrorNode(input);
  if (!errorNode) {
    errorNode = document.createElement("p");
    errorNode.className = "field-error";
    errorNode.dataset.fieldErrorFor = fieldErrorKey(input);
    errorNode.setAttribute("role", "alert");
    target?.insertAdjacentElement("afterend", errorNode);
  }
  errorNode.textContent = message;
  errorNode.hidden = false;

  const eventName = input.type === "checkbox" || input.type === "radio" ? "change" : "input";
  if (input.dataset.fieldErrorClearBound !== eventName) {
    input.dataset.fieldErrorClearBound = eventName;
    input.addEventListener(eventName, () => {
      if (input.getAttribute("aria-invalid") === "true" && !input.dataset.passwordRuleManaged) {
        clearFieldError(input);
      }
    });
  }
}

export function clearFormErrors(form) {
  if (!form) {
    return;
  }
  for (const el of form.querySelectorAll(".is-invalid")) {
    el.classList.remove("is-invalid");
  }
  for (const el of form.querySelectorAll("[aria-invalid]")) {
    el.removeAttribute("aria-invalid");
  }
  for (const el of form.querySelectorAll("[data-field-error-for]")) {
    el.remove();
  }
  for (const el of form.querySelectorAll(".password-missing-msg")) {
    el.textContent = "";
    el.hidden = true;
  }
  for (const el of form.querySelectorAll(".password-rule-list li.is-missing")) {
    el.classList.remove("is-missing");
  }
}

/**
 * 비밀번호 입력창 아래에 규칙 체크리스트와 실시간 빠진 규칙(빨간 글씨) 안내를 붙인다.
 */
export function attachPasswordRuleFeedback(input, container) {
  if (!input || !container) {
    return {
      validateNow: () => getMissingPasswordRules(input?.value).length === 0,
      reset: () => {}
    };
  }

  input.dataset.passwordRuleManaged = "true";
  container.replaceChildren();

  const list = document.createElement("ul");
  list.className = "password-rule-list";
  const ruleItems = new Map();
  for (const rule of PASSWORD_RULES) {
    if (!rule.display) {
      continue;
    }
    const item = document.createElement("li");
    item.dataset.passwordRule = rule.id;
    item.textContent = rule.label;
    list.append(item);
    ruleItems.set(rule.id, { rule, item });
  }

  const missingMsg = document.createElement("p");
  missingMsg.className = "password-missing-msg field-error";
  missingMsg.setAttribute("role", "alert");
  missingMsg.hidden = true;

  container.append(list, missingMsg);

  function render({ forceShow = false } = {}) {
    const value = String(input.value || "");
    const missing = getMissingPasswordRules(value);

    if (!forceShow && value.length === 0) {
      for (const { item } of ruleItems.values()) {
        item.classList.remove("is-met", "is-missing");
      }
      missingMsg.textContent = "";
      missingMsg.hidden = true;
      input.classList.remove("is-invalid");
      input.removeAttribute("aria-invalid");
      return false;
    }

    for (const { rule, item } of ruleItems.values()) {
      const met = rule.test(value);
      item.classList.toggle("is-met", met);
      item.classList.toggle("is-missing", !met);
    }

    if (missing.length > 0) {
      missingMsg.textContent = formatMissingPasswordMessage(value);
      missingMsg.hidden = false;
      input.classList.add("is-invalid");
      input.setAttribute("aria-invalid", "true");
      return false;
    }

    missingMsg.textContent = "";
    missingMsg.hidden = true;
    input.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    return true;
  }

  function reset() {
    for (const { item } of ruleItems.values()) {
      item.classList.remove("is-met", "is-missing");
    }
    missingMsg.textContent = "";
    missingMsg.hidden = true;
    input.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
  }

  input.addEventListener("input", () => {
    render({ forceShow: false });
  });

  return {
    validateNow: () => render({ forceShow: true }),
    reset
  };
}

/**
 * 폼 필드를 위에서부터 순서대로 검사해 첫 번째로 통과하지 못한 필드 하나에만 빨간 밑줄과 안내를 표시한다.
 */
export function validateFirstInvalidField(form, checks) {
  clearFormErrors(form);
  for (const check of checks) {
    if (!check || !check.input) {
      continue;
    }
    const result = check.validate(check.input);
    if (result !== true && result !== null && result !== undefined && result !== "") {
      if (typeof check.onInvalid === "function") {
        check.onInvalid(result);
      } else {
        setFieldError(check.input, typeof result === "string" ? result : "입력값을 확인해 주세요.");
      }
      check.input.focus();
      return { valid: false, input: check.input, message: typeof result === "string" ? result : "" };
    }
  }
  return { valid: true, input: null, message: "" };
}
