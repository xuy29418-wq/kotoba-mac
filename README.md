<p align="center">
  <img src="docs/icon.png" width="96" height="96" alt="Kotoba App Icon" />
</p>

# Kotoba 言葉

**在 iPhone、macOS 与 Windows 上学习日语和英语，刷词、听写和阅读共用一套学习记录格式。**
Japanese and English vocabulary practice for iPhone, macOS and Windows. [English guide](README_EN.md)

![英语词条的 IPA、词形派生与高亮例句](docs/screenshots/english-study.png)

## 30 秒上手

1. **macOS** 用户在运行 macOS 13 或更高版本的 Apple 芯片 Mac 上打开 `Kotoba-v1.1.0-macOS.dmg`，将 Kotoba 拖入 Applications。**Windows 10/11 x64** 用户运行 NSIS 安装向导（`.exe`）或 Windows Installer 安装包（`.msi`），任选一个即可。
2. 启动后选择「稍后配置，先体验示范词」，从侧栏进入日语或英语体验词书。按 **Space** 揭晓，按 **1–4** 评分，按 **Z** 撤销。
3. 按 **⌘2** 开始听写，或点击「导入词书」创建自己的词书。初始示范包含 16 个日语词、12 个英语词和两篇原创短文。

Windows 版通过 Tauri v2 和 Microsoft Edge WebView2 加载与 Mac 相同的学习界面。Windows 11 支持 Mica，Windows 10 使用可用的 Acrylic 或系统背景。首次安装如缺少 WebView2 Runtime，安装程序会下载运行时。可在 PowerShell 中执行 `Get-FileHash -Algorithm SHA256 .\安装包文件名.exe`，与对应的 `.sha256` 文件比较；MSI 的校验方式相同。

macOS 安装包采用 ad-hoc 签名，尚未经过 Apple 公证。先核对下载的镜像和校验文件，在同一目录执行以下命令。

```sh
shasum -a 256 -c Kotoba-v1.1.0-macOS.dmg.sha256
```

确认来源和校验值后，如 Gatekeeper 仍阻止运行，可移除已安装应用的隔离标记。

```sh
xattr -dr com.apple.quarantine /Applications/Kotoba.app
```

## 两种语言，两套练习方式

| | 日语 | 英语 |
| --- | --- | --- |
| 刷词 | 振假名、拍与声调曲线、动词和形容词活用 | IPA、CEFR 等级、词形与派生、突出目标词的例句 |
| 听写 | 假名与汉字分级判分，保护 IME 组词 | 大小写、空格和英美拼写变体归一化，支持短语和不规则词形 |
| 阅读 | 本机词库、系统词典、原形查询 | 本机词库与系统英语词典，可选 AI 解释搭配、词根和近义词 |

![日语声调与活用](docs/screenshots/study-back.png)
![英语听写字母提示](docs/screenshots/english-dictation.png)

## 把材料变成词书

**照片或文档**可从选择面板、拖放或粘贴进入导入中心。支持 PNG、JPEG、HEIC、WebP、DOCX、PDF、TXT 和 Markdown。默认先通过 Mac 的 Vision 或 Windows 的 WinRT OCR 在本机识别文字，再将文字分批发送至所选 AI；启用「多模态视觉直读原图」会把压缩图片发给所选模型。校准预览中的单词、音标和释义，勾选所需词条，保存到新词书或已有词书。

**离线文件**可选 TSV、CSV、Anki APKG 或 Kotoba JSON。表格支持前五行预览与列映射，APKG 可提取随包音频，本机 Anki 支持按配置和牌组勾选。使用侧栏「管理」新建、重命名、分组或导出单本词书。

![AI 预览、逐行修改与确认](docs/screenshots/import-preview.png)

## AI 与语音

在「统计与设置 → AI 与语音偏好」配置服务。使用系统语音、刷词、听写和结构化文件导入均可离线。学习数据保存在本机。macOS 将服务密钥保存在钥匙串，Windows 使用凭据管理器。Windows 的数据库、音频缓存与导入原件位于 `%APPDATA%\Kotoba`。可在 Windows 语言设置中安装日语或英语的语音和 OCR 组件。

| 用途 | 支持的后端 |
| --- | --- |
| 对话、划词解释、建词书 | DeepSeek、OpenAI、Google Gemini 兼容接口、OpenRouter、本地 Ollama、自定义 Chat Completions 服务 |
| 免费系统朗读 | 日语、美式英语、英式英语，支持本机音色和 0.6–1.3 倍语速 |
| AI 朗读 | OpenAI 兼容语音、MiniMax、日语 VOICEVOX。VOICEVOX 的英语词条使用系统英语语音 |

播放优先使用词条自带音频。生成的语音按配置缓存，云端语音不可用时回退到同语言的系统语音。

![学习统计与设置](docs/screenshots/analytics.png)
![瓷白外观](docs/screenshots/study-light.png)

## 快捷键

下表使用 Mac 键位。Windows 用 **Ctrl** 代替 **⌘**。系统词典查询由 macOS 提供，Windows 阅读器支持查询本机词库和按需 AI 解释。

| 按键 | 动作 |
| --- | --- |
| ⌘1–⌘5 | 刷词、听写、阅读、词库、统计 |
| Space / 1–4 / Z | 揭晓、评分、撤销 |
| R / S | 朗读单词 / 例句 |
| ⌘H / Enter | 听写提示 / 核对 |
| ⌘K / ? | 搜索与命令 / 快捷键速查 |
| ⌘⇧L | 深色与瓷白外观 |

## 从源码构建

在 Apple 芯片 Mac 上安装 Xcode Command Line Tools 与 Python 3，然后运行：

```sh
python3 scripts/build.py
```

生成的应用位于 `build/Kotoba.app`。`python3 scripts/package_dmg.py` 将在 `dist/` 中生成、挂载验证安装镜像，并写出 SHA-256 校验文件。原生及隔离实窗测试见 [贡献指南](CONTRIBUTING.md)。代码使用 [MIT 许可证](LICENSE)，随附依赖的声明见 [第三方许可证目录](Web/licenses/)。

在 Windows x64 上安装 Rust stable（MSVC）、Visual Studio C++ 桌面开发工具和 Node.js。在仓库根目录运行以下命令。

```powershell
cargo test --locked --manifest-path windows/src-tauri/Cargo.toml
cd windows
npx --yes --package @tauri-apps/cli@2 tauri build -- --locked
```

安装包位于 `windows/src-tauri/target/release/bundle/nsis/` 与 `msi/`。GitHub Actions 在主分支和拉取请求上检查两个平台。手动运行 Release 工作流可以下载构建产物，推送 `v*` 标签会将两平台安装包和校验文件附加到对应的 GitHub Release。

## iPhone（iOS）编译安装到真机

需要装有 Xcode 的 Mac，以及运行 iOS 17 或更高版本的 iPhone。

1. 连接 iPhone，在仓库根目录运行 `open ios/Kotoba.xcodeproj`。
2. 选择 **Kotoba** target，在 **Signing & Capabilities → Team** 选择个人 Apple ID 的 **Personal Team**。首次使用可在 **Xcode → Settings → Accounts** 添加账号。如果标识符已被占用，把 Bundle Identifier 改成自己的唯一值。
3. 在运行设备菜单选中你的 iPhone，按 **⌘R** 安装并启动。首次调试按系统提示信任设备并开启开发者模式。

在「导入词书」可从相册、相机或“文件”选取材料。在「统计 → 偏好设置 → 备份导出」可用系统分享面板保存到 iCloud Drive 或隔空投送。
