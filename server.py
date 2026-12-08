#!/usr/bin/env python3
"""The desk server: serves the desk page and puts real Claude Code sessions in it.

Start it with `agentdesk`, not directly. `agentdesk` also signs the browser in. It needs Python 3.9 or newer and aiohttp (install.sh makes a venv for it).

What it does
  - Serves static/ (the page, xterm.js) and /data.js, the built-in project list (data.js here: Agent Desk and Scratch, in the area "Other").
  - POST /api/start  prepares a Claude session for one project: a new one, or a resume by id. {engine: "agy"} starts an Antigravity session instead
                     (agy.py; only the Antigravity button of the work view sends it). A resume uses the engine the session had.
  - GET  /ws         a WebSocket carrying one terminal. The session runs inside tmux, on the
                     desk's own tmux server (socket "agentdesk"), so it outlives the page and this server.
                     Attach from Terminal.app with:  tmux -L agentdesk attach -t d-<session id>
  - GET  /api/sessions  the sessions tmux holds, with the state the hooks recorded, and the sessions
                     the sleep sweeper ended (asleep: true, state "asleep").
                     Also "waved" (waved marks) and "recent": sessions that ended, were waved, or slept in the last 7 days
                     (10 at most) and have a transcript, for the "Recent" group of the sessions list. Ended sessions are
                     recorded in STATE/ended.json (POST /api/stop, or a session that ended by itself).
  - POST /api/keep   turn sleep off, or on again, for one live session.
  - GET/PUT /api/notes  the scratchpad of one thread (or of a project's overview): dated notes in one markdown
                     file, STATE/notes/<project id>/<thread id>.md (overview: _overview.md).
  - POST /api/note: `agentdesk note` adds a dated
                     note to the scratchpad of the calling session's thread. GET /api/briefs, /api/brief?sid=: the briefs that sessions got (brief.py).
  - GET/PUT /api/notes?...&who=claude  Claude's own notepad of the same thread (STATE/notes/<project>/<thread>.claude.md). `agentdesk note` writes there.
  - GET/PUT /api/tasks?project=&thread=  the task list of one thread: STATE/tasks/<project>/<thread>.json, with a revision. GET /api/tasks with no
                     query answers the counts of every thread {"<project>/<thread>": [done, total]}. POST /api/task: `agentdesk task add [--under]`,
                     `agentdesk task start` and `agentdesk task done` from inside a desk session; they change only the calling session's own thread.
                     A task is {id, text, done, state: open|active|done, sub?: parent id}; one level of subtasks.
  - POST /api/wave   says goodbye to a session for now: ends it like /api/stop, keeps the transcript, records the time in STATE/waved.json.
                     /api/sessions lists the waved sessions. Starting (resuming) a session clears its mark.
  - POST /api/feedback  appends one line to STATE/feedback.md.
  - GET /api/tour, POST /api/tour {tour: "home"|"project", seen: bool}  which first-run tours the user has seen: STATE/tour.json. Not in edits.json,
                     so "Reset edits" does not bring the tours back.
  - GET/POST /api/shell  a plain zsh below the Claude terminal, one for each project, in its own tmux session (s-<project>-<hash>) in the project's
                     folder. Never a Claude session: it is in no list and no count, and the sleep sweeper never sees it. /ws and /api/attach take its name.
  - POST /api/paths  read-only: for text from a terminal that starts with "/" or "~/", the longest start of it that is an existing path (paths hold spaces).
  - POST /api/open   open an existing path as `open <path>` does (a folder in Finder, a file in its default app). Argument list, no shell. A thing that
                     runs when opened (an app, a script) is shown in Finder instead. DESK_OPEN_BIN replaces /usr/bin/open, for tests.
  - GET/PUT /api/edits  the page's edit store (status lines, thread fields, moved sessions, layout): STATE/edits.json,
                     with a revision number; a stale PUT gets 409.
  - GET /api/replies?name=d-<id>[&rev=<rev>]  the last 10 replies of one session, as written (raw markdown), read from its transcript
                     (replies.py). Each reply joins the text blocks of one turn. `rev` unchanged: answers {rev, unchanged: true}.
  - POST /api/catchup {sids, key?, mark?}  "Where we were": the last reply of each session, read from its transcript (catchup.py). Also keeps when the
                     user last looked at a thread (STATE/catchup-seen.json). POST /api/titles {sids, rev?}: the last custom-title and ai-title of each session.
  - GET /api/folders?path=<folder>[&check=1]  read-only: says whether a session may run in the folder, and lists its sub-folders
                     (two levels deep at most). 400 with the rule that refuses it. See "which folders a session may start in".
  - GET /api/auto    read-only live facts per project: the status line from its LOG.md, the age of its
                     newest transcript, and sessions that began outside the desk.
  - POST /api/discard {name}  end a session that never got a prompt (no transcript, not working) and forget it: the New session button on home calls it when you leave.
                     POST /api/hook {name, ev}: hook.sh reports a prompt or a finished turn.
                     GET /api/log?from=&to=: the day log (daylog.py, STATE/log/YYYY-MM-DD.jsonl). DESK_CLAUDE_BIN replaces the claude program, DESK_AGY_BIN the agy program, and DESK_AGY_HOME agy's state folder, for tests.
  - Sleep: a background task ends a session that is idle or finished, has no client, has seen no hook
    event and no client input for DESK_SLEEP_MIN minutes (default 30, 0 = off), and has no background work. See README.

Limits it enforces
  - Listens on 127.0.0.1 only. Rejects any request whose Host or Origin is not this server.
  - Every request needs the sign-in cookie. `agentdesk` grants it through a one-time code.
  - The page cannot send a command. It names a project id (data.js, or added on the desk) and a session id.
    A project's folder comes from data.js or from edits.json (set on the desk). It is checked each time it is used.
    The server builds the command itself, and it is always the claude program, or the agy program for an Antigravity session.
  - It writes nothing in a project folder (the Scratch folder is its own). Its own files, notes included, are in ~/.local/state/agentdesk.
"""
import asyncio, fcntl, hashlib, hmac, itertools, json, os, pty, re, secrets, shutil, signal, struct, subprocess, sys, termios, time, unicodedata, uuid
from pathlib import Path
from aiohttp import web, WSMsgType
import brief, replies      # brief.py: the text that tells Claude its thread.
import search              # search.py: full-text search in session transcripts (Cmd+P)
import catchup             # catchup.py: "Where we were" (the last reply of a session) and the titles Claude Code wrote
import agy                 # agy.py: Antigravity sessions (the engine "agy"): the conversation id, agy's store, how to start it
import daylog              # daylog.py: the day log (STATE/log/YYYY-MM-DD.jsonl) and `agentdesk log`

# ---- identity: the name, ids, and defaults of this desk. The Mac app (app/build.sh, app/Sources/Desk/Config.swift) and bin/agentdesk repeat these. ----
APP_NAME = "Agent Desk"
APP_ID = "agentdesk"             # tmux socket, state folder, CLI name
DEFAULT_PORT = 8725

HOME = Path.home()
DESK = Path(__file__).resolve().parent
STATIC = DESK / "static"
DATA_JS = DESK / "data.js"          # the built-in projects (Agent Desk, Scratch). The server fills in their folders when it serves the file.
CONF = DESK / "tmux.conf"
HOOK = DESK / "hook.sh"
LAUNCH = DESK / "launch.sh"
STATE = Path(os.environ.get("DESK_STATE") or HOME / ".local/state" / APP_ID)
PORT = int(os.environ.get("DESK_PORT", str(DEFAULT_PORT)))
SOCK = os.environ.get("DESK_SOCK", APP_ID)
HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
ORIGINS = {f"http://{h}" for h in HOSTS}
COOKIE = f"desk_{PORT}"
ALLOWED_ROOT = HOME.resolve()          # a project folder lies under the home folder (see folder_check)
SCRATCH = STATE / "scratch"          # the folder of the built-in project "scratch". Made on demand. It is the one hidden folder a session may use.
CLAUDE_PROJECTS = Path(os.environ.get("DESK_CLAUDE_PROJECTS") or HOME / ".claude/projects")    # DESK_CLAUDE_PROJECTS: tests only


def find_program(name, env_var=None):
    """The path of a program, or "". Finder starts apps with a bare PATH, so look in the usual places, then ask a login shell."""
    if env_var and os.environ.get(env_var):
        p = os.environ[env_var]
        return p if os.access(p, os.X_OK) else ""
    extra = [str(HOME / ".local/bin"), str(HOME / ".claude/local"), "/opt/homebrew/bin", "/usr/local/bin", str(HOME / ".npm-global/bin")]
    found = shutil.which(name, path=os.pathsep.join(extra + os.environ.get("PATH", "").split(os.pathsep)))
    if found:
        return found
    try:
        r = subprocess.run(["/bin/zsh", "-lc", f"command -v {name}"], capture_output=True, text=True, timeout=10, stdin=subprocess.DEVNULL)
        out = r.stdout.strip().splitlines()
        if out and out[-1].startswith("/") and os.access(out[-1], os.X_OK):
            return out[-1]
    except (OSError, subprocess.SubprocessError):
        pass
    return ""


TMUX = find_program("tmux", "DESK_TMUX_BIN")
CLAUDE = find_program("claude", "DESK_CLAUDE_BIN")        # DESK_CLAUDE_BIN: tests only (a stub that is not Claude)
MISSING = [n for n, v in (("claude", CLAUDE), ("tmux", TMUX)) if not v]    # reported by GET /api/sessions ("missing"); the page shows a bar

NOTES_DIR = STATE / "notes"
NOTES_MAX = 256 * 1024          # bytes of one notes file
SMALL_BODY = 64 * 1024          # every other route
WAVED_FILE = STATE / "waved.json"
WAVED_MAX = 5000                # waved marks kept (the oldest go first)
ENDED_FILE = STATE / "ended.json"
ENDED_MAX = 200                 # ended records kept (the oldest go first)
RECENT_DAYS = 7                 # the "Recent" group of the sessions list: ended, waved, or asleep within this many days
RECENT_MAX = 10                 # ... and at most this many
TASKS_DIR = STATE / "tasks"
TASKS_N = 100                   # tasks in one thread
TASK_LEN = 300                  # characters in one task
TASK_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,24}")
TASK_STATES = ("open", "active", "done")
WHO = ("user", "claude")        # whose notepad: the user's, or Claude's own
EDITS_FILE = STATE / "edits.json"
EDITS_MAX = 1024 * 1024         # bytes of the edit store (the object E of the page)
BIG_BODY = {"/api/notes", "/api/edits"}      # routes with a body cap of their own
# The Feedback button appends one line here. DESK_FEEDBACK is for tests.
FEEDBACK = Path(os.environ.get("DESK_FEEDBACK") or STATE / "feedback.md")
FEEDBACK_HEAD = f"# {APP_NAME} feedback\n\nYour notes on the desk, one line each, written by the Feedback button.\n\n"
THREAD_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
PROJECT_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
TS_RE = re.compile(r"\d{4}-\d\d-\d\d \d\d:\d\d")
NOTE_HEAD_RE = re.compile(r"## (\d{4}-\d\d-\d\d \d\d:\d\d)[ \t]*")
ESC_HEAD_RE = re.compile(r"\\*## \d{4}-\d\d-\d\d \d\d:\d\d[ \t]*")
STATE_KEY, STATE_AT_KEY = "Where it stands:", "State updated:"
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
NAME_RE = re.compile(r"d-" + UUID_RE.pattern)
# A plain shell below the Claude terminal: one tmux session for each project, named s-<project id, cleaned>-<8 hex of its hash>.
# It is never a Claude session. live_sessions(), the sleep sweeper, /api/stop, /api/wave, /api/keep, /api/seen and /api/note only
# accept NAME_RE names, so a shell is never listed, counted, put to sleep, or waved. Only /ws and /api/attach take both kinds.
SHELL_RE = re.compile(r"s-[A-Za-z0-9_-]{1,40}-[0-9a-f]{8}")
SHELL_PROG = "/bin/zsh"
VENDOR = {"xterm.js": "text/javascript", "xterm.css": "text/css", "addon-fit.js": "text/javascript"}
MAX_TERMINALS = 12
RUN_QUIET_S = 25      # a "run" state with no screen output for this long is shown as "turn"
RECENT_S = 90         # a transcript changed this recently is likely open in another terminal
try:
    SLEEP_MIN = max(0.0, float(os.environ.get("DESK_SLEEP_MIN", "30") or 0))   # 0 turns sleep off
except ValueError:
    SLEEP_MIN = 30.0
SLEEP_TICK_S = max(2.0, min(30.0, SLEEP_MIN * 60 / 4)) if SLEEP_MIN else 30.0
AGENT_STALE_S = 2 * 3600   # a subagent mark older than this is ignored: its Stop hook never fired
# Processes under claude that do not count as work: caffeinate is claude's own power assertion.
NOT_WORK = {"caffeinate"}

# Claude sessions must not inherit the variables of a Claude session that started this server.
CLEAN_ENV = {k: v for k, v in os.environ.items()
             if not (k == "CLAUDECODE" or k.startswith("CLAUDE_CODE_") or k.startswith("TMUX"))}
