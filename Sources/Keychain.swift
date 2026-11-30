import Foundation
import Security

/// Only Providers' serialized settings store owns this object. QA never constructs it with system access.
final class ProviderKeychain {
    private let isolated: Bool
    private var memory: [String: String] = [:]
    private let service = "org.kotoba-mac.byok.v1"

    init(isolated: Bool) { self.isolated = isolated }

    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false]
    }

    private func check(_ code: OSStatus) throws {
        if code != errSecSuccess { throw fail("钥匙串操作失败（\(code)）。请检查登录钥匙串是否已解锁。") }
    }

    func contains(_ account: String) -> Bool {
        if isolated { return memory[account] != nil }
        return SecItemCopyMatching(query(account) as CFDictionary, nil) == errSecSuccess
    }

    func read(_ account: String) throws -> String? {
        if isolated { return memory[account] }
        var q = query(account)
        q[kSecReturnData as String] = true
        var match: CFTypeRef?
        let code = SecItemCopyMatching(q as CFDictionary, &match)
        if code == errSecItemNotFound { return nil }
        try check(code)
        guard let data = match as? Data, let key = String(data: data, encoding: .utf8) else {
            throw fail("钥匙串条目无法读取，请重新输入密钥。")
        }
        return key
    }

    func write(_ value: String, account: String) throws {
        if isolated { memory[account] = value; return }
        let q = query(account)
        let values = [kSecValueData as String: Data(value.utf8)]
        var item = q.merging(values) { _, new in new }
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let code = SecItemAdd(item as CFDictionary, nil)
        if code == errSecDuplicateItem {
            try check(SecItemUpdate(q as CFDictionary, values as CFDictionary))
        } else {
            try check(code)
        }
    }

    func delete(_ account: String) throws {
        if isolated { memory.removeValue(forKey: account); return }
        let code = SecItemDelete(query(account) as CFDictionary)
        if code != errSecItemNotFound { try check(code) }
    }
}
