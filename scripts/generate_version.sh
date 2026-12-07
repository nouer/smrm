#!/bin/bash
cd "$(dirname "$0")/.."

# Extract version from package.json
if [ -f "package.json" ]; then
    VERSION=$(grep -o '"version": "[^"]*"' package.json | cut -d'"' -f4)
else
    VERSION="unknown"
fi

# NOTE:
# - ビルド環境が alpine 等で tzdata が入っていない場合、`TZ=Asia/Tokyo` が解決できず
#   UTCのままになり「JST表記なのに9時間ズレる」ことがあります。
# - zoneinfo が使える場合は Asia/Tokyo を使い、使えない場合は POSIX TZ 文字列(JST-9)でフォールバックします。
if TZ='Asia/Tokyo' date +%z 2>/dev/null | grep -q '^+0900$'; then
    BUILD_TZ='Asia/Tokyo'
else
    BUILD_TZ='JST-9'
fi

BUILD_TIME=$(TZ="$BUILD_TZ" date "+%Y-%m-%d %H:%M:%S JST")

echo "Generating version.js with Version: $VERSION, Build Time: $BUILD_TIME"

# Service Worker の CACHE_NAME を、バージョン＋配信ファイルの中身の印で更新し、同じ値を version.js にも書く
# （画面は自分の cacheName と有効な SW の CACHE_NAME を比べ、古い版のまま動いていれば更新の案内を出す）。
# 印は中身が変われば必ず変わる（sw.js が変わらないと、入れた端末は古い版を出し続ける）。
# scripts/test.sh の最初の段「Service Worker の版」が、この印と中身が合っているかを確かめる
# ホストに Node が無ければテスト用コンテナで計算する（rebuild.sh はコンテナの中でこのスクリプトを動かす）
if command -v node >/dev/null 2>&1; then
    hash_cmd=(node tools/check_sw_version.js hash)
else
    hash_cmd=(docker compose run --rm --no-deps -T smrm-test node tools/check_sw_version.js hash)
fi
if ! CONTENT_HASH=$("${hash_cmd[@]}"); then
    echo "配信ファイルの中身の印を作れませんでした（node tools/check_sw_version.js hash）" >&2
    exit 1
fi
CACHE_NAME="smrm-v${VERSION}-${CONTENT_HASH}"

cat > local_app/version.js <<EOF
window.APP_INFO = {
    version: "$VERSION",
    buildTime: "$BUILD_TIME",
    cacheName: "$CACHE_NAME"
};
EOF

sed -i "s|const CACHE_NAME = 'smrm-[^']*'|const CACHE_NAME = '${CACHE_NAME}'|" local_app/sw.js
echo "Updated sw.js CACHE_NAME: ${CACHE_NAME}"