CLEAN_ENV.update(TERM="xterm-256color", COLORTERM="truecolor")
CLEAN_ENV.setdefault("LANG", "en_US.UTF-8")

PENDING = {}          # name -> launch spec, between POST /api/start and the first attach
WAVED = {}            # session id -> epoch the user waved goodbye. Saved in STATE/waved.json. Resuming clears it.
ENDED = {}            # session id -> {at, pid, title}: ended by Close, or ended by itself, with a transcript. Saved in STATE/ended.json. Resuming clears it.
META = {}             # name -> {pid, sid, title, created, keep?, asleep?}; saved in STATE/sessions.json
                      #   asleep = {"at": epoch, "last": "idle"|"turn"}: put to sleep by the sweeper
                      #   keep   = true: never put this session to sleep
CHANGED = {}          # name -> epoch the server saw the state change, or first saw a session with no @desk_state_at stamp
SINCE = {}            # name -> (state, epoch the server first saw it): "how long in this state"
SKIPPED = {}          # name -> why the sweeper did not end it (for the log)
ASKING = set()        # names whose last known state is "ask"
OWN = {}             # name -> when this server last saw the session in its own tmux
OPEN_TERMINALS = 0


# ---------- small helpers ----------
def err(status, msg, **extra):
    return web.json_response({"error": msg, **extra}, status=status)


def load_token():
    STATE.mkdir(parents=True, exist_ok=True)
    os.chmod(STATE, 0o700)
    f = STATE / "token"
    if not f.exists():
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        os.write(fd, secrets.token_urlsafe(32).encode()); os.close(fd)
    return f.read_text().strip()


def save_meta():
    tmp = STATE / "sessions.json.tmp"
    tmp.write_text(json.dumps(META, indent=1))
    os.chmod(tmp, 0o600)
    tmp.replace(STATE / "sessions.json")


def save_waved():
    if len(WAVED) > WAVED_MAX:
        for k in sorted(WAVED, key=WAVED.get)[:len(WAVED) - WAVED_MAX]: WAVED.pop(k, None)
    write_private(WAVED_FILE, json.dumps(WAVED, indent=1).encode())


def load_waved():
    try:
        d = json.loads(WAVED_FILE.read_text())
        if isinstance(d, dict):
            WAVED.update({k: int(v) for k, v in d.items() if isinstance(k, str) and UUID_RE.fullmatch(k) and isinstance(v, (int, float))})
    except (OSError, ValueError):
        pass


def save_ended():
    cut = time.time() - RECENT_DAYS * 86400
    for k in [k for k, v in ENDED.items() if v["at"] < cut]: ENDED.pop(k, None)
    if len(ENDED) > ENDED_MAX:
        for k in sorted(ENDED, key=lambda k: ENDED[k]["at"])[:len(ENDED) - ENDED_MAX]: ENDED.pop(k, None)
    write_private(ENDED_FILE, json.dumps(ENDED, indent=1).encode())


def load_ended():
    try:
        d = json.loads(ENDED_FILE.read_text())
        if isinstance(d, dict):
            for k, v in d.items():
                if isinstance(k, str) and UUID_RE.fullmatch(k) and isinstance(v, dict) and isinstance(v.get("at"), (int, float)):
                    ENDED[k] = {"at": int(v["at"]), "pid": str(v.get("pid") or "")[:64], "title": str(v.get("title") or "")[:80]}
    except (OSError, ValueError):
        pass


def note_ended(sid, meta):
    """Remember that this session ended and can be resumed (it has a transcript), so the sessions list can show it under "Recent"."""
    if sid in WAVED or transcript(sid) is None:
        return
    meta = meta or {}
    ENDED[sid] = {"at": int(time.time()), "pid": str(meta.get("pid") or "")[:64], "title": str(meta.get("title") or "")[:80]}
    try: save_ended()
    except OSError as e: print(f"desk: could not save ended.json: {e!r}", flush=True)


def load_meta():
    try:
        META.update(json.loads((STATE / "sessions.json").read_text()))
    except (OSError, ValueError):
        pass


def builtin_dir(pid, given=""):
    """The folder of a built-in project: Agent Desk is the folder this server runs from, Scratch is STATE/scratch. Any other id keeps `given`."""
    return str(DESK) if pid == "agent-desk" else str(SCRATCH) if pid == "scratch" else given


def builtin_data():
    """The object of data.js (the built-in projects), with the folders filled in for this user."""
    txt = DATA_JS.read_text()
    d = json.loads(txt[txt.index("{", txt.index("window.DESK")):txt.rindex("}") + 1])
    for p in d.get("projects", []):
        p["dir"] = builtin_dir(p.get("id"), p.get("dir", ""))
    return d


_proj = {"mtime": 0, "dirs": {}, "names": {}}      # data.js part: {id: folder}, {id: name}
def project_dirs():
    """{project id: folder} for every project the desk knows: the built-in projects in data.js (re-read when the file changes),
    plus the projects the user added on the desk, with the folders set in the edit store (edits.json, re-read when its
    time or size changes). Precedence: a folder set on the project (`p.<id>.dir`), then the one in its added-project
    record (`layout.added`), then data.js. A folder is only a string here. It is checked each time it is used (folder_check)."""
    try:
        m = DATA_JS.stat().st_mtime
        if m != _proj["mtime"]:
            txt = DATA_JS.read_text()
            d = json.loads(txt[txt.index("{", txt.index("window.DESK")):txt.rindex("}") + 1])
            _proj.update(mtime=m, dirs={p["id"]: builtin_dir(p["id"], p.get("dir", "")) for p in d.get("projects", [])},
                         names={p["id"]: p.get("name", "") for p in d.get("projects", [])})
    except (OSError, ValueError):
        pass
    dirs, names = dict(_proj["dirs"]), dict(_proj["names"])
    try:
        _, ed = edits_load()
    except ValueError:
        ed = None
    if isinstance(ed, dict):
        lay = ed.get("layout")
        for a in (lay.get("added") if isinstance(lay, dict) and isinstance(lay.get("added"), list) else []):
            if isinstance(a, dict) and isinstance(a.get("id"), str) and PROJECT_RE.fullmatch(a["id"]):
                dirs.setdefault(a["id"], ""); names.setdefault(a["id"], "")
                if isinstance(a.get("dir"), str) and a["dir"].strip():
                    dirs[a["id"]] = a["dir"].strip()
        pe_ = ed.get("p")
        for pid, e in (pe_.items() if isinstance(pe_, dict) else []):
            if pid in dirs and isinstance(e, dict):
                if isinstance(e.get("dir"), str) and e["dir"].strip():
                    dirs[pid] = e["dir"].strip()
                if isinstance(e.get("name"), str) and e["name"].strip():
                    names[pid] = e["name"].strip()
    _proj["names"] = names
    return dirs


# ---------- which folders a session may start in ----------
# One rule, used by every route that takes a folder: the project's folder at start, the folder of a resumed session,
# the folder list, the live facts. A folder is allowed when all of these hold:
#   - it has no ";", and it is an absolute path or starts with "~/"
#   - it lies under the home folder (the home folder itself is not allowed)
#   - no part of it, below home, begins with a dot (~/.claude, ~/.ssh, ~/code/x/.git ...)
#   - it is not under ~/Library
#   - it exists and is a folder (folder_check(..., must_exist=False) skips this one)
# The path as given and the path after links are followed must both pass. Names are compared without case, because the
# disk ignores case. Each excluded folder is also compared by identity (samefile) with every parent of the folder.
HOME_RAW = Path(os.path.expanduser("~"))
HOME_REAL = HOME_RAW.resolve()
BANNED = [(HOME_REAL / "Library", "~/Library", "Folders under ~/Library are not allowed.")]
DIR_MAX = 1024


def _fold(parts):
    return [unicodedata.normalize("NFC", x).casefold() for x in parts]


def rule_problem(p):
    """Why the absolute path p (no links followed) is refused, or ""."""
    pp = _fold(p.parts)
    for home in (HOME_RAW, HOME_REAL):
        hp = _fold(home.parts)
        if pp[:len(hp)] == hp:
            rel, relf = p.parts[len(hp):], pp[len(hp):]
            break
    else:
        return f"The folder is outside your home folder ({HOME_REAL}). Choose a folder inside it."
    if not rel:
        return "The home folder itself is not allowed. Choose a folder inside it."
    if any(x.startswith(".") for x in rel):
        return "Hidden folders (a name that starts with a dot, such as ~/.claude or ~/.ssh) are not allowed."
    for b, _, msg in BANNED:
        bf = _fold(b.parts[len(HOME_REAL.parts):])
        if relf[:len(bf)] == bf:
            return msg
    return ""


def norm_dir(d):
    """The folder as an absolute path with ~ expanded and . and .. removed. Links are not followed."""
    d = d.strip()
    if d == "~" or d.startswith("~/"):
        d = str(HOME_RAW / d[2:])
    return os.path.normpath(d) if os.path.isabs(d) else ""


def is_scratch(p):
    """True when path p is the Scratch folder (STATE/scratch) or lies under it."""
    for sr in {Path(os.path.normpath(SCRATCH)), SCRATCH.resolve()}:
        if p == sr or sr in p.parents:
            return True
    return False


def folder_check(d, must_exist=True):
    """(real path, "") when a session may run in folder d, else (None, reason). The reason names the rule."""
    if not isinstance(d, str) or not d.strip():
        return None, "No folder is set."
    if len(d) > DIR_MAX or "\x00" in d:
        return None, "The folder path is not valid."
    if ";" in d:
        return None, "The folder path has a semicolon (;). The desk does not allow it."
    lex = norm_dir(d)
    if not lex:
        return None, "The folder path must start with / or ~/."
    try:
        real = Path(lex).resolve()
    except (OSError, RuntimeError):
        return None, "The folder path cannot be read."
    if ";" in str(real):
        return None, "The folder path has a semicolon (;). The desk does not allow it."
    if not (is_scratch(Path(lex)) and is_scratch(real)):         # the Scratch folder is the one place the home-folder rules do not apply to
        for p in (Path(lex), real):
            why = rule_problem(p)
            if why:
                return None, why + (f" The path leads to {real}." if p is real and str(real) != lex else "")
    for anc in [real, *real.parents]:                  # an excluded folder reached under another spelling of its name
        if len(anc.parts) <= len(HOME_REAL.parts):
            break
        for b, _, msg in BANNED:
            try:
                if os.path.samefile(anc, b):
                    return None, msg
            except OSError:
                pass
    if must_exist:
        if not real.exists():
            return None, f"This folder does not exist: {lex}"
        if not real.is_dir():
            return None, f"This is a file, not a folder: {lex}"
    return str(real), ""


def inside_projects(d):
    """The real path of folder d when a session may run in it (see folder_check), else None."""
    return folder_check(d)[0]


def transcript(sid):
    """The file that proves a session can be resumed. A Claude session: its transcript under ~/.claude/projects. An Antigravity session: the transcript
    of its agy conversation, which exists after the first prompt (agy.py). The callers that only test "is there one" work for both."""
    if agy.known(sid):
        return agy.transcript(sid)
    hits = list(CLAUDE_PROJECTS.glob(f"*/{sid}.jsonl"))
    return hits[0] if hits else None


def agy_gc(sid):
    """An Antigravity session that ended with no conversation in agy's store (no prompt was sent) has nothing to resume: forget it."""
    if agy.known(sid) and transcript(sid) is None:
        agy.forget(sid)


_tx = {}      # sid -> (checked at, exists): a short cache, because the page asks every 3 s
def has_transcript(sid):
    now = time.time()
    c = _tx.get(sid)
    if c and now - c[0] < 30:
        return c[1]
    ok = transcript(sid) is not None
    if len(_tx) > 500: _tx.clear()
    _tx[sid] = (now, ok)
    return ok


def recent_rows(live_names):
    """The "Recent" group: sessions that are not on, can be resumed (a transcript exists), and ended, were waved, or went to sleep
    within RECENT_DAYS days. Newest first, RECENT_MAX at most. A waved session has no project here: the page finds it from its own rows."""
    cand = {}
    for sid, at in WAVED.items():
        cand[sid] = {"sid": sid, "pid": "", "title": "", "at": at, "why": "waved"}
    for n, m in META.items():
        a = m.get("asleep")
        if a and NAME_RE.fullmatch(n):
            cand.setdefault(n[2:], {"sid": n[2:], "pid": m.get("pid", ""), "title": m.get("title", ""), "at": a.get("at", 0), "why": "asleep"})
    for sid, e in ENDED.items():
        cand.setdefault(sid, {"sid": sid, "pid": e["pid"], "title": e["title"], "at": e["at"], "why": "ended"})
    cut = time.time() - RECENT_DAYS * 86400
    out = []
    for r in sorted(cand.values(), key=lambda r: -r["at"]):
        if r["at"] < cut or "d-" + r["sid"] in live_names or not has_transcript(r["sid"]):
            continue
        out.append(r)
        if len(out) >= RECENT_MAX:
            break
    return out


