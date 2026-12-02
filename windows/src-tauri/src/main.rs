#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod anki;
mod files;
mod fsrs;
mod native;
mod providers;
mod sessions;
mod store;
#[cfg(test)]
mod tests;

use anyhow::{ensure, Context, Result};
use rusqlite::Connection;
use serde_json::{json, Value as J};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Instant,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use tokio::sync::oneshot;

fn s<'a>(v: &'a J, k: &str) -> &'a str {
    v.get(k).and_then(J::as_str).unwrap_or("")
}
fn int(v: &J, k: &str) -> i64 {
    v[k].as_i64().unwrap_or(0)
}
fn num(v: &J, k: &str) -> f64 {
    v[k].as_f64().unwrap_or(0.0)
}
fn flag(v: &J, k: &str) -> bool {
    v[k].as_bool().unwrap_or_else(|| int(v, k) != 0)
}
fn array<'a>(v: &'a J, k: &str) -> &'a [J] {
    v[k].as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn uid(prefix: &str) -> String {
    format!("{prefix}-{}", uuid::Uuid::new_v4())
}
fn digest(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}
fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
fn language(chosen: &str, word: &str) -> &'static str {
    match chosen {
        "en" => return "en",
        "ja" => return "ja",
        _ => {}
    }
    static JP: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"[\p{Han}\p{Hiragana}\p{Katakana}]").unwrap()
    });
    static LATIN: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"\p{Latin}").unwrap());
    if !JP.is_match(word) && LATIN.is_match(word) {
        "en"
    } else {
        "ja"
    }
}
fn file_name(path: &Path) -> &str {
    path.file_name().and_then(|n| n.to_str()).unwrap_or("")
}
fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|x| x.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
fn safe_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !name.is_empty()
        && !name.ends_with([' ', '.'])
        && !name.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(char::is_control)
        && !matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        )
        && !["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p).is_some_and(|s| {
                s.len() == 1 && s.bytes().all(|b| b.is_ascii_digit())
                    || matches!(s, "¹" | "²" | "³")
            })
        })
}
fn external_url(raw: &str) -> Result<String> {
    let raw = raw.trim();
    let url = reqwest::Url::parse(raw).context("链接格式无效")?;
    ensure!(
        raw.len() <= 2048
            && !raw.contains('\\')
            && !raw.chars().any(|c| c.is_control() || c.is_whitespace())
            && url.scheme() == "https"
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none(),
        "仅支持打开安全的 HTTPS 外部链接"
    );
    Ok(url.as_str().to_owned())
}
fn atomic(path: &Path, data: &[u8]) -> Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("缺少目标目录")?)?;
    file.write_all(data)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}
