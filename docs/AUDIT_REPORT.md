# OmniFlow Security, Correctness & Usability Audit Report

**Audit Date:** 2026-12-03  
**Scope:** Full repository (`apps/api`, `apps/web`, `packages/shared`, `migrations`, `scripts`, `tests`)

---

## 1. Executive Summary of Findings & Fixes

| Severity | Area | Finding | Fix Applied | Proof / Verification Test |
| :--- | :--- | :--- | :--- | :--- |
| **Critical** | Deploy Kit (`scripts/deploy-client.mjs`) | Generated 64-char hex `ENCRYPTION_KEY`, whereas `isValidEncryptionKey()` requires 32-byte Base64 (44 chars). Deploying a fresh client would fail AES-256-GCM validation at runtime. | Changed `ENCRYPTION_KEY` generation to `crypto.randomBytes(32).toString('base64')` while keeping `LOOKUP_HASH_SECRET` as hex. | `tests/audit-security-correctness.test.ts` (`Crypto key validation`) + `node scripts/deploy-client.mjs --dry-run` |
| **High** | Security Headers (`apps/api/src/index.ts`) | Missing `Content-Security-Policy` and `Strict-Transport-Security` headers on responses. | Added strict SPA `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; ... frame-ancestors 'none'; object-src 'none'`) and HSTS for HTTPS requests. | `tests/audit-security-correctness.test.ts` (`Security headers include strict CSP...`) |
| **High** | Correctness — Business Hours (`apps/api/src/services/automation.ts`) | `localHour >= startHour && localHour < endHour` always returned `false` for overnight/midnight-crossing schedules (e.g., `startHour: 20, endHour: 4`). | Updated `isWithinBusinessHours()` to handle `startHour > endHour` (`localHour >= startHour \|\| localHour < endHour`) and `startHour === endHour` (always open). | `tests/audit-security-correctness.test.ts` (`Business hours across timezones & midnight-crossing schedules`) |
| **High** | Correctness — Malayalam Matching (`apps/api/src/services/automation.ts`) | `matchSingleKeyword()` performed raw `.includes()` without Unicode `.normalize('NFC')`, chillu joiner normalization, or ZWJ/ZWNJ stripping, causing valid Malayalam & Manglish variations to miss rules. | Added `normalizeTextForMatching()` performing `.normalize('NFC')`, atomic chillu folding (`ന്\u200d` -> `ൻ`, etc.), `\u200C`/`\u200D` stripping, and uniform lowercase folding. | `tests/audit-security-correctness.test.ts` (`Malayalam NFC/ZWJ/Manglish`) |
| **High** | Database Performance (`migrations/0008_audit_indexes.sql`) | `EXPLAIN QUERY PLAN` revealed missing composite indexes on `conversations(tenant_id, contact_id)`, `contacts(tenant_id, created_at DESC)`, `users(role)`, `tenants(is_demo, created_at ASC)`, `channel_connections(tenant_id, created_at ASC)`, `automation_rules(tenant_id, priority DESC, created_at ASC)`, and `messages(tenant_id, conversation_id, sender_type, created_at DESC)`. | Added `migrations/0008_audit_indexes.sql` creating all 7 indexes. | `tests/audit-security-correctness.test.ts` (`EXPLAIN QUERY PLAN proves zero full table scans`) |
| **High** | Handover Race (`apps/api/src/services/webhookPipeline.ts`) | If staff took over a chat (`handover_state = 'human_assigned'`) while rule matching/decryption was in flight, the bot could still insert & send an auto-reply. | Added fresh `handover_state` re-check right before inserting/sending outbound bot reply (alongside `idx_messages_in_reply_to` DB constraint). | `tests/audit-security-correctness.test.ts` (`Handover race guard stops bot reply when staff takes over mid-flight`) |
| **Medium** | Session Fixation (`apps/api/src/routes/auth.ts`) | `POST /api/v1/auth/login` issued a fresh session cookie without invalidating a pre-existing `omniflow_session` cookie row in `sessions`. | Hashed and deleted any prior incoming `omniflow_session` row in D1 before issuing the rotated session. | `tests/audit-security-correctness.test.ts` (`session fixation revokes old cookie on login`) |
| **Medium** | Tablet Usability (`apps/web/src/pages/Inbox.tsx`, `AppShell.tsx`, `ConversationView.tsx`) | At `768px` width, fixed `md:w-64` sidebar + `md:w-[360px]` conversation list squeezed the reply composer `<textarea>` down to `30px` wide. | Adjusted tablet widths (`md:w-52 lg:w-64` sidebar, `md:w-[236px] lg:w-[340px] xl:w-[390px]` list pane, responsive `"Take over"` label). | `apps/web/e2e/audit.mjs` (`0` overflow & usable composer across `768px` & `1280px`) |
| **Medium** | WCAG 2.1 AA (`apps/web/src/pages/Replies.tsx`, `ConversationView.tsx`) | Axe flagged `label-content-name-mismatch` on `Up`/`Down` buttons and `scrollable-region-focusable` on the message thread container (`.h-full`). | Aligned `aria-label` to begin with visible text (`Up — move ...`), added `tabIndex={0} role="region" aria-label="Conversation messages"` on the scroll region. | `apps/web/e2e/audit.mjs`: **0** axe violations across 50 screen/width/theme views |
| **Medium** | Touch Targets (`apps/web/src/components/ui.tsx`, `Inbox.tsx`, `Login.tsx`, `Replies.tsx`, `ConnectWizard.tsx`, `Settings.tsx`) | Small buttons, channel chips, quick-reply snippets, step dots, and tag `×` buttons measured `26–40px` height (`< 44px` mobile minimum). | Updated `Button` `size="sm"`, filter chips, snippets, step dots, password toggle, and chip remove controls to `min-h-[44px]`/`min-w-[44px]`. | `apps/web/e2e/audit.mjs`: **0** targets `< 44px` across all 50 audited views |
| **Medium** | Multi-Channel Expiry Status (`apps/api/src/routes/v1/setup.ts`) | When multiple accounts of the same channel type existed, `'active'` overwrote `'expired'`, hiding the expired token banner. | Prioritized `'expired'` over `'active'` when aggregating channel health in `/api/v1/setup/status`. | Code inspection + `apps/web/src/__tests__/app.test.tsx` |
| **Low** | Owner Setup UX (`apps/api/src/middleware/auth.ts`) | `GET /api/v1/auth/setup` returned `401` once an owner existed, causing a noisy browser 401 network error on `/login`. | Allowed `GET /api/v1/auth/setup` publicly (`{ ok: true, setupRequired: boolean }`) while keeping `POST /api/v1/auth/setup` strictly blocked after first setup. | `tests/auth.test.ts` + `tests/audit-security-correctness.test.ts` |
| **Low** | Recovery CLI (`scripts/reset-owner.mjs`) | Missing CLI recovery tool if the owner forgets their passphrase (since no email provider is required). | Added `npm run reset:owner` (`scripts/reset-owner.mjs`) updating the owner PBKDF2-SHA256 hash and revoking all active owner sessions. | `node scripts/reset-owner.mjs --dry-run` |

