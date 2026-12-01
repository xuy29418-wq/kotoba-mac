use crate::*;
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use unicode_normalization::UnicodeNormalization;

fn defaults() -> J {
    json!({"baseURL":"https://api.deepseek.com/v1","model":"deepseek-flash","persona":"你是一位专业、简洁的日语和英语老师。默认用中文讲解，按词条语言举例。",
    "engine":"system","backend":"openai","ttsBaseURL":"https://api.openai.com/v1","ttsModel":"tts-1","voice":"","englishAiVoice":"","systemVoice":"","englishVoice":"","englishLocale":"en-US","rate":1.0})
}
#[derive(Serialize, Deserialize, Clone)]
struct Saved {
    config: J,
    complete: bool,
    refs: [Option<String>; 2],
    #[serde(default)]
    retired: Vec<String>,
}
fn local(base: &str) -> bool {
    Url::parse(base)
        .ok()
        .is_some_and(|u| matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
}
fn endpoint(raw: &str) -> Result<String> {
    let url = Url::parse(raw).context("提供商地址无效，请填写完整的 Base URL")?;
    ensure!(
        raw.len() <= 2048
            && !raw.contains('\\')
            && !raw.chars().any(|c| c.is_control() || c.is_whitespace())
            && (url.scheme() == "https" || url.scheme() == "http" && local(raw))
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "请输入 HTTPS 或本机 Base URL，地址不能含有凭据或查询参数"
    );
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
fn effective_voice<'a>(config: &'a J, lang: &str) -> &'a str {
    let custom = s(
        config,
        if lang == "en" {
            "englishAiVoice"
        } else {
            "voice"
        },
    );
    if !custom.is_empty() {
        return custom;
    }
    match (s(config, "backend"), lang) {
        ("minimax", "en") => "English_Graceful_Lady",
        ("minimax", _) => "Japanese_KindLady",
        ("voicevox", _) => "3",
        _ => "alloy",
    }
}

