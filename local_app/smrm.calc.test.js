/**
 * smrm.calc.test.js - シンプルカルテ管理 計算ロジックの単体テスト
 */
const {
    calcAge,
    validateCustomer,
    validateTreatmentRecord,
    validateBodyCondition,
    validateImportData,
    validateTreatmentMenu,
    mergeMenusByName,
    generateCustomerCode,
    generateUUID,
    formatDateTime,
    formatDateTimeLocal,
    formatDate,
    escapeHtml,
    resolveImagePreset,
    isValidDateString,
    parseDateOnly,
    validateDuration,
    checkImportFileSize,
    IMPORT_MAX_FILE_BYTES,
    DISPLAY_SETTING_FIELDS
} = require('./smrm.calc');

// ============================================================
// 1.1 年齢計算
// ============================================================
describe('calcAge - 年齢計算', () => {
    beforeAll(() => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-02-28'));
    });

    afterAll(() => {
        jest.useRealTimers();
    });

    test('UT-AGE-001: 誕生日前 (1975-04-15 → 50歳)', () => {
        expect(calcAge('1975-04-15')).toBe(50);
    });

    test('UT-AGE-002: 誕生日当日 (1975-02-28 → 51歳)', () => {
        expect(calcAge('1975-02-28')).toBe(51);
    });

    test('UT-AGE-003: 誕生日翌日 (1975-03-01 → 50歳)', () => {
        expect(calcAge('1975-03-01')).toBe(50);
    });

    test('UT-AGE-004: 0歳児 (2026-01-15 → 0歳)', () => {
        expect(calcAge('2026-01-15')).toBe(0);
    });

    test('UT-AGE-005: 高齢 (1930-01-01 → 96歳)', () => {
        expect(calcAge('1930-01-01')).toBe(96);
    });
});

// ============================================================
// 1.2 顧客コード生成
// ============================================================
describe('generateCustomerCode - 顧客コード生成', () => {
    test('UT-CC-001: 顧客なし（初回） → "C0001"', () => {
        expect(generateCustomerCode([])).toBe('C0001');
    });

    test('UT-CC-002: 既存顧客あり ["C0001","C0002"] → "C0003"', () => {
        expect(generateCustomerCode(['C0001', 'C0002'])).toBe('C0003');
    });

    test('UT-CC-003: 飛び番あり ["C0001","C0003"] → "C0004"（最大値+1）', () => {
        expect(generateCustomerCode(['C0001', 'C0003'])).toBe('C0004');
    });

    test('UT-CC-004: 4桁ゼロ埋め ["C0009"] → "C0010"', () => {
        expect(generateCustomerCode(['C0009'])).toBe('C0010');
    });

    test('UT-CC-005: null入力 → "C0001"', () => {
        expect(generateCustomerCode(null)).toBe('C0001');
    });

    test('UT-CC-006: 不正コード混在 ["C0001","INVALID","C0005"] → "C0006"', () => {
        expect(generateCustomerCode(['C0001', 'INVALID', 'C0005'])).toBe('C0006');
    });

    test('UT-CC-007: 上限超過でエラー ["C9999"]', () => {
        expect(() => generateCustomerCode(['C9999'])).toThrow('顧客コードが上限に達しました');
    });
});

