// 웹 앱 설치 요건을 충족하기 위해 설치와 활성화 단계만 처리하는 서비스 워커입니다.
// 오프라인 요청 가로채기나 별도 저장소 응답 처리는 의도적으로 수행하지 않습니다.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
