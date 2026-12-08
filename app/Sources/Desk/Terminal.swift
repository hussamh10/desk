import AppKit
import SwiftTerm

enum Look {
    /// Iosevka Term 17, when it is installed. Falls back to the system
    /// monospace font at the same size if Iosevka Term is not installed.
    /// DESK_FONT: a PostScript or family name, or "menlo" / "system". DESK_FONT_SIZE: points.
    /// SwiftTerm draws bold text with the bold variant of this font, which it asks NSFontManager for.
    static var size: CGFloat {
        if let s = Config.env["DESK_FONT_SIZE"], let v = Double(s), v >= 6, v <= 72 { return CGFloat(v) }
        return 17
    }
    static var font: NSFont {
        let size = Look.size
        let system = NSFont.monospacedSystemFont(ofSize: size, weight: .regular)
        let name = Config.env["DESK_FONT"] ?? ""
        switch name.lowercased() {
        case "": return NSFont(name: "Iosevka-Term", size: size) ?? system
        case "system": return system
        case "menlo": return NSFont(name: "Menlo", size: size) ?? system
        default: return NSFont(name: name, size: size) ?? system
        }
    }
    static func ns(_ hex: UInt32) -> NSColor {
        NSColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1)
    }
    static func st(_ hex: UInt32) -> Color {
        Color(red8: UInt16((hex >> 16) & 255), green8: UInt16((hex >> 8) & 255), blue8: UInt16(hex & 255))
    }
    /// The palettes of TERM_LIGHT and TERM_DARK in live.js (the page's terminal). The app picks one from the view's effective appearance,
    /// so the native terminal follows the system's light or dark setting (2026-11-22).
    struct Palette { let ansi: [UInt32]; let fg: UInt32; let bg: UInt32; let selection: UInt32 }
    static let light = Palette(ansi: [
        0x1C1C1E, 0xC4261D, 0x1E7B34, 0x8A6D00, 0x1A5FD0, 0xA0329B, 0x0E7C86, 0xC7C7CC,
        0x6E6E73, 0xE0342B, 0x2E9E4F, 0xB58900, 0x1A7CF9, 0xC44DBF, 0x12A594, 0x8E8E93],
        fg: 0x1C1C1E, bg: 0xFFFFFF, selection: 0xCFE1FD)
    static let dark = Palette(ansi: [
        0x3A3A39, 0xFF7B72, 0x5CCB78, 0xE8C547, 0x6FAEFF, 0xD58CE8, 0x4CD2C4, 0xC8C8C5,
        0x8A8A87, 0xFF9A92, 0x7EDB95, 0xF5D76E, 0x8FC2FF, 0xE5A8F2, 0x74E3D8, 0xF4F4F2],
        fg: 0xECECEA, bg: 0x1E1E1D, selection: 0x3D5A80)
    static func palette(for appearance: NSAppearance) -> Palette {
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
    }
    /// The page's background, for the window and the status view: white, or #1E1E1D in dark.
    static let pageBackground = NSColor(name: nil) { appearance in
        ns(palette(for: appearance).bg)
    }
}

/// One native terminal. It runs one tmux client and is thrown away when the pane closes.
final class DeskTerm: LocalProcessTerminalView {
    var sessionName = ""
    var retired = false

    /// Test-only: DESK_LOG_MOUSE=FILE appends every byte string this view sends to tmux that starts with a mouse report (ESC [ < or ESC [ M).
    static let mouseLog: FileHandle? = {
        guard let p = Config.env["DESK_LOG_MOUSE"], !p.isEmpty else { return nil }
        FileManager.default.createFile(atPath: p, contents: nil)
        return FileHandle(forWritingAtPath: p)
    }()
    /// Edit > Copy and Cmd+C. SwiftTerm's own copy(_:) writes the clipboard even when nothing is selected here, so it
    /// replaced the text Claude Code had just copied with an empty string. This view's selection exists only after a
    /// Shift-drag or Option-drag, so copy only then.
    override func copy(_ sender: Any) {
        guard selectionActive, let t = getSelection(), !t.isEmpty else { return }
        super.copy(sender)
    }