def read_transcript_facts(f):
    """(folder the session ran in, its last permission mode). bin/p resumes the same way."""
    cwd = mode = None
    try:
        with open(f, errors="replace") as fh:
            for line in fh:
                if cwd is None:
                    m = re.search(r'"cwd":"([^"]+)"', line)
                    if m: cwd = m.group(1)
                if '"permission-mode"' in line:
                    m = re.search(r'"permissionMode":"(\w+)"', line)
                    if m: mode = m.group(1)
    except OSError:
        pass
    return cwd, mode


def settings_file():
    """Hooks for desk sessions only, passed per launch with --settings. ~/.claude is not changed."""
    def h(ev): return [{"hooks": [{"type": "command", "command": f"{HOOK} {ev}", "timeout": 5}]}]
    f = STATE / "claude-settings.json"
    f.write_text(json.dumps({"hooks": {
        "SessionStart": h("idle"), "UserPromptSubmit": h("run"), "PostToolUse": h("run"),
        "Stop": h("turn"), "Notification": h("note"),
        "SubagentStart": h("agent_start"), "SubagentStop": h("agent_stop")}}, indent=1))
    return str(f)


async def tmux(*args, timeout=6):
    p = await asyncio.create_subprocess_exec(
        TMUX, "-u", "-L", SOCK, "-f", str(CONF), *args,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=CLEAN_ENV)
    try:
        out, e = await asyncio.wait_for(p.communicate(), timeout)
    except asyncio.TimeoutError:
        p.kill(); return 1, "", "tmux timed out"
    return p.returncode, out.decode("utf-8", "replace"), e.decode("utf-8", "replace")


async def live_sessions():
    rc, out, _ = await tmux("list-sessions", "-F",
                            "#{session_name}\t#{@desk_state}\t#{window_activity}\t#{session_attached}\t#{@desk_state_at}\t#{session_activity}")
    rows, now = [], time.time()
    for line in out.splitlines() if rc == 0 else []:
        parts = (line.split("\t") + ["", "", "", "", "", ""])[:6]
        name, st, act, att, stamp, sact = parts
        if not NAME_RE.fullmatch(name):
            continue
        st = st if st in ("run", "turn", "ask", "idle") else "idle"
        if st == "run" and act.isdigit() and now - int(act) > RUN_QUIET_S:
            st = "turn"          # no Stop hook fires when a turn is interrupted with Esc
        (ASKING.add if st == "ask" else ASKING.discard)(name)
        OWN[name] = now
        m = META.get(name, {})
        if m.get("engine") == "agy":
            agy.conv_id(name[2:])        # follows the conversation id that agy-status.sh wrote (agy.py)
        prev = SINCE.get(name)
        if (prev and prev[0] != st) or (not prev and not stamp.isdigit()):
            CHANGED[name] = int(now)     # see "quiet_at": a session whose hook leaves no stamp is quiet from here
        if not prev or prev[0] != st:    # first sight of this state; a quiet state began at its last output
            SINCE[name] = (st, int(act) if st in ("idle", "turn") and act.isdigit() and not prev else int(now))
        rows.append({"name": name, "sid": name[2:], "pid": m.get("pid", ""), "title": m.get("title", ""),
                     "created": m.get("created", 0), "state": st, "attached": att not in ("", "0"), "engine": m.get("engine") or "claude",
                     "asleep": False, "keep": bool(m.get("keep")), "since": SINCE[name][1],
                     "activity": int(act) if act.isdigit() else 0,
                     "quiet_at": max(int(stamp) if stamp.isdigit() else 0, int(sact) if sact.isdigit() else 0,
                                     CHANGED.get(name, 0))})
    names = {r["name"] for r in rows}
    for n in [n for n in CHANGED if n not in names]: CHANGED.pop(n, None)
    for n in [n for n in SINCE if n not in names]: SINCE.pop(n, None)
    # A session that ended by itself, or that the user ended, leaves no record. A slept one keeps its record.
    # A session that was just attached is in no list for a moment: the PENDING entry is gone, and tmux has not created the session yet. Found 2026-11-30:
    # a poll in that gap removed the record of a new session, which then showed as "Project not on the desk". So a record younger than 20 s is kept.
    gone = [n for n in META if n not in names and n not in PENDING and not META[n].get("asleep") and now - (META[n].get("created") or 0) > 20]
    if gone:
        for n in gone:
            m = META.pop(n, None); note_ended(n[2:], m)
            daylog.session("end" if transcript(n[2:]) else "removed-empty", n[2:], m, by="self")      # the session ended by itself (for example /exit)
            agy_gc(n[2:])
        save_meta()
    return rows


def asleep_rows(live_names):
    rows = []
    for n, m in META.items():
        a = m.get("asleep")
        if a and n not in live_names and NAME_RE.fullmatch(n):
            rows.append({"name": n, "sid": n[2:], "pid": m.get("pid", ""), "title": m.get("title", ""),
                         "created": m.get("created", 0), "state": "asleep", "attached": False, "asleep": True, "engine": m.get("engine") or "claude",
                         "keep": False, "since": a.get("at", 0), "activity": 0,
                         "slept": a.get("at", 0), "last": a.get("last", "idle")})
    return rows


async def has_session(name):
    rc, _, _ = await tmux("has-session", "-t", "=" + name)
    return rc == 0


# ---------- sleep: end sessions that sit idle, unless work is still running in them ----------

async def procs_under_claude():
    """{session name: [command names of the processes under its claude process, caffeinate left out]}, for every
    session in the desk's tmux. One ps and one tmux call for all sessions."""
    rc, out, _ = await tmux("list-panes", "-a", "-F", "#{session_name}\t#{pane_pid}")
    panes = {}
    for line in out.splitlines() if rc == 0 else []:
        n, _, pid = line.partition("\t")
        if NAME_RE.fullmatch(n) and pid.strip().isdigit():
            panes.setdefault(n, pid.strip())
    p = await asyncio.create_subprocess_exec("ps", "-axo", "pid=,ppid=,comm=", stdout=asyncio.subprocess.PIPE,
                                             stderr=asyncio.subprocess.DEVNULL)
    ps, _ = await p.communicate()
    kids, comm = {}, {}
    for line in ps.decode("utf-8", "replace").splitlines():
        f = line.split(None, 2)
        if len(f) == 3 and f[0].isdigit() and f[1].isdigit():
            kids.setdefault(f[1], []).append(f[0]); comm[f[0]] = os.path.basename(f[2])
    res = {}
    for n, pane in panes.items():
        stack, found = [c for cp in kids.get(pane, []) for c in kids.get(cp, [])], []     # launch.sh runs claude as its one child
        while stack:
            x = stack.pop()
            if comm.get(x) not in NOT_WORK:
                found.append(comm.get(x, "?"))
            stack += kids.get(x, [])
        res[n] = found
    return res


async def background_work(name):
    """Why this session must not be ended, or "" when nothing is running in it besides Claude itself.

    Looked at: (1) any process under the claude process, except caffeinate. A background shell command
    that Claude started shows up this way, as do MCP servers and a foreground command. (2) a subagent
    that the SubagentStart hook marked and the SubagentStop hook did not clear.
    Not seen: a command that detached itself (nohup, setsid), because it no longer has claude as ancestor;
    a subagent that started before the session got the hook; Claude waiting on a remote service."""
    procs = await procs_under_claude()
    if name not in procs:
        return "no pane"
    found = procs[name]
    if found:
        return "process under claude: " + ", ".join(sorted(set(found)))
    rc, out, _ = await tmux("show-options", "-t", "=" + name + ":")
    now = time.time()
    for line in out.splitlines() if rc == 0 else []:
        k, _, v = line.partition(" ")
        if k.startswith("@desk_ag_") and v.strip().isdigit() and now - int(v) < AGENT_STALE_S:
            return "subagent running"
    return ""


async def sleep_sweep():
    """End each live session that is idle or finished, unattached, quiet for DESK_SLEEP_MIN minutes,
    and free of background work. Quiet is measured from the last hook event or client input (row "quiet_at"),
    not from screen output: Claude Code draws "Checking for updates" in every session about every 30 min. Never ends a session in "run" or "ask". Keeps a record, so the page shows it asleep."""
    if not SLEEP_MIN:
        return
    now = time.time()
    for r in await live_sessions():
        name = r["name"]
        if r["state"] not in ("idle", "turn") or r["attached"] or r["keep"] or name in PENDING:
            continue
        if not r["quiet_at"] or now - r["quiet_at"] < SLEEP_MIN * 60:
            continue
        why = await background_work(name)
        if why:
            if SKIPPED.get(name) != why:       # say it once per reason, so "why does it not sleep" has an answer
                SKIPPED[name] = why
                print(f"desk: not sleeping {name}: {why}", flush=True)
            continue
        SKIPPED.pop(name, None)
        rc, out, _ = await tmux("display-message", "-p", "-t", "=" + name + ":", "#{session_attached}\t#{@desk_state_at}\t#{session_activity}")
        a, stamp, sact = (out.rstrip("\n").split("\t") + ["", "", ""])[:3]      # look again just before the kill
        last = max(int(stamp) if stamp.isdigit() else 0, int(sact) if sact.isdigit() else 0, r["quiet_at"])
        if rc != 0 or a not in ("0", "") or now - last < SLEEP_MIN * 60:
            continue
        has_text = transcript(r["sid"]) is not None
        if has_text:        # without a transcript there is nothing to resume, so no record
            META.setdefault(name, {"pid": r["pid"], "sid": r["sid"], "title": r["title"], "created": r["created"]})
            META[name]["asleep"] = {"at": int(now), "last": r["state"]}
            save_meta()
        OWN[name] = now
        await tmux("kill-session", "-t", "=" + name)
        daylog.session("sleep" if has_text else "removed-empty", r["sid"], META.get(name) or {"pid": r["pid"], "title": r["title"]}, by="sleep")
        agy_gc(r["sid"])
        print(f"desk: slept {name} (was {r['state']}, quiet {int(now - r['quiet_at'])} s, "
              f"{'record kept' if has_text else 'no transcript, no record'})", flush=True)


async def sweeper(app):
    async def loop():
        while True:
            await asyncio.sleep(SLEEP_TICK_S)
            try:
                await sleep_sweep()
            except Exception as e:      # the sweeper must never stop
                print(f"desk: sleep sweep failed: {e!r}", flush=True)
    t = asyncio.create_task(loop())
    yield
    t.cancel()


# ---------- the guard: every request passes through it ----------
OPEN_PATHS = {"/login", "/api/ping"}

@web.middleware
async def guard(req, handler):
    if req.headers.get("Host", "") not in HOSTS:
        return web.Response(status=403, text="Forbidden: wrong Host")
    origin = req.headers.get("Origin")
    if origin is not None and origin not in ORIGINS:
        return web.Response(status=403, text="Forbidden: wrong Origin")
    if req.path not in OPEN_PATHS:
        if not hmac.compare_digest(req.cookies.get(COOKIE, ""), TOKEN):
            return web.Response(status=401, text="Not signed in. Run agentdesk to open the desk.")
        if req.method != "GET" and req.headers.get("X-Desk") != "1":
            return web.Response(status=403, text="Forbidden")
        if req.path not in BIG_BODY and (req.content_length or 0) > SMALL_BODY:
            return web.Response(status=413, text="Too large")
        if req.path == "/ws" and origin is None:
            return web.Response(status=403, text="Forbidden: no Origin")
    resp = await handler(req)
    if not isinstance(resp, web.WebSocketResponse):
        resp.headers.update({
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; "
                                       "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                                       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"})
    return resp


# ---------- pages and files ----------
async def ping(req):
    return web.json_response({"desk": 1})


async def login(req):
    """agentdesk writes a one-time code to STATE/nonce and opens /login?n=<code>."""
    f, given = STATE / "nonce", req.query.get("n", "")
    try:
        want, age = f.read_text().strip(), time.time() - f.stat().st_mtime
        f.unlink()
    except OSError:
        want, age = "", 1e9
    if not want or age > 60 or not hmac.compare_digest(given, want):
        return web.Response(status=403, text="This sign-in link is used or expired. Run agentdesk again.")
    resp = web.HTTPSeeOther("/")
    resp.set_cookie(COOKIE, TOKEN, max_age=30 * 86400, httponly=True, samesite="Strict", path="/")
    return resp


async def favicon(req):
    return web.Response(status=204)


ICONS = {"icon-32.png", "apple-touch-icon.png"}      # the page's icon: two fixed PNG files in static/, no data in them

async def icon(req):
    name = req.match_info["name"]
    if name not in ICONS:
        return web.Response(status=404)
    return web.FileResponse(STATIC / name, headers={"Content-Type": "image/png"})


async def index(req):
    return web.FileResponse(STATIC / "index.html")


async def data_js(req):
    try:
        body = "window.DESK = " + json.dumps(builtin_data(), indent=1) + ";\n"
    except (OSError, ValueError) as e:
        return err(500, f"data.js cannot be read: {e}")
    return web.Response(text=body, content_type="text/javascript", charset="utf-8")


