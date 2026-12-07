/**
 * smrm.calc.js - シンプルカルテ管理 計算・ユーティリティロジック（純粋関数）
 * ブラウザ依存なし（DOM操作禁止、IndexedDB禁止）
 */

// ============================================================
// 年齢計算
// ============================================================

/**
 * 生年月日から現在の年齢を計算
 * @param {string} birthDate - "YYYY-MM-DD"形式の生年月日
 * @returns {number} 年齢（整数）
 */
function calcAge(birthDate) {
    const today = new Date();
    const birth = parseDateOnly(birthDate) || new Date(birthDate);
    let age = today.getFullYear() - birth.getFullYear();
    const m = today.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) {
        age -= 1;
    }
    return age;
}

// ============================================================
// バリデーション関数
// ============================================================

/**
 * 顧客情報バリデーション
 * @param {object} customer - 顧客情報
 * @returns {object} { valid, errors[] }
 */
function validateCustomer(customer) {
    const errors = [];

    // name: 必須、1-100文字
    if (!customer.name || typeof customer.name !== 'string' || customer.name.trim().length === 0) {
        errors.push('氏名を入力してください');
    } else if (customer.name.length > 100) {
        errors.push('氏名は100文字以内で入力してください');
    }

    // birthDate: 任意、入力された場合は過去日付、0-150歳
    if (customer.birthDate != null && customer.birthDate !== '') {
        const today = new Date();
        if (!isValidDateString(customer.birthDate)) {
            errors.push('生年月日の形式が不正です');
        } else {
            const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
            if (customer.birthDate > todayStr) {
                errors.push('生年月日は過去の日付を入力してください');
            } else {
                const age = calcAge(customer.birthDate);
                if (age < 0 || age > 150) {
                    errors.push('生年月日が有効範囲外です（0〜150歳）');
                }
            }
        }
    }

    // gender: 任意、入力された場合は "male"/"female"/"other"
    if (customer.gender != null && customer.gender !== '') {
        if (!['male', 'female', 'other'].includes(customer.gender)) {
            errors.push('性別の値が不正です');
        }
    }

    // nameKana: 任意、ひらがな+長音記号+スペースのみ
    if (customer.nameKana != null && customer.nameKana !== '') {
        if (!/^[\u3040-\u309F\u30FC\u3000\s]+$/.test(customer.nameKana)) {
            errors.push('ふりがなはひらがなで入力してください');
        } else if (customer.nameKana.length > 100) {
            errors.push('ふりがなは100文字以内で入力してください');
        }
    }

    // phone: 任意、半角数字+ハイフン
    if (customer.phone != null && customer.phone !== '') {
        if (!/^[\d-]+$/.test(customer.phone)) {
            errors.push('電話番号は半角数字とハイフンで入力してください');
        } else if (customer.phone.length < 7 || customer.phone.length > 15) {
            errors.push('電話番号は7〜15文字で入力してください');
        }
    }

    return { valid: errors.length === 0, errors };
}

/**
 * 施術記録バリデーション
 * @param {object} record - { chiefComplaint, bodyFindings, treatmentContent, afterNotes }
 * @returns {object} { valid, errors[] }
 */
function validateTreatmentRecord(record) {
    const errors = [];
    const fields = ['chiefComplaint', 'bodyFindings', 'treatmentContent', 'afterNotes'];
    const labels = {
        chiefComplaint: '主訴',
        bodyFindings: '所見',
        treatmentContent: '施術内容',
        afterNotes: '施術後メモ'
    };

    // いずれか1つ以上必須
    const hasAny = fields.some(f => record[f] != null && record[f] !== '' && record[f].trim().length > 0);
    if (!hasAny) {
        errors.push('主訴/所見/施術内容/施術後メモのいずれか1つ以上を入力してください');
    }

    // 各最大2000文字
    for (const f of fields) {
        if (record[f] != null && record[f].length > 2000) {
            errors.push(`${labels[f]}は2000文字以内で入力してください`);
        }
    }

    return { valid: errors.length === 0, errors };
}