// ============================================================
// 1.3 顧客バリデーション
// ============================================================
describe('validateCustomer - 顧客情報バリデーション', () => {
    test('UT-VAL-001: 正常な入力（氏名のみ）', () => {
        const result = validateCustomer({ name: '田中太郎' });
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
    });

    test('UT-VAL-002: 氏名が空', () => {
        const result = validateCustomer({ name: '' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('氏名を入力してください');
    });

    test('UT-VAL-003: 氏名がスペースのみ', () => {
        const result = validateCustomer({ name: '   ' });
        expect(result.valid).toBe(false);
    });

    test('UT-VAL-004: 氏名が100文字超過', () => {
        const result = validateCustomer({ name: 'あ'.repeat(101) });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('氏名は100文字以内で入力してください');
    });

    test('UT-VAL-005: 生年月日が未来日 (2099-01-01)', () => {
        const result = validateCustomer({ name: '田中太郎', birthDate: '2099-01-01' });
        expect(result.valid).toBe(false);
        expect(result.errors).toEqual(
            expect.arrayContaining([expect.stringContaining('過去の日付')])
        );
    });

    test('UT-VAL-006: 生年月日が空は許可', () => {
        const result = validateCustomer({ name: '田中太郎', birthDate: '' });
        expect(result.valid).toBe(true);
    });

    test('UT-VAL-007: 生年月日がnullは許可', () => {
        const result = validateCustomer({ name: '田中太郎', birthDate: null });
        expect(result.valid).toBe(true);
    });

    test('UT-VAL-008: 性別が空は許可', () => {
        const result = validateCustomer({ name: '田中太郎', gender: '' });
        expect(result.valid).toBe(true);
    });

    test('UT-VAL-009: 性別が不正', () => {
        const result = validateCustomer({ name: '田中太郎', gender: 'invalid' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('性別の値が不正です');
    });

    test('UT-VAL-010: 正常な性別値 (male/female/other)', () => {
        expect(validateCustomer({ name: '田中太郎', gender: 'male' }).valid).toBe(true);
        expect(validateCustomer({ name: '田中太郎', gender: 'female' }).valid).toBe(true);
        expect(validateCustomer({ name: '田中太郎', gender: 'other' }).valid).toBe(true);
    });

    test('UT-VAL-011: ふりがなにカタカナはNG', () => {
        const result = validateCustomer({ name: '田中太郎', nameKana: 'タナカ' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('ふりがなはひらがなで入力してください');
    });

    test('UT-VAL-012: ふりがなにひらがなはOK', () => {
        const result = validateCustomer({ name: '田中太郎', nameKana: 'たなか たろう' });
        expect(result.valid).toBe(true);
    });

    test('UT-VAL-013: 電話番号のフォーマット不正', () => {
        const result = validateCustomer({ name: '田中太郎', phone: 'abc-1234' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('電話番号は半角数字とハイフンで入力してください');
    });

    test('UT-VAL-014: 電話番号が短すぎ', () => {
        const result = validateCustomer({ name: '田中太郎', phone: '123' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('電話番号は7〜15文字で入力してください');
    });

    test('UT-VAL-015: 正常な電話番号', () => {
        const result = validateCustomer({ name: '田中太郎', phone: '090-1234-5678' });
        expect(result.valid).toBe(true);
    });
});

// ============================================================
// 1.4 施術記録バリデーション
// ============================================================
describe('validateTreatmentRecord - 施術記録バリデーション', () => {
    test('UT-TR-001: 主訴のみ入力で有効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: '肩が痛い',
            bodyFindings: '',
            treatmentContent: '',
            afterNotes: ''
        });
        expect(result.valid).toBe(true);
    });

    test('UT-TR-002: 全フィールド空で無効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: '',
            bodyFindings: '',
            treatmentContent: '',
            afterNotes: ''
        });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('主訴/所見/施術内容/施術後メモのいずれか1つ以上を入力してください');
    });

    test('UT-TR-003: スペースのみで無効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: '   ',
            bodyFindings: '',
            treatmentContent: '',
            afterNotes: ''
        });
        expect(result.valid).toBe(false);
    });

    test('UT-TR-004: 施術内容のみ入力で有効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: '',
            bodyFindings: '',
            treatmentContent: '全身もみほぐし60分',
            afterNotes: ''
        });
        expect(result.valid).toBe(true);
    });

    test('UT-TR-005: 2000文字超過で無効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: 'あ'.repeat(2001),
            bodyFindings: '',
            treatmentContent: '',
            afterNotes: ''
        });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('主訴は2000文字以内で入力してください');
    });

    test('UT-TR-006: 2000文字ちょうどは有効', () => {
        const result = validateTreatmentRecord({
            chiefComplaint: 'あ'.repeat(2000),
            bodyFindings: '',
            treatmentContent: '',
            afterNotes: ''
        });
        expect(result.valid).toBe(true);
    });
});