async def vendor(req):
    name = req.match_info["name"]
    if name not in VENDOR:
        return web.Response(status=404, text="Not found")
    return web.FileResponse(STATIC / "vendor" / name, headers={"Content-Type": VENDOR[name]})


# ---------- sessions ----------
async def sessions(req):
    rows = await live_sessions()
    names = {r["name"] for r in rows}
    return web.json_response({"sessions": rows + asleep_rows(names),
                              "sleep_min": SLEEP_MIN, "waved": dict(WAVED), "recent": recent_rows(names), "agy": agy.sids(),
                              "missing": MISSING, "agy_ok": agy.installed()})


def unwave(sid):
    if WAVED.pop(sid, None) is not None:
        try: save_waved()
        except OSError as e: print(f"desk: could not save waved.json: {e!r}", flush=True)
    if ENDED.pop(sid, None) is not None:          # a resumed session is no longer "recently ended"
        try: save_ended()
        except OSError as e: print(f"desk: could not save ended.json: {e!r}", flush=True)


async def start(req):
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    if MISSING:
        return err(503, ("Claude Code is not installed on this Mac. Open Terminal and run: curl -fsSL https://claude.ai/install.sh | bash" if "claude" in MISSING
                         else "tmux is not installed on this Mac. Open Terminal and run: brew install tmux"), missing=MISSING)
    pid, sid = b.get("project"), b.get("session")
    title = re.sub(r"[^\w .,()'-]", " ", str(b.get("title") or ""))[:80].strip()
    raw = project_dirs().get(pid, "") if isinstance(pid, str) else ""
    if pid == "scratch" and raw == str(SCRATCH):
        SCRATCH.mkdir(parents=True, exist_ok=True)         # the Scratch folder is made when a session first needs it
    if not raw:
        return err(400, "This project has no folder on this Mac, so no session can start in it.", folder=True)
    base, why = folder_check(raw)
    if not base:
        return err(400, f"The folder of this project is refused, so no session can start in it. {why}", folder=True, dir=raw)
    th, bad = brief.parse_thread(b.get("thread"))      # a session of a thread gets a brief; the page sends the thread's fields
    if bad:
        return err(400, bad)
    task = b.get("task")                               # "start session" on a task: its text goes first in the brief
    if task is not None and (not isinstance(task, str) or len(task_text(task)) > TASK_LEN):
        return err(400, f"A task is {TASK_LEN} characters at most.")
    task = task_text(task) if isinstance(task, str) else ""
    if task and not th:
        task = ""                                      # a session with no thread gets no brief, so no task
    use_agy = False
    if sid:
        if not isinstance(sid, str) or not UUID_RE.fullmatch(sid):
            return err(400, "This session has no real id. It exists only on the desk.")
        name = "d-" + sid
        if await has_session(name):
            unwave(sid)
            return web.json_response({"name": name, "sid": sid, "created": False, "engine": "agy" if agy.known(sid) else "claude"})
        use_agy = agy.known(sid)          # a session that ran Antigravity resumes in Antigravity, whatever the page says
        f = transcript(sid)
        if not f:
            return err(404, "No transcript for this session on this Mac. Nothing to resume.")
        age = time.time() - (agy.mtime(sid) if use_agy else f.stat().st_mtime)
        ours = time.time() - OWN.get(name, 0) < 600      # the desk itself ran it a moment ago
        if age < RECENT_S and not ours and not b.get("force"):
            return err(409, f"This session changed {int(age)} s ago. It is likely open in another terminal.",
                       recent=int(age))
        if use_agy:
            cwd, mode = agy.cwd_of(sid), None
            argv = None                   # built below, with the brief
        else:
            cwd, mode = await asyncio.get_running_loop().run_in_executor(None, read_transcript_facts, f)
        cwd = inside_projects(cwd or "") or base
        if not use_agy:
            argv = [CLAUDE, "--resume", sid] + (["--permission-mode", mode] if mode else [])
    else:
        use_agy = b.get("engine") == "agy"        # only the Antigravity button of the work view sends this; every other entry point starts Claude
        sid = str(uuid.uuid4()); name = "d-" + sid; cwd = base
        argv = None if use_agy else [CLAUDE, "--session-id", sid] + (["-n", title] if title else [])
        if use_agy:
            agy.register(sid, pid, cwd)
    meta = {"pid": pid, "sid": sid, "title": title, "created": int(time.time())}
    if use_agy:
        meta["engine"] = "agy"
    else:
        argv += ["--settings", settings_file()]
    brief_text = None
    if th:
        brief_text = brief.build(_proj["names"].get(pid, ""), th,
                           read_notes(notes_path(pid, th["id"]) or NOTES_DIR / "_none.md")[0]["notes"],
                           read_notes(notes_path(pid, th["id"], "claude") or NOTES_DIR / "_none.md")[0]["notes"],
                           open_tasks(read_tasks(tasks_path(pid, th["id"]) or TASKS_DIR / "_none.json")[0]), task)
        meta.update(thread=th["id"], briefed=True)
    else:       # no thread: a short brief, so the rule about the user's own text reaches this session too (added 2026-11-18)
        brief_text = brief.build_loose(_proj["names"].get(pid, ""))
        meta.update(briefed=True)
    if use_agy:      # agy has no --append-system-prompt. The brief is an AGENTS.md rule in a folder of the desk's state, passed with --add-dir (agy.py)
        argv = agy.argv(sid, resume_id=agy.conv_id(sid) if b.get("session") else None, brief_dir=agy.write_brief(sid, brief_text))
    else:
        argv += ["--append-system-prompt", brief_text]
    save_brief(sid, brief_text)
    unwave(sid)             # starting or resuming a session clears its "waved" mark
    PENDING[name] = {"argv": argv, "cwd": cwd, "t": time.time(), "dark": b.get("dark") is True}
    META[name] = meta
    save_meta()
    daylog.session("resume" if b.get("session") else "start", sid, meta)
    return web.json_response({"name": name, "sid": sid, "created": True, "engine": "agy" if use_agy else "claude"})


async def named(req):
    try:
        name = (await req.json()).get("name", "")
    except ValueError:
        name = ""
    return name if isinstance(name, str) and NAME_RE.fullmatch(name) else None


async def stop(req):
    name = await named(req)
    if not name:
        return err(400, "Bad request")
    PENDING.pop(name, None)
    OWN[name] = time.time()
    await tmux("kill-session", "-t", "=" + name)
    meta = META.pop(name, None)
    if meta is not None:      # ending a session also clears its asleep record
        save_meta()
    # resumable: a transcript exists. A session that never got a prompt has none, so there is nothing to resume.
    note_ended(name[2:], meta)
    if meta is not None: daylog.session("end" if transcript(name[2:]) else "removed-empty", name[2:], meta, by="close")
    resumable = transcript(name[2:]) is not None
    agy_gc(name[2:])
    return web.json_response({"ok": True, "resumable": resumable})


async def wave(req):
    """POST {name}: "done for now". Ends the session as /api/stop does, keeps the transcript, and records the time.
    A session with no transcript (no prompt was sent) has nothing to resume, so it is ended and not recorded.
    The mark stays until the session is started again. Nothing wakes or lists it by itself."""
    name = await named(req)
    if not name:
        return err(400, "Bad request")
    PENDING.pop(name, None)
    OWN[name] = time.time()
    await tmux("kill-session", "-t", "=" + name)
    meta = META.pop(name, None)
    if meta is not None:
        save_meta()
    sid = name[2:]
    resumable = transcript(sid) is not None
    if meta is not None: daylog.session("wave" if resumable else "removed-empty", sid, meta, by="wave")
    agy_gc(sid)
    at = int(time.time())
    if resumable:
        if ENDED.pop(sid, None) is not None:      # waved wins over ended
            try: save_ended()
            except OSError: pass
        WAVED[sid] = at
        try: save_waved()
        except OSError as e: return err(500, f"Could not save: {e.strerror or e}")
    return web.json_response({"ok": True, "resumable": resumable, "at": at if resumable else 0})


async def keep(req):
    """Turn sleep off (or on again) for one live session. Stored in sessions.json."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    name = b.get("name", "")
    if not isinstance(name, str) or not NAME_RE.fullmatch(name) or not isinstance(b.get("keep"), bool):
        return err(400, "Bad request")
    if not await has_session(name):
        return err(404, "No such session")
    m = META.setdefault(name, {"pid": "", "sid": name[2:], "title": "", "created": 0})
    if b["keep"]: m["keep"] = True
    else: m.pop("keep", None)
    save_meta()
    return web.json_response({"ok": True, "keep": b["keep"]})


async def seen(req):
    """The page shows this session and the user is looking: a finished turn is no longer news."""
    name = await named(req)
    if not name:
        return err(400, "Bad request")
    rc, out, _ = await tmux("show-options", "-v", "-t", "=" + name + ":", "@desk_state")
    if rc == 0 and out.strip() in ("turn", "run"):
        await tmux("set-option", "-t", "=" + name + ":", "@desk_state", "idle")
    return web.json_response({"ok": True})


# ---------- the first-run tours: which ones the user has seen ----------
TOUR_FILE = STATE / "tour.json"
TOURS = ("home", "project")


def tour_read():
    try:
        d = json.loads(TOUR_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        d = {}
    return {k: bool(d.get(k)) for k in TOURS} if isinstance(d, dict) else {k: False for k in TOURS}


async def tour_get(req):
    """GET /api/tour -> {home: bool, project: bool}: true when the user has seen (or skipped) that tour."""
    return web.json_response(tour_read())


async def tour_post(req):
    """POST /api/tour {tour, seen}: set one tour as seen (or not seen). Answers the new state."""
    try:
        b = await req.json()
    except ValueError:
        b = None
    if not isinstance(b, dict) or b.get("tour") not in TOURS or not isinstance(b.get("seen"), bool):
        return err(400, "Bad request")
    d = tour_read(); d[b["tour"]] = b["seen"]
    try:
        write_private(TOUR_FILE, json.dumps(d).encode())
    except OSError as e:
        return err(500, f"tour.json cannot be written: {e}")
    return web.json_response(d)


# ---------- a plain shell below the Claude terminal ----------
def shell_name(pid):
    """One shell for each project: s-<project id, cleaned>-<8 hex of the id's hash>. tmux changes "." and ":" in a name, so the id is cleaned first."""
    return f"s-{re.sub(r'[^A-Za-z0-9_-]', '_', pid)[:40]}-{hashlib.sha1(pid.encode()).hexdigest()[:8]}"


async def shell_project(req):
    """The project id of a shell request, and the folder the shell starts in. (name, folder, error response)."""
    if req.method == "POST":
        try:
            b = await req.json()
        except ValueError:
            b = None
        pid = b.get("project") if isinstance(b, dict) else None
    else:
        pid = req.query.get("project")
    if not isinstance(pid, str) or not PROJECT_RE.fullmatch(pid):
        return None, None, err(400, "Bad request")
    raw = project_dirs().get(pid, "")
    if not raw:
        return None, None, err(400, "This project has no folder on this Mac, so no shell can start in it.", folder=True)
    base, why = folder_check(raw)
    if not base:
        return None, None, err(400, f"The folder of this project is refused, so no shell can start in it. {why}", folder=True, dir=raw)
    return shell_name(pid), base, None


async def shell_get(req):
    """GET /api/shell?project=<id>: the name of the project's shell and whether tmux holds it. Creates nothing."""
    name, base, bad = await shell_project(req)
    if bad:
        return bad
    return web.json_response({"name": name, "alive": await has_session(name), "dir": base})


async def shell_post(req):
    """POST /api/shell {project}: make the project's shell ready. The shell is a plain zsh in the project's folder, in its own tmux
    session. If tmux holds it, the page attaches to it. If not, the next /ws or /api/attach for this name creates it. It is never a
    Claude session: it is in no list, in no count, and the sleep sweeper never sees it."""
    name, base, bad = await shell_project(req)
    if bad:
        return bad
    try:
        dark = (await req.json()).get("dark") is True
    except (ValueError, AttributeError):
        dark = False
    if await has_session(name):
        return web.json_response({"name": name, "created": False, "dir": base})
    PENDING[name] = {"argv": [SHELL_PROG, "-l"], "cwd": base, "t": time.time(), "shell": True, "dark": dark}
    return web.json_response({"name": name, "created": True, "dir": base})


# ---------- paths in the terminal output: which text is a path that exists, and open it ----------
PATH_CANDS_MAX = 24           # candidates in one request
PATH_SEG_MAX = 600            # characters in one row of a candidate
PATH_ENDS_MAX = 160           # ends tried for one way of joining the rows
PATH_PUNCT = ".,;:!?)]}>'\"`*"
PATH_LINENO = re.compile(r":\d+(?::\d+)?$")
# Things that run when `open` is given them. A click shows these in Finder (open -R) and does not open them.
RISKY_EXT = {".app", ".command", ".tool", ".terminal", ".sh", ".zsh", ".bash", ".workflow", ".action", ".scpt", ".scptd", ".pkg", ".mpkg",
             ".dmg", ".jar", ".wflow", ".saver", ".prefpane", ".appex", ".xpc", ".bundle", ".kext", ".plugin", ".component"}
