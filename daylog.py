#!/usr/bin/env python3
"""The desk's day log: one JSON line for each event, in <DESK_STATE>/log/YYYY-MM-DD.jsonl (local date).

Two uses, one file, standard library only:
  - server.py imports it and calls log() / session() / edits_diff() / tasks_diff() at the code paths that change something.
  - `python3 daylog.py [today|yesterday|week|YYYY-MM-DD|YYYY-MM-DD..YYYY-MM-DD] [--json]` prints the summary for a weekly review.
    `agentdesk log` runs exactly this. It reads the files directly and needs no server.

The log is the desk's own record. A failure to write it must never break a route, so every public writer catches every exception.
Prompt text is never logged: the `prompt` event holds ids only. Task events hold the task text (the user's own words for a task).
Past days have no log. Nothing is rebuilt from transcripts.
"""
import json, os, re, sys, textwrap, threading, time
from datetime import date, datetime, timedelta
from pathlib import Path

_cfg = {"state": None, "data_js": None, "edits": None, "titler": None}
_lock = threading.Lock()
_snap = {"mtime": None, "pn": {}, "tn": {}, "ts": {}, "st": {}}      # the static snapshot: project names, thread names and statuses, session titles
DAY_RE = re.compile(r"\d{4}-\d\d-\d\d")
BULK = 40                  # more changes than this in one edit save count as one `edits-bulk` event
MAX_DAYS = 62              # GET /api/log and the CLI read this many days at most


def configure(state, data_js=None, edits=None, titler=None):
    """state: the desk's state folder. data_js: data.js (names of the built-in projects). edits: a function returning (rev, edits object).
    titler: a function that takes a session id and returns the title Claude Code wrote in its transcript, or None."""
    _cfg.update(state=Path(state), data_js=Path(data_js) if data_js else None, edits=edits, titler=titler)


def log_dir():
    return _cfg["state"] / "log"


# ---------- names ----------
def _snapshot():
    f = _cfg["data_js"]
    try:
        m = f.stat().st_mtime
        if m != _snap["mtime"]:
            txt = f.read_text()
            d = json.loads(txt[txt.index("{", txt.index("window.DESK")):txt.rindex("}") + 1])
            pn, tn, st, ts = {}, {}, {}, {}
            for p in d.get("projects", []):
                pn[p["id"]] = p.get("name", "")
                for s in p.get("unfiled", []):
                    if len(s) > 2: ts[s[2]] = s[0]
                for t in p.get("threads", []):
                    tn[(p["id"], t["id"])] = t.get("name", ""); st[(p["id"], t["id"])] = t.get("status", "")
                    for s in t.get("sessions", []):
                        if len(s) > 2: ts[s[2]] = s[0]
            _snap.update(mtime=m, pn=pn, tn=tn, st=st, ts=ts)
    except Exception:
        pass
    return _snap


def _edits():
    try:
        return (_cfg["edits"]() or (0, None))[1] or {}
    except Exception:
        return {}


def names(pid, tid=None, sid=None, hint=""):
    """(project name, thread name, session title) as best the server knows them. An unknown name is the id (a title: empty).
    A title is, in this order: the user's own rename, the title Claude Code wrote in the transcript, `hint` (the title the session was started with), the row of the session."""
    sn, ed = _snapshot(), _edits()
    pe = (ed.get("p") or {}).get(pid) if isinstance(ed.get("p"), dict) else None
    pe = pe if isinstance(pe, dict) else {}
    pname = (pe.get("name") if isinstance(pe.get("name"), str) and pe.get("name").strip() else None) or sn["pn"].get(pid) or pid
    tname = None
    if tid:
        te = (pe.get("threads") or {}).get(tid) if isinstance(pe.get("threads"), dict) else None
        tname = (te.get("name") if isinstance(te, dict) and isinstance(te.get("name"), str) and te.get("name").strip() else None) or sn["tn"].get((pid, tid)) or tid
    title = ""
    if sid:
        st = pe.get("stitle")
        if isinstance(st, dict) and isinstance(st.get(sid), str):
            title = st[sid]
        if not title and _cfg["titler"]:               # the title Claude Code wrote in the transcript
            try: title = _cfg["titler"](sid) or ""
            except Exception: title = ""
        title = title or hint or ""
        if not title:                                  # the row of the session in the edit store, else in the snapshot
            lists = [pe.get("unfiled")] + [t.get("sessions") for t in (pe.get("threads") or {}).values() if isinstance(t, dict)]
            for lst in lists:
                for r in (lst if isinstance(lst, list) else []):
                    if isinstance(r, list) and len(r) > 2 and r[2] == sid and isinstance(r[0], str):
                        title = r[0]
        title = title or sn["ts"].get(sid, "")
    return pname, tname, title


