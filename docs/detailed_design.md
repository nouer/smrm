# 詳細設計書 — シンプルカルテ管理 (smrm)

## 1. 固定UI要素

### 1.1 スクロールトップボタン

| 項目 | 値 |
|------|-----|
| 要素ID | `scroll-to-top-btn` |
| 位置 | `position: fixed`、左上 |
| 機能 | クリックでページ先頭へスクロール |
| CSS クラス | `scroll-to-top-btn no-print` |
| 重なりの順 | `z-index: 150`。上の枠（`.app-top`: 100）より上、窓（`.overlay`: 200、確認の窓 210、写真の拡大 10000）より下。窓が開いていないときは題名の帯の上に出て、窓が開いている間は窓の暗い幕の下に隠れる。以前の 9999 では、窓を開いても窓の上に重なって見えた（2026-12-08） |

### 1.2 バージョン情報表示

| 項目 | 値 |
|------|-----|
| 要素ID | `app-info-display` |
| 位置 | `position: fixed`、右上 |
| 表示内容 | `version.js` から読み込んだバージョン・ビルド日時 |
| CSS クラス | `app-info-display no-print` |
| 押す操作 | `pointer-events: none`（押せない。下の題名の帯へ通す） |
| 重なりの順 | `z-index: 150`。上の枠（`.app-top`: 100）より上、窓（`.overlay`: 200、確認の窓 210、写真の拡大 10000）より下。窓が開いていないときは題名の帯の上に出て、窓が開いている間は窓の暗い幕の下に隠れる。以前の 9999 では、窓を開いても窓の上に重なって見えた（2026-12-08） |

### 1.3 ヘッダー

| 項目 | 値 |
|------|-----|
| 要素 | `header.app-header` |
| 表示内容 | 「シンプルカルテ管理」 |
| 機能 | クリックで `window.scrollTo(0, 0)` |

### 1.4 更新バナー

| 項目 | 値 |
|------|-----|
| 要素ID | `update-banner` |
| 位置 | ヘッダー直下。ヘッダーと一緒に `.app-top` の中に置き、枠ごと上に固定する（スクロールしてもヘッダーの下に潜らない） |
| 初期状態 | 非表示 |
| 表示条件 | この画面の版（`version.js` の `cacheName`）と、有効な Service Worker の版（`CACHE_NAME`）が違うとき |
| ボタン | 「今すぐ更新」→ 取り込み中・待機中の新しい Service Worker があれば有効になるまで待ち（待機中なら SKIP_WAITING を送る）、リロード |
| トーストとの重なり | トースト（`#toast-container`）は案内と同じ上の枠（`.app-top`）の中、タブの並びの下の帯として出す（6.5）。案内とは流れの中で縦に並ぶので重ならない。以前は案内が出ている間だけトーストを案内の下へずらしていた（`placeToastContainer()`・`ResizeObserver`）が、枠の中の帯にしたので消した。お知らせのトーストは自動では消えず、押すとお知らせを開くだけなので、案内に重なると案内を押したつもりで読み直さなかった（2026-12-07 本番）。直す前の版（8ea18ab 以前）の画面はこの処理を持たないので、未読のお知らせがあると1回目はお知らせが開いてトーストが閉じ、2回目で移る。入力途中のデータを消す強制の読み直しはしない |

---

## 2. IndexedDB CRUD操作一覧

### 2.1 汎用操作関数

| 関数名 | 操作 | 引数 | 戻り値 |
|--------|------|------|--------|
| `openDB()` | DB接続 | なし | `Promise<IDBDatabase>` |
| `addToStore(storeName, record)` | 新規追加 | ストア名, レコード | `Promise<string>` (id) |
| `updateInStore(storeName, record)` | 更新 (put) | ストア名, レコード | `Promise<void>` |
| `getFromStore(storeName, id)` | 1件取得 | ストア名, id | `Promise<object>` |
| `getAllFromStore(storeName)` | 全件取得 | ストア名 | `Promise<object[]>` |
| `deleteFromStore(storeName, id)` | 1件削除 | ストア名, id | `Promise<void>` |
| `clearStore(storeName)` | 全件削除 | ストア名 | `Promise<void>` |
| `getByIndex(storeName, indexName, value)` | インデックス検索 | ストア名, インデックス名, 値 | `Promise<object[]>` |

### 2.2 ドメインヘルパー関数

| 関数名 | 操作 | 対象ストア |
|--------|------|-----------|
| `getAllCustomers()` | 全顧客取得 | `customers` |
| `addCustomer(customer)` | 顧客追加 | `customers` |
| `getRecord(id)` | 施術記録取得 | `treatment_records` |
| `addRecord(record)` | 施術記録追加 | `treatment_records` |
| `getRecordsByCustomer(customerId)` | 顧客別施術記録取得 | `treatment_records` |
| `saveMedia(mediaRecord)` | メディア保存 | `media` |
| `getMediaByParent(parentId)` | 親ID別メディア取得 | `media` |
| `deleteMedia(mediaId)` | メディア削除 | `media` |
| `enqueueMediaDeleteByParent(tx, parentId, parentType)` | 親（種類と id の組）の写真の削除を、渡したトランザクションへ積む | `media` |
| `enqueueRecordDelete(tx, recordId)` | 施術記録とその写真の削除を、渡したトランザクションへ積む | `treatment_records`・`media` |
| `enqueueCustomerDelete(tx, customerId)` | 顧客・その顧客の施術記録・写真の削除を、渡したトランザクションへ積む。顧客の削除と記録の削除はこれを `runWriteTx` の1つのトランザクションで実行し、途中で失敗したら何も消さない | `customers`・`treatment_records`・`media` |

### 2.3 設定操作関数

