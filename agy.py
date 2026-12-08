"""Antigravity (agy) sessions: everything the desk knows about the Antigravity CLI in one place. Added 2026-11-30.

A desk session has an engine: "claude" (the default) or "agy". An agy session is named d-<desk id> in tmux like any session. The desk id is a
fresh UUID that the desk picks, because agy picks its own conversation id and has no flag to set it. This module keeps the link between the two
and reads agy's store. It never writes to agy's folder (~/.gemini/antigravity-cli, DESK_AGY_HOME for tests).

Finding the conversation id (discovery). The desk starts agy with `--settings <file>` whose `statusLine` command is agy-status.sh. agy runs that
command with a JSON object on stdin, and the object holds `conversation_id` and `agent_state`. The command inherits DESK_NAME from the tmux session,
so it knows which desk session it belongs to. It writes the id to STATE/agy-ids/<desk id>. This is exact when two agy sessions start in one folder
at the same moment, because each session reports its own id. This module reads that file (conv_id) and keeps the link in STATE/agy.json.
(Checked on 2026-11-30 with agy 1.5.20: the command runs from the first screen, before the folder is trusted and before any prompt.)

What agy has, and what the desk reads from it (all read-only):
  conversation_summaries.db  one row per conversation, written at its first prompt: title (agy's own, generated), step_count,
                             last_modified_time (UTC), status, not_fully_idle. A conversation with no row has had no prompt.
  brain/<id>/.system_generated/logs/transcript.jsonl   one JSON object per step. The last reply is the last non-empty MODEL PLANNER_RESPONSE.
"""
import datetime, json, os, re, shlex, shutil, sqlite3, time
from pathlib import Path

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
HOME_DIR = Path(os.environ.get("DESK_AGY_HOME") or Path.home() / ".gemini/antigravity-cli")       # DESK_AGY_HOME: tests only
BIN = os.environ.get("DESK_AGY_BIN") or str(Path.home() / ".local/bin/agy")                       # DESK_AGY_BIN: tests only (a stub that is not agy)
if not os.environ.get("DESK_AGY_BIN") and not os.access(BIN, os.X_OK):
    BIN = shutil.which("agy", path=os.pathsep.join([str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")])) or BIN


def installed():
    """True when the agy program exists. The page hides the Antigravity button when it does not."""
    return os.access(BIN, os.X_OK)
DESK = Path(__file__).resolve().parent
STATUS_SH = DESK / "agy-status.sh"
STATE = Path(os.environ.get("DESK_STATE") or Path.home() / ".local/state/agentdesk")
MAP_MAX = 2000            # desk sessions kept in agy.json (the oldest go first)
SIDS_MAX = 600            # desk ids that /api/sessions lists (the newest)
TEXT_MAX = 20000
TAIL_BYTES = 2 * 1024 * 1024    # the transcript is read from its end, this much

MAP = {}                  # desk session id -> {id: agy conversation id or "", pid, cwd, at}


def init(state):
    global STATE
    STATE = Path(state)
    MAP.clear()
    try:
        d = json.loads((STATE / "agy.json").read_text())
        for k, v in (d.items() if isinstance(d, dict) else []):
            if UUID_RE.fullmatch(k) and isinstance(v, dict):
                MAP[k] = {"id": v.get("id") if isinstance(v.get("id"), str) and UUID_RE.fullmatch(v.get("id")) else "",
                          "pid": str(v.get("pid") or "")[:64], "cwd": str(v.get("cwd") or "")[:1024], "at": int(v.get("at") or 0)}
    except (OSError, ValueError):
        pass


def _save():
    if len(MAP) > MAP_MAX:
        for k in sorted(MAP, key=lambda k: MAP[k]["at"])[:len(MAP) - MAP_MAX]:
            MAP.pop(k, None)
    STATE.mkdir(parents=True, exist_ok=True)
    tmp = STATE / "agy.json.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, json.dumps(MAP, indent=1).encode())
    finally:
        os.close(fd)
    os.replace(tmp, STATE / "agy.json")


def known(sid):
    """True when sid is a desk session that runs (or ran) Antigravity."""
    return sid in MAP


def sids():
    """The desk ids of agy sessions, newest first, SIDS_MAX at most. The page marks these rows."""
    return sorted(MAP, key=lambda k: -MAP[k]["at"])[:SIDS_MAX]


def register(sid, pid, cwd):
    """A new agy session. Its conversation id is not known yet."""
    MAP[sid] = {"id": "", "pid": pid or "", "cwd": cwd or "", "at": int(time.time())}
    _save()


def forget(sid):
    """Drop a desk session that never got a conversation (no prompt was sent), so agy.json does not fill up with sessions that cannot be resumed."""
    if MAP.pop(sid, None) is not None:
        try: _save()
        except OSError: pass
        for f in (STATE / "agy-ids" / sid, STATE / "agy-brief" / sid / "AGENTS.md"):
            try: f.unlink()
            except OSError: pass
        try: (STATE / "agy-brief" / sid).rmdir()
        except OSError: pass


def conv_id(sid):
    """The agy conversation id of a desk session, or "" when agy has not reported one yet. agy-status.sh writes STATE/agy-ids/<desk id>; the id
    in agy.json is updated from it (a /new or /resume inside agy changes the id, and the desk follows)."""
    e = MAP.get(sid)
    if e is None:
        return ""
    try:
        v = (STATE / "agy-ids" / sid).read_text().strip()
    except OSError:
        v = ""
    if v and UUID_RE.fullmatch(v) and v != e["id"]:
        e["id"] = v
        try: _save()
        except OSError: pass
    return e["id"]


def cwd_of(sid):
    return (MAP.get(sid) or {}).get("cwd", "")


# ---------- agy's store ----------
_row_c = {}       # agy id -> (checked at, row or None)


def _row(aid):
    """The conversation_summaries row of a conversation, as a dict, or None. Cached for 2 s."""
    if not aid:
        return None
    now = time.time()
    c = _row_c.get(aid)
    if c and now - c[0] < 2:
        return c[1]
    row = None
    db = HOME_DIR / "conversation_summaries.db"
    if db.exists():
        try:
            con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1)
            try:
                r = con.execute("select title, step_count, last_modified_time, status, not_fully_idle from conversation_summaries where conversation_id=?",
                                (aid,)).fetchone()
            finally:
                con.close()
            if r:
                row = {"title": r[0] or "", "steps": r[1] or 0, "modified": _epoch(r[2]), "status": r[3] or "", "busy": bool(r[4])}
        except sqlite3.Error:
            row = None
    if len(_row_c) > 500:
        _row_c.clear()
    _row_c[aid] = (now, row)
    return row


def _epoch(s):
    try:
        return datetime.datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except (ValueError, TypeError):
        return 0.0


def _tpath(aid):
    p = HOME_DIR / "brain" / aid / ".system_generated" / "logs" / "transcript.jsonl"
    return p if p.is_file() else None


def transcript(sid):
    """The path that stands for the "transcript" of a desk session: agy's transcript.jsonl of its conversation. None when the conversation
    does not exist in agy's store: it has no row and no transcript, which means no prompt was sent. Then there is nothing to resume."""
    aid = conv_id(sid)
    if not aid or not UUID_RE.fullmatch(aid):
        return None
    p = _tpath(aid)
    if p:
        return p
    return (HOME_DIR / "conversations" / f"{aid}.db") if _row(aid) else None


def mtime(sid):
    """When the conversation last changed (epoch), or 0."""
    aid = conv_id(sid)
    r = _row(aid)
    p = _tpath(aid) if aid else None
    m = 0.0
    if p:
        try: m = p.stat().st_mtime
        except OSError: pass
    return max(m, r["modified"] if r else 0.0)


def title(sid):
    """agy's own title of the conversation (generated after the first prompt), or None."""
    r = _row(conv_id(sid))
    return (re.sub(r"\s+", " ", r["title"]).strip()[:90] or None) if r else None


# ---------- replies ----------
_rep_c = {}       # path -> (mtime_ns, size, rows)


def _parse(data, whole):
    """Replies from lines of transcript.jsonl, oldest first: [{ts, text, last}]. One turn (from a USER_INPUT step to the next) is one reply:
    its non-empty MODEL PLANNER_RESPONSE steps joined. A cut first line is skipped, and so is a turn whose start was cut."""
    lines = data.split(b"\n")
    if not whole:
        lines = lines[1:]
    turns, cur = [], ({"texts": [], "ts": ""} if whole else None)
    for line in lines:
        if not line.strip():
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if not isinstance(d, dict):
            continue
        if d.get("type") == "USER_INPUT":
            if cur is not None:
                turns.append(cur)
            cur = {"texts": [], "ts": ""}
        elif cur is not None and d.get("source") == "MODEL" and d.get("type") == "PLANNER_RESPONSE":
            c = d.get("content")
            if isinstance(c, str) and c.strip():
                cur["texts"].append(c.strip())
                cur["ts"] = d.get("created_at") or cur["ts"]
    if cur is not None:
        turns.append(cur)
    return [{"ts": _epoch(t["ts"]) if t["ts"] else 0.0, "text": "\n\n".join(t["texts"]), "last": t["texts"][-1]} for t in turns if t["texts"]]


def read_replies(path, limit=10):
    """[{n, ts, text, last}] newest first, for the transcript at path. Cached by modification time and size. The time of the newest reply is the later
    of its step time and the file's modification time when the reply is the last thing in the file (a step's time is when it began)."""
    st = os.stat(path)
    hit = _rep_c.get(str(path))
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        rows = hit[2]
    else:
        size, n = st.st_size, TAIL_BYTES
        with open(path, "rb") as f:
            start = max(0, size - n)
            f.seek(start)
            data = f.read()
        rows = _parse(data, start == 0)
        if len(_rep_c) > 64:
            _rep_c.clear()
        _rep_c[str(path)] = (st.st_mtime_ns, st.st_size, rows)
    out = list(reversed(rows[-limit:]))
    res = [{"n": i + 1, "ts": r["ts"], "text": r["text"][:TEXT_MAX * 2], "last": r["last"]} for i, r in enumerate(out)]
    if res and res[0]["ts"] < st.st_mtime and _tail_is_reply(path, res[0]["last"]):
        res[0]["ts"] = st.st_mtime
    return res


def _tail_is_reply(path, last):
    """True when the last non-empty line of the file is the reply `last` itself (the file ends with the reply)."""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 65536))
            lines = [x for x in f.read().split(b"\n") if x.strip()]
        d = json.loads(lines[-1])
        return d.get("type") == "PLANNER_RESPONSE" and isinstance(d.get("content"), str) and d["content"].strip() == last
    except (OSError, ValueError, IndexError):
        return False


