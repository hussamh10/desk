#!/bin/sh
# Runs the command the desk server built (always the claude program with its arguments).
# When it fails within 5 s, the message stays on screen until you press Enter.
start=$(date +%s)
"$@"
rc=$?
if [ "$rc" -ne 0 ] && [ $(( $(date +%s) - start )) -lt 5 ]; then
  printf '\n[desk] The command exited with status %s. Press Enter to close.\n' "$rc"
  read -r _
fi
exit "$rc"