| 関数名 | 操作 |
|--------|------|
| `loadDisplaySettings()` | 表示設定読み込み（未設定時デフォルト値を返す） |
| `saveDisplaySettings(settings)` | 表示設定保存 |
| `loadImageSettings()` | 画像圧縮設定読み込み |
| `saveImageSettings(settings)` | 画像圧縮設定保存 |
| `loadTreatmentMenus()` | 施術メニュー読み込み |
| `saveTreatmentMenus(menus)` | 施術メニュー保存 |

---

## 3. バリデーション仕様

### 3.1 顧客バリデーション (`validateCustomer`)

| フィールド | ルール | エラーメッセージ |
|-----------|--------|----------------|
| name | 必須、1〜100文字 | 「氏名を入力してください」/「氏名は100文字以内で入力してください」 |
| birthDate | 任意、過去日付、0〜150歳 | 「生年月日の形式が不正です」/「生年月日は過去の日付を入力してください」/「生年月日が有効範囲外です（0〜150歳）」 |
| gender | 任意、male/female/other | 「性別の値が不正です」 |
| nameKana | 任意、ひらがな+長音記号+スペース、100文字以内 | 「ふりがなはひらがなで入力してください」/「ふりがなは100文字以内で入力してください」 |
| phone | 任意、半角数字+ハイフン、7〜15文字 | 「電話番号は半角数字とハイフンで入力してください」/「電話番号は7〜15文字で入力してください」 |

### 3.2 施術記録バリデーション (`validateTreatmentRecord`)

| ルール | エラーメッセージ |
|--------|----------------|
| 主訴/所見/施術内容/施術後メモのいずれか1つ以上が必須 | 「主訴/所見/施術内容/施術後メモのいずれか1つ以上を入力してください」 |
| 各フィールド2000文字以内 | 「{フィールド名}は2000文字以内で入力してください」 |

### 3.3 体調レベルバリデーション (`validateBodyCondition`)

| フィールド | ルール | エラーメッセージ |
|-----------|--------|----------------|
| painLevel | 任意、0〜10の整数 | 「痛みレベルは0〜10の整数で入力してください」 |
| stiffnessLevel | 任意、0〜10の整数 | 「凝りレベルは0〜10の整数で入力してください」 |
| fatigueLevel | 任意、0〜10の整数 | 「疲労レベルは0〜10の整数で入力してください」 |
| areas | 任意、50文字以内の文字列を50個までの配列（`isValidBodyAreas`。取り込みの `BODY_CONDITION_SCHEMA.areas` と同じ関数） | 「気になる部位の形式が不正です」 |

### 3.4 インポートデータバリデーション (`validateImportData(data, options)`)

全件・全項目を検証する。**1件でも不正があればファイル全体を拒否し、何も書き込まない。**
正常なときは、既知の項目だけを新しいオブジェクトへ写した正規化データ（`data`）を返す。
未知の項目と `__proto__`・`constructor`・`prototype` のキーは、この写しで落ちる。

戻り値は `{ valid, errors[], error?, data? }`。`errors` は先頭から最大5件で、
「顧客の2件目（customers[1]）の「id」: …」のように、配列・何件目・項目が分かる文にする。
`error` は `errors` を改行でつないだもの（トーストにそのまま出す）。

`options.existingCustomerIds`・`options.existingRecordIds` には DB に既にある id を渡す（参照の整合に使う）。

**全体の形**

| ルール | エラーメッセージ |
|--------|----------------|
| オブジェクト形式であること | 「JSONオブジェクト形式ではありません」 |
| `appName === 'smrm'` | 「このファイルはsmrm形式ではありません」 |
| `customers` が配列 | 「customersフィールドが不正です」 |
| `treatmentRecords` が配列 | 「treatmentRecordsフィールドが不正です」 |
| `treatmentMenus` が配列・null・undefined | 「treatmentMenusフィールドが不正です」 |
| `media` が配列・null・undefined | 「mediaフィールドが不正です」 |
| 各配列の要素がオブジェクト（null・配列・文字列は不可） | 「…: オブジェクトではありません」 |
| 各配列の中で `id` が重複しない | 「…の「id」: 同じファイルの中で重複しています」 |

**項目の規則**（未指定・null・空文字は「任意」の項目なら通す）

| 種類 | 規則 |
|------|------|
| id（顧客・記録・写真・メニュー・customerId・parentId・treatmentMenuId） | 文字列で `^[A-Za-z0-9_-]{1,64}$`（`generateUUID` の形を含む） |
| 氏名 | 必須の文字列、100文字以内 |
| ふりがな・顧客コード・職業・担当施術者・施術メニュー名 | 文字列、100文字以内 |
| 電話番号 | 文字列、100文字以内（取り込みでは書式を問わない） |
| メール | 文字列、254文字以内 |
| 住所・紹介元・利用動機 | 文字列、1000文字以内 |
| 備考（顧客） | 文字列、10000文字以内 |
| 主訴・所見・施術内容・施術後メモ・体調メモ | 文字列、2000文字以内 |
| 生年月日・初回施術日 | `YYYY-MM-DD` で実在する日付 |
| 施術日時 | 必須。ISO 8601 の日時（`2026-01-02T03:04:05.000Z` など） |
| 登録日時・更新日時 | ISO 8601 の日時 |
| 性別 | `male` / `female` / `other` |
| アレルギー | 配列（100件まで）。要素は100文字以内の文字列か `{ allergen, severity(mild/moderate/severe), note }` |
| 既往歴 | 配列（100件まで）。要素は200文字以内の文字列か `{ condition, note }` |
| 施術時間 | 1〜480の整数 |
| 体調レベル（痛み・凝り・疲労） | 0〜10の整数 |
| 気になる部位 | 50文字以内の文字列の配列（50件まで） |
| 記録の `customerId` | 既存の顧客かファイル内の顧客を指す |
| 写真の `parentType` | `customer` / `treatment_record` |
| 写真の `parentId` | 種別に合う既存またはファイル内の顧客・記録を指す |
| 写真の `dataUrl`・`thumbnail` | 必須。`^data:image/(jpeg\|png\|gif\|webp\|svg+xml);base64,[A-Za-z0-9+/]+={0,2}$` のみ。外部 URL は不可 |
| メニュー | `id` 必須、名前は必須の100文字以内、`defaultDuration` は1〜480の整数、`sortOrder` は整数 |
| 表示設定 `displaySettings.fields` | 区分（customer / treatment）と項目は既知のキーのみ、値は真偽値。それ以外の項目（`tabs` など）は落とす |
| 画像設定 `imageSettings.preset` | `high` / `standard` / `compact` |

