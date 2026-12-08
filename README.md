# Agent Desk

Agent Desk is a Mac app that keeps your Claude Code sessions in one place.
You group sessions into projects and threads. You see which session works, which one waits for you, and which one is done.
Each session is a real Claude Code session. It keeps running when you close the window.

## What you need

- A Mac with macOS 14 (Sonoma) or newer.
- Claude Code, signed in. Install it with: `curl -fsSL https://claude.ai/install.sh | bash`, then run `claude` once.
- An internet connection for the install. The installer gets `tmux` and one Python package.

## Install

1. Open Terminal (Applications › Utilities) and run:

   ```
   git clone https://github.com/hussamh10/desk.git
   cd desk
   ./install.sh
   ```

   If macOS asks to install the command line tools for `git`, let it, then run the three lines again.
2. The installer tells you what it will do first.
3. If it asks for the Xcode command line tools, let macOS install them. Then run `./install.sh` again.
4. Open **Agent Desk** from `~/Applications`.

To upgrade: `cd desk && git pull && ./install.sh`. Your notes and sessions stay.

## First run

1. **Add a project.** A project is a folder on your Mac. On the home page press **Add project**, then **+ Project** in an area. (On an empty home, the **Add project** button in the box opens the dialog at once.) Choose the folder, check the name, and press **Create**. **+ Area** adds a new area; **Add area** next to **Add project** opens the same name box at once. **Done** leaves this mode.
2. **Start a session.** Open the project and press **New session** in the right column, or in the left area when no session is open.
3. **Use threads.** A thread is one piece of work inside a project, such as "fix the login bug". Press **New thread**. A session you start in a thread knows what the thread is about.
4. **Quick questions.** Press **Quick session** at the top of the home page, or Cmd+K. It starts a session in the project **Scratch**, which belongs to no project.

The first time you open the home page, and the first time you open a project, a short tour points at the controls. Press **?** (home header, or the bar at the top of the middle column) to see it again.

A session can end in three ways. **Wave** and **Close** are at the top right of the middle column.

- **Wave** (the hand): "done for now". The session ends and you can resume it later.
- **Sleep** happens by itself. A session that is idle for 30 minutes ends. Press **Keep awake** above the terminal to stop that. A sleeping session resumes when you click it.
- **Close** (×): ends the session. The conversation stays in Claude Code and you can resume it.

## Change your desk

The project **Agent Desk** on the home page holds the desk's own code. Open a session there and tell Claude what you want to change.
Claude edits the code, saves each change in git, and runs `agentdesk rebuild`. The page, the app, and the server are rebuilt. Your sessions keep running.

- `agentdesk reset-mods` puts the desk back to the release you installed. Your changes are saved in a git branch.
- `./install.sh` stops when you changed the code, so an upgrade never erases your changes. Use `./install.sh --force` after you have saved them.
- To share a change, ask Claude: "share this mod". It forks the project on GitHub and opens a pull request. You need the `gh` tool for that.

## Uninstall

Run `./install.sh uninstall` from the unzipped folder, or `~/AgentDesk/install.sh uninstall`.
It removes the app, `~/AgentDesk`, and the `agentdesk` command. It asks before it removes your data.

## Where your data lives

| What | Where |
|---|---|
| The program and its code | `~/AgentDesk` |
| The app | `~/Applications/Agent Desk.app` |
| Notes, tasks, the session list, the Scratch folder, feedback | `~/.local/state/agentdesk` |
| Your Claude conversations | `~/.claude` (Claude Code keeps these, not Agent Desk) |

Agent Desk runs only on your Mac. It listens on `127.0.0.1:8725`, which no other computer can reach.

## If something does not work

- A red bar at the top says Claude Code or tmux is missing. Install it as the bar says.
- The app shows "The desk did not start": run `agentdesk web` in Terminal and read the message. The log is `~/.local/state/agentdesk/server.log`.
- The Antigravity button shows only when the `agy` program is installed.
- `agentdesk` is not found: add `~/.local/bin` to your PATH, or run `~/.local/bin/agentdesk`.

More detail for developers, and for Claude: `CLAUDE.md`.
