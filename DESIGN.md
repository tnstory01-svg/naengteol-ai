---
version: alpha
name: Warm Kitchen (냉장고 털기)
description: 따뜻한 크림 바탕에 신선한 초록 하나. 둥근 카드와 알약 버튼, 위에서 아래로 내려가는(top-down) 단계형 흐름.
references:
  - https://getdesign.md/airbnb/design-md   # 둥근 카드, 단일 그림자 단계, 사진·내용 우선
  - https://getdesign.md/starbucks/design-md # 따뜻한 크림 바탕, 알약 버튼, 눌림 scale(0.95), 떠 있는 FAB
colors:
  canvas: "#f5f1e8"
  surface: "#ffffff"
  surface-soft: "#faf7f1"
  surface-strong: "#f0ebe0"
  ink: "#222222"
  body: "#3f3f3f"
  muted: "#6a6a6a"
  hairline: "#e6dfd2"
  hairline-strong: "#cfc6b6"
  primary: "#1f7a52"
  primary-strong: "#155e3e"
  primary-soft: "#e3f1e8"
  accent: "#e4572e"
  accent-soft: "#fdebe3"
  danger: "#b3261e"
typography:
  fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif'
  letterSpacing: -0.01em
  display: { fontSize: "clamp(2rem, 6vw, 3rem)", fontWeight: 800, lineHeight: 1.16, letterSpacing: -0.03em }
  h2: { fontSize: 1.28rem, fontWeight: 700 }
  body: { fontSize: 1rem, fontWeight: 400, lineHeight: 1.6 }
  caption: { fontSize: 0.86rem, fontWeight: 500 }
  tab-label: { fontSize: 0.72rem, fontWeight: 700 }
rounded:
  sm: 10px     # 작은 칩
  input: 12px
  md: 16px     # 타일, 카드 안 카드, 메시지
  lg: 22px     # 패널
  pill: 999px  # 모든 버튼, 내비 링크, 태그
spacing: [4, 8, 12, 16, 20, 24, 32, 48]
shadow:
  card: "0 0 0 1px rgba(0,0,0,.02), 0 2px 6px rgba(0,0,0,.04), 0 4px 8px rgba(0,0,0,.08)"
  float: "0 0 6px rgba(0,0,0,.12), 0 8px 14px rgba(0,0,0,.12)"
motion:
  fast: 0.2s ease               # 버튼 색·테두리
  press: "transform: scale(0.96)"
  enter: 0.4–0.55s cubic-bezier(0.2, 0.8, 0.2, 1)
  curtain: 0.52s cubic-bezier(0.65, 0, 0.35, 1)  # 스플래시가 위로 걷힐 때
  reduced-motion: 모든 애니메이션을 사실상 끈다(styles.css 전역 규칙)
---

# Warm Kitchen

## 개요
자취생이 냉장고 앞에서 한 손으로 쓰는 앱이다. 바탕은 따뜻한 크림색이고, 행동을 부르는 색은 초록 하나만 쓴다.
모든 화면은 위에서 아래로 읽히도록 짠다. 위에는 요약과 다음 할 일을, 아래에는 세부 내용을 둔다.

## 흐름 (홈)
1. **오픈 화면**: 초록 바탕에서 냉장고 문이 열리고 재료가 하나씩 나타난다(약 1.25초). 화면이 위로 걷히면서 본문이 차례로 올라온다. **이 기기에서 처음 열 때 한 번만** 나오고, 탭하면 바로 넘어간다. JS가 멈춰도 4초 뒤에는 저절로 사라진다.
2. **① 재료 고르기**: 대분류 → 중분류 → 재료 순서로 내려간다. 재료 칩은 **누르면 담기, 다시 누르면 빼기** 한 동작뿐이고 화면을 다른 곳으로 끌고 가지 않는다. 담은 재료는 같은 패널 아래 "담은 재료" 칸에 칩으로 쌓이고(× 로 빼기, "모두 비우기"는 되돌리기 가능), 그 자리의 "담은 재료로 메뉴 찾기"로 바로 결과를 본다. 위쪽 경로(전체 › 대분류 › 중분류)로 위 단계로 되돌아간다.
3. **② 조건 확인(선택)**: ①에서 담은 재료가 입력란에 그대로 있다. 직접 적어도 되고 조건은 건드리지 않아도 된다. 결과에 실제로 반영되는 "최대 조리 시간"만 늘 보이고, 목표·인분·먼저 처리할 재료는 AI 추천이 켜진 서버에서만 보인다.
4. **③ 메뉴 보기**: 결과가 나오면 요약(절약 리포트)이 나오고 그 아래에 메뉴 카드가 나온다. 결과 전에는 리포트를 숨긴다(예시 숫자를 보여 주지 않음). 카드는 시간·난이도·절약액·더 필요한 재료만 먼저 보이고, 분량·조리 순서·출처는 "재료와 조리법 보기"로 펼친다. 넓은 화면에서는 리포트가 왼쪽에 붙어 스크롤을 따라 내려온다.
5. **내 냉장고 관리**: 재료 DB, 기록, 계정. 입력란이 비어 있으면 저장한 재료로 자동으로 채운다.

