import Foundation

/// Settings of this app. The same variables the server reads: DESK_PORT, DESK_SOCK, DESK_STATE.
enum Config {
    static let env = ProcessInfo.processInfo.environment

    /// The name, id, and default port of this desk. server.py, build/build.py, app/build.sh, and bin/agentdesk keep copies.
    static let appName = "Agent Desk"
    static let appId = "agentdesk"
    static let defaultPort = 8725

    /// The folder that holds bin/agentdesk and server.py (~/AgentDesk once installed). build.sh writes it into Info.plist.
    static let root: String = {
        if let r = env["DESK_ROOT"], !r.isEmpty { return r }
        return (Bundle.main.infoDictionary?["DeskRoot"] as? String) ?? ""
    }()
    static let port: Int = Int(env["DESK_PORT"] ?? "") ?? defaultPort
    static let sock: String = {
        if let s = env["DESK_SOCK"], !s.isEmpty { return s }
        return appId
    }()
    static let stateDir: String = {
        if let s = env["DESK_STATE"], !s.isEmpty { return s }
        return NSHomeDirectory() + "/.local/state/" + appId
    }()
    static let host = "127.0.0.1"
    static var base: URL { URL(string: "http://\(host):\(port)")! }
    static var cookieName: String { "desk_\(port)" }

    /// The sign-in token the server wrote. It is read at each use, so a new token is picked up.
    static func token() -> String? {
        guard let t = try? String(contentsOfFile: stateDir + "/token", encoding: .utf8) else { return nil }
        let s = t.trimmingCharacters(in: .whitespacesAndNewlines)
        return s.isEmpty ? nil : s
    }

    /// Session names look like d-<uuid>. The page may send nothing else.
    static let nameRE = try! NSRegularExpression(
        pattern: "^d-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
    static func validName(_ s: String) -> Bool {
        nameRE.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// The shell below the Claude terminal is a tmux session of its own: s-<project, cleaned>-<8 hex>. It is never a Claude session.
    static let shellRE = try! NSRegularExpression(pattern: "^s-[A-Za-z0-9_-]{1,40}-[0-9a-f]{8}$")
    static func validShell(_ s: String) -> Bool {
        shellRE.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    static func log(_ s: String) {
        FileHandle.standardError.write(Data(("desk-app: " + s + "\n").utf8))
    }
}