fn lock<T>(m: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    m.lock().map_err(|_| anyhow::anyhow!("内部状态不可用"))
}
struct App {
    root: PathBuf,
    stage: tempfile::TempDir,
    db: Mutex<Connection>,
    settings: Mutex<providers::Providers>,
    playback: Mutex<native::Playback>,
    audio_generation: tokio::sync::Mutex<()>,
    jobs: Mutex<HashMap<String, (uuid::Uuid, oneshot::Sender<()>)>>,
    client: reqwest::Client,
}
impl App {
    fn open(root: PathBuf) -> Result<Self> {
        for dir in ["audio_cache", "originals"] {
            fs::create_dir_all(root.join(dir))?;
        }
        Ok(Self {
            db: Mutex::new(store::open(&root.join("kotoba.db"))?),
            settings: Mutex::new(providers::Providers::load(&root)?),
            root,
            stage: tempfile::Builder::new()
                .prefix("Kotoba-import-")
                .tempdir()?,
            playback: Mutex::default(),
            audio_generation: Default::default(),
            jobs: Mutex::default(),
            client: providers::client()?,
        })
    }
    fn transaction<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut db = lock(&self.db)?;
        let tx = db.transaction()?;
        let result = f(&tx)?;
        tx.commit()?;
        Ok(result)
    }
    /// Roll back any new files alongside a failed SQLite import, including a failed commit.
    fn import_transaction<T>(
        &self,
        write: impl FnOnce(&Connection, &mut Vec<PathBuf>) -> Result<T>,
    ) -> Result<T> {
        let mut db = lock(&self.db)?;
        let tx = db.transaction()?;
        let mut created = Vec::new();
        let result = write(&tx, &mut created).and_then(|value| {
            tx.commit()?;
            Ok(value)
        });
        if result.is_err() {
            for path in created {
                let _ = fs::remove_file(path);
            }
        }
        result
    }
    fn import_book(&self, path: &Path) -> Result<J> {
        let mut b = files::read_book(path)?;
        let key = format!(
            "{}.{}",
            digest(b["chapters"].to_string().as_bytes()),
            extension(path)
        );
        let target = self.root.join("originals").join(&key);
        b["originalFile"] = json!(key);
        self.import_transaction(|db, created| {
            if !target.exists() {
                atomic(&target, &fs::read(path)?)?;
                created.push(target);
            }
            store::save_book(db, &b)
        })
    }
    fn import_deck(&self, args: &J) -> Result<J> {
        self.import_transaction(|db, created| {
            for c in array(args, "cards") {
                for key in std::iter::once(s(c, "audioFile"))
                    .chain(array(c, "examples").iter().map(|e| s(e, "audio")))
                {
                    if !key.starts_with("cache:anki-") {
                        continue;
                    }
                    let name = &key[6..];
                    ensure!(
                        safe_name(name) && anki::mime(&extension(Path::new(name))).is_some(),
                        "无效音频文件"
                    );
                    let dest = self.root.join("audio_cache").join(name);
                    if !dest.exists() {
                        atomic(&dest, &fs::read(self.stage.path().join(name))?)?;
                        created.push(dest);
                    }
                }
            }
            store::rpc(db, "importDeck", args)
        })
    }
    fn sync_rpc(&self, method: &str, a: &J) -> Result<J> {
        let stage = self.stage.path();
        Ok(match method {
            "bootstrap" => {
                let mut result = self.transaction(|db| store::rpc(db, method, a))?;
                result["providers"] = lock(&self.settings)?.status();
                result
            }
            "providerStatus" => lock(&self.settings)?.status(),
            "providerVoices" | "listVoices" => native::voices()?,
            "providerSave" | "providerSkip" => {
                lock(&self.settings)?.save(if method == "providerSkip" {
                    &J::Null
                } else {
                    a
                })?
            }
            "listAnki" => anki::catalog()?,
            "syncAnki" => self.import_transaction(|db, created| {
                anki::sync(db, a, &self.root.join("audio_cache"), created)
            })?,
            "readDeckFile" => files::dropped(a, stage)?,
            "pickDeckFiles" => files::pick_deck(a, stage)?,
            "importDeck" => self.import_deck(a)?,
            "pasteImage" => {
                let tmp = tempfile::tempdir_in(stage)?;
                let p = tmp.path().join("Clipboard.png");
                native::clipboard(&p)?;
                json!({"book":self.import_book(&p)?})
            }
            "importFiles" => {
                let paths = files::pick_books(flag(a, "folder"))?;
                let mut books = Vec::new();
                let mut errors = Vec::new();
                for p in &paths {
                    match self.import_book(p) {
                        Ok(b) => books.push(b),
                        Err(e) => errors.push(format!("{}：{e}", file_name(p))),
                    }
                }
                json!({"cancelled":paths.is_empty(),"books":books,"errors":errors})
            }
            "restoreBackup" => {
                let Some(path) = rfd::FileDialog::new()
                    .add_filter("Kotoba", &["json"])
                    .pick_file()
                else {
                    return Ok(json!({"cancelled":true}));
                };
                let snapshot: J = serde_json::from_slice(&fs::read(path)?)
                    .context("无法解析 Kotoba JSON 备份")?;
                store::restore_backup(&mut *lock(&self.db)?, &self.root, &snapshot)?
            }
            "exportDeck" | "exportBackup" => {
                let tsv = method == "exportBackup" && s(a, "format") == "tsv";
                let ext = if tsv { "tsv" } else { "json" };
                let base = if method == "exportDeck" {
                    "Kotoba-deck"
                } else {
                    "Kotoba"
                };
                let Some(path) = rfd::FileDialog::new()
                    .add_filter("Kotoba", &[ext])
                    .set_file_name(format!("{base}.{ext}"))
                    .save_file()
                else {
                    return Ok(json!({"saved":false,"cancelled":true}));
                };
                let data = self.transaction(|db| {
                    if method == "exportDeck" {
                        Ok(serde_json::to_vec_pretty(&store::shared(db, s(a, "id"))?)?)
                    } else {
                        store::backup(db, tsv)
                    }
                })?;
                atomic(&path, &data)?;
                json!({"saved":true,"path":path})
            }
            "deleteBook" => {
                let mut db = lock(&self.db)?;
                let tx = db.transaction()?;
                let orig = store::rows(
                    &tx,
                    "SELECT original_file FROM books WHERE id=?",
                    [s(a, "bookId")],
                )?
                .pop();
                let out = store::rpc(&tx, method, a)?;
                let name = orig.as_ref().map(|b| s(b, "original_file")).unwrap_or("");
                let orphan = safe_name(name)
                    && store::rows(
                        &tx,
                        "SELECT id FROM books WHERE original_file=? LIMIT 1",
                        [name],
                    )?
                    .is_empty();
                tx.commit()?;
                if orphan {
                    let _ = fs::remove_file(self.root.join("originals").join(name));
                }
                out
            }
            "revealData" => {
                #[cfg(windows)]
                std::process::Command::new(
                    PathBuf::from(std::env::var_os("SystemRoot").context("找不到 Windows 目录")?)
                        .join("explorer.exe"),
                )
                .arg(&self.root)
                .spawn()?;
                json!({"opened":cfg!(windows)})
            }
            "openExternal" => {
                let url = external_url(s(a, "url"))?;
                #[cfg(windows)]
                std::process::Command::new(
                    PathBuf::from(std::env::var_os("SystemRoot").context("找不到 Windows 目录")?)
                        .join("explorer.exe"),
                )
                .arg(&url)
                .spawn()?;
                json!({"opened":cfg!(windows), "url":url})
            }
            _ => self.transaction(|db| store::rpc(db, method, a))?,
        })
    }
    async fn speak(&self, window: &WebviewWindow, method: &str, a: &J) -> Result<J> {
        let preview = method == "providerPreview";
        let force = method == "voiceStart" || flag(a, "systemOnly");
        let cache_only = !preview && flag(a, "cacheOnly");
        let text = if preview {
            if s(a, "lang") == "en" {
                "We begin each lesson with a question."
            } else {
                "こんにちは、今日も一緒に日本語を勉強しましょう"
            }
        } else {
            s(a, "text").trim()
        };
        ensure!(
            !text.is_empty() && text.chars().count() <= 3000,
            "一次朗读请提供 1 至 3000 字"
        );
        let lang = language(s(a, "lang"), text);
        let generation = {
            let mut p = lock(&self.playback)?;
            if !cache_only {
                p.stop();
            }
            p.generation
        };
        let draft = if preview { a } else { &J::Null };
        let c = lock(&self.settings)?.config(draft, 1)?;
        let mut notice = String::new();
        if !force && s(&c, "engine") == "ai" && !(lang == "en" && s(&c, "backend") == "voicevox") {
            let _generating = self.audio_generation.lock().await;
            if !cache_only && generation != lock(&self.playback)?.generation {
                return Ok(json!({"cancelled":true}));
            }
            let res = providers::audio(
                &self.client,
                &c,
                || lock(&self.settings)?.credential(&c, draft, 1),
                text,
                lang,
                &self.root.join("audio_cache"),
                preview,
            )
            .await;
            if !cache_only && generation != lock(&self.playback)?.generation {
                return Ok(json!({"cancelled":true}));
            }
            match res {
                Ok(audio) => return Ok(audio),
                Err(e) if cache_only || preview => return Err(e),
                Err(e) => notice = format!("{e} 已改用系统语音。"),
            }
        }
        ensure!(!cache_only, "此词条需要 AI 语音才能预缓存");
        let speech = json!({"text":text,"rate":c["rate"],
            "locale":if lang=="en"{s(&c,"englishLocale")}else{"ja-JP"},
            "voice":if lang=="en"{s(&c,"englishVoice")}else{s(&c,"systemVoice")}});
        let stderr = {
            let mut p = lock(&self.playback)?;
            if p.generation != generation {
                return Ok(json!({"cancelled":true}));
            }
            p.start(&speech)
        };
        let result = match stderr {
            Ok(mut stderr) => {
                if let Some(request) = a["playbackRequest"].as_u64() {
                    let _ = window.eval(format!(
                        "window.dispatchEvent(new CustomEvent('kotoba-speech-started', {{detail: {{request: {request}}}}}))"
                    ));
                }
                // Drain diagnostics without holding the playback lock, bounded by a deadline so
                // a stalled OneCore/SAPI call never locks onboarding or settings indefinitely.
                let timeout_secs = (15 + (text.chars().count() / 12) as u64).clamp(20, 90);
                let drained = tokio::task::spawn_blocking(move || {
                    let (tx, rx) = std::sync::mpsc::channel();
                    std::thread::spawn(move || {
                        let mut bytes = Vec::new();
                        let read = std::io::Read::read_to_end(&mut stderr, &mut bytes)
                            .map(|_| String::from_utf8_lossy(&bytes).into_owned());
                        let _ = tx.send(read);
                    });
                    match rx.recv_timeout(std::time::Duration::from_secs(timeout_secs)) {
                        Ok(read) => Ok::<_, std::io::Error>(Some(read?)),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Ok(None),
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                            Ok(Some(String::new()))
                        }
                    }
                })
                .await??;
                match drained {
                    Some(diagnostics) => {
                        let mut p = lock(&self.playback)?;
                        if p.generation != generation {
                            return Ok(json!({"cancelled":true}));
                        }
                        p.finish(&diagnostics)
                    }
                    None => {
                        let mut p = lock(&self.playback)?;
                        if p.generation != generation {
                            return Ok(json!({"cancelled":true}));
                        }
                        p.stop();
                        Err(anyhow::anyhow!("Windows 系统朗读超时（{timeout_secs} 秒）"))
                    }
                }
            }
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            let message = format!("Windows 无法朗读 {}。{error:#}", s(&speech, "locale"));
            if flag(a, "webSpeechFallback") {
                return Ok(json!({"systemSpeechError":message,"speech":speech,"notice":notice}));
            }
            anyhow::bail!(message);
        }
        Ok(json!({"started":true,"spoken":true,"cached":false,"audioUrl":"","notice":notice}))
    }
}
async fn dispatch(app: AppHandle, window: WebviewWindow, method: String, a: J) -> Result<J> {
    let state = app.state::<App>();
    Ok(match method.as_str() {
        "dragWindow" => {
            window.start_dragging()?;
            json!({"ok":true})
        }
        "toggleZoom" => {
            if window.is_maximized()? {
                window.unmaximize()?
            } else {
                window.maximize()?
            }
            json!({"ok":true})
        }
        "setAppearance" => {
            set_appearance(&window, s(&a, "theme"))?;
            json!({"ok":true})
        }
        "tts" | "voiceStart" | "providerPreview" => state.speak(&window, &method, &a).await?,
        "voiceStop" | "providerStop" => {
            lock(&state.playback)?.stop();
            json!({"stopped":true})
        }
        "providerTest" => {
            let (c, key) = lock(&state.settings)?.snapshot(&a, 0)?;
            let start = Instant::now();
            providers::completion(
                &state.client,
                &c,
                &key,
                vec![json!({"role":"user","content":"OK"})],
                1,
            )
            .await?;
            json!({"latencyMs":start.elapsed().as_millis(),"mocked":false})
        }
        "chat" => {
            let (c, key) = lock(&state.settings)?.snapshot(&J::Null, 0)?;
            let answer = providers::chat(&state.client, &c, &key, &a).await?;
            if a["chatId"].is_string() {
                state.transaction(|db| {
                    let mut history = store::rpc(db, "getChat", &a)?;
                    history["chatId"] = a["chatId"].clone();
                    let msgs = history["messages"].as_array_mut().context("无效消息历史")?;
                    msgs.push(json!({"role":"user","content":a["question"]}));
                    msgs.push(json!({"role":"assistant","content":answer}));
                    store::rpc(db, "saveChat", &history)
                })?;
            }
            json!({"text":answer})
        }
        "extractBatch" | "extract_deck" => {
            let (c, key) = lock(&state.settings)?.snapshot(&J::Null, 0)?;
            let work = providers::extract(&state.client, &c, &key, &a);
            if method == "extract_deck" {
                json!({"cards":work.await?})
            } else {
                let id = s(&a, "id");
                let token = uuid::Uuid::new_v4();
                let (tx, rx) = oneshot::channel();
                lock(&state.jobs)?.insert(id.to_owned(), (token, tx));
                let result = tokio::select! {r=work=>r,_=rx=>Err(anyhow::anyhow!("整理已取消"))};
                let mut jobs = lock(&state.jobs)?;
                if jobs.get(id).is_some_and(|x| x.0 == token) {
                    jobs.remove(id);
                }
                json!({"cards":result?})
            }
        }
        "cancelExtraction" => {
            lock(&state.jobs)?.remove(s(&a, "id"));
            json!({"cancelled":true})
        }
        _ => {
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                handle.state::<App>().sync_rpc(&method, &a)
            })
            .await??
        }
    })
}
#[tauri::command]
async fn rpc(app: AppHandle, window: WebviewWindow, method: String, args: J) -> Result<J, String> {
    dispatch(app, window, method, args)
        .await
        .map_err(|e| e.to_string())
}
fn media(cache: &Path, path: &str) -> Result<(Vec<u8>, &'static str)> {
    let name = path
        .strip_prefix("/cache/")
        .or_else(|| path.strip_prefix("/media/"))
        .context("未知音频目录")?;
    let name = urlencoding::decode(name)?;
    ensure!(safe_name(&name), "无效音频名");
    let path = cache.join(name.as_ref());
    let mime = anki::mime(&extension(&path)).context("无效音频格式")?;
    ensure!(
        path.canonicalize()?.starts_with(cache.canonicalize()?),
        "无效音频路径"
    );
    Ok((anki::read_limit(fs::File::open(path)?, 24_000_000)?, mime))
}
fn audio_response(
    cache: &Path,
    req: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Method, Response};
    let mut builder = Response::builder()
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store")
        .header("Vary", "Origin");
    if let Some(origin) = req.headers().get("Origin").and_then(|v| v.to_str().ok()) {
        if matches!(origin, "http://tauri.localhost" | "https://tauri.localhost") {
            builder = builder.header("Access-Control-Allow-Origin", origin);
        }
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return builder
            .status(405)
            .header("Allow", "GET, HEAD")
            .body(vec![])
            .unwrap();
    }
    let Ok((mut bytes, mime)) = media(cache, req.uri().path()) else {
        return builder.status(404).body(vec![]).unwrap();
    };
    let len = bytes.len() as u64;
    let mut builder = builder
        .header("Content-Type", mime)
        .header("Accept-Ranges", "bytes");
    if let Some(range) = req.headers().get("Range") {
        let ranges = range
            .to_str()
            .ok()
            .and_then(|s| http_range::HttpRange::parse(s, len).ok());
        match ranges.as_deref() {
            Some([r]) if r.length > 0 => {
                let end = r.start + r.length;
                bytes.truncate(end as usize);
                bytes.drain(..r.start as usize);
                builder = builder.status(206).header(
                    "Content-Range",
                    format!("bytes {}-{}/{len}", r.start, end - 1),
                );
            }
            Some(r) if r.len() > 1 => {} // Serve the complete representation for multipart requests.
            _ => {
                return builder
                    .status(416)
                    .header("Content-Range", format!("bytes */{len}"))
                    .body(vec![])
                    .unwrap()
            }
        }
    }
    builder
        .header("Content-Length", bytes.len())
        .body(if req.method() == Method::HEAD {
            vec![]
        } else {
            bytes
        })
        .unwrap()
}

