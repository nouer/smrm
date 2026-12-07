#!/bin/bash
# 全テスト（ユニット＋E2E＋ユースケース）を期限付きで回す入口。CI もこれを使う。
#
#   bash scripts/test.sh
#
# 環境変数:
#   TEST_TIMEOUT_SEC   1段あたりの期限（既定 900 秒）。超えたら止めて失敗にする
#   COMPOSE_PROJECT_NAME / SMRM_SUBNET / SMRM_APP_IP / SMRM_PORT  他の環境と衝突させないときに指定
cd "$(dirname "$0")/.."
set -euo pipefail

TEST_TIMEOUT_SEC="${TEST_TIMEOUT_SEC:-900}"

cleanup() {
  docker compose down --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() {
  local name="$1"; shift
  local started
  started=$(date +%s)
  echo "=== ${name} ==="
  if ! timeout --kill-after=30 "${TEST_TIMEOUT_SEC}" "$@"; then
    echo "!!! ${name} が失敗または ${TEST_TIMEOUT_SEC} 秒の期限切れ" >&2
    exit 1
  fi
  echo "=== ${name}: $(( $(date +%s) - started )) 秒 ==="
}

# アップデートの E2E（update.e2e.test.js）が配信する「古い本番の版」を git から書き出す。
# 新しい版を本番へ出したら、その前の本番のコミットを先頭に足す（古いものは残す: 古い端末が残っている）
UPDATE_FROM_COMMITS="${UPDATE_FROM_COMMITS:-8ea18abef76b90b78ce54b8fbeb23648f0c0072b f510561b90673f6a27df346c35d4bd410ee7276b 40a3ebeccc7e216086511ca73db1a45a7fdee86c 651f97319a7603635fa8a1f66c2b73d8a09079a7 e87b7867b52c9d8a4cac1e1573037e98abf20d4e 785041d9a54dd0cb8b55aeca605acfb72737b923}"
export_old_versions() {
  local out=.e2e-versions commit
  rm -rf "${out}"
  mkdir -p "${out}"
  for commit in ${UPDATE_FROM_COMMITS}; do
    mkdir -p "${out}/${commit}"
    git archive "${commit}" local_app | tar -x -C "${out}/${commit}" --strip-components=1
    echo "${commit}" >> "${out}/versions.txt"
  done
}
echo "=== 古い本番の版の書き出し ==="
export_old_versions

step "テスト用コンテナのビルド" docker compose build smrm-test smrm-app
# 配信ファイルを変えたのに sw.js の版（CACHE_NAME）を上げ忘れていないか。上げ忘れると、入れた端末は古い版を出し続ける。
# ホストに Node が無くても動くよう、テスト用コンテナ（local_app・tools を載せている）で確かめる。テストより先に止める
step "Service Worker の版" docker compose run --rm --no-deps smrm-test node tools/check_sw_version.js check
# ブラウザ（Chrome for Testing）と Node の版をログへ残し、Dockerfile.test で固定した版と違えば止める
step "ブラウザの版" docker compose run --rm --no-deps smrm-test sh -c '
  set -e
  version_line=$("$PUPPETEER_EXECUTABLE_PATH" --version)
  echo "$version_line"; node --version
  # 版は最後の語。前方一致（158.0.8127.1070 など）で通さないよう完全一致で比べる
  actual=$(echo "$version_line" | awk "{print \$NF}")
  [ "$actual" = "$CHROME_VERSION" ] || { echo "ブラウザの版が $CHROME_VERSION ではない（$actual）" >&2; exit 1; }'
# ユニット（smrm.calc.test.js）＋ E2E（e2e.test.js・security.e2e.test.js）
step "ユニット＋E2E" docker compose run --rm smrm-test npm test
# ユースケース（usecases.e2e.test.js）。状態を共有して順に流すので別に回す
step "ユースケース" docker compose run --rm smrm-test npm run test:usecases
