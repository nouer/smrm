# テスト仕様書 — シンプルカルテ管理 (smrm)

## 1. テスト構成

| テスト種別 | ファイル | 環境 | フレームワーク |
|-----------|---------|------|--------------|
| 単体テスト | `smrm.calc.test.js` | jsdom | Jest |
| E2Eテスト | `e2e.test.js` | Docker (node + Puppeteer) | Jest + Puppeteer |
| E2Eテスト（セキュリティ・不具合修正） | `security.e2e.test.js` | Docker (node + Puppeteer)。テストごとに新しいブラウザコンテキスト | Jest + Puppeteer |
| ユースケースE2E | `usecases.e2e.test.js` | Docker (node + Puppeteer) | Jest + Puppeteer |

### 実行コマンド

```bash
# 全部（ユニット＋E2E＋ユースケース）。1段ごとに期限（既定900秒）を掛ける。CI もこれを使う
bash scripts/test.sh

# 単体テストだけ
npx jest --selectProjects unit

# E2Eテスト（Docker内で実行）
docker compose run --rm smrm-test
```

CI は `.github/workflows/test.yml`（push と PR、`timeout-minutes: 20`）。

### 待ち方の決まり

E2E は固定の時間で待たず、条件で待つ。画面の状態（要素・クラス・文言）、トースト、IndexedDB に入った値、ダウンロードの完了イベントを待つ。
画面に待つ手がかりが無い処理には、アプリが描き終わりの印を残す。印は表示には使わない。

| 印 | 進めるところ | 待つテスト |
|----|------------|-----------|
| `body` の `data-tab-switch-seq` | タブの切り替え（施術タブなら直近の記録・前回メモ、履歴タブならタイムラインを描き直した後） | タブを押す操作すべて |
| `body` の `data-customer-select-seq` | 顧客の選択（直近の記録・前回メモを描き、施術タブへの切り替えの描き直しも終えた後） | 顧客を選ぶ操作すべて |
| `#timeline-container` の `data-render-seq` | 履歴のタイムラインを描いた後（失敗の表示でも進める） | 履歴タブ・並び替え |

固定の待ちを残すのは「何も起きないこと」を確かめる3か所だけ（`security.e2e.test.js` の `settleFor`）。
BUG-B3・BUG-B3b は連打した2回目以降が後から書き込まないことを、BUG-B12 は Service Worker が後からキャッシュへ入れないことを確かめる。

`e2e.test.js` と `security.e2e.test.js` の各テストは、使うデータを自分で作る（前のテストのデータに頼らない）。
`usecases.e2e.test.js` は利用の流れを順に追うシナリオなので、テストの順序に意味がある。

---

## 2. 単体テスト仕様

テスト対象: `smrm.calc.js` の全エクスポート関数

### 2.1 年齢計算 (`calcAge`)

基準日: 2026-02-28（`jest.setSystemTime` で固定）

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-AGE-001 | 誕生日前 | `'1975-04-15'` | `50` |
| UT-AGE-002 | 誕生日当日 | `'1975-02-28'` | `51` |
| UT-AGE-003 | 誕生日翌日 | `'1975-03-01'` | `50` |
| UT-AGE-004 | 0歳児 | `'2026-01-15'` | `0` |
| UT-AGE-005 | 高齢 | `'1930-01-01'` | `96` |

### 2.2 顧客コード生成 (`generateCustomerCode`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-CC-001 | 顧客なし（初回） | `[]` | `'C0001'` |
| UT-CC-002 | 既存顧客あり | `['C0001', 'C0002']` | `'C0003'` |
| UT-CC-003 | 飛び番あり | `['C0001', 'C0003']` | `'C0004'` |
| UT-CC-004 | 4桁ゼロ埋め | `['C0009']` | `'C0010'` |
| UT-CC-005 | null入力 | `null` | `'C0001'` |
| UT-CC-006 | 不正コード混在 | `['C0001', 'INVALID', 'C0005']` | `'C0006'` |
| UT-CC-007 | 上限超過でエラー | `['C9999']` | `throw '顧客コードが上限に達しました'` |

