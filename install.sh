#!/bin/bash
# Installs Agent Desk. Run it from the unzipped folder:   ./install.sh
#   ./install.sh              install, or upgrade in place (your notes, tasks, and sessions are kept)
#   ./install.sh --force      upgrade even when you changed the code in ~/AgentDesk (your changes are saved first, see below)
#   ./install.sh uninstall    remove the app, ~/AgentDesk, and the agentdesk command. It asks before it removes your data.
#
# Where things go (HOME is your home folder):
#   ~/AgentDesk                        the program (a copy of this folder, kept as a git repository so you can change it)
#   ~/Applications/Agent Desk.app      the Mac app
#   ~/.local/bin/agentdesk             the command (a link to ~/AgentDesk/bin/agentdesk)
#   ~/.local/state/agentdesk           your data: notes, tasks, session list, scratch folder
#
# Environment, for tests: DESK_CLAUDE_BIN (claude program), AGENTDESK_SKIP_APP=1 (do not build the Mac app),
# AGENTDESK_SKIP_PIP=1 (do not install aiohttp).

set -u
APP_NAME="Agent Desk"
APP_ID="agentdesk"
INSTALL_DIR="$HOME/AgentDesk"
APP_DEST="$HOME/Applications/$APP_NAME.app"
BIN_LINK="$HOME/.local/bin/$APP_ID"
STATE_DIR="$HOME/.local/state/$APP_ID"
APP_BUNDLE_ID="local.agent-desk-share"
SRC=$(cd "$(dirname "$0")" && pwd)
CMD="install"; FORCE=0
for a in "$@"; do
  case "$a" in
    install) CMD=install ;;
    uninstall) CMD=uninstall ;;
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $a"; echo "Use ./install.sh, ./install.sh --force, or ./install.sh uninstall"; exit 2 ;;
  esac
done

