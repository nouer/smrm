# SMRM - シンプルカルテ管理

個人サロン・治療院（マッサージ・整体・鍼灸・エステ等）向けのブラウザ完結型カルテ管理アプリケーション。

## プロジェクト構成

```
smrm/
├── local_app/              # メインアプリケーション (SPA)
│   ├── index.html          # メインHTML
│   ├── script.js           # UI・DB操作 (~2500行)
│   ├── smrm.calc.js        # 純粋計算関数
│   ├── style.css           # レスポンシブCSS
│   ├── sw.js               # Service Worker (オフライン対応)
│   ├── version.js          # バージョン情報（自動生成）
│   ├── manifest.json       # PWA マニフェスト
│   ├── icons/              # PWAアイコン (6ファイル)
│   ├── docs-images/        # ドキュメント用画像
│   ├── smrm.calc.test.js   # ユニットテスト (Jest)
│   ├── e2e.test.js         # E2Eテスト (Puppeteer)
│   ├── sample_data.json    # サンプルデータ
│   ├── notify.html         # お知らせ通知ページ
│   ├── manual.html         # マニュアルHTML
│   └── promotion.html      # プロモーションHTML
├── docs/                   # ドキュメント (要件定義・設計・テスト仕様・マニュアル)
├── scripts/                # ビルド・ユーティリティスクリプト
├── tools/                  # 開発ツール (サンプルデータ生成・スクリーンショット)
├── nginx/                  # Nginx設定
├── tasks/                  # タスク管理 (todo.md, lessons.md)
├── Dockerfile              # アプリ用コンテナ
├── Dockerfile.test         # テスト用コンテナ
├── docker-compose.yml      # 3サービス: app, app-public, test
└── package.json            # Jest + Puppeteer (devDeps only)
```

## 開発コマンド

```bash
# Docker ビルド＆起動（ポート 8086）
bash scripts/build.sh

# 強制リビルド
bash scripts/rebuild.sh

# ユニットテスト（smrm.calc.test.js のみ）
npx jest --selectProjects unit

# 全テスト（ユニット + E2E + ユースケース）。1段ごとに期限（既定900秒）。CI もこれを使う
# テスト用コンテナは Node 22 ＋ Chrome for Testing（版は Dockerfile.test の CHROME_VERSION。上げ方は README）
bash scripts/test.sh

# 配信ファイル（local_app のテスト・お知らせ・サンプル以外）を変えたら、同じコミットで版を更新する
# （sw.js の CACHE_NAME と version.js の cacheName は配信ファイルの中身の印）。上げ忘れると test.sh の、テストより前の段
# 「Service Worker の版」（node tools/check_sw_version.js check）で止まる。上げ忘れたまま配ると、入れた端末は古い版を出し続ける
bash scripts/generate_version.sh

# ユニット + E2E（ホストで）
npm test

# E2Eテスト（Docker内で実行）
docker compose run --rm smrm-test

# ドキュメント生成
bash scripts/build-docs.sh        # マニュアル・プロモーションHTML生成
python3 scripts/md-to-pdf.py      # Markdown→PDF変換
python3 scripts/md-to-html.py     # Markdown→HTML変換
bash scripts/generate_version.sh  # バージョン情報生成（version.js・sw.js の CACHE_NAME）。文書の HTML を作ってから最後に

# マニュアル・紹介ページの画面写真（docs/images/01〜15）を撮り直す
# アプリを起動した状態で、手元の Chrome で実行（CHROME_BIN で指定可）
PUPPETEER_SKIP_DOWNLOAD=1 npm ci   # 初回のみ。ブラウザは手元の Chrome を使う
node tools/take_screenshots.js     # ONLY=03,12 で番号を限定、SMRM_URL で撮影先を変更
bash scripts/build-docs.sh         # 撮った写真を docs-images と manual.html へ反映

# 見た目を変えないはずの直し（CSP など）の前後で、主要な画面の画素を比べる（テスト用コンテナで）
#   前の版は git archive <コミット> local_app | tar -x -C <dir> --strip-components=1 で書き出す
docker compose run --rm --no-deps -v <前の版>:/before:ro -v <出力先>:/out smrm-test \
  node tools/compare_screens.js /before /app/local_app /out   # ONLY=settings,manual で絞れる
```

## CSP

配信の CSP は `script-src 'self'`・`style-src 'self'`（インラインを許さない）。HTML の `style` 属性・`<style>`・JS で組み立てる `style="…"` は使わず、style.css のクラスへ。JS からの `el.style.xxx = …`（CSSOM）は使ってよい。E2E は CSP 違反が1件でも出ると落ちる。

## コーディング規約

- `smrm.calc.js` には純粋関数のみ（DOM操作・IndexedDB操作禁止）
- `script.js` にUI操作・DB操作を集約
- 外部ライブラリ追加禁止（vanilla JSのみ）
- HTML特殊文字は必ず `escapeHtml()` でエスケープ

## コミットメッセージ規約

- 日本語で記述（プレフィックスは英語: `feat:`, `fix:`, `docs:`, `style:`, `refactor:`, `perf:`, `test:`, `chore:`）
- 変更内容を具体的に箇条書きで記述
- 大きな変更は複数コミットに分割

## 環境変数

| 変数 | デフォルト | 用途 |
|------|-----------|------|
| `SMRM_PORT` | `8086` | ブラウザアクセス用ポート |
| `SMRM_APP_IP` | `172.32.0.10` | Docker内部ネットワークIP |
| `E2E_APP_IP` | `172.32.0.10` | E2Eテスト接続先IP |
