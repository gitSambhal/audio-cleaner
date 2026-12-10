#!/usr/bin/env bash
# Shortcut for: python3 run.py   (set PORT to change the port)
exec python3 "$(cd "$(dirname "$0")" && pwd)/run.py" ${PORT:+--port "$PORT"} "$@"
