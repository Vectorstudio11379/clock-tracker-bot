# Clock Tracker Telegram Bot

A Telegram bot for tracking worker clock-in and clock-out times with photo verification. Workers must take a fresh photo when clocking in and out—the same photo cannot be reused.

## Features

- **Photo verification**: Workers must send a selfie when clocking in and out
- **Duplicate prevention**: The same photo cannot be used for both clock-in and clock-out
- **Reuse prevention**: No photo can be used more than once (prevents reusing old selfies)
- **Admin commands**: Add workers, view records, manage admins
- **Session duration**: Automatically calculates work hours when clocking out

## Setup

### 1. Create a Telegram Bot

1. Open Telegram and search for [@BotFather](https://t.me/BotFather)
2. Send `/newbot` and follow the prompts
3. Copy the bot token you receive

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

Or set environment variables directly:

```
TELEGRAM_BOT_TOKEN=your_bot_token_here
ADMIN_TELEGRAM_IDS=123456789,987654321
```

- **TELEGRAM_BOT_TOKEN**: Your bot token from BotFather
- **ADMIN_TELEGRAM_IDS**: Comma-separated list of your Telegram user IDs (you become admin automatically). To find your ID, message [@userinfobot](https://t.me/userinfobot) on Telegram.

### 4. Run the Bot

```bash
npm start
```

The database (`clock_tracker.db`) is created automatically on first run.

## Usage

### Workers

| Command | Description |
|---------|-------------|
| `/start` | Welcome message and instructions |
| `/clockin` | Clock in with a photo (send photo with `/clockin` as caption, or send both together) |
| `/clockout` | Clock out with a new photo (must be different from clock-in) |

**How to clock in/out:**
- Option 1: Send a photo and add `/clockin` or `/clockout` in the caption
- Option 2: Send `/clockin` or `/clockout`, then send your photo in the next message

### Admins

| Command | Description |
|---------|-------------|
| `/addworker` | Reply to a user's message to register them as a worker |
| `/addadmin` | Reply to a user's message to make them an admin |
| `/workers` | List all registered workers |
| `/records` | View today's clock-in/out records |
| `/weeklyreport` | Manually trigger weekly report (sent to all admins) |

*Admin commands only work in **private chat** with the bot – they are hidden from group chats.*

## Default Alerts

Admins are **immediately notified** when a worker defaults (violates rules):

- Photo reuse (same photo for clock-in or clock-out)
- Same photo used for both clock-in and clock-out
- Clock-out without clocking in first
- Double clock-in (already clocked in)

## Weekly Report

A weekly report is sent to all admins automatically. It includes:

- Total clock-ins and clock-outs for the week
- Hours worked per worker
- All defaults/violations during the week

**Schedule:** By default, reports are sent on **Monday at 9:00 AM**. Configure with:

```
WEEKLY_REPORT_DAY=1   # 0=Sunday, 1=Monday, ..., 6=Saturday
WEEKLY_REPORT_HOUR=9  # Hour in 24h format (0-23)
```

Use `/weeklyreport` to manually trigger a report anytime.

## End of Day Alert

Admins are notified if workers are still clocked in at end of day (default: 6 PM). Configure with:

```
END_OF_DAY_HOUR=18   # Hour in 24h format (0-23)
```

## Error Messages

The bot distinguishes between different photo issues:

- **Duplicated photo detected** – Same photo used before (clock-in, clock-out, or both)
- **Network error** – Connection or download failed
- **Invalid photo** – Corrupted, empty, or unsupported image format
- **Failed to process** – Other technical errors

## Photo Verification

- **Same outfit per day** – Workers should wear the same outfit for both clock-in and clock-out each day
- **Different photos** – Each photo must be different (different position, angle, or background)
- The bot stores a hash of every photo used to prevent reuse
- You cannot use the same photo for both clock-in and clock-out
- You cannot reuse any photo you've used before
- This ensures consistency (same person, same day) while preventing photo reuse

## Database

Data is stored in SQLite (`clock_tracker.db`):

- **workers**: Registered workers
- **clock_records**: Clock-in/out events with photo hashes
- **used_photo_hashes**: Prevents photo reuse
- **admins**: Admin user IDs

## License

MIT
