<p align="center">
  <img src="docs/icon.png" width="96" height="96" alt="Kotoba App Icon" />
</p>

<h1 align="center">Kotoba 言葉</h1>

<p align="center">
  <strong>在 macOS、Windows 与 iPhone 上学习日语和英语的原生本地应用</strong><br />
  刷词 · 听写 · 词库听学 · 沉浸阅读 · FSRS-5 · BYOK AI 制卡与伴读
</p>

<p align="center">
  <a href="https://github.com/xuy29418-wq/kotoba-mac/releases/latest"><strong>⬇ 下载最新版（macOS / Windows）</strong></a>
  &nbsp;·&nbsp;
  <a href="#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85">iPhone 编译指南</a>
  &nbsp;·&nbsp;
  <a href="README_EN.md">English README</a>
</p>

> 仓库名为历史沿用的 `kotoba-mac`，现已统一包含 **macOS**、**Windows** 与 **iPhone (iOS)** 三端代码，共用同一套界面与备份格式。

![Kotoba 日语刷词：声调曲线、活用变形与液态玻璃操作坞](docs/screenshots/study-back.png)

---

## 快速下载与安装

前往 [**Releases 页面**](https://github.com/xuy29418-wq/kotoba-mac/releases/latest) 下载最新版本（普通用户只需下载下表中的主安装包，`.sha256` 文件仅用于完整性核对）：

| 平台 | 推荐下载的文件 | 系统要求 | 安装方式 |
| --- | --- | --- | --- |
| **macOS** | `Kotoba-v1.2.2-macOS.dmg` | Apple Silicon，macOS 13+ | 打开镜像，将 `Kotoba` 拖入 `Applications` |
| **Windows** | `Kotoba_1.2.2_x64-setup.exe`（推荐）或 `.msi` | Windows 10 / 11 (x64) | 二选一双击安装，自动引导 WebView2 运行时 |
| **iPhone** | 源码编译（免费个人 Apple ID 即可） | iOS 17+，需 Mac + Xcode | 见下方 [iPhone 编译安装](#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85) |

### 30 秒上手

1. 首次启动可选择「**稍后配置，先体验示范词**」，内置 16 个日语词、12 个英语词与两篇原创短文，**无需配置任何 API Key 即可离线使用**。
2. 按 **Space** 翻卡查看声调、词形与例句，按 **1–4** 进行 FSRS-5 评分，按 **Z** 撤销。
3. 按 **⌘2**（Windows 为 **Ctrl+2**）进入听写，或点击左侧「**导入**」把照片、文档、CSV/TSV 或 Anki 牌组变成自己的词书。

<details>
<summary><strong>macOS 首次打开提示「已损坏 / 无法验证」或需要校验 SHA-256？点此展开</strong></summary>

- **macOS**：安装包采用 ad-hoc 签名，尚未经过 Apple 公证。下载 `.dmg` 与 `.sha256` 后可在同目录校验，确认无误后再移除隔离标记：
  ```sh
  shasum -a 256 -c Kotoba-v1.2.2-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**：在 PowerShell 中核对哈希（按实际下载的 `.exe` 或 `.msi` 替换文件名）：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.2_x64-setup.exe
  ```
  Windows 11 支持 Mica 外观，Windows 10 自动回退至 Acrylic 或系统背景；可在 Windows 语言设置中按需安装日语 / 英语语音与 OCR 组件。

</details>

---

## 核心特性

### 1. 日语与英语双语精练

| 场景 | 日语 | 英语 |
| --- | --- | --- |
| **高速刷词 (`⌘1`)** | 振假名、拍与 SVG 声调曲线、动词/形容词活用、四选一速测、语境练习 | IPA 音标、CEFR 等级、词形派生、突出目标词例句、四选一与语境填空 |
| **双语听写 (`⌘2`)** | 假名与汉字分级判分、IME 组词保护、动词变形听写、10 词模拟考 | 大小写/空格/英美拼写变体归一化、词形变换、渐进字母提示与模拟考 |
| **词库与听学 (`⌘4`)** | 三态词单、遮假名/遮释义自测、词库听学循环播放器 | 同套三态遮盖自测、顺序/循环听学播放、批量搜索与编辑 |
| **沉浸阅读 (`⌘3`)** | 导入 EPUB / PDF / DOCX / MD / 文本 / 截图 OCR，划词查本机词库与系统词典 | 原地查词、收藏为生词卡片，并保留出处原句与位置 |

![英语刷词：IPA、词形派生与单侧栏液态玻璃界面](docs/screenshots/english-study.png)
![英语听写与悬浮液态玻璃操作坞](docs/screenshots/english-dictation.png)

### 2. 词库听学、沉浸阅读与学习存档

- **单侧栏液态玻璃工作台**：桌面端采用精简的 220px 单侧栏、词书封面色块、底部悬浮液态玻璃操作坞，以及按需呼出的悬浮队列抽屉（`⌘.`）与阅读书架抽屉，专注主画布。
- **学习统计与词书架 (`⌘5`)**：20 周复习热力图、14 天到期预测、按词书聚合的掌握度进度，以及每轮刷词/听写/模拟考的完整存档与错词再练。
- **多外观主题**：默认提供石墨深色、瓷白浅色（`⌘⇧L` 快速切换），另可在「偏好设置 (`⌘,`) → 外观」中开启可选的「理芽 · RIM」彩蛋风格。

![词库管理：三态词单、遮盖自测与词库听学入口](docs/screenshots/lexicon.png)
![沉浸阅读：悬浮书架、本机词库与 macOS 系统词典联动](docs/screenshots/reader.png)
![学习统计与历史学习存档](docs/screenshots/analytics.png)
![瓷白浅色外观](docs/screenshots/study-light.png)

### 3. 把任意材料变成词书

- **AI 智能制卡**：拖放、粘贴或选择照片、截图、PDF、Word (`.docx`)、TXT 与 Markdown。默认先用本机 Apple Vision / Windows WinRT OCR 提取文字再分批送入所选模型，也支持开启「多模态视觉直读原图」。入库前可逐行校对读音、词性与释义。
- **完全离线导入**：支持 CSV / TSV（前 5 行预览与列映射）、Anki `.apkg`（含随包音频提取）、本机 Anki 牌组同步与 Kotoba JSON 词书交换。

![AI 制卡预览与逐行校准](docs/screenshots/import-preview.png)

---

## AI 与语音配置（BYOK，本地隐私优先）

打开「**偏好设置 (`⌘,`) → 模型与语音**」按需配置。刷词、听写、结构化导入与系统朗读**完全支持离线**；学习数据与音频缓存全部保存在本机，密钥分别存放于 macOS 钥匙串或 Windows 凭据管理器（Windows 数据目录位于 `%APPDATA%\Kotoba`）。

| 用途 | 支持的后端 |
| --- | --- |
| **AI 讲解 / 伴读 / 制卡** | DeepSeek、MiniMax（国内/国际）、智谱 GLM、通义千问 Qwen、硅基流动 SiliconFlow、Kimi、OpenAI、Google Gemini、OpenRouter、本地 Ollama、自定义 OpenAI 兼容接口 |
| **免费本机语音** | 日语、美式英语、英式英语，支持选择本机音色与 0.6–1.3× 语速 |
| **AI 高拟真语音 (TTS)** | MiniMax（国内/国际）、OpenAI 兼容 TTS、本地 VOICEVOX（英语自动回退系统英语语音），生成后离线缓存 |

---

## 常用快捷键

下表为 macOS 键位；Windows 将 **⌘** 替换为 **Ctrl**（听写重听为 **Alt+R** / **Alt+Shift+R**）。按 **?** 可随时在应用内呼出完整速查表。

| 按键 | 功能 |
| --- | --- |
| `⌘1` – `⌘5` | 刷词 / 听写 / 阅读 / 词库 / 统计 |
| `⌘,` | 打开偏好设置 |
| `⌘K` / `?` | 全局搜词与命令面板 / 快捷键速查 |
| `⌘\` / `⌘.` | 折叠侧边栏 / 打开或收起悬浮队列抽屉 |
| `⌘N` / `⌘⇧L` | 新建词条 / 切换深色与瓷白外观 |
| `Space` / `1`–`4` / `Z` | 翻卡 / FSRS 四档评分 / 撤销评分 |
| `R` / `S` | 朗读单词 / 朗读例句 |
| `Tab` / `⇧Tab` / `⌘/` / `↵` | 听写重听词音 / 例句 / 渐进提示 / 核对答案 |

---

## 项目结构与从源码构建

```text
├── Sources/     # macOS 原生 Swift + AppKit + WKWebView + SQLite 宿主
├── windows/     # Windows Tauri v2 (Rust + WebView2) 宿主
├── ios/         # iPhone / iOS (SwiftUI + WKWebView) 工程
├── Web/         # 三端共享学习界面、FSRS 视图与主题样式
├── Tests/       # 跨平台桥接单测 (bridge.mjs) 与隔离窗口 UI QA (qa.js)
└── scripts/     # macOS 应用打包、DMG 封装与 iOS 测试脚本
```

<details>
<summary><strong>macOS 从源码构建（Apple Silicon + Xcode Command Line Tools + Python 3）</strong></summary>

```sh
python3 scripts/build.py          # 构建并签名 build/Kotoba.app
python3 scripts/package_dmg.py    # 打包并校验 dist/Kotoba-v1.2.2-macOS.dmg 及 .sha256
```

原生自测与隔离实窗 QA 命令见 [贡献指南](CONTRIBUTING.md)，架构设计见 [ARCHITECTURE.md](ARCHITECTURE.md)。

</details>

<details>
<summary><strong>Windows x64 从源码构建（Rust stable MSVC + VS C++ 构建工具 + Node.js）</strong></summary>

```powershell
cargo test --locked --manifest-path windows/src-tauri/Cargo.toml
cd windows
npx --yes --package @tauri-apps/cli@2 tauri build -- --locked
```

安装包生成于 `windows/src-tauri/target/release/bundle/nsis/` 与 `msi/`。

</details>

### iPhone（iOS）编译安装

需要装有 Xcode 的 Mac，以及运行 iOS 17 或更高版本的 iPhone：

1. 连接 iPhone，在仓库根目录运行 `open ios/Kotoba.xcodeproj`。
2. 选中 **Kotoba** target，在 **Signing & Capabilities → Team** 选择你的免费个人 Apple ID（Personal Team）；如 Bundle Identifier 被占用，改为个人唯一标识符即可。
3. 顶部设备栏选中你的 iPhone，按 **⌘R** 编译安装。首次调试按系统提示信任开发者证书并开启开发者模式。

---

## 许可证

本项目基于 [MIT 许可证](LICENSE) 开源；随附第三方依赖声明见 [Web/licenses/](Web/licenses/)。