### 2.3 顧客バリデーション (`validateCustomer`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-VAL-001 | 正常な入力（氏名のみ） | `{name: '田中太郎'}` | `valid: true, errors.length: 0` |
| UT-VAL-002 | 氏名が空 | `{name: ''}` | `valid: false, errors に '氏名を入力してください'` |
| UT-VAL-003 | 氏名がスペースのみ | `{name: '   '}` | `valid: false` |
| UT-VAL-004 | 氏名が100文字超過 | `{name: 'あ'.repeat(101)}` | `valid: false, errors に '氏名は100文字以内で入力してください'` |
| UT-VAL-005 | 生年月日が未来日 | `{name: '田中太郎', birthDate: '2099-01-01'}` | `valid: false, errors に '過去の日付' 含む` |
| UT-VAL-006 | 生年月日が空は許可 | `{name: '田中太郎', birthDate: ''}` | `valid: true` |
| UT-VAL-007 | 生年月日がnullは許可 | `{name: '田中太郎', birthDate: null}` | `valid: true` |
| UT-VAL-008 | 性別が空は許可 | `{name: '田中太郎', gender: ''}` | `valid: true` |
| UT-VAL-009 | 性別が不正 | `{name: '田中太郎', gender: 'invalid'}` | `valid: false, errors に '性別の値が不正です'` |
| UT-VAL-010 | 正常な性別値 | `gender: 'male'/'female'/'other'` | 各 `valid: true` |
| UT-VAL-011 | ふりがなにカタカナはNG | `{name: '田中太郎', nameKana: 'タナカ'}` | `valid: false, errors に 'ふりがなはひらがなで入力してください'` |
| UT-VAL-012 | ふりがなにひらがなはOK | `{name: '田中太郎', nameKana: 'たなか たろう'}` | `valid: true` |
| UT-VAL-013 | 電話番号のフォーマット不正 | `{name: '田中太郎', phone: 'abc-1234'}` | `valid: false, errors に '半角数字とハイフン'` |
| UT-VAL-014 | 電話番号が短すぎ | `{name: '田中太郎', phone: '123'}` | `valid: false, errors に '7〜15文字'` |
| UT-VAL-015 | 正常な電話番号 | `{name: '田中太郎', phone: '090-1234-5678'}` | `valid: true` |

### 2.4 施術記録バリデーション (`validateTreatmentRecord`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-TR-001 | 主訴のみ入力で有効 | `{chiefComplaint: '肩が痛い', ...空}` | `valid: true` |
| UT-TR-002 | 全フィールド空で無効 | `{全フィールド空}` | `valid: false, errors に 'いずれか1つ以上'` |
| UT-TR-003 | スペースのみで無効 | `{chiefComplaint: '   ', ...空}` | `valid: false` |
| UT-TR-004 | 施術内容のみ入力で有効 | `{treatmentContent: '全身もみほぐし60分', ...空}` | `valid: true` |
| UT-TR-005 | 2000文字超過で無効 | `{chiefComplaint: 'あ'.repeat(2001)}` | `valid: false, errors に '主訴は2000文字以内'` |
| UT-TR-006 | 2000文字ちょうどは有効 | `{chiefComplaint: 'あ'.repeat(2000)}` | `valid: true` |

### 2.5 体調レベルバリデーション (`validateBodyCondition`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-BC-001 | 正常な入力 | `{painLevel: 5, stiffnessLevel: 3, fatigueLevel: 7, areas: ['首', '肩']}` | `valid: true` |
| UT-BC-002 | 全てnullで有効 | `{painLevel: null, stiffnessLevel: null, fatigueLevel: null}` | `valid: true` |
| UT-BC-003 | 全て空文字で有効 | `{painLevel: '', stiffnessLevel: '', fatigueLevel: ''}` | `valid: true` |
| UT-BC-004 | 範囲外（負の値） | `{painLevel: -1, ...}` | `valid: false, errors に '痛みレベルは0〜10の整数'` |
| UT-BC-005 | 範囲外（11） | `{stiffnessLevel: 11, ...}` | `valid: false, errors に '凝りレベルは0〜10の整数'` |
| UT-BC-006 | 小数は無効 | `{fatigueLevel: 5.5, ...}` | `valid: false, errors に '疲労レベルは0〜10の整数'` |
| UT-BC-007 | 境界値（0と10） | `{painLevel: 0, stiffnessLevel: 10, fatigueLevel: 5}` | `valid: true` |
| UT-BC-008 | areasが配列でない | `{painLevel: 0, areas: 'not-an-array'}` | `valid: false, errors に '気になる部位の形式が不正'` |
| UT-BC-009 | areasが配列の場合 | `{painLevel: 0, areas: ['首', '腰']}` | `valid: true` |
| UT-BC-010 | areasに文字列でない要素 | `{painLevel: 0, areas: ['首', 1]}` | `valid: false` |
| UT-BC-011 | areasの要素の長さ | 51文字／50文字 | 51文字は `valid: false`、50文字は `valid: true` |
| UT-BC-012 | areasの個数 | 51個／50個 | 51個は `valid: false`、50個は `valid: true` |
| UT-BC-013 | 取り込みと規則が揃っている | 上の各 areas を `validateImportData` にも通す | 2つの結果が一致する |
| UT-BC-014 | 体調メモの上限 | notes に 2000文字・2001文字・null・空文字 | 2001文字だけ「体調メモは2000文字以内で入力してください」 |
| UT-BC-015 | 体調メモの規則が取り込みと揃っている | 同じ notes を `validateImportData` にも通す | 2つの結果が一致する |

