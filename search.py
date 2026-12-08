"""Full-text search inside Claude Code session transcripts, for the desk's Cmd+P box.

What it does
  - Keeps an index of what you and Claude wrote: user prompts and assistant text blocks. It leaves out tool calls, tool results,
    thinking, system reminders, attachments, sub-agent transcripts, and the lines Claude Code writes for itself (api-request*, ...).
  - The index is one SQLite file, <DESK_STATE>/search.db (mode 0600). It uses FTS5. Delete the file and the server builds it again.
  - It reads the transcripts in ~/.claude/projects (DESK_CLAUDE_PROJECTS for tests) and never writes there.
  - A transcript is indexed when its folder maps to a project of the desk (the same rule as the "new sessions" list in server.py).
    The desk does not need a record of the session.
  - Routes (both GET, both behind the server's cookie, Host, and Origin checks):
      /api/search?q=<text>[&project=<id>][&limit=<n>]   transcript matches
      /api/search/sessions                              every indexed transcript: {sid, pid, mtime, n (messages indexed), title}, newest first

How the index is kept
  - A background thread (daemon) builds it at server start. It handles one transcript at a time, newest first, and sleeps
    between short slices of work, so it uses about half of one core while it runs (WORK_S / REST_S).
  - A transcript is only appended to. The index remembers the byte offset it has read to, and reads only the new tail.
    A transcript that gets shorter is read again from the start.
  - The thread looks for changed transcripts every RESCAN_S seconds, and a query does the same when the last look is older than FRESH_S.
  - While the first build runs, a query answers from what is indexed so far and says `indexing: true`.

Limits: a message is stored up to TEXT_CAP characters. A user message over USER_SKIP characters is a pasted blob and is skipped.
A transcript line over LINE_SKIP bytes is skipped without parsing. A query is at most QUERY_MAX characters and 8 words.
"""
import json, os, re, sqlite3, threading, time
from datetime import datetime
from pathlib import Path

TEXT_CAP = 4096          # characters of one message that are stored
USER_SKIP = 20000        # a user message longer than this is a pasted blob: not indexed
LINE_SKIP = 120000       # a transcript line longer than this is not parsed
QUERY_MAX = 200
WORDS_MAX = 8
CAND = 1000              # matches read from the index before they are ranked
PER_SESSION = 2          # hits shown for one session
HITS_MAX = 40
SNIP = 160               # characters of a snippet
LEAD = 24                # characters of it before the first match: the page shows one line, often narrow
PHRASE_BOOST = 30 * 86400    # a phrase match ranks as if it were this many seconds newer
WORK_S, REST_S = 0.04, 0.03  # the build works for WORK_S, then sleeps REST_S
RESCAN_S = 60.0
FRESH_S = 10.0
SCHEMA = 1

UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
WORD_RE = re.compile(r"\w+", re.U)
REMIND_RE = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
CMD_RE = re.compile(r"<command-name>\s*(.*?)\s*</command-name>", re.S)
ARGS_RE = re.compile(r"<command-args>(.*?)</command-args>", re.S)
MACHINE = ("<local-command-", "<task-notification", "<system-reminder", "<bash-stdout", "<bash-stderr", "<command-message",
           "Caveat:", "[Request interrupted")
SKIP_FLAGS = (b'"isSidechain":true', b'"isMeta":true', b'"isCompactSummary":true', b'"isVisibleInTranscriptOnly":true')
WS_RE = re.compile(r"\s+")


def _ts(s):
    try:
        return int(datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp())
    except (ValueError, AttributeError):
        return 0


def _text_of(c):
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "\n".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str))
    return ""


