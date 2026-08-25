#!/bin/bash
# Usage: bash tools/check.sh src/player.js [more files...]
cd "$(dirname "$0")/.." || exit 1
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tools/check.js -- "$@"
