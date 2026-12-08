# The desk as a Mac app

> Build notes of the original desk. Names differ in Agent Desk: the app is "Agent Desk", port 8725, tmux socket `agentdesk` (see `CLAUDE.md`).

| | |
|---|---|
| Applies to | macOS 14 or later, Swift 6.4, SwiftTerm 1.99.3, tmux 3.8 |
| Built | 2026-11-16, by Claude Code at the owner's request |
| Status | works in the checks listed under "What was tested". Smoothness of the mouse wheel is not measured |

The app shows the desk page in a `WKWebView` (system WebKit). The terminal is a native view
(SwiftTerm's `LocalProcessTerminalView`) that sits over the page's terminal area. No browser runs.

## Open it, rebuild it, remove it

| Task | Command |
|---|---|
| Open | `desk`, or open `desk/app/Desk.app` |
| Open in the browser instead | `desk web` |
| Build or rebuild | `desk/app/build.sh` (release, about 40 s). `desk/app/build.sh debug` compiles faster. |
| Remove | `rm -r desk/app/Desk.app` (then `desk` opens the browser again). To drop the build files too: `rm -r desk/app/.build` |
| Remove the saved window frame | `defaults delete local.agent-desk` |

`build.sh` writes the project root into `Info.plist` (`DeskRoot`). The app works from any
location. If you move the project, build again. After a change in `desk/build/`, run
`python3 desk/build/build.py`. The app needs no rebuild for that, because it loads the page from the server.

## What happens at launch

1. The app runs `$SHELL -l -i -c 'DESK_NO_OPEN=1 bin/desk web'`. The login shell gives the server and
   the Claude sessions the owner's real `PATH` and variables. Finder gives an app only a bare environment.
2. `bin/desk web` starts the server if it is not running and prints a one-time sign-in link.
3. The same shell call prints its environment. The app uses it, minus `CLAUDECODE`, `CLAUDE_CODE_*`, and
   `TMUX*`, for the tmux client. This is the same clean-up `server.py` does.
4. The window loads the link. The server sets the cookie. A reload that gets 401 or 403 repeats these steps.

The app reads `DESK_PORT` (default 8724), `DESK_SOCK` (default `desk`), and `DESK_STATE`
(default `~/.local/state/agent-desk`) from its environment, as the server does.
`desk` passes them on with `open --env`.

Quitting the app stops only the app's own tmux client. The server and the Claude sessions keep running.

## How the page and the app talk

The page script is `desk/build/native.js`. `build.py` puts it right after `live.js`. It does nothing in a
browser. In the app it replaces `ensureTerm`, `connect`, `detach`, `showMsg`, `hideMsg`, `layoutTerm`,
`cellW`, and `sendSize`. It stands in a small object for xterm.js and the WebSocket, so the rest of
`live.js` runs unchanged.

Page to app, through `webkit.messageHandlers.desk.postMessage`:

| Message | Meaning |
|---|---|
| `attach {name, x, y, w, h, visible, slot?}` | show this session over the rectangle. `slot` is `"shell"` for the plain shell below Claude (name `s-<project>-<hash>`); with no slot the view is the Claude session (`d-<uuid>`). Two views can show at once, one for each slot |
| `rect {x, y, w, h, visible, slot?}` | the rectangle moved, or the page needs the view hidden |
| `detach {slot?}` | close the view. The session keeps running |
| `focus {slot?}` | give the keys to the terminal |
| `pathdone {id, handled}` | the answer to `pathclick`: the page opened a path (`handled`), or found none |
| `copy {text}` | write the text to the Mac pasteboard. The page sends it only when its own clipboard write is refused (a Shift-drag or Option-drag selection) |
| `pickfolder {id}` | open the folder picker (see "The folder picker"). `id` is a string of at most 64 characters |

App to page, through `window.__deskNative(message)`:

| Message | Meaning |
|---|---|
| `size {cols, rows, cellW}` | the terminal's size and the font's cell width |
| `exit {name, code}` | the tmux client ended. The page then does what `ws.onclose` does |
| `key {on}` | the window gained or lost the keys. The page uses it for `document.hasFocus()` |
| `termfocus {name}` | a click in the native terminal made it the first responder. The page blurs the field it had focused (a note) and polls |
| `folder {id, path}` | the answer to `pickfolder`. `path` is `null` when the picker was cancelled |
| `pathclick {id, name, row, col, ncols, rows}` | a Cmd+click in a native view. `rows` holds the rows around it: `{y, s, c, w, r}` (text, the cell of each UTF-16 unit, its width, wrapped). See "Cmd+click on a path" |

The page can send no command. The app accepts a session name that matches `^d-<uuid>$` and nothing else.
It then asks the server `GET /api/attach?name=...` with the sign-in token from `<state dir>/token`.
The server answers with the tmux argv. It applies the same checks as `/ws`. The app runs the argv only
if `argv[0]` is a `tmux` and the argv holds `attach-session` or `new-session`. The app also checks that the
message comes from the main frame at the desk's address. A shell view accepts only names of the form `s-<project>-<8 hex>`, a Claude view only `d-<uuid>`.

## Layout

- The page gets the real cell width of the native font before it loads. Iosevka Term 17 has a cell 8.5 pt wide.
  The pane is sized for 82 columns from that.
- The app reports the column count. If it is below 82, the page widens the pane by the missing cells, unless the width was set by hand.
- The work view has three columns (terminal, text pane, sessions column) and a 22 px title line above the terminal. With no session open the left area holds the page's notepad and the app shows no native view (tested 2026-11-16). The native view fills `#tbody`, so it starts below the title line.
- **Drag handle.** The page's handle between the terminal and the text pane changes the width of `#tbody`. The page posts a new `rect`, the app sets the view's frame, SwiftTerm resizes the pty, tmux follows, and the app reports `size {cols,rows}`. The page needs no other message. Tested 2026-11-16: a stored width of 560 px gave 62 columns, and removing it gave 82 again.
- **Click focus.** `DeskTerm.mouseDown` makes the view the first responder and calls `onClick`, which sends `termfocus`. Tested 2026-11-16 with the injected press of `drag`: `first=false` before it and `first=true` after, with the page's focused field blurred. Not tested with a real click or with the window not key.
- The native view fills the height of the pane, which runs from 10 px under the top to 10 px above the bottom of the window. Rows follow the height. At the 1360x860 test window it had 52 rows (44 before the work view change).
- The view hides while the page shows a message in the pane ("This session ended", "End this session?"),
  and while the project picker or the sessions panel overlaps it.
- The toast, the Sessions list, and the Feedback box sit over the text pane in the work view (`live.css`), so the native view does not cover them.

## The shell below Claude, Cmd+click on a path, dropped files

Added 2026-11-18. The code is in `Terminal.swift` (`DeskTerm`, `TermHost`), `App.swift` (message routing), and the page files `build/term2.js` and `build/paths.js`. The spec is in `desk/README.md`.

- **A second native view.** `AppDelegate` holds two `TermHost`s, `term` (Claude, slot `main`) and `shell` (slot `shell`). The page names the slot in `attach`, `rect`, `detach`, and `focus`. The shell view does not take the keys when it starts; the page asks (`focus` with the slot) or a click does.
  Both views run a tmux client with an argv that the server builds (`/api/attach`).
- **A flag for the page.** The boot script sets `window.__DESK_NATIVE.shell = true` (`App.swift`). The page uses a native shell view only when it sees the flag. An app built before 2026-11-18 lacks it (it ignored `slot` and refused the shell's name, so the shell area stayed blank), and the page then draws the shell itself with xterm.js. Found and fixed 2026-11-18.
- **Cmd+click on a path.** `DeskTerm.mouseDown` holds back a press with Cmd. `mouseUp` then sends `pathclick` to the page with the rows around the click (read with `terminalContentSnapshot(region: .viewport)`). The page asks the server which text is an existing path, opens it, and sends `pathdone`.
  When `handled` is false, or the page does not answer in 2 s, the app gives the held press and the release to SwiftTerm, so a link that Claude drew still opens. A Cmd+press that moves more than 4 pt goes to SwiftTerm at once. The app draws no underline and no hint.
- **Dropped files.** `DeskTerm` registers for `public.file-url`. `draggingEntered` and `performDragOperation` take file URLs, quote each path for the shell (a backslash before every ASCII character that is not plain; `$'...'` for a control character), and paste them with SwiftTerm's `pasteText`, which brackets the paste when the program asked for that.
  A file reference URL is turned into a path. `/private/...` is kept as it is. Why the drop was lost before: SwiftTerm's view registers for no drag types, and the native view covers the web view as a sibling, so AppKit refused the drop (see `desk/README.md`, "Drop a file on a terminal").
- **Test commands added** (`--test-script`): `info shell`, `focusview main|shell`, `dropfile [shell] P1|P2` (the code `performDragOperation` runs, on a private pasteboard), `hit [shell] COL ROW` (which view is under a cell, and whether it or a parent takes drops), `cmdclick [shell] COL ROW`.
  `type` and `key` are refused when the Claude terminal has the keys, so a test cannot send Claude a prompt.
- **Tested** 2026-11-18, in a debug build in a scratch folder (not installed), own instance on port 8771: see `desk/README.md`, "Shell below Claude, Cmd+click on paths, dropped files". Not tested: a drag from Finder with a mouse (AppKit's own routing), a Cmd+click by a hand, the release build, and the app in a visible window (the screen was locked, so the page was patched to run).

## Icon

`app/icon/icon-1024.png` is the master: option G5 (a mint plate with the pointing monitor, an 824 px rounded square on a transparent 1024 px canvas; see `desk/README.md`, "Icon G5"). `build.sh` makes `Desk.icns` from it with `sips` (16, 32, 128, 256, 512 px, @1x and @2x) and `iconutil`, writes it to `Contents/Resources/`, and sets `CFBundleIconFile` in `Info.plist`.
Rebuilt 2026-11-17 (release). The Dock caches icons: it may show the old one until the app restarts or `killall Dock`.

## Font

The terminal uses Iosevka Term 17 pt, as in Terminal.app's profile "cmux", with Iosevka Term Bold for bold text. If the font is missing, it uses the system monospace font. `DESK_FONT` (a font name, `menlo`, or `system`) and `DESK_FONT_SIZE` (points) override it.

## Keys

- Shift+Enter sends Esc, then Enter (a new line in Claude's prompt).
- Option is Meta. Option+b sends Esc b.
- Esc goes to the terminal.
- Cmd+C, Cmd+V, and Select All work through the Edit menu. Shift+drag selects text in the app when a program takes the mouse, and copies it when you let go. Cmd+C with no app selection does nothing.

## Scrolling

The owner's Claude Code runs in full-screen mode (`"tui": "fullscreen"`), and tmux has `mouse on`.
Claude asks for mouse reports, so tmux passes each wheel event on to Claude. Claude scrolls its own view
and redraws. The app does not scroll anything itself.

What limits smoothness:

1. **Whole lines.** A terminal moves in cells. SwiftTerm turns trackpad travel into whole lines
   (16 pt each). It cannot scroll by pixels.
2. **Claude's redraw.** Claude, not the app, decides how far one wheel event scrolls, and it redraws on each one.
3. **A cap on reports.** SwiftTerm sends at most 6 wheel reports in a burst and 100 per second. A fast flick is cut short.

The native renderer (Metal) removes the cost of xterm.js and the browser's compositor. It cannot remove limits 1 to 3.
We did not measure wheel scrolling. No hands were available, and the page cannot simulate a trackpad.
Judge it by use. Set `DESK_NO_METAL=1` to compare with the CPU renderer. `desk/tmux.conf` is unchanged.

## Copying text

- `/copy` inside a session works in the app. Claude runs `pbcopy` itself, so the clipboard is the Mac's. The test below confirms it.
- SwiftTerm already handles OSC 52 (the escape code for a clipboard write). `LocalProcessTerminalView.clipboardCopy` writes `NSPasteboard`.
  tmux does not pass the code on, because `set-clipboard` is `off` in `desk/tmux.conf`. The app has no OSC 52 code of its own.
- The **Copy last reply** panel (see `desk/README.md`, "Copying text") copies with `navigator.clipboard.writeText`. WKWebView accepted it in the test.
  If it refuses, the page posts `{type:'copy', text}`. `App.swift` writes the text to `NSPasteboard.general`. It takes a string of at most 2 million characters, from the main frame at the desk's address.
- Mouse: a plain drag goes to Claude Code, which selects, shows "Copied N chars", and copies. It scrolls its own view when the pointer is held on the top or bottom row, and then copies more than one screen.
  A Shift-drag or Option-drag (a block) selects in the app's terminal view (SwiftTerm), not in Claude. It copies the visible rows as drawn, with hard line breaks, and **the app copies it when you release the button** (`DeskTerm.mouseUp`).
- Cmd+C and Edit > Copy go to `DeskTerm.copy`. It copies the app's own selection and does nothing when there is none. SwiftTerm's own `copy(_:)` writes the clipboard even with no selection.
  Before 2026-11-16 that replaced the text Claude had just copied with an empty string.
- tmux also sends the copy to the app as OSC 52 (Claude runs `tmux load-buffer -w`), with the same text, and SwiftTerm writes it to the clipboard.

Tested 2026-11-16 (debug and release build, own instance, port 8742, `--test-script`): `drag` and `dragtext` send real `NSEvent`s to the view's `mouseDown`, `mouseDragged`, `mouseUp`.
- Plain drag over 12 rows, with motion events 3 ms, 8 ms and 16 ms apart: Claude's copy was whole (the full text; the first row lost only the indent before the press).
- Plain drag over 67 reply lines with the pointer held below the last row: 6,135 characters, no reply line missing.
- After a plain drag, `copy` (the Edit > Copy call) emptied the clipboard before the change (0 bytes). After the change the clipboard stayed at 1,094 characters.
- Shift-drag over 19 rows: the clipboard held the same 19 rows as `tmux capture-pane` (trailing spaces cut), without a Cmd+C. Option-drag put a 1,046-character block on the clipboard.
- A 6,135-character OSC 52 write (`tmux load-buffer -w`) reached the clipboard unchanged.
Not tested: a drag by a hand, Terminal.app, and a drag over text that is changing.

## The folder picker

A project's folder is set on the page (`desk/README.md`, "The folder of a project"). In the app the page sends `pickfolder {id}`. `App.swift` opens an `NSOpenPanel` as a sheet on the window:
folders only, no files, one choice, new folders allowed, starting in `~/Projects`. It answers `folder {id, path}`. The app does not judge the path. The page checks it with the server
(`GET /api/folders?check=1`), and the server checks it again at each start. Only the main frame at the desk's address can send the message.

Test commands: `pickfolder PATH` answers the next picker with PATH and opens nothing (`pickfolder` alone goes back to the real picker). `pickinfo` prints the open picker's settings.
`pickok` ends the open picker with OK (it returns the folder the panel shows). `pickcancel` presses Cancel.
Tested 2026-11-16 (debug build, port 8743): the sheet showed with folders only and `~/Projects` as the start; cancel gave a null path; `pickok` gave `~/Projects`; fixed answers went through the page. Not tested: a hand choosing a folder.

## Test-only launch option

`Desk --test-script FILE` runs the commands in FILE after the page loads. The page cannot start it. Commands:
`sleep`, `js`, `jsfile`, `waitjs`, `type`, `key`, `title`, `info`, `appearance`, `png`, `sh`, `pbset`, `copy`, `drag`, `dragtext`, `focusview`, `dropfile`, `hit`, `cmdclick`, `pickfolder`, `pickinfo`, `pickok`, `pickcancel`, `menu`, `quit`.
`drag C1 R1 C2 R2 [STEPS [MS]] [holdS] [shift] [opt]` drags in the terminal view. `dragtext FIRST|LAST[@N]|STEPS|MS|MODS` finds the rows from `tmux capture-pane`.
`DESK_LOG_MOUSE=FILE` writes every mouse report the view sends to tmux.
`png` calls `screencapture -l <window id>`. The header of `Sources/Desk/TestRunner.swift` lists them.
`key` posts real key events through the app's event queue.

## Dark mode

Since 2026-11-22 the app forces no appearance. The window, the web view, and the native terminals follow the system's light or dark setting. `Look.light` and `Look.dark` in `Terminal.swift` are the two terminal palettes (the same as `TERM_LIGHT` and `TERM_DARK` in `build/live.js`); `DeskTerm` picks one from `effectiveAppearance` and redraws in `viewDidChangeEffectiveAppearance`. The test command `appearance dark|light|system` sets `NSApp.appearance` by hand, and `info` prints the native view's colours and appearance. Tested in a debug build in a scratch folder: see "Dark mode and subtasks, 2026-11-22" in `desk/README.md`. **Rebuild with `desk/app/build.sh` (with the app closed) to get this in the installed `Desk.app`; the installed copy was not rebuilt.**

## The window title and the Computer menu item

Added 2026-11-23. The installed `Desk.app` has neither until it is built again with `desk/app/build.sh` (with the app closed).

- **Title.** `App.swift` observes `WKWebView.title` with key-value observing (`titleObs`) and sets `window.title` to it. An empty title is "Desk". The page sets `document.title` (`build/wintitle.js`): `Desk` on home, `<project> — Desk` on an Overview, `<project> → <thread> — Desk` on a thread, `<project> → <thread> → <session title> — Desk` with a session open. The window has a title bar (`.titled`), so this is the `NSWindow` title that the accessibility API reads. ActivityWatch uses that API. Before, the title was "Desk" for good.
- **Menu item.** **View > New Computer session**, Cmd+K, calls `AppDelegate.computer(_:)`. It makes the web view the first responder, then calls `window.__deskComputer()` (page code in `build/computer.js`), as **Go to…** (Cmd+P) calls `window.__deskGoto()`. The menu takes the key even while the native terminal has the keys. The page ignores Cmd+K itself in the app (`NATIVE`), so one press starts one session.
- **Test command.** `title` prints the window's title (`TestRunner.swift`).
- **Tested** 2026-11-23, in a debug build in a copy of the sources in the scratch area (bundle id `local.agent-desk-test-cb`, executable `DeskTestCB`; the installed app was not touched): `title` printed `Desk`, then `computer → Session 23 Nov, 02:14 — Desk` after a click on the Computer button, then `Desk` after Home. `key cmd-k` started a session, and `menu` lists `New Computer session [k]`. Not tested: a read of the title through System Events (`osascript` was refused: no assistive access for the calling process), a screenshot of the window (`png` failed: "could not create image from window"), a release build, and a press of Cmd+K by a hand.

## What was tested

All on 2026-11-16, on a separate instance (port 8732, tmux socket `desk-test-b`), with the debug build,
unless noted. The app started with a bare environment (`env -i`), as Finder would start it.

- The app started the server through the login shell, signed in, and loaded the page. The server kept running after the app quit.
- A new session opened in the native view at 82 columns. Claude Code drew in light colours. The screenshot shows it.
- Typed text reached Claude (`capture-pane` showed `zzz`). Shift+Enter made a second line. Esc sent `^[`. Option+b sent `^[b`. Tab and plain Enter worked.
  The key bytes were read from a `cat -v` session in tmux.
- `#{session_attached}` was 1 while the view showed a session, and 0 after Close pane. Reopening from the sessions panel set it to 1 again.
- End session hid the native view, showed the page's question, and then showed "This session ended". The session was gone from tmux.
- Cmd+V pasted. Cmd+R reloaded the page, and the page attached the same session again. The menu has the items you asked for.
- The sessions panel stayed fully visible beside the terminal.
- The browser path (`desk web`) worked in Chrome through Playwright: xterm.js, 82 columns, typing, Close pane, reopen, End session.
- `desk` opened the app when `Desk.app` exists. `DESK_NO_OPEN=1 desk` and `desk web` still print the link.
- Release build, 30 s with one session open and idle: the app used 0.0 % CPU and 53 MB (`top` memory column), 88 MB resident (`ps`).
  The three WebKit helper processes (GPU, Network, WebContent) used 0.0 % CPU and 91 MB resident together.

- 2026-11-16, release build, own instance (port 8733): the work view layout, minimize, close, the working-session question, notes, and Feedback worked in the app. See `desk/README.md`, "Work view, scratchpad, feedback".

## Not tested

- The mouse wheel, trackpad scrolling, and a drag selection by a hand (injected drags were tested, see "Copying text").
- Cmd+C out of the terminal, and paste into the notes.
- A window narrower than the page needs, where the pane has fewer than 82 columns. The code that widens the pane for a short column count did not run.
- A sign-in after the token file changed (the 401 path).
- Launch from Finder or the Dock. The tests used `open` through `desk` and a bare-environment start from a shell.
- The Dock may keep the old (default) icon until the app restarts or `killall Dock`. The icon is tested only by reading the built `.icns` back with `iconutil`, not in the Dock.
- Energy use under a streaming load.

## Limits and known differences

- The page's edits live on the server (`edits.json`, see `desk/README.md`, "Where edits live"), so the app and the browser show the same desk. WebKit's local storage keeps only an offline copy. A first launch after this change uploads the app's old `desk-edits-v4` copy if the server has none. Tested once with the app against a test server (an edit in the app reached Chrome, and an edit in Chrome reached the app).
- A tmux server that the app's client creates gets the login shell's environment. The server's own environment is the same when the app started it. It can differ if the server runs from another shell.
- `native.js` copies the logic of `ws.onclose` from `live.js` (the "session ended or link lost" decision). If that logic changes in `live.js`, change `nClosed` in `native.js` too.
- The app does not count towards the server's `MAX_TERMINALS` limit of 12.
- The app is signed with the Apple Development certificate (see `build.sh`, `DESK_SIGN`). It is not notarised.

## Files

| File | Purpose |
|---|---|
| `Package.swift`, `Sources/Desk/` | the Swift package. `Config`, `Startup` (server and login shell), `Terminal` (native view, argv fetch), `App` (window, web view, menu, keys, folder picker), `TestRunner` |
| `build.sh` | builds and assembles `Desk.app`, and makes its icon |
| `icon/` | the icon source, the master PNG, and the script that makes it |
| `../build/native.js` | the page side |
| `../server.py` | one added route, `GET /api/attach` |
| `../../bin/desk` | opens the app, or the browser with `desk web` |