### 2.6 インポートデータバリデーション (`validateImportData`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-IMP-001 | 正常なインポートデータ | `{appName: 'smrm', customers: [], treatmentRecords: []}` | `valid: true` |
| UT-IMP-002 | appNameが不一致 | `{appName: 'emr', ...}` | `valid: false, error に 'smrm形式ではありません'` |
| UT-IMP-003 | null入力 | `null` | `valid: false` |
| UT-IMP-004 | customersが配列でない | `{appName: 'smrm', customers: 'not-array', ...}` | `valid: false, error に 'customersフィールドが不正'` |
| UT-IMP-005 | treatmentRecordsが配列でない | `{..., treatmentRecords: 'not-array'}` | `valid: false, error に 'treatmentRecordsフィールドが不正'` |
| UT-IMP-006 | treatmentMenusが配列でない | `{..., treatmentMenus: 'not-array'}` | `valid: false, error に 'treatmentMenusフィールドが不正'` |
| UT-IMP-007 | treatmentMenusがundefined | `{appName: 'smrm', customers: [], treatmentRecords: []}` | `valid: true` |
| UT-IMP-008 | treatmentMenusが配列 | `{..., treatmentMenus: [{...}]}` | `valid: true` |
| UT-IMP-101 | 全項目そろった正常データ | 顧客・記録・写真・メニュー・表示設定・画像設定 | `valid: true`、正規化した `data` を返す |
| UT-IMP-102 | `generateUUID` の形の id | UUID の顧客と、それを指す記録 | `valid: true` |
| UT-IMP-103 | 顧客 id が不正 | 引用符・山括弧・空文字・65文字・数値・オブジェクト | `valid: false`、`error` に「顧客の1件目（customers[0]）」と「id」 |
| UT-IMP-104 | 記録・写真・メニューの id が不正 | `r"x`・`m');x('`・`<b>` | `valid: false` |
| UT-IMP-105 | 同じファイル内の id 重複 | 同じ id の顧客2件 | `valid: false`、`customers[1]` と「重複」 |
| UT-IMP-106 | 配列の要素がオブジェクトでない | `customers: [null]`・`treatmentRecords: [[]]`・`media: ['x']` | `valid: false` |
| UT-IMP-107 | 文字列項目の型と長さ | 氏名が数値・101文字・空、備考10001文字、主訴が数値、施術後メモ2001文字 | `valid: false`（備考10000文字は `true`） |
| UT-IMP-108 | 任意項目の未指定・null・空文字 | 性別・生年月日が空、ふりがなが null | `valid: true` |
| UT-IMP-109 | アレルギー・既往歴の形 | 文字列・数値の要素・未知の重症度・オブジェクト | `valid: false`（文字列の配列は `true`） |
| UT-IMP-110 | 施術時間・体調レベルの範囲 | 9999・-5・1.5・HTML 文字列、痛み11、部位が文字列、体調が文字列 | `valid: false`（null は `true`） |
| UT-IMP-111 | 日付・日時の形式 | `abc`・`2026-02-30`・`2026/01/01`・施術日時 `yesterday`・施術日時なし | `valid: false`（`2024-02-29` は `true`） |
| UT-IMP-112 | 列挙値 | 性別 `unknown`・親種別 `x`・プリセット `__proto__` | `valid: false` |
| UT-IMP-113 | 記録の customerId の参照 | 既存にもファイルにも無い顧客 | `valid: false`。`existingCustomerIds` に入れれば `true` |
| UT-IMP-114 | 写真の親の参照 | 種別と合わない parentId／既存の記録 id | 合わなければ `false`、既存を渡せば `true` |
| UT-IMP-115 | 写真は画像の data URL のみ | 外部URL・属性破り・`javascript:`・`data:text/html`・base64 以外の文字 | `valid: false` |
| UT-IMP-116 | png・gif・webp の data URL | 各形式 | `valid: true` |
| UT-IMP-117 | 表示設定のキーと値 | 未知の区分 `customer"]`・未知の項目・真偽値でない値・fields が文字列 | `valid: false`。旧形式（`tabs` あり・`fields: {}`）は通し、`tabs` を落とす |
| UT-IMP-118 | 施術メニュー | 名前が空・時間が文字列・481・id 重複 | `valid: false` |
| UT-IMP-119 | プロトタイプのキー | `__proto__`・`constructor` を持つ JSON | `valid: true`、写しにそのキーが無い。`({}).polluted` は undefined |
| UT-IMP-120 | エラーの件数と文 | 不正な id の顧客8件 | `errors` は5件、1件目は「顧客の1件目（customers[0]）の「id」: …」 |
| UT-IMP-121 | 全体拒否 | 正常1件＋不正1件 | `valid: false`、`data` を返さない |
| UT-IMP-122 | 未知の項目 | 顧客に `evil` | `valid: true`、写しに `evil` が無い |
| UT-IMP-130 | ファイルの上限 | 10MB・50MB・50MB＋1バイト | 50MB までは null、超えると「50MB」を含むエラー |

