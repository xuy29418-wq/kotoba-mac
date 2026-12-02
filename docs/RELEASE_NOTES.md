# Kotoba v1.2.3

## 下载哪一个文件？ / Which installer should I download?

| 平台 · Platform | 推荐安装包 · Download | 说明 · Notes |
| --- | --- | --- |
| **macOS (Apple Silicon)** | `Kotoba-v1.2.3-macOS.dmg` | macOS 13+，打开后拖入 `Applications` |
| **Windows 10 / 11 (x64)** | `Kotoba_1.2.3_x64-setup.exe`（推荐）或 `Kotoba_1.2.3_x64_en-US.msi` | 二选一即可，内置 WebView2 运行时引导 |
| **iPhone (iOS 17+ / iOS 26+)** | 见仓库 [README](https://github.com/xuy29418-wq/kotoba-mac#iphoneios-%E7%BC%96%E8%AF%91%E5%AE%89%E8%A3%85) | 使用 Xcode 免费个人账号编译安装到真机 |

> `.sha256` 文件仅用于核对下载完整性，日常安装无需单独运行。

---

## 本版亮点 / Highlights

- **macOS 桌面端「做减法」与 Tahoe Apple Music 质感升级**：全局去重搜索与队列入口（侧栏与顶栏、悬浮 Dock 与顶栏各司其职），区分词库管理与词书架图标；学习统计改为无盒框 4 格指标条与细线分区，偏好设置降噪并精简每日上限预设选择器，词书详情升级为正方形渐变封面，听学播放器去掉嵌套盒框，阅读器收拢 `Aa` 排版气泡与 `＋ 添加读物` 菜单；选中行高亮蓝提升至 WCAG AA 标准（深/浅色 `5.57:1`，RIM `5.99:1`）。
- **macOS 原生窗口手感与 120Hz 动效补全**：`KotobaWindow` 跟踪拖拽起始事件并遵循系统标题栏双击偏好，动态计算红黄绿灯安全留白（折叠侧栏与全屏不重叠）；补全弹窗/对话框退场动效、听学/词书架/设置分段 FLIP 滑块、听写稳定悬浮 Dock 以及词书架返回时的滚动与焦点连续性；区分键鼠焦点环，消除鼠标点击遗留蓝框。
- **桌面端核心交互硬伤修复**：重复点击当前标签或按 `⌘1` 不再误归档进行中的刷词轮次；`⌘K` 支持空格搜索英文短语（试听移至 `Alt+Space`）、展示词书名称并在跨页快捷键前自动关闭；听学丢弃过期异步切词并让声波严格跟随真实发声；AI 助教打开即聚焦、尊重输入法 `Esc` 并恢复触发焦点；阅读器 `Esc` 逐层关闭浮层且退出时自动刷盘阅读进度；刷词/听写卡片底部预留安全间距，不再被悬浮 Dock 遮挡。

### English Summary

- **macOS Tahoe Desktop UI Subtraction & Visual Polish**: Deduplicated Search and Queue triggers across sidebar/topbar/floating Dock; distinct icons for Lexicon vs. Bookshelf; frameless 4-KPI strip & hairline sections in Analytics; quieter Settings groups with compact daily-limit preset pickers; square gradient deck covers in Bookshelf Detail; lighter unified Listen sheet; consolidated Reader `Aa` typography popover and `＋ Add` import menu; WCAG AA selected-row blue (`5.57:1` dark/light, `5.99:1` RIM).
- **Native macOS Window Behavior & 120Hz Transitions**: `KotobaWindow` drag-event tracking, system double-click titlebar preference support, dynamic traffic-light inset across sidebar collapse and fullscreen; smooth exit animations for modals/dialogs, FLIP segmented thumbs (Listen/Bookshelf/Settings), stable Dictation floating Dock, Bookshelf return scroll/focus continuity, and keyboard-only focus rings (`desktop-keyboard-nav`).
- **Desktop Interaction & Reliability Fixes**: Same-tab click / `⌘1` preserves active study rounds; `⌘K` supports spaces in phrases (`Alt+Space` for audio preview), resolves deck titles, and closes cleanly before `⌘1–5` / `⌘,`; Listen drops stale async updates and binds soundwave to real speech; AI drawer focuses immediately, respects IME Escape, and restores opener focus; Reader Escape dismisses topmost overlay in order and flushes scroll progress on quit; bottom safe spacing prevents floating Dock overlap over card notes.

---

## 完整性校验与首次打开说明 / Verification & First Launch

- **macOS**：安装包采用 ad-hoc 签名，尚未经 Apple 公证。校验并移除隔离标记：
  ```sh
  shasum -a 256 -c Kotoba-v1.2.3-macOS.dmg.sha256
  xattr -dr com.apple.quarantine /Applications/Kotoba.app
  ```
- **Windows**：在 PowerShell 中核对哈希（按实际下载的 `.exe` 或 `.msi` 替换文件名）：
  ```powershell
  Get-FileHash -Algorithm SHA256 .\Kotoba_1.2.3_x64-setup.exe
  ```
