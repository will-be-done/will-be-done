import Foundation
import SQLite3

/// SQLite files the web app opens through the bridge instead of IndexedDB. One serial queue
/// per connection; calls cross the bridge as JSON strings, which WebKit passes far faster
/// than nested arrays.
final class NativeSQLite {
    let directory: URL
    private var connections: [Int: Connection] = [:]
    private var nextHandle = 1
    private let lock = NSLock()

    init(server: Server) {
        directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("sqlite", isDirectory: true)
            .appendingPathComponent(server.key, isDirectory: true)
    }

    deinit { closeAll() }

    static func isSafeName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 200 && !name.hasPrefix(".")
            && name.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_.:".contains($0)) }
    }

    func open(name: String) throws -> Int {
        guard NativeSQLite.isSafeName(name) else { throw SQLiteError.message("Invalid database name") }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name.replacingOccurrences(of: ":", with: "_") + ".sqlite")
        let connection = try Connection(path: file.path)
        return lock.withLock {
            let handle = nextHandle
            nextHandle += 1
            connections[handle] = connection
            return handle
        }
    }

    /// Closes every connection of the page that is going away, rolling back what it left open.
    func closeAll() {
        let closing = lock.withLock {
            defer { connections.removeAll() }
            return Array(connections.values)
        }
        for connection in closing { connection.close() }
    }

    /// Runs `{"sql", "params"}` and answers with the rows as a JSON array.
    func run(handle: Int, request: String, reply: @escaping (Result<NSString, Error>) -> Void) {
        guard let connection = lock.withLock({ connections[handle] }) else {
            reply(.failure(SQLiteError.message("Database is closed")))
            return
        }
        connection.queue.async {
            reply(Result { try connection.run(request) })
        }
    }
}

enum SQLiteError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        if case let .message(text) = self { return text }
        return nil
    }
}

private let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

final class Connection {
    let queue = DispatchQueue(label: "native-sqlite")
    private var db: OpaquePointer?
    private var statements: [String: OpaquePointer] = [:]

    init(path: String) throws {
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOMUTEX
        guard sqlite3_open_v2(path, &db, flags, nil) == SQLITE_OK else {
            let message = db.map { String(cString: sqlite3_errmsg($0)) } ?? "Cannot open database"
            sqlite3_close(db)
            throw SQLiteError.message(message)
        }
        // The page's SQL must not reach another server's files.
        sqlite3_set_authorizer(db, { _, action, _, _, _, _ in
            action == SQLITE_ATTACH || action == SQLITE_DETACH ? SQLITE_DENY : SQLITE_OK
        }, nil)
        // WAL with NORMAL survives an app crash; a power loss can drop the last commits,
        // which sync treats like a client restored from a backup.
        for pragma in [
            "PRAGMA journal_mode=WAL", "PRAGMA synchronous=NORMAL", "PRAGMA cache_size=-16000", "PRAGMA busy_timeout=5000",
        ] {
            sqlite3_exec(db, pragma, nil, nil, nil)
        }
    }

    func close() {
        queue.sync {
            guard let db else { return }
            if sqlite3_get_autocommit(db) == 0 { sqlite3_exec(db, "ROLLBACK", nil, nil, nil) }
            for statement in statements.values { sqlite3_finalize(statement) }
            statements.removeAll()
            sqlite3_close_v2(db)
            self.db = nil
        }
    }

    /// Answers with the rows as JSON written straight from the statement, with `json` columns
    /// embedded as is. Returns an NSString: WebKit copies a Swift String that is not already a
    /// Foundation string through a slow bridge (5x slower for 2 MB in a probe).
    func run(_ request: String) throws -> NSString {
        guard let db else { throw SQLiteError.message("Database is closed") }
        guard let object = try JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any],
              let sql = object["sql"] as? String
        else { throw SQLiteError.message("Invalid request") }
        let params = object["params"] as? [Any] ?? []
        let json = Set((object["json"] as? [Int] ?? []).map(Int32.init))
        for statement in object["before"] as? [String] ?? [] {
            guard sqlite3_exec(db, statement, nil, nil, nil) == SQLITE_OK else {
                throw SQLiteError.message(String(cString: sqlite3_errmsg(db)))
            }
        }