`svg+xml` を許すのは、サンプルデータ（`sample_data.json`）の写真が SVG だからである。
写真は `<img>` でしか表示せず、`<img>` で読んだ SVG はスクリプトを実行しない。

**ファイルの大きさ**: `checkImportFileSize(file.size)` で `file.text()` の前に確かめる。上限は50MB（`IMPORT_MAX_FILE_BYTES`）。

### 3.5 施術メニューバリデーション (`validateTreatmentMenu`)

| フィールド | ルール | エラーメッセージ |
|-----------|--------|----------------|
| name | 必須、1〜100文字 | 「メニュー名を入力してください」/「メニュー名は100文字以内で入力してください」 |
| defaultDuration | 任意、1〜480の整数 | 「施術時間は1〜480の整数で入力してください」 |

---

## 4. 計算ロジック（smrm.calc.js）

### 4.1 関数一覧

| 関数名 | 分類 | 引数 | 戻り値 | 説明 |
|--------|------|------|--------|------|
| `calcAge(birthDate)` | 計算 | 生年月日文字列 | 年齢(int) | 誕生日ベースの年齢計算 |
| `validateCustomer(customer)` | バリデーション | 顧客オブジェクト | `{valid, errors[]}` | 顧客情報の入力検証 |
| `validateTreatmentRecord(record)` | バリデーション | 施術記録オブジェクト | `{valid, errors[]}` | 施術記録の入力検証 |
| `validateBodyCondition(condition)` | バリデーション | 体調レベルオブジェクト | `{valid, errors[]}` | 体調レベルの入力検証 |
| `validateImportData(data, options)` | バリデーション | インポートデータ, 既存id | `{valid, errors[], error?, data?}` | インポートデータの全件・全項目検証と正規化 |
| `checkImportFileSize(size)` | バリデーション | バイト数 | エラー文 or null | インポートファイルの上限（50MB） |
| `validateDuration(value)` | バリデーション | 施術時間 | エラー文 or null | 1〜480の整数（新規・編集で共通） |
| `parseDateOnly(str)` | 日付 | "YYYY-MM-DD" | Date or null | ローカル時刻の0時として解釈。実在しない日付は null |
| `isValidDateString(str)` | 日付 | 文字列 | boolean | "YYYY-MM-DD" で実在する日付か |
| `validateTreatmentMenu(menu)` | バリデーション | メニューオブジェクト | `{valid, errors[]}` | 施術メニューの入力検証 |
| `mergeMenusByName(existing, imported)` | マージ | 既存配列, インポート配列 | マージ済み配列 | 名前ベースのメニューマージ |
| `generateUUID()` | ユーティリティ | なし | UUID文字列 | UUID v4 生成 |
| `generateCustomerCode(existingCodes)` | ユーティリティ | 既存コード配列 | コード文字列 | 顧客コード自動生成 |
| `formatDateTime(dateStr)` | フォーマット | 日時文字列/Date | 表示用文字列 | "YYYY/MM/DD HH:MM" 形式 |
| `formatDateTimeLocal(date)` | フォーマット | Dateオブジェクト | input用文字列 | "YYYY-MM-DDTHH:MM" 形式 |
| `formatDate(dateStr)` | フォーマット | 日付文字列/Date | 表示用文字列 | "YYYY/MM/DD" 形式 |
| `escapeHtml(str)` | セキュリティ | 文字列 | エスケープ済み文字列 | HTML特殊文字エスケープ |
| `resolveImagePreset(preset)` | 設定 | プリセット名 | 設定オブジェクト | 画像圧縮パラメータ解決 |

---

## 5. エクスポート/インポート仕様

### 5.1 エクスポートデータ形式

```json
{
  "version": "1.0.0",
  "appName": "smrm",
  "exportedAt": "2024-06-01T10:00:00.000Z",
  "customers": [ ... ],
  "treatmentRecords": [ ... ],
  "media": [ ... ],
  "treatmentMenus": [ ... ],
  "displaySettings": { ... }
}
```

### 5.2 エクスポート処理フロー

1. 全ストアからデータ取得（customers, treatment_records, media, app_settings）。施術記録は顧客起点ではなく全件を出す（顧客のいない記録も漏らさない）
2. JSON オブジェクトを構築
3. `Blob` を生成し `URL.createObjectURL` でダウンロード
4. ファイル名: `smrm_export_YYYYMMDD_HHMMSS.json`

### 5.3 インポート処理フロー

1. `checkImportFileSize(file.size)` で大きさを確かめる（50MBまで）
2. `file.text()` で読み込み、`JSON.parse`
3. DB の顧客・記録の id を添えて `validateImportData()` で全件・全項目を検証する（3.4）。不正があれば、その時点で中止し何も書き込まない
4. 確認ダイアログ
5. 正規化データを、**1つの readwrite トランザクション**（customers・treatment_records・media・app_settings）で書き込む
   - 顧客・施術記録・メディアは、既存と同じ id をスキップして追加する
   - 施術メニューは既存の写しへ `mergeMenusByName()` でマージし、記録にだけ出てくるメニュー名を足す
   - 表示設定・画像設定は、ファイルにあれば置き換える
