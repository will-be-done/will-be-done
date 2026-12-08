#!/usr/bin/env bash
# Usage: publish.sh <outDir> [name ...]
# Compresses <outDir>/out/*.png with pngquant and copies them over the landing files.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../../.." && pwd)
OUT=$(cd "${1:?usage: publish.sh <outDir> [names]}" && pwd); shift
ASSETS=$REPO/apps/landing/src/assets
PUBLIC=$REPO/apps/landing/public
mkdir -p "$OUT/final"

names=("$@")
[ ${#names[@]} -eq 0 ] && for f in "$OUT"/out/*.png; do names+=("$(basename "$f" .png)"); done

for n in "${names[@]}"; do
  src=$OUT/out/$n.png dst=$OUT/final/$n.png
  # Exit 98/99 means pngquant could not beat the original or hit the quality floor; keep the original.
  pngquant --quality=85-98 --speed 1 --strip --force --output "$dst" "$src" || cp "$src" "$dst"
  # src/assets/project.png also exists but is unused; the live one is public/project.png.
  case $n in
    project|today|screen) cp "$dst" "$PUBLIC/" ;;
    *) cp "$dst" "$ASSETS/" ;;
  esac
  printf '%-18s %5dK -> %5dK\n' "$n" $(($(stat -c%s "$src")/1024)) $(($(stat -c%s "$dst")/1024))
done
