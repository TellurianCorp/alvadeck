# AlvaDeck

![AlvaDeck Banner](assets/store-banner.png)

Official **Decky Loader** plugin bringing **[Alvanista](https://www.alvanista.com)** directly into **Steam Deck Gaming Mode**.

---

## Features / Funcionalidades

- **QR / Device Code Sign-In**: Scan the QR code on your phone or visit `https://www.alvanista.com/deck-auth` and approve the 8-character code — no password typing on the on-screen keyboard.
- **Now Playing, Live Presence & Auto Check-in**: Detects the running Steam game, matches it against Alvanista's catalog (`synced-games` + manual search/mapping), updates live presence (`Playing on Steam Deck`), syncs play history (`history/upsert` — never touches collection ownership), and optionally posts an automatic deduplicated **Check-in** after a configurable play delay (2–30 min).
- **Quick Check-in & Micro-Reviews**: Post check-ins (`playing`, `played`, `finished`, `replaying`, `dropped` with spoiler toggle) and micro-reviews with overall score right from the Quick Access Menu.
- **Full Gamelog Hub**:
  - **Screenshots**: Multi-select local Steam Deck screenshots, upload to Gamelog (with Album selection & creation), or group directly inside the game's active check-in post without creating duplicate posts.
  - **Written Notes**: Save quick Gamelog notes (`kind: "note"`) with title and visibility control.
  - **Audio Logs**: Record voice notes directly from the Steam Deck microphone (`pw-record`/`parecord`/`arecord` + `ffmpeg` → `audiolog.ogg`, up to 15 min) and upload straight to Gamelog (`kind: "audio"`).
  - **Local Videos**: Upload `.mp4`/`.webm`/`.mov`/`.m4v` clips via presigned uploads (`kind: "video"`), with album selection and optional timeline sharing.
- **Library, Achievements & Hybrid Cloud Save**: Trigger Steam library & achievements sync, inspect play history stats, register your Steam Deck as a dedicated `steamdeck` Cloud Save device, and pair **RetroArch / EmuDeck** via WebDAV in one tap (with automatic `retroarch.cfg` backup).
- **Social Feed, Gamers & Notifications**:
  - Cached home feed with real-time Likes (`/likes/status`), spoiler reveal, Read More, and **direct Steam Deck Store deep-linking** (tap any shared Steam link or game card to open the game directly in the native Steam Deck Store).
  - Connected **Gamers** list with live activity filter.
  - Localized notification cards with unread counter and one-tap mark read.
- **GamerCard Branded QR**: Share your Alvanista profile (`alvanista.com/u/<username>`) straight from Settings via the official Alvanista BrandedQR.
- **i18n**: Portuguese (`pt`) and English (`en`).

---

## Installation on Steam Deck (Decky Loader)

### Option 1 — Install from URL (Recommended)
1. On your Steam Deck, open **Decky Loader** → **Settings** (gear icon) → enable **Developer Mode**.
2. Go to **Developer** → **Install Plugin from URL**.
3. Enter:
   ```
   https://github.com/TellurianCorp/alvadeck/releases/latest/download/AlvaDeck.zip
   ```
4. Click **Install**. AlvaDeck will appear in your Decky plugin list!

### Option 2 — Install from ZIP
Download `AlvaDeck.zip` from [GitHub Releases](https://github.com/TellurianCorp/alvadeck/releases/latest) and install it via Decky Loader → **Developer** → **Install Plugin from ZIP**.

---

## Development

### Requirements
- Node.js 22+ and `pnpm` 12+
- Python 3.11+ (stdlib only — zero external Python dependencies)

### Commands
```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:py
pnpm build
python scripts/package_zip.py
```

## License

MIT — see [LICENSE](LICENSE).
