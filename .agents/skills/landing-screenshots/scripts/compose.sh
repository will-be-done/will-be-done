#!/usr/bin/env bash
# Usage: compose.sh <outDir>
# Reads <outDir>/raw (from shots.cjs), writes final-size PNGs to <outDir>/out.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../../../.." && pwd)
BG=$REPO/apps/web/public/backgrounds
FRAME=$HERE/../assets/iphone-frame.png
OUT=$(cd "${1:?usage: compose.sh <outDir>}" && pwd)
cd "$OUT"; mkdir -p out tmp; T=tmp

round() { # in out radius: rounded corners + 1px white/14% hairline
  local wh; wh=$(identify -format "%wx%h" "$1"); local w=${wh%x*} h=${wh#*x}
  magick "$1" \( -size "$wh" xc:none -fill white -draw "roundrectangle 0,0,$((w-1)),$((h-1)),$3,$3" \) -alpha set -compose DstIn -composite \
    \( -size "$wh" xc:none -fill none -stroke 'rgba(255,255,255,0.14)' -strokewidth 2 -draw "roundrectangle 1,1,$((w-2)),$((h-2)),$3,$3" \) -compose Over -composite "$2"; }

# Plain captures; some keep the old file's exact size.
for f in timeline today project project2 week2 bad_day2 punishment; do cp raw/$f.png out/$f.png; done
magick raw/screen.png -resize 3442x1960! out/screen.png
magick raw/mindmap.png -resize 2000x1346! out/mindmap.png
magick raw/calendar-week.png -resize 2000x1433! out/calendar-week.png
magick raw/calendar.png -resize 2000x1431! out/calendar.png

# Quick add: popup (1000x320 at 2x) over the mountain photo. A -shadow 60x40 layer is 80px
# larger on each side, so place it explicitly instead of letting -layers merge grow the canvas.
magick "$BG/mmcSaJrRuCM.webp" -resize 2278x1506^ -gravity center -extent 2278x1506 $T/wp_qa.png
round raw/popup.png $T/popup_r.png 28
magick $T/popup_r.png -background black -shadow 60x40+0+0 $T/popup_sh.png
PX=$((1139-500)); PY=$((573-160))
magick $T/wp_qa.png $T/popup_sh.png -geometry +$((PX-80))+$((PY-80+24)) -composite $T/popup_r.png -geometry +$PX+$PY -composite out/quick-add-full.png
magick out/quick-add-full.png -crop 1264x588+$((1139-632))+$((573-294)) +repage out/quick-add.png

# Desktop: 2400x1598 window with traffic lights (trafficLightPosition 16,16 at 2x) over the ocean photo.
magick "$BG/vYc1k5x_f7I.webp" -resize 2604x1748^ -gravity center -extent 2604x1748 $T/wp_d.png
magick raw/desktop.png -fill '#FF5F57' -draw "circle 44,44 56,44" -fill '#FEBC2E' -draw "circle 84,44 96,44" -fill '#28C840' -draw "circle 124,44 136,44" $T/win.png
round $T/win.png $T/win_r.png 24
magick $T/win_r.png -background black -shadow 60x40+0+0 $T/win_sh.png
magick $T/wp_d.png $T/win_sh.png -geometry +22+19 -composite $T/win_r.png -geometry +102+75 -composite out/desktop.png

# Phone. Frame screen: x 73..1211 (1139 wide), y 152..2627, corner radius ~170.
# The browser has no status bar, so the app starts 137px (47pt) lower; fill that strip by
# stretching and blurring the capture's top 20 rows (sky), then paste back the frame's status text (recoloured
# dark for a light photo) and dynamic island, and redraw the home indicator.
STATUS_COLOR=${STATUS_COLOR:-black}
magick "$FRAME" -crop 220x80+150+192 +repage -colorspace gray -level 10%,90% $T/st_l_a.png
magick "$FRAME" -crop 270x80+890+192 +repage -colorspace gray -level 10%,90% $T/st_r_a.png
magick -size 220x80 xc:$STATUS_COLOR $T/st_l_a.png -alpha off -compose CopyOpacity -composite $T/st_l.png
magick -size 270x80 xc:$STATUS_COLOR $T/st_r_a.png -alpha off -compose CopyOpacity -composite $T/st_r.png
magick "$FRAME" -crop 370x96+458+186 +repage \( -size 370x96 xc:none -fill white -draw "roundrectangle 4,4,365,91,44,44" \) -compose DstIn -composite $T/island.png
phone() { # raw-capture out
  magick "$1" -resize 1139x $T/ph_full.png
  magick $T/ph_full.png -crop 1139x20+0+0 +repage -resize 1139x137! -blur 0x10 $T/ph_top.png
  magick -size 1139x2475 xc:none $T/ph_top.png -geometry +0+0 -composite \( $T/ph_full.png -crop 1139x2338+0+0 +repage \) -geometry +0+137 -composite \
    \( -size 1139x2475 xc:none -fill white -draw "roundrectangle 0,0,1138,2474,170,170" \) -compose DstIn -composite $T/ph_layer.png
  magick $T/ph_layer.png -fill 'rgba(255,255,255,0.9)' -draw "roundrectangle 374,2596,764,2610,7,7" $T/ph_layer.png
  magick "$FRAME" $T/ph_layer.png -geometry +73+152 -composite $T/st_l.png -geometry +150+192 -composite \
    $T/st_r.png -geometry +890+192 -composite $T/island.png -geometry +458+186 -composite "$2"
}
phone raw/phone.png out/phone.png

# README mobile.png: today and a project side by side, 1920x1920, over the darkened mountain photo.
if [ -f raw/phone-project.png ]; then
  phone raw/phone-project.png $T/phone-project.png
  magick "$BG/mmcSaJrRuCM.webp" -resize 1920x1920^ -gravity center -extent 1920x1920 -blur 0x12 -fill black -colorize 45% $T/wp_m.png
  magick out/phone.png -resize 50% $T/m1.png; magick $T/phone-project.png -resize 50% $T/m2.png
  magick $T/wp_m.png $T/m1.png -gravity NorthWest -geometry +258+265 -composite $T/m2.png -geometry +1020+265 -composite out/mobile.png
fi

identify out/*.png | awk '{print $1, $3}'
