import AppKit
import WebKit

/// A flipped content view: y counts from the top, the same as the page's CSS pixels.
final class ContentView: NSView {
    override var isFlipped: Bool { true }
}

/// Shown over the page while the server starts, or when it fails.
final class StatusView: NSView {
    let label = NSTextField(wrappingLabelWithString: "")
    let button = NSButton(title: "Try again", target: nil, action: nil)
    override var isFlipped: Bool { true }
    init() {
        super.init(frame: .zero)
        wantsLayer = true
        label.alignment = .center
        label.font = .systemFont(ofSize: 14)
        label.textColor = .labelColor
        label.isSelectable = true
        button.bezelStyle = .rounded
        button.isHidden = true
        addSubview(label); addSubview(button)
    }
    required init?(coder: NSCoder) { fatalError() }
    override var wantsUpdateLayer: Bool { true }
    override func updateLayer() { layer?.backgroundColor = Look.pageBackground.cgColor }       // follows light and dark
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); needsDisplay = true }
    override func layout() {
        super.layout()
        let w = min(560, bounds.width - 48)
        let h = label.sizeThatFits(NSSize(width: w, height: 1000)).height
        label.frame = NSRect(x: (bounds.width - w) / 2, y: bounds.height / 2 - h / 2 - 20, width: w, height: h)
        button.sizeToFit()
        button.frame.origin = NSPoint(x: (bounds.width - button.frame.width) / 2, y: label.frame.maxY + 16)
    }
    func show(_ text: String, retry: Bool) {
        label.stringValue = text
        button.isHidden = !retry
        isHidden = false
        needsLayout = true
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var content: ContentView!
    var status: StatusView!
    var term: TermHost!           // the Claude session's native view
    var shell: TermHost!          // the plain shell's native view, below it (page message slot "shell")
    var starting = false
    var lastRecover = Date.distantPast
    var pageLoaded: (() -> Void)?
    var test: TestRunner?
    var keyMonitor: Any?
    var openPanel: NSOpenPanel?      // the folder picker, while it shows
    var testPick: String?            // test only: answer the picker with this path instead of opening it (TestRunner `pickfolder`)
    var titleObs: NSKeyValueObservation?     // follows the web view's title: the window title is the page's document.title

    func applicationDidFinishLaunching(_ n: Notification) {
        // No forced appearance: the window, the web view and the native terminals follow the system's light or dark setting (since 2026-11-22).
        buildMenu()

        let cell = measureCell()
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "desk")
        let boot = "window.__DESK_NATIVE={cellW:\(Double(cell.w)),cellH:\(Double(cell.h)),key:true,shell:true};"      // shell:true tells the page this app has the second view for the shell (an app built before 2026-11-18 lacks it, and the page then draws the shell itself)
        cfg.userContentController.addUserScript(WKUserScript(source: boot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = false
        if Config.env["DESK_DEBUG"] != nil || CommandLine.arguments.contains("--test-script") { web.isInspectable = true }

        content = ContentView(frame: NSRect(x: 0, y: 0, width: 1360, height: 860))
        web.frame = content.bounds
        web.autoresizingMask = [.width, .height]
        content.addSubview(web)
        status = StatusView()
        status.frame = content.bounds
        status.autoresizingMask = [.width, .height]
        status.button.target = self
        status.button.action = #selector(retryStart)
        content.addSubview(status)
        status.show("Starting the desk…", retry: false)

        term = TermHost(container: content, web: web)
        term.emit = { [weak self] m in self?.sendToPage(m) }
        shell = TermHost(container: content, web: web, slot: "shell")
        shell.emit = { [weak self] m in self?.sendToPage(m) }

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1360, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = Config.appName
        // The window title is the page's title (wintitle.js: "project → thread → session — Agent Desk"), so a time tracker that reads the window title through
        // the accessibility API (ActivityWatch) sees what is worked on. An empty title, or none yet, is "Agent Desk".
        titleObs = web.observe(\.title, options: [.initial, .new]) { [weak self] w, _ in
            MainActor.assumeIsolated {
                let t = (w.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                self?.window?.title = t.isEmpty ? Config.appName : t
            }
        }
        window.contentView = content
        window.contentMinSize = NSSize(width: 900, height: 560)
        window.isReleasedWhenClosed = false
        window.backgroundColor = Look.pageBackground
        window.delegate = self
        if !window.setFrameUsingName("DeskMainWindow") { window.center() }
        window.setFrameAutosaveName("DeskMainWindow")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown, .keyUp]) { [weak self] ev in
            guard let self else { return ev }
            return MainActor.assumeIsolated { self.filterKey(ev) }
        }
        NotificationCenter.default.addObserver(forName: NSWindow.didBecomeKeyNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sendToPage(["type": "key", "on": true]) } }
        NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.sendToPage(["type": "key", "on": false]) } }

        if let i = CommandLine.arguments.firstIndex(of: "--test-script"), i + 1 < CommandLine.arguments.count {
            test = TestRunner(app: self, path: CommandLine.arguments[i + 1])
        }
        startAndLoad()
    }

    // MARK: start-up
    @objc func retryStart() { startAndLoad() }

    func startAndLoad() {
        if starting { return }
        starting = true
        status.show("Starting the desk…", retry: false)
        Task { @MainActor in
            let r = await startDesk()
            self.starting = false
            switch r {
            case .failure(let e):
                self.status.show("The desk did not start.\n\n\(e.text)", retry: true)
            case .success(let s):
                self.term.env = cleanEnvironment(s.env)
                self.web.load(URLRequest(url: s.link))
            }
        }
    }

    /// The page failed to load, or the server refused the cookie: run the start-up again, at most once in 5 s.
    func recover(_ why: String) {
        Config.log("recover: \(why)")
        guard Date().timeIntervalSince(lastRecover) > 5 else {
            status.show("The desk page did not load.\n\n\(why)", retry: true); return
        }
        lastRecover = Date()
        term.detach(); shell.detach()
        startAndLoad()
    }

    // MARK: navigation: only the desk server's own address
    func allowed(_ url: URL?) -> Bool {
        guard let u = url else { return false }
        if u.absoluteString == "about:blank" { return true }
        return u.scheme == "http" && u.host == Config.host && u.port == Config.port
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if allowed(a.request.url) { decisionHandler(.allow) } else {
            Config.log("blocked navigation to \(a.request.url?.absoluteString ?? "?")")
            decisionHandler(.cancel)
        }
    }

    func webView(_ w: WKWebView, decidePolicyFor r: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if r.isForMainFrame, let h = r.response as? HTTPURLResponse, h.statusCode == 401 || h.statusCode == 403 {
            decisionHandler(.cancel)
            recover("The server answered \(h.statusCode). Signing in again.")
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        Config.log("blocked new window for \(a.request.url?.absoluteString ?? "?")")
        return nil
    }

    func webView(_ w: WKWebView, didStartProvisionalNavigation n: WKNavigation!) { term.detach(); shell.detach() }   // the page reattaches itself

    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        guard let u = w.url, allowed(u), u.path != "/login" else { return }
        status.isHidden = true
        window.makeFirstResponder(web)
        pageLoaded?(); pageLoaded = nil
        test?.pageReady()
    }

    func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) {
        if (e as NSError).code == NSURLErrorCancelled { return }
        recover(e.localizedDescription)
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { term.detach(); shell.detach(); w.reload() }

    // MARK: the page's messages. The page can say where the hole is and which session; it cannot send a command.
    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
        guard m.name == "desk", m.frameInfo.isMainFrame,
              m.frameInfo.securityOrigin.host == Config.host, m.frameInfo.securityOrigin.port == Config.port,
              let d = m.body as? [String: Any], let type = d["type"] as? String else { return }
        func num(_ k: String) -> CGFloat? {
            if let n = d[k] as? NSNumber, n.doubleValue.isFinite { return CGFloat(n.doubleValue) } else { return nil }
        }
        func rect() -> NSRect? {
            guard let x = num("x"), let y = num("y"), let w = num("w"), let h = num("h"), w >= 0, h >= 0 else { return nil }
            return NSRect(x: x, y: y, width: w, height: h)
        }
        let host: TermHost = (d["slot"] as? String) == "shell" ? shell : term      // the page names the view: no slot means the Claude session
        switch type {
        case "attach":
            if let name = d["name"] as? String, let r = rect() { host.attach(name: name, rect: r, visible: (d["visible"] as? Bool) ?? true) }
        case "rect":
            if let r = rect() { host.setRect(r, visible: (d["visible"] as? Bool) ?? false) }
        case "detach": host.detach()
        case "focus": host.focus()
        case "pathdone":
            // The page's answer to a Cmd+click: it opened a path (handled), or found none, so the click goes to the terminal.
            if let id = d["id"] as? Int, let h = d["handled"] as? Bool { term.pathDone(id: id, handled: h); shell.pathDone(id: id, handled: h) }
        case "copy":
            // The page's own clipboard write was refused. Write the Mac pasteboard instead. Text only, at most 2 million characters.
            if let t = d["text"] as? String, !t.isEmpty, t.utf16.count <= 2_000_000 {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(t, forType: .string)
            }
        case "pickfolder":
            // The page asks for a folder. The app opens the picker and answers with the path. The server checks the path before it is used.
            if let id = d["id"] as? String, !id.isEmpty, id.utf16.count <= 64 { pickFolder(id: id) }
        default: break
        }
    }

    /// A native folder picker: folders only, one choice, starting in your home folder. The answer goes to the page as
    /// `folder {id, path}`; `path` is null when the picker is cancelled.
    func pickFolder(id: String) {
        if let fixed = testPick { sendToPage(["type": "folder", "id": id, "path": fixed]); return }
        if openPanel != nil { return }
        let p = NSOpenPanel()
        p.canChooseDirectories = true
        p.canChooseFiles = false
        p.allowsMultipleSelection = false
        p.canCreateDirectories = true
        p.resolvesAliases = true
        p.directoryURL = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
        p.message = "Choose the folder where Claude sessions of this project start"
        p.prompt = "Choose"
        openPanel = p
        p.beginSheetModal(for: window) { [weak self] resp in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.openPanel = nil
                let path: Any = (resp == .OK ? p.url?.path : nil) ?? NSNull()
                self.sendToPage(["type": "folder", "id": id, "path": path])
            }
        }
    }

    func sendToPage(_ m: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: m), let s = String(data: data, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.__deskNative&&window.__deskNative(\(s))", completionHandler: nil)
    }

    // MARK: keys
    /// Shift+Enter is a new line in Claude's prompt: send Esc then Enter, the bytes of Option+Enter.
    func filterKey(_ ev: NSEvent) -> NSEvent? {
        guard let v = term.view, window.firstResponder === v else { return ev }
        let mods = ev.modifierFlags.intersection([.shift, .control, .option, .command])
        if mods == [.shift], ev.keyCode == 36 || ev.keyCode == 76 {
            if ev.type == .keyUp { return nil }
            if Config.env["DESK_DEBUG"] != nil { Config.log("shift+return -> Esc Enter") }
            v.process.send(data: [0x1b, 0x0d][...])
            return nil
        }
        return ev
    }

    // MARK: window
    func windowDidResize(_ n: Notification) { /* the page resizes itself and sends the new rect */ }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ n: Notification) { term.detach(); shell.detach() }   // ends this app's tmux client; server and sessions stay

    // MARK: menu
    @objc func reload(_ s: Any?) {
        if web.url == nil || status.isHidden == false { startAndLoad() } else { web.reload() }
    }

    /// Cmd+P. The page draws the search box. The web view must hold the keys first: the native terminal may have them.
    @objc func goTo(_ s: Any?) {
        guard status.isHidden else { return }
        window.makeFirstResponder(web)
        web.evaluateJavaScript("window.__deskGoto&&window.__deskGoto()", completionHandler: nil)
    }

    /// Cmd+K. A new session: in the open project or thread, else in the project Scratch. The page does the work (share.js). The web view takes the keys first, as for Go to.
    @objc func newSession(_ s: Any?) {
        guard status.isHidden else { return }
        window.makeFirstResponder(web)
        web.evaluateJavaScript("window.__deskNewSession&&window.__deskNewSession()", completionHandler: nil)
    }

    func buildMenu() {
        let main = NSMenu()
        func add(_ menu: NSMenu, _ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) {
            let it = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            it.keyEquivalentModifierMask = mods
            it.target = target
        }
        func sub(_ title: String) -> NSMenu {
            let item = NSMenuItem(); main.addItem(item)
            let m = NSMenu(title: title); item.submenu = m
            return m
        }
        let app = sub(Config.appName)
        add(app, "About \(Config.appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
        app.addItem(.separator())
        add(app, "Hide \(Config.appName)", #selector(NSApplication.hide(_:)), "h")
        add(app, "Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        add(app, "Show All", #selector(NSApplication.unhideAllApplications(_:)))
        app.addItem(.separator())
        add(app, "Quit \(Config.appName)", #selector(NSApplication.terminate(_:)), "q")

        let edit = sub("Edit")
        add(edit, "Undo", Selector(("undo:")), "z")
        add(edit, "Redo", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        add(edit, "Cut", #selector(NSText.cut(_:)), "x")
        add(edit, "Copy", #selector(NSText.copy(_:)), "c")
        add(edit, "Paste", #selector(NSText.paste(_:)), "v")
        add(edit, "Select All", #selector(NSText.selectAll(_:)), "a")

        let view = sub("View")
        add(view, "Go to…", #selector(goTo(_:)), "p", target: self)
        add(view, "Quick session", #selector(newSession(_:)), "k", target: self)
        add(view, "Reload", #selector(reload(_:)), "r", target: self)

        let win = sub("Window")
        add(win, "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(win, "Zoom", #selector(NSWindow.performZoom(_:)))
        win.addItem(.separator())
        add(win, "Close", #selector(NSWindow.performClose(_:)), "w")
        NSApp.mainMenu = main
        NSApp.windowsMenu = win
    }
}
