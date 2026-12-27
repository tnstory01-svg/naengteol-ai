# 보안 취약점 점검 및 보강 리포트 (2026-12-27 최신화)

대상 저장소: `tnstory01-svg/naengteol-ai` (냉장고 털기)  
점검 기준: 바이브 코딩 서비스 배포 전 보안 체크리스트 (`1.1 비밀키/환경변수` ~ `1.7 배포 후 운영`)

---

## 1. 점검 요약 (2026-12-27 전체 점검)

| 점검 영역 | 상태 | 요약 |
| --- | --- | --- |
| 1.1 비밀키 및 환경변수 | **양호** | `.env`, `data/`, `test-results/` 미커밋 확인. 전체 Git 히스토리(`eyJhbGciOi`, `AIzaSy`, `gsk_`, `ghp_`, `sbp_`, `sk_live_`, `BEGIN PRIVATE KEY`) 유출 0건. 클라이언트 번들 비밀키 미포함 |
| 1.2 인증 및 권한 (IDOR/RBAC/RLS) | **보강 · 검증 완료** | 서버 `scrypt` + `timingSafeEqual`, 로컬 `PBKDF2-SHA256` 100,000회, 교차 사용자 IDOR/BOLA(`404`) 및 일반 사용자 관리자 API(`403`) 자동 테스트 검증, 비밀번호 변경 시 타 기기 세션 무효화, OAuth PKCE(`S256`)·크로스사이트 연동 차단·HMAC 비밀키 강화, 19개 테이블 RLS + `anon`/`authenticated` 전면 회수 |
| 1.3 데이터베이스 및 개인정보 | **보강 · 검증 완료** | PostgREST 파라미터 인코딩 + RPC 파라미터화, `sanitizeErrorMessage`로 API 키·URL 쿼리 로그 마스킹, `supabase/security-audit.sql` 19개 테이블·15개 RPC 최신화, PIPA 처리방침(v2026-12-27)·이용약관·30분 1회용 재설정 토큰 자동 정리 |
| 1.4 API 및 서버 | **보강 · 검증 완료** | Host 헤더 인젝션 차단(`resolveTrustedAppOrigin`), 이메일 웹훅 프로덕션 SSRF/HTTPS 강제(`isAllowedWebhookUrl`), Groq·Mailer `AbortSignal.timeout` 적용, DuckDuckGo 512KB 응답 상한 및 URL 스킴 검증, Groq 원문 오류 미노출, OAuth GET 요청 제한(20/분) 추가 |
| 1.5 프론트엔드 및 배포 | **보강 · 검증 완료** | `vercel.json`에 `Strict-Transport-Security` 명시 추가, 전 페이지 인라인 스크립트/스타일 0건(엄격 CSP), 외부 링크 `rel="noopener noreferrer"`, `Dockerfile` 비루트(`USER node`) 실행 및 `.dockerignore`에 `data`/`test-results`/`tests` 추가 |
| 1.6 의존성 및 CI/CD | **보강 · 검증 완료** | `npm audit` 0건(prod/dev), `.github/dependabot.yml` 신설, `.github/workflows/ci-security.yml`(PR 시크릿 미사용·최소 권한 `contents: read`·감사+전체 보안 테스트) 신설, `sync-public-data.yml` 최소 권한·타임아웃·엄격 `npm ci` 적용 |
| 1.7 배포 후 운영 | **문서화 · 기능 반영** | 72시간 유출 통지/신고 워크플로([breach-response-72h.md](breach-response-72h.md)), 활성 세션 일괄 폐기, IP 차단, 관리자 현황 및 배포 체크리스트 완비 |

---

## 2. 발견 항목 및 조치 내역 (2026-12-27)

