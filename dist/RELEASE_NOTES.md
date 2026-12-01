# Kotoba v1.1.0

macOS、Windows 和 iOS 的「设置 → 外观」新增「理芽 · RIM」彩蛋风格。首次使用时仍为石墨深色，也可切换为瓷白浅色。

| 平台 · Platform | 安装包 · Installer | 运行环境 · Requirements |
| --- | --- | --- |
| macOS | `Kotoba-v1.1.0-macOS.dmg` | Apple Silicon，macOS 13+ |
| Windows | NSIS `.exe` 或 MSI `.msi`，任选其一 | Windows 10/11 x64，Microsoft Edge WebView2 Runtime |

macOS 用户将应用拖入 Applications。Windows 版使用 Tauri v2，支持 Windows 11 Mica 外观、本机系统语音和 WinRT OCR。选择视觉直读时，图片会发送至所选模型。AI 和语音密钥分别由 macOS 钥匙串或 Windows 凭据管理器保存。

On macOS, drag Kotoba into Applications. The Mac app is ad-hoc signed. On Windows, choose either installer. Setup can download the WebView2 Runtime when needed. System voices and OCR depend on the installed Windows language components. Both editions support offline structured deck imports, study history and cached audio.

Verify the download with its accompanying SHA-256 file. On macOS run `shasum -a 256 -c Kotoba-v1.1.0-macOS.dmg.sha256`. On Windows compare `Get-FileHash -Algorithm SHA256 .\installer.msi` with the matching checksum, substituting the downloaded filename.