OPEN_BIN = os.environ.get("DESK_OPEN_BIN") or "/usr/bin/open"          # DESK_OPEN_BIN: tests only


def path_exists(text):
    """The absolute path that `text` names, if it exists on this Mac. "~/" means the home folder. A backslash before a
    character (a shell's way to write a space) is tried as it stands first, then removed. None when nothing exists."""
    for t in dict.fromkeys([text, re.sub(r"\\(.)", r"\1", text)]):
        if not t or "\x00" in t:
            continue
        if t.startswith("~/"):
            t = str(HOME_RAW) + t[1:]
        if t.startswith("/") and len(t) > 1:
            try:
                if os.path.exists(t):
                    return t
            except (OSError, ValueError):
                pass
    return None


def longest_path(segs):
    """segs: 1 to 3 strings. segs[0] starts at the first character of the path ("/" or "~/"). The others are the rows below it, as drawn.
    A path that has spaces, or that is longer than the screen is wide, runs on in the next row, so each break is tried as a space and as
    nothing. Returns the longest text that is an existing path: {path, dir, used: [[from, to] in each row used]}. None if none."""
    best = None
    lead = [0] + [len(x) - len(x.lstrip()) for x in segs[1:]]
    body = [segs[0].rstrip()] + [x.strip() for x in segs[1:]]
    for seps in itertools.product((" ", ""), repeat=len(segs) - 1):
        text, starts = body[0], [0]
        for sep, b in zip(seps, body[1:]):
            text += sep; starts.append(len(text)); text += b
        bounds = {len(text)} | {starts[i] + len(body[i]) for i in range(len(body))}
        ends = set(bounds) | {i for i in range(1, len(text)) if text[i] == " "}
        for e in list(ends):
            x = e
            while x > 1 and text[x - 1] in PATH_PUNCT:
                x -= 1; ends.add(x)
            m = PATH_LINENO.search(text[:e])
            if m:
                ends.add(e - len(m.group()))
        for e in sorted(ends, reverse=True)[:PATH_ENDS_MAX]:
            if best and e <= best[0]:
                break
            real = path_exists(text[:e].rstrip()) if e > 1 else None
            if real:
                used = []
                for i, b in enumerate(body):
                    a, z = starts[i], starts[i] + len(b)
                    n = max(0, min(e, z) - a)
                    used.append([lead[i], lead[i] + n] if n > 0 else None)
                best = (e, {"path": real, "dir": os.path.isdir(real), "used": used})
                break
    return best[1] if best else None


async def paths_post(req):
    """POST {cands: [[row, next row, ...], ...]}: for each candidate, the longest existing path that starts at its first character.
    Read-only. A candidate is the text from a "/" or "~/" to the end of its row, and up to two rows below (for a path that wraps).
    Answers {results: [null | {path, dir, used}]} in the same order."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    c = b.get("cands") if isinstance(b, dict) else None
    if not isinstance(c, list) or len(c) > PATH_CANDS_MAX or not all(
            isinstance(x, list) and 1 <= len(x) <= 3 and all(isinstance(y, str) and len(y) <= PATH_SEG_MAX for y in x)
            and (x[0].startswith("/") or x[0].startswith("~/")) for x in c):
        return err(400, "Bad request")
    loop = asyncio.get_running_loop()

    async def one(segs):
        try:        # a path on a network volume that does not answer must not hold the page: give up on it after 3 s
            return await asyncio.wait_for(loop.run_in_executor(None, longest_path, segs), 3)
        except asyncio.TimeoutError:
            return None
    return web.json_response({"results": [await one(x) for x in c]})


async def open_post(req):
    """POST {path}: open a file in its default app, or a folder in Finder, as `open <path>` does. Only a path that exists. The program is
    run with an argument list, never through a shell. A thing that runs when opened (an app, a script, a program) is shown in Finder instead."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    path = b.get("path") if isinstance(b, dict) else None
    if not isinstance(path, str) or not path.startswith("/") or len(path) > 4096 or "\x00" in path or "\n" in path:
        return err(400, "Bad request")
    try:
        exists, isdir = os.path.exists(path), os.path.isdir(path)
    except (OSError, ValueError):
        exists = isdir = False
    if not exists:
        return err(404, "That path does not exist on this Mac.")
    ext = os.path.splitext(path.rstrip("/"))[1].lower()
    try:
        runs = ext in RISKY_EXT or (not isdir and ext == "" and os.access(path, os.X_OK))
    except OSError:
        runs = True
    argv = [OPEN_BIN] + (["-R"] if runs else []) + [path]
    try:
        p = await asyncio.create_subprocess_exec(*argv, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE)
        _, e = await asyncio.wait_for(p.communicate(), 8)
    except (OSError, asyncio.TimeoutError):
        return err(500, "Could not run open.")
    if p.returncode != 0:
        return err(500, "open failed: " + e.decode("utf-8", "replace").strip()[:200])
    return web.json_response({"ok": True, "action": "revealed" if runs else "opened", "dir": isdir})


# ---------- the terminal ----------
def set_size(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def clamp(v, lo, hi, default):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def tmux_client_cmd(name, spec):
    """The tmux client command for one terminal. With a launch spec it creates the session with this client attached, so the
    program starts at the right size. A Claude session gets DESK_NAME (so `agentdesk note` works inside it). A shell does not."""
    cmd = [TMUX, "-u", "-L", SOCK, "-f", str(CONF)]
    if spec:
        env = [f"PATH={DESK / 'bin'}:{HOME / '.local/bin'}:{CLEAN_ENV.get('PATH', '/usr/bin:/bin')}",      # `agentdesk note` and `agentdesk task` run inside the session
               f"DESK_TMUX={TMUX}", f"DESK_SOCK={SOCK}", f"DESK_PORT={PORT}", f"DESK_STATE={STATE}", "COLORFGBG=" + ("15;0" if spec.get("dark") else "0;15")]      # Claude Code auto theme reads this. The page says whether the system theme is dark when it starts a session
        if not spec.get("shell"):
            env.insert(0, f"DESK_NAME={name}")
        cmd += ["new-session", "-A", "-s", name, "-c", spec["cwd"]]
        for e in env:
            cmd += ["-e", e]
        cmd += ["--", str(LAUNCH), *spec["argv"]]
    else:
        cmd += ["attach-session", "-t", "=" + name]
    return cmd


async def terminal(req):
    global OPEN_TERMINALS
    name = req.query.get("name", "")
    if not (NAME_RE.fullmatch(name) or SHELL_RE.fullmatch(name)):
        return web.Response(status=400, text="Bad name")
    spec = PENDING.pop(name, None)
    if spec and time.time() - spec["t"] > 120:
        spec = None
    if not spec and not await has_session(name):
        return web.Response(status=404, text="No such session")
    if OPEN_TERMINALS >= MAX_TERMINALS:
        return web.Response(status=429, text="Too many open terminals")
    cols, rows = clamp(req.query.get("cols"), 20, 300, 82), clamp(req.query.get("rows"), 5, 200, 30)

    ws = web.WebSocketResponse(heartbeat=30, max_msg_size=4 << 20)
    await ws.prepare(req)

    cmd = tmux_client_cmd(name, spec)

    # The tmux client runs on a pty. It is started with subprocess, not pty.fork(): a forked child of this threaded server
    # dies at once under the Python that Apple's Command Line Tools ship (/usr/bin/python3), which is the Python install.sh uses.
    fd, slave = pty.openpty()
    set_size(fd, cols, rows)
    try:
        proc = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=slave, env=CLEAN_ENV, start_new_session=True, close_fds=True)
    except OSError as e:
        os.close(fd); os.close(slave)
        await ws.close(code=4000, message=str(e).encode()[:100])
        return ws
    os.close(slave)
    os.set_blocking(fd, False)
    OPEN_TERMINALS += 1
    if NAME_RE.fullmatch(name):
        OWN[name] = time.time()
    loop, q = asyncio.get_running_loop(), asyncio.Queue()

    def on_read():
        try:
            data = os.read(fd, 65536)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            loop.remove_reader(fd)
        q.put_nowait(data or None)

    loop.add_reader(fd, on_read)

    async def pump():                       # tmux -> page, small bursts joined into one frame
        while True:
            data = await q.get()
            if data is None:
                break
            await asyncio.sleep(0.004)
            while not q.empty():
                more = q.get_nowait()
                if more is None:
                    await ws.send_bytes(data); data = None
                    break
                data += more
            if data is None:
                break
            await ws.send_bytes(data)
        if not ws.closed:
            await ws.close(code=4000, message=b"ended")

    async def write(data):                  # page -> tmux
        while data:
            try:
                n = os.write(fd, data); data = data[n:]
            except BlockingIOError:
                await asyncio.sleep(0.01)
            except OSError:
                return

    task = asyncio.create_task(pump())
    try:
        async for msg in ws:
            if msg.type == WSMsgType.BINARY:
                if name in ASKING:          # the user answered a permission prompt
                    ASKING.discard(name)
                    asyncio.create_task(tmux("set-option", "-t", "=" + name + ":", "@desk_state", "run"))
                await write(msg.data)
            elif msg.type == WSMsgType.TEXT:
                try:
                    m = json.loads(msg.data)
                    if "resize" in m:
                        set_size(fd, clamp(m["resize"][0], 20, 300, cols), clamp(m["resize"][1], 5, 200, rows))
                except (ValueError, TypeError, IndexError, OSError):
                    pass
            elif msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                break
    finally:
        OPEN_TERMINALS -= 1
        task.cancel()
        try: loop.remove_reader(fd)
        except (ValueError, OSError): pass
        try: os.close(fd)
        except OSError: pass
        try: proc.send_signal(signal.SIGHUP)     # ends the tmux client only; the session keeps running
        except (ProcessLookupError, OSError): pass
        await loop.run_in_executor(None, proc.wait)
    return ws


async def attach_argv(req):
    """GET /api/attach?name=d-<id>: the command that attaches to one session, for the native Mac app.
    The app sends only the session name and runs the argv this server builds. Same checks as /ws."""
    name = req.query.get("name", "")
    if not (NAME_RE.fullmatch(name) or SHELL_RE.fullmatch(name)):
        return err(400, "Bad name")
    spec = PENDING.pop(name, None)
    if spec and time.time() - spec["t"] > 120:
        spec = None
    if not spec and not await has_session(name):
        return err(404, "No such session")
    if NAME_RE.fullmatch(name):
        OWN[name] = time.time()
    return web.json_response({"argv": tmux_client_cmd(name, spec)})


FOLDERS_CAP = 400          # entries (both levels together) that one listing returns
FOLDERS_SCAN = 300         # entries read from one folder


def list_folders(base):
    """Sub-folders of base, and their sub-folders: two levels, no deeper. Each one must pass folder_check, so a hidden folder,
    ~/Library, the vault, and the registry never show. Names only: nothing inside a folder is read."""
    def kids(path):
        try:
            with os.scandir(path) as it:
                names = sorted((e.name for e in it if not e.name.startswith(".") and e.is_dir()), key=str.casefold)
        except OSError:
            return []
        return [(n, os.path.join(path, n)) for n in names[:FOLDERS_SCAN] if folder_check(os.path.join(path, n))[0]]
    out, count, cut = [], 0, False
    for n1, p1 in kids(base):
        ch = [{"name": n2, "path": p2} for n2, p2 in kids(p1)]
        out.append({"name": n1, "path": p1, "children": ch})
        count += 1 + len(ch)
        if count >= FOLDERS_CAP:
            cut = True; break
    return out, cut


async def folders_get(req):
    """GET /api/folders?path=<folder>[&check=1]: read-only. Says whether a session may run in the folder (see folder_check);
    without check=1 it also lists the sub-folders, two levels deep at most. path defaults to the home folder (listed only, never accepted as a project folder).
    400 with the rule that refuses the folder. The page uses it to check a folder before it saves it, and for suggestions."""
    raw = req.query.get("path") or str(HOME_REAL)
    lex = norm_dir(raw)
    if not req.query.get("check") and lex and lex.rstrip("/") in (str(HOME_RAW), str(HOME_REAL)):
        real, why = str(HOME_REAL), ""            # the home folder is not a project folder, but its sub-folders are listed as suggestions
    else:
        real, why = folder_check(raw)
    if not real:
        return err(400, why, dir=raw[:DIR_MAX])
    body = {"path": lex, "real": real, "name": os.path.basename(lex.rstrip("/")) or lex, "home": str(HOME_REAL)}
    if req.query.get("check"):
        return web.json_response(body)
    out, cut = await asyncio.get_running_loop().run_in_executor(None, list_folders, lex)
    return web.json_response(dict(body, folders=out, truncated=cut))


