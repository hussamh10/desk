"""Catch-up and session titles: what the desk shows under "Where it stands" ("Where we were") and the titles that Claude Code wrote.

Two jobs, both read-only on the transcripts (~/.claude/projects/<folder>/<id>.jsonl) and both free of tokens:

1. `POST /api/catchup {sids, key?, mark?}`: for each session, the lead of Claude's last reply, and the whole reply.
   The reply comes from replies.py (its `last` text block gives the lead; its `text` is the whole turn).
   `key` is "<project id>/<thread id>" (the thread on screen). The server keeps when the user last looked at that thread
   (STATE/catchup-seen.json) and answers it as `seen`. `mark: true` sets it to now.
2. `POST /api/titles {sids, rev?}`: the last `custom-title` (the user's /rename or `claude -n`) and the last `ai-title`
   (written by Claude Code after the first exchange) of each session. The page applies them to its session rows.

A transcript can be hundreds of MB. Both jobs read from the end in windows of 256 KB, 1 MB, and 4 MB, and look for the bytes
`"type":"ai-title"` before they parse a line. Results are cached by modification time and size. A transcript that only
grew is scanned from its old end.
"""
import asyncio, hashlib, json, os, re, tempfile, time
from pathlib import Path
from aiohttp import web
import replies

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
KEY_RE = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}/[A-Za-z0-9_][A-Za-z0-9_-]{0,63}")
PROJECTS = Path.home() / ".claude/projects"
STATE = Path.home() / ".local/state/agentdesk"

LEAD_CHARS = 350               # the lead is cut at a sentence end at or before this
LEAD_MIN = 90                  # ... and is not shorter than this unless the reply is
LEAD_SENTENCES = 3
TEXT_MAX = 20000               # characters of the whole reply that the route sends
CATCHUP_SIDS = 25              # sessions answered in one call: the most recently changed
CATCHUP_ACCEPT = 80            # ids read from the body
SIDS_MAX = 1200                # titles: sessions in one call (47 KB of ids; the body limit is 64 KB)
TITLE_MAX = 90
WINDOWS = (256 * 1024, 1024 * 1024, 4 * 1024 * 1024)       # tail windows for the title search; a title older than the last 4 MB is not found
OVERLAP = 4096
SEEN_MAX = 2000
INDEX_TTL = 5.0

PAT_AI, PAT_CU = b'"type":"ai-title"', b'"type":"custom-title"'


DATA_JS = Path(__file__).resolve().parent / "data.js"      # the same file server.py reads


AGY = None        # agy.py, set by init(): the sessions that run Antigravity are read from agy's store, not from ~/.claude/projects


def init(projects, state, data_js=None, agy_mod=None):
    global PROJECTS, STATE, DATA_JS, AGY
    PROJECTS, STATE, AGY = Path(projects), Path(state), agy_mod
    if data_js:
        DATA_JS = Path(data_js)


# ---------- finding a transcript ----------
_idx = {"t": 0.0, "map": {}}


def _index(fresh=False):
    """{session id: (path, mtime_ns, size)} for every transcript. One scan of the folders, kept for INDEX_TTL seconds.
    When a session id is in two folders (a resume from another folder), the newest file wins."""
    now = time.monotonic()
    if not fresh and _idx["map"] and now - _idx["t"] < INDEX_TTL:
        return _idx["map"]
    out = {}
    try:
        folders = [e.path for e in os.scandir(PROJECTS) if e.is_dir()]
    except OSError:
        folders = []
    for fo in folders:
        try:
            it = os.scandir(fo)
        except OSError:
            continue
        with it:
            for e in it:
                n = e.name
                if not n.endswith(".jsonl") or not UUID_RE.fullmatch(n[:-6]):
                    continue
                try:
                    st = e.stat()
                except OSError:
                    continue
                if not e.is_file():
                    continue
                old = out.get(n[:-6])
                if not old or st.st_mtime_ns > old[1]:
                    out[n[:-6]] = (e.path, st.st_mtime_ns, st.st_size)
    _idx.update(t=now, map=out)
    return out


# ---------- titles ----------
_T = {}      # path -> (mtime_ns, size, custom, ai)


def _last_in(buf, pat, key):
    """The last non-empty string under `key` in a line of buf that holds pat as its "type". A line cut by the start of buf fails to parse and is skipped."""
    end = len(buf)
    while True:
        i = buf.rfind(pat, 0, end)
        if i < 0:
            return None
        ls = buf.rfind(b"\n", 0, i) + 1
        le = buf.find(b"\n", i)
        if le < 0:
            le = len(buf)
        try:
            d = json.loads(buf[ls:le])
            v = d.get(key) if isinstance(d, dict) and d.get("type") == pat[8:-1].decode() else None
            if isinstance(v, str) and v.strip():
                return re.sub(r"\s+", " ", v).strip()
        except ValueError:
            pass
        end = i