fn set_appearance(window: &WebviewWindow, theme: &str) -> tauri::Result<()> {
    let dark = theme != "paper";
    window.set_theme(Some(if dark {
        tauri::Theme::Dark
    } else {
        tauri::Theme::Light
    }))?;
    #[cfg(windows)]
    {
        let (r, g, b) = match theme {
            "paper" => (244, 243, 239),
            "rim" => (16, 18, 27),
            _ => (29, 30, 34),
        };
        if window_vibrancy::apply_mica(window, Some(dark)).is_err()
            && window_vibrancy::apply_acrylic(window, Some((r, g, b, 210))).is_err()
        {
            window.set_background_color(Some(tauri::window::Color(r, g, b, 255)))?;
        }
    }
    Ok(())
}
fn main() {
    if !cfg!(windows) {
        eprintln!("Use the native macOS build or run this shell on Windows.");
        return;
    }
    tauri::Builder::default()
        .setup(|app| {
            let root = directories::BaseDirs::new()
                .context("找不到用户数据目录")?
                .data_dir()
                .join("Kotoba");
            let state = App::open(root)?;
            if let Some(window) = app.get_webview_window("main") {
                let db = lock(&state.db)?;
                let prefs = store::prefs(&db)?;
                set_appearance(&window, s(&prefs, "theme"))?;
            }
            app.manage(state);
            Ok(())
        })
        .register_uri_scheme_protocol("kotoba", |ctx, req| {
            let cache = ctx.app_handle().state::<App>().root.join("audio_cache");
            audio_response(&cache, &req)
        })
        .invoke_handler(tauri::generate_handler![rpc])
        .run(tauri::generate_context!())
        .expect("Kotoba startup failed");
}