| 위험도 | 발견 위치 | 문제 | 수정 방법 | 검증 상태 |
| --- | --- | --- | --- | --- |
| **High** | `lib/oauth.js` (`resolveSigningSecret`) | 카카오 단독 설정 시 공개값인 `KAKAO_CLIENT_ID`가 OAuth 쿠키 HMAC 키 유도에 포함되어 `fi_oauth_pending`/`fi_oauth_state` 위조 가능 | 공개 `KAKAO_CLIENT_ID` 제거(서버 비밀키만 사용, 미설정 시 32바이트 난수 폴백) | **검증 완료** (`tests/oauth-social-login.test.js`) |
| **High** | `lib/http.js`, `lib/oauth.js`, `server.js` | 비밀번호 재설정 링크·OAuth 콜백 URL 생성 시 임의 `Host` 헤더 신뢰 시 Host Header Poisoning 위험 | `Host` 형식 정규식 검증 + `resolveTrustedAppOrigin` 도입(프로덕션 신뢰 환경변수 우선, 미설정 시 임의 `Host` 거부) | **검증 완료** (`tests/password-reset.test.js`) |
| **Medium** | `lib/mailer.js` (`sendPasswordResetEmail`) | 프로덕션에서 `EMAIL_WEBHOOK_URL`에 내부망·클라우드 메타데이터(`169.254.169.254`) 또는 평문 HTTP 지정 시 SSRF 위험 및 타임아웃 부재 | `isAllowedWebhookUrl`로 프로덕션 HTTPS 강제 및 사설/루프백/메타데이터 대역 차단 + `AbortSignal.timeout(10_000)` 추가 | **검증 완료** (`tests/security-hardening.test.js`) |
| **Medium** | `server.js`, `lib/local-db.js`, `lib/supabase-db.js` | 비밀번호 변경(`POST /api/auth/password`) 시 기존 다른 기기의 활성 세션이 유지됨 | `deleteOtherSessionsByUserId` 추가 후 비밀번호 변경 시 현재 세션 외 타 기기 세션 즉시 무효화 | **검증 완료** (`tests/password-reset.test.js`) |
| **Medium** | `server.js` (`handleOAuthStart`, `handleRecommend`) | (1) `mode=link` 크로스사이트 진입 미차단 및 OAuth GET 요청 제한 완화 (2) Groq 실패 시 원문 `error.message`가 클라이언트 `meta.warning`에 노출 | (1) `Sec-Fetch-Site: cross-site` 차단 + `oauth-get` 20회/분 제한 추가 (2) 고정 안전 안내 문구 반환 + `sanitizeErrorMessage` 로그 정제 | **검증 완료** (`tests/oauth-social-login.test.js`, `tests/security-hardening.test.js`) |
| **Medium** | `lib/recommend.js`, `lib/chatbot/support.js` | Groq `fetch` 타임아웃 부재, DuckDuckGo 응답 크기 무제한 및 서버 측 URL 스킴 미검증 | Groq `AbortSignal.timeout`·프로토콜 검증 추가, DuckDuckGo 512KB 상한 및 `https?://` 필터 적용 | **검증 완료** (`tests/api-contract.test.js`, `tests/chatbot-harness.test.js`) |
| **Medium** | `scripts/sync-*.js`, `lib/shared.js` | 공공 API 동기화 실패 시 raw `err` 출력으로 쿼리 파라미터 API 키(`p_cert_key`, `serviceKey`)가 CI 로그에 노출될 위험 | `sanitizeErrorMessage`로 URL 쿼리스트링·API 키 일괄 `[REDACTED]` 마스킹 | **검증 완료** (`tests/security-hardening.test.js`, `tests/public-recipes.test.js`, `tests/ingredient-prices.test.js`, `tests/ingredient-nutrition.test.js`) |
| **Medium** | `.github/workflows/sync-public-data.yml`, `.github/workflows/ci-security.yml`, `.github/dependabot.yml` | 워크플로 최소 권한·타임아웃 미명시, `npm ci \|\| npm install` 폴백, Dependabot 및 PR 보안 CI 부재 | `permissions: contents: read`, `timeout-minutes: 15`, 엄격 `npm ci` 적용 + `dependabot.yml`·`ci-security.yml`(시크릿 미사용) 신설 | **검증 완료** (`tests/security-hardening.test.js`) |
| **Medium** | `Dockerfile`, `.dockerignore`, `vercel.json` | 컨테이너 `root` 실행, `.dockerignore`에 `data`/`test-results` 누락, `vercel.json` 정적 응답 HSTS 헤더 미명시 | `USER node` + `--chown=node:node` 적용, `.dockerignore` 확장, `vercel.json`에 `Strict-Transport-Security` 명시 | **검증 완료** (`tests/security-hardening.test.js`) |
| **Low** | `supabase/security-audit.sql`, `public/home/recommendations.js`, `public/ingredient.js` | 사전 점검 SQL 스크립트에 신규 6개 테이블·8개 RPC 미반영, 일부 외부 링크 `rel="noreferrer"`만 지정 | `security-audit.sql` 19개 테이블·15개 RPC로 최신화, 외부 링크 `rel="noopener noreferrer"` 통일 | **검증 완료** (`tests/sql-security.test.js`) |

---

## 3. GitHub 저장소 및 운영 환경 수동 설정 체크리스트

코드 외부(GitHub 설정·배포 대시보드)에서 직접 확인·활성화해야 하는 항목입니다.

1. **GitHub Settings → Security & analysis**:
   - **Dependency graph**, **Dependabot alerts**, **Dependabot security updates** 활성화 (`.github/dependabot.yml`은 코드에 반영 완료).
   - 플랜 지원 시 **Secret scanning + Push protection** 및 **Branch protection / Rulesets**(`main` 직접 푸시 제한, `Security & Regression CI` 필수 통과) 활성화.
2. **Vercel / 배포 환경변수**:
   - `APP_BASE_URL`(정확한 HTTPS 서비스 도메인), `OAUTH_STATE_SECRET`(32자 이상 랜덤), `SESSION_TTL_DAYS=30`, `CRON_SECRET` 설정.
   - `EMAIL_WEBHOOK_URL` 사용 시 프로덕션에서는 반드시 외부 `https://` 엔드포인트 사용.
3. **Supabase DB 마이그레이션 및 백업**:
   - `202612260001`, `202612270001`, `202612270002` 마이그레이션 순서대로 적용 후 `supabase/security-audit.sql`로 전 테이블 RLS·권한 확인.
   - Supabase 프로젝트 백업(PITR/일일 백업) 및 복구 절차 점검.
4. **대규모 운영 시 전역 Rate Limit**:
   - 현재 인메모리 요청 제한기는 단일 서버리스 인스턴스 기준이므로, 대규모 상용 트래픽에서는 Vercel WAF 또는 Upstash Redis 기반 전역 제한 도입을 권장합니다.
