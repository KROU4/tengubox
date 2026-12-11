#!/bin/sh
set -eu
exec node "$HOME/.tengubox/bin/tengubox.cjs" verify "$@"