def extract(line):
    """What one transcript line gives the index: ("m", role, ts, text) for a message (role 0 you, 1 Claude),
    ("title", kind, text) for a title line, or None. Most lines are tool calls and results: they are rejected from their first bytes."""
    if line.startswith(b'{"type":"'):
        if line.startswith(b'{"type":"custom-title"') or line.startswith(b'{"type":"ai-title"'):
            try:
                o = json.loads(line)
            except ValueError:
                return None
            t = o.get("customTitle") if o.get("type") == "custom-title" else o.get("aiTitle")
            return ("title", "custom" if o.get("type") == "custom-title" else "ai", t) if isinstance(t, str) and t.strip() else None
        return None
    if len(line) > LINE_SKIP or not line.startswith(b'{"parentUuid"'):
        return None
    head = line[:1500]
    if b'"role":"user"' in head:
        role = 0
    elif b'"role":"assistant"' in head:
        role = 1
    else:
        return None
    i = head.find(b'"content":')
    if i < 0:
        return None
    nxt = head[i + 10:i + 40]
    if not (nxt.startswith(b'"') or nxt.startswith(b'[{"type":"text"')):
        return None                    # tool_use, tool_result, thinking, image
    for fl in SKIP_FLAGS:
        if fl in line[:2500]:
            return None
    try:
        o = json.loads(line)
    except ValueError:
        return None
    if o.get("isSidechain") or o.get("isMeta") or o.get("isCompactSummary") or o.get("isVisibleInTranscriptOnly"):
        return None
    msg = o.get("message")
    if not isinstance(msg, dict):
        return None
    if role == 1 and msg.get("model") == "<synthetic>":
        return None
    if role == 0:
        org = o.get("origin")
        if isinstance(org, dict) and org.get("kind") not in (None, "human"):
            return None                # a task notification or a message from another session
    raw = _text_of(msg.get("content"))
    if not raw or (role == 0 and len(raw) > USER_SKIP):
        return None
    if role == 0 and raw.startswith("<command-name>"):
        m = CMD_RE.search(raw)
        a = ARGS_RE.search(raw)
        raw = ((m.group(1) if m else "") + " " + (a.group(1) if a else "")).strip()
    else:
        raw = REMIND_RE.sub("", raw)
        if role == 0 and raw.lstrip().startswith(MACHINE):
            return None
    text = WS_RE.sub(" ", raw).strip()
    if not text:
        return None
    return ("m", role, _ts(o.get("timestamp") or ""), text[:TEXT_CAP])


def tokens(q):
    ws = WORD_RE.findall(q.lower())
    return [w for w in ws if w][:WORDS_MAX]


def fts_and(ws):
    return " ".join(f'"{w}"*' if len(w) >= 3 else f'"{w}"' for w in ws)


def fts_phrase(ws):
    return '"' + " ".join(ws) + '" *' if len(ws) > 1 else None


def snippet(text, ws):
    """About SNIP characters of text around the best match: the window that holds the most of the query words, the earliest on a tie.
    The page marks the words itself."""
    lo = text.lower()
    occ = []                                   # (position, word number) at the start of a word
    for k, w in enumerate(ws):
        for m in re.finditer(r"(?<!\w)" + re.escape(w), lo):
            occ.append((m.start(), k))
            if len(occ) > 400:
                break
    pos = 0
    if len(ws) > 1:
        m = re.search(r"(?<!\w)" + r"\W+".join(re.escape(w) for w in ws), lo)
        if m:
            occ = [(m.start(), -1)]            # the words side by side: that is the best window
    if occ:
        best = -1
        for p0, _ in occ:
            lo_w = max(0, p0 - LEAD)
            n = len({k for q, k in occ if lo_w <= q < lo_w + SNIP}) if len(occ) > 1 else 1
            if n > best:
                best, pos = n, p0
    start = max(0, pos - LEAD)
    if start > 0:
        sp = text.find(" ", start, start + 8)
        start = sp + 1 if sp >= 0 else start
    end = min(len(text), start + SNIP)
    if end < len(text):
        sp = text.rfind(" ", start + SNIP - 16, end)
        end = sp if sp > start else end
    return ("…" if start > 0 else "") + text[start:end].strip() + ("…" if end < len(text) else "")


