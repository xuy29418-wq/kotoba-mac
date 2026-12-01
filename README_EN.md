<p align="center">
  <img src="docs/icon.png" width="96" height="96" alt="Kotoba App Icon" />
</p>

# Kotoba 言葉

**Study Japanese and English on iPhone, macOS and Windows.** Review a word, hear it in context, then practise recalling it in dictation. The interface uses Chinese labels and supports Japanese IME composition. [中文说明](README.md)

![Japanese pitch accent, inflections and examples](docs/screenshots/study-back.png)

## First 30 seconds

1. On an Apple Silicon Mac running macOS 13 or later, open `Kotoba-v1.0.0-macOS.dmg` and drag Kotoba onto Applications. On **Windows 10/11 x64**, run either the NSIS setup wizard (`.exe`) or the Windows Installer package (`.msi`).
2. Choose **稍后配置，先体验示范词** to skip provider setup. Pick the Japanese or English sample deck. Press **Space** to reveal a card and **1–4** to rate it. **Z** undoes a rating.
3. Switch to dictation with **⌘2**, or choose **导入词书** to build a deck. A fresh library includes 16 Japanese words, 12 English words and a short original reading in each language.

The Tauri v2 Windows shell displays the shared study interface with Microsoft Edge WebView2. Setup can download the WebView2 Runtime if needed. Windows 11 supports Mica, with Acrylic or a system background on older versions. Compare the output of `Get-FileHash -Algorithm SHA256 .\installer.exe` with the matching `.sha256` file. Use the MSI filename when checking that package.

The macOS app is ad-hoc signed and has not been notarized by Apple. Verify the download with the accompanying checksum.

```sh
shasum -a 256 -c Kotoba-v1.0.0-macOS.dmg.sha256
```

If you have verified the source and checksum and Gatekeeper still prevents launch, remove the quarantine attribute from the installed copy.

```sh
xattr -dr com.apple.quarantine /Applications/Kotoba.app
```

## Review, listen and read

| | Japanese | English |
| --- | --- | --- |
| Cards | Ruby, morae, pitch contours and conjugations | IPA, level, spelling variants, inflections and derivatives |
| Dictation | Kanji and kana grading with IME composition support | Case-insensitive spelling, normalized whitespace, UK/US variants and irregular forms |
| Reader | Local card and lemma lookup with the macOS dictionary | Local and system dictionary lookup, optional AI assistance with roots and collocations |

FSRS-5 schedules reviews. Dictation includes progressive hints, character feedback and a ten-word mock quiz. The reader accepts EPUBs, documents and pasted passages. Save vocabulary directly from the sentence that introduced it.

![English word card](docs/screenshots/english-study.png)
![English dictation with a spelling hint](docs/screenshots/english-dictation.png)

## Import a deck

**AI-assisted import.** Select, paste or drag in text, photos, screenshots, PDFs, Word documents or Markdown. By default Apple Vision or Windows WinRT OCR recognizes local images and the selected provider receives text in batches. Enable multimodal input to send compressed images to a vision-capable model. Edit readings and definitions, uncheck unwanted rows and confirm the destination deck.

**Offline import.** Map CSV or TSV columns using a five-row preview. Import classic and modern Anki packages with embedded audio, or exchange vocabulary as Kotoba JSON. Local Anki imports let you select profiles and decks. Use the sidebar's **管理** button to create, rename, group, delete or export decks.

![Editable import preview](docs/screenshots/import-preview.png)

## Providers and speech

Open **统计与设置 → AI 与语音偏好** to configure your own provider. Chat and speech keys use separate entries in macOS Keychain or Windows Credential Manager. Windows stores the library, audio cache and imported originals under `%APPDATA%\Kotoba`. Install the relevant speech and OCR language components in Windows Settings. Learning data stays on your device, and the included decks, system speech and structured imports work offline.

| Feature | Backends |
| --- | --- |
| Tutor, contextual lookup and extraction | DeepSeek, OpenAI, Gemini's OpenAI-compatible endpoint, OpenRouter, local Ollama and custom Chat Completions endpoints |
| Free speech | Installed Japanese, US English or UK English voices, selectable at 0.6–1.3× speed |
| AI speech | OpenAI-compatible speech, MiniMax and local VOICEVOX. English cards use system English speech with the VOICEVOX backend |

Attached recordings take priority. Generated speech is cached by voice configuration. A failed AI speech request falls back to the corresponding system language.

![Learning activity and upcoming reviews](docs/screenshots/analytics.png)
![Light appearance](docs/screenshots/study-light.png)

## Keyboard controls

On Windows, use **Ctrl** for **⌘** in the table below. The macOS reader also integrates the system dictionary. Windows supports local vocabulary lookup and optional AI explanations.

| Shortcut | Action |
| --- | --- |
| ⌘1–⌘5 | Review, dictation, reader, lexicon, analytics |
| Space / 1–4 / Z | Reveal, rate, undo |
| R / S | Play word / sentence |
| ⌘H / Enter | Show hint / check answer |
| ⌘K / ? | Search and commands / shortcut reference |
| ⌘⇧L | Toggle dark and light appearance |

## Build

Install Xcode Command Line Tools and Python 3 on an Apple Silicon Mac. From the repository root run

```sh
python3 scripts/build.py
```

Launch `build/Kotoba.app`. To build the DMG, run `python3 scripts/package_dmg.py`. The script mounts the image read-only, verifies the app signature and Applications link, and writes the checksum to `dist/`. See the [contribution guide](CONTRIBUTING.md) for isolated tests and the [architecture notes](ARCHITECTURE.md) for the storage and RPC design. Kotoba uses the [MIT license](LICENSE). Bundled libraries retain their [third-party notices](Web/licenses/).

On Windows x64, install stable Rust with the MSVC toolchain, Visual Studio C++ desktop build tools and Node.js. Run these commands from the repository root.

```powershell
cargo test --locked --manifest-path windows/src-tauri/Cargo.toml
cd windows
npx --yes --package @tauri-apps/cli@2 tauri build -- --locked
```

Find the installers in `windows/src-tauri/target/release/bundle/nsis/` and `msi/`. GitHub Actions checks both platforms on main and pull requests. Manual Release runs produce downloadable artifacts. Pushing a `v*` tag attaches both platforms’ installers and their SHA-256 files to the matching GitHub Release.

## Build and install on iPhone

Use a Mac with Xcode and an iPhone running iOS 17 or later.

1. Connect your iPhone and run `open ios/Kotoba.xcodeproj` from the repository root.
2. Select the **Kotoba** target. Under **Signing & Capabilities → Team**, choose your free Apple ID **Personal Team**. Add your account in **Xcode → Settings → Accounts** if needed. If the bundle identifier is already taken, enter a unique one.
3. Select your iPhone as the run destination and press **⌘R** to install and launch. Follow the device prompts to trust the Mac and enable Developer Mode.

Import study materials from Photos, Camera or Files. The backup action in Analytics settings opens the system share sheet for AirDrop or Save to Files.
