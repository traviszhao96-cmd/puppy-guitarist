#!/bin/bash
set -euo pipefail

source_dir=$(cd "$(dirname "$0")" && pwd)
project_dir=$(dirname "$source_dir")
app="$project_dir/dist/Puppy Guitarist Audio Capture.app"
plist="$source_dir/SoloAudioCapture-Info.plist"
executable="$app/Contents/MacOS/SoloAudioCapture"

if [[ -x "$executable" && "$executable" -nt "$source_dir/SoloAudioCapture.swift" && "$executable" -nt "$plist" && "$executable" -nt "$0" ]]; then
  exit 0
fi

mkdir -p "$app/Contents/MacOS"
cp "$plist" "$app/Contents/Info.plist"
cache_dir=$(mktemp -d)
trap 'rm -rf "$cache_dir"' EXIT
xcrun swiftc -O -target "$(uname -m)-apple-macos14.2" -module-cache-path "$cache_dir" \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$plist" \
  "$source_dir/SoloAudioCapture.swift" -o "$executable"
/usr/bin/codesign --force --sign - "$app"