6. `tx.oncomplete` で成功、`tx.onabort`（または `onerror`）で失敗とする
7. 成功メッセージを表示し、一覧・設定画面を描き直す

**エラー処理**: 検証で不正があれば書き込みを始めない。書き込み中の失敗（重複以外）はトランザクションごと取り消すので、一部だけ取り込まれた状態は残らない。失敗はトーストに「何も取り込んでいません」と添えて表示する。サンプルデータのインポートも同じ経路を通る。

**設計上の前提**: 本アプリのインポートは「マージ」方式（既存データを保持し、新規データのみ追加）であり、「完全復元」方式ではない。完全復元が必要な場合は、先に全データ削除を行ってからインポートする運用を想定している。

---

## 6. 入力フォームUX

### 6.1 顧客切り替え時のリセット

顧客カードクリック時:

1. `selectedCustomerId` / `selectedCustomer` を更新
2. 施術記録入力フォームの全フィールドをクリア
3. 体調レベルスライダーを0にリセット
4. 気になる部位チェックボックスをすべてOFF
5. メディアステージングバッファをクリア
6. 施術記録タブに自動遷移

### 6.2 アレルギー警告

- 選択した顧客にアレルギー情報がある場合、施術記録タブの顧客情報バー直下に警告バーを表示
- 要素ID: `allergy-warning`
- アレルゲン名・重症度を一覧表示

### 6.3 前回施術後メモヒント

- 顧客の最新施術記録の `afterNotes` を取得
- 内容がある場合、施術記録フォーム下部にヒントとして表示
- 要素ID: `prev-after-notes-hint`
- 施術の継続性を保つための参照情報

### 6.4 メニュー選択時のデフォルト時間自動入力

- 施術メニュードロップダウンで選択変更時
- 施術時間フィールドが空の場合のみ、選択メニューの `defaultDuration` を自動入力
- 既に時間が入力されている場合は上書きしない
- `select._menuCache` にメニュー配列をメモリ上に保持し、`refreshMenuDropdowns()` で更新。DOM操作を最小化する

### 6.5 トースト通知

| 項目 | 値 |
|------|-----|
| コンテナ | `#toast-container` |
| 表示関数 | `showMessage(elementId, text, type)` |
| タイプ | `success`, `info`, `error`（ほかに取り込みの進み具合 `progress`・お知らせ `toast-clickable`） |
| 自動消去 | `success`/`info`: 3000ms 後に自動消去、`error`: 手動閉じまで表示 |
| 閉じるボタン | 各トーストに×ボタン付き |
| 位置 | 上に固定した枠（`.app-top`: 題名・更新の案内・エクスポートのお勧め・タブの並び）の中、タブの並びの下の帯（tana と同じ）。出ている間は枠が伸びて中身が下へずれ、題名・案内・エクスポートのお勧め・タブの並びを覆わない。上から重ねる（`position: fixed`）形では、幅 375px で初めて開いたとき、自動で消えないお知らせのトーストが題名とエクスポートのお勧めの文字を覆った（2026-12-08 本番）。タブの並びも枠へ入れたので、画面を送ってもタブは上に残る |
| 重なる窓との関係 | 重なる窓（`.overlay.show`）が開いている間は、`placeToastHost()` が入れ物を、いちばん上の窓（z-index が最大）の見出し（`.overlay-content > h3`）のすぐ下へ移す。窓の中の流れの帯になるので、見出し・入力欄・ボタンを覆わない（見出しが無い窓は中身の先頭）。帯に知らせ（成功以外）を足したとき、窓の中を送っていれば `scrollIntoView({block:'nearest'})` で帯を見える所へ戻す。窓を閉じれば枠の中の帯に戻る。窓の開け閉めは `.overlay` の class を `MutationObserver` で見る（`initToastHost()`）。以前は枠の外へ出して `position: fixed` で窓に重ねていたが、窓の見出しと最初の入力欄を覆った |
| 成功の知らせ | `success` だけは帯に入れず、画面の下（下から16px＋安全域）に `position: fixed` で浮かせる。`pointer-events: none` で押す操作を下へ通し、閉じるボタンは出さない（3秒で消える）。帯に入れると、出るときと消えるときに枠が伸び縮みして中身が上下にずれた。帯は成功以外の知らせがあるときだけ余白を持つ（`:has(> .toast:not(.toast-success))`）。窓が開いている間も同じ |
| 読み上げ | 足すとき（`addToast()`）に役割を付ける。`error` は `role="alert"`、それ以外（成功・お知らせ・進み具合）は `role="status"` と `aria-live="polite"` |
| 重なりの順 | 題名の帯（`.app-header`）は `position: relative; z-index: 1`、更新の案内は `z-index: 2`。同じ枠の後ろの帯（タブの並び）に題名の影が隠れないようにし、案内はこれまでどおり題名の影より上に描く |
| 出し方 | 帯の中に出すので、上からずらして出さず、透明度だけで出し入れする（ずらすと出る途中に上のエクスポートのお勧めへ重なる） |
---

## 7. メディア処理

### 7.1 画像リサイズ (`resizeImage`)

```
入力: File オブジェクト, 最大長辺(px), JPEG品質(0-1)

処理:
1. Image オブジェクトに読み込み
2. 長辺が最大値を超える場合、アスペクト比を維持して縮小
3. Canvas に描画
4. canvas.toDataURL('image/jpeg', quality) で Data URL に変換

出力: JPEG Data URL 文字列
```

### 7.2 サムネイル生成

| パラメータ | 値 |
|-----------|-----|
| 最大長辺 | 200px (`MEDIA_THUMB_SIZE`) |
| JPEG品質 | 0.6 (`MEDIA_THUMB_QUALITY`) |

### 7.3 メディアステージング

写真添付は「ステージング→コミット」の2段階で処理される。

