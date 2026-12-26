# 보안 취약점 점검 및 보강 리포트 (2026-12-26)

대상 저장소: `tnstory01-svg/naengteol-ai` (냉장고 털기)

---

## 1. 점검 범위 및 요약

| 점검 영역 | 상태 | 요약 |
| --- | --- | --- |
| 의존성 취약점 (`npm audit`) | **양호 (0건)** | 전체 70개 패키지 기준 Critical/High/Moderate/Low 취약점 0건 |
| 인증 · 비밀번호 저장 | **보강 완료** | 서버 `scrypt` + `timingSafeEqual`(로그인 타이밍 균일화), 로컬 모드 `PBKDF2-SHA256` 100,000회 상향, 계정별(이메일 해시) 무차별 대입 제한 추가, 셀프 탈퇴 시 비밀번호 재확인 적용 |
| 세션 · 쿠키 · CSRF | **보강 완료** | `HttpOnly` · `SameSite=Lax`(분리 출처만 `None`) · `Secure`, `assertCsrf`를 상수 시간 비교(`timingSafeEqual`)로 보강 |
| IP 식별 · 요청 제한 | **보강 완료** | Vercel 환경(`VERCEL=1`)에서 위조 불가 헤더 `x-vercel-forwarded-for` 우선 신뢰, 대용량 요청 스트림 `overflowed` 가드 추가 |
| XSS · 출력 인코딩 · CSP | **양호 / 보강 완료** | 전 페이지 `script-src 'self'`, `style-src 'self'`, 인라인 스크립트/스타일 없음. 모든 `innerHTML`에 `escapeHtml`/`escapeAttr` 적용 확인 + `cookTimeMinutes` 명시적 숫자 캐스팅 추가 |
| SQL 인젝션 · DB 접근 통제 | **양호** | PostgREST 파라미터 `encodeURIComponent` 인코딩, 모든 테이블 RLS 활성화, `anon`/`authenticated` 권한 회수, `SECURITY DEFINER` RPC `search_path = pg_catalog, public, pg_temp` 고정 |
| CORS · 보안 헤더 · 비밀정보 | **양호** | 와일드카드(`*`) 금지, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `Permissions-Policy`, 오류 응답 내 키/SQL 원문 미노출 |

---

## 2. 발견 항목 및 조치 내역

### [Medium] 1. CSRF 토큰 문자열 일반 비교 (`lib/http.js`)
- **현황**: `assertCsrf()`가 `token !== session?.csrfToken` 일반 문자열 비교를 사용하고 있었습니다.
- **조치**: `node:crypto`의 `timingSafeEqual`을 사용한 상수 시간 버퍼 비교로 변경했습니다.

### [Medium] 2. Vercel 환경에서 `X-Forwarded-For` 헤더 스푸핑 가능성 (`lib/http.js`)
- **현황**: `getClientIp()`가 클라이언트가 임의로 덧붙일 수 있는 `x-forwarded-for` 첫 번째 IP를 바로 신뢰해 IP 차단 및 요청 제한(rate limit) 우회 여지가 있었습니다.
- **조치**: `process.env.VERCEL === "1"` 환경에서는 Vercel 엣지가 직접 설정하는 `x-vercel-forwarded-for`를 최우선으로 사용하도록 수정했습니다.

### [Medium] 3. 계정(이메일) 단위 로그인·탈퇴 무차별 대입 제한 부재 (`server.js`, `lib/http.js`)
- **현황**: 기존 `/api/auth/*` 요청 제한은 IP 기준(분당 10회)만 적용되어 분산 IP를 이용한 특정 계정 크리덴셜 스터핑에 취약할 수 있었습니다.
- **조치**: `createRateLimiter().enforceKey()`를 추가해 `POST /api/auth/login` 및 `POST /api/auth/account/delete`에 이메일 SHA-256 해시 기준 분당 10회 제한을 함께 적용했습니다.

### [Medium] 4. 초과 크기 요청 본문 스트림 처리 미흡 (`lib/http.js`)
- **현황**: `readJson()`이 `maxBytes` 초과 시 `reject`만 호출하고 이후 도착하는 `data` 청크에 대한 차단 플래그가 없었습니다.
- **조치**: `overflowed` 플래그로 즉시 청크 버퍼링을 중단하고 스트림을 비워(`request.resume()`) 메모리 낭비와 중복 reject를 방지했습니다.

### [Low] 5. 브라우저 로컬 모드 PBKDF2 반복 횟수 상향 (`public/shared/local-account.js`)
- **현황**: 로컬 연결 모드 비밀번호 해시 `PBKDF2_ITERATIONS`가 `10,000`회였습니다.
- **조치**: OWASP 권장 기준에 맞춰 `100,000`회로 상향했습니다(기존 저장 해시는 저장된 반복 횟수를 읽어 하위 호환 검증).

### [Low] 6. 레시피 조리 시간 숫자 방어 캐스팅 (`public/home/recommendations.js`)
- **현황**: 서버에서 이미 `clampInt`로 정제하지만, 클라이언트 템플릿에 방어적 `Number(...)` 캐스팅이 없었습니다.
- **조치**: `Number(recipe.cookTimeMinutes) || 0`으로 명시적 숫자 변환을 적용했습니다.

---

## 3. 운영 시 지속 점검 권장 사항
1. **Supabase 재개 시 신규 마이그레이션 적용**: `supabase/migrations/202612260001_self_delete_and_breach_incidents.sql`을 적용하면 셀프 탈퇴 원자적 RPC(`delete_user_account`)와 유출 사고 테이블(`security_breach_incidents`)이 활성화됩니다.
2. **분산 서버리스 환경의 Rate Limit 한계 인지**: 현재 인메모리 요청 제한기는 단일 서버리스 인스턴스 단위로 동작합니다. 대규모 트래픽·상용 운영 시 Vercel WAF 또는 Upstash Redis 기반 전역 요청 제한 도입을 권장합니다.
3. **유출 인지 시 즉시 키 로테이션**: `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `CRON_SECRET`, `ADMIN_PASSWORD`가 노출된 경우 즉시 재발급하고 관리자 패널의 **‘다른 활성 세션 일괄 폐기’** 기능을 실행하세요(`docs/breach-response-72h.md` 참고).
