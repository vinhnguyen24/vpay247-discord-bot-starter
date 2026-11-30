# VPay247 Discord Bot Starter — Accept VietQR Payments, Settle in USDT

[![Live Sandbox](https://img.shields.io/badge/Sandbox-Try%20Live%20Demo-00E58B)](https://vpay247.net/demo)
[![Integration Guide](https://img.shields.io/badge/Docs-Discord%20Guide-0F172A)](https://vpay247.net/integrations/discord-bot)

Open-source Node.js (`discord.js` v14 + Express) starter template to sell Discord VIP roles, subscriptions, or community passes to buyers in Vietnam using **local bank VietQR** while settling **100% in USDT** with **0% chargeback risk**.

- **Try the live browser flow without signing up:** https://vpay247.net/demo
- **Discord integration guide:** https://vpay247.net/integrations/discord-bot
- **Full API reference:** https://vpay247.net/docs

---

## How It Works

```text
Member runs /buy
  └─> Bot calls POST https://vpay247.net/api/v1/checkout/sessions
        └─> Bot sends ephemeral pure-VND VietQR link (no crypto shown to buyer)
              └─> Member scans QR in any Vietnamese bank app
                    └─> VPay247 worker verifies settlement & sends signed order.paid webhook
                          └─> Express verifies HMAC-SHA256 -> bot assigns VIP role & credits USDT
```

## Features

- **`/buy` Slash Command**: Validates minimum `300,000 VND` order value and passes `discord_user_id`, `guild_id`, and `role_id` inside `metadata`.
- **HMAC-SHA256 Webhook Verification**: Validates `X-KeyPay-Timestamp` (<= 300s replay window) and `X-KeyPay-Signature` (`v1=...`) using `crypto.timingSafeEqual`.
- **Idempotent Role Assignment**: Deduplicates `order_id` before granting Discord roles and sending confirmation DMs.
- **Sandbox Ready**: Works out of the box with `kp_test_...` sandbox keys so you can test the entire role assignment flow without transferring real money.

## Quickstart (5 Minutes)

1. **Create a free VPay247 merchant account** at [https://vpay247.net/register](https://vpay247.net/register) to get your instant `kp_test_` API Key and Webhook Secret (`whsec_...`).
2. **Clone & install dependencies** (Node.js 20+ required):
   ```bash
   npm install
   cp .env.example .env
   ```
3. **Configure `.env`**:
   - Set `DISCORD_BOT_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID`, and `DISCORD_VIP_ROLE_ID` (ensure the bot's role is positioned **above** `DISCORD_VIP_ROLE_ID` in Server Settings -> Roles, with `Manage Roles` enabled).
   - Set `VPAY247_API_KEY` (`kp_test_...` for testing, `kp_live_...` for production) and `VPAY247_WEBHOOK_SECRET`.
4. **Expose your webhook endpoint over HTTPS** (e.g., Cloudflare Tunnel, ngrok, or VPS Nginx reverse proxy) and save `https://your-bot-domain.com/webhooks/vpay247` in your VPay247 Dashboard.
5. **Run the bot**:
   ```bash
   npm start
   ```

## Testing Without Real Transfers

1. Put your `kp_test_...` key in `.env`.
2. Run `/buy` inside your Discord server and open the returned `checkout_url`.
3. Click the **Simulate Paid (Sandbox)** button on the checkout page.
4. Watch `/webhooks/vpay247` verify the real `X-KeyPay-Signature` and automatically grant the VIP role in Discord.

## Links & Support

- Live Sandbox (no registration): https://vpay247.net/demo
- API Docs: https://vpay247.net/docs
- Community & Support: Telegram / Discord links on https://vpay247.net/contact

## License

MIT