// ============================================================
// 1.5 体調レベルバリデーション
// ============================================================
describe('validateBodyCondition - 体調レベルバリデーション', () => {
    test('UT-BC-001: 正常な入力', () => {
        const result = validateBodyCondition({
            painLevel: 5,
            stiffnessLevel: 3,
            fatigueLevel: 7,
            areas: ['首', '肩'],
            notes: ''
        });
        expect(result.valid).toBe(true);
    });

    test('UT-BC-002: 全てnullで有効', () => {
        const result = validateBodyCondition({
            painLevel: null,
            stiffnessLevel: null,
            fatigueLevel: null
        });
        expect(result.valid).toBe(true);
    });

    test('UT-BC-003: 全て空文字で有効', () => {
        const result = validateBodyCondition({
            painLevel: '',
            stiffnessLevel: '',
            fatigueLevel: ''
        });
        expect(result.valid).toBe(true);
    });

    test('UT-BC-004: 範囲外（負の値）', () => {
        const result = validateBodyCondition({ painLevel: -1, stiffnessLevel: 0, fatigueLevel: 0 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('痛みレベルは0〜10の整数で入力してください');
    });

    test('UT-BC-005: 範囲外（11）', () => {
        const result = validateBodyCondition({ painLevel: 0, stiffnessLevel: 11, fatigueLevel: 0 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('凝りレベルは0〜10の整数で入力してください');
    });

    test('UT-BC-006: 小数は無効', () => {
        const result = validateBodyCondition({ painLevel: 0, stiffnessLevel: 0, fatigueLevel: 5.5 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('疲労レベルは0〜10の整数で入力してください');
    });

    test('UT-BC-007: 境界値（0と10）', () => {
        const result = validateBodyCondition({ painLevel: 0, stiffnessLevel: 10, fatigueLevel: 5 });
        expect(result.valid).toBe(true);
    });

    test('UT-BC-008: areasが配列でない場合', () => {
        const result = validateBodyCondition({ painLevel: 0, areas: 'not-an-array' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('気になる部位の形式が不正です');
    });

    test('UT-BC-009: areasが配列の場合', () => {
        const result = validateBodyCondition({ painLevel: 0, areas: ['首', '腰'] });
        expect(result.valid).toBe(true);
    });

    // 取り込み（validateImportData）と同じ規則: 50文字以内の文字列を50個まで
    test('UT-BC-010: areasに文字列でない要素があれば不正（取り込みと同じ規則）', () => {
        const result = validateBodyCondition({ painLevel: 0, areas: ['首', 1] });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('気になる部位の形式が不正です');
    });

    test('UT-BC-011: areasの要素が51文字なら不正・50文字なら正常', () => {
        expect(validateBodyCondition({ areas: ['あ'.repeat(51)] }).valid).toBe(false);
        expect(validateBodyCondition({ areas: ['あ'.repeat(50)] }).valid).toBe(true);
    });

    test('UT-BC-012: areasが51個なら不正・50個なら正常', () => {
        const many = (n) => Array.from({ length: n }, (_, i) => `部位${i}`);
        expect(validateBodyCondition({ areas: many(51) }).valid).toBe(false);
        expect(validateBodyCondition({ areas: many(50) }).valid).toBe(true);
    });

    test('UT-BC-014: 体調メモは2000文字まで（取り込みと同じ上限）', () => {
        expect(validateBodyCondition({ notes: 'あ'.repeat(2000) }).valid).toBe(true);
        const over = validateBodyCondition({ notes: 'あ'.repeat(2001) });
        expect(over.valid).toBe(false);
        expect(over.errors).toContain('体調メモは2000文字以内で入力してください');
        expect(validateBodyCondition({ notes: null }).valid).toBe(true);
        expect(validateBodyCondition({ notes: '' }).valid).toBe(true);
    });

    test('UT-BC-015: 新規保存・編集で通る体調メモは、取り込みでも通る（規則が揃っている）', () => {
        for (const notes of ['寝不足', 'あ'.repeat(2000), 'あ'.repeat(2001)]) {
            const viaForm = validateBodyCondition({ notes }).valid;
            const viaImport = validateImportData({
                appName: 'smrm', customers: [{ id: 'c1', name: '山田' }],
                treatmentRecords: [{ id: 'r1', customerId: 'c1', visitedAt: '2026-01-02T03:04:05.000Z', bodyCondition: { notes } }]
            }).valid;
            expect(viaForm).toBe(viaImport);
        }
    });

    test('UT-BC-013: 新規保存・編集で通る areas は、取り込みでも通る（規則が揃っている）', () => {
        const cases = [['首'], ['あ'.repeat(50)], Array.from({ length: 50 }, (_, i) => `部位${i}`), ['首', 1], ['あ'.repeat(51)], Array.from({ length: 51 }, () => '首')];
        for (const areas of cases) {
            const viaForm = validateBodyCondition({ areas }).valid;
            const viaImport = validateImportData({
                appName: 'smrm', customers: [{ id: 'c1', name: '山田' }],
                treatmentRecords: [{ id: 'r1', customerId: 'c1', visitedAt: '2026-01-02T03:04:05.000Z', bodyCondition: { areas } }]
            }).valid;
            expect(viaForm).toBe(viaImport);
        }
    });
});

// ============================================================
// 1.6 インポートデータバリデーション
// ============================================================
describe('validateImportData - インポートデータバリデーション', () => {
    test('UT-IMP-001: 正常なインポートデータ', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: [],
            treatmentRecords: []
        });
        expect(result.valid).toBe(true);
    });

    test('UT-IMP-002: appNameが不一致', () => {
        const result = validateImportData({
            appName: 'emr',
            customers: [],
            treatmentRecords: []
        });
        expect(result.valid).toBe(false);
        expect(result.error).toContain('smrm形式ではありません');
    });

    test('UT-IMP-003: null入力', () => {
        const result = validateImportData(null);
        expect(result.valid).toBe(false);
    });

    test('UT-IMP-004: customersが配列でない', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: 'not-array',
            treatmentRecords: []
        });
        expect(result.valid).toBe(false);
        expect(result.error).toContain('customersフィールドが不正');
    });

    test('UT-IMP-005: treatmentRecordsが配列でない', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: [],
            treatmentRecords: 'not-array'
        });
        expect(result.valid).toBe(false);
        expect(result.error).toContain('treatmentRecordsフィールドが不正');
    });

    test('UT-IMP-006: treatmentMenusが配列でない場合エラー', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: [],
            treatmentRecords: [],
            treatmentMenus: 'not-array'
        });
        expect(result.valid).toBe(false);
        expect(result.error).toContain('treatmentMenusフィールドが不正');
    });

    test('UT-IMP-007: treatmentMenusがundefinedは許可', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: [],
            treatmentRecords: []
        });
        expect(result.valid).toBe(true);
    });

    test('UT-IMP-008: treatmentMenusが配列の場合は有効', () => {
        const result = validateImportData({
            appName: 'smrm',
            customers: [],
            treatmentRecords: [],
            treatmentMenus: [{ id: 'uuid', name: 'テスト', sortOrder: 0 }]
        });
        expect(result.valid).toBe(true);
    });
});

