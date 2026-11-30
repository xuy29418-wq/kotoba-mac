use crate::*;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
};

#[cfg(windows)]
fn powershell(script: &str) -> Result<Command> {
    use std::os::windows::process::CommandExt;
    let exe =
        std::path::PathBuf::from(std::env::var_os("SystemRoot").context("找不到 Windows 目录")?)
            .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = Command::new(exe);
    let script=format!("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n{script}");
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
    let result = cmd.output()?;
    ensure!(
        result.status.success(),
        "Windows 系统服务失败，请检查文件、语音或 OCR 语言包"
    );
    Ok(result.stdout)
}
pub fn voices() -> Result<J> {
    let bytes = output(powershell(include_str!("voices.ps1"))?)?;
    Ok(serde_json::json!({"voices":serde_json::from_slice::<J>(&bytes)?}))
}
#[derive(Default)]
pub struct Playback {
    pub generation: u64,
    child: Option<Child>,
}
impl Playback {
    pub fn stop(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    pub fn speak(&mut self, input: &J) -> Result<()> {
        let mut child = powershell(include_str!("speak.ps1"))?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let setup = (|| -> Result<()> {
            let payload = STANDARD.encode(serde_json::to_vec(input)?);
            child
                .stdin
                .take()
                .context("语音输入不可用")?
                .write_all(payload.as_bytes())?;
            let mut ready = String::new();
            BufReader::new(child.stdout.take().context("语音输出不可用")?).read_line(&mut ready)?;
            ensure!(
                ready.trim() == "READY",
                "请在 Windows 中安装所选语言的系统语音"
            );
            Ok(())
        })();
        if let Err(e) = setup {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        self.child = Some(child);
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