    var downs = 0, drags = 0, ups = 0
    /// A click anywhere in the terminal makes this view the first responder at once, so the next keys go to this session.
    /// `onClick` tells the page, so it lets go of the field it had focused (a note, a title).
    var onClick: (() -> Void)?

    /// Cmd+click on text that may be a path. Set by TermHost. The click is held back from the terminal while the page decides:
    /// `onPathClick(col, row, done)` asks the page (0-based cell). The page answers through `done(true)` when it opened a path.
    /// With `done(false)`, or no answer in 2 s, the press and the release go to SwiftTerm as before, so a link that Claude drew still opens.
    var onPathClick: ((_ col: Int, _ row: Int, _ done: @escaping (Bool) -> Void) -> Void)?
    private var heldDown: NSEvent?
    private var awaitingPage = false

    override func mouseDown(with event: NSEvent) {
        downs += 1
        if let w = window, w.firstResponder !== self { w.makeFirstResponder(self) }
        onClick?()
        if event.modifierFlags.contains(.command), onPathClick != nil, !awaitingPage { heldDown = event; return }
        super.mouseDown(with: event)
    }
    override func mouseDragged(with event: NSEvent) {
        drags += 1
        if heldDown != nil || awaitingPage { return }
        super.mouseDragged(with: event)
    }
    /// Which cell a point in this view is over, 0-based, from the top left.
    func cellAt(_ p: NSPoint) -> (col: Int, row: Int)? {
        let c = cell, d = terminalDimensions
        guard c.w > 0, c.h > 0 else { return nil }
        let col = Int(p.x / c.w), row = Int((bounds.maxY - p.y) / c.h)
        guard col >= 0, row >= 0, col < d.cols, row < d.rows else { return nil }
        return (col, row)
    }
    private func replayHeld(down: NSEvent, up: NSEvent) {
        awaitingPage = false
        super.mouseDown(with: down)
        mouseUp(with: up)
    }
    /// A Shift-drag or Option-drag selects here, in this view, not in Claude Code. Copy it when the button comes up,
    /// as Claude Code does for its own drag, so that "drag, release, paste" works the same for both.
    override func mouseUp(with event: NSEvent) {
        if let down = heldDown, let ask = onPathClick {
            heldDown = nil
            let p = convert(event.locationInWindow, from: nil), p0 = convert(down.locationInWindow, from: nil)
            ups += 1
            guard hypot(p.x - p0.x, p.y - p0.y) <= 4, let hit = cellAt(p) else { replayHeld(down: down, up: event); return }
            awaitingPage = true
            var answered = false
            let finish: (Bool) -> Void = { [weak self] handled in
                guard let self, !answered else { return }
                answered = true
                if handled { self.awaitingPage = false } else { self.replayHeld(down: down, up: event) }
            }
            ask(hit.col, hit.row, finish)
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish(false) }
            return
        }
        super.mouseUp(with: event)
        ups += 1
        if event.modifierFlags.contains(.shift) || event.modifierFlags.contains(.option), selectionActive, let t = getSelection(), !t.isEmpty {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(t, forType: .string)
        }
    }

    /// The rows around one row of the screen, as the page needs them to find a path: the text, and the cell where each UTF-16 unit of it sits.
    func rowsAround(_ row: Int) -> [[String: Any]] {
        guard let snap = terminalContentSnapshot(region: .viewport, buffer: .active) else { return [] }
        var out: [[String: Any]] = []
        for y in max(0, row - 2)...min(snap.rows.count - 1, row + 2) where y >= 0 && y < snap.rows.count {
            var s = "", cols: [Int] = [], wid: [Int] = []
            for (x, cellSnap) in snap.rows[y].cells.enumerated() {
                if cellSnap.text.isEmpty { continue }                       // the second half of a wide character
                let t = cellSnap.text == "\u{0}" ? " " : cellSnap.text
                let w = max(1, cellSnap.width)
                s += t
                for _ in t.utf16 { cols.append(x); wid.append(w) }
            }
            out.append(["y": y, "s": s, "c": cols, "w": wid, "r": snap.rows[y].isWrapped])
        }
        return out
    }

    // MARK: drop: a file or folder dropped on this terminal pastes its path
    /// The file URLs on a pasteboard.
    static func fileURLs(_ pb: NSPasteboard) -> [URL] {
        ((pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []).map { ($0 as NSURL).filePathURL ?? $0 }      // filePathURL turns a file reference URL into a path; it keeps /private/... as it is
    }
    /// One path for a shell: a backslash before every ASCII character that is not plain, as Terminal.app writes it. A path with a control
    /// character (a newline in a file name) is written as $'...'. Letters outside ASCII, such as an en dash, stay as they are.
    static func shellQuote(_ p: String) -> String {
        if p.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) {
            var o = "$'"
            for u in p.unicodeScalars {
                switch u {
                case "\\": o += "\\\\"
                case "'": o += "\\'"
                case "\n": o += "\\n"
                case "\t": o += "\\t"
                default:
                    if u.value < 0x20 || u.value == 0x7f { o += String(format: "\\x%02x", u.value) } else { o.unicodeScalars.append(u) }
                }
            }
            return o + "'"
        }
        let plain = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-.,:+=@%/~".unicodeScalars)
        var o = ""
        for u in p.unicodeScalars {
            if plain.contains(u) || u.value >= 0x80 { o.unicodeScalars.append(u) } else { o += "\\"; o.unicodeScalars.append(u) }
        }
        return o
    }
    /// Paste the paths on a pasteboard, each quoted for the shell, with a space after the last. Returns how many paths. The paste goes the way
    /// a clipboard paste goes: it is bracketed when the program asked for that, so Claude Code and zsh see a paste, not typed keys.
    @discardableResult
    func dropFiles(from pb: NSPasteboard) -> Int {
        let urls = DeskTerm.fileURLs(pb)
        guard !urls.isEmpty else { return 0 }
        let text = urls.map { DeskTerm.shellQuote($0.path) }.joined(separator: " ") + " "
        if let w = window, w.firstResponder !== self { w.makeFirstResponder(self) }
        onClick?()
        pasteText(text)
        return urls.count
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        DeskTerm.fileURLs(sender.draggingPasteboard).isEmpty ? [] : .copy
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        DeskTerm.fileURLs(sender.draggingPasteboard).isEmpty ? [] : .copy
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { !DeskTerm.fileURLs(sender.draggingPasteboard).isEmpty }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool { dropFiles(from: sender.draggingPasteboard) > 0 }

    override func send(source: TerminalView, data: ArraySlice<UInt8>) {
        if let log = DeskTerm.mouseLog, data.count >= 3, data[data.startIndex] == 0x1b, data[data.startIndex + 1] == 0x5b,
           data[data.startIndex + 2] == 0x3c || data[data.startIndex + 2] == 0x4d {
            log.write(Data(data) + Data([10]))
        }
        super.send(source: source, data: data)
    }

    /// The colours of the current appearance (light or dark). Called by applyLook, and again when the system theme changes.
    func applyColors() {
        let p = Look.palette(for: effectiveAppearance)
        installColors(p.ansi.map(Look.st))
        nativeForegroundColor = Look.ns(p.fg)
        nativeBackgroundColor = Look.ns(p.bg)
        caretColor = Look.ns(p.fg)
        caretTextColor = Look.ns(p.bg)
        selectedTextBackgroundColor = Look.ns(p.selection)
        selectedTextForegroundColor = Look.ns(p.fg)
        needsDisplay = true
    }
    /// The system switched between light and dark (or the window moved to another appearance): redraw in the new colours.
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyColors()
    }

    func applyLook(metal: Bool) {
        font = Look.font
        applyColors()
        optionAsMetaKey = true          // Option is Meta: Option+b sends Esc b
        registerForDraggedTypes([.fileURL])      // a file or folder dropped here pastes its path (dropFiles)
        allowMouseReporting = true      // tmux and Claude's full-screen view take the mouse; Shift+drag selects here
        if metal { try? setUseMetal(true) }
    }

    /// Cell size of the font, in points. getOptimalFrameSize is cols x cell width, rows x cell height.
    var cell: (w: CGFloat, h: CGFloat) {
        let d = terminalDimensions
        let s = getOptimalFrameSize()
        guard d.cols > 0, d.rows > 0 else { return (0, 0) }
        return (s.width / CGFloat(d.cols), s.height / CGFloat(d.rows))
    }
}

