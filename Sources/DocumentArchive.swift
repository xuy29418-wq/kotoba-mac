import Foundation
#if os(iOS)
import Compression
import zlib
#endif

/// Each import opens the central directory once, then reads only the members it needs.
struct DocumentArchive {
    let names: Set<String>
    #if os(macOS)
    private let url: URL
    #else
    private let zip: PhoneZIP
    #endif

    init(_ url: URL) throws {
        #if os(macOS)
        self.url = url
        let data = try Self.process("/usr/bin/unzip", ["-Z1", url.path], limit: 2_000_000)
        let entries = String(decoding: data, as: UTF8.self).split(separator: "\n").map(String.init)
        #else
        zip = try PhoneZIP(url)
        let entries = Array(zip.members.keys)
        #endif
        guard entries.count < 10000, entries.allSatisfy({ path in
            !path.hasPrefix("/") && !path.split(separator: "/").contains("..")
                && path.rangeOfCharacter(from: CharacterSet(charactersIn: "*?[]\\\0")) == nil
        }) else { throw fail("压缩文件包含过多条目或不安全的路径。") }
        names = Set(entries)
    }

    func read(_ name: String, limit: Int = 16_000_000) throws -> Data {
        guard names.contains(name) else { throw fail("文档缺少所需内容：" + name) }
        #if os(macOS)
        return try Self.process("/usr/bin/unzip", ["-p", url.path, name], limit: limit)
        #else
        return try zip.read(name, limit: limit)
        #endif
    }

    #if os(macOS)
    private static func process(_ executable: String, _ arguments: [String], limit: Int = 16_000_000) throws -> Data {
        let p = Process()
        let out = Pipe()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        try p.run()
        var data = Data()
        while true {
            let chunk = out.fileHandleForReading.readData(ofLength: 65536)
            if chunk.isEmpty { break }
            data.append(chunk)
            if data.count > limit {
                p.terminate()
                throw fail("解压后的内容超过安全读取上限。")
            }
        }
        p.waitUntilExit()
        guard p.terminationStatus == 0 else { throw fail("无法读取压缩文件；它可能已损坏、加密或不受支持。") }
        return data
    }
    #endif
}

#if os(iOS)
/// Read-only ZIP32 directory for local textbook and Anki packages. No members are extracted by path.
private struct PhoneZIP {
    struct Member {
        let offset, method, compressed, size: Int
        let checksum: UInt32
    }

    private let bytes: Data
    private let directoryOffset: Int
    let members: [String: Member]

    init(_ url: URL) throws {
        let bytes = try Data(contentsOf: url, options: .mappedIfSafe)
        let invalid = fail("ZIP 目录损坏，或使用了暂不支持的分卷、加密或 ZIP64 格式。")
        guard bytes.count >= 22, bytes.count <= 300_000_000 else { throw invalid }
        // An EOCD can be followed by up to 65535 bytes of comment.
        let end = stride(from: bytes.count - 22, through: max(0, bytes.count - 65557), by: -1).first {
            bytes.uint32($0) == 0x06054b50 && $0 + 22 + bytes.uint16($0 + 20) == bytes.count
        }
        guard let end, bytes.uint32(end + 4) == 0 else { throw invalid }
        let count = bytes.uint16(end + 10)
        let start = bytes.uint32(end + 16)
        guard count < 10000, bytes.uint16(end + 8) == count,
              start + bytes.uint32(end + 12) == end else { throw invalid }
        var index = [String: Member]()
        var cursor = start
        for _ in 0..<count {
            guard cursor + 46 <= end, bytes.uint32(cursor) == 0x02014b50,
                  bytes.uint16(cursor + 8) & 1 == 0, bytes.uint16(cursor + 34) == 0 else { throw invalid }
            let nameStart = cursor + 46
            let nameEnd = nameStart + bytes.uint16(cursor + 28)
            let next = nameEnd + bytes.uint16(cursor + 30) + bytes.uint16(cursor + 32)
            guard next <= end, let name = String(data: bytes[nameStart..<nameEnd], encoding: .utf8),
                  !name.isEmpty, index[name] == nil else { throw invalid }
            index[name] = Member(offset: bytes.uint32(cursor + 42), method: bytes.uint16(cursor + 10),
                                 compressed: bytes.uint32(cursor + 20), size: bytes.uint32(cursor + 24),
                                 checksum: UInt32(bytes.uint32(cursor + 16)))
            cursor = next
        }
        guard cursor == end else { throw invalid }
        self.bytes = bytes
        directoryOffset = start
        members = index
    }

    func read(_ name: String, limit: Int) throws -> Data {
        let invalid = fail("ZIP 条目损坏、超过读取上限或压缩方式不受支持。")
        guard let m = members[name], m.size <= limit, m.offset + 30 <= directoryOffset,
              bytes.uint32(m.offset) == 0x04034b50, bytes.uint16(m.offset + 6) & 1 == 0,
              bytes.uint16(m.offset + 8) == m.method else { throw invalid }
        let nameStart = m.offset + 30
        let nameEnd = nameStart + bytes.uint16(m.offset + 26)
        let start = nameEnd + bytes.uint16(m.offset + 28)
        guard start + m.compressed <= directoryOffset,
              bytes[nameStart..<nameEnd].elementsEqual(name.utf8) else { throw invalid }
        let data: Data
        switch m.method {
        case 0:
            guard m.compressed == m.size else { throw invalid }
            data = bytes.subdata(in: start..<start + m.size)
        case 8:
            var output = Data(count: m.size + 1)
            let written = bytes.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
                output.withUnsafeMutableBytes { (dest: UnsafeMutableRawBufferPointer) in
                    compression_decode_buffer(dest.bindMemory(to: UInt8.self).baseAddress!, dest.count,
                                              source.bindMemory(to: UInt8.self).baseAddress! + start,
                                              m.compressed, nil, COMPRESSION_ZLIB)
                }
            }
            guard written == m.size else { throw invalid }
            output.count = written
            data = output
        default: throw invalid
        }
        let checksum = data.withUnsafeBytes { crc32(0, $0.bindMemory(to: UInt8.self).baseAddress, UInt32($0.count)) }
        guard checksum == m.checksum else { throw invalid }
        return data
    }
}

private extension Data {
    func uint16(_ offset: Int) -> Int { Int(self[offset]) | Int(self[offset + 1]) << 8 }
    func uint32(_ offset: Int) -> Int { uint16(offset) | uint16(offset + 2) << 16 }
}
#endif