async def replies_get(req):
    """GET /api/replies?name=d-<id>[&rev=...]: the last replies of one session from its transcript, newest first.
    The page copies them with the clipboard, so the text goes out whole. The transcript is read from the end and cached by mtime."""
    name = req.query.get("name", "")
    if not (NAME_RE.fullmatch(name) or SHELL_RE.fullmatch(name)):
        return err(400, "Bad name")
    f = transcript(name[2:])
    if not f:
        return err(404, "No transcript yet. Nothing was sent in this session.")
    try:
        if agy.known(name[2:]):          # an Antigravity session: the replies come from agy's transcript.jsonl
            rows = await asyncio.get_running_loop().run_in_executor(None, agy.replies, name[2:])
            rev = f"{int(f.stat().st_mtime_ns)}-{f.stat().st_size}"
        else:
            rev, rows = await asyncio.get_running_loop().run_in_executor(None, replies.read, f)
    except OSError:
        return err(404, "No transcript yet. Nothing was sent in this session.")
    if req.query.get("rev") == rev:
        return web.json_response({"rev": rev, "unchanged": True})
    return web.json_response({"rev": rev, "replies": [dict(r, chars=len(r["text"]), lines=r["text"].count("\n") + 1) for r in rows]})


# ---------- the scratchpad: dated notes, one markdown file per thread ----------
# File format (plain text, newest note first):
#   Where it stands: <one line>
#   State updated: YYYY-MM-DD HH:MM
#
#   ## YYYY-MM-DD HH:MM
#   text of the note
def parse_notes(text):
    """The file as {state, state_at, extra, notes}. state is None when the file has no such line.
    extra is any other text above the first note: it is kept, so a hand edit in the header survives."""
    lines = text.replace("\r\n", "\n").split("\n")
    state = state_at = None
    extra, notes, i = [], [], 0
    while i < len(lines) and not NOTE_HEAD_RE.fullmatch(lines[i]):
        ln = lines[i]
        if state is None and ln.startswith(STATE_KEY): state = ln[len(STATE_KEY):].strip()
        elif state_at is None and ln.startswith(STATE_AT_KEY): state_at = ln[len(STATE_AT_KEY):].strip()
        else: extra.append(ln)
        i += 1
    cur = None
    for ln in lines[i:]:
        m = NOTE_HEAD_RE.fullmatch(ln)
        if m:
            cur = {"ts": m.group(1), "lines": []}; notes.append(cur)
        else:
            cur["lines"].append(ln[1:] if ESC_HEAD_RE.fullmatch(ln) else ln)     # undo the escape of a heading-like line
    return {"state": state, "state_at": state_at if state_at and TS_RE.fullmatch(state_at) else "",
            "extra": "\n".join(extra).strip("\n"),
            "notes": [{"ts": n["ts"], "text": "\n".join(n["lines"]).strip("\n").rstrip()} for n in notes]}


def render_notes(doc):
    head = []
    if doc["state"] is not None: head.append(STATE_KEY + (" " + doc["state"] if doc["state"] else ""))
    if doc["state_at"]: head.append(STATE_AT_KEY + " " + doc["state_at"])
    if doc["extra"]: head.append(doc["extra"])
    parts = ["\n".join(head)] if head else []
    for n in doc["notes"]:
        body = "\n".join(("\\" + ln) if ESC_HEAD_RE.fullmatch(ln) else ln for ln in n["text"].split("\n"))
        parts.append("## " + n["ts"] + "\n" + body)
    return ("\n\n".join(parts) + "\n") if parts else ""


def notes_path(pid, tid, who="user"):
    """The file for one project's thread, or None: the project must be in data.js, the thread id must match the regex.
    who "claude" is Claude's own notepad: <thread>.claude.md. A thread id has no dot, so the two names never collide."""
    if not isinstance(pid, str) or not PROJECT_RE.fullmatch(pid) or pid not in project_dirs():
        return None
    if tid != "_overview" and not (isinstance(tid, str) and THREAD_RE.fullmatch(tid)):
        return None
    if who not in WHO:
        return None
    return NOTES_DIR / pid / (tid + (".claude.md" if who == "claude" else ".md"))


def read_notes(path):
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return {"state": None, "state_at": "", "extra": "", "notes": []}, ""
    return parse_notes(raw.decode("utf-8", "replace")), hashlib.sha1(raw).hexdigest()


def notes_json(doc, rev, **more):
    return web.json_response({"rev": rev, "state": doc["state"], "state_at": doc["state_at"],
                              "notes": doc["notes"], **more})


def clean_line(v, cap):
    return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f  ]", " ", v if isinstance(v, str) else "")).strip()[:cap]


async def notes_get(req):
    path = notes_path(req.query.get("project"), req.query.get("thread"), req.query.get("who", "user"))
    if not path:
        return err(400, "Unknown project or bad thread id")
    doc, rev = read_notes(path)
    return notes_json(doc, rev)


async def notes_put(req):
    who = req.query.get("who", "user")
    path = notes_path(req.query.get("project"), req.query.get("thread"), who)
    if not path:
        return err(400, "Unknown project or bad thread id")
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    if not isinstance(b, dict) or not isinstance(b.get("rev"), str) or not isinstance(b.get("notes"), list) \
            or len(b["notes"]) > 5000 or not (b.get("state") is None or isinstance(b.get("state"), str)) \
            or not isinstance(b.get("state_at", ""), str):
        return err(400, "Bad request")
    notes = []
    for n in b["notes"]:
        if not isinstance(n, dict) or not isinstance(n.get("ts"), str) or not TS_RE.fullmatch(n["ts"]) \
                or not isinstance(n.get("text"), str):
            return err(400, "Bad note")
        t = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", n["text"].replace("\r\n", "\n").replace("\r", "\n")).strip("\n").rstrip()
        if not t.strip():
            return err(400, "A note cannot be empty")
        notes.append({"ts": n["ts"], "text": t})
    state_at = b.get("state_at") or ""
    if state_at and not TS_RE.fullmatch(state_at):
        return err(400, "Bad date")
    if who == "claude":                          # Claude's notepad has no "Where it stands" line
        b["state"], state_at = None, ""
    cur, rev = read_notes(path)                    # no await between this check and the write: no other request can slip in
    if rev != b["rev"]:
        return web.json_response({"error": "These notes changed somewhere else.", "current": {
            "rev": rev, "state": cur["state"], "state_at": cur["state_at"], "notes": cur["notes"]}}, status=409)
    doc = {"state": None if b.get("state") is None else clean_line(b["state"], NOTES_MAX),
           "state_at": state_at, "extra": cur["extra"], "notes": notes}
    out = render_notes(doc).encode("utf-8")
    if len(out) > NOTES_MAX:
        return err(413, "These notes are over 256 KB. Delete some first.")
    try:
        for d in (NOTES_DIR, path.parent):
            d.mkdir(mode=0o700, exist_ok=True); os.chmod(d, 0o700)
        tmp = path.with_name(path.name + ".tmp-" + secrets.token_hex(4))
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, out); os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, path)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    return notes_json(doc, hashlib.sha1(out).hexdigest())


# ---------- tasks: a checklist for each thread, one JSON file per thread ----------
def tasks_path(pid, tid):
    """STATE/tasks/<project id>/<thread id>.json, or None for an unknown project or a bad thread id. The overview has no tasks."""
    if not isinstance(pid, str) or not PROJECT_RE.fullmatch(pid) or pid not in project_dirs():
        return None
    if not (isinstance(tid, str) and THREAD_RE.fullmatch(tid)):
        return None
    return TASKS_DIR / pid / (tid + ".json")


def task_text(v):
    return re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f]+", " ", v)).strip()


def task_state(t):
    """'open', 'active' or 'done'. A task saved before states existed has only `done`: true is done, anything else is open.
    If `done` and `state` disagree, `done` wins (an older page changed only `done`)."""
    if t.get("done") is True:
        return "done"
    return "active" if t.get("state") == "active" else "open"


def check_tasks(raw):
    """(clean list [{id, text, done, state, sub?}], error text). Refuses a list that is too long or holds a text over TASK_LEN characters.
    `state` is optional ('open', 'active', 'done'); `done` is optional when `state` is there. `sub` is the id of the parent task, one level only:
    a `sub` that names no task, the task itself, or a task that is itself a subtask is dropped, so the task shows at top level."""
    if not isinstance(raw, list):
        return None, "Bad request"
    if len(raw) > TASKS_N:
        return None, f"A thread holds {TASKS_N} tasks at most."
    out, seen = [], set()
    for t in raw:
        if not isinstance(t, dict) or not isinstance(t.get("id"), str) or not TASK_ID_RE.fullmatch(t["id"]) or t["id"] in seen \
                or not isinstance(t.get("text"), str):
            return None, "Bad request"
        st = t.get("state")
        if st is not None and st not in TASK_STATES:
            return None, "Bad request"
        if "done" in t and not isinstance(t["done"], bool):
            return None, "Bad request"
        if "done" not in t and st is None:
            return None, "Bad request"
        sub = t.get("sub")
        if sub is not None and (not isinstance(sub, str) or not TASK_ID_RE.fullmatch(sub)):
            return None, "Bad request"
        text = task_text(t["text"])
        if not text:
            return None, "A task cannot be empty."
        if len(text) > TASK_LEN:
            return None, f"A task is {TASK_LEN} characters at most."
        if "done" in t:
            state = task_state({"done": t["done"], "state": st})
        else:
            state = st
        seen.add(t["id"])
        item = {"id": t["id"], "text": text, "done": state == "done", "state": state}
        if sub:
            item["sub"] = sub
        out.append(item)
    ids = {t["id"] for t in out}
    for t in out:                                   # first a `sub` that names no task, or the task itself
        if t.get("sub") and (t["sub"] == t["id"] or t["sub"] not in ids):
            del t["sub"]
    subs = {t["id"]: t.get("sub") for t in out}
    for t in out:                                   # then a `sub` whose parent is itself a subtask: one level only
        if t.get("sub") and subs[t["sub"]]:
            del t["sub"]
    return out, ""


def task_order(tasks):
    """The tasks in the order the page shows them and the brief and `agentdesk task` count them: each top-level task in list order, its subtasks right after it."""
    out = []
    for t in tasks:
        if not t.get("sub"):
            out.append(t)
            out += [c for c in tasks if c.get("sub") == t["id"]]
    return out


def open_tasks(tasks):
    """Tasks that are not done (open or active), in task_order. The brief numbers these, and `agentdesk task done|start|add --under` take these numbers."""
    return [t for t in task_order(tasks) if t["state"] != "done"]


def read_tasks(path):
    """([task dicts], rev). A missing file is no tasks with rev ''. A damaged file is no tasks, with the rev of its bytes."""
    try:
        raw = path.read_bytes()
    except OSError:
        return [], ""
    rev = hashlib.sha1(raw).hexdigest()
    try:
        tasks, bad = check_tasks(json.loads(raw).get("tasks"))
    except (ValueError, AttributeError):
        return [], rev
    return (tasks if not bad else []), rev


def write_tasks(path, tasks):
    out = json.dumps({"tasks": tasks}, ensure_ascii=False, indent=1).encode("utf-8")
    for d in (TASKS_DIR, path.parent):
        d.mkdir(mode=0o700, exist_ok=True); os.chmod(d, 0o700)
    write_private(path, out)
    return hashlib.sha1(out).hexdigest()


def tasks_counts():
    """{"<project>/<thread>": [done, total]} for every thread that has tasks. Reads small files only."""
    res = {}
    try:
        for f in itertools.islice(TASKS_DIR.glob("*/*.json"), 5000):
            if not PROJECT_RE.fullmatch(f.parent.name) or not THREAD_RE.fullmatch(f.stem):
                continue
            tasks, _ = read_tasks(f)
            if tasks:
                res[f"{f.parent.name}/{f.stem}"] = [sum(1 for t in tasks if t["state"] == "done"), len(tasks)]
    except OSError:
        pass
    return res


async def tasks_get(req):
    pid, tid = req.query.get("project"), req.query.get("thread")
    if pid is None and tid is None:
        return web.json_response({"counts": tasks_counts()})
    path = tasks_path(pid, tid)
    if not path:
        return err(400, "Unknown project or bad thread id")
    tasks, rev = read_tasks(path)
    return web.json_response({"rev": rev, "tasks": tasks})


async def tasks_put(req):
    """PUT {rev, tasks}. A stale rev gets 409 and the current list. The page then applies its change to that list and sends it again."""
    path = tasks_path(req.query.get("project"), req.query.get("thread"))
    if not path:
        return err(400, "Unknown project or bad thread id")
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    if not isinstance(b, dict) or not isinstance(b.get("rev"), str):
        return err(400, "Bad request")
    tasks, bad = check_tasks(b.get("tasks"))
    if bad:
        return err(413 if "at most" in bad else 400, bad)
    cur, rev = read_tasks(path)                    # no await between this check and the write
    if rev != b["rev"]:
        return web.json_response({"error": "These tasks changed somewhere else.", "current": {"rev": rev, "tasks": cur}}, status=409)
    try:
        new = write_tasks(path, tasks)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    daylog.tasks_diff(req.query.get("project"), req.query.get("thread"), cur, tasks, "page")
    return web.json_response({"rev": new, "tasks": tasks})


