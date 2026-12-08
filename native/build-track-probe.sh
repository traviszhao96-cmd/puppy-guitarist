#!/bin/bash
set -euo pipefail

source_dir=$(cd "$(dirname "$0")" && pwd)
project_dir=$(dirname "$source_dir")
app="$project_dir/dist/Puppy Guitarist Track Probe.app"
plist="$source_dir/TrackProbe-Info.plist"
executable="$app/Contents/MacOS/TrackProbe"

if [[ -x "$executable" && "$executable" -nt "$project_dir/tools/track-probe.m" && "$executable" -nt "$plist" && "$executable" -nt "$0" ]]; then
  exit 0
fi

mkdir -p "$app/Contents/MacOS"
cp "$plist" "$app/Contents/Info.plist"
clang -fobjc-arc -O2 \
  -framework Foundation -framework AppKit -framework ApplicationServices \
  "$project_dir/tools/track-probe.m" -o "$executable"
/usr/bin/codesign --force --sign - "$app"
echo "built $app"