---

## 2. Full Route, Auth, Role, Tenant Isolation & CSRF Audit

All `/api/v1/*` routes pass through `apiAuthMiddleware` in `apps/api/src/middleware/auth.ts`. State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) require **both** `X-OmniFlow-CSRF` and `Origin`/`Referer`/`Sec-Fetch-Site` same-origin validation (`verifyCsrf`).

| Method | Path | Auth Required | Role | `tenant_id` Filter | CSRF Guard | Verified |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/health` | No (public health check) | Any | N/A (no tenant data) | N/A | Yes |
| `GET` | `/api/v1/auth/setup` | No (returns boolean only) | Any | Global single-owner check | N/A | Yes |
| `POST` | `/api/v1/auth/setup` | Unauthenticated ONLY when no owner exists (401/403 afterward) | First Owner | Creates/resolves single tenant | Same-Origin | Yes |
| `POST` | `/api/v1/auth/login` | No (D1 IP rate-limited: 5/15m, fail-closed) | Any user | Scoped via `resolvePrimaryTenant` | Same-Origin | Yes |
| `POST` | `/api/v1/auth/logout` | Session Cookie (`omniflow_session`) | Any user | `WHERE id = ? AND tenant_id = ?` | `verifyCsrf` | Yes |
| `GET` | `/api/v1/auth/me` | Session Cookie | Any user | `c.get('tenantId')` | N/A | Yes |
| `GET`/`POST`/`DELETE` | `/api/v1/auth/users(/:id)` | Session Cookie | **Owner only** (`requireOwner`) | `WHERE tenant_id = ?` | `verifyCsrf` on `POST`/`DELETE` | Yes |
| `GET`/`POST` | `/api/v1/webhooks/whatsapp` | `verify_token` (`GET`), raw-body HMAC (`POST`) | Meta | Lookup by `channel_type + account_id` -> injects channel's `tenant_id` | Meta Signature | Yes |
| `GET`/`POST` | `/api/v1/webhooks/instagram` | `verify_token` (`GET`), raw-body HMAC (`POST`) | Meta | Lookup by `channel_type + account_id` -> injects channel's `tenant_id` | Meta Signature | Yes |
| `GET`/`POST` | `/api/v1/webhooks/messenger` (+ `/facebook` alias) | `verify_token` (`GET`), raw-body HMAC (`POST`) | Meta | Lookup by `channel_type + account_id` -> injects channel's `tenant_id` | Meta Signature | Yes |
| `GET` | `/api/v1/setup/status` | Session Cookie | Any user | `WHERE tenant_id = ?` on every query | N/A | Yes |
| `GET`/`PUT`/`POST` | `/api/v1/settings/meta-app*` | Session Cookie | **Owner only** | `WHERE tenant_id = ?` | `verifyCsrf` on `PUT`/`POST` | Yes |
| `GET`/`PUT` | `/api/v1/settings/automation` | Session Cookie | **Owner only** | `WHERE tenant_id = ?` | `verifyCsrf` on `PUT` | Yes |
| `GET` | `/api/v1/usage` | Session Cookie | Any authenticated | `WHERE tenant_id = ?` on every count | N/A | Yes |
| `GET`/`POST`/`PUT`/`DELETE` | `/api/v1/channels(/:id)` | Session Cookie | **Owner only** | `WHERE tenant_id = ?` | `verifyCsrf` on mutations | Yes |
| `POST` | `/api/v1/channels/:id/test` | Session Cookie | **Owner only** | `WHERE id = ? AND tenant_id = ?` | `verifyCsrf` | Yes |
| `POST` | `/api/v1/channels/:id/send-test` | Session Cookie | **Owner only** | `WHERE id = ? AND tenant_id = ?` | `verifyCsrf` | Yes |
| `GET` | `/api/v1/channels/:id/templates` | Session Cookie | Owner + Staff | `WHERE id = ? AND tenant_id = ?` | N/A | Yes |
| `GET` | `/api/v1/conversations` | Session Cookie | Owner + Staff | `WHERE conv.tenant_id = ?` (+ join tenant checks) | N/A | Yes |
| `GET` | `/api/v1/conversations/:id/messages` | Session Cookie | Owner + Staff | `WHERE id = ? AND tenant_id = ?` | N/A | Yes |
| `POST` | `/api/v1/conversations/:id/messages` (+ `/reply`, `/send-template`, `/read`, `/handover/*`) | Session Cookie | Owner + Staff | `WHERE id = ? AND tenant_id = ?` | `verifyCsrf` | Yes |
| `GET` | `/api/v1/customers` | Session Cookie | Owner + Staff | `WHERE ct.tenant_id = ?` (+ keyed HMAC hash search) | N/A | Yes |
| `GET`/`POST` | `/api/v1/rules`, `/api/v1/rules/test` | Session Cookie | Owner + Staff (`GET`/`POST /test`), **Owner** (`POST /`) | `WHERE tenant_id = ?` | `verifyCsrf` on `POST` | Yes |
| `PUT`/`DELETE` | `/api/v1/rules/:id` | Session Cookie | **Owner only** | `WHERE id = ? AND tenant_id = ?` | `verifyCsrf` | Yes |
| `ALL` | `/api/v1/admin/*` (Stage-2 compatibility) | Session Cookie (global `/api/v1/*`) | **Owner** for `/settings`, `/accounts*`, `/rules` write, `/webhook-info`; Owner+Staff read/reply | `tenant_id` on every query | `verifyCsrf` on mutations | Yes |

---

## 3. Secrets, Logging, CPU Budget & Encryption Key Rotation

- **Secret Non-Leakage**:
  - `GET /api/v1/settings/meta-app` never returns `encrypted_app_secret` or raw `webhook_verify_token` (only boolean `configured` and `verify_token_preview`).
  - `channel_connections` queries exclude `encrypted_access_token`; UI only receives `token_preview` (first 4 + last 4 characters).
  - `contacts` queries never expose `encrypted_platform_sender_id` or `lookup_hash`.
  - Scan of built `apps/web/dist/assets/*.js` returned **0** occurrences of `ENCRYPTION_KEY`, `LOOKUP_HASH_SECRET`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, or sample token prefixes.
  - Grep of all `console.*` calls across `apps/api/src`, `apps/web/src`, `packages/shared/src` confirmed only structural status codes and masked/non-PII IDs are logged (plus regex redaction `\d{6,}` on caught exception messages and `raw_payload_preview`).
- **Free-Tier CPU Budget**:
  - `PBKDF2-SHA256` runs natively via `crypto.subtle.deriveBits` at `10,000` iterations (`< 5 ms` locally; leaving headroom under the 10 ms Workers Free Tier CPU limit).
  - `resolveWebhookSecrets()` caches decrypted D1 `app_credentials` in module memory for **60 seconds** (`APP_CREDENTIALS_CACHE_TTL_MS = 60_000`), avoiding D1 reads and AES-GCM decryption on burst webhooks.
- **Encryption Key Rotation Story**:
  - All AES-256-GCM ciphertexts are stored with a versioned prefix: `v1:<12-byte-iv-hex>:<ciphertext-hex>` (`apps/api/src/services/crypto.ts`).
  - Re-running `npm run deploy:client` preserves any existing `ENCRYPTION_KEY` secret in Cloudflare so tokens never become unreadable.
  - Live automated rotation script is **deferred** post-MVP: because the version tag is `v1:` and `Env` currently binds a single `ENCRYPTION_KEY`, zero-downtime key rotation requires adding an optional `ENCRYPTION_KEY_V2` binding and batch re-encrypting `app_credentials.encrypted_app_secret`, `channel_connections.encrypted_access_token`, and `contacts.encrypted_platform_sender_id` in D1 (while leaving `lookup_hash` untouched because it depends on `LOOKUP_HASH_SECRET`).

---

## 4. Could NOT Be Verified Without Live Meta & Cloudflare Access

Be explicit: the following items were tested only against local mocks / SQLite / headless Chrome and **could not be verified live** without real Meta Business credentials or running a real Cloudflare Workers deploy:
1. **Real Meta Graph API Responses**: Actual HTTP calls to `graph.facebook.com/v22.0/...` and `graph.instagram.com/v22.0/...` for `verifyChannelConnection`, WhatsApp text/template sends, Instagram (`instagram_login` & `facebook_login`), Messenger sends, and `POST /channels/:id/send-test` (all verified using mocked `fetch` adapters).
2. **Meta App Review & Business Verification Enforcement**: Live behavior of the `HUMAN_AGENT` tag (`MESSAGE_TAG`) between 24 h and 7 days, Advanced Access permissions (`instagram_business_manage_messages`, `pages_messaging`, `whatsapp_business_messaging`), and Meta rate-limiting behavior on unverified apps.
3. **Meta Webhook Delivery Timing & Edge Signatures**: Real Meta webhook retry behavior, real-world latency/clock skew on `read.watermark` and `delivery.mids[]`, and live Meta Dashboard verification handshakes against a public `*.workers.dev` HTTPS URL.
4. **Live Cloudflare Production Runtime**: Remote D1 execution (`--remote`), Worker CPU measurement on Cloudflare's V8 isolate hardware (local Node/BoringSSL Web Crypto timing was verified instead), and `wrangler deploy` output (`--dry-run` verified only, per explicit no-deploy instruction).

---

## 5. Final Verification Results

- **`npm test`**: Exited `0` — **141/141 tests passed** across 42 suites (includes `tests/audit-security-correctness.test.ts` proving `EXPLAIN QUERY PLAN` zero-SCAN across 26 queries, CSP + anti-fixation, 3x webhook replay idempotency across WA/IG/Messenger, handover mid-flight race abort, midnight-crossing business hours, and Malayalam NFC/ZWJ/Manglish matching).
- **`npm --workspace=apps/web run test`**: Exited `0` — **7/7 RTL tests passed**.
- **`npm run lint`**: Exited `0` across `@omniflow/api`, `@omniflow/web`, `@omniflow/shared`.
- **`npm run build`**: Exited `0` (`apps/web` entry bundle `80.20 kB` gzipped; `ConnectWizard` lazy chunk `7.09 kB` gzipped).
- **`node apps/web/e2e/audit.mjs`**: Exited `0` — **50/50 views** (`320`, `360`, `390`, `768`, `1280` px in light & dark themes) had **0 horizontal overflow**, **0 touch targets < 44 px**, and **0 WCAG 2.1 AA axe-core violations**, plus full end-to-end first-run owner setup -> Connect Wizard -> Inbox Take over -> Reply -> Hand back click-through.
- **`npm run smoke`**: Exited `0` against local `wrangler dev` (`BypassSandbox: true`).
- **`node scripts/deploy-client.mjs --dry-run` & `node scripts/reset-owner.mjs --dry-run`**: Exited `0`.

---

## 6. Owner 15-Item Go-Live Checklist

1. Run `npm install` and `npm run deploy:client` (confirm deploy only when ready), then copy the printed `*.workers.dev` URL.
2. Open the live URL on phone or desktop and create your **Owner account** using a memorable **10+ character passphrase**.
3. Open **Channels -> Connect or manage setup -> Step 1 (Your Meta app)** and paste your Meta **App ID** and **App Secret** (`developers.facebook.com -> App Settings -> Basic`).
4. Click **Generate token** under **Webhook Verify Token**, copy it, and click **Save Meta app details**.
5. Create a **System User** with Admin role in `business.facebook.com -> Business Settings -> Users -> System users`, assign **Full control** over your App, WhatsApp accounts, Instagram account, and Facebook Page, and generate a **never-expiring access token**.
6. In **Step 2 -> WhatsApp**, paste **Phone Number ID**, **WABA ID**, and your System User **Access Token**, save, and click **Test connection** to confirm your verified business name & phone number.
7. Add your personal phone number under `WhatsApp -> API Setup -> To -> Manage phone number list` in Meta, enter it in OmniFlow's **Test WhatsApp phone number** field, and click **Send me a test message**.
8. Configure the **WhatsApp Webhook** in Meta (`WhatsApp -> Configuration -> Webhook`) using the WhatsApp Callback URL and Verify Token from Step 1, and subscribe to the **`messages`** field.
9. *(If using Instagram)* In **Step 2 -> Instagram**, select **Instagram Login** (or **Facebook Login** + Page ID), paste your **Instagram Business Account ID** & token, run **Test connection**, and configure Meta's Instagram webhook (`messages`).
10. *(If using Messenger)* In **Step 2 -> Messenger**, paste your **Facebook Page ID** & **Page Access Token**, run **Test connection**, and configure Meta's Messenger webhook (`messages`, `messaging_postbacks`).
11. Advance to **Step 3** and send `"Hi"` from a test phone/account to each connected channel until you see **"<Channel> is connected and receiving messages"**.
12. Open **Replies** and review/customize your English and Malayalam greetings, fallback reply, business hours, and test phrasing in **Try a customer message**.
13. Open **Settings -> Team accounts** to create **Staff** logins for front-desk staff (optional) and verify **Test mode** works cleanly with your allowlisted test phones/IDs.
14. Run your first remote backup via `npm run backup:d1` and verify your Meta App has **Advanced Access + Business Verification** approved and toggled from **Development** to **Live**.
15. In **OmniFlow -> Settings**, switch **Automatic reply mode** from **Test mode** to **Live** and confirm in the dialog. (Keep `npm run emergency:off` and `npm run reset:owner` bookmarked for emergencies.)