/** 気になる部位の上限（新規保存・編集・取り込みで共通） */
const BODY_AREAS_MAX_COUNT = 50;
const BODY_AREA_MAX_LENGTH = 50;
/** 体調メモの上限（新規保存・編集・取り込みで共通。入力欄の maxlength も同じ値） */
const BODY_CONDITION_NOTES_MAX_LENGTH = 2000;

/**
 * 気になる部位が、50文字以内の文字列を50個までの配列か
 * @param {*} areas
 * @returns {boolean}
 */
function isValidBodyAreas(areas) {
    return Array.isArray(areas)
        && areas.length <= BODY_AREAS_MAX_COUNT
        && areas.every(a => typeof a === 'string' && a.length <= BODY_AREA_MAX_LENGTH);
}

/**
 * 体調レベルバリデーション
 * @param {object} condition - { painLevel, stiffnessLevel, fatigueLevel, areas, notes }
 * @returns {object} { valid, errors[] }
 */
function validateBodyCondition(condition) {
    const errors = [];

    const levels = [
        { key: 'painLevel', label: '痛みレベル' },
        { key: 'stiffnessLevel', label: '凝りレベル' },
        { key: 'fatigueLevel', label: '疲労レベル' }
    ];

    for (const { key, label } of levels) {
        if (condition[key] != null && condition[key] !== '') {
            const v = Number(condition[key]);
            if (isNaN(v) || v < 0 || v > 10 || !Number.isInteger(v)) {
                errors.push(`${label}は0〜10の整数で入力してください`);
            }
        }
    }

    // areas: 任意。取り込みと同じ規則（isValidBodyAreas）
    if (condition.areas != null && !isValidBodyAreas(condition.areas)) {
        errors.push('気になる部位の形式が不正です');
    }

    // notes: 任意。取り込みと同じ上限
    if (condition.notes != null && String(condition.notes).length > BODY_CONDITION_NOTES_MAX_LENGTH) {
        errors.push(`体調メモは${BODY_CONDITION_NOTES_MAX_LENGTH}文字以内で入力してください`);
    }

    return { valid: errors.length === 0, errors };
}

/**
 * インポートデータバリデーション（全件・全項目）
 * 1件でも不正があればファイル全体を拒否する。正常なら、既知の項目だけを写した正規化データを返す。
 * @param {object} data - JSON.parse したインポートデータ
 * @param {object} [options]
 * @param {Iterable<string>} [options.existingCustomerIds] - DB に既にある顧客ID
 * @param {Iterable<string>} [options.existingRecordIds] - DB に既にある施術記録ID
 * @returns {{ valid: boolean, errors: string[], error?: string, data?: object }}
 */
function validateImportData(data, options) {
    return validateImportDataImpl(data, options || {});
}

/**
 * 施術メニューバリデーション
 * @param {object} menu - { name, defaultDuration }
 * @returns {object} { valid, errors[] }
 */
function validateTreatmentMenu(menu) {
    const errors = [];

    if (!menu.name || typeof menu.name !== 'string' || menu.name.trim().length === 0) {
        errors.push('メニュー名を入力してください');
    } else if (menu.name.length > 100) {
        errors.push('メニュー名は100文字以内で入力してください');
    }

    if (menu.defaultDuration != null && menu.defaultDuration !== '') {
        const d = Number(menu.defaultDuration);
        if (isNaN(d) || !Number.isInteger(d) || d < 1 || d > 480) {
            errors.push('施術時間は1〜480の整数で入力してください');
        }
    }

    return { valid: errors.length === 0, errors };
}

/**
 * メニューを名前ベースでマージ（インポート用）
 * @param {Array} existing - 既存メニュー配列
 * @param {Array} imported - インポートされたメニュー配列
 * @returns {Array} マージ済みメニュー配列
 */
