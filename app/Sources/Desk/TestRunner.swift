import AppKit
import WebKit

/// Test-only: `Desk --test-script FILE` runs the commands in FILE after the page has loaded.
/// Nothing in the page can start it. It exists so a GUI run can be driven and checked without hands.
///
///   sleep SECONDS            wait
///   js CODE                  evaluate JavaScript in the page and print the result
///   jsfile PATH              evaluate a JavaScript file in the page and print the result
///   waitjs SECONDS EXPR      wait until EXPR is truthy in the page (fails the run on timeout)
///   type TEXT                send TEXT as key presses to the first responder (refused when that is the Claude terminal, so a test never sends a prompt)
///   key COMBO                (refused for the Claude terminal, like type) one key: return, esc, tab, space, a, with prefixes shift- ctrl- opt- cmd-
///   title                    print the window's title (it follows the page's document.title)
///   info                     print the terminal's size, cell width, frame, and first responder
///   png PATH                 write the window as a PNG (page snapshot plus the terminal view)
///   sh COMMAND               run a shell command and print its output
///   copy                     call the terminal view's copy(_:) (Edit > Copy)
///   pbset TEXT               put TEXT on the clipboard
///   drag C1 R1 C2 R2 [STEPS [MS]] [shift] [opt]   a left-button drag in the terminal view, as real NSEvents handed to the view's mouseDown, mouseDragged, and mouseUp.
///                            Columns and rows count from 1 (the SGR numbers). STEPS motion events (0: one per cell), MS apart (default 8).
///   pickfolder PATH          answer the page's folder picker with PATH, without opening it ("pickfolder" alone: open the real picker again)
///   pickinfo                 print the settings of the folder picker that shows (folders only, start folder)
///   pickok                   end the folder picker that shows with OK, as a Choose press would (the panel then reports no folder, so the page gets a null path)
///   pickcancel               press Cancel in the folder picker that shows
///   info shell               the same for the shell view below the Claude terminal
///   focusview main|shell     make that native view the first responder
///   dropfile [shell] P1|P2   drop the files P1, P2 on the view: puts them on a private pasteboard and calls the view's dropFiles(from:), the code that
///                            performDragOperation runs. It does not run AppKit's own drag routing (see "hit").
///   hit [shell] COL ROW      print which view is under that terminal cell, and whether it, or a parent, takes dropped files
///   cmdclick [shell] COL ROW a Cmd+click on that cell (1-based), as real NSEvents handed to the view's mouseDown and mouseUp
///   appearance dark|light|system   test only: set the app's appearance by hand (NSApp.appearance), to check that the page and the native terminals follow a change of theme. "system" goes back to following the system
///   menu                     print the main menu
///   quit                     quit the app
@MainActor
final class TestRunner {
    unowned let app: AppDelegate
    var lines: [String]
    var ready = false
    var running = false

    init(app: AppDelegate, path: String) {
        self.app = app
        let t = (try? String(contentsOfFile: path, encoding: .utf8)) ?? ""
        lines = t.split(separator: "\n", omittingEmptySubsequences: true).map(String.init).filter { !$0.hasPrefix("#") }
    }

    func out(_ s: String) {
        FileHandle.standardOutput.write(Data((s + "\n").utf8))
    }

    func pageReady() {
        if ready { return }
        ready = true
        out("test: page ready")
        NSApp.activate(ignoringOtherApps: true); app.window.makeKeyAndOrderFront(nil)   // an occluded window stops the page's polling
        step()
    }

