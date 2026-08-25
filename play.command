#!/bin/bash
# Double-click to play: starts the local server and opens the game in your default browser.
cd "$(dirname "$0")" || exit 1
PORT=8765
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/" ; then
  python3 tools/serve.py "$PORT" &
  SERVER=$!
  sleep 1
fi
open "http://127.0.0.1:$PORT/"
echo "Nebula Strike is running at http://127.0.0.1:$PORT/  — close this window (or press Ctrl+C) to stop the server."
[ -n "$SERVER" ] && wait $SERVER