### 2.6b 施術時間 (`validateDuration`)・日付 (`parseDateOnly` / `isValidDateString`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-DUR-001 | 未入力 | `''`・`null` | `null` |
| UT-DUR-002 | 範囲内 | `'1'`・`480` | `null` |
| UT-DUR-003 | 範囲外・整数でない | `0`・`481`・`9999`・`-5`・`1.5`・`abc` | 「施術時間は1〜480の整数で入力してください」 |
| UT-TZ-001 | TZ に依存しない日付表示 | `TZ=America/Los_Angeles` の別プロセスで `formatDate('1990-05-10')` | `'1990/05/10'`（前日にならない） |
| UT-TZ-002 | TZ に依存しない年齢 | 同上、基準日 2026-02-28 9:00（現地）で `calcAge('1975-02-28')` | 51 |
| UT-TZ-003 | `parseDateOnly` | `'1990-05-10'`／`'2026-02-30'`・`'abc'` | 現地の 1990-05-10 0時／`null` |
| UT-DATE-001 | 実在する日付か | `2025-02-29`・`2026-13-01`・`2026-1-1`・数値 | `false`（`2024-02-29` は `true`） |
| UT-DATE-002 | 顧客の生年月日 | `2001-02-30` | 「生年月日の形式が不正です」 |
| UT-DS-001 | 表示設定の既知キー | `DISPLAY_SETTING_FIELDS` | 顧客12項目・施術4項目 |

TZ のテストは、jest の中で `process.env.TZ` を後から変えても効かないため、`TZ` を付けた別の node で動かす。

### 2.7 施術メニューバリデーション (`validateTreatmentMenu`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-TM-001 | 正常な入力（名前のみ） | `{name: '全身もみほぐし 60分'}` | `valid: true, errors.length: 0` |
| UT-TM-002 | 正常な入力（名前＋時間） | `{name: '全身もみほぐし', defaultDuration: 60}` | `valid: true` |
| UT-TM-003 | 名前が空 | `{name: ''}` | `valid: false, errors に 'メニュー名を入力してください'` |
| UT-TM-004 | 名前がスペースのみ | `{name: '   '}` | `valid: false, errors に 'メニュー名を入力してください'` |
| UT-TM-005 | 名前が100文字超過 | `{name: 'あ'.repeat(101)}` | `valid: false, errors に 'メニュー名は100文字以内'` |
| UT-TM-006 | 名前が100文字ちょうど | `{name: 'あ'.repeat(100)}` | `valid: true` |
| UT-TM-007 | 時間が範囲外（0） | `{name: 'テスト', defaultDuration: 0}` | `valid: false, errors に '施術時間は1〜480の整数'` |
| UT-TM-008 | 時間が範囲外（481） | `{name: 'テスト', defaultDuration: 481}` | `valid: false, errors に '施術時間は1〜480の整数'` |
| UT-TM-009 | 時間が小数 | `{name: 'テスト', defaultDuration: 30.5}` | `valid: false, errors に '施術時間は1〜480の整数'` |
| UT-TM-010 | 時間がnullは許可 | `{name: 'テスト', defaultDuration: null}` | `valid: true` |
| UT-TM-011 | 時間が空文字は許可 | `{name: 'テスト', defaultDuration: ''}` | `valid: true` |
| UT-TM-012 | 境界値（1と480） | `defaultDuration: 1 / 480` | 各 `valid: true` |

### 2.8 メニューマージ (`mergeMenusByName`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-MM-001 | 重複なしマージ | 既存:[A], インポート:[B] | `length: 2, [A, B]` |
| UT-MM-002 | 名前重複はスキップ | 既存:[全身もみほぐし], インポート:[全身もみほぐし, 新メニュー] | `length: 2, 既存IDが維持` |
| UT-MM-003 | sortOrder連番 | 既存:[sortOrder:0,1], インポート:[C,D] | `C.sortOrder: 2, D.sortOrder: 3` |
| UT-MM-004 | 空の既存にマージ | 既存:[], インポート:[A] | `length: 1, sortOrder: 0` |
| UT-MM-005 | IDなしにはUUID割当 | インポート:[{name: 'A', id: undefined}] | `id が UUID形式` |
| UT-MM-006 | 元の配列は変更されない | — | `existing.length は変化しない` |
| UT-MENU-ID-001 | 改名後に旧バックアップを取り込む | 既存 `{id:m1,name:改名後}`・取込 `{id:m1,name:改名前}` | 2件とも残り、id は重ならず、結果は validateImportData を通る |
| UT-MENU-ID-002 | 取込メニューの id が既存と重なる | 既存 `a`・取込 `a(名前B)`・`c` | 3件の id がすべて異なり、`c` は保たれる |

