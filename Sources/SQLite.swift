import CryptoKit
import Foundation
import SQLite3

typealias Row = [String: Any]
func fail(_ message: String) -> NSError {
    NSError(domain: "Kotoba", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}
func epoch() -> Int64 { Int64(Date().timeIntervalSince1970) }
func digest(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}
func jsonData(_ value: Any) throws -> Data {
    try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
}
func jsonString(_ value: Any) throws -> String { String(decoding: try jsonData(value), as: UTF8.self) }
func decoded<T>(_ text: String, as: T.Type) throws -> T {
    guard let object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? T else {
        throw fail("数据库 JSON 类型不正确")
    }
    return object
}
extension Dictionary where Key == String, Value == Any {
    func str(_ key: String) -> String { self[key] as? String ?? "" }
    func int(_ key: String) -> Int { (self[key] as? NSNumber)?.intValue ?? 0 }
    func double(_ key: String) -> Double { (self[key] as? NSNumber)?.doubleValue ?? 0 }
    func flag(_ key: String) -> Bool { (self[key] as? NSNumber)?.boolValue ?? false }
}

private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
final class SQL {
    let db: OpaquePointer
    init(path: String, readOnly: Bool = false) throws {
        var handle: OpaquePointer?
        let flags = readOnly ? SQLITE_OPEN_READONLY : SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE
        guard sqlite3_open_v2(path, &handle, flags, nil) == SQLITE_OK, let handle else {
            sqlite3_close(handle)
            throw fail("无法打开数据库")
        }
        db = handle
        sqlite3_busy_timeout(db, 5000)
    }
    deinit { sqlite3_close_v2(db) }
    var error: NSError { fail(String(cString: sqlite3_errmsg(db))) }
    func script(_ sql: String) throws {
        guard sqlite3_exec(db, sql, nil, nil, nil) == SQLITE_OK else { throw error }
    }
    func transaction<T>(_ body: () throws -> T) throws -> T {
        try script("BEGIN IMMEDIATE")
        do {
            let result = try body()
            try script("COMMIT")
            return result
        } catch {
            try? script("ROLLBACK")
            throw error
        }
    }
    func statement(_ sql: String) throws -> Statement { try Statement(self, sql) }
    func execute(_ sql: String, _ args: [Any] = []) throws { try statement(sql).run(args) }
    func rows(_ sql: String, _ args: [Any] = []) throws -> [Row] {
        let stmt = try statement(sql)
        try stmt.bind(args)
        let names = (0..<sqlite3_column_count(stmt.ptr)).map { String(cString: sqlite3_column_name(stmt.ptr, $0)) }
        var result = [Row]()
        while try stmt.next() {
            var row = Row(minimumCapacity: names.count)
            for (i, key) in names.enumerated() {
                let col = Int32(i)
                switch sqlite3_column_type(stmt.ptr, col) {
                case SQLITE_INTEGER: row[key] = sqlite3_column_int64(stmt.ptr, col)
                case SQLITE_FLOAT: row[key] = sqlite3_column_double(stmt.ptr, col)
                case SQLITE_TEXT: row[key] = stmt.text(col)
                default: row[key] = NSNull()
                }
            }
            result.append(row)
        }
        return result
    }
    func count(_ sql: String, _ args: [Any] = []) throws -> Int {
        let stmt = try statement(sql)
        try stmt.bind(args)
        return try stmt.next() ? Int(sqlite3_column_int64(stmt.ptr, 0)) : 0
    }
}
final class Statement {
    private let owner: SQL
    let ptr: OpaquePointer
    init(_ owner: SQL, _ query: String) throws {
        self.owner = owner
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(owner.db, query, -1, &stmt, nil) == SQLITE_OK, let stmt else { throw owner.error }
        ptr = stmt
    }
    deinit { sqlite3_finalize(ptr) }
    func text(_ column: Int32) -> String {
        guard let bytes = sqlite3_column_text(ptr, column) else { return "" }
        return String(
            decoding: UnsafeBufferPointer(start: bytes, count: Int(sqlite3_column_bytes(ptr, column))), as: UTF8.self)
    }
    func bind(_ args: [Any]) throws {
        sqlite3_reset(ptr)
        guard args.count == sqlite3_bind_parameter_count(ptr) else { throw fail("SQL 参数数量不正确") }
        for (offset, value) in args.enumerated() {
            let i = Int32(offset + 1)
            let code: Int32
            switch value {
            case let s as String:
                let size = Int32(s.utf8.count)
                code = s.withCString {
                    sqlite3_bind_text(ptr, i, $0, size, transient)
                }
            case let n as Int64: code = sqlite3_bind_int64(ptr, i, n)
            case let n as Int: code = sqlite3_bind_int64(ptr, i, Int64(n))
            case let n as Double: code = sqlite3_bind_double(ptr, i, n)
            case let b as Bool: code = sqlite3_bind_int(ptr, i, b ? 1 : 0)
            case is NSNull: code = sqlite3_bind_null(ptr, i)
            default: throw fail("SQL 参数类型不正确")
            }
            guard code == SQLITE_OK else { throw owner.error }
        }
    }
    func next() throws -> Bool {
        switch sqlite3_step(ptr) {
        case SQLITE_DONE: return false
        case SQLITE_ROW: return true
        default: throw owner.error
        }
    }
    func run(_ args: [Any]) throws {
        try bind(args)
        _ = try next()
    }
}
