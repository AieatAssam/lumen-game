#!/bin/sh
# Renders the look test at three luminance levels: scripts/looks.sh [seed] [extra-query] [prefix]
SEED=${1:-1}; EXTRA=${2:-}; PRE=${3:-lum}
for L in 0.05 0.5 1; do
  node scripts/screenshot.mjs "seed=$SEED&luminance=$L&still=1$EXTRA" "screenshots/${PRE}-$L.png" | grep -v "WebGL2\|Saved"
done
