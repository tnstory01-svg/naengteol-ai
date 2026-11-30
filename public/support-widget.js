// 모든 화면 오른쪽 아래 "문의" 버튼을 붙이는 진입점.
// [복구] 예전에는 index.html이 tools.js를 함께 불러 위젯을 띄웠는데, 2026-07 개편 때 연결이 빠졌다.
// CSP(script-src 'self') 때문에 인라인 스크립트를 쓸 수 없어 별도 파일로 둔다.
import { initSupportWidget } from "./support-chat.js";

initSupportWidget();
