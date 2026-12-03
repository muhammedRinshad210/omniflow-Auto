# OmniFlow Troubleshooting Guide (Top 15 Issues)

Plain-language fixes for the most common setup and day-to-day issues.

---

### 1. Meta says "The callback URL or verify token couldn't be validated"
- **Fix:** Open **OmniFlow -> Channels -> Connect -> Step 1**, click **Regenerate** on **Verify Token** if needed, copy the exact **Callback URL** for that specific channel (`/whatsapp`, `/instagram`, or `/messenger`) and the exact **Verify Token**, and paste both into Meta without extra spaces.

### 2. Messages arrive in Meta, but nothing shows up in OmniFlow Inbox
- **Fix:** Check that you subscribed to the webhook fields in Meta:
  - WhatsApp: `messages`
  - Instagram: `messages`
  - Messenger: `messages` and `messaging_postbacks`
  Also confirm your **App Secret** in **Channels -> Connect -> Step 1** matches **App Settings -> Basic -> App Secret** in Meta (invalid App Secrets cause OmniFlow to reject unsigned/mismatched events).

### 3. Automatic replies are not sending when a customer messages
- **Fix:** Check **Settings -> Automatic reply mode**:
  - If **Paused (Off)**, switch to **Test mode** or **Live**.
  - If **Test mode**, automatic replies only send to numbers/IDs listed under **Approved test numbers / IDs** in **Settings** (fail-closed by design).
  - Also check **Inbox** — if the chat is marked **Needs human** or **With staff**, automatic replies pause until you click **Hand back to bot**.

### 4. Red banner: "Connection needs attention — your Meta access expired" (Error 190)
- **Fix:** Your Meta access token expired (usually because a temporary 24-hour token was used). Click **Update connection** in the banner, generate a **never-expiring System User token** in Meta Business Settings, paste it into Step 2, save, and click **Test connection**.

### 5. Error 131047 / "24-hour customer care window has closed" on WhatsApp
- **Fix:** Meta blocks free-form WhatsApp replies more than 24 hours after the customer's last message. Click the **Template** button in the Conversation composer to send an approved WhatsApp template instead.

### 6. Instagram DMs are not sending or fail with an error
- **Fix:** Check **Login Type** in **Channels -> Connect -> Instagram**:
  - If you set up **Instagram API with Instagram Login**, select **Instagram Login**.
  - If you set up **Instagram API with Facebook Login**, select **Facebook Login** and enter your **Linked Facebook Page ID**.

### 7. Messenger replies fail or Page Name test fails
- **Fix:** Make sure you pasted a **Page Access Token** (not a User Token) and the **Facebook Page ID** (not your App ID). Ensure your System User has **Full control** on that Page and `pages_messaging` + `pages_manage_metadata` permissions.

### 8. WhatsApp "Send me a test message" fails in Development Mode
- **Fix:** In Meta's **WhatsApp -> API Setup**, under **To**, click **Manage phone number list** and add/verify your personal WhatsApp number with OTP first. Also make sure that same number is in OmniFlow's **Test Mode allowlist**.

### 9. "Access token contains spaces or line breaks" when pasting
- **Fix:** Some PDFs or browsers insert line breaks when copying long tokens. Paste into a plain text editor or click Meta's **Copy** icon directly, and try again.

### 10. WhatsApp template list is empty or shows an error
- **Fix:** Make sure your **WhatsApp Business Account ID (WABA ID)** is saved in **Channels -> Connect -> WhatsApp**, your token includes `whatsapp_business_management`, and at least one template has **Approved** status in Meta Business Manager.

### 11. Malayalam text looks clipped or wraps awkwardly
- **Fix:** OmniFlow uses `.chat-bubble-text` with `Noto Sans Malayalam` and generous line height (`1.65`). If you see clipping on an older device, make sure the device OS or browser is updated and refresh the page.

### 12. Staff member cannot see Channels or Settings options
- **Fix:** By design, **Staff** accounts can answer chats in **Inbox** and view **Customers**, while only the **Owner** account can change channels, automatic reply rules, or workspace settings.

### 13. Locked out after too many failed sign-in attempts
- **Fix:** OmniFlow rate-limits repeated failed sign-in attempts for 15 minutes to protect your account. Wait 15 minutes and sign in again with the correct passphrase.

### 14. Warning banner: "80% or 95%+ of today's free-tier allowance used"
- **Fix:** Check **Settings -> Plan capacity**. If a sudden spike is happening, click **Pause all automatic replies** in **Settings** (or run `npm run emergency:off` from your terminal) until traffic settles, or consider upgrading your Cloudflare Workers plan.

### 15. Re-running `deploy:client` or moving to a new machine
- **Fix:** Always keep your existing `ENCRYPTION_KEY` secret untouched on Cloudflare. Re-running `npm run deploy:client` automatically detects and preserves `ENCRYPTION_KEY` so stored Meta tokens remain readable.
