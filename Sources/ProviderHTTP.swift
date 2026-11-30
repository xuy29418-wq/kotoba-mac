import Foundation

// Even same-origin redirects can cross a tenant's base path. Require the final API URL.
final class ProviderHTTPDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
                          ? .performDefaultHandling : .rejectProtectionSpace, nil)
    }
}

final class ProviderHTTP {
    private let session: URLSession?
    private let mockResponse: (URLRequest) throws -> Data
    let isolated: Bool

    init(isolated: Bool, mockResponse: @escaping (URLRequest) throws -> Data = ProviderFixtures.response) {
        self.mockResponse = mockResponse
        self.isolated = isolated
        if isolated { session = nil; return }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForResource = 120
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config, delegate: ProviderHTTPDelegate(), delegateQueue: nil)
    }

    deinit { session?.invalidateAndCancel() }

    func post(_ base: String, route: String, key: String, body: Row? = nil, query: [URLQueryItem] = [],
              timeout: TimeInterval = 60) async throws -> Data {
        let normalized = try ProviderEndpoint.base(base)
        guard var c = URLComponents(string: normalized + "/" + route) else { throw fail("服务地址无效。") }
        if !query.isEmpty { c.queryItems = query }
        guard let url = c.url else { throw fail("服务地址无效。") }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = timeout
        if let body {
            req.httpBody = try jsonData(body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if !key.isEmpty { req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization") }
        guard let session else { return try mockResponse(req) }
        do {
            let (bytes, response) = try await session.bytes(for: req)
            guard let http = response as? HTTPURLResponse else { throw fail("服务没有返回 HTTP 响应。") }
            try Self.check(http.statusCode)
            let limit = route == "chat/completions" ? 4_000_000 : 32_000_000
            guard http.expectedContentLength <= limit else { throw fail("服务返回的数据过大。") }
            var data = Data()
            if http.expectedContentLength > 0 { data.reserveCapacity(Int(http.expectedContentLength)) }
            for try await byte in bytes {
                guard data.count < limit else { throw fail("服务返回的数据过大。") }
                data.append(byte)
            }
            return data
        } catch let error as URLError {
            if error.code == .cancelled { throw CancellationError() }
            throw fail(error.code == .timedOut ? "连接超时，请检查端点或稍后重试。" : "无法连接服务，请检查网络、证书和 Base URL。")
        }
    }

    static func check(_ code: Int) throws {
        switch code {
        case 200..<300: return
        case 300..<400: throw fail("服务返回重定向（HTTP \(code)）。请直接填写最终 Base URL。")
        case 401, 403: throw fail("密钥或模型访问权限有误（HTTP \(code)）。")
        case 404: throw fail("找不到接口或模型（HTTP 404），请检查 Base URL 和模型名。")
        case 429: throw fail("请求限流或余额不足（HTTP 429），请检查账户后重试。")
        default: throw fail("服务请求失败（HTTP \(code)），请检查模型、参数或服务状态。")
        }
    }

    static func object(_ data: Data) throws -> Row {
        guard let row = (try? JSONSerialization.jsonObject(with: data)) as? Row else {
            throw fail("服务没有返回有效的 JSON 响应。")
        }
        return row
    }
}
