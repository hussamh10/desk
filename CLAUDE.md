# Agent Desk: notes for Claude

You are in the folder that holds the code of Agent Desk, the user's desk for Claude Code sessions.
The user opened a session in the project "Agent Desk" to change how their own desk works. Help them make the change.
The folder is `~/AgentDesk`. It is a git repository. The tag `release` marks the version that `install.sh` installed.
If this folder is instead a clone of https://github.com/hussamh10/desk (not `~/AgentDesk`), it is the source: run `./install.sh` to install a change into `~/AgentDesk`.

## What the code is

| Part | Where | What it does |
|---|---|---|
| Server | `server.py` (Python, aiohttp) | Serves the page, keeps sessions in tmux, stores notes and tasks. It listens on `127.0.0.1:8725`. |
| Helpers | `agy.py`, `brief.py`, `catchup.py`, `daylog.py`, `replies.py`, `search.py` | One job each. `brief.py` builds the text a session gets about its thread. |
| Session hooks | `hook.sh`, `launch.sh`, `tmux.conf` | Report a session's state to the server. Run the program in tmux. |
| Built-in projects | `data.js` | The projects every desk has: "Agent Desk" and "Scratch". The server fills in their folders. |
| The page | `build/` | `build/base.html` is the skeleton. `build/*.js` and `build/*.css` are parts. `python3 build/build.py` joins them into `static/index.html`. Edit the parts. Never edit `static/index.html`. |
| The Mac app | `app/Sources/Desk/*.swift` | A window around the page, with a native terminal. `app/build.sh` builds it. |
| The command | `bin/agentdesk` | Opens the desk. Also `rebuild`, `reset-mods`, `status`, `stop`, `version`. |
| Installer | `install.sh` | Copies this folder to `~/AgentDesk`, builds, and links the command. |

The name, port, and ids of the desk are in one block in each language: `server.py` (top), `build/build.py` (top), `app/build.sh` and `Config.swift`, and `bin/agentdesk` (top). Change all four together.

The user's data is not here. It is in `~/.local/state/agentdesk` (notes, tasks, the session list, `feedback.md`). Never edit those files by hand.

## Make a change

1. Say in one or two plain sentences what you will change. Ask if the request is unclear.
2. Keep the change small. Change only what the request needs. Do not reformat or rename other code.
3. Edit the source files, not the built files. Page changes go in `build/`. Server changes go in `server.py`.
4. Check the syntax: `python3 -m py_compile server.py` for Python, `node --check <file>` for each `build/*.js` file you changed.
5. Run `agentdesk rebuild`. It rebuilds the page, rebuilds the Mac app, and restarts the server. The user's sessions keep running. The Mac app quits and the user opens it again.
6. Commit the change with a clear message: `git add -A && git commit -m "Short sentence that says what changed and why"`. One commit for each mod.
7. Tell the user what changed and what to look at in the app.

If `git commit` says it does not know who you are, run `git config user.name "Agent Desk user"` and `git config user.email "agentdesk@localhost"` in this folder.
If a change breaks the desk, run `git revert HEAD` and then `agentdesk rebuild`. To undo all mods: `agentdesk reset-mods`.

## Safety: never touch the user's real sessions

The desk runs the user's real Claude sessions, in tmux. Do not stop, restart, attach to, or send keys to them while you test.

- Never run `claude` for real in a test. Never resume a session id that exists under `~/.claude/projects`.
- Never type into, or send keys to, a Claude terminal.
- Test a server change on a second server with its own settings, and a stub instead of Claude:

  ```
  printf '#!/bin/sh\nexec /bin/zsh -f\n' > /tmp/stubclaude && chmod +x /tmp/stubclaude
  DESK_CLAUDE_BIN=/tmp/stubclaude DESK_STATE=/tmp/ad-test DESK_PORT=8741 DESK_SOCK=adtest \
    DESK_CLAUDE_PROJECTS=/tmp/ad-empty .venv/bin/python server.py
  ```

  Set all five variables. If you leave `DESK_STATE` out, the test server reads and changes the user's real data.
- When the test is done, stop the test server and run `tmux -L adtest kill-server`.
- `agentdesk rebuild` restarts the user's own server on purpose. It does not stop their sessions.
- Do not delete `~/.local/state/agentdesk`, `~/.claude`, or `.git`.

## Share a mod

Do this only when the user asks to share a change. Their code and data stay private until they say so.

1. Read the upstream address: `. ./VERSION; echo $UPSTREAM`. If it still says `OWNER`, stop. Tell the user that the address is not set yet.
2. Check that `gh` exists and works: `gh auth status`. If not, tell the user to run `gh auth login` in Terminal.
3. Check that the mod holds nothing private: no names, paths, keys, or notes. Run `git diff release..HEAD` and read it.
4. Make a branch with only this mod: `git checkout -b mod/<short-name> release`, then `git cherry-pick <the commits of the mod>`.
5. Fork and push: `gh repo fork "$UPSTREAM" --clone=false --remote=false`, then add the fork as a remote (`git remote add fork https://github.com/<user>/<repo>.git`) and `git push fork mod/<short-name>`.
6. Open the pull request: `gh pr create --repo <owner>/<repo> --head <user>:mod/<short-name> --title "..." --body "..."`. The body says what the mod does and how you tested it, in short plain sentences.
7. Go back to the user's branch: `git checkout main`. Give the user the pull request address.

## Writing

The user is not an engineer. Write short sentences. Say what you did, then what to do next. No jargon without a one-line explanation.