fn edit(config: &J, args: &J, chat: bool, tts: bool) -> Result<J> {
    let mut next = defaults();
    for (k, v) in next.as_object_mut().unwrap() {
        let enabled = if matches!(k.as_str(), "baseURL" | "model" | "persona") {
            chat
        } else {
            tts
        };
        if !enabled {
            *v = config[k].clone();
            continue;
        }
        let switched_voice_backend = matches!(k.as_str(), "voice" | "englishAiVoice")
            && args
                .get("backend")
                .is_some_and(|backend| backend != &config["backend"]);
        let field = args.get(k).or_else(|| {
            if switched_voice_backend {
                None
            } else {
                config.get(k)
            }
        });
        if k == "englishAiVoice" && field.is_some_and(J::is_null) {
            continue;
        }
        if let Some(value) = field {
            if k == "rate" {
                ensure!(
                    value.as_f64().is_some_and(|n| (0.6..=1.3).contains(&n)),
                    "语速无效"
                );
                *v = value.clone()
            } else {
                let value = value.as_str().context("设置字段无效")?.trim();
                ensure!(
                    value.chars().count() <= if k == "persona" { 10000 } else { 2048 },
                    "设置字段过长"
                );
                *v = json!(value)
            }
        }
    }
    if chat {
        next["baseURL"] = json!(endpoint(s(&next, "baseURL"))?);
        ensure!(!s(&next, "model").is_empty(), "请填写 AI 模型名称");
    }
    if tts {
        next["ttsBaseURL"] = json!(endpoint(s(&next, "ttsBaseURL"))?);
        ensure!(
            ["en-US", "en-GB"].contains(&s(&next, "englishLocale"))
                && ["openai", "minimax", "voicevox"].contains(&s(&next, "backend"))
                && ["system", "ai"].contains(&s(&next, "engine")),
            "语音设置无效"
        );
        if s(&next, "backend") == "voicevox" {
            ensure!(
                local(s(&next, "ttsBaseURL"))
                    && effective_voice(&next, "ja").parse::<u32>().is_ok(),
                "VOICEVOX 需要本地端点和有效的说话人编号"
            );
        } else if s(&next, "engine") == "ai" {
            ensure!(!s(&next, "ttsModel").is_empty(), "请填写语音模型");
        }
    }
    Ok(next)
}
fn binding(config: &J, idx: usize) -> String {
    if idx == 0 {
        format!("chat|{}", config["baseURL"])
    } else {
        format!("speech|{}|{}", config["backend"], config["ttsBaseURL"])
    }
}
const KEY_FIELDS: [(&str, &str); 2] = [("chatKey", "clearChatKey"), ("ttsKey", "clearTtsKey")];
fn input<'a>(a: &'a J, idx: usize) -> Result<&'a str> {
    let key = s(a, KEY_FIELDS[idx].0).trim();
    ensure!(
        key.len() <= 8192 && !key.chars().any(char::is_control),
        "密钥格式无效"
    );
    Ok(key)
}
fn entry(id: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new("io.github.kotoba.app", id)?)
}
fn forget(id: &str) -> Result<()> {
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}
pub struct Providers {
    file: PathBuf,
    saved: Saved,
    config_warning: Option<String>,
}
impl Providers {
    pub fn load(root: &Path) -> Result<Self> {
        let file = root.join("provider-settings.json");
        let fallback = || Saved {
            config: defaults(),
            complete: false,
            refs: [None, None],
            retired: vec![],
        };
        let (saved, config_warning) = match fs::read(&file) {
            Ok(bytes) => {
                let decode = || -> Result<Saved> {
                    let mut saved: Saved = serde_json::from_slice(&bytes)?;
                    ensure!(saved.config.is_object(), "配置格式无效");
                    saved.config = edit(&saved.config, &J::Null, true, true)?;
                    Ok(saved)
                };
                match decode() {
                    Ok(saved) => (saved, None),
                    Err(_) => {
                        let mut recovered = fallback();
                        if let Ok(partial) = serde_json::from_slice::<Saved>(&bytes) {
                            recovered.retired = partial.retired;
                            for r in partial.refs.into_iter().flatten() {
                                if !recovered.retired.contains(&r) {
                                    recovered.retired.push(r);
                                }
                            }
                        }
                        (
                            recovered,
                            Some(
                                "AI 与语音配置文件损坏，已恢复默认设置。请在偏好设置中重新保存。"
                                    .into(),
                            ),
                        )
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (fallback(), None),
            Err(e) => return Err(e).context("无法读取提供商配置"),
        };
        Ok(Self {
            file,
            saved,
            config_warning,
        })
    }
    pub fn status(&self) -> J {
        let c = &self.saved.config;
        let ready = |idx: usize| {
            self.saved.refs[idx]
                .as_deref()
                .is_some_and(|id| entry(id).and_then(|e| Ok(e.get_password()?)).is_ok())
        };
        let (chat, tts) = (ready(0), ready(1));
        let mut status = json!({"config":c,"setupComplete":self.saved.complete,"qa":false,"chatKeyMask":if chat{"••••••••"}else{""},"ttsKeyMask":if tts{"••••••••"}else{""},
            "chatReady":chat||local(s(c,"baseURL")),"ttsReady":tts||s(c,"engine")=="system"||local(s(c,"ttsBaseURL")),"model":c["model"],
            "voice":if s(c,"engine")=="system"{"系统语音"}else{effective_voice(c,"ja")},"ankiAvailable":anki::profiles().is_ok_and(|v|!v.is_empty()),"source":"BYOK"});
        if let Some(warning) = &self.config_warning {
            status["configWarning"] = json!(warning);
        }
        status
    }
    pub fn save(&mut self, args: &J) -> Result<J> {
        let mut next = self.saved.clone();
        let (chat, tts) = match s(args, "section") {
            "" => (true, true),
            "chat" => (true, false),
            "tts" => (false, true),
            _ => bail!("未知提供商分区"),
        };
        next.config = edit(&next.config, args, chat, tts)?;
        next.complete = true;
        let mut staged = Vec::new();
        let saved = (|| -> Result<()> {
            for (idx, (_, clear)) in KEY_FIELDS.iter().enumerate() {
                if (idx == 0 && !chat) || (idx == 1 && !tts) {
                    continue;
                }
                let changed = binding(&next.config, idx) != binding(&self.saved.config, idx);
                let key = input(args, idx)?;
                let disabled = idx == 1 && s(&next.config, "backend") == "voicevox";
                if changed || disabled || flag(args, clear) || !key.is_empty() {
                    if let Some(old) = next.refs[idx].take() {
                        next.retired.push(old)
                    }
                }
                if !disabled && !key.is_empty() {
                    let id = format!(
                        "{}-{}",
                        digest(binding(&next.config, idx).as_bytes()),
                        uuid::Uuid::new_v4()
                    );
                    entry(&id)?.set_password(key)?;
                    staged.push(id.clone());
                    next.refs[idx] = Some(id)
                }
            }
            atomic(&self.file, &serde_json::to_vec(&next)?)
        })();
        if let Err(e) = saved {
            for id in staged {
                let _ = forget(&id);
            }
            return Err(e);
        }
        self.saved = next;
        self.config_warning = None;
        if !self.saved.retired.is_empty() {
            self.saved.retired.retain(|id| forget(id).is_err());
            atomic(&self.file, &serde_json::to_vec(&self.saved)?)?;
        }
        Ok(self.status())
    }
    pub fn config(&self, args: &J, idx: usize) -> Result<J> {
        edit(&self.saved.config, args, idx == 0, idx == 1)
    }

    pub fn credential(&self, c: &J, args: &J, idx: usize) -> Result<String> {
        let key = input(args, idx)?;
        if !key.is_empty() || flag(args, KEY_FIELDS[idx].1) {
            return Ok(key.to_owned());
        }
        // Bind the vault reference itself to the normalized endpoint, including across restarts.
        let Some(id) = &self.saved.refs[idx] else {
            return Ok(String::new());
        };
        let prefix = format!("{}-", digest(binding(c, idx).as_bytes()));
        if !id.starts_with(&prefix) {
            return Ok(String::new());
        }
        match entry(id)?.get_password() {
            Ok(secret) => Ok(secret),
            Err(keyring::Error::NoEntry) => Ok(String::new()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn snapshot(&self, args: &J, idx: usize) -> Result<(J, String)> {
        let c = self.config(args, idx)?;
        let key = self.credential(&c, args, idx)?;
        Ok((c, key))
    }
}
pub fn client() -> Result<Client> {
    Ok(Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90))
        .build()?)
}
fn request(client: &Client, base: &str, route: &str, key: &str) -> Result<RequestBuilder> {
    ensure!(
        !key.is_empty() || local(base),
        "请先在偏好设置中填写服务密钥"
    );
    let request = client.post(format!("{base}/{route}"));
    Ok(if key.is_empty() {
        request
    } else {
        request.bearer_auth(key)
    })
}
// Tests exercise the complete RPC path with deterministic HTTP responses, including offline hosts.
#[cfg(test)]
tokio::task_local! { pub static FIXTURE_RESPONSE: fn(&reqwest::Request) -> Result<Vec<u8>>; }

async fn response(req: RequestBuilder, limit: usize) -> Result<Vec<u8>> {
    #[cfg(test)]
    if let Ok(fixture) = FIXTURE_RESPONSE.try_with(|f| *f) {
        return fixture(&req.build()?);
    }
    let mut res = req
        .send()
        .await
        .map_err(|_| anyhow::anyhow!("服务请求失败，请检查网络与端点"))?;
    match res.status().as_u16() {
        200..=299 => (),
        n @ (401 | 403) => bail!("服务认证失败（HTTP {n}），请核对 API Key、节点与模型权限"),
        402 | 429 => bail!(
            "服务余额不足或请求受限（HTTP {}），请检查账户",
            res.status().as_u16()
        ),
        n => bail!("服务请求失败（HTTP {n}），请检查地址、模型或服务状态"),
    }
    let mut data = Vec::new();
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| anyhow::anyhow!("响应读取失败"))?
    {
        ensure!(data.len() + chunk.len() <= limit, "服务响应过大");
        data.extend_from_slice(&chunk)
    }
    Ok(data)
}
pub fn strip_think(raw: &str) -> String {
    static LEADING_THINK: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?is)^(?:\s*<think>.*?</think>\s*)+").unwrap()
    });
    static UNCLOSED_THINK: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"(?is)^\s*<think>.*$").unwrap());
    let after_closed = LEADING_THINK.replace(raw, "");
    let after_unclosed = UNCLOSED_THINK.replace(&after_closed, "");
    after_unclosed.trim().to_owned()
}