def titles(path):
    """(custom title, ai title) of a transcript; each is None when the file has none in its last 4 MB.
    Cached by modification time and size. A file that only grew is read from its old end."""
    st = os.stat(path)
    key = (st.st_mtime_ns, st.st_size)
    hit = _T.get(path)
    if hit and hit[0] == key[0] and hit[1] == key[1]:
        return hit[2], hit[3]
    size = st.st_size
    prev = hit if hit and hit[1] <= size else None
    cu = ai = None
    with open(path, "rb") as f:
        floor = max(0, prev[1] - OVERLAP) if prev else max(0, size - WINDOWS[-1])
        for w in WINDOWS:
            start = max(floor, size - w)
            f.seek(start)
            buf = f.read(size - start)
            if cu is None:
                cu = _last_in(buf, PAT_CU, "customTitle")
            if ai is None:
                ai = _last_in(buf, PAT_AI, "aiTitle")
            if (cu and ai) or start <= floor:
                break
    if prev:
        cu, ai = cu or prev[2], ai or prev[3]
    if len(_T) > 3000:
        _T.clear()
    _T[path] = (key[0], key[1], cu and cu[:TITLE_MAX], ai and ai[:TITLE_MAX])
    return _T[path][2], _T[path][3]


# ---------- which custom titles did the desk write itself? ----------
# The desk starts a session of a thread with `claude -n <thread name>`, and Claude Code writes that name as a `custom-title`. It says nothing
# about the session. A custom title counts as desk-written when, after the cleaning that POST /api/start does, it equals (ignoring case)
#   - the title that the desk passed at start (sessions.json and ended.json keep it), or
#   - the current or snapshot name of the session's thread, or the name or id of its project (data.js and edits.json).
# A custom title that differs from all of these is the user's own (/rename) and wins.
_N = {"sig": None, "map": {}}


def _norm(x):
    return re.sub(r"\s+", " ", re.sub(r"[^\w .,()'-]", " ", str(x or ""))).strip().lower()


