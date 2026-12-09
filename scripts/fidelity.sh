#!/bin/sh
# Fidelity captures: scripts/fidelity.sh <dist> <tag> "<name>|<query>|<AT>" ...
# Each shot at 1920x1080 and 390x844, Luminance 0 and 1 -> screenshots/fidelity/<tag>/<name>-<w>-l<L>.png
DIST=$1; TAG=$2; shift 2; mkdir -p screenshots/fidelity/$TAG
for S in "$@"; do
  NAME=${S%%|*}; R=${S#*|}; Q=${R%%|*}; AT=${R#*|}
  for V in 1920x1080 390x844; do for L in 0 1; do
    DIST=$DIST VIEWPORT=$V AT=$AT PORT=${PORT:-4480} node scripts/screenshot.mjs "$Q&luminance=$L&tier=high" "screenshots/fidelity/$TAG/$NAME-${V%%x*}-l$L.png" | grep -iv "saved\|webgl2"
  done; done
done