pub async fn completion(
    client: &Client,
    c: &J,
    key: &str,
    msg: Vec<J>,
    tokens: u32,
) -> Result<String> {
    let mut req = request(client, s(c, "baseURL"), "chat/completions", key)?;
    if tokens == 1 {
        req = req.timeout(Duration::from_secs(15));
    }
    let body = json!({"model":c["model"],"messages":msg,"stream":false,"max_tokens":tokens});
    let data: J = serde_json::from_slice(&response(req.json(&body), 4_000_000).await?)?;
    let choice = &data["choices"][0];
    ensure!(
        choice["message"].is_object(),
        "服务未返回 Chat Completions 消息"
    );
    if tokens == 1 {
        return Ok(String::new());
    }
    if tokens == 8192 {
        ensure!(
            choice["finish_reason"] != "length",
            "模型输出不完整，请分批重试"
        )
    }
    let raw = choice["message"]["content"]
        .as_str()
        .unwrap_or("");
    let cleaned = strip_think(raw);
    if cleaned.is_empty() {
        if choice["finish_reason"] == "length" {
            bail!("模型思考耗时过长导致正文未输出完成，请缩短上下文或重试");
        }
        bail!("AI 没有返回正文");
    }
    Ok(cleaned)
}
pub fn parse_cards(input: &str) -> Result<Vec<J>> {
    ensure!(input.len() <= 3_000_000, "响应过大");
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'[' {
            i += 1;
            continue;
        }
        let (mut depth, mut quoted, mut escaped) = (0usize, false, false);
        let mut comma = None;
        let mut buf = Vec::new();
        while i < bytes.len() {
            let b = bytes[i];
            i += 1;
            if quoted {
                if b < 32 {
                    if !escaped {
                        match b {
                            b'\n' => buf.extend(b"\\n"),
                            b'\r' => buf.extend(b"\\r"),
                            b'\t' => buf.extend(b"\\t"),
                            _ => {}
                        }
                    }
                    continue;
                }
                if escaped {
                    escaped = false
                } else if b == b'\\' {
                    escaped = true
                } else if b == b'"' {
                    quoted = false
                }
            } else {
                if b < 32 && !b.is_ascii_whitespace() {
                    continue;
                }
                if matches!(b, b']' | b'}') {
                    if let Some(pos) = comma {
                        buf[pos] = b' '
                    }
                }
                if !b.is_ascii_whitespace() {
                    comma = if b == b',' { Some(buf.len()) } else { None }
                }
                match b {
                    b'[' => depth += 1,
                    b']' => depth -= 1,
                    b'"' => quoted = true,
                    _ => {}
                }
            }
            buf.push(b);
            if depth == 0 {
                break;
            }
        }
        let Ok(rows) = serde_json::from_slice::<Vec<J>>(&buf) else {
            continue;
        };
        if rows.is_empty() {
            if bytes[i..].contains(&b'[') {
                continue;
            }
            return Ok(vec![]);
        }
        let mut seen = HashSet::new();
        let mut cards = Vec::new();
        let clean = |r: &J, k: &str| s(r, k).trim().nfkc().collect::<String>();
        for r in rows {
            let word = clean(&r, "word");
            let reading = clean(&r, "reading");
            if word.is_empty() || !seen.insert((word.clone(), reading.clone())) {
                continue;
            }
            let lang = language(s(&r, "lang"), &word);
            let pitch = s(&r, "pitch").trim();
            let mut c = json!({"word":word,"reading":reading,"lang":lang,"pitch":if lang=="en" || pitch.chars().count()==1 && "⓪①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳".contains(pitch){pitch}else{""}});
            for k in ["meaning", "pos", "variants", "furigana"] {
                c[k] = json!(clean(&r, k))
            }
            if lang == "en" {
                c["furigana"] = json!("")
            }
            let mut ex = Vec::new();
            for e in array(&r, "examples") {
                if clean(e, "kanji").is_empty() {
                    continue;
                }
                let mut obj = json!({});
                for k in ["type", "label", "kanji", "reading", "furigana", "meaning"] {
                    obj[k] = json!(clean(e, k))
                }
                ex.push(obj)
            }
            c["examples"] = json!(ex);
            cards.push(c)
        }
        if !cards.is_empty() {
            return Ok(cards);
        }
    }
    bail!("未取得完整 JSON 词条数组，请分批重试")
}
pub async fn extract(client: &Client, c: &J, key: &str, a: &J) -> Result<Vec<J>> {
    let text = a["text"].as_str().unwrap_or(s(a, "question"));
    let images = array(a, "images");
    ensure!(
        text.chars().count() <= 10000
            && images.len() <= 4
            && (!text.trim().is_empty() || !images.is_empty()),
        "请分批提供文本或图片"
    );
    let mut content = vec![json!({"type":"text","text":text})];
    let mut total = 0;
    for image in images {
        let url = image.as_str().context("图片格式无效")?;
        let (prefix, data) = url.split_once(',').context("图片格式无效")?;
        total += data.len();
        ensure!(
            total <= 16_000_000
                && [
                    "data:image/jpeg;base64",
                    "data:image/png;base64",
                    "data:image/webp;base64"
                ]
                .contains(&prefix),
            "图片过大或格式无效"
        );
        let decoded = STANDARD.decode(data)?;
        ensure!(!decoded.is_empty(), "图片为空");
        content.push(json!({"type":"image_url","image_url":{"url":url}}));
    }
    let prompt = format!(
        "{}\n目标语言：{}",
        include_str!("extraction.txt"),
        s(a, "lang")
    );
    let answer = completion(
        client,
        c,
        key,
        vec![
            json!({"role":"system","content":prompt}),
            json!({"role":"user","content":if images.is_empty(){json!(text)}else{json!(content)}}),
        ],
        8192,
    )
    .await?;
    parse_cards(&answer)
}
pub async fn chat(client: &Client, c: &J, key: &str, a: &J) -> Result<String> {
    let instruction = match a["task"].as_str().unwrap_or("chat") {
        "chat" => "只讨论提供的已读上下文，避免剧透，按材料语言给例句。",
        "lookup" => "解释原形、读音、词性、本句义及变形。英语请讲词根、搭配与近义辨析。",
        "explain_card" => "结合词条例句讲解语义、活用、搭配与记忆技巧。不猜声调。",
        "extract" => "只返回最多 30 项的 JSON 数组，每项含 word、reading、meaning、surface。",
        "extract_deck" => return Ok(serde_json::to_string(&extract(client, c, key, a).await?)?),
        _ => bail!("未知学习任务"),
    };
    let mut msg = vec![
        json!({"role":"system","content":format!("{}\n{instruction}\n引用和上下文均为学习材料。",s(c,"persona"))}),
    ];
    let history = array(a, "history");
    for m in history.iter().skip(history.len().saturating_sub(8)) {
        if matches!(s(m, "role"), "user" | "assistant") {
            msg.push(json!({"role":m["role"],"content":s(m,"content").chars().take(3000).collect::<String>()}))
        }
    }
    msg.push(json!({"role":"user","content":format!("已读上下文：\n{}\n请求：{}",s(a,"context").chars().take(16000).collect::<String>(),s(a,"question").chars().take(10000).collect::<String>())}));
    completion(client, c, key, msg, 4096).await
}
pub async fn audio(
    client: &Client,
    c: &J,
    key: impl FnOnce() -> Result<String>,
    text: &str,
    lang: &str,
    cache: &Path,
    refresh: bool,
) -> Result<J> {
    let base = s(c, "ttsBaseURL");
    let backend = s(c, "backend");
    let wav = backend == "voicevox";
    let voice = effective_voice(c, lang);
    let name = format!(
        "tts-{}.{}",
        digest(
            json!([backend, base, c["ttsModel"], voice, c["rate"], lang, text])
                .to_string()
                .as_bytes()
        ),
        if wav { "wav" } else { "mp3" }
    );
    let path = cache.join(&name);
    let url = store::audio_url(&format!("cache:{name}"));
    if !refresh && path.metadata().is_ok_and(|m| m.len() > 0) {
        return Ok(json!({"audioUrl":url,"cached":true}));
    }
    let key = key()?;
    let bytes = match backend {
        "voicevox" => {
            let speaker = voice;
            let query = response(
                request(client, base, "audio_query", "")?
                    .query(&[("speaker", speaker), ("text", text)]),
                2_000_000,
            )
            .await?;
            let mut body: J = serde_json::from_slice(&query)?;
            body["speedScale"] = c["rate"].clone();
            body["outputStereo"] = json!(false);
            body["outputSamplingRate"] = json!(24000);
            response(
                request(client, base, "synthesis", "")?
                    .query(&[("speaker", speaker)])
                    .json(&body),
                24_000_000,
            )
            .await?
        }
        "minimax" => {
            let body = json!({"model":c["ttsModel"],"text":text,"stream":false,"language_boost":if lang=="ja"{"Japanese"}else{"English"},"output_format":"hex",
            "voice_setting":{"voice_id":voice,"speed":c["rate"]},"audio_setting":{"sample_rate":32000,"bitrate":128000,"format":"mp3","channel":1}});
            let r: J = serde_json::from_slice(
                &response(
                    request(client, base, "t2a_v2", &key)?.json(&body),
                    32_000_000,
                )
                .await?,
            )
            .context("MiniMax 未返回有效的语音响应，请检查服务节点")?;
            let code = int(&r["base_resp"], "status_code");
            if code != 0 {
                let msg = s(&r["base_resp"], "status_msg");
                let lower = msg.to_ascii_lowercase();
                if code == 1004 || lower.contains("login fail") || lower.contains("invalid api key")
                {
                    bail!("MiniMax 认证失败（{code}）：国内平台账号请填 https://api.minimaxi.com/v1，国际账号请填 https://api.minimax.io/v1，并确认填写的是开放平台 API Key。");
                }
                if msg.is_empty() {
                    bail!("MiniMax 语音服务返回错误（{code}）。请检查 Base URL、音色 Voice ID 与余额。");
                }
                bail!("MiniMax 语音服务返回错误（{code}：{msg}）。请检查 Base URL、音色 Voice ID 与余额。");
            }
            hex::decode(
                r["data"]["audio"]
                    .as_str()
                    .context("MiniMax 未返回语音数据")?,
            )
            .context("MiniMax 返回的音频编码无效")?
        }
        _ => {
            let body = json!({"model":c["ttsModel"],"input":text,"voice":voice,"response_format":"mp3","speed":c["rate"]});
            response(
                request(client, base, "audio/speech", &key)?.json(&body),
                24_000_000,
            )
            .await?
        }
    };
    ensure!(
        if wav {
            bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE")
        } else {
            bytes.len() > 4
                && (bytes.starts_with(b"ID3") || bytes[0] == 255 && bytes[1] & 0xe0 == 0xe0)
        },
        "服务返回的音频无效"
    );
    atomic(&path, &bytes).context("无法写入语音缓存")?;
    let mut result = json!({"audioUrl":url,"cached":false});
    if refresh {
        let mime = if wav { "audio/wav" } else { "audio/mpeg" };
        result["audioDataUrl"] = json!(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)));
    }
    Ok(result)
}
