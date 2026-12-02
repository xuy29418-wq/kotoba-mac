# Kotoba v1.2.1

## 下载哪一个文件？ / Which installer should I download?

| 平台 · Platform | 推荐安装包 · Download | 说明 · Notes |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `Kotoba-v1.2.1-macOS.dmg` | macOS 13+，打开后拖入 `Applications` |
| **Windows 10 / 11 (x64)** | `Kotoba_1.2.1_x64-setup.exe`（推荐）或 `Kotoba_1.2.1_x64_en-US.msi` | 二选一即可，内置 WebView2 运行时引导 |
| **iPhone (iOS 17+)** | 见仓库 [README](https://github.com/xuy29418-wq/kotoba-mac#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85) | 使用 Xcode 免费个人账号编译安装到真机 |

> `.sha256` 文件仅用于核对下载完整性，日常安装无需单独运行。

---

## 本版亮点 / Highlights

- **macOS 与 Windows 统一 Apple Music 单侧栏液态玻璃工作台**：全新 220px 单侧栏与词书彩色封面、统一底部悬浮液态玻璃操作坞（刷词与听写）、按需呼出的悬浮队列（`⌘.` / `Ctrl+.`）与阅读书架抽屉、Windows 折叠侧栏边距与快捷键提示对齐、Mica/Acrylic 主题同步，以及真实播放结束同步的例句高亮与三段均衡器动画。
- **iPhone 全新 iOS 27 Apple Music 风格移动体验**：悬浮液态玻璃四标签栏（支持跟手滑动指示器与下拉滚动自动收紧）、右侧独立圆形液态玻璃搜索泡、浏览页底部悬浮「继续学习」迷你胶囊条、随词书封面动态渲染的顶部环境光晕、横屏左右分栏翻卡视图，以及 120Hz 弹性滑卡与平滑遮罩动效。
- **三端全栈稳定性修复**：同步修复 macOS / Windows / iOS 的 `今日错词` 遗漏复习卡困难评分、FSRS 亚日重复标签异常、全角/半角 NFKC 查词、空标题 JSON 词书导入、听写常显释义跳级提示、模拟考防锁死、语音播放同步与启动防白闪，并完整保留 MOJiTest 三态词单、词库听学、四选一速测、语境练习与可选「理芽 · RIM」彩蛋风格。

### English Summary

- **Unified Liquid Glass Desktop UI (macOS & Windows)**: 220px single sidebar with deck cover badges, shared floating Liquid Glass bottom dock for Study & Dictation, on-demand floating Up-Next queue & Reader bookshelf drawers, aligned Windows shortcuts/collapsed header spacing, and playback-synced 3-bar equalizer highlights.
- **iPhone iOS 27 Apple Music-Inspired Redesign**: Floating Liquid Glass tab bar with interactive finger-tracking lens and scroll-to-minimize behavior, detached circular glass search bubble, floating Continue-Learning mini-accessory pill, dynamic ambient deck-colored hero wash, split landscape study layout, and 120Hz spring card/sheet transitions.
- **Cross-Platform Fixes & v1.1.0 Parity**: Full scheduler, audio, dictation, reader, and importer fixes synced across macOS Swift, Windows Rust, and iOS, retaining MOJiTest three-state lexicon, Listen-Study player, in-context practice, bookshelf archives, and opt-in RIM Easter-egg theme.

---

## 完整性校验与首次打开说明 / Verification & First Launch

- **macOS**：安装包采用 ad-hoc 签名，尚未经 Apple 公证。校验并移除隔离标记：
  ```sh
  shasum -a 256 -c Kotoba-v1.2.1-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**：在 PowerShell 中核对哈希（按实际下载的 `.exe` 或 `.msi` 替换文件名）：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.1_x64-setup.exe
  ```