1. **ステージング**: ファイル選択/ドロップ時に `mediaStagingBuffers` にメモリ上で保持
2. **プレビュー**: サムネイルをグリッド表示、個別削除可能
3. **削除予定**: 編集中に保存済み写真の×を押すと、`mediaPendingDeletes` に id を積み、画面から外すだけにする。DB からはまだ消さない。キャンセルして開き直せば元に戻る
4. **コミット**: レコード保存時に、親（顧客・施術記録）の保存・削除予定の削除・追加分の保存を `enqueueMediaChanges()` で**1つのトランザクション**に積む。写真の保存に失敗すれば親の保存も取り消され、失敗を表示する

**枚数の上限**: 1レコード5枚。保存済み（削除予定を除く）とステージ中の合計で判定する（`countAttachedMedia()`）。

**保存の再入防止**: 顧客・施術記録・記録の編集の保存は `runExclusive()` で包み、処理中は同じ保存を受け付けずボタンを無効にする（連打で二重登録しない）。顧客コードが既存と重なる場合は保存しない。

ステージングバッファ:

| キー | 用途 |
|------|------|
| `treatment_record` | 施術記録の新規作成時 |
| `customer` | 顧客登録/編集時 |
| `edit_treatment_record` | 施術記録の編集時 |

各添付エリア（`.media-attach-area`）は `data-staging-key` でどのバッファを使うかを持つ。

### 7.4 ライトボックス

- サムネイルクリックで全画面表示
- ステージング中の画像: `mediaStagingBuffers` から Data URL を取得
- 保存済み画像: IndexedDB `media` ストアから Data URL を取得
- オーバーレイクリックまたは×ボタンで閉じる

---

## 8. PWA更新メカニズム

### 8.1 版の見分け方

`scripts/generate_version.sh` は、同じ値を `sw.js` の `CACHE_NAME` と `version.js` の `APP_INFO.cacheName` に書く。
値は `smrm-v<package.json の版>-<配信ファイルの中身の印>`。印は `tools/check_sw_version.js hash` が、`local_app` の配信ファイルの中身から作る（12桁）。
テスト（`*.test.js`）・`version.js`・`sw.js` の `CACHE_NAME` の行・`NETWORK_ONLY_PATHS`（お知らせ・サンプル。Service Worker を通さないので、変えても端末へ届く）は印に入れない。
中身が変われば印は必ず変わり、変わらなければ同じになる。`scripts/test.sh` のテストより前の段「Service Worker の版」が `tools/check_sw_version.js check` で印と `CACHE_NAME`・`cacheName` が合っているかを確かめ、合わなければ全テストを止める。
以前は印をビルドの時刻（`date +%s`）にしていたため、版の更新を手で走らせ忘れると、配信を変えても `sw.js` が1バイトも変わらず、入れた端末は古い版を出し続けた。
`version.js` の `buildTime`（画面の「Build: 日時」）は従来どおり作った時刻を書く。
画面は、有効な Service Worker に `GET_VERSION` を送って `CACHE_NAME` を聞き（`MessageChannel`。3秒答えなければ分からない扱い）、自分の `cacheName` と違えば「古い版のまま動いている」と判断する（`isPageOutdated()`）。
案内を出すかは、この食い違いだけで決める（`refreshUpdateBanner()`）。

以前は Service Worker の出来事（`updatefound` の後の `activated`、`controllerchange`）が起きたときだけ、しかも開いたときに制御されていた画面でだけ案内を出していた。
そのため、案内を閉じたあとに「更新を確認」を押すと古い版のまま「最新バージョンです」と出し、初めて開いた画面のまま裏で新しい版が入ったときは案内が出なかった。

### 8.2 更新検知フロー

```
1. ページ読み込み時に Service Worker を登録し、すぐに refreshUpdateBanner()（別のタブで移った後に開いた場合）
2. ブラウザが sw.js の変更を検知（開いたとき・タブに戻ったとき〔30秒に1回まで〕・「更新を確認」）
3. 新 Service Worker が install（全アセットを取り込む）→ skipWaiting() → activate（旧キャッシュを削除・clients.claim()）
4. activated・controllerchange のたびに refreshUpdateBanner()
5. 画面の版と有効な Service Worker の版が違えば更新バナーを表示
```

install の1秒後に skipWaiting() をもう一度呼ぶ（`SKIP_WAITING_RETRY_MS`）。Chrome は古い Service Worker を止めてから新しいほうを有効にするが、止めかけた古い SW が画面の読み直しで起こし直されると、古い SW の待ち時間（約30秒）が過ぎるまで新しい SW を有効にしなかった。これまでの版の画面は案内が出た瞬間（installed の直後）に押すと待たずに読み直すので、この形に当たる。installed の後で呼び直すと、Chrome は有効にできるかを確かめ直し、古い SW をすぐ止めさせる（約1秒で有効になる）。install の中の skipWaiting は installed になる前なので、確かめ直しのきっかけにならない。

ただし、呼び直しが効くかは時機しだいである。古い SW が止まりかけ（stopping）の瞬間に読み直しが当たると、Chrome 158 は古い SW を起こし直し、古い SW の待ち時間（idle timeout、約30秒）が過ぎるまで新しい SW を installed のまま止める。これは Chrome の不具合で、Chromium の main では直っているが 158 には入っていない。installed の直後（数ミリ秒）に起こし直された場合は、約1秒後の呼び直しが古い SW を止めさせ、約2秒で有効になる（2026-12-08 に CDP の記録で確かめた）。呼び直しと前後して起こし直された場合は呼び直しが効かないことがあり（tana では skipWaiting の呼び直しが効かなかった）、アプリ側では直せない。呼び直しは害が無いので残している。

