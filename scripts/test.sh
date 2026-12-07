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

step "テスト用コンテナのビルド" docker compose build smrm-test smrm-app
# ブラウザ（Chrome for Testing）と Node の版をログへ残し、Dockerfile.test で固定した版と違えば止める
step "ブラウザの版" docker compose run --rm --no-deps smrm-test sh -c '
  "$PUPPETEER_EXECUTABLE_PATH" --version; node --version
  "$PUPPETEER_EXECUTABLE_PATH" --version | grep -qF " $CHROME_VERSION" \
    || { echo "ブラウザの版が $CHROME_VERSION ではない" >&2; exit 1; }'
# ユニット（smrm.calc.test.js）＋ E2E（e2e.test.js・security.e2e.test.js）
step "ユニット＋E2E" docker compose run --rm smrm-test npm test
# ユースケース（usecases.e2e.test.js）。状態を共有して順に流すので別に回す
step "ユースケース" docker compose run --rm smrm-test npm run test:usecases
