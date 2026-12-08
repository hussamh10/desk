import Foundation

struct StartResult {
    var link: URL
    var env: [String: String]
}

struct StartError: Error { var text: String }

/// The login shell of this user. Finder gives an app a bare environment, so the shell supplies the real one.
func userShell() -> String {
    if let s = Config.env["SHELL"], FileManager.default.isExecutableFile(atPath: s) { return s }
    if let pw = getpwuid(getuid()), let sh = pw.pointee.pw_shell {
        let s = String(cString: sh)
        if FileManager.default.isExecutableFile(atPath: s) { return s }
    }
    return "/bin/zsh"
}

private func shQuote(_ s: String) -> String { "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'" }

private let envMarker = "@@DESK-ENV@@"

/// Starts the desk server if needed and returns a one-time sign-in link and the login shell's environment.
/// Runs `$SHELL -l -i -c 'DESK_NO_OPEN=1 bin/agentdesk web'`, so the server and the Claude sessions
/// get your PATH and variables.
func startDesk(timeout: TimeInterval = 40) async -> Result<StartResult, StartError> {
    await withCheckedContinuation { cont in
        DispatchQueue.global(qos: .userInitiated).async {
            cont.resume(returning: runStart(timeout: timeout))
        }
    }
}

private func runStart(timeout: TimeInterval) -> Result<StartResult, StartError> {
    guard !Config.root.isEmpty, FileManager.default.isExecutableFile(atPath: Config.root + "/bin/agentdesk") else {
        return .failure(StartError(text: "The project root is not set, or bin/agentdesk is missing there.\nRoot: \(Config.root.isEmpty ? "(empty)" : Config.root)"))
    }
    let script = "DESK_NO_OPEN=1 \(shQuote(Config.root + "/bin/agentdesk")) web; echo; echo \(envMarker); /usr/bin/env -0"
    let p = Process()
    p.executableURL = URL(fileURLWithPath: userShell())
    p.arguments = ["-l", "-i", "-c", script]
    var env = Config.env
    env["DESK_PORT"] = String(Config.port); env["DESK_SOCK"] = Config.sock; env["DESK_STATE"] = Config.stateDir
    p.environment = env
    p.standardInput = FileHandle.nullDevice
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    do { try p.run() } catch { return .failure(StartError(text: "Could not start the login shell: \(error)")) }
    let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: killer)
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    killer.cancel()

    let text = String(decoding: data, as: UTF8.self)
    let parts = text.components(separatedBy: envMarker + "\n")
    let head = parts[0]
    var login: [String: String] = [:]
    if parts.count > 1 {
        for rec in parts[1].split(separator: "\0", omittingEmptySubsequences: true) {
            if let eq = rec.firstIndex(of: "=") {
                login[String(rec[rec.startIndex..<eq])] = String(rec[rec.index(after: eq)...])
            }
        }
    }
    let prefix = "\(Config.base.absoluteString)/login?n="
    let link = head.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }
        .last(where: { $0.hasPrefix(prefix) })
    guard let l = link, let url = URL(string: l) else {
        let msg = head.trimmingCharacters(in: .whitespacesAndNewlines)
        return .failure(StartError(text: "bin/agentdesk gave no sign-in link.\n\(msg.isEmpty ? "(no output)" : String(msg.suffix(1200)))"))
    }
    return .success(StartResult(link: url, env: login))
}

/// The environment for the tmux client: the login shell's, cleaned the way server.py cleans its own.
/// Claude sessions inherit it when this client creates the tmux server.
func cleanEnvironment(_ base: [String: String]) -> [String] {
    var e = base.isEmpty ? Config.env : base
    for k in Array(e.keys) where k == "CLAUDECODE" || k.hasPrefix("CLAUDE_CODE_") || k.hasPrefix("TMUX") { e[k] = nil }
    e["TERM"] = "xterm-256color"
    e["COLORTERM"] = "truecolor"
    if e["LANG"] == nil { e["LANG"] = "en_US.UTF-8" }
    if e["HOME"] == nil { e["HOME"] = NSHomeDirectory() }
    if e["PATH"] == nil { e["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" }
    e["DESK_PORT"] = String(Config.port); e["DESK_SOCK"] = Config.sock; e["DESK_STATE"] = Config.stateDir
    return e.map { "\($0.key)=\($0.value)" }
}