def _jload(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def _names():
    """{session id: set of cleaned lower-case names that the desk could have passed with -n}. Rebuilt when one of the four files changes."""
    files = [DATA_JS, STATE / "edits.json", STATE / "sessions.json", STATE / "ended.json"]
    sig = []
    for f in files:
        try:
            st = os.stat(f)
            sig.append((st.st_mtime_ns, st.st_size))
        except OSError:
            sig.append(None)
    if sig == _N["sig"]:
        return _N["map"]
    out = {}

    def add(sid, *names):
        if isinstance(sid, str):
            out.setdefault(sid, set()).update(n for n in (_norm(x) for x in names if isinstance(x, str)) if n)
    try:
        txt = DATA_JS.read_text()
        d = json.loads(txt[txt.index("{", txt.index("window.DESK")):txt.rindex("}") + 1])
    except (OSError, ValueError):
        d = {}
    ed = _jload(STATE / "edits.json")
    ep = ((ed or {}).get("edits") or {}).get("p") or {} if isinstance(ed, dict) else {}
    for p in d.get("projects", []) or []:
        e = ep.get(p.get("id")) or {}
        pn = [p.get("id"), p.get("name"), e.get("name")]
        for x in p.get("unfiled", []) or []:
            add(x[2], *pn)
        for x in (e.get("unfiled") or []):
            add(x[2], *pn)
        for t in p.get("threads", []) or []:
            et = (e.get("threads") or {}).get(t.get("id")) or {}
            for x in (t.get("sessions") or []) + (et.get("sessions") or []):
                add(x[2], t.get("name"), et.get("name"), *pn)
    for pid, e in ep.items():            # threads and sessions that exist only in the edit store
        for tid, et in (e.get("threads") or {}).items():
            for x in et.get("sessions") or []:
                add(x[2], et.get("name"), pid, e.get("name"))
    m = _jload(STATE / "sessions.json")
    for name, v in (m.items() if isinstance(m, dict) else []):
        if isinstance(v, dict):
            add(v.get("sid") or name[2:], v.get("title"))
    en = _jload(STATE / "ended.json")
    for sid, v in (en.items() if isinstance(en, dict) else []):
        if isinstance(v, dict):
            add(sid, v.get("title"))
    _N.update(sig=sig, map=out)
    return out


def classify(sid, cu, ai):
    """(title, source) for a session from its custom and ai titles. Order: the user's own custom title ("custom"), the ai title ("ai"),
    a custom title that the desk wrote itself ("desk"), else None. The desk's own rename and the first prompt are the page's."""
    if cu and _norm(cu) not in _names().get(sid, ()):
        return cu, "custom"
    if ai:
        return ai, "ai"
    if cu:
        return cu, "desk"
    return None


def best_title(path):
    """The title for a transcript, in the order of classify(), or None. The session id is the file name."""
    try:
        cu, ai = titles(path)
    except OSError:
        return None
    c = classify(Path(path).stem, cu, ai)
    return c[0] if c else None


# ---------- the lead of a reply ----------
_FENCE = re.compile(r"^\s*(```|~~~)")
_ABBR = re.compile(r"(?:\b(?:e\.g|i\.e|vs|etc|cf|approx|Fig|No|Dr|Mr|Ms)|\b[A-Z])\.$")


def plain(md, headings=True):
    """Markdown as plain lines: no heading marks, no code blocks, no tables, no rules; list marks and emphasis dropped; links keep their text.
    headings=False leaves the heading lines out (a heading is not a sentence)."""
    out, fence = [], False
    for raw in md.splitlines():
        if _FENCE.match(raw):
            fence = not fence
            continue
        if fence:
            continue
        s = raw.strip()
        if not s or s.startswith("|") or re.fullmatch(r"[-*_=\s]{3,}", s) or re.fullmatch(r"<[^>]+>", s):
            continue
        if re.match(r"#{1,6}\s", s):
            if not headings:
                continue
            s = re.sub(r"^#{1,6}\s+", "", s)
        s = re.sub(r"^>+\s?", "", s)
        s = re.sub(r"^(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?", "", s)
        s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", s)
        s = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", s)
        s = re.sub(r"(\*\*|__)(.+?)\1", r"\2", s)
        s = re.sub(r"(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?![\w*])", r"\1", s)
        s = re.sub(r"`([^`]*)`", r"\1", s)
        s = re.sub(r"[ \t]+", " ", s).strip()
        if s:
            out.append(s)
    return "\n".join(out)


def lead(md):
    """The first ~3 sentences of a reply, about LEAD_CHARS characters at most, as plain text. Cut at a sentence end, else at a line end, else at a space."""
    t = plain(md, headings=False) or plain(md)
    if len(t) <= LEAD_CHARS and t.count("\n") < 6:
        n_sent = sum(1 for _ in re.finditer(r"[.!?](?:\s|$)", t))
        if n_sent <= LEAD_SENTENCES:
            return t
    cuts = []                      # candidate end positions of a unit (a sentence, or a line)
    for m in re.finditer(r"[.!?](?=\s|$)|\n", t):
        e = m.end() if t[m.start()] != "\n" else m.start()
        head = t[:e]
        if t[m.start()] != "\n" and _ABBR.search(head):
            continue
        if cuts and cuts[-1] == e:          # a sentence end right before a line end is one unit
            continue
        cuts.append(e)
    best, count = 0, 0
    for e in cuts:
        if e > LEAD_CHARS:
            break
        count += 1
        best = e
        if count >= LEAD_SENTENCES and e >= LEAD_MIN:
            break
    if best < LEAD_MIN and len(t) > LEAD_CHARS:        # no usable end: cut at a space
        sp = t.rfind(" ", 0, LEAD_CHARS)
        return t[:sp if sp > 40 else LEAD_CHARS].rstrip(" ,;:") + "…"
    if best == 0:
        return t
    return t[:best].strip()


# ---------- one transcript ----------
_C = {}      # path -> (mtime_ns, size, item or None)


def catchup_item(path):
    """{ts, lead, text, chars} for the last reply of the transcript at path, or None when it has no reply."""
    st = os.stat(path)
    hit = _C.get(path)
    if hit and hit[0] == st.st_mtime_ns and hit[1] == st.st_size:
        return hit[2]
    item = None
    try:
        _rev, rows = replies.read(path, limit=1)
    except OSError:
        rows = []
    if rows:
        r = rows[0]
        text = r["text"]
        item = {"ts": r["ts"], "lead": lead(r.get("last") or text), "text": text[:TEXT_MAX], "chars": len(text)}
        if not item["lead"]:
            item["lead"] = lead(text)
        if not item["lead"]:
            item = None
    if len(_C) > 400:
        _C.clear()
    _C[path] = (st.st_mtime_ns, st.st_size, item)
    return item


# ---------- when the user last looked at a thread ----------
_seen = {"v": None}


def _seen_file():
    return STATE / "catchup-seen.json"


def _seen_load():
    if _seen["v"] is None:
        try:
            d = json.loads(_seen_file().read_text())
            _seen["v"] = {k: float(v) for k, v in d.items() if KEY_RE.fullmatch(k)} if isinstance(d, dict) else {}
        except (OSError, ValueError, TypeError):
            _seen["v"] = {}
    return _seen["v"]


def _seen_set(key, at):
    v = _seen_load()
    v[key] = at
    if len(v) > SEEN_MAX:
        for k in sorted(v, key=v.get)[:len(v) - SEEN_MAX]:
            v.pop(k)
    f = _seen_file()
    try:
        f.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=f.parent, prefix=".catchup-seen-")
        with os.fdopen(fd, "w") as fh:
            json.dump(v, fh)
        os.chmod(tmp, 0o600)
        os.replace(tmp, f)
    except OSError as e:
        print(f"desk: could not save catchup-seen.json: {e!r}", flush=True)