// ============================================================
// 1.6b 施術メニューバリデーション
// ============================================================
describe('validateTreatmentMenu - 施術メニューバリデーション', () => {
    test('UT-TM-001: 正常な入力（名前のみ）', () => {
        const result = validateTreatmentMenu({ name: '全身もみほぐし 60分' });
        expect(result.valid).toBe(true);
        expect(result.errors).toHaveLength(0);
    });

    test('UT-TM-002: 正常な入力（名前＋時間）', () => {
        const result = validateTreatmentMenu({ name: '全身もみほぐし', defaultDuration: 60 });
        expect(result.valid).toBe(true);
    });

    test('UT-TM-003: 名前が空', () => {
        const result = validateTreatmentMenu({ name: '' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('メニュー名を入力してください');
    });

    test('UT-TM-004: 名前がスペースのみ', () => {
        const result = validateTreatmentMenu({ name: '   ' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('メニュー名を入力してください');
    });

    test('UT-TM-005: 名前が100文字超過', () => {
        const result = validateTreatmentMenu({ name: 'あ'.repeat(101) });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('メニュー名は100文字以内で入力してください');
    });

    test('UT-TM-006: 名前が100文字ちょうどは有効', () => {
        const result = validateTreatmentMenu({ name: 'あ'.repeat(100) });
        expect(result.valid).toBe(true);
    });

    test('UT-TM-007: 時間が範囲外（0）', () => {
        const result = validateTreatmentMenu({ name: 'テスト', defaultDuration: 0 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('施術時間は1〜480の整数で入力してください');
    });

    test('UT-TM-008: 時間が範囲外（481）', () => {
        const result = validateTreatmentMenu({ name: 'テスト', defaultDuration: 481 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('施術時間は1〜480の整数で入力してください');
    });

    test('UT-TM-009: 時間が小数', () => {
        const result = validateTreatmentMenu({ name: 'テスト', defaultDuration: 30.5 });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('施術時間は1〜480の整数で入力してください');
    });

    test('UT-TM-010: 時間がnullは許可', () => {
        const result = validateTreatmentMenu({ name: 'テスト', defaultDuration: null });
        expect(result.valid).toBe(true);
    });

    test('UT-TM-011: 時間が空文字は許可', () => {
        const result = validateTreatmentMenu({ name: 'テスト', defaultDuration: '' });
        expect(result.valid).toBe(true);
    });

    test('UT-TM-012: 境界値（1と480）', () => {
        expect(validateTreatmentMenu({ name: 'テスト', defaultDuration: 1 }).valid).toBe(true);
        expect(validateTreatmentMenu({ name: 'テスト', defaultDuration: 480 }).valid).toBe(true);
    });
});

// ============================================================
// 1.6c メニューマージ
// ============================================================
describe('mergeMenusByName - メニューマージ', () => {
    test('UT-MENU-ID-001: 改名後に旧バックアップを取り込んでも id が重ならない（codex R1-2）', () => {
        const existing = [{ id: 'm1', name: '改名後', defaultDuration: 60, sortOrder: 0 }];
        const imported = [{ id: 'm1', name: '改名前', defaultDuration: 60, sortOrder: 0 }];
        const result = mergeMenusByName(existing, imported);
        const ids = result.map(m => m.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(result.map(m => m.name).sort()).toEqual(['改名前', '改名後'].sort());
        // マージ結果をそのままエクスポートしても、取り込み直せる
        const backup = { appName: 'smrm', customers: [], treatmentRecords: [], treatmentMenus: result };
        expect(validateImportData(backup).valid).toBe(true);
    });

    test('UT-MENU-ID-002: 取り込むメニュー同士の id が既存の別名と重なっても一意にする', () => {
        const existing = [{ id: 'a', name: 'A', defaultDuration: null, sortOrder: 0 }];
        const imported = [{ id: 'a', name: 'B', defaultDuration: null, sortOrder: 0 }, { id: 'c', name: 'C', defaultDuration: null, sortOrder: 1 }];
        const ids = mergeMenusByName(existing, imported).map(m => m.id);
        expect(new Set(ids).size).toBe(3);
        expect(ids).toContain('c');
    });

    test('UT-MM-001: 重複なしマージ', () => {
        const existing = [
            { id: 'a', name: 'メニューA', defaultDuration: 60, sortOrder: 0 }
        ];
        const imported = [
            { id: 'b', name: 'メニューB', defaultDuration: 90, sortOrder: 0 }
        ];
        const result = mergeMenusByName(existing, imported);
        expect(result).toHaveLength(2);
        expect(result[0].name).toBe('メニューA');
        expect(result[1].name).toBe('メニューB');
    });

    test('UT-MM-002: 名前重複はスキップ', () => {
        const existing = [
            { id: 'a', name: '全身もみほぐし', defaultDuration: 60, sortOrder: 0 }
        ];
        const imported = [
            { id: 'b', name: '全身もみほぐし', defaultDuration: 90, sortOrder: 0 },
            { id: 'c', name: '新メニュー', defaultDuration: 30, sortOrder: 1 }
        ];
        const result = mergeMenusByName(existing, imported);
        expect(result).toHaveLength(2);
        expect(result[0].name).toBe('全身もみほぐし');
        expect(result[0].id).toBe('a');
        expect(result[1].name).toBe('新メニュー');
    });

    test('UT-MM-003: sortOrder連番', () => {
        const existing = [
            { id: 'a', name: 'メニューA', defaultDuration: 60, sortOrder: 0 },
            { id: 'b', name: 'メニューB', defaultDuration: 30, sortOrder: 1 }
        ];
        const imported = [
            { id: 'c', name: 'メニューC', defaultDuration: 90, sortOrder: 0 },
            { id: 'd', name: 'メニューD', defaultDuration: 45, sortOrder: 1 }
        ];
        const result = mergeMenusByName(existing, imported);
        expect(result).toHaveLength(4);
        expect(result[2].sortOrder).toBe(2);
        expect(result[3].sortOrder).toBe(3);
    });

    test('UT-MM-004: 空の既存にマージ', () => {
        const result = mergeMenusByName([], [
            { id: 'a', name: 'メニューA', defaultDuration: 60, sortOrder: 0 }
        ]);
        expect(result).toHaveLength(1);
        expect(result[0].sortOrder).toBe(0);
    });

    test('UT-MM-005: IDなしのインポートにはUUIDが割当', () => {
        const result = mergeMenusByName([], [
            { name: 'メニューA', defaultDuration: 60 }
        ]);
        expect(result).toHaveLength(1);
        expect(result[0].id).toMatch(/^[0-9a-f]{8}-/);
    });

    test('UT-MM-006: 元の配列は変更されない', () => {
        const existing = [{ id: 'a', name: 'A', sortOrder: 0 }];
        const imported = [{ id: 'b', name: 'B', sortOrder: 0 }];
        mergeMenusByName(existing, imported);
        expect(existing).toHaveLength(1);
    });
});

// ============================================================
// 1.7 UUID生成
// ============================================================
describe('generateUUID - UUID生成', () => {
    test('UT-UUID-001: UUID形式に一致', () => {
        const uuid = generateUUID();
        expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });

    test('UT-UUID-002: 2回呼び出しで異なる値', () => {
        const a = generateUUID();
        const b = generateUUID();
        expect(a).not.toBe(b);
    });
});

// ============================================================
// 1.8 フォーマット関数
// ============================================================
describe('formatDateTime - 日時フォーマット', () => {
    test('UT-FMT-001: 正常な日時', () => {
        const result = formatDateTime('2026-02-28T14:30:00');
        expect(result).toBe('2026/02/28 14:30');
    });

    test('UT-FMT-002: 不正な日時', () => {
        expect(formatDateTime('invalid')).toBe('---');
    });
});

describe('formatDateTimeLocal - datetime-local フォーマット', () => {
    test('UT-FMT-003: 正常なDateオブジェクト', () => {
        const result = formatDateTimeLocal(new Date(2026, 1, 28, 14, 30));
        expect(result).toBe('2026-02-28T14:30');
    });
});

describe('formatDate - 日付フォーマット', () => {
    test('UT-FMT-004: 正常な日付', () => {
        expect(formatDate('2026-02-28')).toBe('2026/02/28');
    });

    test('UT-FMT-005: 不正な日付', () => {
        expect(formatDate('invalid')).toBe('---');
    });
});

// ============================================================
// 1.9 HTMLエスケープ
// ============================================================
describe('escapeHtml - HTMLエスケープ', () => {
    test('UT-ESC-001: 特殊文字のエスケープ', () => {
        expect(escapeHtml('<script>alert("XSS")</script>')).toBe(
            '&lt;script&gt;alert(&quot;XSS&quot;)&lt;/script&gt;'
        );
    });

    test('UT-ESC-002: アンパサンドのエスケープ', () => {
        expect(escapeHtml('A & B')).toBe('A &amp; B');
    });

    test('UT-ESC-003: シングルクォートのエスケープ', () => {
        expect(escapeHtml("it's")).toBe("it&#039;s");
    });

    test('UT-ESC-004: 非文字列入力', () => {
        expect(escapeHtml(null)).toBe('');
        expect(escapeHtml(undefined)).toBe('');
        expect(escapeHtml(123)).toBe('');
    });

    test('UT-ESC-005: 通常文字列はそのまま', () => {
        expect(escapeHtml('こんにちは')).toBe('こんにちは');
    });
});

// ============================================================
// 1.10 画像圧縮プリセット
// ============================================================
describe('resolveImagePreset - 画像圧縮プリセット', () => {
    test('UT-IP-001: highプリセット', () => {
        const result = resolveImagePreset('high');
        expect(result).toEqual({ maxLongSide: 2048, jpegQuality: 0.92 });
    });

    test('UT-IP-002: standardプリセット', () => {
        const result = resolveImagePreset('standard');
        expect(result).toEqual({ maxLongSide: 1200, jpegQuality: 0.80 });
    });

    test('UT-IP-003: compactプリセット', () => {
        const result = resolveImagePreset('compact');
        expect(result).toEqual({ maxLongSide: 800, jpegQuality: 0.60 });
    });

    test('UT-IP-004: 未知のプリセットはstandardにフォールバック', () => {
        const result = resolveImagePreset('unknown');
        expect(result).toEqual({ maxLongSide: 1200, jpegQuality: 0.80 });
    });

    test('UT-IP-005: undefinedはstandardにフォールバック', () => {
        const result = resolveImagePreset(undefined);
        expect(result).toEqual({ maxLongSide: 1200, jpegQuality: 0.80 });
    });
});

// ============================================================
// 1.11 インポートの全件検証（2026-12 改修）
// ============================================================
describe('validateImportData - 全件・全項目の検証', () => {
    const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const baseCustomer = (over = {}) => ({
        id: 'c-1', customerCode: 'C0001', name: '山田 花子', nameKana: 'やまだ はなこ',
        birthDate: '1990-05-10', gender: 'female', phone: '090-1234-5678',
        allergies: [{ allergen: '花粉', severity: 'mild', note: null }],
        medicalHistory: [{ condition: '腰痛', note: null }],
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
        ...over
    });
    const baseRecord = (over = {}) => ({
        id: 'r-1', customerId: 'c-1', visitedAt: '2026-01-02T03:04:05.000Z',
        chiefComplaint: '肩こり', treatmentMenuId: 'm-1', treatmentMenu: '全身', duration: 60,
        bodyCondition: { painLevel: 3, stiffnessLevel: null, fatigueLevel: 0, areas: ['首'], notes: '' },
        createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-01-02T03:04:05.000Z',
        ...over
    });
    const baseMedia = (over = {}) => ({
        id: 'p-1', parentId: 'r-1', parentType: 'treatment_record', fileName: 'a.jpg',
        mimeType: 'image/jpeg', dataUrl: IMG, thumbnail: IMG, memo: '',
        createdAt: '2026-01-02T03:04:05.000Z', ...over
    });
    const data = (over = {}) => ({
        appName: 'smrm', version: '1.0.0', exportedAt: '2026-01-03T00:00:00.000Z',
        customers: [baseCustomer()], treatmentRecords: [baseRecord()], media: [baseMedia()],
        treatmentMenus: [{ id: 'm-1', name: '全身', defaultDuration: 60, sortOrder: 0 }],
        displaySettings: { id: 'display_settings', fields: { customer: { kana: false }, treatment: { duration: true } } },
        imageSettings: { id: 'image_settings', preset: 'compact' },
        ...over
    });

    test('UT-IMP-101: 正常な全項目データは有効で、正規化したデータを返す', () => {
        const r = validateImportData(data());
        expect(r.errors).toEqual([]);
        expect(r.valid).toBe(true);
        expect(r.data.customers[0].name).toBe('山田 花子');
        expect(r.data.treatmentRecords[0].duration).toBe(60);
        expect(r.data.media[0].thumbnail).toBe(IMG);
        expect(r.data.displaySettings.fields.customer.kana).toBe(false);
        expect(r.data.imageSettings.preset).toBe('compact');
    });

    test('UT-IMP-102: generateUUID の形の id を受け付ける', () => {
        const id = generateUUID();
        const r = validateImportData(data({
            customers: [baseCustomer({ id })], treatmentRecords: [baseRecord({ customerId: id })]
        }));
        expect(r.valid).toBe(true);
    });

    test.each([
        ['引用符を含む', "x');alert(1);//"],
        ['山括弧を含む', 'c2"><img src=x>'],
        ['空文字', ''],
        ['65文字', 'a'.repeat(65)],
        ['数値', 123],
        ['オブジェクト', { a: 1 }]
    ])('UT-IMP-103: 顧客 id が不正（%s）なら全体を拒否', (_label, id) => {
        const r = validateImportData(data({ customers: [baseCustomer({ id })], treatmentRecords: [], media: [] }));
        expect(r.valid).toBe(false);
        expect(r.error).toMatch(/顧客の1件目（customers\[0\]）.*id/);
    });

    test('UT-IMP-104: 記録・写真・メニューの id も検証する', () => {
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ id: 'r"x' })], media: [] })).valid).toBe(false);
        expect(validateImportData(data({ media: [baseMedia({ id: "m');x('" })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentMenus: [{ id: '<b>', name: 'a' }] })).valid).toBe(false);
    });

    test('UT-IMP-105: 同一ファイル内の id 重複を拒否', () => {
        const r = validateImportData(data({ customers: [baseCustomer(), baseCustomer({ name: '別人' })] }));
        expect(r.valid).toBe(false);
        expect(r.error).toMatch(/customers\[1\].*重複/);
    });

    test('UT-IMP-106: 配列の要素が null・配列・文字列なら拒否', () => {
        expect(validateImportData(data({ customers: [null], treatmentRecords: [], media: [] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [[]], media: [] })).valid).toBe(false);
        expect(validateImportData(data({ media: ['x'] })).valid).toBe(false);
    });

    test('UT-IMP-107: 文字列項目の型と長さを検証する', () => {
        expect(validateImportData(data({ customers: [baseCustomer({ name: 12345 })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ name: 'あ'.repeat(101) })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ name: '' })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ memo: 'あ'.repeat(10001) })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ memo: 'あ'.repeat(10000) })] })).valid).toBe(true);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ chiefComplaint: 12345 })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ afterNotes: 'a'.repeat(2001) })] })).valid).toBe(false);
    });

    test('UT-IMP-108: 未指定・null・空文字の任意項目は通す', () => {
        const r = validateImportData(data({
            customers: [{ id: 'c-1', name: '最小', gender: '', birthDate: '', nameKana: null }]
        }));
        expect(r.errors).toEqual([]);
    });

    test('UT-IMP-109: アレルギー・既往歴は配列で、要素は文字列か決まった形のオブジェクト', () => {
        expect(validateImportData(data({ customers: [baseCustomer({ allergies: '文字列' })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ allergies: [123] })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ allergies: [{ allergen: '卵', severity: 'deadly' }] })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ medicalHistory: { condition: 'x' } })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ allergies: ['卵'], medicalHistory: ['腰痛'] })] })).valid).toBe(true);
    });

    test('UT-IMP-110: 施術時間・体調レベルは範囲内の整数', () => {
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ duration: 9999 })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ duration: -5 })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ duration: 1.5 })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ duration: '<img src=x>' })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ duration: null })] })).valid).toBe(true);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ bodyCondition: { painLevel: 11 } })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ bodyCondition: { areas: '首' } })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ bodyCondition: 'x' })] })).valid).toBe(false);
    });

    test('UT-IMP-111: 日付は YYYY-MM-DD で実在する日付', () => {
        expect(validateImportData(data({ customers: [baseCustomer({ birthDate: 'abc' })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ birthDate: '2026-02-30' })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ firstVisitDate: '2026/01/01' })] })).valid).toBe(false);
        expect(validateImportData(data({ customers: [baseCustomer({ birthDate: '2024-02-29' })] })).valid).toBe(true);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ visitedAt: 'yesterday' })] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentRecords: [baseRecord({ visitedAt: undefined })] })).valid).toBe(false);
    });

    test('UT-IMP-112: 性別・写真の親種別・画像設定は決まった値のみ', () => {
        expect(validateImportData(data({ customers: [baseCustomer({ gender: 'unknown' })] })).valid).toBe(false);
        expect(validateImportData(data({ media: [baseMedia({ parentType: 'x' })] })).valid).toBe(false);
        expect(validateImportData(data({ imageSettings: { preset: '__proto__' } })).valid).toBe(false);
    });

    test('UT-IMP-113: 記録の customerId は既存かファイル内の顧客を指す', () => {
        const orphan = data({ customers: [], media: [], treatmentRecords: [baseRecord({ customerId: 'nobody' })] });
        expect(validateImportData(orphan).valid).toBe(false);
        expect(validateImportData(orphan, { existingCustomerIds: ['nobody'] }).valid).toBe(true);
    });

    test('UT-IMP-114: 写真の親は種別に合った既存かファイル内の id', () => {
        expect(validateImportData(data({ media: [baseMedia({ parentId: 'c-1' })] })).valid).toBe(false);
        expect(validateImportData(data({ media: [baseMedia({ parentType: 'customer', parentId: 'c-1' })] })).valid).toBe(true);
        expect(validateImportData(data({ media: [baseMedia({ parentId: 'old-r' })] }), { existingRecordIds: new Set(['old-r']) }).valid).toBe(true);
    });

    test.each([
        ['外部URL', 'https://example.invalid/track.png'],
        ['属性破り', 'x" onerror="alert(1)'],
        ['javascript', 'javascript:alert(1)'],
        ['html', 'data:text/html;base64,PHNjcmlwdD4='],
        ['base64以外の文字', 'data:image/png;base64,AAA"><script>']
    ])('UT-IMP-115: 写真の dataUrl・thumbnail は画像の data URL のみ（%s を拒否）', (_l, v) => {
        expect(validateImportData(data({ media: [baseMedia({ thumbnail: v })] })).valid).toBe(false);
        expect(validateImportData(data({ media: [baseMedia({ dataUrl: v })] })).valid).toBe(false);
    });

    test('UT-IMP-116: png・gif・webp の data URL は通す', () => {
        for (const t of ['png', 'gif', 'webp']) {
            const v = `data:image/${t};base64,R0lGODlhAQABAAAAACw=`;
            expect(validateImportData(data({ media: [baseMedia({ thumbnail: v, dataUrl: v })] })).valid).toBe(true);
        }
    });

    test('UT-IMP-117: 表示設定は既知のキーと真偽値のみ', () => {
        expect(validateImportData(data({ displaySettings: { fields: { 'customer"]': { code: true } } } })).valid).toBe(false);
        expect(validateImportData(data({ displaySettings: { fields: { customer: { 'code"]': true } } } })).valid).toBe(false);
        expect(validateImportData(data({ displaySettings: { fields: { customer: { code: 'yes' } } } })).valid).toBe(false);
        expect(validateImportData(data({ displaySettings: { fields: 'x' } })).valid).toBe(false);
        // 旧形式（tabs を持ち fields が空）は通し、未使用のキーは落とす
        const r = validateImportData(data({ displaySettings: { id: 'display_settings', tabs: { a: 1 }, fields: {} } }));
        expect(r.valid).toBe(true);
        expect(r.data.displaySettings).toEqual({ id: 'display_settings', fields: {} });
    });

    test('UT-IMP-118: 施術メニューの名前と時間を検証する', () => {
        expect(validateImportData(data({ treatmentMenus: [{ id: 'm-1', name: '' }] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentMenus: [{ id: 'm-1', name: 'a', defaultDuration: '"><img>' }] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentMenus: [{ id: 'm-1', name: 'a', defaultDuration: 481 }] })).valid).toBe(false);
        expect(validateImportData(data({ treatmentMenus: [{ id: 'm-1', name: 'a' }, { id: 'm-1', name: 'b' }] })).valid).toBe(false);
    });

    test('UT-IMP-119: __proto__・constructor・prototype のキーは正規化で落とす', () => {
        const raw = JSON.parse('{"appName":"smrm","customers":[{"id":"c4","name":"proto","__proto__":{"polluted":"yes"},"constructor":{"x":1}}],"treatmentRecords":[],"__proto__":{"polluted":"top"}}');
        const r = validateImportData(raw);
        expect(r.valid).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(r.data.customers[0], '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(r.data.customers[0], 'constructor')).toBe(false);
        expect(({}).polluted).toBeUndefined();
    });

    test('UT-IMP-120: エラーは先頭から最大5件で、配列・件数・項目が分かる', () => {
        const customers = Array.from({ length: 8 }, (_, i) => baseCustomer({ id: `bad id ${i}` }));
        const r = validateImportData(data({ customers, treatmentRecords: [], media: [] }));
        expect(r.valid).toBe(false);
        expect(r.errors).toHaveLength(5);
        expect(r.errors[0]).toBe('顧客の1件目（customers[0]）の「id」: 半角英数字・ハイフン・下線の1〜64文字ではありません');
        expect(r.errors[4]).toContain('customers[4]');
    });

    test('UT-IMP-121: 1件でも不正なら有効なデータを返さない（全体拒否）', () => {
        const r = validateImportData(data({ customers: [baseCustomer(), baseCustomer({ id: 'c-2', name: { a: 1 } })] }));
        expect(r.valid).toBe(false);
        expect(r.data).toBeUndefined();
    });

    test('UT-IMP-122: 未知の項目は落とす', () => {
        const r = validateImportData(data({ customers: [baseCustomer({ evil: '<script>' })] }));
        expect(r.valid).toBe(true);
        expect(r.data.customers[0].evil).toBeUndefined();
    });
});

