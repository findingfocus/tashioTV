# TashioTV

A 24/7 simulated live cable TV channel for game development devlogs hosted on YouTube—zero video hosting, zero streaming servers.

## How It Works

- **Deterministic Broadcast Clock:** Every visitor computes the currently airing episode and exact second offset from `public/schedule.json` + UTC time, so everyone watches the same devlog together like a cable channel.
- **Official YouTube IFrame Player:** Plays directly from YouTube (views/watch time stay on your channel) with strict cable controls and a one-click **Watch on YouTube ↗** button to open the current video at the exact timestamp in a new tab.
- **Auto-Updating Schedule:** A GitHub Action runs daily via the **YouTube Data API v3** (~28 quota units out of 10,000 free/day) and seamlessly adjusts the broadcast epoch when new devlogs are added so live playback never jumps.

## Quick Start

```bash
npm install
npm run dev
```

## Syncing Your YouTube Devlogs

### 1. Get a Free YouTube Data API v3 Key
1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create/select a project.
2. Enable **YouTube Data API v3**.
3. Go to **Credentials → Create Credentials → API Key**.

### 2. Run the Sync Locally
```bash
YOUTUBE_API_KEY=your_api_key_here npm run sync
```

This reads `config/channel.json`, fetches all public embeddable videos on `@findingfocus` starting from Episode 305 (`7AtBudR8tX0`) whose description mentions `lua` or `github`, and writes:
- `public/schedule.json` — the live broadcast schedule
- `scripts/skipped.json` — any videos after Episode 305 that were filtered out, so you can review them and add IDs to `include` or `exclude` in `config/channel.json`

*(Need to test locally without an API key? You can also run `npm run sync:ytdlp` if `yt-dlp` is installed.)*

### 3. Automate Daily Syncs on GitHub
1. Push this repo to GitHub.
2. Add your API key as a repository secret named `YOUTUBE_API_KEY` (**Settings → Secrets and variables → Actions**).
3. `.github/workflows/sync-schedule.yml` will sync daily at 06:00 UTC (or anytime you click **Run workflow**).

## Deploying

This builds to a pure static site (`dist/`) that deploys free on **Cloudflare Pages**, **Vercel**, **Netlify**, or **GitHub Pages**:

```bash
npm run build
```
