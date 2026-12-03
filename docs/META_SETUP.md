# Meta Developer & Business Manager Setup Guide

This guide explains how to set up one Meta App to power **WhatsApp**, **Instagram DMs**, and **Facebook Messenger** in OmniFlow.

---

## 1. Create Your Meta App
1. Go to [developers.facebook.com](https://developers.facebook.com/) and open **My Apps -> Create App**.
2. Choose **Business** as the app type (or connect it to your Business Portfolio when prompted).
3. Give the app a clear name (for example, `Greenleaf Clinic Messaging`) and finish creation.
4. Go to **App Settings -> Basic** in the left sidebar:
   - Copy **App ID**.
   - Click **Show** next to **App Secret** and copy it.
   - Paste both into **OmniFlow -> Channels -> Connect or manage setup -> Step 1**.

---

## 2. Add Messaging Products to Your App
In your Meta App Dashboard, add the products you plan to use:
- **WhatsApp**: Click **Set up** on WhatsApp.
- **Instagram**: Click **Set up** on Instagram (**Instagram API with Instagram Login** is recommended because it does not require a linked Facebook Page; choose **Facebook Login** only if your setup already uses a linked Page).
- **Messenger**: Click **Set up** on Messenger.

---

## 3. Create a Permanent System User Token
Do **not** use the temporary 24-hour token from **API Setup** for production — it expires the next day. Instead:

1. Open [business.facebook.com](https://business.facebook.com/) -> **Business Settings** (gear icon).
2. Go to **Users -> System users** and click **Add**.
3. Name it (e.g., `OmniFlow Automation`) and choose the **Admin** role.
4. Click **Assign assets** and grant **Full control** to:
   - Your **App**
   - Your **WhatsApp accounts**
   - Your **Facebook Pages** and **Instagram accounts** (if using Instagram/Messenger)
5. Click **Generate new token**:
   - Select your Meta App.
   - Choose **Never expire** (or **60 days** if Meta restricts non-expiring tokens for your business).
   - Check the required permissions below and copy the generated token into OmniFlow.

---

## 4. Required Permissions (Verified Against Current Meta Docs)

### WhatsApp Cloud API
- `whatsapp_business_messaging` — send and receive WhatsApp messages.
- `whatsapp_business_management` — read phone numbers and list approved message templates from your WABA.

### Instagram Messaging API
Choose the permission set matching your **Instagram Login Type** in OmniFlow:
- **Instagram API with Instagram Login (Default / Recommended):**
  - `instagram_business_basic`
  - `instagram_business_manage_messages`
- **Instagram API with Facebook Login (Linked Page):**
  - `instagram_basic`
  - `instagram_manage_messages`
  - `pages_manage_metadata`
  - `pages_show_list`

### Facebook Messenger Platform
- `pages_messaging` — send and receive Messenger messages and postbacks.
- `pages_manage_metadata` — subscribe your Page to webhook events.
- `pages_show_list` — access the list of Pages managed by your System User.

### Optional: 7-Day Human Support Extension (`HUMAN_AGENT`)
- By default, Meta gives a **24-hour customer care window** after a customer's last message.
- OmniFlow includes a setting in **Settings -> 7-day human support extension** that sends human replies with Meta's `HUMAN_AGENT` tag between 24 hours and 7 days on Instagram and Messenger.
- **Important:** Using `HUMAN_AGENT` in Live mode requires explicit **Meta App Review approval** for the Human Agent capability on your Meta App.

---

## 5. Configure Webhooks in Meta
In OmniFlow (**Channels -> Connect -> Step 1**), copy your **Callback URLs** and **Verify Token**, then configure them in Meta:

1. **WhatsApp:** `WhatsApp -> Configuration -> Webhook` -> click **Edit**, paste the WhatsApp Callback URL + Verify Token, click **Verify and save**, then click **Manage** and subscribe to **`messages`**.
2. **Instagram:** `Instagram -> API setup with Instagram login -> Configure webhooks` -> paste the Instagram Callback URL + Verify Token, save, and subscribe to **`messages`**.
3. **Messenger:** `Messenger -> Messenger API Settings -> Webhooks` -> add your Page, paste the Messenger Callback URL + Verify Token, and subscribe to **`messages`** and **`messaging_postbacks`**.

---

## 6. Development Mode vs. Going Live (App Review & Business Verification)

| What works in Development Mode (No App Review needed) | What requires App Review & Business Verification (Live Mode) |
| :--- | :--- |
| Messaging **testers/admins** added on your Meta App (`App Roles -> Roles`) and up to 5 test WhatsApp recipient numbers added under `API Setup -> To -> Manage phone number list`. | Receiving and replying to messages from **any public customer** on WhatsApp, Instagram, or Messenger. |
| Testing webhooks, automatic replies, Inbox handovers, and templates internally. | Switching your Meta App toggle from **Development** to **Live** with **Advanced Access** on your messaging permissions. |

To go **Live**:
1. Complete **Business Verification** in **Business Settings -> Security Center** (upload business registration documents).
2. In your Meta App Dashboard, open **App Review -> Permissions and Features**, request **Advanced Access** for the permissions listed in Section 4, and submit a short screencast showing OmniFlow receiving a message, replying, and handing over to a human agent.
3. Once approved, switch your Meta App from **Development** to **Live**, and switch OmniFlow (**Settings -> Automatic reply mode**) from **Test mode** to **Live**.
