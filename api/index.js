// Vercel 서버리스 함수 진입점
// - vercel.json 라우팅 규칙에 따라 /api/* 및 /health 요청을 server.js의 handleRequest로 직접 위임한다.

import { handleRequest } from "../server.js";

export default async function handler(request, response) {
  return handleRequest(request, response);
}