        var reply = JSONRows()
        var remaining = Substring(sql)
        // One request may hold several statements (schema setup); params bind to each.
        while !remaining.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let (statement, cached, rest) = try prepare(db, remaining)
            remaining = rest
            guard let statement else { continue }
            defer {
                if cached {
                    sqlite3_reset(statement)
                    sqlite3_clear_bindings(statement)
                } else {
                    sqlite3_finalize(statement)
                }
            }
            try bind(statement, params, db)
            reply = try step(statement, db, json: json)
        }
        return reply.text()
    }

    /// Caches single statements, which is every statement HyperDB sends after setup.
    private func prepare(_ db: OpaquePointer, _ sql: Substring) throws -> (OpaquePointer?, Bool, Substring) {
        let text = String(sql)
        if let cached = statements[text] { return (cached, true, "") }
        var statement: OpaquePointer?
        var tail: UnsafePointer<CChar>?
        let rest: Substring = try text.withCString { start in
            guard sqlite3_prepare_v3(db, start, -1, UInt32(SQLITE_PREPARE_PERSISTENT), &statement, &tail) == SQLITE_OK else {
                throw SQLiteError.message(String(cString: sqlite3_errmsg(db)))
            }
            guard let tail else { return "" }
            return Substring(String(cString: tail))
        }
        let single = rest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if single, let statement, statements.count < 500 {
            statements[text] = statement
            return (statement, true, "")
        }
        return (statement, false, rest)
    }

    private func bind(_ statement: OpaquePointer, _ params: [Any], _ db: OpaquePointer) throws {
        let count = Int(sqlite3_bind_parameter_count(statement))
        for index in 0..<min(count, params.count) {
            let position = Int32(index + 1)
            let value = params[index]
            let code: Int32
            switch value {
            case is NSNull:
                code = sqlite3_bind_null(statement, position)
            case let number as NSNumber:
                if CFNumberIsFloatType(number) {
                    let double = number.doubleValue
                    code = double.rounded() == double && abs(double) < 9.0e15
                        ? sqlite3_bind_int64(statement, position, Int64(double))
                        : sqlite3_bind_double(statement, position, double)
                } else {
                    code = sqlite3_bind_int64(statement, position, number.int64Value)
                }
            case let string as String:
                code = sqlite3_bind_text(statement, position, string, -1, transient)
            case let tagged as [String: Any]:
                guard let base64 = tagged["$b"] as? String, let bytes = Data(base64Encoded: base64) else {
                    throw SQLiteError.message("Unsupported parameter")
                }
                code = bytes.withUnsafeBytes {
                    sqlite3_bind_blob(statement, position, $0.baseAddress, Int32(bytes.count), transient)
                }
            default:
                throw SQLiteError.message("Unsupported parameter")
            }
            guard code == SQLITE_OK else { throw SQLiteError.message(String(cString: sqlite3_errmsg(db))) }
        }
    }

    private func step(_ statement: OpaquePointer, _ db: OpaquePointer, json: Set<Int32>) throws -> JSONRows {
        var rows = JSONRows()
        let columns = sqlite3_column_count(statement)
        while true {
            let code = sqlite3_step(statement)
            if code == SQLITE_DONE { return rows }
            guard code == SQLITE_ROW else { throw SQLiteError.message(String(cString: sqlite3_errmsg(db))) }
            rows.startRow()
            for column in 0..<columns {
                if column > 0 { rows.byte(UInt8(ascii: ",")) }
                switch sqlite3_column_type(statement, column) {
                case SQLITE_INTEGER: rows.ascii(String(sqlite3_column_int64(statement, column)))
                case SQLITE_FLOAT: rows.number(sqlite3_column_double(statement, column))
                case SQLITE_TEXT:
                    let bytes = UnsafeBufferPointer(
                        start: sqlite3_column_text(statement, column),
                        count: Int(sqlite3_column_bytes(statement, column))
                    )
                    if json.contains(column) { rows.raw(bytes) } else { rows.string(bytes) }
                case SQLITE_BLOB:
                    let length = Int(sqlite3_column_bytes(statement, column))
                    let bytes = sqlite3_column_blob(statement, column).map { Data(bytes: $0, count: length) } ?? Data()
                    rows.ascii("{\"$b\":\"" + bytes.base64EncodedString() + "\"}")
                default: rows.ascii("null")
                }
            }
            rows.byte(UInt8(ascii: "]"))
        }
    }
}

/// A JSON array of row arrays, built as UTF-8 bytes.
struct JSONRows {
    private var bytes: [UInt8] = [UInt8(ascii: "[")]
    private var rowCount = 0

    mutating func startRow() {
        if rowCount > 0 { byte(UInt8(ascii: ",")) }
        rowCount += 1
        byte(UInt8(ascii: "["))
    }

    mutating func byte(_ value: UInt8) { bytes.append(value) }

    mutating func ascii(_ text: String) { bytes.append(contentsOf: text.utf8) }

    mutating func raw(_ text: UnsafeBufferPointer<UInt8>) { bytes.append(contentsOf: text) }

    /// JSON has no infinities or NaN; they would not have parsed from JSON either.
    mutating func number(_ value: Double) {
        ascii(value.isFinite ? "\(value)" : "null")
    }

    mutating func string(_ text: UnsafeBufferPointer<UInt8>) {
        byte(UInt8(ascii: "\""))
        var start = 0
        for (index, value) in text.enumerated() where value < 0x20 || value == 0x22 || value == 0x5C {
            bytes.append(contentsOf: UnsafeBufferPointer(rebasing: text[start..<index]))
            switch value {
            case 0x22: ascii("\\\"")
            case 0x5C: ascii("\\\\")
            case 0x0A: ascii("\\n")
            default: ascii(String(format: "\\u%04x", value))
            }
            start = index + 1
        }
        bytes.append(contentsOf: UnsafeBufferPointer(rebasing: text[start...]))
        byte(UInt8(ascii: "\""))
    }

    /// Invalid UTF-8 stored in a text column turns into replacement characters, as
    /// String(cString:) did, instead of failing the whole reply.
    func text() -> NSString {
        var closed = bytes
        closed.append(UInt8(ascii: "]"))
        return closed.withUnsafeBufferPointer { buffer in
            NSString(bytes: buffer.baseAddress!, length: buffer.count, encoding: NSUTF8StringEncoding)
        } ?? String(decoding: closed, as: UTF8.self) as NSString
    }
}