### 2.9 UUID生成 (`generateUUID`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-UUID-001 | UUID形式に一致 | — | `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/` |
| UT-UUID-002 | 2回呼び出しで異なる値 | — | `a !== b` |

### 2.10 フォーマット関数

| テストID | テスト名 | 関数 | 入力 | 期待結果 |
|---------|---------|------|------|---------|
| UT-FMT-001 | 正常な日時 | `formatDateTime` | `'2026-02-28T14:30:00'` | `'2026/02/28 14:30'` |
| UT-FMT-002 | 不正な日時 | `formatDateTime` | `'invalid'` | `'---'` |
| UT-FMT-003 | 正常なDateオブジェクト | `formatDateTimeLocal` | `new Date(2026, 1, 28, 14, 30)` | `'2026-02-28T14:30'` |
| UT-FMT-004 | 正常な日付 | `formatDate` | `'2026-02-28'` | `'2026/02/28'` |
| UT-FMT-005 | 不正な日付 | `formatDate` | `'invalid'` | `'---'` |

### 2.11 HTMLエスケープ (`escapeHtml`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-ESC-001 | 特殊文字のエスケープ | `'<script>alert("XSS")</script>'` | `'&lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;'` |
| UT-ESC-002 | アンパサンドのエスケープ | `'A & B'` | `'A &amp; B'` |
| UT-ESC-003 | シングルクォートのエスケープ | `"it's"` | `"it&#039;s"` |
| UT-ESC-004 | 非文字列入力 | `null / undefined / 123` | `''` |
| UT-ESC-005 | 通常文字列はそのまま | `'こんにちは'` | `'こんにちは'` |

### 2.12 画像圧縮プリセット (`resolveImagePreset`)

| テストID | テスト名 | 入力 | 期待結果 |
|---------|---------|------|---------|
| UT-IP-001 | highプリセット | `'high'` | `{maxLongSide: 2048, jpegQuality: 0.92}` |
| UT-IP-002 | standardプリセット | `'standard'` | `{maxLongSide: 1200, jpegQuality: 0.80}` |
| UT-IP-003 | compactプリセット | `'compact'` | `{maxLongSide: 800, jpegQuality: 0.60}` |
| UT-IP-004 | 未知のプリセット | `'unknown'` | `{maxLongSide: 1200, jpegQuality: 0.80}` |
| UT-IP-005 | undefinedはstandardにフォールバック | `undefined` | `{maxLongSide: 1200, jpegQuality: 0.80}` |
| UT-IP-006 | 継承プロパティを返さない | `'__proto__'`・`'constructor'`・`'toString'`・`'hasOwnProperty'` | `{maxLongSide: 1200, jpegQuality: 0.80}` |

---

## 3. E2Eテスト仕様

テスト環境: Docker コンテナ内 Puppeteer 24 ＋ Chrome for Testing 158.0.8127.107（headless。Node 22、版は `Dockerfile.test` で固定）
テスト対象: `http://smrm-app:80` (nginx)

### 3.1 基本表示テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-001 | ページ表示 | ページにアクセス | タイトルに「シンプルカルテ管理」、ヘッダー表示、タブボタン4個 |
| E2E-002 | 初期表示で顧客タブがアクティブ | ページにアクセス | 顧客タブが active、`#tab-customers` が表示 |

### 3.2 顧客管理テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-003 | 顧客を新規登録 | 新規登録ボタン → フォーム入力（テスト太郎＋一意の接尾辞） → 保存 | モーダルが閉じ、顧客リストに登録した名前が表示 |
| E2E-004 | 顧客検索 | 自分で顧客を登録 → その名前で検索 → 存在しない文字列で検索 → クリア | その1件だけ表示 → 該当なしで0件 → 全件に戻る |

### 3.3 施術記録テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-005 | 施術記録を保存 | 自分で顧客を登録 → 選択 → 主訴/施術内容入力 → 保存 | 「施術記録を保存しました」。DB にその顧客の記録が1件、直近の記録に主訴が出る |

### 3.4 履歴タブテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-006 | タイムライン表示 | 自分で顧客と記録1件を作る → 履歴タブ | `#history-content` 表示、タイムラインのエントリが1件で主訴を含む |

### 3.5 エラーチェック

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-007 | 全タブ巡回でエラーなし | 全4タブを順番にクリック | `pageErrors.length === 0` |

### 3.6 バージョン情報テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-008 | バージョン情報表示 | 設定タブへ移動 | `#app-version-info` のテキストが空でない |