    func step() {
        guard !lines.isEmpty else { out("test: script done"); return }
        let line = lines.removeFirst()
        let sp = line.firstIndex(of: " ")
        let cmd = sp.map { String(line[line.startIndex..<$0]) } ?? line
        let arg = sp.map { String(line[line.index(after: $0)...]) } ?? ""
        let next = { DispatchQueue.main.async { MainActor.assumeIsolated { self.step() } } }
        switch cmd {
        case "sleep":
            DispatchQueue.main.asyncAfter(deadline: .now() + (Double(arg) ?? 1)) { MainActor.assumeIsolated { self.step() } }
        case "js":
            eval(arg, then: next)
        case "jsfile":
            eval((try? String(contentsOfFile: arg, encoding: .utf8)) ?? "'missing file'", then: next)
        case "waitjs":
            let parts = arg.split(separator: " ", maxSplits: 1).map(String.init)
            let limit = Double(parts.first ?? "") ?? 10
            poll(expr: parts.count > 1 ? parts[1] : "false", until: Date().addingTimeInterval(limit), then: next)
        case "type":
            // Safety: a test must never send keys to the Claude terminal (they would become a prompt). Keys go to the first responder.
            if app.window.firstResponder === app.term.view { out("REFUSED type: the Claude terminal has the keys"); next(); return }
            for ch in arg { press(String(ch), keyCode: Self.codes[String(ch)] ?? 0, mods: ch.isUppercase ? [.shift] : []) }
            next()
        case "key":
            if app.window.firstResponder === app.term.view { out("REFUSED key: the Claude terminal has the keys"); next(); return }
            key(arg); next()
        case "appearance":
            NSApp.appearance = arg == "dark" ? NSAppearance(named: .darkAqua) : arg == "light" ? NSAppearance(named: .aqua) : nil
            out("appearance: \(arg)"); next()
        case "title":
            out("window title: \(app.window.title)"); next()
        case "info":
            info(shell: arg == "shell"); next()
        case "png":
            png(arg, then: next)
        case "sh":
            let p = Process(); p.executableURL = URL(fileURLWithPath: "/bin/sh"); p.arguments = ["-c", arg]
            p.environment = ["PATH": "/opt/homebrew/bin:/usr/bin:/bin", "HOME": NSHomeDirectory()]
            let pipe = Pipe(); p.standardOutput = pipe; p.standardError = pipe
            try? p.run(); p.waitUntilExit()
            out("sh: " + String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines))
            next()
        case "drag":
            drag(arg, then: next)
        case "dragtext":
            // dragtext FIRST|LAST|STEPS|MS|MODS: press on the first character of FIRST, release past the end of the row that holds LAST.
            // The rows come from tmux capture-pane of the session on screen, so the test needs no fixed layout.
            let f = arg.components(separatedBy: "|")
            guard f.count >= 2, let v = app.term.view else { out("dragtext: needs FIRST|LAST and a terminal view"); next(); return }
            let p = Process(); p.executableURL = URL(fileURLWithPath: "/opt/homebrew/bin/tmux")
            p.arguments = ["-L", Config.sock, "capture-pane", "-p", "-t", "=" + v.sessionName + ":"]
            let pipe = Pipe(); p.standardOutput = pipe
            try? p.run()
            let rows = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).components(separatedBy: "\n")
            p.waitUntilExit()
            // "LAST@N": release N rows below the row that holds LAST (N may be negative).
            let lastParts = f[1].components(separatedBy: "@")
            let lastText = lastParts[0], lastShift = lastParts.count > 1 ? (Int(lastParts[1]) ?? 0) : 0
            guard let r1 = rows.firstIndex(where: { $0.contains(f[0]) }), let r2 = rows.lastIndex(where: { $0.contains(lastText) }).map({ $0 + lastShift }),
                  let rg = rows[r1].range(of: f[0]) else { out("dragtext: text not on screen"); next(); return }
            let c1 = rows[r1].distance(from: rows[r1].startIndex, to: rg.lowerBound) + 1
            let c2 = max(v.terminalDimensions.cols - 2, 10)
            out("dragtext: rows \(r1 + 1) to \(r2 + 1), from column \(c1) to \(c2)")
            drag("\(c1) \(r1 + 1) \(c2) \(r2 + 1) \(f.count > 2 ? f[2] : "0") \(f.count > 3 ? f[3] : "8") \(f.count > 4 ? f[4] : "")", then: next)
        case "copy":     // calls the terminal view's copy(_:), what Cmd+C in the Edit menu does
            app.term.view?.copy(self); next()
        case "pbset":
            NSPasteboard.general.clearContents(); NSPasteboard.general.setString(arg, forType: .string); next()
        case "pickfolder":
            app.testPick = arg.isEmpty ? nil : arg; out("pickfolder: " + (arg.isEmpty ? "real picker" : "fixed answer " + arg)); next()
        case "pickinfo":
            if let p = app.openPanel {
                out("pickinfo: folders=\(p.canChooseDirectories) files=\(p.canChooseFiles) multiple=\(p.allowsMultipleSelection) start=\(p.directoryURL?.path ?? "nil") sheet=\(app.window.attachedSheet === p)")
            } else { out("pickinfo: no picker shows") }
            next()
        case "pickok":
            if let p = app.openPanel { app.window.endSheet(p, returnCode: .OK); out("pickok: sheet ended with OK; url=\(p.url?.path ?? "nil")") } else { out("pickok: no picker shows") }
            next()
        case "pickcancel":
            if let p = app.openPanel { p.cancel(nil); out("pickcancel: pressed") } else { out("pickcancel: no picker shows") }
            next()
        case "focusview":
            if let v = (arg == "shell" ? app.shell.view : app.term.view) { app.window.makeFirstResponder(v); out("focusview: \(arg)") } else { out("focusview: no such view") }
            next()
        case "dropfile":
            let words = arg.hasPrefix("shell ") ? String(arg.dropFirst(6)) : arg
            guard let v = (arg.hasPrefix("shell ") ? app.shell.view : app.term.view) else { out("dropfile: no such view"); next(); return }
            let pb = NSPasteboard(name: NSPasteboard.Name("desk-test-drop"))
            pb.clearContents()
            let urls = words.components(separatedBy: "|").map { URL(fileURLWithPath: $0) as NSURL }
            pb.writeObjects(urls)
            out("dropfile: registered=\(v.registeredDraggedTypes.map { $0.rawValue }) accepted=\(v.draggingEntered(FakeDrag(pb)).rawValue) pasted=\(v.dropFiles(from: pb))")
            next()
        case "hit":
            let w = arg.split(separator: " ").map(String.init)
            let useShell = w.first == "shell"
            let n = w.compactMap { Double($0) }
            guard n.count >= 2, let v = (useShell ? app.shell.view : app.term.view) else { out("hit: needs [shell] COL ROW and a view"); next(); return }
            let c = v.cell
            let inView = NSPoint(x: (n[0] - 0.5) * Double(c.w), y: Double(v.bounds.maxY) - (n[1] - 0.5) * Double(c.h))
            let inContent = app.content.convert(inView, from: v)
            let hit = app.content.hitTest(inContent)
            var chain: [String] = [], x: NSView? = hit
            while let y = x { chain.append(String(describing: type(of: y)) + (y.registeredDraggedTypes.isEmpty ? "" : "[drops]")); x = y.superview }
            out("hit: \(chain.joined(separator: " > "))")
            next()
        case "cmdclick":
            let w = arg.split(separator: " ").map(String.init)
            let useShell = w.first == "shell"
            let n = w.compactMap { Double($0) }
            guard n.count >= 2, let v = (useShell ? app.shell.view : app.term.view) else { out("cmdclick: needs [shell] COL ROW and a view"); next(); return }
            let c = v.cell
            let loc = v.convert(NSPoint(x: (n[0] - 0.5) * Double(c.w), y: Double(v.bounds.maxY) - (n[1] - 0.5) * Double(c.h)), to: nil)
            let ww = app.window!
            for (i, type) in [NSEvent.EventType.leftMouseDown, .leftMouseUp].enumerated() {
                if let e = NSEvent.mouseEvent(with: type, location: loc, modifierFlags: [.command], timestamp: ProcessInfo.processInfo.systemUptime,
                                              windowNumber: ww.windowNumber, context: nil, eventNumber: 2000 + i, clickCount: 1, pressure: i == 0 ? 1 : 0) {
                    if i == 0 { v.mouseDown(with: e) } else { v.mouseUp(with: e) }
                }
            }
            out("cmdclick: sent")
            next()
        case "menu":
            for top in NSApp.mainMenu?.items ?? [] {
                out("menu: " + top.title + ": " + (top.submenu?.items.map { ($0.isSeparatorItem ? "-" : $0.title + ($0.keyEquivalent.isEmpty ? "" : " [" + $0.keyEquivalent + "]")) + ($0.isEnabled ? "" : "(disabled)") }.joined(separator: " | ") ?? ""))
            }
            next()
        case "quit":
            out("test: quit"); NSApp.terminate(nil)
        default:
            out("test: unknown command: \(line)"); next()
        }
    }

    func eval(_ code: String, then: @escaping () -> Void) {
        let inner = code.contains("return ") ? code : "return (" + code + ")"
        let body = "try { const v = await (async()=>{ \(inner) })(); return (typeof v==='string')?v:JSON.stringify(v); } catch(e){ return 'ERR '+e; }"
        app.web.callAsyncJavaScript(body, arguments: [:], in: nil, in: .page) { r in
            switch r {
            case .success(let v): self.out("js: \(v ?? "nil")")
            case .failure(let e): self.out("js error: \(e.localizedDescription)")
            }
            then()
        }
    }

    func poll(expr: String, until: Date, then: @escaping () -> Void) {
        app.web.evaluateJavaScript("!!(\(expr))") { r, _ in
            if (r as? Bool) == true { then(); return }
            if Date() > until { self.out("test: TIMEOUT waiting for \(expr)"); then(); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { MainActor.assumeIsolated { self.poll(expr: expr, until: until, then: then) } }
        }
    }

    static let codes: [String: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
        "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31,
        "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, " ": 49,
        "return": 36, "tab": 48, "space": 49, "esc": 53, "delete": 51]

    func key(_ combo: String) {
        var mods: NSEvent.ModifierFlags = []
        var parts = combo.split(separator: "-").map(String.init)
        let k = parts.removeLast()
        for p in parts {
            switch p { case "shift": mods.insert(.shift); case "ctrl": mods.insert(.control); case "opt": mods.insert(.option); case "cmd": mods.insert(.command); default: break }
        }
        let chars: String
        switch k { case "return": chars = "\r"; case "esc": chars = "\u{1b}"; case "tab": chars = "\t"; case "space": chars = " "; default: chars = k }
        press(chars, keyCode: Self.codes[k] ?? 0, mods: mods)
    }

    /// A real key event, sent through the app's event path: the same route a typed key takes.
    func press(_ chars: String, keyCode: UInt16, mods: NSEvent.ModifierFlags) {
        let w = app.window!
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: mods, timestamp: ProcessInfo.processInfo.systemUptime,
                                        windowNumber: w.windowNumber, context: nil, characters: chars,
                                        charactersIgnoringModifiers: chars.lowercased(), isARepeat: false, keyCode: keyCode) {
                NSApp.postEvent(e, atStart: false)   // through the queue, so the app's key monitor sees it
            }
        }
    }

    /// A left-button drag over the terminal view. Real NSEvents, handed to the view, so SwiftTerm's mouseDown, mouseDragged,
    /// and mouseUp run as they do for a hand. Used to test mouse selection without hands.
    func drag(_ arg: String, then: @escaping () -> Void) {
        let w = app.window!
        let words = arg.split(separator: " ").map(String.init)
        var mods: NSEvent.ModifierFlags = []
        let nums = words.compactMap { Double($0) }
        // "holdS": after the last motion, keep the pointer there for S seconds, one motion event every 50 ms (a hand held at the edge).
        let hold = words.compactMap { $0.hasPrefix("hold") ? Double($0.dropFirst(4)) : nil }.first ?? 0
        if words.contains("shift") { mods.insert(.shift) }
        if words.contains("opt") { mods.insert(.option) }
        guard nums.count >= 4, let v = app.term.view else { out("drag: needs C1 R1 C2 R2 and a terminal view"); then(); return }
        let c = v.cell
        func pt(_ col: Double, _ row: Double) -> NSPoint {
            let inView = NSPoint(x: (col - 0.5) * Double(c.w), y: Double(v.bounds.maxY) - (row - 0.5) * Double(c.h))
            return v.convert(inView, to: nil)
        }
        let (c1, r1, c2, r2) = (nums[0], nums[1], nums[2], nums[3])
        let steps = nums.count > 4 ? Int(nums[4]) : 0
        let ms = nums.count > 5 ? nums[5] : 8
        var cells: [(Double, Double)] = []
        let n = steps > 0 ? steps : Int(max(abs(c2 - c1), abs(r2 - r1)))
        var last = (c1, r1)
        if n > 0 { for i in 1...n {
            let t = Double(i) / Double(n)
            let p = ((c1 + (c2 - c1) * t).rounded(), (r1 + (r2 - r1) * t).rounded())
            if p.0 != last.0 || p.1 != last.1 { cells.append(p); last = p }
        } }
        var events: [(NSEvent.EventType, NSPoint)] = [(.leftMouseDown, pt(c1, r1))]
        for p in cells { events.append((.leftMouseDragged, pt(p.0, p.1))) }
        for _ in 0..<Int(hold * 20) { events.append((.leftMouseDragged, pt(c2, r2))) }
        events.append((.leftMouseUp, pt(c2, r2)))
        w.makeFirstResponder(v)
        var i = 0
        func fire() {
            let (type, loc) = events[i]
            if let e = NSEvent.mouseEvent(with: type, location: loc, modifierFlags: mods, timestamp: ProcessInfo.processInfo.systemUptime,
                                          windowNumber: w.windowNumber, context: nil, eventNumber: 1000 + i, clickCount: 1,
                                          pressure: type == .leftMouseUp ? 0 : 1) {
                // Straight to the view: an inactive window swallows the first click, and a test run is often not the active app.
                switch type {
                case .leftMouseDown: v.mouseDown(with: e)
                case .leftMouseDragged: v.mouseDragged(with: e)
                default: v.mouseUp(with: e)
                }
            }
            i += 1
            if i < events.count {
                DispatchQueue.main.asyncAfter(deadline: .now() + (i > events.count - Int(hold * 20) - 2 ? 0.05 : ms / 1000)) { MainActor.assumeIsolated { fire() } }
            } else {
                out("drag: sent \(events.count) events (1 press, \(events.count - 2) motion, 1 release), \(Int(ms)) ms apart")
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { MainActor.assumeIsolated { then() } }
            }
        }
        fire()
    }

    func info(shell: Bool = false) {
        let w = app.window!
        if let v = (shell ? app.shell.view : app.term.view) {
            let d = v.terminalDimensions, c = v.cell
            out("info: term \(d.cols)x\(d.rows) cell=\(c.w)x\(c.h) frame=\(v.frame) hidden=\(v.isHidden) metal=\(v.isUsingMetalRenderer) first=\(w.firstResponder === v) events=\(v.downs)/\(v.drags)/\(v.ups) key=\(w.isKeyWindow) localSelection=\(v.selectionActive) windowNumber=\(w.windowNumber) window=\(w.frame) scale=\(w.backingScaleFactor)")
            let hex: (NSColor) -> String = { c in let k = c.usingColorSpace(.sRGB) ?? c; return String(format: "#%02X%02X%02X", Int((k.redComponent * 255).rounded()), Int((k.greenComponent * 255).rounded()), Int((k.blueComponent * 255).rounded())) }
            out("info: colours bg=\(hex(v.nativeBackgroundColor)) fg=\(hex(v.nativeForegroundColor)) appearance=\(v.effectiveAppearance.name.rawValue)")
        } else {
            out("info: no terminal view; window=\(w.frame)")
        }
    }

    /// The window as a PNG. Uses screencapture on the window id; if that fails, the page snapshot plus the terminal view.
    func png(_ path: String, then: @escaping () -> Void) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        p.arguments = ["-x", "-o", "-l", String(app.window.windowNumber), path]
        p.terminationHandler = { proc in
            DispatchQueue.main.async { MainActor.assumeIsolated {
                if proc.terminationStatus == 0, FileManager.default.fileExists(atPath: path) {
                    self.out("png: wrote \(path) (screencapture)"); then()
                } else { self.composePNG(path, then: then) }
            } }
        }
        do { try p.run() } catch { composePNG(path, then: then) }
    }

    func composePNG(_ path: String, then: @escaping () -> Void) {
        let web = app.web!
        web.takeSnapshot(with: WKSnapshotConfiguration()) { img, err in
            MainActor.assumeIsolated {
                guard let img = img else { self.out("png: no snapshot: \(String(describing: err))"); then(); return }
                let size = web.bounds.size
                let out = NSImage(size: size)
                out.lockFocusFlipped(true)
                img.draw(in: NSRect(origin: .zero, size: size), from: .zero, operation: .copy, fraction: 1, respectFlipped: true, hints: nil)
                if let v = self.app.term.view, !v.isHidden {
                    if let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
                        v.cacheDisplay(in: v.bounds, to: rep)
                        let ti = NSImage(size: v.bounds.size); ti.addRepresentation(rep)
                        ti.draw(in: v.frame, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                    }
                }
                out.unlockFocus()
                if let tiff = out.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(fileURLWithPath: path))
                    self.out("png: wrote \(path) \(Int(size.width))x\(Int(size.height)) pt")
                }
                then()
            }
        }
    }
}


/// Test-only: the smallest NSDraggingInfo, so a test can call the view's draggingEntered the way AppKit does.
final class FakeDrag: NSObject, NSDraggingInfo {
    let pb: NSPasteboard
    init(_ pb: NSPasteboard) { self.pb = pb }
    var draggingDestinationWindow: NSWindow? { nil }
    var draggingSourceOperationMask: NSDragOperation { .copy }
    var draggingLocation: NSPoint { .zero }
    var draggedImageLocation: NSPoint { .zero }
    var draggedImage: NSImage? { nil }
    var draggingPasteboard: NSPasteboard { pb }
    var draggingSource: Any? { nil }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation: NSDraggingFormation = .default
    var animatesToDestination: Bool = false
    var numberOfValidItemsForDrop: Int = 1
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }
    func slideDraggedImage(to screenPoint: NSPoint) {}
    func enumerateDraggingItems(options enumOpts: NSDraggingItemEnumerationOptions = [], for view: NSView?, classes classArray: [AnyClass], searchOptions: [NSPasteboard.ReadingOptionKey: Any] = [:], using block: @escaping (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void) {}
    func resetSpringLoading() {}
}
