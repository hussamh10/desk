#!/bin/sh
# The statusLine command of an Antigravity (agy) session that the desk started. agy runs it with a JSON object on stdin (conversation_id, agent_state, ...)
# each time its screen changes. The desk passes it with `--settings` per launch (agy.py), so ~/.gemini/antigravity-cli/settings.json is not changed.
# It does two things, and nothing outside a desk session (no DESK_NAME):
#   1. writes the conversation id to $DESK_STATE/agy-ids/<desk id>, so the server knows which agy conversation this tmux session holds;
#   2. sets the same tmux options as hook.sh does for Claude: @desk_state (run, turn, ask, idle) and @desk_state_at (the epoch of the change).
# agent_state words seen on 2026-11-30 (agy 1.5.20): initializing, idle, working, authenticating. A finished turn is "working" then "idle", so
# idle after run is shown as "turn". A word with wait/approv/permission/confirm/input/block in it is shown as "ask" (not seen yet). Other words change nothing.
# It prints nothing, so agy's status bar stays empty.
[ -n "$DESK_NAME" ] && [ -n "$DESK_TMUX" ] || exit 0
in=$(cat)
st=$(printf '%s' "$in" | sed -n 's/.*"agent_state" *: *"\([A-Za-z_-]*\)".*/\1/p' | head -1)
id=$(printf '%s' "$in" | sed -n 's/.*"conversation_id" *: *"\([0-9a-f]\{8\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{4\}-[0-9a-f]\{12\}\)".*/\1/p' | head -1)
sid=${DESK_NAME#d-}
if [ -n "$id" ] && [ -n "$DESK_STATE" ]; then
  f="$DESK_STATE/agy-ids/$sid"
  if [ "$(cat "$f" 2>/dev/null)" != "$id" ]; then
    mkdir -p "$DESK_STATE/agy-ids" 2>/dev/null && printf '%s' "$id" > "$f.$$" && mv "$f.$$" "$f"
  fi
fi
T() { "$DESK_TMUX" -L "${DESK_SOCK:-desk}" "$@"; }
cur=$(T show-options -v -t "=$DESK_NAME:" @desk_state 2>/dev/null)
case "$st" in
  working|running|thinking|generating|executing) new=run ;;
  idle|ready|initializing)
    case "$cur" in run|ask) new=turn ;; "") new=idle ;; *) new="" ;; esac ;;
  *wait*|*approv*|*permission*|*confirm*|*input*|*block*) new=ask ;;
  *) new=""
     # a word that is not listed: keep it in a small file next to the desk's state, once, so a state that matters can be added later
     if [ -n "$st" ] && [ -n "$DESK_STATE" ] && ! grep -qx "$st" "$DESK_STATE/agy-states-unlisted.txt" 2>/dev/null; then echo "$st" >> "$DESK_STATE/agy-states-unlisted.txt"; fi ;;
esac
[ -n "$new" ] || exit 0
if [ "$new" != "$cur" ]; then
  # the day log (daylog.py): a prompt (idle to run) and a finished turn (run to turn). Same call as hook.sh. The text of the prompt is never read.
  ev=""
  [ "$new" = run ] && [ "$cur" != run ] && ev=prompt
  [ "$new" = turn ] && [ "$cur" = run ] && ev=turn
  if [ -n "$ev" ] && [ -n "$DESK_PORT" ] && [ -n "$DESK_STATE" ]; then
    tok=$(cat "$DESK_STATE/token" 2>/dev/null)
    [ -n "$tok" ] && ( curl -s -m 2 --noproxy '*' -o /dev/null -X POST "http://127.0.0.1:$DESK_PORT/api/hook" -H "Cookie: desk_$DESK_PORT=$tok" -H 'X-Desk: 1' \
      -H 'Content-Type: application/json' --data "{\"name\":\"$DESK_NAME\",\"ev\":\"$ev\"}" </dev/null >/dev/null 2>&1 & )
  fi
  T set-option -t "=$DESK_NAME:" @desk_state "$new" \; set-option -t "=$DESK_NAME:" @desk_state_at "$(date +%s)" >/dev/null 2>&1
elif [ "$new" = run ]; then
  T set-option -t "=$DESK_NAME:" @desk_state_at "$(date +%s)" >/dev/null 2>&1       # still working: the quiet time restarts
fi
exit 0