say()  { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
die()  { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
# ask "question" -> returns 0 only for y or yes. No answer (no keyboard, or Enter) means no.
ask()  { local a=""; printf '%s [y/N] ' "$1"; read -r a || a=""; case "$a" in y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac; }

# The same lookup that the desk server does (server.py, find_program): PATH plus the usual places, then a login shell.
find_prog() {
  local name="$1" p
  p=$(PATH="$PATH:$HOME/.local/bin:$HOME/.claude/local:/opt/homebrew/bin:/usr/local/bin:$HOME/.npm-global/bin" command -v "$name" 2>/dev/null) && [ -n "$p" ] && [ -x "$p" ] && { echo "$p"; return 0; }
  p=$(/bin/zsh -lc "command -v $name" 2>/dev/null </dev/null | tail -n 1)
  [ -n "$p" ] && [ "${p#/}" != "$p" ] && [ -x "$p" ] && { echo "$p"; return 0; }
  return 1
}
find_claude() {
  if [ -n "${DESK_CLAUDE_BIN:-}" ]; then [ -x "$DESK_CLAUDE_BIN" ] && echo "$DESK_CLAUDE_BIN"; return; fi
  find_prog claude
}

repo_has_mods() {      # 0 when ~/AgentDesk holds changes that are not in the installed release
  [ -d "$INSTALL_DIR/.git" ] || return 1
  [ -n "$(git -C "$INSTALL_DIR" status --porcelain 2>/dev/null)" ] && return 0
  git -C "$INSTALL_DIR" rev-parse --verify -q release >/dev/null 2>&1 || return 1
  [ -n "$(git -C "$INSTALL_DIR" rev-list release..HEAD 2>/dev/null)" ] && return 0
  return 1
}

quit_app() {      # quits the app only when it runs (the sessions keep running in tmux)
  lsappinfo find "bundleid=$APP_BUNDLE_ID" 2>/dev/null | grep -q . && { osascript -e "tell application id \"$APP_BUNDLE_ID\" to quit" >/dev/null 2>&1; sleep 1; }
  return 0
}

# ---------------------------------------------------------------- uninstall
if [ "$CMD" = uninstall ]; then
  say "This removes $APP_NAME from this Mac:"
  say "  - the app          $APP_DEST"
  say "  - the program      $INSTALL_DIR"
  say "  - the command      $BIN_LINK"
  say "It asks before it removes your data in $STATE_DIR."
  if repo_has_mods; then
    say ""
    say "WARNING: $INSTALL_DIR holds changes that you made to the desk's code. Removing the folder deletes them."
    ask "Remove $INSTALL_DIR anyway?" || die "nothing was removed."
  fi
  if [ -x "$INSTALL_DIR/bin/$APP_ID" ]; then DESK_STATE="$STATE_DIR" "$INSTALL_DIR/bin/$APP_ID" stop >/dev/null 2>&1; fi
  quit_app
  rm -rf "$APP_DEST" "$INSTALL_DIR"
  if [ -L "$BIN_LINK" ]; then rm -f "$BIN_LINK"; fi
  say "Removed the app, the program, and the command."
  TMUX_BIN=$(find_prog tmux || true)
  if [ -n "$TMUX_BIN" ]; then
    n=$("$TMUX_BIN" -L "$APP_ID" list-sessions 2>/dev/null | wc -l | tr -d ' ')
    if [ "${n:-0}" -gt 0 ]; then
      say "$n Claude session(s) are still running in tmux. They were not stopped."
      say "Stop them with:  tmux -L $APP_ID kill-server"
    fi
  fi
  if [ -d "$STATE_DIR" ]; then
    say ""
    say "Your data is in $STATE_DIR (notes, tasks, the session list, the Scratch folder)."
    say "Your Claude conversations are not there. Claude Code keeps them in ~/.claude."
    if ask "Remove $STATE_DIR too?"; then rm -rf "$STATE_DIR"; say "Removed $STATE_DIR."; else say "Kept $STATE_DIR."; fi
  fi
  say ""
  say "Done. If you let the installer add a line to ~/.zshrc, it is still there. It does no harm."
  exit 0
fi

# ---------------------------------------------------------------- install
step "$APP_NAME installer"
say "This installer will:"
say "  1. check that your Mac has what the desk needs (Xcode command line tools, tmux, Python 3, Claude Code)"
say "  2. copy the desk to $INSTALL_DIR and keep it as a git repository, so you can change it"
say "  3. set up Python (a private folder inside $INSTALL_DIR) and build the page"
say "  4. build the Mac app and put it in $HOME/Applications (this takes a minute or two)"
say "  5. add the command $BIN_LINK"
say "Your data stays in $STATE_DIR. Running this again upgrades the desk and keeps your data."
printf '\nPress Enter to continue, or Ctrl-C to stop. '; read -r _ || true

[ "$(uname)" = Darwin ] || die "$APP_NAME runs on macOS only."
MACV=$(sw_vers -productVersion 2>/dev/null | cut -d. -f1)
[ "${MACV:-0}" -ge 14 ] 2>/dev/null || die "macOS 14 (Sonoma) or newer is needed. This Mac has $(sw_vers -productVersion 2>/dev/null)."
[ -f "$SRC/server.py" ] && [ -f "$SRC/bin/$APP_ID" ] || die "Run this from the unzipped $APP_NAME folder (the one that holds server.py)."
[ "$SRC" != "$INSTALL_DIR" ] || die "This folder is already $INSTALL_DIR. Run ./install.sh from the unzipped download instead."

step "1. Checking your Mac"
if ! xcode-select -p >/dev/null 2>&1; then
  say "The Xcode command line tools are missing. macOS will now ask to install them."
  xcode-select --install 2>/dev/null
  die "Wait until the install window says it is done. Then run ./install.sh again."
fi
say "  Xcode command line tools: ok"

TMUX_BIN=$(find_prog tmux || true)
if [ -z "$TMUX_BIN" ]; then
  BREW=$(command -v brew || ls /opt/homebrew/bin/brew /usr/local/bin/brew 2>/dev/null | head -n 1)
  if [ -n "$BREW" ]; then
    say "  tmux is missing. Installing it with Homebrew ..."
    "$BREW" install tmux || die "Homebrew could not install tmux. Run 'brew install tmux' yourself, then run ./install.sh again."
    TMUX_BIN=$(find_prog tmux || true)
    [ -n "$TMUX_BIN" ] || die "tmux still is not found. Open a new Terminal window and run ./install.sh again."
  else
    say "  tmux is missing, and Homebrew is not installed. Homebrew is the usual way to get tmux."
    say "  Install Homebrew with this one line, then run ./install.sh again:"
    say ""
    say '    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
    die "tmux is needed."
  fi
fi
say "  tmux: $TMUX_BIN"

PY=""
for cand in /usr/bin/python3 "$(command -v python3 2>/dev/null)"; do
  [ -n "$cand" ] && [ -x "$cand" ] && "$cand" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null && { PY="$cand"; break; }
done
[ -n "$PY" ] || die "Python 3.9 or newer is needed. Install the Xcode command line tools (xcode-select --install), then run ./install.sh again."
say "  Python: $PY ($("$PY" -c 'import sys; print("%d.%d" % sys.version_info[:2])'))"

CLAUDE_BIN=$(find_claude || true)
if [ -z "$CLAUDE_BIN" ]; then
  say "  Claude Code is not installed. Install it with this one line, then run ./install.sh again:"
  say ""
  say "    curl -fsSL https://claude.ai/install.sh | bash"
  say ""
  say "  Then start it once with 'claude' and sign in."
  die "Claude Code is needed."
fi
say "  Claude Code: $CLAUDE_BIN"
command -v git >/dev/null 2>&1 || die "git is missing. Install the Xcode command line tools (xcode-select --install)."

step "2. Copying the desk to $INSTALL_DIR"
. "$SRC/VERSION"
GIT_ID=(-c user.name="$APP_NAME" -c user.email="$APP_ID@localhost")
if [ -d "$INSTALL_DIR" ] && [ ! -d "$INSTALL_DIR/.git" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
  say "  $INSTALL_DIR exists and is not an $APP_NAME install. Its files will be replaced."
fi
if repo_has_mods; then
  if [ "$FORCE" != 1 ]; then
    say ""
    say "  You changed the desk's code in $INSTALL_DIR. An upgrade would overwrite your changes."
    say "  Nothing was changed. You have two choices:"
    say "    ./install.sh --force     saves your changes in a git branch and a stash, then upgrades"
    say "    agentdesk reset-mods     puts the release back first (it also saves your changes)"
    exit 1
  fi
  TS=$(date +%Y%m%d-%H%M%S)
  say "  Saving your changes: the branch mods-$TS (commits) and a git stash (uncommitted files)."
  [ -n "$(git -C "$INSTALL_DIR" status --porcelain)" ] && git -C "$INSTALL_DIR" "${GIT_ID[@]}" stash push -u -m "install.sh --force $TS" >/dev/null
  git -C "$INSTALL_DIR" branch "mods-$TS" HEAD >/dev/null 2>&1
  git -C "$INSTALL_DIR" reset -q --hard release 2>/dev/null
fi
if [ -x "$INSTALL_DIR/bin/$APP_ID" ]; then DESK_STATE="$STATE_DIR" "$INSTALL_DIR/bin/$APP_ID" stop >/dev/null 2>&1; fi   # an upgrade runs the new server
mkdir -p "$INSTALL_DIR"
rsync -a --delete \
  --exclude '.git' --exclude '.venv' --exclude '.DS_Store' --exclude '__pycache__' \
  --exclude 'app/.build' --exclude 'app/*.app' --exclude 'static/index.html' \
  "$SRC/" "$INSTALL_DIR/" || die "Could not copy the files to $INSTALL_DIR."
if [ ! -d "$INSTALL_DIR/.git" ]; then
  git -C "$INSTALL_DIR" init -q -b main 2>/dev/null || git -C "$INSTALL_DIR" init -q
fi
if [ -z "$(git -C "$INSTALL_DIR" config user.name)" ]; then git -C "$INSTALL_DIR" config user.name "$APP_NAME user"; git -C "$INSTALL_DIR" config user.email "$APP_ID@localhost"; fi
git -C "$INSTALL_DIR" add -A
if [ -n "$(git -C "$INSTALL_DIR" status --porcelain)" ] || ! git -C "$INSTALL_DIR" rev-parse --verify -q HEAD >/dev/null 2>&1; then
  git -C "$INSTALL_DIR" "${GIT_ID[@]}" commit -q -m "$APP_NAME $VERSION" || say "  (git could not commit. The desk still works, but changes will not be tracked.)"
fi
git -C "$INSTALL_DIR" tag -f release >/dev/null 2>&1
say "  Version $VERSION is in $INSTALL_DIR."

step "3. Setting up Python and building the page"
VENV="$INSTALL_DIR/.venv"
if [ ! -x "$VENV/bin/python" ] || ! "$VENV/bin/python" -c 'import sys' 2>/dev/null; then
  rm -rf "$VENV"
  "$PY" -m venv "$VENV" || die "Python could not make its private folder ($VENV)."
fi
if [ "${AGENTDESK_SKIP_PIP:-}" != 1 ] && ! "$VENV/bin/python" -c 'import aiohttp' 2>/dev/null; then
  say "  Installing aiohttp (needs the internet) ..."
  PIP_CONFIG_FILE=/dev/null PIP_DISABLE_PIP_VERSION_CHECK=1 "$VENV/bin/python" -m pip install -q "aiohttp>=3.9" || die "pip could not install aiohttp. Check your internet connection, then run ./install.sh again."
fi
"$VENV/bin/python" "$INSTALL_DIR/build/build.py" || die "The page build failed."

step "4. Building the Mac app"
APP_OK=0
if [ "${AGENTDESK_SKIP_APP:-}" = 1 ]; then
  say "  Skipped (AGENTDESK_SKIP_APP=1). Use 'agentdesk web' to open the desk in your browser."
else
  say "  This needs the internet the first time, and takes a minute or two."
  if "$INSTALL_DIR/app/build.sh" > "$INSTALL_DIR/app/build.log" 2>&1; then
    quit_app
    mkdir -p "$HOME/Applications"
    rm -rf "$APP_DEST"
    cp -R "$INSTALL_DIR/app/$APP_NAME.app" "$APP_DEST" && APP_OK=1
    say "  Installed $APP_DEST"
  else
    say "  The Mac app did not build. The last lines of the log ($INSTALL_DIR/app/build.log):"
    tail -n 12 "$INSTALL_DIR/app/build.log" | sed 's/^/    /'
    say "  The desk still works in your browser: run  agentdesk web"
  fi
fi

step "5. Adding the agentdesk command"
mkdir -p "$HOME/.local/bin"
ln -sf "$INSTALL_DIR/bin/$APP_ID" "$BIN_LINK"
say "  $BIN_LINK"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *)
    say "  Your PATH does not include $HOME/.local/bin, so the command agentdesk is not found yet."
    say "  The desk itself does not need it. Sessions that run inside the desk find it on their own."
    if [ -f "$HOME/.zshrc" ] && grep -q 'agentdesk PATH' "$HOME/.zshrc" 2>/dev/null; then
      say "  ~/.zshrc already has the line. Open a new Terminal window."
    elif ask "  Add this line to ~/.zshrc?  export PATH=\"\$HOME/.local/bin:\$PATH\""; then
      printf '\n# agentdesk PATH\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$HOME/.zshrc"
      say "  Added. Open a new Terminal window to use it."
    else
      say "  Not added. To use it later, run:  $BIN_LINK"
    fi ;;
esac

step "Done: $APP_NAME $VERSION"
if [ "$APP_OK" = 1 ]; then say "Open it from $APP_DEST (or run: agentdesk)."; else say "Open it in your browser with:  $BIN_LINK web"; fi
say "To change the desk, open the project \"Agent Desk\" on the home page and talk to Claude there."
say "To remove it:  $SRC/install.sh uninstall"
