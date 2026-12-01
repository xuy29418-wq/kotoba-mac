import Foundation
import WebKit
import UniformTypeIdentifiers

final class Assets: NSObject, WKURLSchemeHandler {
    let root: URL, cache: URL
    let originals: URL?
    let media: URL?
    init(_ root: URL, cache: URL, media: URL? = nil, originals: URL? = nil) {
        self.root = root
        self.cache = cache
        self.originals = originals
        self.media = media
    }
    func resource(_ url: URL) throws -> (URL, String) {
        guard url.scheme == "kotoba", let host = url.host,
            let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath
                .removingPercentEncoding,
            !path.contains("\0")
        else { throw fail("无效资源地址") }
        let parent: URL
        let relative: String
        let mime: String
        let name = String(path.drop(while: { $0 == "/" }))
        switch host {
        case "app":
            parent = root
            relative = name.isEmpty ? "index.html" : name
            let types = [
                "html": "text/html", "js": "text/javascript", "mjs": "text/javascript", "css": "text/css",
                "svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
                "woff2": "font/woff2", "json": "application/json",
            ]
            mime = types[(relative as NSString).pathExtension.lowercased()] ?? "application/octet-stream"
        case "originals":
            guard let originals, path == "/" + name, safeFilename(name) else { throw fail("无效原文件名称") }
            parent = originals
            relative = name
            mime = UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        case "media", "cache":
            guard path == "/" + name, safeFilename(name) else { throw fail("无效音频名称") }
            if host == "cache" {
                parent = cache
                relative = name
            } else if host == "media", name.hasPrefix("profile:") {
                let parts = name.split(separator:":",maxSplits:2).map(String.init)
                guard parts.count == 3, safeFilename(parts[2]), media == nil,
                      let profile = AnkiImporter.profiles.first(where: { digest($0.lastPathComponent) == parts[1] })
                else { throw fail("找不到 Anki 音频来源") }
                parent = profile.appendingPathComponent("collection.media")
                relative = parts[2]
            } else {
                let dirs = media.map { [$0] } ?? AnkiImporter.profiles.map { $0.appendingPathComponent("collection.media") }
                guard let dir = dirs.first(where: { FileManager.default.fileExists(atPath:$0.appendingPathComponent(name).path) }) else { throw fail("找不到音频文件") }
                parent = dir
                relative = name
            }
            let types = ["wav": "audio/wav", "ogg": "audio/ogg", "m4a": "audio/mp4", "mp3": "audio/mpeg",
                         "aac": "audio/aac", "flac": "audio/flac", "opus": "audio/ogg", "webm": "audio/webm"]
            mime = types[(relative as NSString).pathExtension.lowercased()] ?? "audio/mpeg"
        default: throw fail("未知资源地址")
        }
        let file = parent.appendingPathComponent(relative).standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(parent.standardizedFileURL.resolvingSymlinksInPath().path + "/") else {
            throw fail("资源超出目录")
        }
        return (file, mime)
    }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        do {
            guard let url = task.request.url else { throw fail("无效资源地址") }
            let (file, mime) = try resource(url)
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            let headers = [
                "Content-Type": mime + (mime.hasPrefix("text/") ? "; charset=utf-8" : ""),
                "Content-Length": String(data.count), "Accept-Ranges": "none",
            ]
            task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
            task.didReceive(data)
            task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
