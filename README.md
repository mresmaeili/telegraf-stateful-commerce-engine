# telegraf-stateful-commerce-engine

## Scope

This repository is a sanitized, domain-neutral Node.js + Telegraf + MongoDB architecture template extracted from a production Telegram automation system. Production identifiers, payment details, and deployment configuration have been removed.

## Core capabilities

- Stateful onboarding and per-user sessions
- User wallet and transaction ledger
- Referral milestones and daily rewards
- Automated digital-product fulfillment worker with delivery tracking
- Role-gated in-chat admin panel for plans, inventory, payments, and support

## Architecture and layout

```text
Telegram API -> index.js / Middleware -> Handlers -> Services & Delivery Worker -> MongoDB
```

- `index.js` — Telegraf startup, session/auth middleware, command registration, and worker scheduling
- `config.js`, `database.js` — runtime configuration, MongoDB connection pool, and Mongoose schemas
- `src/handlers/` — admin, affiliate, digital-product, support, and wallet flows
- `src/services/` — account, inventory, payment, purchase, referral, reward, support, and delivery logic
- `src/models/` — affiliate and reward models
- `src/keyboards/`, `src/middleware/`, `src/utils/` — Telegram UI, authorization, formatting, and helpers
- `src/messages.js`, `src/constants/` — message catalog and reward constants
- `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml` — container and CI configuration

## Prerequisites and configuration

- Node.js **20.19 or newer**; Node.js **22 LTS is recommended**
- A reachable MongoDB instance. Docker Compose runs the bot container; it does not start MongoDB.

Copy `.env.example` to `.env` and set the required bot token, MongoDB URI, and at least one admin scope.

| Variable | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Required Telegram bot token |
| `MONGO_URI` | Required MongoDB connection URI |
| `ADMIN_USER_IDS` | Optional comma-separated Telegram user IDs for admin access |
| `ADMIN_GROUP_ID` | Optional Telegram admin group ID; set this or `ADMIN_USER_IDS` |
| `SUPPORT_ID` | Optional support label or contact reference |
| `BOT_NAME` | Optional bot display name |
| `BOT_USERNAME` | Optional bot username used in referral links |
| `CURRENCY_CODE` | Optional three-letter currency code; defaults to `USD` |
| `PAYMENT_ACCOUNT_REF` | Optional payment account/reference display value |
| `PAYMENT_RECIPIENT_LABEL` | Optional payment recipient display label |
| `MONGO_MAX_POOL_SIZE` | Optional MongoDB maximum pool size |
| `MONGO_MIN_POOL_SIZE` | Optional MongoDB minimum pool size |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | Optional MongoDB server-selection timeout |
| `MONGO_CONNECT_TIMEOUT_MS` | Optional MongoDB connection timeout |
| `MONGO_SOCKET_TIMEOUT_MS` | Optional MongoDB socket timeout |
| `MONGO_MAX_IDLE_TIME_MS` | Optional MongoDB maximum idle connection time |
| `MONGO_WAIT_QUEUE_TIMEOUT_MS` | Optional MongoDB wait-queue timeout |

Payment values are display configuration only. Connect a payment provider or webhook before accepting real payments.

## Quick start and CI

Local run:

```sh
cp .env.example .env
# Edit .env with your Telegram token, MongoDB URI, and admin scope.
npm ci
npm start
```

Container run:

```sh
cp .env.example .env
# Edit .env, including MONGO_URI for a reachable MongoDB instance.
docker compose up
```

GitHub Actions runs `npm ci`, a `node --check` sweep, and `docker build`; tests are optional because no test script is defined. The repository is licensed under the [MIT License](./LICENSE).