def pick_task(cands, text, n, one, many):
    """One task out of `cands` (a list in the numbered order), named by `text` or by its number `n` (1 is the first of `cands`). (task, error response)."""
    if n is not None and not text:
        if n > len(cands):
            return None, err(404, f"There are {len(cands)} {many}. No task {n}.")
        return cands[n - 1], None
    want = task_text(text).casefold()
    exact = [t for t in cands if t["text"].casefold() == want]
    part = exact or [t for t in cands if want in t["text"].casefold()]
    if not part:
        return None, err(404, f"No {one} matches that text.")
    if len(part) > 1:
        return None, err(409, f"More than one of the {many} matches. Use a longer text or the number: " + "; ".join(f"{i + 1}. {t['text'][:60]}" for i, t in enumerate(cands) if t in part))
    return part[0], None


async def task_post(req):
    """POST {name, op: "add" | "done" | "start", text | n, under}: `agentdesk task` from inside a desk session. It changes only the task list of
    the thread that session belongs to. "add" appends an open task; with `under` (the text or the number of a top-level task that is not done)
    it appends a subtask of that task. "done" ticks one task that is not done. "start" marks one task that is not done as active. A task is named
    by its text (exact, else a part of it that only one candidate holds) or by its number in the list of tasks that are not done, in the order of
    the brief: each top-level task, then its subtasks (1 is the first). A subtask can be ticked or started like a task."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    if not isinstance(b, dict):
        return err(400, "Bad request")
    name, op, text, n, under = b.get("name"), b.get("op"), b.get("text"), b.get("n"), b.get("under")
    if not isinstance(name, str) or not NAME_RE.fullmatch(name) or op not in ("add", "done", "start"):
        return err(400, "Bad request")
    if text is not None and not isinstance(text, str):
        return err(400, "Bad request")
    if n is not None and (not isinstance(n, int) or isinstance(n, bool) or n < 1):
        return err(400, "Bad request")
    if under is not None and (op != "add" or not (isinstance(under, str) or (isinstance(under, int) and not isinstance(under, bool) and under >= 1))):
        return err(400, "Bad request")
    if op == "add" and not text:
        return err(400, "Nothing to add")
    if op in ("done", "start") and not text and n is None:
        return err(400, "Say which task: its text or its number")
    if not await has_session(name):
        return err(404, "No such session")
    m = META.get(name, {})
    if not m.get("thread"):
        return err(400, "This session has no thread, so it has no task list.")
    path = tasks_path(m.get("pid"), m["thread"])
    if not path:
        return err(400, "This session's project or thread is not known to the desk")
    tasks, _ = read_tasks(path)                     # no await between the read and the write: no other request slips in
    note = ""
    if op == "add":
        text = task_text(text)
        if not text:
            return err(400, "Nothing to add")
        if len(text) > TASK_LEN:
            return err(413, f"A task is {TASK_LEN} characters at most. This one has {len(text)}.")
        if len(tasks) >= TASKS_N:
            return err(413, f"This thread holds {TASKS_N} tasks at most.")
        parent = None
        if under is not None:
            cands = open_tasks(tasks)
            if isinstance(under, int) or (under.strip().isdigit() and int(under.strip()) >= 1):
                k = under if isinstance(under, int) else int(under.strip())
                parent, bad = pick_task(cands, "", k, "task that is not done", "tasks that are not done")
            else:
                if not task_text(under):
                    return err(400, "Say which task to put it under: its text or its number")
                parent, bad = pick_task([t for t in cands if not t.get("sub")], under, None, "top-level task that is not done", "top-level tasks that are not done")
            if bad:
                return bad
            if parent.get("sub"):
                return err(400, "That task is already a subtask. A subtask cannot have subtasks. Name its parent.")
        ids = {t["id"] for t in tasks}
        tid = "k" + secrets.token_hex(4)
        while tid in ids:
            tid = "k" + secrets.token_hex(4)
        hit = {"id": tid, "text": text, "done": False, "state": "open"}
        if parent:
            hit["sub"] = parent["id"]
            note = parent["text"]
        tasks.append(hit)
    else:
        cands = open_tasks(tasks)
        hit, bad = pick_task(cands, text or "", n, "task that is not done", "tasks that are not done")
        if bad:
            return bad
        hit["state"] = "done" if op == "done" else "active"
        hit["done"] = hit["state"] == "done"
    try:
        write_tasks(path, tasks)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    daylog.log("task-" + op, pid=m.get("pid"), tid=m["thread"], sid=name[2:], text=hit["text"], by="cli", sub=True if hit.get("sub") else None)
    return web.json_response({"ok": True, "op": op, "text": hit["text"], "thread": m["thread"], "sub": bool(hit.get("sub")), "parent": note,
                              "open": sum(1 for t in tasks if t["state"] != "done")})


# ---------- briefs, and notes that Claude adds ----------
BRIEFS = STATE / "briefs"
NOTE_TEXT_MAX = 4000


def write_private(path, data):
    """Write bytes to path, atomically, mode 0600, in a 0700 folder."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True); os.chmod(path.parent, 0o700)
    tmp = path.with_name(path.name + ".tmp-" + secrets.token_hex(4))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, data); os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp, path)


def save_brief(sid, text):
    try:
        write_private(BRIEFS / (sid + ".txt"), text.encode("utf-8"))
    except OSError as e:
        print(f"desk: could not save the brief of {sid}: {e!r}", flush=True)


async def briefs_list(req):
    """The ids of the sessions that got a brief."""
    try:
        sids = sorted(f.stem for f in BRIEFS.glob("*.txt") if UUID_RE.fullmatch(f.stem))
    except OSError:
        sids = []
    return web.json_response({"sids": sids})


async def brief_get(req):
    sid = req.query.get("sid", "")
    if not UUID_RE.fullmatch(sid):
        return err(400, "Bad session id")
    try:
        return web.json_response({"sid": sid, "text": (BRIEFS / (sid + ".txt")).read_text("utf-8")})
    except OSError:
        return err(404, "This session got no brief")


async def note_post(req):
    """POST {name, text}: `agentdesk note` from inside a desk session. Adds a dated note to the scratchpad of that session's
    thread, or of the project's overview when the session has no thread."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    name, text = (b.get("name"), b.get("text")) if isinstance(b, dict) else (None, None)
    if not isinstance(name, str) or not NAME_RE.fullmatch(name) or not isinstance(text, str):
        return err(400, "Bad request")
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", text.replace("\r\n", "\n").replace("\r", "\n")).strip()
    if not text:
        return err(400, "Nothing to save")
    if len(text) > NOTE_TEXT_MAX:
        return err(413, f"A note is {NOTE_TEXT_MAX} characters at most. This one has {len(text)}.")
    if not await has_session(name):
        return err(404, "No such session")
    m = META.get(name, {})
    path = notes_path(m.get("pid"), m.get("thread") or "_overview", "claude")      # Claude writes only to its own notepad
    if not path:
        return err(400, "This session's project or thread is not known to the desk")
    doc, _ = read_notes(path)                       # no await between the read and the write: no other request slips in
    doc["notes"].insert(0, {"ts": time.strftime("%Y-%m-%d %H:%M"), "text": text})
    out = render_notes(doc).encode("utf-8")
    if len(out) > NOTES_MAX:
        return err(413, "These notes are over 256 KB. Delete some first.")
    try:
        write_private(path, out); os.chmod(NOTES_DIR, 0o700)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    return web.json_response({"ok": True, "thread": m.get("thread") or "_overview", "ts": doc["notes"][0]["ts"]})


# ---------- feedback: one line in desk/FEEDBACK.md ----------
async def feedback(req):
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    if not isinstance(b, dict) or b.get("view") not in ("home", "project", "work"):
        return err(400, "Bad request")
    pid = clean_line(b.get("project"), 60)
    project_dirs()                                    # refresh the names
    name = _proj["names"].get(pid) or pid or "-"
    thread, text = clean_line(b.get("thread"), 80) or "-", clean_line(b.get("text"), 4000)
    if not text:
        return err(400, "Nothing to save")
    line = f"- {time.strftime('%Y-%m-%d %H:%M')} · {b['view']} · {clean_line(name, 80) or '-'} · {thread}: {text}\n"
    try:
        new = not FEEDBACK.exists()
        lead = ""
        if not new and FEEDBACK.stat().st_size:
            with open(FEEDBACK, "rb") as f:
                f.seek(-1, os.SEEK_END); lead = "" if f.read(1) == b"\n" else "\n"
        with open(FEEDBACK, "a", encoding="utf-8") as f:
            f.write((FEEDBACK_HEAD if new else lead) + line)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    return web.json_response({"ok": True})


# ---------- the edit store: one file, STATE/edits.json ----------
# The page keeps one object E (layout, project and thread edits). The file holds it with a revision number:
#   {"rev": 7, "saved": <epoch>, "edits": {...E...}}        mode 0600, written atomically, EDITS_MAX bytes at most
# A PUT must name the revision it read. A stale revision gets 409 with the current edits, so the page can
# apply its change to them and send again. No file means rev 0: the first PUT (rev 0) creates it.
_edits = {"sig": None, "rev": 0, "edits": None}


def edits_load():
    """(rev, edits); (0, None) when there is no file. Raises ValueError when the file cannot be read."""
    try:
        st = EDITS_FILE.stat()
    except FileNotFoundError:
        _edits.update(sig=None, rev=0, edits=None)
        return 0, None
    sig = (st.st_mtime_ns, st.st_size)
    if _edits["sig"] != sig:
        try:
            d = json.loads(EDITS_FILE.read_text("utf-8"))
            rev, ed = d["rev"], d["edits"]
            if isinstance(rev, bool) or not isinstance(rev, int) or not isinstance(ed, dict):
                raise ValueError("wrong shape")
        except (OSError, ValueError, KeyError, TypeError) as e:
            raise ValueError(str(e))
        _edits.update(sig=sig, rev=rev, edits=ed)
    return _edits["rev"], _edits["edits"]


async def edits_get(req):
    """GET /api/edits[?since=<rev>] -> {rev, edits}, or {rev, same: true} when since is the current revision."""
    try:
        rev, ed = edits_load()
    except ValueError as e:
        return err(500, f"edits.json cannot be read: {e}")
    if req.query.get("since") == str(rev):
        return web.json_response({"rev": rev, "same": True})
    return web.json_response({"rev": rev, "edits": ed})


async def edits_put(req):
    """PUT /api/edits {rev, edits}: replace the edits when rev is the current revision, else 409 with the current ones."""
    if (req.content_length or 0) > EDITS_MAX:
        return err(413, "The edits are over 1 MB.")
    try:
        raw = await req.read()
    except web.HTTPRequestEntityTooLarge:
        return err(413, "The edits are over 1 MB.")
    if len(raw) > EDITS_MAX:
        return err(413, "The edits are over 1 MB.")
    try:
        b = json.loads(raw)
    except ValueError:
        return err(400, "Bad request")
    if not isinstance(b, dict) or isinstance(b.get("rev"), bool) or not isinstance(b.get("rev"), int) \
            or not isinstance(b.get("edits"), dict) or any(k in b["edits"] and not isinstance(b["edits"][k], dict) for k in ("layout", "p")):
        return err(400, "Bad request")
    try:
        rev, cur = edits_load()
    except ValueError as e:
        return err(500, f"edits.json cannot be read: {e}")
    if b["rev"] != rev:           # no await between this check and the write: no other request can slip in
        return web.json_response({"error": "The edits changed somewhere else.",
                                  "current": {"rev": rev, "edits": cur if cur is not None else {}}}, status=409)
    if cur is not None and cur == b["edits"]:
        return web.json_response({"rev": rev, "same": True})
    out = json.dumps({"rev": rev + 1, "saved": int(time.time()), "edits": b["edits"]}, ensure_ascii=False, indent=1).encode("utf-8")
    if len(out) > EDITS_MAX + 4096:
        return err(413, "The edits are over 1 MB.")
    try:
        STATE.mkdir(parents=True, exist_ok=True)
        tmp = EDITS_FILE.with_name(EDITS_FILE.name + ".tmp-" + secrets.token_hex(4))
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, out); os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, EDITS_FILE)
    except OSError as e:
        return err(500, f"Could not save: {e.strerror or e}")
    _edits["sig"] = None
    _au["data"] = None               # a folder may have changed: the next /api/auto reads the live facts again
    daylog.edits_diff(None if rev == 0 else cur, b["edits"])
    return web.json_response({"rev": rev + 1})


# ---------- the hook events and the day log (daylog.py) ----------
async def hook_post(req):
    """POST {name, ev: "prompt" | "turn"}: hook.sh tells the server that the user sent a prompt, or that Claude finished a turn. Only the day log reads it."""
    try:
        b = await req.json()
    except ValueError:
        return err(400, "Bad request")
    name, ev = (b.get("name"), b.get("ev")) if isinstance(b, dict) else (None, None)
    if not isinstance(name, str) or not NAME_RE.fullmatch(name) or ev not in ("prompt", "turn"):
        return err(400, "Bad request")
    daylog.session("prompt" if ev == "prompt" else "turn-done", name[2:], META.get(name))
    return web.json_response({"ok": True})


async def log_get(req):
    """GET /api/log?from=YYYY-MM-DD&to=YYYY-MM-DD -> {from, to, events}: the day log, oldest first. No `from`: today. No `to`: the day of `from`."""
    today = time.strftime("%Y-%m-%d")
    a, b = req.query.get("from") or today, req.query.get("to") or req.query.get("from") or today
    frm, to = daylog.parse_day(a), daylog.parse_day(b)
    if not frm or not to or frm > to or (to - frm).days + 1 > daylog.MAX_DAYS:
        return err(400, f"Give from and to as YYYY-MM-DD, at most {daylog.MAX_DAYS} days apart.")
    ev = await asyncio.get_running_loop().run_in_executor(None, daylog.read, STATE, frm, to)
    return web.json_response({"from": a, "to": b, "events": ev[-20000:]})


# ---------- live facts about each project (GET /api/auto) ----------
# Read-only. For each project in data.js it reports
#   status  the newest status line of the project's own LOG.md (project-management/LOG.md, or LOG.md), with its date.
#           None when the folder has none. Most projects have none.
#   age_ts  the newest modification time of the project's Claude transcripts
#   ext     sessions that began after the data.js snapshot and that this server did not start. Agent Desk has no
#           snapshot time (data.js "snapshot" is empty), so this list is always empty.
# It reads ~/.claude/projects (DESK_CLAUDE_PROJECTS for tests): file names and times, and the first 256 KB and last 64 KB
# of a new transcript for its title. It writes nothing. Results are cached by file time and size.
AU_HEAD, AU_TAIL, AU_EXT_MAX, AU_TTL_S = 256 * 1024, 64 * 1024, 20, 2.0
AU_DATE_RE = re.compile(r"\d{4}-\d\d-\d\d")
_au = {"t": 0.0, "data": None}
_au_file = {}          # path -> (mtime_ns, size, parsed): status of one record file
_au_desc = {}          # path -> (mtime_ns, size, parsed): title of one new transcript
_au_snap = {"sig": None, "epoch": None, "text": ""}


def au_plain(s):
    s = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", s)                 # [text](url) -> text
    s = re.sub(r"\[\[([^\]|]*\|)?([^\]]*)\]\]", r"\2", s)          # [[page|text]] -> text
    return re.sub(r"\s+", " ", re.sub(r"[*_`]+", "", s)).strip()


def au_cut(t, n=240):
    t = t.strip().rstrip(" ;:,")
    if len(t) > n:
        t = t[:n].rsplit(" ", 1)[0].rstrip(" ;:,.") + "…"
    return (t[0].upper() + t[1:]) if t else ""


def au_para(lines):
    """The first paragraph of plain text. "" when the section opens with a table, list, quote, code, or an italic note."""
    para = []
    for ln in lines:
        s = ln.strip()
        if not s:
            if para: break
            continue
        if s.startswith(("#", "|", ">", "---", "```", "<")) or re.match(r"[-+] |\d+[.)] ", s) or (not para and re.match(r"[*_][^*_]", s)):
            if para: break
            return ""
        para.append(s)
    return " ".join(para)


def au_lead(par):
    """The bold lead of a paragraph ("**Stage: ...**"), else its first sentence."""
    m = re.match(r"\*\*(.+?)\*\*", par)
    t = m.group(1) if m else (re.match(r"(.{20,260}?[.!?])(\s|$)", par) or [None, par])[1]
    return au_cut(re.sub(r"^(Stage|State|Status)\s*:\s*", "", au_plain(t), flags=re.I))


def au_section(lines, i):
    out = []
    for ln in lines[i + 1:]:
        if re.match(r"##\s", ln): break
        out.append(ln)
    return out


def au_from_log(txt):
    """The snapshot status of a LOG.md: the lead of its "Current state" (else any "snapshot") section.
    With no usable snapshot: the heading of its newest dated entry, marked kind "entry"."""
    lines = txt.splitlines()
    for pat in (r"##\s+Current state\b", r"##\s+.*\bsnapshot\b"):
        for i, ln in enumerate(lines):
            if re.match(pat, ln, re.I):
                t = au_lead(au_para(au_section(lines, i)))
                if t:
                    d = AU_DATE_RE.search(ln)
                    return {"kind": "snapshot", "date": d.group(0) if d else "", "text": t}
    for ln in lines:
        m = re.match(r"##\s+(\d{4}-\d\d-\d\d)\b[^\w]*(.*)", ln)
        if m:
            t = au_cut(au_plain(re.sub(r"^[\s:—–-]+", "", m.group(2))))
            if t:
                return {"kind": "entry", "date": m.group(1), "text": t}
    return None


def au_file(path, parse):
    """parse(text of the first 200 KB of path), cached by the file's time and size. None when it cannot be read."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    hit = _au_file.get(path)
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        return hit[2]
    try:
        with open(path, "rb") as fh:
            txt = fh.read(200_000).decode("utf-8", "replace")
    except OSError:
        return None
    res = parse(txt)
    _au_file[path] = (st.st_mtime_ns, st.st_size, res)
    return res