# ---------- routes ----------
def _err(code, msg):
    return web.json_response({"error": msg}, status=code)


async def _body(req):
    try:
        b = await req.json()
    except ValueError:
        return None
    return b if isinstance(b, dict) else None


def _sids(b, cap):
    """The session ids of the body, as UUIDs, no repeats, `cap` at most. None when `sids` is not a list."""
    s = b.get("sids")
    if not isinstance(s, list):
        return None
    out = []
    for x in s:
        if isinstance(x, str) and UUID_RE.fullmatch(x) and x not in out:
            out.append(x)
        if len(out) >= cap:
            break
    return out


def _agy_item(sid):
    """{ts, lead, text, chars, title} for the last reply of an Antigravity session (agy.py reads its transcript), or None."""
    p = AGY.transcript(sid)
    if not p or p.suffix != ".jsonl":
        return None
    rows = AGY.read_replies(p, 1)
    if not rows:
        return None
    r = rows[0]
    it = {"ts": r["ts"], "lead": lead(r["last"] or r["text"]) or lead(r["text"]), "text": r["text"][:TEXT_MAX], "chars": len(r["text"]), "title": AGY.title(sid) or ""}
    return it if it["lead"] else None


def _catchup(sids):
    idx = _index()
    items = {}
    if AGY:
        for sid in [s for s in sids if AGY.known(s)][:CATCHUP_SIDS]:
            try:
                it = _agy_item(sid)
            except OSError:
                continue
            if it:
                items[sid] = it
        sids = [s for s in sids if not AGY.known(s)]
    have = sorted(((idx[s][1], s) for s in sids if s in idx), reverse=True)[:CATCHUP_SIDS]
    for _mt, sid in have:
        path = idx[sid][0]
        try:
            it = catchup_item(path)
            c = classify(sid, *titles(path))
        except OSError:
            continue
        if it:
            items[sid] = dict(it, title=c[0] if c else "")
    return items


async def post_catchup(req):
    """POST /api/catchup {sids: [session id], key?: "<project id>/<thread id>", mark?: bool}
    -> {items: {sid: {ts, lead, text, chars, title}}, seen, now}. Sessions without a transcript or a reply are left out.
    `seen` is when the user last looked at the thread `key` (epoch; 0 when never: the first call records now). `mark: true` records now."""
    b = await _body(req)
    sids = _sids(b, CATCHUP_ACCEPT) if b is not None else None
    if sids is None:
        return _err(400, "Bad request")
    key = b.get("key")
    if key is not None and not (isinstance(key, str) and KEY_RE.fullmatch(key)):
        return _err(400, "Bad key")
    items = await asyncio.get_running_loop().run_in_executor(None, _catchup, sids)
    now = time.time()
    seen = 0.0
    if key:
        old = _seen_load().get(key)
        if old is None or b.get("mark") is True:
            _seen_set(key, now)
            seen = now           # the first look at a thread, or an explicit mark: nothing is new
        else:
            seen = old
    return web.json_response({"items": items, "seen": seen, "now": now})


def _titles(sids):
    idx = _index()
    out = {}
    for sid in sids:
        if AGY and AGY.known(sid):          # agy's own generated title; it is shown below the desk's own rename, as an ai title is
            t = AGY.title(sid)
            if t:
                out[sid] = [t, "ai"]
            continue
        if sid not in idx:
            continue
        try:
            c = classify(sid, *titles(idx[sid][0]))
        except OSError:
            continue
        if c:
            out[sid] = list(c)
    return out


async def post_titles(req):
    """POST /api/titles {sids: [session id], rev?} -> {rev, titles: {sid: [title, "custom" | "ai"]}}, or {rev, unchanged: true} when `rev` is current.
    A session with neither title is left out; the page keeps the first prompt it has."""
    b = await _body(req)
    sids = _sids(b, SIDS_MAX) if b is not None else None
    if sids is None:
        return _err(400, "Bad request")
    tt = await asyncio.get_running_loop().run_in_executor(None, _titles, sids)
    rev = hashlib.md5(json.dumps(tt, sort_keys=True).encode()).hexdigest()[:12]
    if b.get("rev") == rev:
        return web.json_response({"rev": rev, "unchanged": True})
    return web.json_response({"rev": rev, "titles": tt})
