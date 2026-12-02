# Kotoba v1.2.0

## 下载哪一个文件？ / Which installer should I download?

| 平台 · Platform | 推荐安装包 · Download | 说明 · Notes |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `Kotoba-v1.2.0-macOS.dmg` | macOS 13+，打开后拖入 `Applications` |
| **Windows 10 / 11 (x64)** | `Kotoba_1.2.0_x64-setup.exe`（推荐）或 `Kotoba_1.2.0_x64_en-US.msi` | 二选一即可，内置 WebView2 运行时引导 |
| **iPhone (iOS 17+)** | 见仓库 [README](https://github.com/xuy29418-wq/kotoba-mac#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85) | 使用 Xcode 免费个人账号编译安装到真机 |

> `.sha256` 文件仅用于核对下载完整性，日常安装无需单独运行。

---

## 本版亮点 / Highlights

- **Apple Music 风格单侧栏与液态玻璃 UI（macOS / Windows 桌面端）**：全新 220px 单侧栏布局、词书彩色封面图标、底部悬浮液态玻璃操作坞（刷词与听写统一）、按需呼出的悬浮队列抽屉（`⌘.` / `Ctrl+.`）与阅读书架抽屉，大幅释放主学习画布空间。
- **120Hz 弹性动效与交互细节**：新增全套弹簧曲线与丝滑过渡（分段控制滑动滑块、指针跟随液态玻璃高光、翻卡错峰显现与 SVG 声调曲线绘制、主题淡入切换、词库与命令面板零闪烁切换），例句朗读行与实时三段均衡器动画同步真实播放结束事件。
- **保留全部 v1.1.0 核心能力**：FSRS-5 间隔重复、MOJiTest 三态词单与遮眼自测、词库听学循环播放器、四选一速测与语境练词、词书架与学习存档、AI / TTS 供应商中心、以及设置中可选的「理芽 · RIM」彩蛋风格。
- **全栈稳定性修复**：修复 `今日错词` 队列遗漏复习卡困难评分、FSRS 亚日重复标签显示异常、全角/半角词条查词、空标题 JSON 词书导入、听写常显释义重复提示、模拟考异常锁定与跨轮补齐、AI 提取弹窗快捷键冲突、词库编辑防连点等多项细节问题。

### English Summary

- **Single-Sidebar Liquid Glass Desktop UI**: Refreshed 220px translucent sidebar with colorful deck covers, unified floating Liquid Glass bottom dock for both Study and Dictation, on-demand floating Up-Next queue & Reader bookshelf drawers, and synchronized active-row equalizer playback feedback.
- **Fluid Motion System**: Spring-physics transitions, FLIP sliding segmented control thumb, pointer-reactive glass specular sheen, animated SVG pitch contour drawing, and flicker-free selection in Lexicon and Command Palette.
- **Full v1.1.0 Feature Parity & Bug Fixes**: Retains iPhone/Windows/macOS compatibility, MOJiTest three-state word list, Listen-Study player, in-context practice, bookshelf session archive, provider hub, and opt-in RIM Easter-egg theme, alongside 15+ full-stack scheduler, audio, dictation, reader, and importer fixes.

---

## 完整性校验与首次打开说明 / Verification & First Launch

- **macOS**：安装包采用 ad-hoc 签名，尚未经 Apple 公证。校验并移除隔离标记：
  ```sh
  shasum -a 256 -c Kotoba-v1.2.0-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**：在 PowerShell 中核对哈希（按实际下载的 `.exe` 或 `.msi` 替换文件名）：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.0_x64-setup.exe
  ```