def au_status(folder):
    d = Path(folder)
    for rel in ("project-management/LOG.md", "LOG.md"):
        r = au_file(d / rel, au_from_log)
        if r: return dict(r, src="LOG.md")
    return None


def au_snapshot():
    """(epoch, text) of the "snapshot" time in data.js, or (None, "")."""
    try:
        st = DATA_JS.stat(); sig = (st.st_mtime_ns, st.st_size)
        if _au_snap["sig"] != sig:
            with open(DATA_JS, errors="replace") as fh:
                m = re.search(r'"snapshot":\s*"([^"]+)"', fh.read(2000))
            ep = None
            if m:
                try: ep = time.mktime(time.strptime(m.group(1), "%Y-%m-%d %H:%M"))
                except ValueError: pass
            _au_snap.update(sig=sig, epoch=ep, text=m.group(1) if m else "")
    except OSError:
        pass
    return _au_snap["epoch"], _au_snap["text"]


def au_text_of(c):
    if isinstance(c, str): return c
    if isinstance(c, list):
        return " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")
    return ""


def au_clean(s, n):
    s = re.sub(r"<system-reminder>.*?</system-reminder>", "", s, flags=re.S)
    s = re.sub(r"\s+", " ", s).strip()
    return s[:n] + ("…" if len(s) > n else "")


def au_describe(path, size):
    """{"title": ...} for a transcript, or None when it holds no prompt yet. Reads its head and tail, not the whole file.
    The title is the custom title if the session has one, else the first prompt."""
    try:
        with open(path, "rb") as fh:
            head = fh.read(AU_HEAD)
            tail = b""
            if size > AU_HEAD:
                fh.seek(max(AU_HEAD, size - AU_TAIL)); tail = fh.read(AU_TAIL)
    except OSError:
        return None
    hl = head.split(b"\n")
    if size > len(head): hl = hl[:-1]                     # the last line may be cut
    tl = tail.split(b"\n")[1:] if tail else []            # the first line may be cut
    title = prompt = None
    for ln in hl + tl:
        if b'"custom-title"' in ln:
            try: title = json.loads(ln).get("customTitle") or title
            except ValueError: pass
    for ln in hl:
        if prompt is None and b'"type":"user"' in ln:
            try: o = json.loads(ln)
            except ValueError: continue
            if o.get("isSidechain") or o.get("isMeta"): continue
            c = au_clean(au_text_of((o.get("message") or {}).get("content")), 220)
            if c and not c.startswith(("<", "Caveat:", "[Request interrupted")):
                prompt = c
    if prompt is None and size <= AU_HEAD:
        return None                                       # the whole file has no prompt: nothing to show
    return {"title": (catchup.best_title(path) or title or prompt or "Untitled session")[:90]}      # custom title, ai title, first prompt (catchup.py)


def au_build():
    t0 = time.perf_counter()
    dirs = project_dirs()
    cut, snap = au_snapshot()
    ok = {pid: d for pid, d in dirs.items() if d and folder_check(d, must_exist=False)[0]}     # a refused folder gives no facts
    encs = sorted(((re.sub(r"[^A-Za-z0-9]", "-", d), pid) for pid, d in ok.items()), key=lambda x: -len(x[0]))
    owned = {}
    try:
        entries = [e for e in os.scandir(CLAUDE_PROJECTS) if e.is_dir()]
    except OSError:
        entries = []
    for e in entries:
        for enc, pid in encs:
            if e.name == enc or e.name.startswith(enc + "-"):
                owned.setdefault(pid, []).append(e.path); break
    mine = {m.get("sid") for m in META.values()}
    out, seen = {}, set()
    for pid, folder in dirs.items():
        newest, cands = None, []
        for fo in owned.get(pid, []):
            try:
                it = list(os.scandir(fo))
            except OSError:
                continue
            for f in it:
                if not f.name.endswith(".jsonl"): continue
                try: st = f.stat()
                except OSError: continue
                if not f.is_file(): continue
                newest = st.st_mtime if newest is None else max(newest, st.st_mtime)
                born = getattr(st, "st_birthtime", st.st_ctime)
                sid = f.name[:-6]
                if cut is not None and born > cut and UUID_RE.fullmatch(sid) and sid not in mine:
                    cands.append((st.st_mtime, born, sid, f.path, st.st_size, st.st_mtime_ns))
        ext = []
        for mt, born, sid, path, size, mns in sorted(cands, reverse=True)[:AU_EXT_MAX]:
            seen.add(path)
            hit = _au_desc.get(path)
            if not hit or hit[0] != mns or hit[1] != size:
                hit = (mns, size, au_describe(path, size)); _au_desc[path] = hit
            if hit[2]:
                ext.append({"sid": sid, "title": hit[2]["title"], "mtime": int(mt), "born": int(born)})
        st_ = au_status(folder) if pid in ok and folder_check(folder)[0] else None
        out[pid] = {"age_ts": int(newest) if newest else None, "status": st_, "ext": ext}
    for p in [p for p in _au_desc if p not in seen]:       # forget transcripts that left the list
        _au_desc.pop(p, None)
    return {"snapshot": snap, "projects": out, "ms": round((time.perf_counter() - t0) * 1000, 1)}


async def auto_get(req):
    """GET /api/auto -> {snapshot, projects: {id: {age_ts, status, ext}}, ms}. See the block comment above."""
    now = time.monotonic()
    if _au["data"] is None or now - _au["t"] > AU_TTL_S or req.query.get("fresh"):
        _au["data"] = await asyncio.get_running_loop().run_in_executor(None, au_build)
        _au["t"] = time.monotonic()
    return web.json_response(_au["data"])


def main():
    global TOKEN
    TOKEN = load_token()
    load_meta()
    load_waved()
    load_ended()
    agy.init(STATE)
    catchup.init(CLAUDE_PROJECTS, STATE, data_js=DATA_JS, agy_mod=agy)
    daylog.configure(STATE, DATA_JS, edits_load, lambda sid: agy.title(sid) if agy.known(sid) else (lambda f: catchup.best_title(f) if f else None)(transcript(sid)))
    for f in (HOOK, LAUNCH, agy.STATUS_SH):
        if not os.access(f, os.X_OK):
            sys.exit(f"Not executable: {f}")
    app = web.Application(middlewares=[guard], client_max_size=max(NOTES_MAX, EDITS_MAX) + 16 * 1024)
    app.add_routes([
        web.get("/", index), web.get("/login", login), web.get("/api/ping", ping),
        web.get("/data.js", data_js), web.get("/favicon.ico", favicon), web.get("/{name:icon-32\\.png|apple-touch-icon\\.png}", icon), web.get("/vendor/{name}", vendor),
        web.get("/api/sessions", sessions), web.post("/api/start", start),
        web.post("/api/stop", stop), web.post("/api/keep", keep), web.post("/api/seen", seen),
        web.get("/api/notes", notes_get), web.put("/api/notes", notes_put), web.post("/api/feedback", feedback),
        web.post("/api/wave", wave), web.get("/api/tour", tour_get), web.post("/api/tour", tour_post),
        web.get("/api/tasks", tasks_get), web.put("/api/tasks", tasks_put), web.post("/api/task", task_post),
        web.get("/api/edits", edits_get), web.put("/api/edits", edits_put), web.get("/api/auto", auto_get),
        web.get("/api/shell", shell_get), web.post("/api/shell", shell_post), web.post("/api/paths", paths_post), web.post("/api/open", open_post),
        web.get("/ws", terminal), web.get("/api/attach", attach_argv), web.get("/api/replies", replies_get),
        web.post("/api/note", note_post),
        web.get("/api/briefs", briefs_list), web.get("/api/brief", brief_get), web.get("/api/folders", folders_get),
        web.post("/api/catchup", catchup.post_catchup), web.post("/api/titles", catchup.post_titles)])
    search.setup(app, web, STATE, CLAUDE_PROJECTS, project_dirs, lambda d: folder_check(d, must_exist=False)[0], err)   # search.py: GET /api/search, /api/search/sessions
    app.add_routes([web.post("/api/hook", hook_post), web.get("/api/log", log_get)])   # hook events, day log
    app.cleanup_ctx.append(sweeper)
    print(f"desk: http://127.0.0.1:{PORT}  tmux socket '{SOCK}'  state {STATE}", flush=True)
    web.run_app(app, host="127.0.0.1", port=PORT, print=None, access_log=None)


if __name__ == "__main__":
    main()
