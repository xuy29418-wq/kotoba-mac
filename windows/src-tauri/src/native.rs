use crate::*;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    path::Path,
    process::{Child, ChildStderr, Command, Stdio},
};

#[cfg(windows)]
fn powershell(script: &str) -> Result<Command> {
    use std::os::windows::process::CommandExt;
    let exe =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").context("找不到 Windows 目录")?)
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = Command::new(exe);
    let script=format!("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\ntry {{\n{script}\n}} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 1 }}");
    let encoded = STANDARD.encode(
        script
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect::<Vec<_>>(),
    );
    cmd.creation_flags(0x08000000).args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-EncodedCommand",
        &encoded,
    ]);
    Ok(cmd)
}
#[cfg(not(windows))]
fn powershell(_: &str) -> Result<Command> {
    anyhow::bail!("此功能需要 Windows")
}
fn output(mut cmd: Command) -> Result<Vec<u8>> {
    let result = cmd.output().context("无法启动 Windows PowerShell")?;
    ensure!(
        result.status.success(),
        "Windows 系统服务失败：{}",
        String::from_utf8_lossy(&result.stderr).trim()
    );
    Ok(result.stdout)
}
pub fn voices() -> Result<J> {
    let bytes = output(powershell(include_str!("voices.ps1"))?)?;
    Ok(serde_json::json!({"voices":serde_json::from_slice::<J>(&bytes)?}))
}
// Both Windows engines write the marker just before their synchronous playback call.
pub async fn speech_diagnostics(
    stderr: ChildStderr,
    timeout_secs: u64,
    started: impl Fn() + Send + 'static,
) -> Result<String> {
    use std::io::{BufRead, BufReader};
    let drain = tokio::task::spawn_blocking(move || {
        let mut diagnostics = String::new();
        for line in BufReader::new(stderr).split(b'\n') {
            let bytes = line?;
            let line = String::from_utf8_lossy(&bytes);
            if line.trim_end() == "KOTOBA_PLAYING" {
                started();
            } else {
                diagnostics.push_str(&line);
                diagnostics.push('\n');
            }
        }
        Ok::<_, std::io::Error>(diagnostics)
    });
    let completed = tokio::time::timeout(std::time::Duration::from_secs(timeout_secs), drain)
        .await
        .with_context(|| format!("Windows 系统朗读超时（{timeout_secs} 秒）"))?;
    Ok(completed??)
}

#[derive(Default)]
pub struct Playback {
    pub generation: u64,
    // The parent owns the path too: killing PowerShell can bypass its finally block.
    child: Option<(Child, tempfile::TempPath)>,
}
impl Playback {
    pub fn stop(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if let Some((mut child, _wav)) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn start(&mut self, input: &J) -> Result<ChildStderr> {
        let payload = STANDARD.encode(serde_json::to_vec(input)?);
        let wav = tempfile::Builder::new()
            .prefix("kotoba-speech-")
            .suffix(".wav")
            .tempfile()?
            .into_temp_path();
        let mut child = powershell(include_str!("speak.ps1"))?
            .env("KOTOBA_SPEECH_WAV", &wav)
            .env("KOTOBA_SPEECH_INPUT", payload)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .context("无法启动 Windows PowerShell")?;
        let stderr = child.stderr.take().context("语音诊断不可用");
        self.child = Some((child, wav));
        stderr
    }
    pub fn finish(&mut self, diagnostics: &str) -> Result<()> {
        let (mut child, _wav) = self.child.take().context("语音进程已结束")?;
        ensure!(
            child.wait()?.success(),
            "Windows 系统朗读失败：{}",
            diagnostics.trim()
        );
        Ok(())
    }
}
impl Drop for Playback {
    fn drop(&mut self) {
        self.stop()
    }
}
pub fn image(path: &Path, vision: bool, page: Option<usize>) -> Result<String> {
    let mut cmd = powershell(include_str!("image.ps1"))?;
    cmd.env("KOTOBA_IMAGE", std::path::absolute(path)?)
        .env("KOTOBA_IMAGE_MODE", if vision { "vision" } else { "ocr" })
        .env(
            "KOTOBA_PDF_PAGE",
            page.map(|n| n.to_string()).unwrap_or_default(),
        );
    let bytes = output(cmd)?;
    let text = String::from_utf8(bytes)?.trim().to_owned();
    ensure!(!text.is_empty() || page.is_some(), "没有识别到文字或图片");
    Ok(if vision {
        format!("data:image/jpeg;base64,{text}")
    } else {
        text
    })
}
pub fn clipboard(path: &Path) -> Result<()> {
    let mut cmd=powershell("Add-Type -AssemblyName System.Windows.Forms\nAdd-Type -AssemblyName System.Drawing\n$image=[Windows.Forms.Clipboard]::GetImage()\nif (!$image) { throw 'Clipboard has no image' }\n$image.Save($env:KOTOBA_IMAGE,[Drawing.Imaging.ImageFormat]::Png)\n$image.Dispose()")?;
    cmd.env("KOTOBA_IMAGE", path);
    output(cmd)?;
    Ok(())
}
