#!/usr/bin/env bash
# Shortcut for: python3 setup.py
exec python3 "$(cd "$(dirname "$0")" && pwd)/setup.py" "$@"
