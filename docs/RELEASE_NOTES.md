# Kotoba v1.2.2

## 下载哪一个文件？ / Which installer should I download?

| 平台 · Platform | 推荐安装包 · Download | 说明 · Notes |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `Kotoba-v1.2.2-macOS.dmg` | macOS 13+，打开后拖入 `Applications` |
| **Windows 10 / 11 (x64)** | `Kotoba_1.2.2_x64-setup.exe`（推荐）或 `Kotoba_1.2.2_x64_en-US.msi` | 二选一即可，内置 WebView2 运行时引导 |
| **iPhone (iOS 17+ / iOS 26+)** | 见仓库 [README](https://github.com/xuy29418-wq/kotoba-mac#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85) | 使用 Xcode 免费个人账号编译安装到真机 |

> `.sha256` 文件仅用于核对下载完整性，日常安装无需单独运行。

---

## 本版亮点 / Highlights

- **iPhone 原生 iOS 26/27 Liquid Glass 混编与大刀阔斧做减法**：采用原生 SwiftUI `TabView`、`.tabViewBottomAccessory` 迷你学习条与上下文液态玻璃顶栏菜单；纯黑 `#000000` / 纯白 `#FFFFFF` 画布、Apple Music 式横向磁吸轮播、去重精简的首页/词书架/详情/我的/设置/听学播放器与纯净顶部搜索。
- **120Hz 全链路页面转场与物理手势**：补齐子页 Push/Pop 视差推入与返回（支持随时中断和边缘滑回接管）、词库双层视差无黑闪、专注学习进出动效、词书封面 Shared-Element Zoom 闭环、分段 FLIP 滑块，以及半屏弹窗 1:1 跟手下拉关闭 + WWDC18 橡皮筋与速度投射。
- **全端体验与数据稳定性修复**：新增词条删前确认、修复今日可学数口径偏差、听写末题反馈与空复写保护、搜索回车防抖竞态与切页发音、阅读书架互斥与查词防串章、全表单软键盘避让与模态顶层 Toast，并同步优化桌面端主视图切换过渡。

### English Summary

- **Native iOS 26/27 Liquid Glass Hybrid & UI Subtraction**: Native SwiftUI `TabView`, `.tabViewBottomAccessory` mini-study bar, and context-aware Liquid Glass top menus; pure `#000000` / `#FFFFFF` canvas, Apple Music-style horizontal snap carousel, streamlined Home/Bookshelf/Detail/Profile/Settings/Listen/Search surfaces with zero duplicate exit chrome.
- **Complete 120Hz Transitions & Fluid Gestures**: Interruptible Push/Pop parallax navigation, flicker-free Lexicon split parallax, Focus entrance/exit motion, bidirectional deck-cover Shared-Element Zoom, FLIP segmented thumbs, and 1:1 pull-to-dismiss sheets with WWDC18 rubber-banding & velocity projection.
- **Cross-Platform Polish & Reliability Fixes**: Destructive card deletion confirmation, accurate remaining daily new/review quota counts, dictation last-card & empty-retype protection, search debounce/audio race fixes, reader shelf/lookup mutual exclusion & request cancellation, full keyboard avoidance, top-layer modal toasts, and smoother desktop view transitions.

---

## 完整性校验与首次打开说明 / Verification & First Launch

- **macOS**：安装包采用 ad-hoc 签名，尚未经 Apple 公证。校验并移除隔离标记：
  ```sh
  shasum -a 256 -c Kotoba-v1.2.2-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**：在 PowerShell 中核对哈希（按实际下载的 `.exe` 或 `.msi` 替换文件名）：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.2_x64-setup.exe
  ```
