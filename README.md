# POP Studio

An interactive vinyl radio station powered by two AI co-hosts. Turn any song list, public Spotify/Apple Music link, or local audio files into a live broadcast with custom host personas, album-adaptive glass visuals, deep-dive music trivia, and crossfading playback.

## Use POP Studio (For Everyone)

### Option 1: Download the Windows App (No Setup Required)

1. Go to this repository's **Releases** page on GitHub (`../../releases/latest`).
2. Download either:
   - **`POP-Studio-1.0.0-Setup.exe`** (standard Windows installer), or
   - **`POP-Studio-1.0.0-Portable.exe`** (single-file portable app — just double-click to run).
3. Launch **POP Studio**.
   - **Works immediately with no API key:** Drag and drop local audio files, paste song titles (`Artist - Title`), or import public Spotify / Apple Music links. Browser voices and built-in radio transitions work out of the box.
   - **Optional AI Studio Voices:** To enable Gemini-written banter and multi-speaker studio voices, open **POP Studio → Open Config Folder (.env)** in the app menu, copy `.env.example` to `.env`, and add your `GEMINI_API_KEY` (or set `POP_STUDIO_API_URL` to a hosted POP Studio backend).

### Option 2: Run the Web App Locally

**Prerequisites:** Node.js 22+

```bash
npm install
# Optional: create .env and add GEMINI_API_KEY=... for Gemini AI banter & voices
npm run dev
```

Open `http://localhost:3000`.

---

## Publish This Repo & Create a Public GitHub Release

Follow these steps from your computer to publish a public GitHub repository with an automatic `.exe` Release anyone can download:

### 1. Create a Public GitHub Repository & Push

Using the [GitHub CLI](https://cli.github.com/):

```bash
git init -b main
git add .
git commit -m "Initial release of POP Studio"
gh repo create pop-studio --public --source=. --remote=origin --push
```

Or on GitHub.com:
1. Create a new **Public** repository at <https://github.com/new> (leave it empty without a README or `.gitignore`).
2. Run:
   ```bash
   git init -b main
   git add .
   git commit -m "Initial release of POP Studio"
   git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
   git push -u origin main
   ```

### 2. Trigger the Public Release (`.exe` Installer + Portable)

Push a version tag to automatically run `.github/workflows/release.yml`:

```bash
git tag v1.0.0
git push origin v1.0.0
```

Alternatively, open the **Actions** tab on GitHub → **Build & Publish Release** → **Run workflow**.

In a few minutes, GitHub Actions will build `POP-Studio-1.0.0-Setup.exe` and `POP-Studio-1.0.0-Portable.exe` and publish them under **Releases** for anyone to download.

### Optional: Point the Web Download Button to Your Release

If you host the web app (e.g. on Render, Railway, Cloud Run, or Vercel), set:

```env
WINDOWS_EXE_URL=https://github.com/YOUR_USERNAME/YOUR_REPO/releases/latest/download/POP-Studio-1.0.0-Setup.exe
VITE_WINDOWS_EXE_URL=https://github.com/YOUR_USERNAME/YOUR_REPO/releases/latest/download/POP-Studio-1.0.0-Setup.exe
```