| 項目 | 内容 |
|---|---|
| 再現条件 | skipWaiting の後、古い SW が stopping になった瞬間に画面を読み直す。CDP で stopping の瞬間に読み直すと11回中7回再現した。通常の流しでは60回以上起きなかった |
| 利用者への影響 | 「今すぐ更新」を押して数ミリ秒以内に利用者が自分で読み直したとき（これまでの版の画面が案内の出た瞬間に押されたときを含む）だけ。約30秒で自然に新しい版が有効になり、開き直せば新しい版になる。データは消えない |
| 試験 | UPD-OLD-（直近の本番）-reload-at-installed は、CDP の `ServiceWorker.workerVersionUpdated` で古い SW の stopping→starting（起こし直し）を見分ける。起こし直しが無い回と、installed から500ms（`RETRY_RESCUE_BEFORE_MS`）より前に起こし直された回（呼び直しが止めさせる）は `ACTIVATE_DEADLINE_MS`（10秒）、それ以降に起こし直された回（止めかけ当たり）は `ACTIVATE_DEADLINE_STALL_MS`（45秒）で確かめる。どちらの回も、開き直して今の版にそろうこととデータが残ることを確かめる |
| 実測（2026-12-08） | UPD-OLD-（直近の本番）-reload-at-stopping で、CDP で古い SW が stopping になった瞬間に読み直して当てた（画面の CPU を4分の1に絞る）。最初の stopping（installed の0〜1ms後）だけに当てた2回は、起こし直しが installed の6〜8ms後、呼び直しが installed の1000ms後に古い SW をもう一度止めさせ、installed から2006ms・2007ms で有効になった。呼び直しが起こす2回目の stopping（1000ms後）にも当てた1回は、起こし直しが1014ms後になって救う手が無くなり、古い SW の待ち時間が過ぎた31211ms後に止まって、installed から32220ms で有効になった。どの回も開き直すと今の版にそろい、顧客が残った。reload-at-installed（3回）はどれも installed の6〜10ms後の起こし直しで、約2.1秒で有効になった。全テストの中（2回）では、読み直しが起こし直しにならない回もあり（呼び直しで約1.0秒）、当て方を交互にして7回・4回で当たり3回と約32秒の回（32126ms・32174ms）を1回ずつ得た。つまり「当たっても約2秒」と「約32秒」の両方があり、後者は呼び直しの後にもう一度読み直しが当たったときに出る |
| 当たりうる試験 | 新しい SW が待機・有効化の最中に読み直す試験を洗い出した（2026-12-08）。reload-at-installed・reload-at-stopping のほかに当たりうるのは、古い4つの版（40a3ebe・651f973・e87b786・785041d）の、取り込み中に出る案内を押してすぐ読み直す形（UPD-OLD-（コミット）と -offline）で、実際に -offline（40a3ebe）で installed の29ms後の起こし直しを見た（呼び直しで約1秒後に有効）。これらは押して古い版へ戻った後の待ちを2段の期限にした（`pressUntilOn`。起こし直しを見た回は45秒、見なかった回は30秒） |
| 戻し方 | Chrome 側で直った版へテストの Chrome（`Dockerfile.test` の `CHROME_VERSION`）を上げたら、`ACTIVATE_DEADLINE_STALL_MS` を使う分岐を外し、すべての回を `ACTIVATE_DEADLINE_MS` で確かめる |

install で skipWaiting() するのは、これまでの版の画面が「今すぐ更新」で読み直すだけ（SKIP_WAITING を送らない）なので、待機させるとこれまでの版の端末が移れなくなるため。

### 8.3 更新適用フロー

```
1. ユーザーが「今すぐ更新」ボタンをクリック（ボタンは「更新しています...」になり押せなくなる）
2. 取り込み中・待機中の新 Service Worker があれば、activated になるまで待つ（待機中なら SKIP_WAITING を送る。期限60秒）
3. ページをリロード（新しい Service Worker が新しい版のファイルをそろえて返す）
   取り込みに失敗した（redundant）・期限が切れたときはリロードしない。ボタンを戻し、案内の文言を
   「新しいバージョンを取り込めませんでした。通信を確かめて、もう一度押してください」に替える
   （押した場所で読めるよう、トーストではなく案内の文言で知らせる）
```

取り込み中に読み直すと、まだ古い Service Worker が古い版を返し、案内がもう一度出ていた（2回押さないと移れなかった）。

### 8.4 手動更新確認

- 設定タブの「更新を確認」ボタン。確認中はボタンを押せない
- `registration.update()` を呼び、取り込みが始まったら「新しいバージョンを準備しています...」と出して有効になるまで待つ
- 画面が古ければ「新しいバージョンがあります。「今すぐ更新」を押してください」と出して更新バナーを表示、同じなら「最新バージョンです」（3秒後に消す）。通信できない・新しい版の取り込みに失敗した（redundant・期限切れ）ときは「確認に失敗しました」

---

## 9. 顧客詳細表示（読み取り専用オーバーレイ）

### 9.1 オーバーレイ構成

| 項目 | 値 |
|------|-----|
| 要素ID | `customer-detail-overlay` |
| CSSクラス | `overlay` |
| コンテンツ部 | `.overlay-content.overlay-content-wide` (max-width: 700px) |
| タイトル | 「顧客詳細」(`<h3>`) |
| 本文コンテナ | `#customer-detail-body` |

### 9.2 アクセスポイント

| # | トリガー | 要素 | 呼び出し |
|---|---------|------|---------|
| 1 | 顧客カードの「詳細」ボタン | `.btn.btn-sm.btn-secondary` | `openCustomerDetail(customerId)` |
| 2 | 施術記録タブの顧客情報バークリック | `#selected-customer-bar` | `openCustomerDetail(selectedCustomerId)` |
| 3 | 履歴タブの顧客情報バークリック | `#history-customer-bar` | `openCustomerDetail(selectedCustomerId)` |

※ 顧客情報バーのクリックハンドラでは、`<img>` 要素のクリックは除外される。