### 3.7 UIテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-009 | スクロールトップボタン | — | `#scroll-to-top-btn` が `position: fixed` |
| E2E-010 | ヘッダークリックでページ先頭へ | スクロール → ヘッダークリック | `scrollY === 0` |

### 3.8 エクスポート/インポートテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-011 | エクスポートでダウンロード | 設定タブ → エクスポートボタン | `.json` ファイルがダウンロードされる |
| E2E-012 | エクスポートJSONの構造検証 | ブラウザ内でDB読み取り | `appName: 'smrm'`, `customers` / `treatmentRecords` が配列 |

### 3.9 PWAテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-PWA-001 | manifest.json読み込み | — | `link[rel="manifest"]` の href に `manifest.json` |
| E2E-PWA-002 | Service Worker登録 | ページ読み込み後 `navigator.serviceWorker.ready` を待つ（期限30秒） | 有効な登録ができる |
| E2E-PWA-003 | PWA metaタグ | — | `theme-color: #92400e`, `apple-mobile-web-app-capable: yes` |
| E2E-PWA-004 | 全タブ巡回でpageerrorなし | 全4タブ巡回 | `pageErrors.length === 0` |
| E2E-PWA-005 | 更新バナー初期状態 | — | `#update-banner` が存在し非表示 |
| E2E-PWA-006 | 更新確認ボタン | 設定タブへ移動 | `#check-update-btn` が表示 |

### 3.10 レスポンシブテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-020 | モバイルビューポート (375x667) | ビューポート設定 | ヘッダー・タブナビ表示、タブ4個、タブナビが画面幅内 |
| E2E-021 | タブレットビューポート (768x1024) | ビューポート設定 | ヘッダー・タブナビ表示 |
| E2E-022 | モバイルで顧客登録 | 375x667で新規登録 → フォーム入力 → 保存 | 「モバイル花子」が顧客リストに表示 |

### 3.11 表示設定テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-030 | 表示設定デフォルト状態 | 設定タブへ移動 | 全チェックボックスがチェック済み |

ユースケース（`usecases.e2e.test.js`）の UC5-03 は、体調レベルを隠したあと、施術記録タブと記録の編集画面の `[data-field-key="treatment.bodyCondition"]` が要素として在り、計算後のスタイルが `display: none` で、痛み・気になる部位・体調メモの欄が見えないことを確かめる（要素が無いだけで合格にしない）。

### 3.12 顧客切り替えテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-031 | 顧客切り替えでフォームリセット | 顧客A・Bを登録 → A選択 → 主訴入力 → B選択 | 顧客バーがBになり、主訴フィールドが空にリセット |

### 3.13 アレルギー警告テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-032 | アレルギー警告表示 | アレルギー（スギ花粉）付き顧客を登録 → 選択 | `#allergy-warning` が表示され「スギ花粉」を含む |

### 3.14 前回施術後メモヒントテスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-033 | 前回施術後メモヒント | 顧客A・Bを登録 → Aに施術後メモ付きの記録を保存 → Bを選択 → Aを選び直す | Bではヒント非表示。Aではヒントが表示され、施術後メモを含む |

### 3.14b 描き終わりの印

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-034 | 顧客選択の印の順序 | 施術タブへの切り替えで呼ばれる2回目の直近の記録の描画を止めて顧客を選ぶ → 止めを外す | 止めている間は `data-customer-select-seq` が進まず、外すと進む |

### 3.15 顧客詳細表示テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-040 | 詳細ボタンでオーバーレイ表示 | 顧客登録 → 顧客カードの「詳細」ボタンをクリック | `#customer-detail-overlay` に `.show` クラスが付与される |
| E2E-041 | 顧客詳細に基本情報が表示される | 顧客登録 → 詳細ボタンクリック | `#customer-detail-body` に顧客名・顧客コードが含まれる |
| E2E-042 | 閉じるボタンでオーバーレイが閉じる | 詳細オーバーレイ表示 → 「閉じる」ボタンクリック | `#customer-detail-overlay` から `.show` クラスが除去される |
| E2E-043 | 編集ボタンで編集モーダルが開く | 詳細オーバーレイ表示 → 「編集」ボタンクリック | 詳細オーバーレイが閉じ、顧客編集モーダルが表示される |
| E2E-044 | 施術記録タブの顧客情報バーから詳細表示 | 顧客選択 → 施術記録タブ → 顧客情報バークリック | `#customer-detail-overlay` に `.show` クラスが付与される |
| E2E-045 | 履歴タブの顧客情報バーから詳細表示 | 顧客選択 → 履歴タブ → 顧客情報バークリック | `#customer-detail-overlay` に `.show` クラスが付与される |
| E2E-046 | 写真未登録時にイニシャルが表示される | 写真なしで顧客登録 | 顧客カードに `.customer-card-initial` 要素が存在し、顧客名の先頭1文字が表示される |

