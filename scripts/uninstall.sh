#!/bin/sh
set -eu
file="$HOME/.tengubox/bin/tengubox.cjs"
if [ -f "$file" ]; then node "$file" uninstall; fi
