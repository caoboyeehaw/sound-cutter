#!/usr/bin/env sh
# Start the Sound Cutter AI server. Pass --model stable-audio or --model test to switch models.
cd "$(dirname "$0")"
[ -f .venv/bin/activate ] && . .venv/bin/activate
exec python server.py "$@"
