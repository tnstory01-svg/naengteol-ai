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
1. **오픈 화면**: 초록 바탕에서 냉장고 문이 열리고 재료가 하나씩 나타난다(약 1.25초). 화면이 위로 걷히면서 본문이 차례로 올라온다. 같은 탭 세션에서는 한 번만 나오고, 탭하면 바로 넘어간다. JS가 멈춰도 4초 뒤에는 저절로 사라진다.
2. **① 재료 고르기**: 대분류를 고르면 그 아래에 중분류가 열리고, 중분류를 고르면 재료, 재료를 고르면 요리가 열린다. 위쪽 경로(전체 › 대분류 › 중분류)를 눌러 위 단계로 되돌아갈 수 있다.
3. **② 조건 확인**: ①에서 고른 재료가 입력란에 쌓인다. 직접 적어도 된다.
4. **③ 메뉴 보기**: 요약(절약 리포트)이 먼저 나오고 그 아래에 메뉴 카드가 나온다. 넓은 화면에서는 리포트가 왼쪽에 붙어 스크롤을 따라 내려온다.
5. **내 냉장고 관리**: 재료 DB, 기록, 계정.

다음 단계가 화면 아래에 가려져 있을 때만 그 단계까지 부드럽게 스크롤한다.

## 컴포넌트
- **버튼**: 알약 모양, 높이 44px 이상. primary는 초록 바탕에 흰 글자, secondary는 흰 바탕에 진한 테두리. 누르면 0.96배로 작아진다.
- **패널**: 흰 바탕, 22px 모서리, card 그림자.
- **탐색 타일**: 16px 모서리, 1.5px 테두리. 선택되면 초록 테두리와 연초록 바탕에 오른쪽 위 ✓ 표시.
- **단계 배지**: 40px 초록 원 안에 숫자.
- **하단 탭 바**(720px 이하): 반투명 흰 바탕에 블러, 아이콘 위·글자 아래 4칸. 데스크톱에서는 헤더 안 알약 내비로 바뀐다.

## 하지 말 것
- 초록 말고 다른 색으로 주요 행동을 표시하지 않는다. 강조색(accent)은 경고와 강조에만 쓴다.
- 인라인 `<style>`, `<script>`, `style=""`는 쓰지 않는다. CSP(`style-src 'self'`, `script-src 'self'`) 때문에 막힌다.
- 외부 웹폰트를 불러오지 않는다. 같은 CSP 때문이다. Pretendard가 기기에 없으면 시스템 한글 글꼴로 대체된다.
- 교차 문서 View Transitions(`@view-transition`)는 쓰지 않는다. Playwright 이동 테스트가 불안정해진다. 화면 전환은 `main`의 CSS 등장 애니메이션으로 처리한다.
