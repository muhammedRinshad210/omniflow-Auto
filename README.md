# OmniFlow

> A standalone multi-channel messaging automation web app for **WhatsApp Business Cloud API**, **Instagram DMs**, and **Facebook Messenger DMs**, built on Cloudflare's free tier.

Designed for small businesses (clinics, retail, travel agencies, salons) with a **single-tenant per client** architecture. Clients run their own isolated instance in their own free Cloudflare account, own their data, and pay Meta directly for conversation fees.

---

## Key Features

- **Unified Mobile-First Inbox**: Evergreen Mist (light) & Evergreen Night (dark) themes, English & Malayalam bilingual support (`Noto Sans Malayalam`), 24-hour Care Window tracking, WhatsApp approved template picker, human handover (`Needs human` / `Take over` / `Hand back to bot`), and 7-day `HUMAN_AGENT` support on Instagram & Messenger.
- **No-CLI Meta Onboarding**: Create your owner account in the browser, paste your Meta App ID, App Secret, and channel tokens directly into the **Connect Wizards** (`Channels -> Connect or manage setup`), copy generated Callback URLs & Verify Token, test connections live, and watch the Setup Checklist complete automatically.
- **Automatic Replies**: Keyword + Default Fallback rules with English and Malayalam responses, business hours, live **Try a customer message** simulator, and fail-closed **Test Mode** allowlist.
- **Role-Based Access**: Owner and front-desk Staff accounts backed by PBKDF2-SHA256 passphrases, HttpOnly cookies, CSRF checks, and D1 login rate-limiting.
- **One-Command Deploy & Ops Kit**: `npm run deploy:client`, `npm run backup:d1`, and `npm run emergency:off`.

---

## Tech Stack

- **Backend Runtime**: [Cloudflare Workers](https://developers.cloudflare.com/workers/) (TypeScript + [Hono](https://hono.dev/))
- **Database**: [Cloudflare D1](https://developers.cloudflare.com/d1/) (Serverless SQLite at the edge)
- **Frontend**: React 18 + Vite + Tailwind CSS + React Router + TanStack Query (Hosted via Cloudflare Workers Static Assets)
- **Tooling**: Node.js 22+, npm workspaces, Wrangler CLI, Vitest + React Testing Library, Playwright

---

## Project Structure

```text
OmniFlow/
├── apps/
│   ├── api/                   # Cloudflare Worker backend (Hono)
│   │   ├── src/               # Routes (/api/v1/*, /webhooks/*), adapters, services, middleware
│   │   └── wrangler.jsonc     # Cloudflare Worker, D1 & static-assets configuration
│   └── web/                   # React SPA (Evergreen Mist / Night, PWA)
│       ├── src/pages/         # Login, Inbox, ConversationView, Customers, Replies, Channels, ConnectWizard, Settings
│       └── tailwind.config.ts # Design system tokens
├── packages/
│   └── shared/                # ChannelAdapter interface, shared DTOs, constants
├── migrations/                # D1 SQLite migrations (0001..0008)
├── scripts/                   # deploy-client.mjs, backup-d1.mjs, emergency-off.mjs, seed.ts, seed-demo.ts, smoke-webhook.ts
├── docs/
│   ├── DEPLOY_CHECKLIST.md    # Step-by-step client launch checklist (< 45 mins)
│   ├── META_SETUP.md          # Meta App, System User token, permissions, App Review & Business Verification
│   ├── TROUBLESHOOTING.md     # Top 15 issues and plain-language fixes
│   ├── SPEC.md                # Product vision & requirements
│   ├── RULES.md               # Engineering, privacy & security rules
│   ├── ARCHITECTURE.md        # Technical architecture & D1 schema
│   └── DESIGN_SYSTEM.md       # Evergreen Mist color tokens & UI rules
└── tests/                     # Backend & adapter unit/integration test suites
```

---

## One-Command Client Deploy (Recommended)

See [`docs/DEPLOY_CHECKLIST.md`](docs/DEPLOY_CHECKLIST.md) for the complete non-technical walkthrough.

```bash
npm install
npm run deploy:client
```

What `npm run deploy:client` does:
1. Verifies Node.js 22+ and logs in with Cloudflare Wrangler if needed.
2. Creates the remote `omniflow-db` D1 database if missing and writes a gitignored `apps/api/wrangler.client.jsonc`.
3. Applies all D1 migrations remotely.
4. Generates `ENCRYPTION_KEY` and `LOOKUP_HASH_SECRET` as Worker secrets (idempotent — preserves existing `ENCRYPTION_KEY` on re-runs so saved tokens stay readable).
5. Builds `apps/web`, asks for confirmation, and deploys to Cloudflare Workers.
6. Prints your live URL. Open it in a browser, create the owner account, and follow the **Setup Checklist** to paste your Meta credentials in the UI.

---

## Operations & Maintenance

- **Back up remote D1 database** (saves a dated `.sql` file in gitignored `backups/`):
  ```bash
  npm run backup:d1
  ```
  Restore from a backup file:
  ```bash
  npx wrangler d1 execute omniflow-db --remote --config apps/api/wrangler.client.jsonc --file backups/<backup-file>.sql
  ```
- **Emergency pause all automatic replies remotely**:
  ```bash
  npm run emergency:off
  ```
- **Optional CLI Secret Fallback**: If you prefer Worker env fallbacks for Meta webhooks (`META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`), you can still set them with `npx wrangler secret put <NAME>`. Values saved in the OmniFlow **Connect** UI take priority and fall back to Worker env vars only when not set in D1.

---

## Local Development & Testing

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure local Worker env** (`apps/api/.dev.vars`, gitignored):
   ```powershell
   Copy-Item .env.example apps/api/.dev.vars
   ```
   Generate local `ENCRYPTION_KEY` (64-char hex or 32-byte base64) and `LOOKUP_HASH_SECRET` (64-char hex):
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
3. **Migrate & seed local D1**:
   ```bash
   npm run d1:migrate:local
   npm run seed:demo
   ```
4. **Run local dev servers**:
   ```bash
   npm run dev
   # In a second terminal for Vite hot reload:
   npm --workspace=apps/web run dev
   ```
5. **Run tests, lint, build & smoke checks**:
   ```bash
   npm test
   npm --workspace=apps/web run test
   npm run lint
   npm run build
   npm run smoke
   ```
