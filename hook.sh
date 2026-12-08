#!/bin/sh
# Claude Code hook for sessions started by the desk. Records the session's state as an option
# on its tmux session, where the desk server reads it (@desk_state, and @desk_state_at: the epoch of the change). It does nothing outside a desk session.
#   hook.sh run    Claude is working            (UserPromptSubmit, PostToolUse)
#   hook.sh turn   Claude finished its turn     (Stop)
#   hook.sh note   a notification: a permission prompt sets "ask"; the idle reminder changes nothing
#   hook.sh idle   the session started          (SessionStart)
[ -n "$DESK_NAME" ] && [ -n "$DESK_TMUX" ] || exit 0
case "$1" in
  run|turn|idle) s="$1" ;;
  note)
    in=$(cat)
    case "$in" in
      *idle_prompt*|*"waiting for your input"*) exit 0 ;;
      *) s=ask ;;
    esac ;;
  agent_start|agent_stop)       # a subagent: one tmux option per agent, so parallel hooks do not collide
    id=$(cat | sed -n 's/.*"agent_id" *: *"\([A-Za-z0-9_-]*\)".*/\1/p' | head -1)
    [ -n "$id" ] || exit 0
    if [ "$1" = agent_start ]; then
      "$DESK_TMUX" -L "${DESK_SOCK:-agentdesk}" set-option -t "=$DESK_NAME:" "@desk_ag_$id" "$(date +%s)" >/dev/null 2>&1
    else
      "$DESK_TMUX" -L "${DESK_SOCK:-agentdesk}" set-option -u -t "=$DESK_NAME:" "@desk_ag_$id" >/dev/null 2>&1
    fi
    exit 0 ;;
  *) exit 0 ;;
esac
# The day log (daylog.py): tell the server when the user sent a prompt (UserPromptSubmit also runs "run", so the event name is read from the hook's input)
# and when Claude finished a turn. The server gets the session name and the word "prompt" or "turn". The prompt text is never read or sent.
ev=""
case "$1" in
  run) [ -t 0 ] || { evn=$(grep -o '"hook_event_name" *: *"[A-Za-z]*"' | sed -n 1p); case "$evn" in *UserPromptSubmit*) ev=prompt ;; esac; } ;;
  turn) ev=turn ;;
esac
if [ -n "$ev" ] && [ -n "$DESK_PORT" ] && [ -n "$DESK_STATE" ]; then
  tok=$(cat "$DESK_STATE/token" 2>/dev/null)
  [ -n "$tok" ] && ( curl -s -m 2 --noproxy '*' -o /dev/null -X POST "http://127.0.0.1:$DESK_PORT/api/hook" -H "Cookie: desk_$DESK_PORT=$tok" -H 'X-Desk: 1' \
    -H 'Content-Type: application/json' --data "{\"name\":\"$DESK_NAME\",\"ev\":\"$ev\"}" </dev/null >/dev/null 2>&1 & )
fi
# The stamp is the time of the last real event (a prompt, a tool, a stop). The sleep sweeper measures quiet from it,
# because the screen is not quiet: Claude Code draws "Checking for updates" about every 30 min in every session.
"$DESK_TMUX" -L "${DESK_SOCK:-agentdesk}" set-option -t "=$DESK_NAME:" @desk_state "$s" \; \
  set-option -t "=$DESK_NAME:" @desk_state_at "$(date +%s)" >/dev/null 2>&1
exit 0
