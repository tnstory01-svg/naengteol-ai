// 앱을 열 때 보이는 오픈 화면(스플래시)과 첫 화면으로 넘어가는 전환을 맡는다.
// - head에서 동기로 실행되어, 첫 페인트 전에 스플래시를 보일지 결정한다.
// - [No Useless Info] 스플래시는 이 기기에서 앱을 처음 열 때 한 번만 보여 준다.
//   예전에는 탭(세션)마다 1.25초씩 기다리게 해서, 설치한 앱을 열 때마다 같은 화면을 봐야 했다.
// - app.js는 서버 상태를 기다리므로(top-level await) 스플래시는 네트워크와 무관하게 닫힌다.
// - CSP(script-src 'self') 때문에 인라인 스크립트 대신 별도 파일로 둔다.
(() => {
  const root = document.documentElement;
  const SEEN_KEY = "naengteol:splash-seen";
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  let seen = false;
  try {
    // 예전 버전이 세션에만 남긴 기록도 본 것으로 친다.
    seen = localStorage.getItem(SEEN_KEY) === "1" || sessionStorage.getItem(SEEN_KEY) === "1";
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    try {
      // localStorage를 못 쓰면 이 탭에서만이라도 한 번만 보이게 한다.
      seen = sessionStorage.getItem(SEEN_KEY) === "1";
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      // 저장소를 전혀 못 쓰면(사생활 보호 모드 등) 매번 보여도 문제없다. 탭하면 바로 넘어간다.
    }
  }

  root.classList.add("js", seen ? "splash-skip" : "splash-on");

  const HOLD_MS = reduceMotion ? 250 : 1250;
  const EXIT_MS = reduceMotion ? 0 : 520;

  function enter() {
    root.classList.add("app-entered");
    observeReveals();
  }

  let dismissed = false;

  function dismissSplash() {
    if (dismissed) return;
    dismissed = true;
    const splash = document.getElementById("splash");
    if (!splash || seen) {
      enter();
      return;
    }
    splash.classList.add("is-leaving");
    // 스플래시가 위로 걷히는 동안 본문이 차례로 올라온다.
    enter();
    window.setTimeout(() => {
      splash.remove();
      root.classList.remove("splash-on");
    }, EXIT_MS);
  }

  // 화면을 내려가며(top-down) 다음 단계가 보일 때 부드럽게 나타나게 한다.
  function observeReveals() {
    const targets = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window) || reduceMotion) {
      targets.forEach((element) => element.classList.add("is-visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.06 }
    );
    targets.forEach((element) => observer.observe(element));
  }

  function start() {
    // 스플래시를 탭하면 바로 넘어간다.
    document.getElementById("splash")?.addEventListener("click", dismissSplash, { once: true });
    window.setTimeout(dismissSplash, seen ? 0 : HOLD_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