### 9.3 表示セクション

`openCustomerDetail(customerId)` がIndexedDBから顧客データを取得し、以下の8セクションのHTMLを構築して `#customer-detail-body` に挿入する。

| # | セクション | CSSクラス | 表示項目 |
|---|-----------|----------|---------|
| 1 | 基本情報 | `detail-section` | 顧客コード、氏名、ふりがな、生年月日（年齢自動計算）、性別 |
| 2 | 連絡先 | `detail-section` | 電話番号、メール、住所 |
| 3 | 利用情報 | `detail-section` | 職業、紹介元、利用動機、初回施術日、担当施術者 |
| 4 | 備考 | `detail-section` | 備考テキスト（未入力時は「---」） |
| 5 | アレルギー情報 | `detail-section` | アレルゲン名・重症度バッジ・備考の一覧（未登録時は「登録なし」） |
| 6 | 既往歴 | `detail-section` | 疾患名・備考の一覧（未登録時は「登録なし」） |
| 7 | 写真 | `detail-section` | 登録済みメディアのサムネイル一覧（クリックでライトボックス表示） |
| 8 | メタ情報 | `detail-meta-section` | 登録日、更新日 |

各セクションの表示/非表示は `applyDisplaySettings()` により表示設定に従って制御される。

### 9.4 ヘルパー関数

#### `detailRow(label, value, fieldKey)`

| 項目 | 値 |
|------|-----|
| 役割 | 読み取り専用の行（ラベル＋値）HTMLを生成 |
| 引数 `label` | 表示ラベル文字列 |
| 引数 `value` | 表示値（空の場合は「---」をミュート表示） |
| 引数 `fieldKey` | 任意。`data-field-key` 属性に設定し、表示設定によるフィルタリングに使用 |
| 出力 | `<div class="detail-row">` を含むHTML文字列 |
| セキュリティ | `escapeHtml()` でラベル・値をエスケープ |

### 9.5 操作ボタン

| ボタン | 要素ID | CSSクラス | 動作 |
|-------|--------|----------|------|
| 閉じる | `customer-detail-close` | `btn btn-secondary` | オーバーレイの `.show` クラスを除去して閉じる |
| 編集 | `customer-detail-edit` | `btn btn-primary` | オーバーレイを閉じ、顧客編集モーダル（`openEditCustomerForm`）を開く |
| 背景クリック | (オーバーレイ要素自体) | — | `e.target === el` 判定で即座に閉じる（読み取り専用のため確認不要） |

### 9.6 レスポンシブ対応

| ブレークポイント | 対象 | 変更内容 |
|----------------|------|---------|
| ≤768px | `.overlay-content-wide` | `max-width: 100%` |
| ≤480px | `.overlay-content` | `padding: 16px`、`max-height: 95vh` |
| ≤480px | `.detail-row` | グリッド列: `100px 1fr`（通常時 `120px 1fr`）、gap: `4px` |
| ≤480px | `.detail-meta-section` | `flex-direction: column`、gap: `4px` |
| ≤480px | `.overlay` | `padding: 10px` |

### 9.7 オーバーレイ閉じ動作

#### 読み取り専用オーバーレイ（顧客詳細・施術記録詳細）

背景クリックで即座に閉じる。`e.target === el` で背景判定し、コンテンツ内のクリックでは閉じない。

#### 編集系オーバーレイ（顧客登録/編集・施術記録編集）

背景クリックまたはキャンセルボタンで `closeEditOverlayWithConfirm(overlayId)` を呼び出す。

| 項目 | 値 |
|------|-----|
| 確認ダイアログタイトル | 「確認」 |
| 確認メッセージ | 「編集中の内容が失われます。閉じますか？」 |
| OKボタンテキスト | 「閉じる」 |
| OKボタンクラス | `btn-danger` |
| confirm-overlay z-index | `210`（編集オーバーレイ `z-index: 200` の上に表示） |

#### 確認ダイアログ共通関数

`showConfirm(title, message, okText, okClass)` で表示。各操作で以下のようにカスタマイズされる。

| 操作 | title | message | okText | okClass |
|------|-------|---------|--------|---------|
| 編集キャンセル/背景クリック | 確認 | 編集中の内容が失われます。閉じますか？ | 閉じる | btn-danger |
| 顧客削除 | 顧客の削除 | （顧客名）を削除しますか？… | 実行 | btn-danger |
| 施術記録削除 | 記録の削除 | この施術記録を削除しますか？ | 削除 | btn-danger |
| 全データ削除 | 全データ削除 | 全てのデータを削除します。… | 実行 | btn-danger |
| インポート確認 | データのインポート | データをインポートします。… | インポート | btn-primary |

#### 編集時の体調レベル値復元

`openEditRecord()` で既存値をフォームに復元する際、body condition の各レベル（pain/stiffness/fatigue）は `|| ''` で空文字デフォルトを設定。保存時に `Number()` で数値化。

気になる部位は `#edit-body-areas-grid` のチェックボックスで直す。選択肢は `initEditBodyAreasGrid()` が起動時に新規入力の `#body-areas-grid` から写す（16部位の一覧は index.html の1か所だけ）。開くときは記録の `areas` にある部位にチェックを付け、保存では `collectEditBodyAreas()` がチェックした部位（選択肢の順）に、選択肢に無い元の部位（取り込みで入ったもの）を後ろへ足して返す。保存前に新規保存と同じ `validateBodyCondition()` で検証する。

体調メモは `#edit-condition-notes`（新規入力の `#input-condition-notes` と同じ `maxlength="2000"`）で直す。開くときに記録の `bodyCondition.notes` を入れ、保存では前後の空白を落とし、空なら `null` にして書き戻す。2000文字の上限は `validateBodyCondition()` の `notes` の検査（定数 `BODY_CONDITION_NOTES_MAX_LENGTH`。取り込みの `notes` と同じ値）で、新規保存と編集の両方が通る。欄は `[data-field-key="treatment.bodyCondition"]` の中にあるので、表示設定で体調レベルを隠すと一緒に隠れ、保存では元の `notes` を保つ。欄が無い（旧い HTML がキャッシュに残っている）ときも元の値を保つ。

