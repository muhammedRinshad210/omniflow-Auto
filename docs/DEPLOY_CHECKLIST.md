# OmniFlow Client Deploy Checklist (Under 45 Minutes)

Follow these steps in order to launch a brand-new OmniFlow workspace on Cloudflare's free tier. You do **not** need to edit code or set Meta secrets in the terminal.

## What You Need Before Starting
- A free [Cloudflare](https://dash.cloudflare.com/) account.
- **Node.js 22 or newer** installed on your computer.
- A [Meta Business](https://business.facebook.com/) account and a Meta Developer App (see [META_SETUP.md](./META_SETUP.md) if you have not created it yet).

---

## Part 1 — Deploy OmniFlow to Cloudflare (~10 minutes)

1. **Install dependencies** in the project folder:
   ```bash
   npm install
   ```
2. **Run the one-command client deploy kit**:
   ```bash
   npm run deploy:client
   ```
   The script will:
   - Check Node.js 22+ and log you into Cloudflare (`wrangler login`).
   - Create your `omniflow-db` database if it does not exist yet and write `apps/api/wrangler.client.jsonc` (ignored by Git).
   - Apply all database migrations remotely.
   - Generate `ENCRYPTION_KEY` and `LOOKUP_HASH_SECRET` automatically and save them as Cloudflare Worker secrets (never printed to screen; optionally saved to `.omniflow-recovery.txt` for your password manager).
   - Build the web dashboard and ask for your confirmation before deploying.
3. **Copy the live URL** printed at the end (for example, `https://omniflow-auto.<subdomain>.workers.dev`).

> **Important:** If you re-run `npm run deploy:client` later to update OmniFlow, it keeps your existing `ENCRYPTION_KEY` untouched so all saved Meta tokens continue working.

---

## Part 2 — Create Your Owner Account (~2 minutes)

4. Open your live OmniFlow URL in a browser (phone or desktop).
5. On the first-run screen, enter your business name, your name, an optional email, and a memorable passphrase (**10+ characters**).
6. Click **Create owner account**. You will land in your **Inbox** with the **Setup Checklist** at the top.

---

## Part 3 — Connect Meta & Channels in the UI (~25 minutes)

7. Click **Connect channel** in the Setup Checklist (or go to **Channels -> Connect or manage setup**).
8. **Step 1 (Your Meta app):**
   - Paste your **App ID** and **App Secret** from Meta (`App Settings -> Basic`).
   - Click **Generate token** to create your 32-character **Verify Token** and copy it.
   - Click **Save Meta app details**.
9. **Step 2 (Connect each channel you use):**
   - **WhatsApp:** Paste **Phone Number ID**, **WhatsApp Business Account ID (WABA ID)**, and your permanent **System User Access Token**. Click **Save** and **Test connection** to confirm your verified business name and number.
   - **Instagram:** Choose **Instagram Login** (recommended) or **Facebook Login**, paste your **Instagram Business Account ID** and **Access Token**, then click **Save** and **Test connection**.
   - **Messenger:** Paste your **Facebook Page ID** and **Page Access Token**, then click **Save** and **Test connection**.
10. **Copy Callback URLs into Meta:**
    - Use the Callback URLs and Verify Token shown in Step 1 of the wizard to configure Webhooks in Meta and subscribe to:
      - WhatsApp: `messages`
      - Instagram: `messages`
      - Messenger: `messages`, `messaging_postbacks`
11. **Step 3 (Verify live messages):**
    - Add your personal phone number under **Add your own number as a test recipient** in the WhatsApp step and click **Send me a test message**, or send `"Hi"` from your phone to your business WhatsApp/Instagram/Messenger account.
    - Wait for the **"connected and receiving messages"** confirmation screen.

---

## Part 4 — Set Up Replies & Backups (~5 minutes)

12. Go to **Replies** to customize your English and Malayalam automatic replies and business hours, then test them with **Try a customer message**.
13. Go to **Settings** to add your team's phone numbers to **Approved test numbers / IDs** while testing. Switch to **Live** only when you are ready for automatic replies to respond to all customers.
14. **Take your first database backup:**
    ```bash
    npm run backup:d1
    ```
    Backups are saved to `backups/omniflow-backup-YYYY-MM-DD-HHMMSS.sql`. To restore a backup later:
    ```bash
    npx wrangler d1 execute omniflow-db --remote --config apps/api/wrangler.client.jsonc --file backups/<your-backup-file>.sql
    ```
15. **Emergency pause shortcut:** If you ever need to pause all automatic replies immediately from the command line, run:
    ```bash
    npm run emergency:off
    ```
