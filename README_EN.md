<p align="center">
  <img src="docs/icon.png" width="96" height="96" alt="Kotoba App Icon" />
</p>

<h1 align="center">Kotoba 言葉</h1>

<p align="center">
  <strong>Native Japanese &amp; English vocabulary, dictation, and immersion reading app for macOS, Windows, and iPhone</strong><br />
  FSRS-5 · Liquid Glass UI · Listen-Study Player · Immersion Reader · BYOK AI &amp; Offline TTS
</p>

<p align="center">
  <a href="https://github.com/xuy29418-wq/kotoba-mac/releases/latest"><strong>⬇ Download Latest Release (macOS / Windows)</strong></a>
  &nbsp;·&nbsp;
  <a href="#build-and-install-on-iphone">iPhone Build Guide</a>
  &nbsp;·&nbsp;
  <a href="README.md">简体中文说明</a>
</p>

> The repository keeps its original `kotoba-mac` name for link stability, while unifying **macOS**, **Windows**, and **iPhone (iOS)** around one shared interface and backup format. The UI uses Chinese labels and supports Japanese IME composition.

![English study card with IPA, inflections, and Liquid Glass single-sidebar interface](docs/screenshots/english-study.png)

---

## Download & Install

Grab the latest installers from [**GitHub Releases**](https://github.com/xuy29418-wq/kotoba-mac/releases/latest) (`.sha256` files are optional checksums):

| Platform | Recommended File | Requirements | Install |
| --- | --- | --- | --- |
| **macOS** | `Kotoba-v1.2.3-macOS.dmg` | Apple Silicon, macOS 13+ | Open DMG and drag `Kotoba` into `Applications` |
| **Windows** | `Kotoba_1.2.3_x64-setup.exe` (or `.msi`) | Windows 10 / 11 (x64) | Run either installer (downloads WebView2 if needed) |
| **iPhone** | Build from source (free Apple ID) | iOS 17+, Mac + Xcode | See [Build and install on iPhone](#build-and-install-on-iphone) |

### First 30 seconds

1. Choose **稍后配置，先体验示范词** to jump straight in offline—no API key required. A fresh library includes 16 Japanese words, 12 English words, and two original readings.
2. Press **Space** to reveal pitch accent, inflections, and examples; press **1–4** to rate with FSRS-5; press **Z** to undo.
3. Press **⌘2** (**Ctrl+2** on Windows) for dictation, or click **导入** in the sidebar to turn photos, documents, CSV/TSV, or Anki decks into custom books.

<details>
<summary><strong>Checksum verification &amp; macOS Gatekeeper notes (click to expand)</strong></summary>

- **macOS**: The app is ad-hoc signed and not notarized by Apple. Verify the download first, then remove the quarantine attribute if Gatekeeper blocks launch:
  ```sh
  shasum -a 256 -c Kotoba-v1.2.3-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**: Compare the SHA-256 hash in PowerShell (substitute the `.exe` or `.msi` filename you downloaded):
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.3_x64-setup.exe
  ```
  Windows 11 uses native Mica; Windows 10 falls back to Acrylic or system backdrop. Install Japanese/English language packs in Windows Settings for native system speech and WinRT OCR.

</details>

---

## Highlights

### 1. Bilingual Practice Tailored to Japanese & English

| Mode | Japanese | English |
| --- | --- | --- |
| **Flashcards (`⌘1`)** | Furigana, morae & animated SVG pitch contours, verb/adj conjugations, 4-choice quiz, in-context cloze | IPA, CEFR level, derivatives, highlighted examples, 4-choice & in-context practice |
| **Dictation (`⌘2`)** | Graded kanji/kana feedback, IME composition protection, conjugation drill, 10-word mock quiz | Case/whitespace/UK-US normalization, irregular forms, progressive hints & mock quiz |
| **Lexicon & Listen-Study (`⌘4`)** | Three-state word list, kana/meaning masking, loop Listen-Study audio player | Unified masked self-test, Listen-Study loop playback, instant search & editor |
| **Immersion Reader (`⌘3`)** | EPUB, PDF, DOCX, Markdown, text & image OCR with local + macOS system dictionary lookup | Context lookup, one-click vocabulary saving with source sentence |

![Japanese pitch accent, conjugations, and floating Liquid Glass dock](docs/screenshots/study-back.png)
![English dictation with progressive hint and floating Liquid Glass dock](docs/screenshots/english-dictation.png)

### 2. Single-Sidebar Liquid Glass Desktop UI & Analytics

- **Clean single-sidebar layout**: A streamlined 220px translucent sidebar with deck cover badges, unified floating Liquid Glass bottom dock on Study and Dictation, and on-demand floating Up-Next queue (`⌘.`) and Reader bookshelf drawers.
- **Analytics & Bookshelf Archives (`⌘5`)**: 20-week activity heatmap, 14-day due forecast, per-deck mastery progress, and archived review/dictation sessions with missed-word retry.
- **Appearances**: Graphite Dark and Porcelain Light (`⌘⇧L`), plus an opt-in **RIM** Easter-egg theme in **Preferences (`⌘,`)**.

![Lexicon workbench with masking pills and Listen-Study launcher](docs/screenshots/lexicon.png)
![Immersion reader with local and macOS dictionary lookup](docs/screenshots/reader.png)
![Learning activity, forecast, and session archives](docs/screenshots/analytics.png)
![Porcelain light appearance](docs/screenshots/study-light.png)

### 3. Build Decks from Almost Anything

- **AI-assisted import**: Select, drag, or paste photos, screenshots, PDFs, DOCX, TXT, or Markdown. By default Apple Vision or Windows WinRT OCR extracts text locally before sending text batches to your chosen model; toggle multimodal input to send compressed images directly. Review and edit every row before saving.
- **Offline import**: CSV/TSV with 5-row preview and column mapping, Anki `.apkg` with embedded audio extraction, local Anki profile sync, and Kotoba JSON deck exchange.

![Editable AI deck import preview](docs/screenshots/import-preview.png)

---

## AI & Speech Providers (BYOK, Local-First)

Configure providers in **Preferences (`⌘,`) → 模型与语音**. Study, dictation, structured imports, and system voices all work offline. Learning data stays on your device; credentials are stored in macOS Keychain or Windows Credential Manager (Windows data lives under `%APPDATA%\Kotoba`).

| Purpose | Supported Backends |
| --- | --- |
| **Tutor, contextual lookup & deck extraction** | DeepSeek, MiniMax (CN / Global), Zhipu GLM, Qwen, SiliconFlow, Kimi, OpenAI, Google Gemini, OpenRouter, local Ollama, and custom OpenAI-compatible endpoints |
| **Free system speech** | Installed Japanese, US English, and UK English voices at 0.6–1.3× speed |
| **AI speech (TTS)** | MiniMax (CN / Global), OpenAI-compatible TTS, and local VOICEVOX (English falls back to system English voices), cached locally |

---

## Keyboard Shortcuts

On Windows, substitute **Ctrl** for **⌘** (dictation replay uses **Alt+R** / **Alt+Shift+R**). Press **?** inside the app for the complete cheatsheet.

| Shortcut | Action |
| --- | --- |
| `⌘1` – `⌘5` | Study, Dictation, Reader, Lexicon, Analytics |
| `⌘,` | Open Preferences |
| `⌘K` / `?` | Command palette & lexicon search / shortcut reference |
| `⌘\` / `⌘.` | Toggle sidebar / toggle floating queue drawer |
| `⌘N` / `⌘⇧L` | New word / toggle dark and light appearance |
| `Space` / `1`–`4` / `Z` | Reveal card / FSRS rating / undo |
| `R` / `S` | Play word / play example sentence |
| `Tab` / `⇧Tab` / `⌘/` / `↵` | Replay word / sentence / progressive hint / check answer |

---

## Repository Layout & Build from Source

```text
├── Sources/     # Native macOS host (Swift + AppKit + WKWebView + SQLite)
├── windows/     # Native Windows host (Tauri v2 + Rust + WebView2)
├── ios/         # Native iPhone app (SwiftUI + WKWebView)
├── Web/         # Shared UI, views, FSRS study flows & themes
├── Tests/       # Cross-platform bridge tests (bridge.mjs) & isolated UI QA (qa.js)
└── scripts/     # macOS build, DMG packager & iOS QA scripts
```

<details>
<summary><strong>Build on macOS (Apple Silicon + Xcode Command Line Tools + Python 3)</strong></summary>

```sh
python3 scripts/build.py          # Build & ad-hoc sign build/Kotoba.app
python3 scripts/package_dmg.py    # Build & verify dist/Kotoba-v1.2.3-macOS.dmg + .sha256
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for isolated QA tests and [ARCHITECTURE.md](ARCHITECTURE.md) for storage and RPC details.

</details>

<details>
<summary><strong>Build on Windows x64 (Rust stable MSVC + VS C++ Build Tools + Node.js)</strong></summary>

```powershell
cargo test --locked --manifest-path windows/src-tauri/Cargo.toml
cd windows
npx --yes --package @tauri-apps/cli@2 tauri build -- --locked
```

Installers are emitted to `windows/src-tauri/target/release/bundle/nsis/` and `msi/`.

</details>

### Build and install on iPhone

Requires a Mac with Xcode and an iPhone running iOS 17 or later:

1. Connect your iPhone and run `open ios/Kotoba.xcodeproj` from the repository root.
2. Select the **Kotoba** target and pick your free Apple ID **Personal Team** under **Signing & Capabilities → Team** (change the Bundle Identifier if needed).
3. Select your iPhone as the run destination and press **⌘R**. Trust the developer certificate and enable Developer Mode when prompted.

---

## License

MIT License — see [LICENSE](LICENSE). Third-party notices are listed in [Web/licenses/](Web/licenses/).
