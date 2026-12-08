"""The brief: a short text that tells Claude which thread a desk session belongs to.

The page sends the thread's fields with POST /api/start. The server checks them, adds the newest scratchpad
notes, and builds the text here. The text goes to Claude with --append-system-prompt. Sessions with no thread get none.
"""
import re

MAX_BRIEF = 2100          # characters in all
CAPS = {"name": 120, "purpose": 220, "state": 300, "next": 200}      # characters of each field in the brief
NOTE_CAP = 150            # characters of each scratchpad note in the brief
NOTES_N = 5               # how many of the newest notes
TASKS_N = 6               # how many open tasks (the first ones, in the list's order)
TASK_CAP = 100            # characters of each open task in the brief
SESSION_TASK_CAP = 250    # characters of "Task for this session"
FLOOR = {"state": 60, "purpose": 60, "session": 100, "name": 40}      # a field is never cut below this to fit the cap
LIMITS = {"name": 400, "purpose": 4000, "state": 4000, "next": 4000}  # the server refuses a field longer than this
# The user's own text: the Overview, "Where it stands", and a thread's purpose. Said in every brief, with a thread or without one.
OWN_TEXT_RULE = ('Do not change the Overview, "Where it stands", or the purpose of a thread in the desk, unless the user explicitly asks you to in this session. '
                 'They hold the user\'s own words. If you think one needs new text, write the proposed text in your reply and let the user decide.')
THREAD_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")


def parse_thread(raw):
    """(thread dict or None, error text or ""). raw is what the page sent: {id, name, purpose, state, next}."""
    if raw is None:
        return None, ""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not THREAD_ID.fullmatch(raw["id"]):
        return None, "Bad thread"
    out = {"id": raw["id"]}
    for k, lim in LIMITS.items():
        v = raw.get(k, "")
        if v is None:
            v = ""
        if not isinstance(v, str):
            return None, f"Bad thread field: {k}"
        if len(v) > lim:
            return None, f"Thread field too long: {k}"
        out[k] = v
    return out, ""


def one_line(v, cap):
    v = re.sub(r"[\x00-\x1f\x7f]+", " ", v or "")
    v = re.sub(r"\s+", " ", v).strip()
    return v if len(v) <= cap else v[:cap - 1].rstrip() + "…"


def build_loose(project_name):
    """The brief of a session that belongs to no thread: the project's name, and the rule about the user's own text."""
    return (f'Desk brief. This session belongs to the project "{one_line(project_name, CAPS["name"]) or "Untitled project"}" and to no thread. ' + OWN_TEXT_RULE)


def build(project_name, th, notes, claude_notes=(), open_tasks=(), session_task=""):
    """The brief text. notes: the user's scratchpad notes [{ts, text}], newest first. claude_notes: Claude's own notes, same shape.
    open_tasks: the thread's tasks that are not done, in the order the page shows them (each top-level task, then its subtasks). Each is a text, or a dict
    {id, text, state: "open" | "active", sub: the id of the parent}. An active task shows as "(active)", a subtask as "(subtask of N)". session_task: the text of the task this session was started for;
    it is the first line of the brief.
    The "Next step" field is no longer in the page, so the brief no longer repeats it."""
    caps = dict(CAPS, session=SESSION_TASK_CAP)
    items = [t if isinstance(t, dict) else {"text": t} for t in list(open_tasks)]
    items = [dict(t, text=one_line(t.get("text", ""), TASK_CAP)) for t in items if one_line(t.get("text", ""), TASK_CAP)]
    number = {t["id"]: i + 1 for i, t in enumerate(items) if t.get("id")}
    tasks = []
    for i, t in enumerate(items):
        line = t["text"]
        if t.get("state") == "active":
            line += " (active)"
        if t.get("sub"):
            line += f" (subtask of {number[t['sub']]})" if t["sub"] in number else " (subtask of a task that is done)"
        tasks.append(line)
    n_open = len(tasks)
    tasks = tasks[:TASKS_N]
    def head_lines():
        head = f'Desk brief. This session belongs to the thread "{one_line(th["name"], caps["name"]) or "Untitled thread"}" ' \
               f'of the project "{one_line(project_name, caps["name"]) or "Untitled project"}".'
        first = [f"Task for this session: {one_line(session_task, caps['session'])}"] if one_line(session_task, caps["session"]) else []
        lines = first + [head]
        for label, key in (("Purpose", "purpose"), ("Where it stands", "state")):
            v = one_line(th[key], caps[key])
            if v:
                lines.append(f"{label}: {v}")
        return lines
    mine = [f"- {n['ts']} {one_line(n['text'], NOTE_CAP)}" for n in notes[:NOTES_N] if one_line(n["text"], NOTE_CAP)]
    yours = [f"- {n['ts']} {one_line(n['text'], NOTE_CAP)}" for n in list(claude_notes)[:NOTES_N] if one_line(n["text"], NOTE_CAP)]
    tail = ('You have your own notepad for this thread. The user reads it in the tab "Claude\'s notes". '
            'When you reach a conclusion, or the user asks you to record something, add a note with one shell command: agentdesk note "<text>". '
            'The command writes only to your notepad. You cannot write to the user\'s notes. '
            'Write each note in short, plain sentences that the user can understand on one read. '
            'Use no jargon and no shorthand. Put one idea in each note. '
            'The thread also has a task list. A task is open, active, or done. You may mark a task active when you begin it: agentdesk task start "<text or number>". '
            'You may tick a task that you completed: agentdesk task done "<text or number>". '
            'You may add a task that you discover: agentdesk task add "<text>". Add a step of a task as a subtask: agentdesk task add --under "<text or number>" "<text>". '
            'Do nothing else with tasks. ' + OWN_TEXT_RULE)

    def compose():
        out = head_lines()
        if tasks:
            out += [f"Tasks of this thread that are not done ({n_open}), numbered:"] + [f"{i + 1}. {t}" for i, t in enumerate(tasks)]
            if n_open > len(tasks):
                out.append(f"({n_open - len(tasks)} more tasks not shown.)")
        if mine:
            out += ["The user's newest scratchpad notes, newest first:"] + mine
        if yours:
            out += ["Your own newest notes, newest first:"] + yours
        return "\n".join(out + [tail])

    text = compose()
    while len(text) > MAX_BRIEF and (mine or yours):         # drop the oldest notes first: yours, then the user's
        (yours if len(yours) >= len(mine) else mine).pop()
        text = compose()
    while len(text) > MAX_BRIEF and len(tasks) > 1:          # then the tasks, last first (the numbers of the rest stay right)
        tasks.pop()
        text = compose()
    while len(text) > MAX_BRIEF and any(caps[k] > FLOOR[k] for k in FLOOR):       # last, shorten the fields, so that the closing paragraph is never cut
        for k, step in (("state", 40), ("purpose", 20), ("session", 40), ("name", 20)):
            caps[k] = max(FLOOR[k], caps[k] - step)
        text = compose()
    return text[:MAX_BRIEF]
