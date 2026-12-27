# 간편로그인(OAuth 2.0) 설정 가이드 — Google · 카카오 · 네이버

냉장고 털기(`naengteol-ai`)는 외부 npm 패키지 없이 Node 내장 `fetch`와 `node:crypto`로 **OAuth 2.0 + PKCE(S256)** 간편로그인을 지원합니다.
환경변수에 클라이언트 키가 설정된 제공자만 로그인 모달과 `내 정보(/me.html)` 화면에 버튼이 자동으로 노출됩니다(미설정 제공자는 숨겨져 실패하는 버튼이 노출되지 않습니다).

---

## 1. 공통 필수 환경변수

| 환경변수 | 필수 여부 | 설명 |
| --- | --- | --- |
| `DATABASE_MODE` | 필수 (`local` 또는 `supabase`) | 간편로그인은 서버 DB 모드에서만 동작합니다(`none` 모드에서는 자동 숨김). |
| `APP_BASE_URL` | 배포 시 권장 | 서비스 공개 도메인 (예: `https://hackerton-project1.vercel.app`, 끝 슬래시 제외). 비워 두면 요청의 `Host` 헤더로 자동 계산합니다. |
| `OAUTH_STATE_SECRET` | **프로덕션 필수** | `fi_oauth_state`·`fi_oauth_pending` 단기 쿠키 HMAC-SHA256 서명 키(32자 이상 랜덤 문자열 권장). Vercel 서버리스 환경에서는 반드시 고정 값을 설정하세요. |

생성 예시 (PowerShell / Node):

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

---

## 2. 제공자별 등록 및 콜백 URL

로컬 개발 기준 기본 주소는 `http://localhost:3000`, 운영 배포 기준은 `https://<도메인>`입니다.

### Google (구글)
1. [Google Cloud Console](https://console.cloud.google.com/) → **API 및 서비스 > OAuth 동의 화면** 구성 (범위: `openid`, `email`, `profile`, 개인정보 처리방침 URL: `https://<도메인>/privacy.html`).
2. **사용자 인증 정보 > OAuth 클라이언트 ID 만들기 > 웹 애플리케이션** 선택.
3. **승인된 리디렉션 URI**에 아래 주소 등록:
   - 로컬: `http://localhost:3000/api/auth/oauth/google/callback`
   - 배포: `https://<도메인>/api/auth/oauth/google/callback`
4. 환경변수 설정:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`

### 카카오 (Kakao)
1. [Kakao Developers](https://developers.kakao.com/) → **내 애플리케이션 > 애플리케이션 추가하기**.
2. **제품 설정 > 카카오 로그인** 활성화 후 **Redirect URI** 등록:
   - 로컬: `http://localhost:3000/api/auth/oauth/kakao/callback`
   - 배포: `https://<도메인>/api/auth/oauth/kakao/callback`
3. **동의 항목** 설정: `닉네임(profile_nickname)` 필수/선택, `카카오계정(이메일)(account_email)` 선택(비즈 앱 전환 시 필수 가능; 이메일 미제공 시 앱의 최초 동의 화면에서 직접 입력받도록 처리되어 있습니다).
4. **보안 > Client Secret** 사용 시 발급해 `KAKAO_CLIENT_SECRET`에 입력(미사용 시 비워 두어도 동작).
5. 환경변수 설정:
   - `KAKAO_CLIENT_ID` (REST API 키)
   - `KAKAO_CLIENT_SECRET` (선택)

### 네이버 (Naver)
1. [네이버 개발자 센터](https://developers.naver.com/) → **Application > 애플리케이션 등록 > 네이버 로그인**.
2. **제공 정보 선택**: `회원이름` 또는 `별명`, `이메일 주소`.
3. **서비스 URL**: `https://<도메인>` (로컬: `http://localhost:3000`).
4. **Callback URL** 등록:
   - 로컬: `http://localhost:3000/api/auth/oauth/naver/callback`
   - 배포: `https://<도메인>/api/auth/oauth/naver/callback`
5. 환경변수 설정:
   - `NAVER_CLIENT_ID`
   - `NAVER_CLIENT_SECRET`

---

## 3. Supabase DB 마이그레이션 (Supabase 사용 시)

Supabase에 연결해 간편로그인 및 비밀번호 재설정 이메일 기능을 사용할 때는 아래 SQL 마이그레이션을 순서대로 적용하세요:

1. `supabase/migrations/202612260001_self_delete_and_breach_incidents.sql`
2. `supabase/migrations/202612270001_oauth_identities_and_consent_audit.sql`
3. `supabase/migrations/202612270002_password_resets.sql`

---

## 4. 비밀번호 찾기 이메일 발송 설정 (선택)

외부 npm 패키지 없이 아래 둘 중 하나만 설정하면 비밀번호 찾기 재설정 메일이 자동 발송됩니다(`EMAIL_WEBHOOK_URL` 우선):

1. **Resend API 사용 시**
   - `RESEND_API_KEY`: Resend API 키
   - `MAIL_FROM`: 발신자 표시 (예: `냉털 <no-reply@your-domain.com>`)
2. **자체 이메일 발송 웹훅 사용 시**
   - `EMAIL_WEBHOOK_URL`: `POST` JSON 수신 주소 (`{ type, to, subject, text, html, resetUrl, expiresMinutes }`)
   - `EMAIL_WEBHOOK_SECRET`: 선택, 설정 시 `Authorization: Bearer <secret>` 헤더 전송

> 미설정 상태에서도 서버는 안전하게 동작하며(토큰 원문 로그 미출력), `/health`의 `emailConfigured`로 연동 여부를 확인할 수 있습니다.

---

## 5. 보안 및 개인정보 보호 설계 요약

- **최초 로그인 필수 동의 게이트**: 신규 간편로그인 사용자는 `만 14세 이상` + `개인정보 수집·이용·국외 이전` 동의 화면(`/me.html?oauth=consent`)을 완료하기 전까지 DB에 계정이 생성되지 않습니다.
- **토큰 즉시 폐기**: 제공자 `access_token`·`refresh_token`은 최소 프로필 조회 직후 서버 메모리에서 폐기하며 DB나 쿠키에 저장하지 않습니다.
- **계정 탈취 방지**: 이미 가입된 이메일과 일치하는 신규 소셜 로그인은 자동 병합하지 않고, 기존 계정으로 로그인한 뒤 `내 정보 > 간편로그인 연동 관리`에서 직접 연동하도록 안내합니다.
- **소셜 전용 계정 지원**: 비밀번호가 없는 소셜 전용 계정도 `내 정보`에서 비밀번호를 추가 설정하거나, 이메일 재확인으로 안전하게 셀프 탈퇴할 수 있습니다.