### 3.16 オーバーレイ操作テスト

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| E2E-050 | 顧客詳細オーバーレイ背景クリックで閉じる | 顧客詳細表示 → オーバーレイ背景クリック | `#customer-detail-overlay` から `.show` が除去される |
| E2E-051 | 施術記録詳細オーバーレイ背景クリックで閉じる | 施術記録詳細表示 → オーバーレイ背景クリック | `#record-detail-overlay` から `.show` が除去される |
| E2E-052 | 顧客編集キャンセルで確認ダイアログ表示 | 顧客編集フォーム表示 → キャンセルボタン | `#confirm-overlay` に `.show` が付与され、「編集中の内容が失われます」メッセージ表示 |
| E2E-053 | 顧客編集背景クリックで確認ダイアログ表示 | 顧客編集フォーム表示 → オーバーレイ背景クリック | `#confirm-overlay` に `.show` が付与される |
| E2E-054 | 施術記録編集キャンセルで確認ダイアログ表示 | 施術記録編集フォーム表示 → キャンセルボタン | `#confirm-overlay` に `.show` が付与される |
| E2E-055 | 確認ダイアログでキャンセル→編集に戻る | 確認ダイアログ表示 → キャンセルボタン | 確認ダイアログが閉じ、編集オーバーレイは開いたまま |
| E2E-056 | 確認ダイアログでOK→オーバーレイ閉じる | 確認ダイアログ表示 → 「閉じる」ボタン | 確認ダイアログと編集オーバーレイの両方が閉じる |

### 3.17 セキュリティ・不具合修正テスト（`security.e2e.test.js`）

テストごとに新しいブラウザコンテキストを開くので、IndexedDB と Service Worker は空から始まる。本番の HTML のまま動かす。

