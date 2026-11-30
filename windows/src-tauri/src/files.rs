use crate::{
    anki::read_limit,
    store::{chapter, vocabulary},
    *,
};
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
use zip::ZipArchive;

pub const STRUCTURED: &[&str] = &["csv", "tsv", "apkg", "json"];
pub const MATERIALS: &[&str] = &[
    "txt", "md", "markdown", "epub", "docx", "pdf", "jpg", "jpeg", "png", "tiff", "heic", "webp",
];
fn image_ext(ext: &str) -> bool {
    matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "heic" | "tiff")
}
fn xml_member(zip: &mut ZipArchive<fs::File>, name: &str) -> Result<String> {
    let member = zip.by_name(name)?;
    ensure!(member.size() <= 16_000_000, "文档部分过大");
    Ok(String::from_utf8(read_limit(member, 16_000_000)?)?)
}
fn xml_body(xml: &str) -> Result<(String, String)> {
    let doc = roxmltree::Document::parse(xml)?;
    let title = doc
        .descendants()
        .find(|n| n.tag_name().name() == "title")
        .and_then(|n| n.text())
        .unwrap_or("")
        .to_owned();
    let mut text = String::new();
    fn visit(n: roxmltree::Node, body: &mut String) {
        let name = n.tag_name().name();
        if matches!(name, "head" | "script" | "style" | "rp") {
            return;
        }
        if n.is_text() {
            body.push_str(n.text().unwrap_or(""));
            return;
        }
        if name == "rt" {
            body.push('[')
        }
        for child in n.children() {
            visit(child, body)
        }
        if name == "rt" {
            body.push(']')
        }
        if matches!(name, "p" | "div" | "br" | "h1" | "h2" | "li") {
            body.push('\n')
        }
    }
    visit(doc.root(), &mut text);
    Ok((title, text))
}
fn document(path: &Path, ext: &str, title: &str) -> Result<Vec<J>> {
    let mut zip = ZipArchive::new(fs::File::open(path)?)?;
    ensure!(
        zip.len() <= 50000
            && zip.file_names().all(|n| !n.starts_with('/')
                && !n.contains('\\')
                && !n.split('/').any(|p| p == "..")),
        "归档路径无效"
    );
    if ext == "docx" {
        return Ok(vec![chapter(
            title,
            &xml_body(&xml_member(&mut zip, "word/document.xml")?)?.1,
        )]);
    }
    ensure!(
        zip.index_for_name("META-INF/encryption.xml").is_none(),
        "无法读取加密 EPUB"
    );
    let container = xml_member(&mut zip, "META-INF/container.xml")?;
    let root = roxmltree::Document::parse(&container)?;
    let opf = root
        .descendants()
        .find(|n| n.tag_name().name() == "rootfile")
        .and_then(|n| n.attribute("full-path"))
        .context("缺少 EPUB 目录")?;
    let source = xml_member(&mut zip, opf)?;
    let doc = roxmltree::Document::parse(&source)?;
    let manifest: HashMap<_, _> = doc
        .descendants()
        .filter(|n| n.tag_name().name() == "item")
        .filter_map(|n| Some((n.attribute("id")?, n.attribute("href")?)))
        .collect();
    let mut chapters = Vec::new();
    let mut total = 0;
    for n in doc
        .descendants()
        .filter(|n| n.tag_name().name() == "itemref" && n.attribute("linear") != Some("no"))
    {
        let href = manifest
            .get(n.attribute("idref").unwrap_or(""))
            .context("缺少 EPUB 章节")?
            .split('#')
            .next()
            .unwrap_or("");
        let mut parts: Vec<_> = opf.split('/').collect();
        parts.pop();
        let href = urlencoding::decode(href)?;
        for part in href.split('/') {
            match part {
                ".." => {
                    ensure!(parts.pop().is_some(), "无效 EPUB 路径");
                }
                "." | "" => {}
                s => parts.push(s),
            }
        }
        let xml = xml_member(&mut zip, &parts.join("/"))?;
        let (name, text) = xml_body(&xml)?;
        total += text.len();
        ensure!(total < 12_000_000 && chapters.len() < 1000, "请分卷导入");
        let fallback = format!("第 {} 节", chapters.len() + 1);
        if !text.trim().is_empty() {
            chapters.push(chapter(
                if name.is_empty() { &fallback } else { &name },
                &text,
            ))
        }
    }
    Ok(chapters)
}
pub fn read_book(path: &Path) -> Result<J> {
    ensure!(path.metadata()?.len() < 100_000_000, "单个文件暂限 100 MB");
    let ext = extension(path);
    let name = path.file_stem().unwrap_or_default().to_string_lossy();
    let mut used_ocr = false;
    let mut chapters = match ext.as_str() {
        "epub" | "docx" => document(path, &ext, &name)?,
        "pdf" => {
            let pages = pdf_extract::extract_text_by_pages(path)
                .map_err(|_| anyhow::anyhow!("无法读取 PDF"))?;
            ensure!(pages.len() <= 500, "请将 PDF 分卷导入");
            let mut list = Vec::new();
            for (i, mut page) in pages.into_iter().enumerate() {
                if page.trim().is_empty() {
                    page = native::image(path, false, Some(i))?;
                    used_ocr = true
                }
                let mut c = chapter(&format!("第 {} 页", i + 1), &page);
                c["page"] = json!(i + 1);
                list.push(c)
            }
            list
        }
        ext if image_ext(ext) => {
            used_ocr = true;
            vec![chapter(&name, &native::image(path, false, None)?)]
        }
        "md" | "markdown" | "txt" => {
            let bytes = fs::read(path)?;
            let (enc, skip) = encoding_rs::Encoding::for_bom(&bytes).unwrap_or((
                if std::str::from_utf8(&bytes).is_ok() {
                    encoding_rs::UTF_8
                } else {
                    encoding_rs::SHIFT_JIS
                },
                0,
            ));
            let (txt, errors) = enc.decode_without_bom_handling(&bytes[skip..]);
            ensure!(!errors, "文本编码无效，请转换为 UTF-8");
            let mut list = Vec::new();
            let mut title = name.to_string();
            let mut body = String::new();
            for line in txt.lines() {
                if let Some(h) = line.strip_prefix("# ").or_else(|| line.strip_prefix("## ")) {
                    if !body.trim().is_empty() {
                        list.push(chapter(&title, &body))
                    }
                    body.clear();
                    title = h.trim().to_string()
                } else {
                    body.push_str(line);
                    body.push('\n')
                }
            }
            if !body.trim().is_empty() {
                list.push(chapter(&title, &body))
            }
            list
        }
        _ => bail!("不支持此文件格式"),
    };
    chapters.retain(|c| !array(c, "paragraphs").is_empty());
    ensure!(!chapters.is_empty(), "没有找到可阅读的文字");
    ensure!(
        serde_json::to_vec(&chapters)?.len() < 12_000_000,
        "正文过大，请分卷导入"
    );
    Ok(
        json!({"title":name,"filename":file_name(path),"format":ext,"chapters":chapters,"ocr":used_ocr}),
    )
}
pub fn deck_file(path: &Path, vision: bool, stage: &Path) -> Result<J> {
    ensure!(path.metadata()?.len() <= 300_000_000, "文件过大");
    let ext = extension(path);
    let mut out = json!({"name":path.file_stem().unwrap_or_default().to_string_lossy()});
    match ext.as_str() {
        "csv" | "tsv" => {
            let mut reader = csv::ReaderBuilder::new()
                .delimiter(if ext == "csv" { b',' } else { b'\t' })
                .has_headers(false)
                .flexible(true)
                .from_path(path)?;
            let mut rows = Vec::new();
            for record in reader.records() {
                let r = record?;
                if r.iter().any(|v| !v.is_empty()) {
                    rows.push(r.iter().map(str::to_string).collect::<Vec<_>>())
                }
            }
            out["rows"] = json!(rows)
        }
        "apkg" => out["cards"] = json!(anki::apkg(path, stage)?),
        "json" => {
            let pack: J = serde_json::from_reader(fs::File::open(path)?)?;
            let items = pack
                .as_array()
                .or_else(|| pack.get("cards")?.as_array())
                .context("缺少 cards 词条数组")?;
            if let Some(decks) = pack.get("decks").and_then(J::as_array) {
                let mut groups = HashMap::<&str, Vec<J>>::new();
                for c in items {
                    groups
                        .entry(s(c, "deck_id"))
                        .or_default()
                        .push(vocabulary(c)?)
                }
                out["books"]=json!(decks.iter().map(|d|json!({"name":d["title"],"deck":{"lang":d["lang"],"groupName":d["group_name"]},"cards":groups.remove(s(d,"id")).unwrap_or_default()})).collect::<Vec<_>>())
            } else {
                out["cards"] = json!(items.iter().map(vocabulary).collect::<Result<Vec<_>>>()?);
                if let Some(deck) = pack.get("deck") {
                    out["deck"] = deck.clone();
                    out["name"] = deck["title"].clone();
                }
            }
        }
        e if vision && image_ext(e) => out["image"] = json!(native::image(path, true, None)?),
        _ => {
            let book = read_book(path)?;
            out["pages"] = json!(array(&book, "chapters")
                .iter()
                .map(|c| array(c, "paragraphs")
                    .iter()
                    .filter_map(J::as_str)
                    .collect::<Vec<_>>()
                    .join("\n"))
                .collect::<Vec<_>>())
        }
    }
    Ok(out)
}
pub fn dropped(a: &J, stage: &Path) -> Result<J> {
    let name = s(a, "name");
    ensure!(
        safe_name(name) && s(a, "bytes").len() <= 135_000_000,
        "无效的文件名或大小"
    );
    let tmp = tempfile::tempdir_in(stage)?;
    let path = tmp.path().join(name);
    fs::write(&path, STANDARD.decode(s(a, "bytes"))?)?;
    Ok(json!({"files":[deck_file(&path,flag(a,"vision"),stage)?]}))
}
pub fn pick_deck(a: &J, stage: &Path) -> Result<J> {
    let structured = flag(a, "structured");
    let dlg = rfd::FileDialog::new()
        .add_filter("Kotoba", if structured { STRUCTURED } else { MATERIALS });
    let paths = if structured {
        dlg.pick_file().into_iter().collect()
    } else {
        dlg.pick_files().unwrap_or_default()
    };
    Ok(
        json!({"files":paths.iter().map(|p|deck_file(p,flag(a,"vision"),stage)).collect::<Result<Vec<_>>>()?}),
    )
}
fn collect(root: &Path, list: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(root)? {
        let e = entry?;
        let ty = e.file_type()?;
        if file_name(&e.path()).starts_with('.') || ty.is_symlink() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if e.metadata()?.file_attributes() & 0x400 != 0 {
                continue;
            }
        }
        if ty.is_dir() {
            collect(&e.path(), list)?
        } else if ty.is_file() && MATERIALS.contains(&extension(&e.path()).as_str()) {
            list.push(e.path());
            ensure!(list.len() <= 300, "目录暂限 300 个文件")
        }
    }
    Ok(())
}
pub fn pick_books(folder: bool) -> Result<Vec<PathBuf>> {
    let dialog = rfd::FileDialog::new();
    if !folder {
        return Ok(dialog
            .add_filter("Kotoba", MATERIALS)
            .pick_files()
            .unwrap_or_default());
    }
    let mut list = Vec::new();
    if let Some(dir) = dialog.pick_folder() {
        collect(&dir, &mut list)?;
    }
    list.sort();
    Ok(list)
}