# ---------- writing ----------
def _now():
    return datetime.now().astimezone()


def _write(ev, pid, tid, sid, title, extra):
    now = _now()
    pname, tname, t0 = names(pid, tid, sid, title) if pid else (None, None, title or "")
    rec = {"ts": now.isoformat(timespec="seconds"), "ev": ev, "project": pid or None, "pname": pname, "thread": tid or None,
           "tname": tname, "sid": sid or None, "title": (t0[:80]) or None}
    for k, v in extra.items():
        if k not in rec and v is not None:
            rec[k] = v[:300] if isinstance(v, str) else v
    data = (json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
    d = log_dir()
    with _lock:
        d.mkdir(mode=0o700, parents=True, exist_ok=True)
        try: os.chmod(d, 0o700)
        except OSError: pass
        fd = os.open(d / (now.strftime("%Y-%m-%d") + ".jsonl"), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try: os.write(fd, data)           # one write on an O_APPEND file: lines do not mix
        finally: os.close(fd)


def log(ev, pid=None, tid=None, sid=None, title=None, **extra):
    """Append one event. Never raises."""
    try:
        if _cfg["state"] is not None:
            _write(ev, pid, tid, sid, title, extra)
    except Exception as e:
        try: print(f"desk: day log failed: {e!r}", flush=True)
        except Exception: pass


def session(ev, sid, meta, **extra):
    """An event of one session; meta is the server's record of it (pid, thread, title), or None."""
    m = meta if isinstance(meta, dict) else {}
    log(ev, pid=m.get("pid") or None, tid=m.get("thread") or None, sid=sid, title=m.get("title") or None, **extra)


def edits_diff(old, new):
    """Log what changed in the edit store: a thread's status, a new thread, a renamed thread. `old` is None for the first upload (nothing is logged).
    An empty edit store after a full one is one `edits-reset`. More than BULK changes are one `edits-bulk`."""
    try:
        if old is None or not isinstance(old, dict) or not isinstance(new, dict):
            return
        if not new and old:
            return log("edits-reset")
        sn, evs = _snapshot(), []
        op, np_ = old.get("p"), new.get("p")
        op, np_ = op if isinstance(op, dict) else {}, np_ if isinstance(np_, dict) else {}
        for pid, e in np_.items():
            if not isinstance(e, dict): continue
            oe = op.get(pid) if isinstance(op.get(pid), dict) else {}
            oth = oe.get("threads") if isinstance(oe.get("threads"), dict) else {}
            nth = e.get("threads") if isinstance(e.get("threads"), dict) else {}
            oadd = {a.get("id") for a in (oe.get("added") or []) if isinstance(a, dict)}
            nadd = {a.get("id") for a in (e.get("added") or []) if isinstance(a, dict)}
            for tid, f in nth.items():
                if not isinstance(f, dict): continue
                of = oth.get(tid) if isinstance(oth.get(tid), dict) else {}
                new_t = tid in nadd and tid not in oadd
                if new_t:
                    evs.append(("thread-new", pid, tid, {"name": f.get("name") or None}))
                elif "name" in f and f["name"] != (of.get("name") if "name" in of else sn["tn"].get((pid, tid), "")):
                    evs.append(("thread-rename", pid, tid, {"from": (of.get("name") if "name" in of else sn["tn"].get((pid, tid))) or None, "to": f["name"] or None}))
                if "status" in f:
                    was = of.get("status") or sn["st"].get((pid, tid)) or "open"
                    if f["status"] != was:
                        evs.append(("thread-status", pid, tid, {"from": was, "to": f["status"]}))
        if len(evs) > BULK:
            return log("edits-bulk", count=len(evs))
        for ev, pid, tid, x in evs:
            log(ev, pid=pid, tid=tid, **x)
    except Exception as e:
        print(f"desk: day log (edits) failed: {e!r}", flush=True)


def tasks_diff(pid, tid, old, new, by):
    """Log tasks of one thread that were added, started (state active) or ticked (state done) between two lists. `by` is "page" or "cli"."""
    try:
        o = {t["id"]: t for t in old or [] if isinstance(t, dict) and "id" in t}
        evs = []
        for t in new or []:
            if not isinstance(t, dict) or "id" not in t: continue
            b = o.get(t["id"])
            if b is None:
                evs.append(("task-add", t))
                if t.get("state") == "done": evs.append(("task-done", t))
                elif t.get("state") == "active": evs.append(("task-start", t))
            elif b.get("state") != t.get("state"):
                if t.get("state") == "done": evs.append(("task-done", t))
                elif t.get("state") == "active": evs.append(("task-start", t))
        if len(evs) > BULK:
            return log("edits-bulk", pid=pid, tid=tid, count=len(evs), what="tasks")
        for ev, t in evs:
            log(ev, pid=pid, tid=tid, text=t.get("text"), by=by, sub=True if t.get("sub") else None)
    except Exception as e:
        print(f"desk: day log (tasks) failed: {e!r}", flush=True)


# ---------- reading ----------
def parse_day(s):
    if not DAY_RE.fullmatch(s or ""):
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def read(state, frm, to):
    """Events of the days frm..to (date objects, both ends in), oldest first. A line that is not JSON is skipped."""
    out, d = [], frm
    while d <= to:
        f = Path(state) / "log" / (d.isoformat() + ".jsonl")
        try:
            with open(f, encoding="utf-8", errors="replace") as fh:
                for ln in fh:
                    try:
                        r = json.loads(ln)
                    except ValueError:
                        continue
                    if isinstance(r, dict) and isinstance(r.get("ts"), str):
                        out.append(r)
        except OSError:
            pass
        d += timedelta(days=1)
    out.sort(key=lambda r: r["ts"])
    return out


def first_day(state):
    try:
        days = sorted(f.stem for f in (Path(state) / "log").glob("*.jsonl") if DAY_RE.fullmatch(f.stem))
        return days[0] if days else None
    except OSError:
        return None


def parse_range(spec, today=None):
    """today | yesterday | week | YYYY-MM-DD | YYYY-MM-DD..YYYY-MM-DD -> (from date, to date), or raises ValueError."""
    today = today or date.today()
    s = (spec or "today").strip().lower()
    if s == "today": return today, today
    if s == "yesterday": return today - timedelta(days=1), today - timedelta(days=1)
    if s == "week": return today - timedelta(days=6), today
    if ".." in s:
        a, _, b = s.partition("..")
        x, y = parse_day(a), parse_day(b)
    else:
        x = y = parse_day(s)
    if not x or not y or x > y:
        raise ValueError(f"Not a date range: {spec!r}. Use today, yesterday, week, YYYY-MM-DD, or YYYY-MM-DD..YYYY-MM-DD.")
    if (y - x).days + 1 > MAX_DAYS:
        raise ValueError(f"A range is {MAX_DAYS} days at most.")
    return x, y


# ---------- the summary ----------
def summarize(events, frm, to):
    """The weekly-review summary: days, then projects, then threads; then a total for each project over the range."""
    days, desk = {}, {}                                 # desk: events of no project (edits-reset, edits-bulk), for each day
    empty = {r.get("sid") for r in events if r.get("ev") == "removed-empty" and r.get("sid")}      # opened and discarded with no prompt: it is no work, whatever else was logged
    for r in events:
        day = r["ts"][:10]
        if r.get("ev") in ("edits-reset", "edits-bulk") and not r.get("project"):
            desk.setdefault(day, []).append({"ts": r["ts"], "ev": r["ev"], "count": r.get("count")})
            continue
        pid = r.get("project") or ""
        tid = r.get("thread")
        pr = days.setdefault(day, {}).setdefault(pid, {"project": pid or None, "pname": r.get("pname") or pid or "(desk)", "threads": {}, "empty": 0})
        if r.get("ev") == "removed-empty":
            pr["empty"] += 1
        if r.get("sid") in empty:
            continue
        g = pr["threads"].setdefault(tid or "", {"thread": tid, "tname": r.get("tname") or tid, "prompts": 0, "turns": 0, "first": r["ts"], "last": r["ts"],
                                                 "sessions": {}, "tasks_added": [], "tasks_done": [], "tasks_started": [], "status_changes": [], "thread_events": []})
        if r.get("tname"): g["tname"] = r["tname"]
        g["first"], g["last"] = min(g["first"], r["ts"]), max(g["last"], r["ts"])
        ev = r.get("ev")
        if ev == "prompt": g["prompts"] += 1
        elif ev == "turn-done": g["turns"] += 1
        elif ev == "task-add": g["tasks_added"].append(r.get("text"))
        elif ev == "task-start": g["tasks_started"].append(r.get("text"))
        elif ev == "task-done": g["tasks_done"].append(r.get("text"))
        elif ev == "thread-status": g["status_changes"].append({"ts": r["ts"], "from": r.get("from"), "to": r.get("to")})
        elif ev in ("thread-new", "thread-rename"): g["thread_events"].append({"ts": r["ts"], "ev": ev, "from": r.get("from"), "to": r.get("to") or r.get("name")})
        sid = r.get("sid")
        if sid and ev not in ("thread-new", "thread-rename", "thread-status"):
            s = g["sessions"].setdefault(sid, {"sid": sid, "title": None, "events": []})
            if r.get("title"): s["title"] = r["title"]
            if ev not in s["events"]: s["events"].append(ev)
    out_days, tot = [], {}
    for day in sorted(set(days) | set(desk)):
        projs = []
        for pid, pr in sorted(days.get(day, {}).items(), key=lambda kv: (kv[0] == "", kv[1]["pname"].lower())):
            ths = []
            for tid, g in sorted(pr["threads"].items(), key=lambda kv: kv[1]["first"]):
                g = dict(g); g["sessions"] = list(g["sessions"].values()); ths.append(g)
            projs.append({"project": pr["project"], "pname": pr["pname"], "empty_sessions_discarded": pr["empty"], "threads": ths})
            t = tot.setdefault(pid, {"project": pr["project"], "pname": pr["pname"], "prompts": 0, "sessions": set(), "tasks_done": 0, "days": 0, "empty_sessions_discarded": 0})
            t["days"] += 1 if ths else 0
            t["empty_sessions_discarded"] += pr["empty"]
            for g in ths:
                t["prompts"] += g["prompts"]; t["tasks_done"] += len(g["tasks_done"]); t["sessions"].update(s["sid"] for s in g["sessions"])
        out_days.append({"date": day, "projects": projs, "desk": desk.get(day, [])})
    totals = []
    for t in sorted(tot.values(), key=lambda t: (-t["prompts"], t["pname"].lower())):
        t["sessions"] = len(t["sessions"]); totals.append(t)
    return {"from": frm.isoformat(), "to": to.isoformat(), "events": len(events), "days": out_days, "totals": totals}


def _hm(ts):
    return ts[11:16]


def _cut(s, n):
    s = (s or "").strip()
    return s if len(s) <= n else s[:n - 1] + "…"


def _lines(label, items, ind, width=100):
    return textwrap.wrap(label + "; ".join(items), width=width, initial_indent=ind, subsequent_indent=ind + "  ") or []


def render_text(sm, first=None):
    a, b = sm["from"], sm["to"]
    head = f"Desk log, {a}" + (f" to {b}" if b != a else "")
    if not sm["days"]:
        why = f"The day log starts on {first}." if first else "The day log is empty: the desk has recorded no event yet."
        return f"{head}\nNo events in this range. {why} Past days are not rebuilt.\n"
    out = [head, ""]
    for d in sm["days"]:
        out.append(date.fromisoformat(d["date"]).strftime("%a %d %b %Y"))
        for pr in d["projects"]:
            if not pr["threads"]: continue
            out.append(f"  {pr['pname']}")
            for g in pr["threads"]:
                name = g["tname"] if g["thread"] else "(no thread)"
                bits = [f"{g['prompts']} prompt{'s' if g['prompts'] != 1 else ''}", f"{_hm(g['first'])}-{_hm(g['last'])}"]
                ns = len(g["sessions"])
                if ns: bits.append(f"{ns} session{'s' if ns != 1 else ''}")
                out.append(f"    {_cut(name, 60)}: " + ", ".join(bits))
                titles = [f"\"{_cut(s['title'] or '(untitled)', 60)}\"" for s in g["sessions"]]
                if titles: out += _lines("sessions: ", titles, "      ")
                if g["tasks_done"]: out += _lines("ticked: ", [_cut(t, 80) for t in g["tasks_done"]], "      ")
                if g["tasks_added"]: out.append(f"      {len(g['tasks_added'])} task{'s' if len(g['tasks_added']) != 1 else ''} added")
                for c in g["status_changes"]: out.append(f"      status {_hm(c['ts'])}: {c['from']} -> {c['to']}")
                for c in g["thread_events"]:
                    q, to_ = '"', _cut(c["to"], 60)
                    if c["ev"] == "thread-new":
                        txt = "new thread" + (f" {q}{to_}{q}" if c["to"] else "")
                    else:
                        txt = "renamed " + (f"from {q}{_cut(c['from'], 50)}{q} " if c["from"] else "") + f"to {q}{to_}{q}"
                    out.append(f"      {_hm(c['ts'])}: {txt}")
        for c in d.get("desk", []):
            out.append(f"  desk: {'all edits reset' if c['ev'] == 'edits-reset' else str(c.get('count')) + ' edits at once'} at {_hm(c['ts'])}")
        out.append("")
    n = (date.fromisoformat(b) - date.fromisoformat(a)).days + 1
    out.append(f"Totals, {a} to {b} ({n} day{'s' if n != 1 else ''})" if n > 1 else f"Totals, {a}")
    w = max([len(t["pname"]) for t in sm["totals"]] + [4])
    for t in sm["totals"]:
        out.append(f"  {t['pname']:<{w}}  {t['prompts']} prompt{'s' if t['prompts'] != 1 else ''}, {t['sessions']} session{'s' if t['sessions'] != 1 else ''}, "
                   f"{t['tasks_done']} task{'s' if t['tasks_done'] != 1 else ''} ticked, {t['days']} day{'s' if t['days'] != 1 else ''}"
                   + (f", {t['empty_sessions_discarded']} empty discarded" if t["empty_sessions_discarded"] else ""))
    return "\n".join(out) + "\n"


def main(argv):
    state = Path(os.environ.get("DESK_STATE") or Path.home() / ".local/state/agentdesk")
    args = [a for a in argv if a != "--json"]
    as_json = "--json" in argv
    if any(a in ("-h", "--help", "help") for a in args) or len(args) > 1:
        print("Usage: agentdesk log [today|yesterday|week|YYYY-MM-DD|YYYY-MM-DD..YYYY-MM-DD] [--json]\n"
              "Prints what you worked on, by day, project and thread, from the desk's day log. Default: today. week: the last 7 days including today.",
              file=sys.stderr)
        return 0 if args and args[0] in ("-h", "--help", "help") else 2
    try:
        frm, to = parse_range(args[0] if args else "today")
    except ValueError as e:
        print(e, file=sys.stderr); return 2
    sm = summarize(read(state, frm, to), frm, to)
    if as_json:
        print(json.dumps(sm, ensure_ascii=False, indent=1))
    else:
        sys.stdout.write(render_text(sm, first_day(state)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