function mergeMenusByName(existing, imported) {
    const result = existing.map(m => ({ ...m }));
    const existingNames = new Set(result.map(m => m.name));
    // 名前が違えば別のメニューとして足すので、id も重ならないようにする（改名後に旧バックアップを取り込むと同じ id が来る）
    const usedIds = new Set(result.map(m => m.id));
    let maxSortOrder = result.length > 0
        ? Math.max(...result.map(m => typeof m.sortOrder === 'number' ? m.sortOrder : -1))
        : -1;

    for (const imp of imported) {
        if (existingNames.has(imp.name)) continue;
        maxSortOrder++;
        const id = imp.id && !usedIds.has(imp.id) ? imp.id : generateUUID();
        usedIds.add(id);
        result.push({
            id,
            name: imp.name,
            defaultDuration: imp.defaultDuration != null ? imp.defaultDuration : null,
            sortOrder: maxSortOrder
        });
        existingNames.add(imp.name);
    }

    return result;
}

// ============================================================
// ユーティリティ
// ============================================================

/**
 * UUID v4 生成
 * @returns {string}
 */
function generateUUID() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
        const r = Math.random() * 16 | 0;
        const v = c === 'x' ? r : (r & 0x3 | 0x8);
        return v.toString(16);
    });
}

/**
 * 顧客コード自動生成
 * @param {string[]} existingCodes - 既存顧客コードの配列
 * @returns {string} 次の顧客コード（"C"+4桁ゼロ埋め）
 */
function generateCustomerCode(existingCodes) {
    if (!existingCodes || existingCodes.length === 0) return 'C0001';
    const numbers = existingCodes
        .filter(code => /^C\d{4}$/.test(code))
        .map(code => parseInt(code.substring(1), 10));
    if (numbers.length === 0) return 'C0001';
    const maxNum = Math.max(...numbers);
    const nextNum = maxNum + 1;
    if (nextNum > 9999) throw new Error('顧客コードが上限に達しました');
    return 'C' + String(nextNum).padStart(4, '0');
}

/**
 * 日時を "YYYY/MM/DD HH:MM" 形式にフォーマット
 * @param {string|Date} dateStr - 日時文字列またはDateオブジェクト
 * @returns {string}
 */
