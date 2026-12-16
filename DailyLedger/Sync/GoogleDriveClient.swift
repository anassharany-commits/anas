import Foundation

struct DriveFile: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let name: String
    let modifiedTime: Date?
    let size: String?

    var byteCount: Int? { size.flatMap(Int.init) }
}

private struct DriveFileList: Decodable {
    let files: [DriveFile]
}

enum DriveError: LocalizedError {
    case http(status: Int, message: String)
    case invalidResponse

    var status: Int? {
        if case .http(let s, _) = self { return s }
        return nil
    }

    var errorDescription: String? {
        switch self {
        case .http(401, _), .http(403, _):
            return "انتهت صلاحية الوصول إلى Google Drive. سجّل الدخول مجدداً."
        case .http(429, _):
            return "Google Drive مشغول حالياً، ستُعاد المحاولة تلقائياً."
        case .http(let s, _) where s >= 500:
            return "خطأ مؤقت في خوادم Google (\(s))، ستُعاد المحاولة تلقائياً."
        case .http(let s, _):
            return "فشل الطلب إلى Google Drive (رمز \(s))."
        case .invalidResponse:
            return "استجابة غير متوقعة من Google Drive."
        }
    }
}

/// عميل REST خفيف لـ Google Drive v3 داخل `appDataFolder`.
final class GoogleDriveClient: @unchecked Sendable {
    typealias TokenProvider = @Sendable () async throws -> String

    private let tokenProvider: TokenProvider
    private let session: URLSession
    private let defaults = UserDefaults.standard
    private let idCacheKey = "drive.fileIDs"

    private static let api = URL(string: "https://www.googleapis.com/drive/v3")!
    private static let uploadAPI = URL(string: "https://www.googleapis.com/upload/drive/v3")!
    private static let fields = "id,name,modifiedTime,size"

    init(tokenProvider: @escaping TokenProvider) {
        self.tokenProvider = tokenProvider
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        config.waitsForConnectivity = false
        self.session = URLSession(configuration: config)
    }

    // MARK: - واجهة عامة

    func listBackups() async throws -> [DriveFile] {
        var c = URLComponents(url: Self.api.appending(path: "files"), resolvingAgainstBaseURL: false)!
        c.queryItems = [
            .init(name: "spaces", value: "appDataFolder"),
            .init(name: "fields", value: "files(\(Self.fields))"),
            .init(name: "orderBy", value: "modifiedTime desc"),
            .init(name: "pageSize", value: "200"),
        ]
        let data = try await send(URLRequest(url: c.url!))
        return try Self.decoder.decode(DriveFileList.self, from: data).files
    }

    /// ينشئ الملف أو يستبدل محتواه إن كان موجوداً (بالاسم).
    @discardableResult
    func upload(_ data: Data, named name: String) async throws -> DriveFile {
        if let cachedID = cachedID(for: name) {
            do {
                return try await update(fileID: cachedID, data: data)
            } catch let error as DriveError where error.status == 404 {
                setCachedID(nil, for: name)   // حُذف من Drive: ننشئه من جديد
            }
        }
        if let existing = try await findFile(named: name) {
            setCachedID(existing.id, for: name)
            return try await update(fileID: existing.id, data: data)
        }
        let created = try await create(name: name, data: data)
        setCachedID(created.id, for: name)
        return created
    }

    func download(fileID: String) async throws -> Data {
        var c = URLComponents(url: Self.api.appending(path: "files/\(fileID)"), resolvingAgainstBaseURL: false)!
        c.queryItems = [.init(name: "alt", value: "media")]
        return try await send(URLRequest(url: c.url!))
    }

    func delete(fileID: String) async throws {
        var r = URLRequest(url: Self.api.appending(path: "files/\(fileID)"))
        r.httpMethod = "DELETE"
        _ = try await send(r)
    }

    // MARK: - داخلي

    private func findFile(named name: String) async throws -> DriveFile? {
        var c = URLComponents(url: Self.api.appending(path: "files"), resolvingAgainstBaseURL: false)!
        c.queryItems = [
            .init(name: "spaces", value: "appDataFolder"),
            .init(name: "q", value: "name = '\(name)' and trashed = false"),
            .init(name: "fields", value: "files(\(Self.fields))"),
            .init(name: "pageSize", value: "1"),
        ]
        let data = try await send(URLRequest(url: c.url!))
        return try Self.decoder.decode(DriveFileList.self, from: data).files.first
    }

    private func update(fileID: String, data: Data) async throws -> DriveFile {
        var c = URLComponents(url: Self.uploadAPI.appending(path: "files/\(fileID)"), resolvingAgainstBaseURL: false)!
        c.queryItems = [.init(name: "uploadType", value: "media"), .init(name: "fields", value: Self.fields)]
        var r = URLRequest(url: c.url!)
        r.httpMethod = "PATCH"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = data
        return try Self.decoder.decode(DriveFile.self, from: try await send(r))
    }

    private func create(name: String, data: Data) async throws -> DriveFile {
        var c = URLComponents(url: Self.uploadAPI.appending(path: "files"), resolvingAgainstBaseURL: false)!
        c.queryItems = [.init(name: "uploadType", value: "multipart"), .init(name: "fields", value: Self.fields)]

        let boundary = "ledger-\(UUID().uuidString)"
        let metadata = try JSONSerialization.data(withJSONObject: [
            "name": name,
            "parents": ["appDataFolder"],
            "mimeType": "application/json",
        ])
        var body = Data()
        body.append("--\(boundary)\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n")
        body.append(metadata)
        body.append("\r\n--\(boundary)\r\nContent-Type: application/json\r\n\r\n")
        body.append(data)
        body.append("\r\n--\(boundary)--\r\n")

        var r = URLRequest(url: c.url!)
        r.httpMethod = "POST"
        r.setValue("multipart/related; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        r.httpBody = body
        return try Self.decoder.decode(DriveFile.self, from: try await send(r))
    }

    private func send(_ request: URLRequest) async throws -> Data {
        var r = request
        r.setValue("Bearer \(try await tokenProvider())", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: r)
        guard let http = response as? HTTPURLResponse else { throw DriveError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else {
            throw DriveError.http(status: http.statusCode, message: String(data: data, encoding: .utf8) ?? "")
        }
        return data
    }

    private func cachedID(for name: String) -> String? {
        (defaults.dictionary(forKey: idCacheKey) as? [String: String])?[name]
    }

    private func setCachedID(_ id: String?, for name: String) {
        var map = (defaults.dictionary(forKey: idCacheKey) as? [String: String]) ?? [:]
        map[name] = id
        defaults.set(map, forKey: idCacheKey)
    }

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let s = try decoder.singleValueContainer().decode(String.self)
            if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) { return date }
            if let date = try? Date.ISO8601FormatStyle().parse(s) { return date }
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "تاريخ غير صالح: \(s)"))
        }
        return d
    }()
}

private extension Data {
    mutating func append(_ string: String) {
        append(Data(string.utf8))
    }
}
