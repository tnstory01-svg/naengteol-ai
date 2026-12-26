# 냉장고 재료

냉장고 재료는 음식물 낭비와 하루 식비를 줄이기 위한 앱입니다.
사용자가 이미 가진 재료를 입력하면 만들 수 있는 메뉴, 부족한 재료,
먼저 써야 할 재료, 예상 절약 금액을 보여줍니다.

## One-Line Pitch

Turn leftover fridge ingredients into meal recommendations and visible food-cost
savings.

## Target Users
- Small households that often waste ingredients

## MVP Scope

- Ingredient input
- Recipe recommendation cards
- Missing ingredient list
- Expiration-priority ingredient hints
- Estimated savings report

## Demo Flow

1. User enters ingredients: egg, kimchi, tofu, rice, green onion.
2. The app recommends kimchi fried rice, tofu kimchi, and egg soup.
3. The app shows which ingredients are missing or optional.
4. The app highlights tofu as a priority ingredient to use today.
5. The app estimates savings compared with delivery food.

## Business Model (Ideas, not implemented)

Revenue ideas explored during planning. None are implemented in the current MVP.

## Hackathon Build Rule

Keep the first version focused on:

```text
ingredient input -> recipe results -> savings report
```

## Local Development

This MVP uses a dependency-free Node server, so it can run without installing
packages.

```bash
node server.js
```

Then open:

```text
http://localhost:3000
```

On Windows, double-click this file from the project folder:

```text
냉장고 재료 실행.cmd
```

Optional environment setup:

```bash
cp .env.example .env
```


### Database mode

`DATABASE_MODE` = `none` | `local` | `supabase`.
When `DATABASE_MODE` is unset:
- If `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are configured (and `SUPABASE_DB_ENABLED` is not `false`), both local and deployed runtimes use `supabase` so server login, pantry storage, and selection history are enabled.
- Otherwise, deployments (Vercel/production) use `none` (browser local-only login/storage; server storage APIs return `503 DATABASE_DISABLED`), and local development uses `local` (`./data/app.db.json`).
Set `DATABASE_MODE=none` explicitly to disable server DB even when Supabase credentials exist.

### Support chatbot (Gemini)

Set `GEMINI_API_KEY` (server-side only) to answer with `gemini-4-hydrogen`.
The harness in `lib/chatbot/` follows "max context, minimal response":
the full app knowledge pack (ingredient guide, recipes, safety sources, shopping
checklist, cooking tips) is sent as a fixed system instruction so Gemini's
implicit cache can reuse it, plus up to 20 recent chat messages; answers are
limited to 1–3 sentences with `thinkingLevel=low`. Without a key, or if Gemini
fails, the chatbot falls back to built-in keyword answers.

Authentication and pantry data are stored server-side in `./data/app.db.json`
by default. The file is ignored by Git. Passwords are stored as scrypt hashes,
and browser sessions use an HttpOnly cookie plus CSRF tokens.

## API and Data

- `POST /api/recommend` accepts ingredients and returns structured recipe cards.
- `POST /api/support/chat` accepts `{ message, history }` and returns `{ answer, suggestions, links }`.
- `POST /api/auth/register`, `POST /api/auth/login`, and `POST /api/auth/logout`
  manage secure account sessions.
- `GET /api/pantry` and `POST /api/pantry` manage saved ingredients for logged-in users.
- `GET /api/recommendations` returns the logged-in user's saved recommendation history.
- Supabase can be used as the primary server-side database through the REST API.
- Set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `SUPABASE_DB_ENABLED=true`
  after running `supabase/schema.sql`.
- Local development can use the JSON DB at `./data/app.db.json` with Supabase values empty.
- Deployments use `supabase` automatically when `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are set (unless `DATABASE_MODE=none` or `SUPABASE_DB_ENABLED=false`). When no server DB is connected (`DATABASE_MODE=none`), the app runs in browser local-only mode for login/pantry/history while recommendations and the support chatbot run statelessly on the server. `DATABASE_MODE=supabase` without Supabase settings returns 503 without writing a local DB.
- When `SUPABASE_DB_ENABLED=false`, Supabase can still receive recommendation
  logs through `SUPABASE_RECOMMENDATION_TABLE` and `SUPABASE_SAVINGS_TABLE`.
- Database setup SQL is in `supabase/schema.sql`.

## Deployment

Deployment-ready files are included:

- `Dockerfile`
- `render.yaml`
- `railway.toml`
- `Procfile`
- `public/` for static GitHub Pages deployment

The current deployment is [the Vercel app](https://hackerton-project1.vercel.app/).
The frontend and `/api/*` use the same origin. GitHub Pages remains an optional
static deployment with a separate backend. See [deployment settings](docs/deployment.md)
and the [implementation plan](docs/implementation-plan.md) for remaining work.