describe('checkImportFileSize - ファイルの大きさ', () => {
    test('UT-IMP-130: 上限は50MBで、サンプル（約10MB）は通る', () => {
        expect(IMPORT_MAX_FILE_BYTES).toBe(50 * 1024 * 1024);
        expect(checkImportFileSize(10 * 1024 * 1024)).toBeNull();
        expect(checkImportFileSize(IMPORT_MAX_FILE_BYTES)).toBeNull();
        expect(checkImportFileSize(IMPORT_MAX_FILE_BYTES + 1)).toContain('50MB');
    });
});

describe('validateDuration - 施術時間', () => {
    test('UT-DUR-001: 未入力は通す', () => {
        expect(validateDuration('')).toBeNull();
        expect(validateDuration(null)).toBeNull();
    });
    test('UT-DUR-002: 1〜480の整数は通す', () => {
        expect(validateDuration('1')).toBeNull();
        expect(validateDuration(480)).toBeNull();
    });
    test.each(['0', '481', '9999', '-5', '1.5', 'abc'])('UT-DUR-003: %s は拒否', (v) => {
        expect(validateDuration(v)).toBe('施術時間は1〜480の整数で入力してください');
    });
});

describe('日付だけの文字列はローカル日付（TZ に依存しない）', () => {
    // jest の中では process.env.TZ を後から変えても効かないため、TZ を付けた別の node で確かめる
    const runInTZ = (tz, body) => {
        const { spawnSync } = require('child_process');
        const script = `const c = require(${JSON.stringify(require.resolve('./smrm.calc'))});\n` +
            `const out = (() => { ${body} })();\nprocess.stdout.write(JSON.stringify(out));`;
        const r = spawnSync(process.execPath, ['-e', script], {
            env: { ...process.env, TZ: tz }, encoding: 'utf-8', timeout: 20000
        });
        if (r.status !== 0) throw new Error(r.stderr || 'child failed');
        return JSON.parse(r.stdout);
    };

    test('UT-TZ-001: TZ=America/Los_Angeles でも formatDate が前日にならない', () => {
        const out = runInTZ('America/Los_Angeles', `return {
            offset: new Date(2026, 0, 1).getTimezoneOffset(),
            a: c.formatDate('1990-05-10'), b: c.formatDate('2026-02-28') };`);
        expect(out.offset).toBeGreaterThan(0);
        expect(out.a).toBe('1990/05/10');
        expect(out.b).toBe('2026/02/28');
    });

    test('UT-TZ-002: TZ=America/Los_Angeles でも誕生日当日に年齢が上がる', () => {
        const out = runInTZ('America/Los_Angeles', `
            const RealDate = Date;
            const fixed = new RealDate(2026, 1, 28, 9, 0).getTime();
            global.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(fixed); else super(...a); } };
            global.Date.now = () => fixed;
            return { a: c.calcAge('1975-02-28'), b: c.calcAge('1975-03-01') };`);
        expect(out).toEqual({ a: 51, b: 50 });
    });

    test('UT-TZ-003: parseDateOnly はローカルの0時を返し、不正なら null', () => {
        const out = runInTZ('America/Los_Angeles', `
            const d = c.parseDateOnly('1990-05-10');
            return { parts: [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()],
                     bad1: c.parseDateOnly('2026-02-30'), bad2: c.parseDateOnly('abc') };`);
        expect(out.parts).toEqual([1990, 4, 10, 0]);
        expect(out.bad1).toBeNull();
        expect(out.bad2).toBeNull();
    });
});