class Index:
    def __init__(self, state, claude_projects, dirs_fn, folder_ok=None):
        self.path = Path(state) / "search.db"
        self.root = Path(claude_projects)
        self.dirs_fn = dirs_fn
        self.folder_ok = folder_ok or (lambda d: True)
        self.wlock = threading.Lock()
        self.local = threading.local()
        self.stop = threading.Event()
        self.thread = None
        self.building = False
        self.done = self.total = 0
        self.last_scan = 0.0
        self.build_s = None          # seconds the last full pass took
        self.err = None
        self._t0 = time.perf_counter()
        self._init_db()

    # ---------- database ----------
    def _conn(self):
        c = sqlite3.connect(str(self.path), timeout=30, check_same_thread=False)
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        return c

    def _init_db(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            os.close(os.open(self.path, os.O_WRONLY | os.O_CREAT, 0o600))
        c = self._conn()
        try:
            v = c.execute("PRAGMA user_version").fetchone()[0]
            if v not in (0, SCHEMA):
                c.close()
                self._wipe()
                c = self._conn()
            c.execute("CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, sid TEXT, pid TEXT, size INT, mtime_ns INT, off INT, "
                      "custom TEXT, ai TEXT, first TEXT, n INT, first_ts INT, last_ts INT)")
            c.execute("CREATE INDEX IF NOT EXISTS files_sid ON files(sid)")
            c.execute("CREATE VIRTUAL TABLE IF NOT EXISTS msgs USING fts5(text, sid UNINDEXED, role UNINDEXED, ts UNINDEXED, "
                      "tokenize='unicode61 remove_diacritics 2')")
            c.execute(f"PRAGMA user_version={SCHEMA}")
            c.commit()
        finally:
            c.close()
        self._private()

    def _wipe(self):
        for suf in ("", "-wal", "-shm"):
            try:
                os.unlink(str(self.path) + suf)
            except OSError:
                pass
        os.close(os.open(self.path, os.O_WRONLY | os.O_CREAT, 0o600))

    def _private(self):
        for suf in ("", "-wal", "-shm"):
            try:
                os.chmod(str(self.path) + suf, 0o600)
            except OSError:
                pass

    def rconn(self):
        c = getattr(self.local, "c", None)
        if c is None:
            c = self.local.c = self._conn()
        return c

    # ---------- which transcripts ----------
    def scan(self):
        """[(path, sid, pid, size, mtime_ns)] for the top-level transcripts of every folder that maps to a desk project; None if unreadable."""
        dirs = self.dirs_fn()
        ok = {pid: d for pid, d in dirs.items() if d and self.folder_ok(d)}
        encs = sorted(((re.sub(r"[^A-Za-z0-9]", "-", d), pid) for pid, d in ok.items()), key=lambda x: -len(x[0]))
        try:
            entries = [e for e in os.scandir(self.root) if e.is_dir()]
        except OSError:
            return None
        out = []
        for e in entries:
            pid = next((p for enc, p in encs if e.name == enc or e.name.startswith(enc + "-")), None)
            if pid is None:
                continue
            try:
                it = list(os.scandir(e.path))
            except OSError:
                continue
            for f in it:
                if not f.name.endswith(".jsonl") or not UUID_RE.fullmatch(f.name[:-6]):
                    continue
                try:
                    st = f.stat()
                except OSError:
                    continue
                if f.is_file():
                    out.append((f.path, f.name[:-6], pid, st.st_size, st.st_mtime_ns))
        return out

    def plan(self):
        """Scan, then answer ([work items], [gone paths]). A work item is (path, sid, pid, size, mtime_ns, offset, row or None)."""
        found = self.scan()
        if found is None:
            return [], []
        c = self.rconn()
        rows = {r[0]: r for r in c.execute("SELECT path,sid,pid,size,mtime_ns,off,custom,ai,first,n,first_ts,last_ts FROM files")}
        work, seen = [], set()
        for path, sid, pid, size, mns in found:
            seen.add(path)
            r = rows.get(path)
            if r is None:
                work.append((path, sid, pid, size, mns, 0, None))
            elif size != r[3]:
                work.append((path, sid, pid, size, mns, r[5] if size > r[3] else 0, r))
            elif pid != r[2] or mns != r[4]:
                with self.wlock:
                    cc = self._conn()
                    try:
                        cc.execute("UPDATE files SET pid=?, mtime_ns=? WHERE path=?", (pid, mns, path)); cc.commit()
                    finally:
                        cc.close()
        gone = [p for p in rows if p not in seen] if found else []
        work.sort(key=lambda w: -w[4])
        return work, gone

    # ---------- reading one transcript ----------
    def index_file(self, w, throttle=True):
        path, sid, pid, size, mns, off, row = w
        msgs, custom, ai, first = [], None, None, None
        n0 = row[9] if row and off else 0
        first_ts = row[10] if row and off else 0
        last_ts = row[11] if row and off else 0
        if row and off:
            custom, ai, first = row[6], row[7], row[8]
        pos = off
        try:
            with open(path, "rb", buffering=1 << 20) as fh:
                fh.seek(off)
                for line in fh:
                    if not line.endswith(b"\n"):
                        break                      # a line still being written: read it next time
                    pos += len(line)
                    r = extract(line)
                    if r:
                        if r[0] == "m":
                            msgs.append((r[3], sid, r[1], r[2]))
                            if first is None and r[1] == 0 and not r[3].startswith("/"):
                                first = r[3][:140]
                            if r[2]:
                                first_ts = first_ts or r[2]; last_ts = max(last_ts, r[2])
                        elif r[1] == "custom":
                            custom = r[2][:120]
                        else:
                            ai = r[2][:120]
                    if throttle:
                        if self.stop.is_set():
                            return False
                        self.nap()
        except OSError:
            return True
        with self.wlock:
            c = self._conn()
            try:
                if row and not off:
                    c.execute("DELETE FROM msgs WHERE sid=?", (sid,))
                c.executemany("INSERT INTO msgs(text,sid,role,ts) VALUES(?,?,?,?)", msgs)
                c.execute("INSERT OR REPLACE INTO files(path,sid,pid,size,mtime_ns,off,custom,ai,first,n,first_ts,last_ts) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                          (path, sid, pid, size, mns, pos, custom, ai, first, n0 + len(msgs), first_ts, last_ts))
                c.commit()
            finally:
                c.close()
        return True

    def nap(self):
        """Work for WORK_S, then sleep REST_S. The clock runs across transcripts, so many small ones are throttled too."""
        if time.perf_counter() - self._t0 >= WORK_S:
            time.sleep(REST_S)
            self._t0 = time.perf_counter()

    def drop(self, paths):
        if not paths:
            return
        with self.wlock:
            c = self._conn()
            try:
                for p in paths:
                    r = c.execute("SELECT sid FROM files WHERE path=?", (p,)).fetchone()
                    if r and c.execute("SELECT count(*) FROM files WHERE sid=?", (r[0],)).fetchone()[0] == 1:
                        c.execute("DELETE FROM msgs WHERE sid=?", (r[0],))
                    c.execute("DELETE FROM files WHERE path=?", (p,))
                c.commit()
            finally:
                c.close()

    def update(self, throttle):
        """One pass: look for new and changed transcripts and index them. Returns the number of transcripts read."""
        work, gone = self.plan()
        self.last_scan = time.time()
        self.drop(gone)
        self._t0 = time.perf_counter()
        if throttle:
            self.total, self.done = len(work), 0
        for w in work:
            if self.stop.is_set():
                break
            if not self.index_file(w, throttle):
                break
            if throttle:
                self.done += 1
        return len(work)

    # ---------- the background thread ----------
    def _run(self):
        first = True
        while not self.stop.is_set():
            t0 = time.perf_counter()
            try:
                self.building = True
                with_n = self.update(True)
                if first and with_n:
                    self.build_s = time.perf_counter() - t0
                self._private()
                self.err = None
            except Exception as e:          # the index is a convenience: a bug must not stop the server
                self.err = f"{type(e).__name__}: {e}"
            finally:
                self.building = False
                first = False
            self.stop.wait(RESCAN_S)

    def start(self):
        if self.thread is None:
            self.thread = threading.Thread(target=self._run, name="desk-search-index", daemon=True)
            self.thread.start()

    def fresh(self):
        """Called by a query: look for changed transcripts when the last look is old. Skipped while a pass runs."""
        if self.building or time.time() - self.last_scan < FRESH_S:
            return
        if self.wlock.acquire(blocking=False):
            self.wlock.release()
            try:
                self.update(False)
                self._private()
            except Exception as e:
                self.err = f"{type(e).__name__}: {e}"

    # ---------- queries ----------
    def status(self):
        return {"indexing": self.building, "done": self.done, "total": self.total}

    def _title(self, r):
        return (r[0] or r[1] or r[2] or "Untitled session")[:90]

    def sessions(self):
        c = self.rconn()
        rows = c.execute("SELECT sid,pid,mtime_ns,n,custom,ai,first FROM files ORDER BY mtime_ns DESC LIMIT 3000").fetchall()
        return [{"sid": r[0], "pid": r[1], "mtime": int(r[2] / 1e9), "n": r[3], "title": self._title(r[4:])} for r in rows]

    def search(self, q, pid=None, limit=HITS_MAX):
        t0 = time.perf_counter()
        ws = tokens(q)
        out = dict(self.status(), q=q, hits=[], sessions=0)
        if not ws or sum(len(w) for w in ws) < 3:
            return out
        self.fresh()
        c = self.rconn()
        scope, args = "", []
        if pid:
            scope = " AND sid IN (SELECT sid FROM files WHERE pid=?)"; args = [pid]
        sql = "SELECT rowid, sid, role, ts, text FROM msgs WHERE msgs MATCH ?" + scope + " ORDER BY ts DESC LIMIT ?"
        try:
            cand = c.execute(sql, [fts_and(ws)] + args + [CAND]).fetchall()
            ph = fts_phrase(ws)
            phrase = {r[0] for r in c.execute(sql, [ph] + args + [200]).fetchall()} if ph else set()
        except sqlite3.OperationalError:
            return out
        sids = list({r[1] for r in cand})
        info = {}
        for i in range(0, len(sids), 400):
            part = sids[i:i + 400]
            for f in c.execute("SELECT sid,pid,custom,ai,first,mtime_ns FROM files WHERE sid IN (%s) ORDER BY mtime_ns" % ",".join("?" * len(part)), part):
                info[f[0]] = f[1:]
        # A fork or a resume copies the earlier messages into a new transcript. Keep one copy of each message: the one in the newest transcript.
        best = {}
        for r in cand:
            if r[1] not in info or (pid and info[r[1]][0] != pid):
                continue
            k = (r[3], r[2], r[4][:100])
            if k not in best or info[r[1]][4] > info[best[k][1]][4]:
                best[k] = r
        scored = sorted(((r[3] + (PHRASE_BOOST if r[0] in phrase else 0), r) for r in best.values()), key=lambda x: -x[0])
        by, order = {}, []
        for sc, r in scored:
            if r[1] not in by:
                by[r[1]] = []; order.append(r[1])
            by[r[1]].append((sc, r))
        hits = []
        for sid in order:
            ms = by[sid]
            shown = ms[:PER_SESSION]
            for k, (sc, r) in enumerate(shown):
                hits.append({"sid": sid, "pid": info[sid][0], "title": self._title(info[sid][1:]), "who": "you" if r[2] == 0 else "claude",
                             "ts": r[3], "snip": snippet(r[4], ws), "phrase": r[0] in phrase,
                             "more": len(ms) - len(shown) if k == len(shown) - 1 else 0})
            if len(hits) >= limit:
                break
        out.update(hits=hits[:limit], sessions=len(order), capped=len(cand) >= CAND, ms=round((time.perf_counter() - t0) * 1000, 1))
        return out


# ---------- the routes ----------
def setup(app, web, state, claude_projects, dirs_fn, folder_ok, err):
    """Called once from server.main(). Registers GET /api/search and GET /api/search/sessions, and starts the index thread with the app."""
    import asyncio
    idx = Index(state, claude_projects, dirs_fn, folder_ok)
    app["search_index"] = idx
    PID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")

    async def search_get(req):
        q = req.query.get("q", "")
        if len(q) > QUERY_MAX:
            return err(400, "The query is too long")
        pid = req.query.get("project") or None
        if pid is not None and not PID_RE.fullmatch(pid):
            return err(400, "Bad project")
        try:
            limit = max(1, min(HITS_MAX, int(req.query.get("limit", HITS_MAX))))
        except ValueError:
            return err(400, "Bad limit")
        res = await asyncio.get_running_loop().run_in_executor(None, idx.search, q, pid, limit)
        return web.json_response(res)

    async def sessions_get(req):
        rows = await asyncio.get_running_loop().run_in_executor(None, idx.sessions)
        return web.json_response(dict(idx.status(), sessions=rows))

    async def ctx(app_):
        idx.start()
        yield
        idx.stop.set()

    app.add_routes([web.get("/api/search", search_get), web.get("/api/search/sessions", sessions_get)])
    app.cleanup_ctx.append(ctx)
    return idx


if __name__ == "__main__":
    # Test run, with no server:  python3 search.py <state dir> <claude projects dir> [query ...]
    # It builds the index (throttled) from the folders that data.js names, then runs each query.
    import sys
    st, cp = sys.argv[1], sys.argv[2]
    txt = (Path(__file__).resolve().parent / "data.js").read_text()
    d = json.loads(txt[txt.index("{", txt.index("window.DESK")):txt.rindex("}") + 1])
    dirs = {p["id"]: p.get("dir", "") for p in d["projects"]}
    ix = Index(st, cp, lambda: dirs)
    t = time.perf_counter(); c0 = time.process_time()
    n = ix.update(os.environ.get("SEARCH_THROTTLE", "1") == "1")
    wall, cpu = time.perf_counter() - t, time.process_time() - c0
    cc = ix.rconn()
    print(f"indexed {n} transcripts in {wall:.1f} s wall, {cpu:.1f} s cpu; "
          f"{cc.execute('select count(*) from msgs').fetchone()[0]} messages; db {os.path.getsize(ix.path) / 1e6:.1f} MB")
    for q in sys.argv[3:]:
        for _ in range(2):
            r = ix.search(q)
        print(f"{q!r}: {len(r['hits'])} hits in {r['sessions']} sessions, {r['ms']} ms")