다음 단계가 화면 아래에 가려져 있을 때만 그 단계까지 부드럽게 스크롤한다.

## 컴포넌트
- **버튼**: 알약 모양, 높이 44px 이상. primary는 초록 바탕에 흰 글자, secondary는 흰 바탕에 진한 테두리. 누르면 0.96배로 작아진다.
- **패널**: 흰 바탕, 22px 모서리, card 그림자.
- **탐색 타일**: 16px 모서리, 1.5px 테두리. 선택되면 초록 테두리와 연초록 바탕에 오른쪽 위 ✓ 표시.
- **단계 배지**: 40px 초록 원 안에 숫자.
- **하단 탭 바**(720px 이하): 반투명 흰 바탕에 블러, 아이콘 위·글자 아래 4칸. 데스크톱에서는 헤더 안 알약 내비로 바뀐다.

## 사용자를 번거롭게 하지 않는 5원칙
목적 달성에 직접 도움이 되지 않는 행위를 반복해서 요구하지 않는다. 새 화면·기능은 아래 규칙을 지킨다.
회귀 검사는 `tests/ux-principles.spec.js`에 있다.

| 원칙 | 규칙 | 지금 적용된 곳 |
| --- | --- | --- |
| **No Memorizing** (외우게 하지 말 것) | 고른 것·하던 것을 화면에 계속 보여 주고, 다시 열면 이어서 쓰게 한다. | 홈 "담은 재료" 칸과 칩 ✓ 표시, 마지막 재료·조리 시간 기억, 빈 입력란을 저장 재료로 채움, 도감 검색어를 주소(`?q=`)에 보관 |
| **No Change** (설정을 바꾸게 하지 말 것) | 사용자가 정한 값·적어 둔 내용을 앱이 덮어쓰지 않는다. 기본값으로 바로 쓸 수 있게 한다. | 재료를 담아도 조건 유지, "저장한 재료 모두 담기"는 더하기만, 예시 재료는 입력란이 비었을 때만, 생활도구는 마지막 탭으로 열림 |
| **No Misguidance** (오류로 이끌지 말 것) | 눌러도 실패하는 버튼을 만들지 않는다. 지우는 동작에는 되돌리기를 준다. 같은 기능은 같은 화면으로 모은다. | 추천 ID 없는 카드엔 고르기 버튼 없음, 재료·메모·장바구니·체크 해제 되돌리기, 담은 재료 없으면 메뉴 찾기 잠금, 예전 login/register 주소는 내 정보로 이동 |
| **No Useless Info** (쓸데없는 정보를 보게 하지 말 것) | 개발자용 상태(DB·AI·fallback)는 보여 주지 않고, 문제가 있을 때만 사용자 말로 알린다. 세부 정보는 펼쳐 볼 때만. 같은 권유는 한 번만. | 상태 배지 제거(`#serviceNotice`만), 결과 안내에서 내부 용어 제거, 카드 세부 접기, 스플래시·로그인 권유는 처음 한 번만, 결과에 안 쓰이는 조건 칸 숨김 |
| **No Forced Choice** (고르기를 강요하지 말 것) | 한 동작에 한 가지 결과. 선택지가 필요 없으면 묻지 않고, 선택 단계는 건너뛸 수 있게 한다. | 재료 칩 = 담기/빼기(예전 "AI 털기로 이어가기 / 재료 목록에 추가" 둘 중 고르기 제거), ② 조건 단계는 선택, 로그인↔회원가입은 폼 아래 한 줄 링크 |

## 하지 말 것
- 초록 말고 다른 색으로 주요 행동을 표시하지 않는다. 강조색(accent)은 경고와 강조에만 쓴다.
- 서버·DB·AI 연결 상태, `fallback`·`Groq` 같은 내부 용어를 사용자 화면에 쓰지 않는다(위 5원칙).
- 되돌릴 수 없는 삭제를 확인 창으로 막지 말고, 바로 지운 뒤 "되돌리기"를 준다(`showUndoMessage`).
- 인라인 `<style>`, `<script>`, `style=""`는 쓰지 않는다. CSP(`style-src 'self'`, `script-src 'self'`) 때문에 막힌다.
- 외부 웹폰트를 불러오지 않는다. 같은 CSP 때문이다. Pretendard가 기기에 없으면 시스템 한글 글꼴로 대체된다.
- 교차 문서 View Transitions(`@view-transition`)는 쓰지 않는다. Playwright 이동 테스트가 불안정해진다. 화면 전환은 `main`의 CSS 등장 애니메이션으로 처리한다.
