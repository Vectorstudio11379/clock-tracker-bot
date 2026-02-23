# Deploy Clock Tracker Bot to Replit

## Quick Start (Import from GitHub)

1. Go to [replit.com](https://replit.com) and sign in
2. Click **Create Repl** → **Import from GitHub**
3. Paste your repo URL: `https://github.com/YOUR-USERNAME/clock-tracker-bot`
4. Click **Import**
5. Add Secrets (see below) and click **Run**

### 2. Add your files

Ensure these files are in the repl:
- `index.js`
- `database.js`
- `utils.js`
- `package.json`
- `.replit`
- `replit.nix`

### 3. Set environment variables (Secrets)

1. Click the **Tools** (wrench) icon or **Secrets** in the left sidebar
2. Add these secrets (Replit calls them "Secrets" – they're like `.env`):

| Secret | Value |
|--------|-------|
| `TELEGRAM_BOT_TOKEN` | Your bot token from @BotFather |
| `ADMIN_TELEGRAM_IDS` | Your Telegram ID (from @userinfobot), e.g. `123456789` |

Optional:
- `WEEKLY_REPORT_DAY` – 0–6 (Sunday–Saturday)
- `WEEKLY_REPORT_HOUR` – 0–23 (24h format)
- `END_OF_DAY_HOUR` – 0–23 (default 18 = 6 PM)

### 4. Run the bot

1. Click **Run** (or press Ctrl+Enter)
2. The bot will start and show "Clock Tracker Bot is running..."
3. Open Telegram and message your bot

### 5. Keep it running (Replit free tier)

Replit free tier may sleep after inactivity. To reduce this:

1. Use **UptimeRobot** (free): Create a monitor that pings your Replit URL every 5 minutes
2. Your Replit URL: `https://YOUR-REPL-NAME.YOUR-USERNAME.repl.co`
3. The bot runs an HTTP server on the Replit port – pinging the URL helps keep it awake

### 6. Database persistence

The bot uses `clock_tracker.json` for storage. On Replit:
- Data persists while the repl is running
- Free tier: Repls can be recycled – consider backing up `clock_tracker.json` or using Replit's persistent storage if available
