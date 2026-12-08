"""Replies: what Claude wrote in a session, exactly as written, read from the session's transcript.

The transcript (~/.claude/projects/<folder>/<id>.jsonl) holds the raw markdown. The screen does not: the full-screen view
draws headings without "##" and wraps lines at the screen edge. This module reads the transcript from the end and joins
the text blocks of one assistant turn into one reply. It skips tool calls and thinking. Nothing is written.

A turn starts at a user record that is not a tool result. One turn is one reply. A turn that has no text (only tool calls)
has no reply.

Each reply has `text` (all text blocks of the turn, joined) and `last` (its last text block: what Claude said when the turn ended). The "Where we
were" block of the desk (catchup.py) takes its lead from `last`.
"""
import json, os, time

MAX_REPLIES = 10
START_BYTES = 512 * 1024        # read this much from the end first
MAX_BYTES = 32 * 1024 * 1024    # read no more than this; an older reply is left out
CACHE = {}                      # (path, limit) -> (mtime_ns, size, rev, replies)


def _blocks(content):
    return content if isinstance(content, list) else []


def _is_boundary(d):
    """A user record that begins a turn: a typed prompt, a slash command, or a notice. Not a tool result."""
    if d.get("type") != "user" or d.get("isSidechain") or d.get("isMeta"):
        return False
    c = (d.get("message") or {}).get("content")
    if isinstance(c, list) and c and all(isinstance(x, dict) and x.get("type") == "tool_result" for x in c):
        return False
    return True


def _parse(data, from_start):
    """Replies from the lines of data, oldest first: [{ts, text}]. When data is cut in the middle, the first turn is dropped."""
    lines = data.split(b"\n")
    if not from_start:
        lines = lines[1:]                  # the first line is cut in the middle
    turns, cur, seen_boundary = [], None, from_start
    if from_start:
        cur = {"texts": [], "ts": ""}
    for line in lines:
        if not line.strip():
            continue
        is_user = b'"type":"user"' in line or b'"type": "user"' in line
        is_asst = b'"type":"assistant"' in line or b'"type": "assistant"' in line
        if not (is_user or is_asst):
            continue
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if _is_boundary(d):
            if cur is not None:
                turns.append(cur)
            cur = {"texts": [], "ts": ""}
            seen_boundary = True
        elif d.get("type") == "assistant" and cur is not None and seen_boundary:
            if d.get("isSidechain") or d.get("isApiErrorMessage"):
                continue
            m = d.get("message") or {}
            if m.get("model") == "<synthetic>":
                continue
            for b in _blocks(m.get("content")):
                if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str) and b["text"].strip():
                    cur["texts"].append(b["text"])
                    cur["ts"] = d.get("timestamp") or cur["ts"]
    if cur is not None and seen_boundary:
        turns.append(cur)
    out = []
    for t in turns:
        if t["texts"]:
            out.append({"ts": t["ts"], "text": "\n\n".join(t["texts"]), "last": t["texts"][-1]})
    return out


def _epoch(iso):
    try:
        import datetime
        return datetime.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except (ValueError, AttributeError):
        return 0.0


def read(path, limit=MAX_REPLIES):
    """(rev, replies) for the transcript at path. replies is newest first: [{n, ts, text}], n = 1 for the newest.
    rev changes when the file changes. The result is cached by modification time and size."""
    st = os.stat(path)
    key = (st.st_mtime_ns, st.st_size)
    hit = CACHE.get((str(path), limit))
    if hit and hit[0] == key[0] and hit[1] == key[1]:
        return hit[2], hit[3]
    size = st.st_size
    n = START_BYTES
    while True:
        start = max(0, size - n)
        with open(path, "rb") as f:
            f.seek(start)
            data = f.read()
        got = _parse(data, start == 0)       # every turn in got is whole: a turn that starts before start is skipped
        if len(got) >= limit or start == 0 or n >= MAX_BYTES:
            break
        n *= 4
    got = got[-limit:]
    got.reverse()
    rev = f"{key[0]}-{key[1]}"
    replies = []
    for i, r in enumerate(got):
        replies.append({"n": i + 1, "ts": _epoch(r["ts"]), "text": r["text"], "last": r["last"]})
    CACHE[(str(path), limit)] = (key[0], key[1], rev, replies)
    if len(CACHE) > 64:
        CACHE.pop(next(iter(CACHE)))
    return rev, replies