| テストID | テスト名 | 操作 | 期待結果 |
|---------|---------|------|---------|
| SEC-001 | 悪意ある JSON を拒否 | id・thumbnail・duration に HTML を入れたファイルをインポート | 失敗のトーストに `customers[0]`。DB の4ストアが0件。一覧を開いてもスクリプトが動かない（`__x` が空） |
| SEC-002 | 1件だけ不正なファイル | 正常2件の間に id がオブジェクトの顧客 | 全体を拒否し、正常な2件も書き込まない |
| SEC-003 | 表示設定の不正なキー（dos.json 相当） | `fields` に `customer"]` を持つファイル | 拒否。再読み込みしても起動し、pageerror なし |
| SEC-004 | 既に壊れた表示設定 | 不正なキーの表示設定を DB へ直接入れて再読み込み | 起動し、全データ削除ができる |
| SEC-005 | 正しい形式で HTML を含む文字列 | 氏名・主訴・メニュー名に `<img onerror>` | 文字として表示され、スクリプトは動かない |
| SEC-006 | CSP の下で一通り操作 | 写真の拡大・閉じる、記録の詳細、タイムラインの展開、顧客の詳細 | `onclick` 属性が0個。CSP 違反（`securitypolicyviolation`・コンソール）0件 |
| SEC-007 | 付属ページの CSP | `manual.html`・`promotion.html`・`notify.html` を開く | CSP 違反0件 |
| SEC-010 | 配信のセキュリティヘッダー | nginx から `/`・`/index.html`・`/script.js`・`/style.css`・`/manifest.json` を取得 | CSP ほか4つのヘッダーが `local_app/vercel.json` と同じ値 |
| SEC-011 | テストを配信しない | `/smrm.calc.test.js`・`/e2e.test.js` | 404 |
| BUG-B3 | 顧客の保存の連打 | 保存ボタンを3回続けて押す | 顧客は1件 |
| BUG-B3b | 施術記録の保存の連打 | 保存ボタンを3回続けて押す | 記録は1件 |
| BUG-B3c | 顧客コードの重複 | 既存の `C0001` で新規登録 | 「既に使われています」。件数は増えない |
| BUG-B4 | 新規記録の施術時間 | 9999・-5・60 で保存 | 9999・-5 はエラーで保存しない。60 は保存 |
| BUG-B5 | 写真の上限 | 保存済み3枚の記録を編集し、3枚追加 | 「最大5枚」のエラー。画面も保存後の DB も5枚 |
| BUG-B6 | 写真の削除のキャンセル | 編集で保存済み写真を×→キャンセル→開き直す／×→保存 | キャンセルなら3枚のまま、保存すれば2枚 |
| BUG-B7 | ふりがな検索 | 「すずき」で検索 | 鈴木のカードだけが見える |
| BUG-B8 | 孤立した記録のエクスポート | 顧客のいない記録を DB へ入れてエクスポート | 出力の `treatmentRecords` に含まれる |
| BUG-B10 | 全データ削除後の表示 | 顧客を選んで履歴まで開き、全データ削除 | 顧客名がどこにも残らない。施術・履歴の表示が閉じ、バー・直近の記録・タイムラインが空 |
| BUG-B12 | Service Worker のキャッシュ | Service Worker の制御下で `notify.html?_t=…` を取得 | キャッシュに `notify`・`sample_data`・クエリ付きの URL が無い |
| BUG-R1-1 | 写真は親の種類と id の組で探す | 顧客と別顧客の施術記録に同じ id を付け、記録に写真3枚を付けて取り込み、その顧客を削除 | 顧客の写真は0枚・記録の写真は3枚。削除後も別顧客の記録と写真3枚が残る |
| BUG-R1-3 | 確認の間に親が消えたインポート | 既存顧客を参照する記録を取り込み、確認ダイアログの間にその顧客を消してから確定 | 「インポートに失敗しました」。記録・写真は1件も書き込まれない |
| BUG-F1-menu / duration / bodyCondition / photo | 表示設定で隠した記録の項目 | 項目を1つ隠し、新規入力と記録の編集画面を開く。戻して新規入力を見る | 新規入力・編集画面の該当の欄（体調レベルは痛み・凝り・疲労・気になる部位・体調メモ。編集画面の体調メモも含む）が、要素として在って見えない。主訴の欄は見える。戻すと見える |
| BUG-F1-menu-card | 施術メニューのカード | 施術メニューと施術時間を両方隠す | 見出しだけのカードも見えない |
| BUG-F1-keep | 編集で隠れた項目の保存 | 4項目を隠し、編集画面の隠れた欄の値を書き換えてから主訴だけ変えて保存 | メニュー・施術時間・体調（部位・メモ含む）が元の値のまま。写真3枚のまま |
| BUG-F1-new | 新規入力で隠れた項目の保存 | メニュー・時間・体調・写真を入れてから4項目を隠して保存 | メニュー・時間は null、体調は既定値。写真は保存されない |
| BUG-F2 | 編集画面の気になる部位 | `areas: ['首','腰','古傷']` の記録を編集し、首を外して右肩を付けて保存 | 編集画面の選択肢が新規入力と同じ16。開いたとき首・腰にチェック。保存後は `['右肩','腰','古傷']`、体調の他の値は変わらない。開き直すと右肩・腰にチェック |
| BUG-F2b | 部位のチェックが前の記録から残らない | 部位ありの記録を開いて閉じ、部位なしの記録を開く | 16のチェックがすべて外れている |
| S1-1 | 編集画面の体調メモ | `notes: '寝不足'` の記録を開き、「よく眠れた」に直して保存。開き直して空白だけにして保存 | 欄は体調レベルの区画の中のテキストエリアで、上限は新規入力と同じ2000。開くと「寝不足」。保存後は「よく眠れた」（前後の空白は落ちる）で他の体調の値は変わらない。空白だけなら `null` |
| S1-2 | 編集画面の体調メモの上限 | 編集画面に2001文字を入れて保存。新規入力でも2001文字で保存 | どちらも「体調メモは2000文字以内で入力してください」。編集画面は開いたまま、記録は変わらない。新規の記録は増えない |
| S1-3 | 体調レベルを隠したときの体調メモ | 体調レベルを隠して編集画面を開き、隠れた体調メモと主訴を書き換えて保存。戻して開き直す | 体調メモの欄は見えない。保存後も `notes` は「寝不足」のまま。戻すと欄が見え、「寝不足」が入っている |
| BUG-R2-1 | 改名後の旧バックアップの記録のメニュー参照 | 既存メニュー `{m1,改名後}` に、`{m1,改名前}` とそれを指す記録を取り込む | メニューは2件で id は別。記録は「改名前」のメニューの id を指す |
| BUG-D1 | 顧客の削除 | 顧客の写真1枚・記録1件・記録の写真3枚を持つ顧客を一覧の削除ボタンで消す | 顧客・記録・写真4枚が消え、別の顧客は残る |
| BUG-D2 | 顧客の削除の途中で失敗 | `customers`・`treatment_records`・`media` のどれかの削除を失敗させて顧客を消す | 「削除に失敗しました」。顧客2件・記録1件・写真4枚が残る（1つのトランザクション） |
| BUG-D3 | 施術記録の削除の途中で失敗 | `treatment_records` の削除を失敗させて記録を消す | 「削除に失敗しました」。記録1件・写真3枚が残る（1つのトランザクション） |
| BUG-D4 | 施術記録の削除 | 写真3枚の記録を直近の記録の削除ボタンで消す | 記録と写真3枚が消え、直近の記録から外れる |