function formatDateTime(dateStr) {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return '---';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 日時を "YYYY-MM-DDTHH:MM" 形式にフォーマット（datetime-local input用）
 * @param {Date} date - Dateオブジェクト
 * @returns {string}
 */
function formatDateTimeLocal(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * 日付を "YYYY/MM/DD" 形式にフォーマット
 * @param {string|Date} dateStr - 日付文字列またはDateオブジェクト
 * @returns {string}
 */
function formatDate(dateStr) {
    const d = parseDateOnly(dateStr) || new Date(dateStr);
    if (isNaN(d.getTime())) return '---';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

// ============================================================
// 日付
// ============================================================

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * "YYYY-MM-DD" を実在する日付として解釈し、ローカル時刻の0時の Date を返す
 * （new Date('YYYY-MM-DD') は UTC と解釈され、西側のタイムゾーンで前日になるため使わない）
 * @param {*} str
 * @returns {Date|null} 形式が違う・実在しない日付なら null
 */
function parseDateOnly(str) {
    if (typeof str !== 'string') return null;
    const m = DATE_ONLY_RE.exec(str);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const date = new Date(y, mo - 1, d);
    date.setFullYear(y); // 0〜99年が1900年代に読み替えられるのを防ぐ
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
}

/**
 * "YYYY-MM-DD" 形式で実在する日付か
 * @param {*} str
 * @returns {boolean}
 */
function isValidDateString(str) {
    return parseDateOnly(str) !== null;
}

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})?$/;

function isValidDateTimeString(str) {
    return typeof str === 'string' && DATETIME_RE.test(str) && !isNaN(Date.parse(str));
}

/**
 * 施術時間の検証（新規・編集で共通）
 * @param {*} value - 入力値（空なら未入力）
 * @returns {string|null} エラー文。問題なければ null
 */
function validateDuration(value) {
    if (value == null || value === '') return null;
    const d = Number(value);
    if (!Number.isInteger(d) || d < 1 || d > 480) {
        return '施術時間は1〜480の整数で入力してください';
    }
    return null;
}

// ============================================================
// 表示設定の既知キー（script.js の既定値もここから作る）
// ============================================================

const DISPLAY_SETTING_FIELDS = Object.freeze({
    customer: Object.freeze({ code: true, kana: true, phone: true, email: true, address: true, occupation: true, firstVisit: true, practitioner: true, memo: true, allergies: true, histories: true, photo: true }),
    treatment: Object.freeze({ menu: true, duration: true, bodyCondition: true, photo: true })
});

// ============================================================
// インポートの検証（全件・全項目）
// ============================================================

/** インポートできるファイルの上限（サンプル約10MBに余裕を持たせた値） */
const IMPORT_MAX_FILE_BYTES = 50 * 1024 * 1024;
const IMPORT_MAX_ERRORS = 5;
const IMPORT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// svg+xml はサンプルデータの写真が使っている。<img> で読む SVG はスクリプトを実行しない
const IMPORT_DATA_URL_RE = /^data:image\/(jpeg|png|gif|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

/**
 * ファイルの大きさを検証する（file.text() の前に呼ぶ）
 * @param {number} size - バイト数
 * @returns {string|null} エラー文。問題なければ null
 */
function checkImportFileSize(size) {
    if (typeof size !== 'number' || !(size <= IMPORT_MAX_FILE_BYTES)) {
        return `ファイルが大きすぎます（上限 ${IMPORT_MAX_FILE_BYTES / 1024 / 1024}MB）`;
    }
    return null;
}

const IMPORT_ARRAY_LABELS = {
    customers: '顧客',
    treatmentRecords: '施術記録',
    media: '写真',
    treatmentMenus: '施術メニュー'
};

function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isUnset(v) {
    return v === undefined || v === null || v === '';
}

const F = {
    id: (required = true) => ({ kind: 'id', required }),
    str: (max, required = false) => ({ kind: 'str', max, required }),
    date: () => ({ kind: 'date' }),
    datetime: (required = false) => ({ kind: 'datetime', required }),
    int: (min, max) => ({ kind: 'int', min, max }),
    oneOf: (values, required = false) => ({ kind: 'enum', values, required }),
    dataUrl: () => ({ kind: 'dataUrl', required: true }),
    custom: (check) => ({ kind: 'custom', check })
};

/**
 * 1つの値を検証する
 * @returns {{ error: string|null, value: * }}
 */
function checkImportValue(value, spec) {
    if (spec.kind === 'custom') return spec.check(value);
    if (isUnset(value)) {
        if (spec.required) return { error: '必須です', value };
        return { error: null, value: value === undefined ? undefined : value };
    }
    switch (spec.kind) {
        case 'id':
            return (typeof value === 'string' && IMPORT_ID_RE.test(value))
                ? { error: null, value }
                : { error: '半角英数字・ハイフン・下線の1〜64文字ではありません', value };
        case 'str':
            if (typeof value !== 'string') return { error: '文字列ではありません', value };
            if (value.length > spec.max) return { error: `${spec.max}文字を超えています`, value };
            return { error: null, value };
        case 'date':
            return isValidDateString(value)
                ? { error: null, value }
                : { error: 'YYYY-MM-DD 形式の実在する日付ではありません', value };
        case 'datetime':
            return isValidDateTimeString(value)
                ? { error: null, value }
                : { error: '日時の形式が不正です', value };
        case 'int':
            return (typeof value === 'number' && Number.isInteger(value) && value >= spec.min && value <= spec.max)
                ? { error: null, value }
                : { error: `${spec.min}〜${spec.max}の整数ではありません`, value };
        case 'enum':
            return spec.values.includes(value)
                ? { error: null, value }
                : { error: `${spec.values.join(' / ')} のいずれでもありません`, value };
        case 'dataUrl':
            return (typeof value === 'string' && IMPORT_DATA_URL_RE.test(value))
                ? { error: null, value }
                : { error: '画像の data URL（jpeg/png/gif/webp/svg+xml の base64）ではありません', value };
        default:
            return { error: '検証できない項目です', value };
    }
}

/**
 * 既知の項目だけを検証して新しいオブジェクトへ写す（__proto__ などの未知のキーは落ちる）
 * @returns {{ errors: Array<{field: string, message: string}>, value: object }}
 */
function normalizeBySchema(obj, schema) {
    const errors = [];
    const value = {};
    for (const field of Object.keys(schema)) {
        const raw = Object.prototype.hasOwnProperty.call(obj, field) ? obj[field] : undefined;
        const r = checkImportValue(raw, schema[field]);
        if (r.error) errors.push({ field, message: r.error });
        else if (r.value !== undefined) value[field] = r.value;
    }
    return { errors, value };
}

function checkTagList(max, itemSchema, primaryKey) {
    return (value) => {
        if (value === undefined || value === null) return { error: null, value: value === null ? [] : undefined };
        if (!Array.isArray(value)) return { error: '配列ではありません', value };
        if (value.length > 100) return { error: '100件を超えています', value };
        const out = [];
        for (let i = 0; i < value.length; i++) {
            const item = value[i];
            if (typeof item === 'string') {
                if (item.length > max) return { error: `${i + 1}件目が${max}文字を超えています`, value };
                out.push(item);
            } else if (isPlainObject(item)) {
                const r = normalizeBySchema(item, itemSchema);
                if (r.errors.length) return { error: `${i + 1}件目の ${r.errors[0].field}: ${r.errors[0].message}`, value };
                if (typeof r.value[primaryKey] !== 'string') return { error: `${i + 1}件目の ${primaryKey}: 必須です`, value };
                out.push(r.value);
            } else {
                return { error: `${i + 1}件目が文字列でもオブジェクトでもありません`, value };
            }
        }
        return { error: null, value: out };
    };
}

const ALLERGY_SCHEMA = {
    allergen: F.str(100),
    severity: F.oneOf(['mild', 'moderate', 'severe']),
    note: F.str(1000)
};

const HISTORY_SCHEMA = {
    condition: F.str(200),
    note: F.str(1000)
};

const BODY_CONDITION_SCHEMA = {
    painLevel: F.int(0, 10),
    stiffnessLevel: F.int(0, 10),
    fatigueLevel: F.int(0, 10),
    areas: F.custom((value) => {
        if (value === undefined || value === null) return { error: null, value: value === null ? [] : undefined };
        if (!isValidBodyAreas(value)) {
            return { error: 'areas が50文字以内の文字列の配列ではありません', value };
        }
        return { error: null, value: value.slice() };
    }),
    notes: F.str(BODY_CONDITION_NOTES_MAX_LENGTH)
};

const CUSTOMER_SCHEMA = {
    id: F.id(),
    customerCode: F.str(100),
    name: F.str(100, true),
    nameKana: F.str(100),
    birthDate: F.date(),
    gender: F.oneOf(['male', 'female', 'other']),
    phone: F.str(100),
    email: F.str(254),
    address: F.str(1000),
    occupation: F.str(100),
    referralSource: F.str(1000),
    visitMotivation: F.str(1000),
    firstVisitDate: F.date(),
    practitioner: F.str(100),
    memo: F.str(10000),
    allergies: F.custom(checkTagList(100, ALLERGY_SCHEMA, 'allergen')),
    medicalHistory: F.custom(checkTagList(200, HISTORY_SCHEMA, 'condition')),
    createdAt: F.datetime(),
    updatedAt: F.datetime()
};

const RECORD_SCHEMA = {
    id: F.id(),
    customerId: F.id(),
    visitedAt: F.datetime(true),
    chiefComplaint: F.str(2000),
    bodyFindings: F.str(2000),
    treatmentContent: F.str(2000),
    afterNotes: F.str(2000),
    treatmentMenuId: F.id(false),
    treatmentMenu: F.str(100),
    duration: F.int(1, 480),
    bodyCondition: F.custom((value) => {
        if (value === undefined || value === null) return { error: null, value: undefined };
        if (!isPlainObject(value)) return { error: 'オブジェクトではありません', value };
        const r = normalizeBySchema(value, BODY_CONDITION_SCHEMA);
        if (r.errors.length) return { error: `${r.errors[0].field}: ${r.errors[0].message}`, value };
        return { error: null, value: r.value };
    }),
    createdAt: F.datetime(),
    updatedAt: F.datetime()
};

const MEDIA_SCHEMA = {
    id: F.id(),
    parentId: F.id(),
    parentType: F.oneOf(['customer', 'treatment_record'], true),
    fileName: F.str(255),
    mimeType: F.str(100),
    dataUrl: F.dataUrl(),
    thumbnail: F.dataUrl(),
    memo: F.str(2000),
    createdAt: F.datetime()
};

const MENU_SCHEMA = {
    id: F.id(),
    name: F.str(100, true),
    defaultDuration: F.int(1, 480),
    sortOrder: F.int(-1000000, 1000000)
};

function normalizeDisplaySettings(value) {
    if (value === undefined || value === null) return { error: null, value: undefined };
    if (!isPlainObject(value)) return { error: 'オブジェクトではありません', value };
    const fields = {};
    if (value.fields !== undefined) {
        if (!isPlainObject(value.fields)) return { error: 'fields がオブジェクトではありません', value };
        for (const section of Object.keys(value.fields)) {
            if (!Object.prototype.hasOwnProperty.call(DISPLAY_SETTING_FIELDS, section)) {
                return { error: `fields に未知の区分「${section}」があります`, value };
            }
            const src = value.fields[section];
            if (!isPlainObject(src)) return { error: `fields.${section} がオブジェクトではありません`, value };
            fields[section] = {};
            for (const key of Object.keys(src)) {
                if (!Object.prototype.hasOwnProperty.call(DISPLAY_SETTING_FIELDS[section], key)) {
                    return { error: `fields.${section} に未知の項目「${key}」があります`, value };
                }
                if (typeof src[key] !== 'boolean') return { error: `fields.${section}.${key} が真偽値ではありません`, value };
                fields[section][key] = src[key];
            }
        }
    }
    return { error: null, value: { id: 'display_settings', fields } };
}

function normalizeImageSettings(value) {
    if (value === undefined || value === null) return { error: null, value: undefined };
    if (!isPlainObject(value)) return { error: 'オブジェクトではありません', value };
    const r = checkImportValue(value.preset, F.oneOf(['high', 'standard', 'compact'], true));
    if (r.error) return { error: `preset: ${r.error}`, value };
    return { error: null, value: { id: 'image_settings', preset: value.preset } };
}

function validateImportDataImpl(data, options) {
    const fail = (errors) => ({ valid: false, errors, error: errors.join('\n') });

    if (!isPlainObject(data)) return fail(['JSONオブジェクト形式ではありません']);
    if (data.appName !== 'smrm') return fail(['このファイルはsmrm形式ではありません']);
    if (!Array.isArray(data.customers)) return fail(['customersフィールドが不正です']);
    if (!Array.isArray(data.treatmentRecords)) return fail(['treatmentRecordsフィールドが不正です']);
    if (data.treatmentMenus !== undefined && data.treatmentMenus !== null && !Array.isArray(data.treatmentMenus)) {
        return fail(['treatmentMenusフィールドが不正です']);
    }
    if (data.media !== undefined && data.media !== null && !Array.isArray(data.media)) {
        return fail(['mediaフィールドが不正です']);
    }

    const errors = [];
    const full = () => errors.length >= IMPORT_MAX_ERRORS;
    const push = (msg) => { if (!full()) errors.push(msg); };

    for (const [field, spec] of [['version', F.str(100)], ['exportedAt', F.str(100)]]) {
        const r = checkImportValue(data[field], spec);
        if (r.error) push(`${field}: ${r.error}`);
    }

    const normalizeArray = (key, schema, extraCheck) => {
        const src = Array.isArray(data[key]) ? data[key] : [];
        const out = [];
        const seen = new Set();
        for (let i = 0; i < src.length && !full(); i++) {
            const where = `${IMPORT_ARRAY_LABELS[key]}の${i + 1}件目（${key}[${i}]）`;
            const item = src[i];
            if (!isPlainObject(item)) {
                push(`${where}: オブジェクトではありません`);
                continue;
            }
            const r = normalizeBySchema(item, schema);
            for (const e of r.errors) push(`${where}の「${e.field}」: ${e.message}`);
            if (r.errors.length) continue;
            if (seen.has(r.value.id)) {
                push(`${where}の「id」: 同じファイルの中で重複しています`);
                continue;
            }
            seen.add(r.value.id);
            if (extraCheck) {
                const msg = extraCheck(r.value);
                if (msg) { push(`${where}の${msg}`); continue; }
            }
            out.push(r.value);
        }
        return { out, ids: seen };
    };

    const customers = normalizeArray('customers', CUSTOMER_SCHEMA);
    const customerIds = new Set([...(options.existingCustomerIds || []), ...customers.ids]);
    const records = normalizeArray('treatmentRecords', RECORD_SCHEMA, (r) =>
        customerIds.has(r.customerId) ? null : '「customerId」: 既存にもファイル内にも無い顧客を指しています');
    const recordIds = new Set([...(options.existingRecordIds || []), ...records.ids]);
    const media = normalizeArray('media', MEDIA_SCHEMA, (m) => {
        const parents = m.parentType === 'customer' ? customerIds : recordIds;
        return parents.has(m.parentId) ? null : '「parentId」: 種別に合う既存またはファイル内の親がありません';
    });
    const menus = normalizeArray('treatmentMenus', MENU_SCHEMA);

    const ds = normalizeDisplaySettings(data.displaySettings);
    if (ds.error) push(`displaySettings: ${ds.error}`);
    const is = normalizeImageSettings(data.imageSettings);
    if (is.error) push(`imageSettings: ${is.error}`);

    if (errors.length) return fail(errors);

    const normalized = {
        appName: 'smrm',
        customers: customers.out,
        treatmentRecords: records.out,
        media: media.out
    };
    if (typeof data.version === 'string') normalized.version = data.version;
    if (typeof data.exportedAt === 'string') normalized.exportedAt = data.exportedAt;
    if (Array.isArray(data.treatmentMenus)) normalized.treatmentMenus = menus.out;
    if (ds.value) normalized.displaySettings = ds.value;
    if (is.value) normalized.imageSettings = is.value;
    return { valid: true, errors: [], data: normalized };
}

/**
 * HTML特殊文字エスケープ
 * @param {string} str - エスケープ対象文字列
 * @returns {string} エスケープ済み文字列
 */
function escapeHtml(str) {
    if (typeof str !== 'string') return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * 画像圧縮プリセットを解決
 * @param {string} preset - "high" | "standard" | "compact"
 * @returns {{ maxLongSide: number, jpegQuality: number }}
 */
function resolveImagePreset(preset) {
    const presets = {
        high:     { maxLongSide: 2048, jpegQuality: 0.92 },
        standard: { maxLongSide: 1200, jpegQuality: 0.80 },
        compact:  { maxLongSide: 800,  jpegQuality: 0.60 }
    };
    return Object.prototype.hasOwnProperty.call(presets, preset) ? presets[preset] : presets.standard;
}

// ============================================================
// Node.js 環境（テスト用）でのエクスポート
// ============================================================
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        calcAge,
        validateCustomer, validateTreatmentRecord, validateBodyCondition, isValidBodyAreas, validateImportData,
        validateTreatmentMenu, mergeMenusByName,
        generateUUID, generateCustomerCode,
        formatDateTime, formatDateTimeLocal, formatDate,
        escapeHtml,
        resolveImagePreset,
        isValidDateString, parseDateOnly, validateDuration,
        checkImportFileSize, IMPORT_MAX_FILE_BYTES, DISPLAY_SETTING_FIELDS
    };
}
