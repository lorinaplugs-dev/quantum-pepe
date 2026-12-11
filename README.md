# Quantum Pepe

Telegram Solana trading bot (Telegraf + `@solana/web3.js`) with wallet management, quick buy/sell, sniper TP/SL, copy-trading, pump.fun launch alerts, safety checks, referrals, and a **Rewards** loyalty system.

> Trading and wallet flows talk to live Solana / Jupiter / PumpPortal APIs when configured. Always use a dedicated hot wallet.

## Features

- Multi-wallet management (create / import seed or private key)
- Token scanner + buy/sell via Jupiter (PumpPortal fallback for bonding curves)
- Sniper TP/SL, limit orders, DCA hooks
- Copy-trading, pump.fun launch alerts & auto-snipe
- Rug / honeypot safety checks (RugCheck)
- Price alerts and PNL / trade history
- Referral links
- **Rewards**: points, tiers, daily check-in + streak, referral/trade points, redeem preview, admin grant/top views

## Quick start

```bash
cp .env.example .env
# set BOT_TOKEN and optional ADMIN_ID / ADMIN_CHAT_IDS, SOLANA_RPC, REDIS_URL, COMMISSION_WALLET
npm install
npm start
```

`npm start` runs `snipe.js` (identical entry to `bot.js`). Requires Node.js `>=22.12.0`.

## Environment

See `.env.example`. Important vars:

| Variable | Purpose |
|---|---|
| `BOT_TOKEN` | Telegram bot token (**required**, never commit) |
| `ADMIN_ID` / `ADMIN_CHAT_IDS` | Extra admin Telegram IDs, comma-separated and merged (default admins `7689513854` and `6484892531` are always included) |
| `SOLANA_RPC` / `SOLANA_WS` | HTTP / websocket RPC |
| `REDIS_URL` | Optional Redis for persistent sessions |
| `COMMISSION_WALLET` / `COMMISSION_PERCENTAGE` | Optional trade commission |

## Rewards

- `/rewards` or **🎁 Rewards** in the main menu
- Daily check-in (cooldown 1/day UTC) with streak bonus
- Points from trades and successful referrals
- Tiers: Bronze → Silver → Gold → Platinum → Diamond
- Redeem preview catalog (badges / credits)
- Admins: `/grantpoints <userId> <pts>`, `/toprewards`

## Tests

```bash
npm test
node --check bot.js snipe.js lib/features.js
```

## Deploy notes (e.g. Railway / Render)

1. Set `BOT_TOKEN`, `ADMIN_CHAT_IDS=7689513854,6484892531`, and a reliable `SOLANA_RPC` (and ideally `SOLANA_WS` + `REDIS_URL`).
2. Expose `PORT` (health check server listens on `process.env.PORT || 3000`).
3. Optional: `KEEPALIVE_URL` / `RENDER_EXTERNAL_URL` for free-tier keep-alive pings.
4. Never commit `.env`.

## License

Private/public as published by the repository owner. Use at your own risk.
