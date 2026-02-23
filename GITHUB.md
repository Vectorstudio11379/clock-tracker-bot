# Push to GitHub

## 1. Create a GitHub repository

1. Go to [github.com/new](https://github.com/new)
2. Repository name: `clock-tracker-bot` (or any name)
3. Choose **Public**
4. **Do NOT** add README, .gitignore, or license (we already have these)
5. Click **Create repository**

## 2. Push your code

Run these commands in your project folder (replace `YOUR-USERNAME` with your GitHub username):

```bash
cd "c:\Users\Timileyin\Documents\telegram bot"

git remote add origin https://github.com/YOUR-USERNAME/clock-tracker-bot.git

git branch -M main

git push -u origin main
```

If prompted for credentials, use a **Personal Access Token** (not your password):
- GitHub → Settings → Developer settings → Personal access tokens → Generate new token
- Or use GitHub Desktop for easier auth

## 3. Deploy to Replit

1. Go to [replit.com](https://replit.com) → **Create Repl**
2. Choose **Import from GitHub**
3. Select your `clock-tracker-bot` repo
4. Add Secrets: `TELEGRAM_BOT_TOKEN`, `ADMIN_TELEGRAM_IDS`
5. Click **Run**