def replies(sid, limit=10):
    p = transcript(sid)
    if not p or p.suffix != ".jsonl":
        return []
    return read_replies(p, limit)


# ---------- starting agy ----------
def settings_file():
    """The per-launch settings of an agy session: agy's `statusLine` command is agy-status.sh. ~/.gemini/antigravity-cli/settings.json is not changed."""
    f = STATE / "agy-settings.json"
    f.write_text(json.dumps({"statusLine": {"type": "command", "command": shlex.quote(str(STATUS_SH)), "enabled": True}}, indent=1))
    return str(f)


def write_brief(sid, text):
    """The thread brief of an agy session goes into an AGENTS.md in a folder of the desk's own state, and agy gets that folder with --add-dir.
    agy reads AGENTS.md as an always-on rule (checked 2026-11-30: a rule in an added folder shaped the reply). Nothing is written in the project."""
    d = STATE / "agy-brief" / sid
    d.mkdir(parents=True, exist_ok=True)
    f = d / "AGENTS.md"
    f.write_text(text + "\n")
    os.chmod(f, 0o600)
    return str(d)


def argv(sid, resume_id=None, brief_dir=None):
    a = [BIN]
    if resume_id:
        a += ["--conversation", resume_id]
    a += ["--settings", settings_file()]
    if brief_dir:
        a += ["--add-dir", brief_dir]
    return a