describe('isValidDateString / validateCustomer の実在日付', () => {
    test('UT-DATE-001: 実在しない日付を拒否', () => {
        expect(isValidDateString('2026-02-28')).toBe(true);
        expect(isValidDateString('2024-02-29')).toBe(true);
        expect(isValidDateString('2025-02-29')).toBe(false);
        expect(isValidDateString('2026-13-01')).toBe(false);
        expect(isValidDateString('2026-1-1')).toBe(false);
        expect(isValidDateString(20260101)).toBe(false);
    });
    test('UT-DATE-002: validateCustomer は実在しない生年月日を形式不正とする', () => {
        const r = validateCustomer({ name: 'a', birthDate: '2001-02-30' });
        expect(r.valid).toBe(false);
        expect(r.errors).toContain('生年月日の形式が不正です');
    });
});

describe('resolveImagePreset - 継承プロパティを返さない', () => {
    test.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])('UT-IP-006: %s は standard', (k) => {
        expect(resolveImagePreset(k)).toEqual({ maxLongSide: 1200, jpegQuality: 0.80 });
    });
});

describe('DISPLAY_SETTING_FIELDS - 表示設定の既知キー', () => {
    test('UT-DS-001: 顧客12項目・施術4項目', () => {
        expect(Object.keys(DISPLAY_SETTING_FIELDS.customer)).toHaveLength(12);
        expect(Object.keys(DISPLAY_SETTING_FIELDS.treatment)).toEqual(['menu', 'duration', 'bodyCondition', 'photo']);
    });
});