/// Measures the cell width before the page loads, so the page can size the pane for 82 columns.
@MainActor
func measureCell() -> (w: CGFloat, h: CGFloat) {
    let v = DeskTerm(frame: NSRect(x: 0, y: 0, width: 800, height: 400))
    v.applyLook(metal: false)
    return v.cell
}

enum AttachError: Error { case msg(String) }

/// Asks the server for the argv that attaches to one session. The page sends only the name.
func fetchArgv(name: String) async throws -> [String] {
    guard Config.validName(name) || Config.validShell(name) else { throw AttachError.msg("Bad session name") }
    guard let token = Config.token() else { throw AttachError.msg("No sign-in token in \(Config.stateDir)") }
    var comps = URLComponents(url: Config.base.appendingPathComponent("api/attach"), resolvingAgainstBaseURL: false)!
    comps.queryItems = [URLQueryItem(name: "name", value: name)]
    var req = URLRequest(url: comps.url!, timeoutInterval: 8)
    req.httpShouldHandleCookies = false
    req.setValue("\(Config.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
    let (data, resp) = try await URLSession.shared.data(for: req)
    guard let http = resp as? HTTPURLResponse else { throw AttachError.msg("No answer from the desk server") }
    guard http.statusCode == 200 else {
        let m = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
        throw AttachError.msg(m ?? "The desk server answered \(http.statusCode)")
    }
    guard let j = try JSONSerialization.jsonObject(with: data) as? [String: Any], let argv = j["argv"] as? [String],
          argv.count > 3, argv[0].hasPrefix("/"), (argv[0] as NSString).lastPathComponent == "tmux",
          argv.contains("attach-session") || argv.contains("new-session") else {
        throw AttachError.msg("The server sent an argv this app does not accept")
    }
    return argv
}

/// Owns the native terminal view and places it over the page's terminal area.
@MainActor
final class TermHost: NSObject, LocalProcessTerminalViewDelegate {
    unowned let container: NSView
    unowned let web: NSView
    var env: [String] = cleanEnvironment([:])
    var emit: (([String: Any]) -> Void) = { _ in }
    private(set) var view: DeskTerm?
    private var name: String?
    private var rect = NSRect.zero
    private var visible = false
    private var generation = 0
    private var lastSize = ""
    let useMetal = Config.env["DESK_NO_METAL"] == nil
    /// "main" shows a Claude session (d-<uuid>). "shell" shows the plain shell below it (s-<project>-<hash>). The page says which in each message.
    let slot: String

    init(container: NSView, web: NSView, slot: String = "main") {
        self.container = container
        self.web = web
        self.slot = slot
    }

    func accepts(_ name: String) -> Bool { slot == "shell" ? Config.validShell(name) : Config.validName(name) }

    /// Cmd+click: the rows around the click go to the page, which finds a path under it and opens it. `pathDone` is its answer.
    private var pathWaits: [Int: (Bool) -> Void] = [:]
    static var pathSeq = 0
    func pathDone(id: Int, handled: Bool) {
        if let f = pathWaits.removeValue(forKey: id) { f(handled) }
    }

    private func clamped(_ r: NSRect) -> NSRect {
        r.intersection(container.bounds).isNull ? .zero : r.intersection(container.bounds)
    }

    func attach(name: String, rect: NSRect, visible: Bool) {
        guard accepts(name) else { Config.log("attach refused: bad name for slot \(slot)"); return }
        teardown()
        generation += 1
        let gen = generation
        self.name = name; self.rect = rect; self.visible = visible
        Task { @MainActor in
            do {
                let argv = try await fetchArgv(name: name)
                guard gen == self.generation else { return }
                self.start(argv: argv, name: name)
            } catch {
                guard gen == self.generation else { return }
                let m: String = (error as? AttachError).map { if case .msg(let s) = $0 { return s } else { return "" } } ?? error.localizedDescription
                self.emit(["type": "exit", "name": name, "code": -1, "error": m])
            }
        }
    }

    private func start(argv: [String], name: String) {
        let v = DeskTerm(frame: clamped(rect))
        v.sessionName = name
        v.applyLook(metal: false)
        v.processDelegate = self
        v.onClick = { [weak self, weak v] in
            guard let self, let v, !v.retired else { return }
            self.emit(["type": "termfocus", "name": v.sessionName])
        }
        v.onPathClick = { [weak self, weak v] col, row, done in
            guard let self, let v, !v.retired else { done(false); return }
            TermHost.pathSeq += 1
            let id = TermHost.pathSeq
            self.pathWaits[id] = { [weak self] handled in self?.pathWaits.removeValue(forKey: id); done(handled) }
            self.emit(["type": "pathclick", "id": id, "name": v.sessionName, "row": row, "col": col, "ncols": v.terminalDimensions.cols, "rows": v.rowsAround(row)])
        }
        v.isHidden = !visible
        container.addSubview(v, positioned: .above, relativeTo: web)
        view = v
        if useMetal { try? v.setUseMetal(true) }
        if slot == "main" { v.window?.makeFirstResponder(v) }      // the shell takes the keys only when the page asks (focus, slot shell) or on a click
        v.startProcess(executable: argv[0], args: Array(argv.dropFirst()), environment: env, execName: nil, currentDirectory: NSHomeDirectory())
        reportSize(force: true)
    }

    func setRect(_ r: NSRect, visible: Bool) {
        rect = r; self.visible = visible
        guard let v = view else { return }
        let f = clamped(r)
        if v.frame != f { v.frame = f }
        v.isHidden = !visible
        reportSize(force: false)
    }

    func focus() {
        if let v = view, !v.isHidden { v.window?.makeFirstResponder(v) }
    }

    func detach() {
        generation += 1
        teardown()
        name = nil
    }

    /// Ends this app's tmux client only. The session keeps running in tmux.
    private func teardown() {
        guard let v = view else { return }
        v.processDelegate = nil
        v.retired = true
        let pid = v.process.shellPid
        if v.process.running, pid > 0 { kill(pid, SIGHUP) }
        v.removeFromSuperview()
        view = nil
        lastSize = ""
    }

    func reportSize(force: Bool) {
        guard let v = view, let n = name else { return }
        let d = v.terminalDimensions, c = v.cell
        let s = "\(d.cols)x\(d.rows)@\(c.w)"
        if !force && s == lastSize { return }
        lastSize = s
        emit(["type": "size", "name": n, "cols": d.cols, "rows": d.rows, "cellW": Double(c.w), "cellH": Double(c.h)])
    }

    // MARK: LocalProcessTerminalViewDelegate
    func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {
        DispatchQueue.main.async { [weak self] in self?.reportSize(force: false) }
    }
    func setTerminalTitle(source: LocalProcessTerminalView, title: String) {}
    func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {}
    func processTerminated(source: TerminalView, exitCode: Int32?) {
        guard let v = source as? DeskTerm, v === view, !v.retired else { return }
        emit(["type": "exit", "name": v.sessionName, "code": Int(exitCode ?? -1)])
    }
}