#### 表示設定で隠れた項目の保存

| 画面 | 隠れているかの判定 | 隠れているときの保存 |
|------|------------------|--------------------|
| 新規入力（`saveRecordInner`） | `#tab-treatment` 内の `[data-field-key="treatment.*"]` に `field-hidden` があるか（`isFieldHiddenIn`） | メニュー・施術時間は null、体調は既定値（0・空配列・null）、写真は追加しない。隠す前に入れた値を記録へ入れない |
| 記録の編集（`saveEditRecordInner`） | `#edit-record-overlay` 内の同じ属性 | メニュー（`treatmentMenuId`・`treatmentMenu`）・施術時間・`bodyCondition` は元の記録の値をそのまま残す。写真は `enqueueMediaChanges` を呼ばず、足し引きしない。隠れた項目は検証もしない |

要素が見つからない（旧い HTML がキャッシュに残っている）ときは隠れていない扱いにする。

`applyDisplaySettings()` は、`data-field-group` を付けたまとまり（新規入力の施術メニューのカード）の中の `data-field-key` がすべて隠れたら、まとまりごと `field-hidden` にする。

#### ボタンレイアウト

アクションボタン（詳細・編集・削除）は右寄せで配置。削除ボタンは誤操作防止のため `margin-left: 8px` で間隔を確保。

| コンテナ | 右寄せ手法 |
|---------|-----------|
| `.record-actions` | `margin-left: auto`（既存） |
| `.timeline-actions` | `justify-content: flex-end` |
| `.customer-card-actions` | `margin-left: auto` |

### 9.8 顧客カードのイニシャル表示

写真が未登録の顧客カードでは、写真サムネイルの代わりに顧客名の先頭1文字（イニシャル）を表示する（要件定義 3.1 もこれに合わせた）。

| 項目 | 値 |
|------|-----|
| 対象 | 顧客カード（`renderCustomerList` 内） |
| 条件 | 顧客に紐づくメディアが存在しない場合 |
| 表示 | 氏名の先頭1文字（氏名が空の場合は「?」） |
| 要素 | `<span class="customer-card-thumb customer-card-initial">` |
| サイズ | 32×32px、円形（`border-radius: 50%`） |
| スタイル | 背景: `var(--primary-light)`（#fef3c7）、文字色: `var(--primary)`（#92400e）、太字 |

---

## 10. 履歴タイムライン仕様

### 10.1 ページネーション

| 項目 | 値 |
|------|-----|
| 1ページあたり件数 | `HISTORY_PAGE_SIZE = 20` |
| 現在ページ管理 | `historyCurrentPage` 変数 |
| 並び順 | `historySortDesc` フラグ（デフォルト: 新着順） |
| 切り替えUI | `#sort-toggle-btn`（並び替えボタン） |

### 10.2 月別グループ化

タイムラインのエントリは `YYYY年M月` の見出しでグループ化される。`renderTimeline()` で `visitedAt` の年月をキーとしてグループ分けし、各グループの先頭にヘッダーを表示。

### 10.3 エントリの展開/折りたたみ

| 操作 | 動作 |
|------|------|
| エントリクリック | `.expanded` クラスのトグル |
| 展開時 | `.timeline-entry-body` が表示される（主訴・施術内容・アクションボタン） |
| 折りたたみ時 | ヘッダー部のみ表示（日時・メニュー名） |

---

## 11. アプリケーション初期化仕様

### 11.1 3フェーズ初期化 (`initApp()`)

```
Phase 0（同期）:
  - DOM要素の取得・イベントハンドラ登録
  - Service Worker 登録
  - 更新バナー・スクロールトップボタンの初期化

Phase 1（並列IDB読取）:
  - Promise.all で以下を並列実行:
    - 表示設定の読み込み（display_settings）
    - 施術メニューの読み込み（treatment_menus）
    - 顧客リストのレンダリング（renderCustomerList）
    - 画像圧縮設定の読み込み（image_settings）
    - エクスポート通知設定の読み込み
    - お知らせ通知の確認

Phase 2（同期処理）:
  - Phase 1 の結果を反映
  - メニュードロップダウンの初期化
  - data-app-ready="true" をセット（E2Eテスト連携用）
  - 初期化完了ログ出力
```

## CSP とスタイルの置き場所

配信の CSP は `style-src 'self'`（`'unsafe-inline'` なし）。HTML の `style` 属性・`<style>` 要素・JS で組み立てる `style="…"` は効かないので使わない。

| 置き場所 | 中身 |
|---------|------|
| `style.css` | アプリの全スタイル。初めは隠しておく要素（`#update-banner`・`#export-reminder-banner`・`#treatment-content`・`#history-content`・`#allergy-warning`・`#prev-after-notes-hint`・`#sample-data-offline-note`・`#import-file`・`.media-file-input`）の `display: none` と、余白の小さな部品（`.mt-8`・`.mt-16`・`.btn-group-end`・`.condition-notes-text`） |
| `docs.css` | `manual.html`・`promotion.html` のスタイル。`scripts/md-to-html.py` が HTML と一緒に書き出す |
| `notify.css` | `notify.html` のスタイル。お知らせと同じく Service Worker はキャッシュしない（`NETWORK_ONLY_PATHS`） |

表示の切り替えは JS から `el.style.display = …`（CSSOM）で行う。CSSOM は CSP に当たらない。初めに CSS で隠している要素を見せるときは、`''` に戻すと CSS の `display: none` に戻ってしまうので `'block'`・`'flex'` を明示する。
