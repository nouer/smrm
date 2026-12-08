/**
 * script.js - シンプルカルテ管理 (SMRM) メインロジック
 */
const DB_NAME = 'smrm_db';
const DB_VERSION = 1;
const MEDIA_MAX_PER_RECORD = 5;
const MEDIA_MAX_LONG_SIDE = 1200;
const MEDIA_JPEG_QUALITY = 0.8;
const MEDIA_THUMB_SIZE = 200;
const MEDIA_THUMB_QUALITY = 0.6;
let currentImageSettings = null;

// ===== エクスポート通知 =====
const LS_KEY_LAST_EXPORT_AT = 'smrm_last_export_at';
const LS_KEY_EXPORT_REMINDER_DAYS = 'smrm_export_reminder_days';
const LS_KEY_EXPORT_REMINDER_ENABLED = 'smrm_export_reminder_enabled';
const NOTIFY_URL = '/notify.html';

function saveLastExportAt() {
    try { localStorage.setItem(LS_KEY_LAST_EXPORT_AT, new Date().toISOString()); } catch (e) { /* 無視 */ }
}
function getLastExportAt() {
    return localStorage.getItem(LS_KEY_LAST_EXPORT_AT) || null;
}
function getExportReminderDays() {
    const v = parseInt(localStorage.getItem(LS_KEY_EXPORT_REMINDER_DAYS), 10);
    return (isNaN(v) || v < 1) ? 7 : Math.min(365, Math.max(1, v));
}
function setExportReminderDays(days) {
    try { localStorage.setItem(LS_KEY_EXPORT_REMINDER_DAYS, String(days)); } catch (e) { /* 無視 */ }
}
function getExportReminderEnabled() {
    const v = localStorage.getItem(LS_KEY_EXPORT_REMINDER_ENABLED);
    return v !== '0' && v !== 'false';
}
function setExportReminderEnabled(enabled) {
    try { localStorage.setItem(LS_KEY_EXPORT_REMINDER_ENABLED, enabled ? '1' : '0'); } catch (e) { /* 無視 */ }
}

// ===== お知らせ =====
let _pendingNotificationHash = null;

async function hashString(str) {
    const data = new TextEncoder().encode(str);
    const buf = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ===== IndexedDB 操作 =====

function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
            const db = event.target.result;

            if (!db.objectStoreNames.contains('customers')) {
                const cStore = db.createObjectStore('customers', { keyPath: 'id' });
                cStore.createIndex('name', 'name', { unique: false });
                cStore.createIndex('nameKana', 'nameKana', { unique: false });
                cStore.createIndex('customerCode', 'customerCode', { unique: false });
            }

            if (!db.objectStoreNames.contains('treatment_records')) {
                const tStore = db.createObjectStore('treatment_records', { keyPath: 'id' });
                tStore.createIndex('customerId', 'customerId', { unique: false });
                tStore.createIndex('visitedAt', 'visitedAt', { unique: false });
            }

            if (!db.objectStoreNames.contains('media')) {
                const mediaStore = db.createObjectStore('media', { keyPath: 'id' });
                mediaStore.createIndex('parentId', 'parentId', { unique: false });
                mediaStore.createIndex('parentType', 'parentType', { unique: false });
            }

            if (!db.objectStoreNames.contains('app_settings')) {
                db.createObjectStore('app_settings', { keyPath: 'id' });
            }
        };
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
    });
}

/**
 * 書き込みトランザクションを1つ開き、enqueue(tx) の中で同期的にリクエストを積む。
 * 成功は tx.oncomplete、失敗は tx.onabort / tx.onerror で確定する（途中まで書かれた状態を残さない）。
 * @param {string|string[]} storeNames
 * @param {(tx: IDBTransaction) => *} enqueue - 戻り値はそのまま resolve される
 */
async function runWriteTx(storeNames, enqueue) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        let result;
        let settled = false;
        const fail = (err) => {
            if (settled) return;
            settled = true;
            reject(err || new Error('保存が中断されました'));
        };
        const tx = db.transaction(storeNames, 'readwrite');
        tx.oncomplete = () => { settled = true; resolve(result); };
        tx.onabort = () => fail(tx.error);
        tx.onerror = (event) => fail(event.target.error);
        try {
            result = enqueue(tx);
        } catch (error) {
            try { tx.abort(); } catch (e) { /* 既に終わっている */ }
            fail(error);
        }
    });
}

async function addToStore(storeName, record) {
    await runWriteTx(storeName, (tx) => { tx.objectStore(storeName).add(record); });
    return record.id;
}

async function updateInStore(storeName, record) {
    await runWriteTx(storeName, (tx) => { tx.objectStore(storeName).put(record); });
}

async function getFromStore(storeName, id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = store.get(id);
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
    });
}

async function getAllFromStore(storeName) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = store.getAll();
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
    });
}

async function deleteFromStore(storeName, id) {
    await runWriteTx(storeName, (tx) => { tx.objectStore(storeName).delete(id); });
}

async function clearStore(storeName) {
    await runWriteTx(storeName, (tx) => { tx.objectStore(storeName).clear(); });
}

async function getAllKeysFromStore(storeName) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const request = tx.objectStore(storeName).getAllKeys();
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
    });
}

async function getByIndex(storeName, indexName, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const index = store.index(indexName);
        const request = index.getAll(value);
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
    });
}

// ===== ストア名定数 =====

const CUSTOMERS_STORE = 'customers';
const TREATMENT_RECORDS_STORE = 'treatment_records';
const MEDIA_STORE = 'media';
const APP_SETTINGS_STORE = 'app_settings';

// ===== 表示設定 =====

function getDefaultDisplaySettings() {
    return {
        id: 'display_settings',
        fields: {
            customer: { ...DISPLAY_SETTING_FIELDS.customer },
            treatment: { ...DISPLAY_SETTING_FIELDS.treatment }
        }
    };
}

async function loadDisplaySettings() {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(APP_SETTINGS_STORE, 'readonly');
            const store = tx.objectStore(APP_SETTINGS_STORE);
            const request = store.get('display_settings');
            request.onsuccess = () => resolve(request.result || getDefaultDisplaySettings());
            request.onerror = () => resolve(getDefaultDisplaySettings());
        });
    } catch (e) {
        return getDefaultDisplaySettings();
    }
}

async function saveDisplaySettings(settings) {
    settings.id = 'display_settings';
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(APP_SETTINGS_STORE, 'readwrite');
        tx.objectStore(APP_SETTINGS_STORE).put(settings);
        tx.oncomplete = () => resolve();
        tx.onerror = (event) => reject(event.target.error);
    });
}

// ===== 画像圧縮設定 =====

function getDefaultImageSettings() {
    return { id: 'image_settings', preset: 'standard' };
}

async function loadImageSettings() {
    try {
        const db = await openDB();
        return new Promise((resolve) => {
            const tx = db.transaction(APP_SETTINGS_STORE, 'readonly');
            const store = tx.objectStore(APP_SETTINGS_STORE);
            const request = store.get('image_settings');
            request.onsuccess = () => resolve(request.result || getDefaultImageSettings());
            request.onerror = () => resolve(getDefaultImageSettings());
        });
    } catch (e) {
        return getDefaultImageSettings();
    }
}

async function saveImageSettings(settings) {
    settings.id = 'image_settings';
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(APP_SETTINGS_STORE, 'readwrite');
        tx.objectStore(APP_SETTINGS_STORE).put(settings);
        tx.oncomplete = () => resolve();
        tx.onerror = (event) => reject(event.target.error);
    });
}

// ===== 施術メニュー管理 =====

async function loadTreatmentMenus() {
    try {
        const data = await getFromStore(APP_SETTINGS_STORE, 'treatment_menus');
        return (data && Array.isArray(data.menus)) ? data.menus : [];
    } catch (e) {
        return [];
    }
}

async function saveTreatmentMenus(menus) {
    await updateInStore(APP_SETTINGS_STORE, { id: 'treatment_menus', menus });
}

function populateMenuDropdown(selectId, selectedMenuId) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const menus = select._menuCache || [];
    select.innerHTML = '<option value="">選択してください</option>';
    menus.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    for (const menu of menus) {
        const option = document.createElement('option');
        option.value = menu.id;
        option.textContent = menu.name;
        option.dataset.defaultDuration = menu.defaultDuration || '';
        if (menu.id === selectedMenuId) option.selected = true;
        select.appendChild(option);
    }
}

async function refreshMenuDropdowns(selectedMenuId) {
    const menus = await loadTreatmentMenus();
    const selectIds = ['input-treatment-menu', 'edit-treatment-menu'];
    for (const id of selectIds) {
        const select = document.getElementById(id);
        if (select) {
            select._menuCache = menus;
            populateMenuDropdown(id, id === 'input-treatment-menu' ? undefined : selectedMenuId);
        }
    }
}

function initMenuDropdownDurationSync(selectId, durationId) {
    const select = document.getElementById(selectId);
    const durationInput = document.getElementById(durationId);
    if (!select || !durationInput) return;
    select.addEventListener('change', () => {
        const selected = select.options[select.selectedIndex];
        if (selected && selected.dataset.defaultDuration && !durationInput.value) {
            durationInput.value = selected.dataset.defaultDuration;
        }
    });
}

function addMenuSettingsRow(menu) {
    const container = document.getElementById('menu-settings-list');
    if (!container) return;
    const row = document.createElement('div');
    row.className = 'dynamic-row menu-settings-row';
    row.dataset.menuId = (menu && menu.id) || '';
    const name = (menu && menu.name) || '';
    const duration = (menu && menu.defaultDuration) || '';
    row.innerHTML = `<input type="text" class="menu-name-input" placeholder="メニュー名" value="${escapeHtml(name)}">
        <input type="number" class="menu-duration-input" placeholder="時間(分)" min="1" max="480" value="${escapeHtml(toIntText(duration))}">
        <button type="button" class="btn btn-sm btn-danger" data-action="remove-menu-row">✕</button>`;
    container.appendChild(row);
    row.querySelector('.menu-name-input').addEventListener('input', scheduleMenuSettingsSave);
    row.querySelector('.menu-duration-input').addEventListener('input', scheduleMenuSettingsSave);
}

function removeMenuSettingsRow(btn) {
    const row = btn.closest('.menu-settings-row');
    if (row) row.remove();
    scheduleMenuSettingsSave();
}

let menuSettingsSaveTimer = null;
function scheduleMenuSettingsSave() {
    if (menuSettingsSaveTimer) clearTimeout(menuSettingsSaveTimer);
    menuSettingsSaveTimer = setTimeout(collectAndSaveMenuSettings, 500);
}

async function collectAndSaveMenuSettings() {
    const rows = document.querySelectorAll('#menu-settings-list .menu-settings-row');
    const menus = [];
    let sortOrder = 0;
    let invalid = null;
    rows.forEach(row => {
        const name = row.querySelector('.menu-name-input').value.trim();
        if (!name) return;
        const durationVal = row.querySelector('.menu-duration-input').value;
        const check = validateTreatmentMenu({ name, defaultDuration: durationVal });
        if (!check.valid) {
            invalid = invalid || check.errors[0];
            return;
        }
        const duration = durationVal ? Number(durationVal) : null;
        menus.push({
            id: row.dataset.menuId || generateUUID(),
            name,
            defaultDuration: duration,
            sortOrder: sortOrder++
        });
    });
    if (invalid) {
        // 範囲外の値を保存すると、エクスポートしたファイルを取り込めなくなるため保存しない
        showMessage(null, invalid, 'error');
        return;
    }
    await saveTreatmentMenus(menus);
    await refreshMenuDropdowns();
}

async function initMenuSettings() {
    const menus = await loadTreatmentMenus();
    const container = document.getElementById('menu-settings-list');
    if (container) container.innerHTML = '';
    menus.sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    for (const menu of menus) {
        addMenuSettingsRow(menu);
    }
}

// ===== ドメインヘルパー関数 =====

async function getAllCustomers() {
    return getAllFromStore('customers');
}

async function addCustomer(customer) {
    return addToStore('customers', customer);
}

async function getRecord(id) {
    return getFromStore('treatment_records', id);
}

async function addRecord(record) {
    return addToStore('treatment_records', record);
}

async function getRecordsByCustomer(customerId) {
    return getByIndex('treatment_records', 'customerId', customerId);
}

// ===== メディア関連関数 =====

function resizeImage(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
            URL.revokeObjectURL(url);
            let { width, height } = img;
            if (width > maxSide || height > maxSide) {
                if (width > height) {
                    height = Math.round(height * maxSide / width);
                    width = maxSide;
                } else {
                    width = Math.round(width * maxSide / height);
                    height = maxSide;
                }
            }
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = () => {
            URL.revokeObjectURL(url);
            reject(new Error('画像の読み込みに失敗しました'));
        };
        img.src = url;
    });
}

async function createMediaRecord(file, parentId, parentType) {
    const dataUrl = await resizeImage(file, MEDIA_MAX_LONG_SIDE, MEDIA_JPEG_QUALITY);
    const thumbnail = await resizeImage(file, MEDIA_THUMB_SIZE, MEDIA_THUMB_QUALITY);
    return {
        id: generateUUID(),
        parentId,
        parentType,
        fileName: file.name,
        mimeType: 'image/jpeg',
        dataUrl,
        thumbnail,
        memo: '',
        createdAt: new Date().toISOString()
    };
}

async function saveMedia(mediaRecord) {
    return addToStore('media', mediaRecord);
}

// 写真は親の種類（customer / treatment_record）と id の組で探す。
// id だけで探すと、顧客と施術記録の id がたまたま同じとき、別の親の写真が混ざって表示・削除される
async function getMediaByParent(parentId, parentType) {
    if (parentType !== 'customer' && parentType !== 'treatment_record') {
        throw new Error('getMediaByParent: parentType が不正です');
    }
    const items = await getByIndex('media', 'parentId', parentId);
    return items.filter(m => m.parentType === parentType);
}

async function deleteMedia(mediaId) {
    return deleteFromStore('media', mediaId);
}

/**
 * 親（種類と id の組）の写真の削除を、呼び出し側のトランザクションへ積む。
 * 読み取りも同じトランザクションの中で行うので、読んでから消すまでの間に増えた写真も残らない
 * @param {IDBTransaction} tx - MEDIA_STORE を含む書き込みトランザクション
 */
function enqueueMediaDeleteByParent(tx, parentId, parentType) {
    const store = tx.objectStore(MEDIA_STORE);
    const request = store.index('parentId').getAll(parentId);
    request.onsuccess = () => {
        for (const item of request.result) {
            if (item.parentType === parentType) store.delete(item.id);
        }
    };
}

/**
 * 施術記録とその写真の削除を、呼び出し側のトランザクションへ積む
 * @param {IDBTransaction} tx - TREATMENT_RECORDS_STORE と MEDIA_STORE を含む書き込みトランザクション
 */
function enqueueRecordDelete(tx, recordId) {
    enqueueMediaDeleteByParent(tx, recordId, 'treatment_record');
    tx.objectStore(TREATMENT_RECORDS_STORE).delete(recordId);
}

/**
 * 顧客と、その顧客の施術記録・記録の写真・顧客の写真の削除を、呼び出し側のトランザクションへ積む
 * @param {IDBTransaction} tx - CUSTOMERS_STORE・TREATMENT_RECORDS_STORE・MEDIA_STORE を含む書き込みトランザクション
 */
function enqueueCustomerDelete(tx, customerId) {
    enqueueMediaDeleteByParent(tx, customerId, 'customer');
    const request = tx.objectStore(TREATMENT_RECORDS_STORE).index('customerId').getAllKeys(customerId);
    request.onsuccess = () => {
        for (const recordId of request.result) enqueueRecordDelete(tx, recordId);
    };
    tx.objectStore(CUSTOMERS_STORE).delete(customerId);
}

// ===== メディアUI: ステージング管理 =====

let mediaStagingBuffers = {
    treatment_record: [],
    customer: [],
    edit_treatment_record: []
};

// 編集中に×を押した保存済み写真。保存するまで DB から消さない（キャンセルで戻る）
let mediaPendingDeletes = {
    treatment_record: new Set(),
    customer: new Set(),
    edit_treatment_record: new Set()
};

function clearMediaStaging(parentType) {
    mediaStagingBuffers[parentType] = [];
    mediaPendingDeletes[parentType] = new Set();
}

/** 保存済み（削除予定を除く）＋ステージ中の枚数 */
function countAttachedMedia(parentType, containerEl) {
    const saved = containerEl ? containerEl.querySelectorAll('.media-thumb-item[data-saved]').length : 0;
    return saved + mediaStagingBuffers[parentType].length;
}

async function stageMediaFiles(files, parentType, containerEl) {
    const current = mediaStagingBuffers[parentType];
    const imgPreset = resolveImagePreset((currentImageSettings || getDefaultImageSettings()).preset);
    for (const file of files) {
        if (!file.type.startsWith('image/')) continue;
        if (countAttachedMedia(parentType, containerEl) >= MEDIA_MAX_PER_RECORD) {
            showMessage(containerEl.dataset.messageId || 'record-message',
                `写真は最大${MEDIA_MAX_PER_RECORD}枚までです`, 'error');
            break;
        }
        try {
            const dataUrl = await resizeImage(file, imgPreset.maxLongSide, imgPreset.jpegQuality);
            const thumbnail = await resizeImage(file, MEDIA_THUMB_SIZE, MEDIA_THUMB_QUALITY);
            current.push({
                id: generateUUID(),
                fileName: file.name,
                mimeType: 'image/jpeg',
                dataUrl,
                thumbnail,
                memo: '',
                createdAt: new Date().toISOString()
            });
        } catch (e) {
            // 画像読み込み失敗は無視
        }
    }
    renderMediaStaging(parentType, containerEl);
}

function renderMediaStaging(parentType, containerEl) {
    const items = mediaStagingBuffers[parentType];
    const grid = containerEl.querySelector('.media-thumb-grid');
    if (!grid) return;

    const savedThumbs = grid.querySelectorAll('.media-thumb-item[data-saved]');
    grid.innerHTML = '';
    savedThumbs.forEach(el => grid.appendChild(el));

    items.forEach((item, idx) => {
        const div = document.createElement('div');
        div.className = 'media-thumb-item';
        div.innerHTML = `<img src="${escapeHtml(item.thumbnail)}" alt="${escapeHtml(item.fileName)}" data-action="open-media" data-media-id="${escapeHtml(item.id)}" data-source="staging" data-parent-type="${escapeHtml(parentType)}">
            <button type="button" class="media-thumb-remove" data-action="remove-staged-media" data-parent-type="${escapeHtml(parentType)}" data-index="${Number(idx)}">&times;</button>`;
        grid.appendChild(div);
    });
}

function removeStagedMedia(parentType, index, btnEl) {
    if (!Object.prototype.hasOwnProperty.call(mediaStagingBuffers, parentType)) return;
    mediaStagingBuffers[parentType].splice(index, 1);
    const container = btnEl.closest('.media-attach-area');
    if (container) renderMediaStaging(parentType, container);
}

function renderSavedMedia(mediaItems, containerEl) {
    const grid = containerEl.querySelector('.media-thumb-grid');
    if (!grid) return;
    grid.innerHTML = '';
    mediaItems.forEach(item => {
        const div = document.createElement('div');
        div.className = 'media-thumb-item';
        div.dataset.saved = 'true';
        div.dataset.mediaId = item.id;
        div.innerHTML = `<img src="${escapeHtml(item.thumbnail)}" alt="${escapeHtml(item.fileName)}" data-action="open-media" data-media-id="${escapeHtml(item.id)}" data-source="saved">
            <button type="button" class="media-thumb-remove" data-action="delete-saved-media" data-media-id="${escapeHtml(item.id)}">&times;</button>`;
        grid.appendChild(div);
    });
}

function deleteSavedMedia(mediaId, btnEl) {
    const area = btnEl.closest('.media-attach-area');
    const key = area && area.dataset.stagingKey;
    if (!key || !Object.prototype.hasOwnProperty.call(mediaPendingDeletes, key)) return;
    mediaPendingDeletes[key].add(mediaId);
    const thumbItem = btnEl.closest('.media-thumb-item');
    if (thumbItem) thumbItem.remove();
}

/**
 * 写真の削除予定と追加分を、呼び出し側のトランザクションへ積む（親の保存と同じトランザクションで確定させる）
 */
function enqueueMediaChanges(tx, parentId, parentType, stagingKey) {
    const store = tx.objectStore(MEDIA_STORE);
    for (const mediaId of mediaPendingDeletes[stagingKey]) {
        store.delete(mediaId);
    }
    for (const item of mediaStagingBuffers[stagingKey]) {
        store.add({ ...item, parentId, parentType });
    }
}

function openMediaLightbox(mediaId, source, parentType) {
    let dataUrl = null;
    if (source === 'staging' && parentType) {
        const item = mediaStagingBuffers[parentType].find(m => m.id === mediaId);
        if (item) dataUrl = item.dataUrl;
    }
    if (dataUrl) {
        showLightbox(dataUrl);
    } else {
        getFromStore('media', mediaId).then(item => {
            if (item) showLightbox(item.dataUrl);
        });
    }
}

function showLightbox(dataUrl) {
    const overlay = document.getElementById('media-lightbox-overlay');
    const img = document.getElementById('media-lightbox-img');
    if (!overlay || !img) return;
    img.src = dataUrl;
    overlay.classList.add('show');
}

function closeLightbox() {
    const overlay = document.getElementById('media-lightbox-overlay');
    if (overlay) {
        overlay.classList.remove('show');
        document.getElementById('media-lightbox-img').src = '';
    }
}

function initMediaAttachArea(containerEl, parentType) {
    const fileInput = containerEl.querySelector('.media-file-input');
    const dropZone = containerEl.querySelector('.media-drop-zone');
    if (!fileInput || !dropZone) return;
    containerEl.dataset.stagingKey = parentType;

    fileInput.addEventListener('change', async () => {
        if (fileInput.files.length > 0) {
            await stageMediaFiles(Array.from(fileInput.files), parentType, containerEl);
            fileInput.value = '';
        }
    });

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
    });
    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('drag-over');
    });
    dropZone.addEventListener('drop', async (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'));
        if (files.length > 0) {
            await stageMediaFiles(files, parentType, containerEl);
        }
    });
}

async function renderCustomerList() {
    await loadCustomers();
}

// ===== アプリケーション状態 =====

let selectedCustomerId = null;
let selectedCustomer = null;
let historySortDesc = true;
let historyPage = 1;
const HISTORY_PAGE_SIZE = 20;

const GENDER_MAP = { male: '男性', female: '女性', other: 'その他' };

// ===== UI ユーティリティ =====

/**
 * 整数として表示できる値を文字列で返す（HTML へ埋め込む数値はこれを通す）
 * @returns {string} 整数でなければ空文字
 */
function toIntText(value) {
    if (value === null || value === undefined || value === '') return '';
    const n = Number(value);
    return Number.isInteger(n) ? String(n) : '';
}

/** 保存済み写真のサムネイル。クリックは data-action で受ける */
function savedMediaImgHtml(m, className) {
    const cls = className ? ` class="${className}"` : '';
    return `<img src="${escapeHtml(m.thumbnail)}" alt="${escapeHtml(m.fileName)}" data-action="open-media" data-media-id="${escapeHtml(m.id)}" data-source="saved"${cls}>`;
}

// ===== クリックの委譲（インラインの onclick を使わない。CSP の script-src 'self' に合わせる） =====

const CLICK_ACTIONS = {
    'select-customer': (el) => selectCustomer(el.dataset.customerId),
    'customer-detail': (el) => openCustomerDetail(el.dataset.customerId),
    'customer-edit': (el) => openCustomerForm(el.dataset.customerId),
    'customer-delete': (el) => deleteCustomer(el.dataset.customerId),
    'record-detail': (el) => openRecordDetail(el.dataset.recordId),
    'record-edit': (el) => openEditRecord(el.dataset.recordId),
    'record-delete': (el) => deleteRecord(el.dataset.recordId),
    'timeline-toggle': (el, event) => handleTimelineClick(el, event),
    'history-page': (el) => {
        const page = Number(el.dataset.page);
        if (!Number.isInteger(page)) return;
        historyPage = page;
        loadHistory();
    },
    'open-media': (el) => openMediaLightbox(el.dataset.mediaId, el.dataset.source, el.dataset.parentType),
    'remove-staged-media': (el) => removeStagedMedia(el.dataset.parentType, Number(el.dataset.index), el),
    'delete-saved-media': (el) => deleteSavedMedia(el.dataset.mediaId, el),
    'remove-menu-row': (el) => removeMenuSettingsRow(el),
    'remove-parent-row': (el) => { if (el.parentElement) el.parentElement.remove(); },
    'close-lightbox': () => closeLightbox(),
    'lightbox-content': () => { /* 画像の上のクリックでは閉じない */ }
};

function handleActionClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    // いちばん内側の data-action だけを実行する（カードの中のボタンを押してもカードは反応しない）
    const el = target.closest('[data-action]');
    if (!el || el.disabled) return;
    const handler = Object.prototype.hasOwnProperty.call(CLICK_ACTIONS, el.dataset.action)
        ? CLICK_ACTIONS[el.dataset.action]
        : null;
    if (handler) handler(el, event);
}

function showMessage(_elementId, text, type) {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type || 'info'}`;

    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-text';
    msgSpan.textContent = text;
    toast.appendChild(msgSpan);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', () => dismissToast(toast));
    toast.appendChild(closeBtn);

    addToast(toast, type || 'info');

    if (type !== 'error') {
        toast._autoTimer = setTimeout(() => dismissToast(toast), 3000);
    }
}

function dismissToast(toast) {
    if (toast._autoTimer) clearTimeout(toast._autoTimer);
    toast.classList.remove('show');
    toast.addEventListener('transitionend', () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 400);
}

function showConfirm(title, message, okText = '実行', okClass = 'btn-danger') {
    return new Promise((resolve) => {
        document.getElementById('confirm-title').textContent = title;
        document.getElementById('confirm-message').textContent = message;
        document.getElementById('confirm-ok').textContent = okText;
        document.getElementById('confirm-ok').className = `btn ${okClass}`;
        document.getElementById('confirm-overlay').classList.add('show');
        document.getElementById('confirm-ok').onclick = () => {
            document.getElementById('confirm-overlay').classList.remove('show');
            resolve(true);
        };
        document.getElementById('confirm-cancel').onclick = () => {
            document.getElementById('confirm-overlay').classList.remove('show');
            resolve(false);
        };
    });
}

// ===== 保存の再入防止（連打で二重登録しない） =====

const busyActions = new Set();

/**
 * 同じ key の処理が走っている間は次を受け付けない。ボタンは処理中だけ無効にする
 */
async function runExclusive(key, buttonId, fn) {
    if (busyActions.has(key)) return undefined;
    busyActions.add(key);
    const button = buttonId ? document.getElementById(buttonId) : null;
    if (button) button.disabled = true;
    try {
        return await fn();
    } finally {
        busyActions.delete(key);
        if (button) button.disabled = false;
    }
}

async function closeEditOverlayWithConfirm(overlayId) {
    const ok = await showConfirm('確認', '編集中の内容が失われます。閉じますか？', '閉じる', 'btn-danger');
    if (ok) document.getElementById(overlayId).classList.remove('show');
}

// ===== 顧客管理 =====

// 検索は表示中の文字ではなく顧客データ（氏名・ふりがな・顧客コード）で照合する
let customerSearchIndex = new Map();

function normalizeSearchText(text) {
    return String(text || '').toLowerCase().replace(/[\s\u3000]+/g, '');
}

function buildCustomerSearchText(customer) {
    return [customer.name, customer.nameKana, customer.customerCode]
        .filter(v => typeof v === 'string')
        .map(normalizeSearchText)
        .join('\n');
}

function applyCustomerSearch() {
    const searchInput = document.getElementById('customer-search');
    const query = normalizeSearchText(searchInput ? searchInput.value : '');
    document.querySelectorAll('.customer-card').forEach(card => {
        if (!query) {
            card.style.display = '';
            return;
        }
        const text = customerSearchIndex.get(card.dataset.customerId) || '';
        card.style.display = text.includes(query) ? '' : 'none';
    });
}

async function loadCustomers() {
    const customers = await getAllFromStore('customers');
    customers.sort((a, b) => (a.customerCode || '').localeCompare(b.customerCode || ''));
    const container = document.getElementById('customer-list');

    customerSearchIndex = new Map(customers.map(c => [c.id, buildCustomerSearchText(c)]));

    if (customers.length === 0) {
        container.innerHTML = '<div class="empty-state"><p>顧客が登録されていません</p></div>';
        return;
    }

    const allCustomerMedia = await getByIndex('media', 'parentType', 'customer');
    const mediaByCustomer = new Map();
    for (const m of allCustomerMedia) {
        if (!mediaByCustomer.has(m.parentId)) mediaByCustomer.set(m.parentId, m);
    }

    container.innerHTML = customers.map(c => renderCustomerCard(c, mediaByCustomer.get(c.id))).join('');
    applyCustomerSearch();
}

function renderCustomerCard(customer, media) {
    const age = customer.birthDate ? calcAge(customer.birthDate) : null;
    const gender = GENDER_MAP[customer.gender] || '';
    const allergyBadge = (customer.allergies && customer.allergies.length > 0)
        ? '<span class="badge badge-danger">アレルギー有</span>'
        : '';
    const isSelected = selectedCustomerId === customer.id ? ' selected' : '';
    const metaParts = [];
    if (age != null) metaParts.push(`${age}歳`);
    if (gender) metaParts.push(gender);
    const metaText = metaParts.join(' / ');
    const initial = customer.name ? customer.name.charAt(0) : '?';
    const thumbHtml = media
        ? `<img src="${escapeHtml(media.thumbnail)}" alt="" class="customer-card-thumb">`
        : `<span class="customer-card-thumb customer-card-initial">${escapeHtml(initial)}</span>`;

    const cid = escapeHtml(customer.id);
    return `<div class="customer-card${isSelected}" data-customer-id="${cid}" data-action="select-customer">
        ${thumbHtml}
        <div class="customer-card-header">
            <span class="customer-code">${escapeHtml(customer.customerCode || '---')}</span>
            ${allergyBadge}
        </div>
        <div class="customer-card-body">
            <span class="customer-name">${escapeHtml(customer.name)}</span>
            ${metaText ? `<span class="customer-meta">${escapeHtml(metaText)}</span>` : ''}
        </div>
        <div class="customer-card-actions">
            <button class="btn btn-sm btn-secondary" data-action="customer-detail" data-customer-id="${cid}">詳細</button>
            <button class="btn btn-sm btn-primary" data-action="customer-edit" data-customer-id="${cid}">編集</button>
            <button class="btn btn-sm btn-danger" data-action="customer-delete" data-customer-id="${cid}">削除</button>
        </div>
    </div>`;
}

async function selectCustomer(customerId) {
    const customer = await getFromStore('customers', customerId);
    if (!customer) return;

    selectedCustomerId = customerId;
    selectedCustomer = customer;

    await updateCustomerBars();
    showAllergyWarning();

    document.getElementById('no-customer-selected').style.display = 'none';
    document.getElementById('treatment-content').style.display = 'block';

    document.getElementById('no-customer-history').style.display = 'none';
    document.getElementById('history-content').style.display = 'block';

    document.querySelectorAll('.customer-card').forEach(card => {
        card.classList.toggle('selected', card.dataset.customerId === customerId);
    });

    resetTreatmentForm();
    await loadRecentRecords();
    await showPrevAfterNotesHint();

    // 施術タブへ切り替え、その描き直し（直近の記録・前回メモ）を終えてから印を進める
    await switchTab('treatment');
    markRendered(document.body, 'customerSelectSeq');
}

/**
 * 描き終わりの印を1つ進める。E2E はこの数が増えるのを待つ（固定の時間で待たない）。表示には使わない
 * @param {HTMLElement} el
 * @param {string} key dataset のキー
 */
function markRendered(el, key) {
    if (!el) return;
    el.dataset[key] = String((Number(el.dataset[key]) || 0) + 1);
}

function deselectCustomer() {
    selectedCustomerId = null;
    selectedCustomer = null;

    document.getElementById('no-customer-selected').style.display = '';
    document.getElementById('treatment-content').style.display = 'none';

    document.getElementById('no-customer-history').style.display = '';
    document.getElementById('history-content').style.display = 'none';

    document.getElementById('allergy-warning').style.display = 'none';

    document.querySelectorAll('.customer-card').forEach(card => {
        card.classList.remove('selected');
    });
}

async function updateCustomerBars() {
    if (!selectedCustomer) return;

    const age = selectedCustomer.birthDate ? calcAge(selectedCustomer.birthDate) : null;
    const gender = GENDER_MAP[selectedCustomer.gender] || '';
    const metaParts = [];
    if (age != null) metaParts.push(`${age}歳`);
    if (gender) metaParts.push(gender);
    const metaText = metaParts.join(' / ');

    const customerMedia = await getMediaByParent(selectedCustomer.id, 'customer');
    const photoHtml = customerMedia.length > 0
        ? `<div class="media-inline-thumbs" data-field-key="customer.photo">${customerMedia.map(m =>
            savedMediaImgHtml(m)
        ).join('')}</div>`
        : '';

    const barHtml = `<span class="customer-bar-code">${escapeHtml(selectedCustomer.customerCode || '---')}</span>
        <span class="customer-bar-name">${escapeHtml(selectedCustomer.name)}</span>
        ${metaText ? `<span class="customer-bar-meta">${escapeHtml(metaText)}</span>` : ''}
        ${photoHtml}`;

    const barIds = ['selected-customer-bar', 'history-customer-bar'];
    barIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = barHtml;
    });

    // 表示設定を再適用
    const settings = await loadDisplaySettings();
    applyDisplaySettings(settings);
}

function showAllergyWarning() {
    const warningEl = document.getElementById('allergy-warning');
    if (!selectedCustomer || !selectedCustomer.allergies || selectedCustomer.allergies.length === 0) {
        warningEl.style.display = 'none';
        return;
    }

    if (!Array.isArray(selectedCustomer.allergies)) {
        warningEl.style.display = 'none';
        return;
    }
    const allergens = selectedCustomer.allergies
        .map(a => escapeHtml(typeof a === 'string' ? a : (a && a.allergen) || ''))
        .join('、');
    warningEl.innerHTML = `<strong>アレルギー:</strong> ${allergens}`;
    warningEl.style.display = 'block';
}

function detailRow(label, value, fieldKey) {
    const attr = fieldKey ? ` data-field-key="${fieldKey}"` : '';
    return `<div class="detail-row"${attr}>
        <dt>${escapeHtml(label)}</dt>
        <dd>${value ? escapeHtml(String(value)) : '<span class="text-muted">---</span>'}</dd>
    </div>`;
}

async function openCustomerDetail(customerId) {
    const customer = await getFromStore('customers', customerId);
    if (!customer) return;

    const overlay = document.getElementById('customer-detail-overlay');
    overlay.dataset.customerId = customerId;
    const body = document.getElementById('customer-detail-body');

    const age = customer.birthDate ? calcAge(customer.birthDate) : null;
    const gender = GENDER_MAP[customer.gender] || '';
    const birthDisplay = customer.birthDate
        ? formatDate(customer.birthDate) + (age != null ? ` (${age}歳)` : '')
        : '';

    let html = '';

    // 基本情報
    html += '<div class="detail-section">';
    html += '<h4>基本情報</h4>';
    html += '<dl class="detail-dl">';
    html += detailRow('顧客コード', customer.customerCode, 'customer.code');
    html += detailRow('氏名', customer.name);
    html += detailRow('ふりがな', customer.nameKana, 'customer.kana');
    html += detailRow('生年月日', birthDisplay);
    html += detailRow('性別', gender);
    html += '</dl></div>';

    // 連絡先
    html += '<div class="detail-section">';
    html += '<h4>連絡先</h4>';
    html += '<dl class="detail-dl">';
    html += detailRow('電話番号', customer.phone, 'customer.phone');
    html += detailRow('メール', customer.email, 'customer.email');
    html += detailRow('住所', customer.address, 'customer.address');
    html += '</dl></div>';

    // 利用情報
    html += '<div class="detail-section">';
    html += '<h4>利用情報</h4>';
    html += '<dl class="detail-dl">';
    html += detailRow('職業', customer.occupation, 'customer.occupation');
    html += detailRow('紹介元', customer.referralSource);
    html += detailRow('利用動機', customer.visitMotivation);
    html += detailRow('初回施術日', customer.firstVisitDate ? formatDate(customer.firstVisitDate) : '', 'customer.firstVisit');
    html += detailRow('担当施術者', customer.practitioner, 'customer.practitioner');
    html += '</dl></div>';

    // 備考
    if (customer.memo) {
        html += `<div class="detail-section" data-field-key="customer.memo">`;
        html += '<h4>備考</h4>';
        html += `<p class="detail-memo">${escapeHtml(customer.memo)}</p>`;
        html += '</div>';
    } else {
        html += `<div class="detail-section" data-field-key="customer.memo">`;
        html += '<h4>備考</h4>';
        html += '<p class="detail-note">---</p>';
        html += '</div>';
    }

    // アレルギー
    const severityMap = { mild: '軽度', moderate: '中等度', severe: '重度' };
    const severityBadge = { mild: 'badge-success', moderate: 'badge-warning', severe: 'badge-danger' };
    html += `<div class="detail-section" data-field-key="customer.allergies">`;
    html += '<h4>アレルギー情報</h4>';
    if (Array.isArray(customer.allergies) && customer.allergies.length > 0) {
        html += '<ul class="detail-tag-list">';
        customer.allergies.forEach(a => {
            const allergen = typeof a === 'string' ? a : (a.allergen || '');
            const severity = (a && typeof a === 'object') ? a.severity : '';
            const sevLabel = severityMap[severity] || '';
            const sevClass = severityBadge[severity] || '';
            const sevHtml = sevLabel ? ` <span class="badge ${sevClass}">${sevLabel}</span>` : '';
            html += `<li>${escapeHtml(allergen)}${sevHtml}</li>`;
        });
        html += '</ul>';
    } else {
        html += '<p class="detail-note">登録なし</p>';
    }
    html += '</div>';

    // 既往歴
    html += `<div class="detail-section" data-field-key="customer.histories">`;
    html += '<h4>既往歴</h4>';
    if (Array.isArray(customer.medicalHistory) && customer.medicalHistory.length > 0) {
        html += '<ul class="detail-tag-list">';
        customer.medicalHistory.forEach(h => {
            const text = typeof h === 'string' ? h : ((h && h.condition) || '');
            html += `<li>${escapeHtml(text)}</li>`;
        });
        html += '</ul>';
    } else {
        html += '<p class="detail-note">登録なし</p>';
    }
    html += '</div>';

    // 写真
    const customerMedia = await getMediaByParent(customerId, 'customer');
    if (customerMedia.length > 0) {
        html += `<div class="detail-section" data-field-key="customer.photo">`;
        html += '<h4>写真</h4>';
        html += '<div class="media-inline-thumbs">';
        customerMedia.forEach(m => {
            html += savedMediaImgHtml(m);
        });
        html += '</div></div>';
    }

    // メタ情報
    html += '<div class="detail-section detail-meta-section">';
    if (customer.createdAt) {
        html += `<span class="detail-meta-text">登録日: ${formatDateTime(customer.createdAt)}</span>`;
    }
    if (customer.updatedAt) {
        html += `<span class="detail-meta-text">更新日: ${formatDateTime(customer.updatedAt)}</span>`;
    }
    html += '</div>';

    body.innerHTML = html;

    // 表示設定を適用
    const settings = await loadDisplaySettings();
    applyDisplaySettings(settings);

    overlay.classList.add('show');
}

async function openCustomerForm(customerId) {
    const overlay = document.getElementById('customer-form-overlay');
    const title = document.getElementById('customer-form-title');
    const form = document.getElementById('customer-form');

    form.reset();
    document.getElementById('edit-customer-id').value = '';
    document.getElementById('allergy-list-form').innerHTML = '';
    document.getElementById('history-list-form').innerHTML = '';

    if (customerId) {
        const customer = await getFromStore('customers', customerId);
        if (!customer) return;

        title.textContent = '顧客情報を編集';
        document.getElementById('edit-customer-id').value = customer.id;
        document.getElementById('input-customer-code').value = customer.customerCode || '';
        document.getElementById('input-customer-name').value = customer.name || '';
        document.getElementById('input-customer-kana').value = customer.nameKana || '';
        document.getElementById('input-customer-birth').value = customer.birthDate || '';
        document.getElementById('input-customer-gender').value = customer.gender || '';
        document.getElementById('input-customer-phone').value = customer.phone || '';
        document.getElementById('input-customer-email').value = customer.email || '';
        document.getElementById('input-customer-occupation').value = customer.occupation || '';
        document.getElementById('input-customer-address').value = customer.address || '';
        document.getElementById('input-customer-referral').value = customer.referralSource || '';
        document.getElementById('input-customer-motivation').value = customer.visitMotivation || '';
        document.getElementById('input-customer-first-visit').value = customer.firstVisitDate || '';
        document.getElementById('input-customer-practitioner').value = customer.practitioner || '';
        document.getElementById('input-customer-memo').value = customer.memo || '';

        if (Array.isArray(customer.allergies) && customer.allergies.length > 0) {
            customer.allergies.forEach(a => addAllergyRow(a));
        }

        if (Array.isArray(customer.medicalHistory) && customer.medicalHistory.length > 0) {
            customer.medicalHistory.forEach(h => addHistoryRow(h));
        }

        clearMediaStaging('customer');
        const customerMediaArea = document.getElementById('customer-media-area');
        if (customerMediaArea) {
            const customerMedia = await getMediaByParent(customer.id, 'customer');
            renderSavedMedia(customerMedia, customerMediaArea);
        }
    } else {
        title.textContent = '新規顧客登録';
        clearMediaStaging('customer');
        const customerMediaArea = document.getElementById('customer-media-area');
        if (customerMediaArea) {
            const grid = customerMediaArea.querySelector('.media-thumb-grid');
            if (grid) grid.innerHTML = '';
        }
    }

    overlay.classList.add('show');
}

function addAllergyRow(allergy) {
    const container = document.getElementById('allergy-list-form');
    const row = document.createElement('div');
    row.className = 'dynamic-row allergy-row';

    const allergen = (typeof allergy === 'string') ? allergy : (allergy && allergy.allergen) || '';
    const severity = (typeof allergy === 'object' && allergy && allergy.severity) || '';
    const note = (typeof allergy === 'object' && allergy && allergy.note) || '';

    row.innerHTML = `<input type="text" class="allergy-allergen" placeholder="アレルゲン" maxlength="100" value="${escapeHtml(allergen)}">
        <select class="allergy-severity">
            <option value="">重症度</option>
            <option value="mild"${severity === 'mild' ? ' selected' : ''}>軽度</option>
            <option value="moderate"${severity === 'moderate' ? ' selected' : ''}>中等度</option>
            <option value="severe"${severity === 'severe' ? ' selected' : ''}>重度</option>
        </select>
        <input type="text" class="allergy-note" placeholder="備考" maxlength="1000" value="${escapeHtml(note)}">
        <button type="button" class="btn btn-sm btn-danger" data-action="remove-parent-row">✕</button>`;
    container.appendChild(row);
}

function addHistoryRow(history) {
    const container = document.getElementById('history-list-form');
    const row = document.createElement('div');
    row.className = 'dynamic-row history-row';

    const condition = (typeof history === 'string') ? history : (history && history.condition) || '';
    const note = (typeof history === 'object' && history && history.note) || '';

    row.innerHTML = `<input type="text" class="history-condition" placeholder="疾患・状態" maxlength="200" value="${escapeHtml(condition)}">
        <input type="text" class="history-note" placeholder="備考" maxlength="1000" value="${escapeHtml(note)}">
        <button type="button" class="btn btn-sm btn-danger" data-action="remove-parent-row">✕</button>`;
    container.appendChild(row);
}

function collectAllergies() {
    const rows = document.querySelectorAll('#allergy-list-form .allergy-row');
    const allergies = [];
    rows.forEach(row => {
        const allergen = row.querySelector('.allergy-allergen').value.trim();
        if (!allergen) return;
        allergies.push({
            allergen: allergen,
            severity: row.querySelector('.allergy-severity').value || null,
            note: row.querySelector('.allergy-note').value.trim() || null
        });
    });
    return allergies;
}

function collectMedicalHistory() {
    const rows = document.querySelectorAll('#history-list-form .history-row');
    const histories = [];
    rows.forEach(row => {
        const condition = row.querySelector('.history-condition').value.trim();
        if (!condition) return;
        histories.push({
            condition: condition,
            note: row.querySelector('.history-note').value.trim() || null
        });
    });
    return histories;
}

async function saveCustomer(event) {
    event.preventDefault();
    return runExclusive('save-customer', 'customer-form-save', saveCustomerInner);
}

async function saveCustomerInner() {
    const editId = document.getElementById('edit-customer-id').value;
    const name = document.getElementById('input-customer-name').value.trim();
    const nameKana = document.getElementById('input-customer-kana').value.trim() || null;
    const birthDate = document.getElementById('input-customer-birth').value || null;
    const gender = document.getElementById('input-customer-gender').value || null;
    const phone = document.getElementById('input-customer-phone').value.trim() || null;
    const email = document.getElementById('input-customer-email').value.trim() || null;
    const occupation = document.getElementById('input-customer-occupation').value.trim() || null;
    const address = document.getElementById('input-customer-address').value.trim() || null;
    const referralSource = document.getElementById('input-customer-referral').value.trim() || null;
    const visitMotivation = document.getElementById('input-customer-motivation').value.trim() || null;
    const firstVisitDate = document.getElementById('input-customer-first-visit').value || null;
    const practitioner = document.getElementById('input-customer-practitioner').value.trim() || null;
    const memo = document.getElementById('input-customer-memo').value.trim() || null;
    let customerCode = document.getElementById('input-customer-code').value.trim() || null;

    const allergies = collectAllergies();
    const medicalHistory = collectMedicalHistory();

    const validation = validateCustomer({ name, nameKana, birthDate, gender, phone });
    if (!validation.valid) {
        showMessage('customer-form-message', validation.errors[0], 'error');
        return;
    }

    const now = new Date().toISOString();

    try {
        const allCustomers = await getAllFromStore(CUSTOMERS_STORE);
        if (customerCode && allCustomers.some(c => c.customerCode === customerCode && c.id !== editId)) {
            showMessage('customer-form-message', `顧客コード「${customerCode}」は既に使われています`, 'error');
            return;
        }

        if (editId) {
            const existing = await getFromStore('customers', editId);
            if (!existing) return;

            const updated = {
                ...existing,
                name, nameKana, birthDate, gender, phone, email, occupation,
                address, referralSource, visitMotivation,
                firstVisitDate, practitioner, memo,
                customerCode: customerCode || existing.customerCode,
                allergies, medicalHistory,
                updatedAt: now
            };

            await runWriteTx([CUSTOMERS_STORE, MEDIA_STORE], (tx) => {
                tx.objectStore(CUSTOMERS_STORE).put(updated);
                enqueueMediaChanges(tx, editId, 'customer', 'customer');
            });
            clearMediaStaging('customer');
            showMessage('customer-form-message', '顧客情報を更新しました', 'success');
        } else {
            if (!customerCode) {
                const existingCodes = allCustomers.map(c => c.customerCode).filter(Boolean);
                customerCode = generateCustomerCode(existingCodes);
            }

            const newCustomer = {
                id: generateUUID(),
                customerCode, name, nameKana, birthDate, gender, phone, email,
                occupation, address, referralSource, visitMotivation,
                firstVisitDate, practitioner, memo,
                allergies, medicalHistory,
                createdAt: now,
                updatedAt: now
            };

            await runWriteTx([CUSTOMERS_STORE, MEDIA_STORE], (tx) => {
                tx.objectStore(CUSTOMERS_STORE).add(newCustomer);
                enqueueMediaChanges(tx, newCustomer.id, 'customer', 'customer');
            });
            clearMediaStaging('customer');
            showMessage('customer-form-message', '顧客を登録しました', 'success');
        }

        document.getElementById('customer-form-overlay').classList.remove('show');
        await loadCustomers();

        if (editId && selectedCustomerId === editId) {
            selectedCustomer = await getFromStore('customers', editId);
            await updateCustomerBars();
            showAllergyWarning();
        }
    } catch (error) {
        showMessage('customer-form-message', '保存に失敗しました: ' + error.message, 'error');
    }
}

async function deleteCustomer(customerId) {
    const ok = await showConfirm(
        '顧客の削除',
        'この顧客とすべての関連データ（施術記録）を削除します。この操作は取り消せません。',
        '削除',
        'btn-danger'
    );
    if (!ok) return;

    try {
        // 記録・写真・顧客を1つのトランザクションで消す（途中で失敗したら何も消さない）
        await runWriteTx([CUSTOMERS_STORE, TREATMENT_RECORDS_STORE, MEDIA_STORE], (tx) => {
            enqueueCustomerDelete(tx, customerId);
        });

        if (selectedCustomerId === customerId) {
            deselectCustomer();
        }

        await loadCustomers();
    } catch (error) {
        showMessage('customer-form-message', '削除に失敗しました: ' + error.message, 'error');
    }
}

function initCustomerSearch() {
    const searchInput = document.getElementById('customer-search');
    searchInput.addEventListener('input', applyCustomerSearch);
}

// ===== 施術記録管理 =====

function collectBodyAreas() {
    const areas = [];
    document.querySelectorAll('#body-areas-grid input[type="checkbox"]:checked').forEach(cb => {
        areas.push(cb.value);
    });
    return areas;
}

/**
 * 表示設定で隠れている項目か（画面で見えていない項目は、保存で値を変えない）。
 * 要素が無い（旧い HTML がキャッシュに残っている）ときは隠れていない扱い
 */
function isFieldHiddenIn(rootId, fieldKey) {
    const root = document.getElementById(rootId);
    const el = root && root.querySelector(`[data-field-key="${fieldKey}"]`);
    return !!el && el.classList.contains('field-hidden');
}

/** 編集画面の「気になる部位」の選択肢を、新規入力の #body-areas-grid から写す（一覧を index.html の1か所に保つ） */
function initEditBodyAreasGrid() {
    const source = document.getElementById('body-areas-grid');
    const target = document.getElementById('edit-body-areas-grid');
    if (!source || !target || target.querySelector('input[type="checkbox"]')) return;
    source.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = cb.value;
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + cb.value));
        target.appendChild(label);
    });
}

/**
 * 編集画面のチェックから部位を集める。選択肢に無い部位（取り込みで入ったもの）は、画面で直せないので元のまま後ろに残す
 * @returns {string[]|null} 選択肢が画面に無いときは null（元の値を保つ）
 */
function collectEditBodyAreas(originalAreas) {
    const boxes = [...document.querySelectorAll('#edit-body-areas-grid input[type="checkbox"]')];
    if (boxes.length === 0) return null;
    const choices = new Set(boxes.map(cb => cb.value));
    const checked = boxes.filter(cb => cb.checked).map(cb => cb.value);
    const others = (Array.isArray(originalAreas) ? originalAreas : []).filter(a => !choices.has(a));
    return [...checked, ...others];
}

async function saveRecord_handler() {
    return runExclusive('save-record', 'save-record-btn', saveRecordInner);
}

async function saveRecordInner() {
    if (!selectedCustomerId) {
        showMessage('record-message', '顧客を選択してください', 'error');
        return;
    }

    const visitedAt = document.getElementById('input-visited-at').value;
    const chiefComplaint = document.getElementById('input-chief-complaint').value.trim();
    const bodyFindings = document.getElementById('input-body-findings').value.trim();
    const treatmentContent = document.getElementById('input-treatment-content').value.trim();
    const afterNotes = document.getElementById('input-after-notes').value.trim();
    // 表示設定で隠れている項目は、隠す前に入っていた値を保存しない（見えていない値を記録へ入れない）
    const hidden = (name) => isFieldHiddenIn('tab-treatment', `treatment.${name}`);
    const menuSelect = document.getElementById('input-treatment-menu');
    const menuHidden = hidden('menu');
    const treatmentMenuId = menuHidden ? null : (menuSelect.value || null);
    const treatmentMenu = !menuHidden && menuSelect.selectedIndex > 0 ? menuSelect.options[menuSelect.selectedIndex].textContent : null;
    const duration = hidden('duration') ? '' : document.getElementById('input-duration').value;

    const conditionHidden = hidden('bodyCondition');
    const painLevel = conditionHidden ? 0 : document.getElementById('input-pain-level').value;
    const stiffnessLevel = conditionHidden ? 0 : document.getElementById('input-stiffness-level').value;
    const fatigueLevel = conditionHidden ? 0 : document.getElementById('input-fatigue-level').value;
    const areas = conditionHidden ? [] : collectBodyAreas();
    const conditionNotes = conditionHidden ? null : (document.getElementById('input-condition-notes').value.trim() || null);

    const recordValidation = validateTreatmentRecord({
        chiefComplaint, bodyFindings, treatmentContent, afterNotes
    });
    if (!recordValidation.valid) {
        showMessage('record-message', recordValidation.errors[0], 'error');
        return;
    }

    const conditionValidation = validateBodyCondition({
        painLevel, stiffnessLevel, fatigueLevel, areas, notes: conditionNotes
    });
    if (!conditionValidation.valid) {
        showMessage('record-message', conditionValidation.errors[0], 'error');
        return;
    }

    const durationError = validateDuration(duration);
    if (durationError) {
        showMessage('record-message', durationError, 'error');
        return;
    }

    const now = new Date().toISOString();
    const record = {
        id: generateUUID(),
        customerId: selectedCustomerId,
        visitedAt: visitedAt ? new Date(visitedAt).toISOString() : now,
        chiefComplaint: chiefComplaint || null,
        bodyFindings: bodyFindings || null,
        treatmentContent: treatmentContent || null,
        afterNotes: afterNotes || null,
        treatmentMenuId,
        treatmentMenu,
        duration: duration ? Number(duration) : null,
        bodyCondition: {
            painLevel: Number(painLevel),
            stiffnessLevel: Number(stiffnessLevel),
            fatigueLevel: Number(fatigueLevel),
            areas,
            notes: conditionNotes
        },
        createdAt: now,
        updatedAt: now
    };

    try {
        await runWriteTx([TREATMENT_RECORDS_STORE, MEDIA_STORE], (tx) => {
            tx.objectStore(TREATMENT_RECORDS_STORE).add(record);
            // 写真が隠れているときは、隠す前に選んだ写真も保存しない
            if (!hidden('photo')) enqueueMediaChanges(tx, record.id, 'treatment_record', 'treatment_record');
        });
        clearMediaStaging('treatment_record');
        showMessage('record-message', '施術記録を保存しました', 'success');
        resetTreatmentForm();
        await loadRecentRecords();
        showPrevAfterNotesHint();
    } catch (error) {
        showMessage('record-message', '保存に失敗しました: ' + error.message, 'error');
    }
}

async function loadRecentRecords() {
    if (!selectedCustomerId) return;

    const records = await getByIndex('treatment_records', 'customerId', selectedCustomerId);
    records.sort((a, b) => new Date(b.visitedAt) - new Date(a.visitedAt));
    const recent = records.slice(0, 3);

    const container = document.getElementById('recent-records-list');

    if (recent.length === 0) {
        container.innerHTML = '<div class="empty-state"><p>まだ施術記録がありません</p></div>';
        return;
    }

    for (const r of recent) {
        r._media = await getMediaByParent(r.id, 'treatment_record');
    }
    container.innerHTML = recent.map(r => renderRecentRecord(r)).join('');
    applyDisplaySettings(await loadDisplaySettings());
}

function renderRecentRecord(record) {
    const bc = record.bodyCondition || {};

    let conditionHtml = '';
    if (toIntText(bc.painLevel) && Number(bc.painLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-pain">痛み ${toIntText(bc.painLevel)}/10</span>`;
    }
    if (toIntText(bc.stiffnessLevel) && Number(bc.stiffnessLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-stiffness">凝り ${toIntText(bc.stiffnessLevel)}/10</span>`;
    }
    if (toIntText(bc.fatigueLevel) && Number(bc.fatigueLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-fatigue">疲労 ${toIntText(bc.fatigueLevel)}/10</span>`;
    }
    if (Array.isArray(bc.areas) && bc.areas.length > 0) {
        conditionHtml += `<span class="condition-tag condition-areas">${bc.areas.map(a => escapeHtml(a)).join('・')}</span>`;
    }

    let treatmentSummary = '';
    if (record.chiefComplaint) treatmentSummary += `<div class="treatment-summary-item"><span class="treatment-label treatment-chief">主訴</span> ${escapeHtml(record.chiefComplaint)}</div>`;
    if (record.bodyFindings) treatmentSummary += `<div class="treatment-summary-item"><span class="treatment-label treatment-findings">所見</span> ${escapeHtml(record.bodyFindings)}</div>`;
    if (record.treatmentContent) treatmentSummary += `<div class="treatment-summary-item"><span class="treatment-label treatment-content">施術</span> ${escapeHtml(record.treatmentContent)}</div>`;
    if (record.afterNotes) treatmentSummary += `<div class="treatment-summary-item"><span class="treatment-label treatment-after">後記</span> ${escapeHtml(record.afterNotes)}</div>`;

    const menuHtml = record.treatmentMenu
        ? `<span class="menu-badge">${escapeHtml(record.treatmentMenu)}${toIntText(record.duration) ? ` (${toIntText(record.duration)}分)` : ''}</span>`
        : '';

    const mediaHtml = (record._media && record._media.length > 0)
        ? `<div class="media-inline-thumbs" data-field-key="treatment.photo">${record._media.map(m =>
            savedMediaImgHtml(m, 'media-inline-thumb')
        ).join('')}</div>`
        : '';

    const rid = escapeHtml(record.id);
    return `<div class="recent-record-card" data-record-id="${rid}">
        <div class="record-header">
            <span class="record-date">${formatDateTime(record.visitedAt)}</span>
            ${menuHtml}
            <div class="record-actions">
                <button class="btn btn-sm btn-secondary" data-action="record-detail" data-record-id="${rid}">詳細</button>
                <button class="btn btn-sm btn-primary" data-action="record-edit" data-record-id="${rid}">編集</button>
                <button class="btn btn-sm btn-danger" data-action="record-delete" data-record-id="${rid}">削除</button>
            </div>
        </div>
        <div class="record-condition">${conditionHtml}</div>
        <div class="record-treatment">${treatmentSummary}</div>
        ${mediaHtml}
    </div>`;
}

async function openRecordDetail(recordId) {
    const record = await getFromStore('treatment_records', recordId);
    if (!record) return;

    const media = await getMediaByParent(recordId, 'treatment_record');
    const bc = record.bodyCondition || {};

    let html = '<div class="detail-content">';
    html += detailRow('施術日時', formatDateTime(record.visitedAt));
    html += detailRow('メニュー', record.treatmentMenu || '', 'treatment.menu');
    html += detailRow('施術時間', toIntText(record.duration) ? `${toIntText(record.duration)}分` : '', 'treatment.duration');
    html += detailRow('主訴', record.chiefComplaint || '', 'treatment.chief');
    html += detailRow('所見', record.bodyFindings || '', 'treatment.findings');
    html += detailRow('施術内容', record.treatmentContent || '', 'treatment.content');
    html += detailRow('施術後メモ', record.afterNotes || '', 'treatment.after');

    // 体調レベル
    let conditionHtml = '';
    if (toIntText(bc.painLevel) && Number(bc.painLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-pain">痛み ${toIntText(bc.painLevel)}/10</span>`;
    }
    if (toIntText(bc.stiffnessLevel) && Number(bc.stiffnessLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-stiffness">凝り ${toIntText(bc.stiffnessLevel)}/10</span>`;
    }
    if (toIntText(bc.fatigueLevel) && Number(bc.fatigueLevel) > 0) {
        conditionHtml += `<span class="condition-tag condition-fatigue">疲労 ${toIntText(bc.fatigueLevel)}/10</span>`;
    }
    if (Array.isArray(bc.areas) && bc.areas.length > 0) {
        conditionHtml += `<span class="condition-tag condition-areas">${bc.areas.map(a => escapeHtml(a)).join('・')}</span>`;
    }
    if (bc.notes) {
        conditionHtml += `<div class="condition-notes-text">${escapeHtml(bc.notes)}</div>`;
    }
    if (conditionHtml) {
        html += `<div class="detail-row" data-field-key="treatment.bodyCondition">
            <dt>${escapeHtml('体調')}</dt>
            <dd>${conditionHtml}</dd>
        </div>`;
    }

    // 写真
    if (media.length > 0) {
        html += `<div class="detail-row" data-field-key="treatment.photo">
            <dt>${escapeHtml('写真')}</dt>
            <dd><div class="media-inline-thumbs">${media.map(m =>
                savedMediaImgHtml(m, 'media-inline-thumb')
            ).join('')}</div></dd>
        </div>`;
    }

    html += '</div>';

    const overlay = document.getElementById('record-detail-overlay');
    if (!overlay) return;
    overlay.dataset.recordId = recordId;
    document.getElementById('record-detail-body').innerHTML = html;
    overlay.classList.add('show');
    applyDisplaySettings(await loadDisplaySettings());
}

function handleTimelineClick(entry, event) {
    if (event.target.closest('.timeline-actions')) return;
    if (event.target.closest('.media-inline-thumb')) return;

    const isExpanded = entry.classList.contains('expanded');
    const clickedHeader = event.target.closest('.timeline-entry-header');

    if (!isExpanded) {
        entry.classList.add('expanded');
    } else if (clickedHeader) {
        entry.classList.remove('expanded');
    } else {
        openRecordDetail(entry.dataset.id);
    }
}

async function openEditRecord(recordId) {
    const record = await getFromStore('treatment_records', recordId);
    if (!record) return;

    const bc = record.bodyCondition || {};

    document.getElementById('edit-record-id').value = record.id;
    document.getElementById('edit-visited-at').value = formatDateTimeLocal(new Date(record.visitedAt));
    document.getElementById('edit-chief-complaint').value = record.chiefComplaint || '';
    document.getElementById('edit-body-findings').value = record.bodyFindings || '';
    document.getElementById('edit-treatment-content').value = record.treatmentContent || '';
    document.getElementById('edit-after-notes').value = record.afterNotes || '';

    // メニュードロップダウンの復元
    const editMenuSelect = document.getElementById('edit-treatment-menu');
    const menus = await loadTreatmentMenus();
    editMenuSelect._menuCache = menus;
    // id で見つからなければ名前で探す（取り込みでメニューの id が変わった記録でも、メニューを失わない）
    let matchId = record.treatmentMenuId && menus.some(m => m.id === record.treatmentMenuId)
        ? record.treatmentMenuId : null;
    if (!matchId && record.treatmentMenu) {
        const match = menus.find(m => m.name === record.treatmentMenu);
        if (match) matchId = match.id;
    }
    populateMenuDropdown('edit-treatment-menu', matchId);

    document.getElementById('edit-duration').value = record.duration != null ? record.duration : '';
    document.getElementById('edit-pain-level').value = bc.painLevel != null ? bc.painLevel : '';
    document.getElementById('edit-stiffness-level').value = bc.stiffnessLevel != null ? bc.stiffnessLevel : '';
    document.getElementById('edit-fatigue-level').value = bc.fatigueLevel != null ? bc.fatigueLevel : '';
    const recordAreas = new Set(Array.isArray(bc.areas) ? bc.areas : []);
    document.querySelectorAll('#edit-body-areas-grid input[type="checkbox"]').forEach(cb => {
        cb.checked = recordAreas.has(cb.value);
    });
    // 旧い HTML がキャッシュに残っていて欄が無いときは、保存でも元の値を保つ
    const editConditionNotes = document.getElementById('edit-condition-notes');
    if (editConditionNotes) editConditionNotes.value = bc.notes || '';

    // 写真読み込み
    clearMediaStaging('edit_treatment_record');
    const editMediaArea = document.getElementById('edit-record-media-area');
    if (editMediaArea) {
        const recordMedia = await getMediaByParent(record.id, 'treatment_record');
        renderSavedMedia(recordMedia, editMediaArea);
    }

    document.getElementById('edit-record-overlay').classList.add('show');
}

async function saveEditRecord(event) {
    event.preventDefault();
    return runExclusive('save-edit-record', 'edit-record-save', saveEditRecordInner);
}

async function saveEditRecordInner() {
    const id = document.getElementById('edit-record-id').value;
    const original = await getFromStore('treatment_records', id);
    if (!original) return;

    const visitedAt = document.getElementById('edit-visited-at').value;
    const chiefComplaint = document.getElementById('edit-chief-complaint').value.trim();
    const bodyFindings = document.getElementById('edit-body-findings').value.trim();
    const treatmentContent = document.getElementById('edit-treatment-content').value.trim();
    const afterNotes = document.getElementById('edit-after-notes').value.trim();
    const editMenuSelect = document.getElementById('edit-treatment-menu');
    const treatmentMenuId = editMenuSelect.value || null;
    const treatmentMenu = editMenuSelect.selectedIndex > 0 ? editMenuSelect.options[editMenuSelect.selectedIndex].textContent : null;
    const duration = document.getElementById('edit-duration').value;
    const painLevel = document.getElementById('edit-pain-level').value;
    const stiffnessLevel = document.getElementById('edit-stiffness-level').value;
    const fatigueLevel = document.getElementById('edit-fatigue-level').value;

    // 表示設定で隠れている項目は、画面の値を使わず元の記録の値をそのまま保つ
    const hidden = (name) => isFieldHiddenIn('edit-record-overlay', `treatment.${name}`);
    const menuHidden = hidden('menu');
    const durationHidden = hidden('duration');
    const conditionHidden = hidden('bodyCondition');
    const photoHidden = hidden('photo');
    const originalCondition = original.bodyCondition || {};
    const editedAreas = conditionHidden ? null : collectEditBodyAreas(originalCondition.areas);
    // 欄が無い（旧い HTML）ときは undefined にして、元の値を保つ
    const notesEl = document.getElementById('edit-condition-notes');
    const editedNotes = conditionHidden || !notesEl ? undefined : (notesEl.value.trim() || null);

    const recordValidation = validateTreatmentRecord({
        chiefComplaint, bodyFindings, treatmentContent, afterNotes
    });
    if (!recordValidation.valid) {
        showMessage(null, recordValidation.errors[0], 'error');
        return;
    }

    if (!conditionHidden) {
        // 新規保存と同じ検証（部位は取り込みとも同じ規則）
        const conditionValidation = validateBodyCondition({
            painLevel, stiffnessLevel, fatigueLevel, areas: editedAreas, notes: editedNotes
        });
        if (!conditionValidation.valid) {
            showMessage(null, conditionValidation.errors[0], 'error');
            return;
        }
    }

    if (!durationHidden) {
        const durationError = validateDuration(duration);
        if (durationError) {
            showMessage(null, durationError, 'error');
            return;
        }
    }

    const updated = {
        ...original,
        visitedAt: visitedAt ? new Date(visitedAt).toISOString() : original.visitedAt,
        chiefComplaint: chiefComplaint || null,
        bodyFindings: bodyFindings || null,
        treatmentContent: treatmentContent || null,
        afterNotes: afterNotes || null,
        updatedAt: new Date().toISOString()
    };
    if (!menuHidden) {
        updated.treatmentMenuId = treatmentMenuId;
        updated.treatmentMenu = treatmentMenu;
    }
    if (!durationHidden) {
        updated.duration = duration ? Number(duration) : null;
    }
    if (!conditionHidden) {
        updated.bodyCondition = {
            painLevel: painLevel !== '' ? Number(painLevel) : originalCondition.painLevel || 0,
            stiffnessLevel: stiffnessLevel !== '' ? Number(stiffnessLevel) : originalCondition.stiffnessLevel || 0,
            fatigueLevel: fatigueLevel !== '' ? Number(fatigueLevel) : originalCondition.fatigueLevel || 0,
            areas: editedAreas || originalCondition.areas || [],
            notes: editedNotes !== undefined ? editedNotes : (originalCondition.notes || null)
        };
    }

    try {
        await runWriteTx([TREATMENT_RECORDS_STORE, MEDIA_STORE], (tx) => {
            tx.objectStore(TREATMENT_RECORDS_STORE).put(updated);
            // 写真が隠れているときは、画面で触れないので写真を変えない
            if (!photoHidden) enqueueMediaChanges(tx, id, 'treatment_record', 'edit_treatment_record');
        });
        clearMediaStaging('edit_treatment_record');
        document.getElementById('edit-record-overlay').classList.remove('show');
        await loadRecentRecords();
        await loadHistory();
    } catch (error) {
        showMessage(null, '更新に失敗しました: ' + error.message, 'error');
    }
}

async function deleteRecord(recordId) {
    const ok = await showConfirm('記録の削除', 'この施術記録を削除しますか？', '削除', 'btn-danger');
    if (!ok) return;

    try {
        // 記録と写真を1つのトランザクションで消す（途中で失敗したら何も消さない）
        await runWriteTx([TREATMENT_RECORDS_STORE, MEDIA_STORE], (tx) => {
            enqueueRecordDelete(tx, recordId);
        });
        await loadRecentRecords();
        await loadHistory();
        showPrevAfterNotesHint();
    } catch (error) {
        showMessage('record-message', '削除に失敗しました: ' + error.message, 'error');
    }
}

function resetTreatmentForm() {
    document.getElementById('input-chief-complaint').value = '';
    document.getElementById('input-body-findings').value = '';
    document.getElementById('input-treatment-content').value = '';
    document.getElementById('input-after-notes').value = '';
    document.getElementById('input-treatment-menu').value = '';
    document.getElementById('input-duration').value = '';
    refreshMenuDropdowns();
    document.getElementById('input-pain-level').value = 0;
    document.getElementById('input-stiffness-level').value = 0;
    document.getElementById('input-fatigue-level').value = 0;
    document.getElementById('pain-level-display').textContent = '0';
    document.getElementById('stiffness-level-display').textContent = '0';
    document.getElementById('fatigue-level-display').textContent = '0';
    document.getElementById('input-condition-notes').value = '';
    document.querySelectorAll('#body-areas-grid input[type="checkbox"]').forEach(cb => cb.checked = false);
    document.getElementById('input-visited-at').value = formatDateTimeLocal(new Date());
    clearMediaStaging('treatment_record');
    const recordMediaGrid = document.querySelector('#record-media-area .media-thumb-grid');
    if (recordMediaGrid) recordMediaGrid.innerHTML = '';
}

async function showPrevAfterNotesHint() {
    const hintEl = document.getElementById('prev-after-notes-hint');
    if (!selectedCustomerId) {
        hintEl.style.display = 'none';
        return;
    }

    const records = await getByIndex('treatment_records', 'customerId', selectedCustomerId);
    records.sort((a, b) => new Date(b.visitedAt) - new Date(a.visitedAt));

    if (records.length > 0 && records[0].afterNotes) {
        hintEl.innerHTML = `<strong>前回の施術後メモ:</strong> ${escapeHtml(records[0].afterNotes)}`;
        hintEl.style.display = 'block';
    } else {
        hintEl.style.display = 'none';
    }
}

// ===== タブナビゲーション =====

function initTabs() {
    document.querySelectorAll('#tab-nav button').forEach(btn => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
}

/**
 * タブを切り替え、そのタブの描き直しを終えるまで待つ。終えたら body の tabSwitchSeq を進める
 * @param {string} tabId
 */
async function switchTab(tabId) {
    const panel = document.getElementById(`tab-${tabId}`);
    if (!panel) return;
    document.querySelectorAll('#tab-nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === tabId));
    document.querySelectorAll('.tab-content').forEach(tc => tc.classList.remove('active'));
    panel.classList.add('active');
    try {
        if (tabId === 'treatment' && selectedCustomerId) await refreshTreatmentTab();
        if (tabId === 'history' && selectedCustomerId) await loadHistory();
    } finally {
        markRendered(document.body, 'tabSwitchSeq');
    }
}

// ===== 数値入力フォーカス時全選択 =====

function initSelectOnFocus() {
    document.querySelectorAll('input[type="number"], textarea').forEach(el => {
        el.addEventListener('focus', () => el.select());
    });
}

// ===== 体調レベルスライダー初期化 =====

function initLevelSliders() {
    const sliders = [
        { slider: 'input-pain-level', display: 'pain-level-display' },
        { slider: 'input-stiffness-level', display: 'stiffness-level-display' },
        { slider: 'input-fatigue-level', display: 'fatigue-level-display' }
    ];

    sliders.forEach(({ slider, display }) => {
        const sliderEl = document.getElementById(slider);
        const displayEl = document.getElementById(display);
        if (sliderEl && displayEl) {
            sliderEl.addEventListener('input', () => {
                displayEl.textContent = sliderEl.value;
            });
        }
    });
}

// ============================================================
// History Timeline
// ============================================================

async function loadHistory() {
    if (!selectedCustomerId) return;

    const container = document.getElementById('timeline-container');
    const paginationEl = document.getElementById('timeline-pagination');
    if (!container) return;

    try {
        await renderHistory(container, paginationEl);
    } finally {
        markRendered(container, 'renderSeq');
    }
}

async function renderHistory(container, paginationEl) {
    try {
        const records = await getRecordsByCustomer(selectedCustomerId);

        const events = [];
        for (const r of records) {
            r._media = await getMediaByParent(r.id, 'treatment_record');
            events.push({
                type: 'treatment_record',
                date: r.visitedAt,
                data: r
            });
        }

        events.sort((a, b) => {
            const diff = new Date(b.date) - new Date(a.date);
            return historySortDesc ? diff : -diff;
        });

        if (events.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>履歴がありません</p></div>';
            if (paginationEl) paginationEl.innerHTML = '';
            return;
        }

        const totalPages = Math.ceil(events.length / HISTORY_PAGE_SIZE);
        if (historyPage > totalPages) historyPage = totalPages;
        if (historyPage < 1) historyPage = 1;

        const startIdx = (historyPage - 1) * HISTORY_PAGE_SIZE;
        const pageEvents = events.slice(startIdx, startIdx + HISTORY_PAGE_SIZE);

        const groups = {};
        for (const ev of pageEvents) {
            const d = new Date(ev.date);
            const monthKey = `${d.getFullYear()}年${d.getMonth() + 1}月`;
            if (!groups[monthKey]) groups[monthKey] = [];
            groups[monthKey].push(ev);
        }

        let html = '';
        for (const [monthLabel, entries] of Object.entries(groups)) {
            html += `<div class="timeline-month-group">`;
            html += `<div class="timeline-month-label">${escapeHtml(monthLabel)}</div>`;
            for (const entry of entries) {
                html += renderTimelineEntry(entry);
            }
            html += `</div>`;
        }

        container.innerHTML = html;
        renderTimelinePagination(totalPages);
        applyDisplaySettings(await loadDisplaySettings());
    } catch (e) {
        container.innerHTML = '<div class="empty-state"><p>履歴の読み込みに失敗しました</p></div>';
    }
}

function renderTimelineEntry(entry) {
    const dateStr = formatDateTime(entry.date);

    if (entry.type === 'treatment_record') {
        const r = entry.data;
        const chief = typeof r.chiefComplaint === 'string' ? r.chiefComplaint : '';
        const chiefSummary = chief
            ? escapeHtml(chief.substring(0, 50)) + (chief.length > 50 ? '...' : '')
            : '';

        const bc = r.bodyCondition || {};
        let conditionParts = [];
        if (Number(bc.painLevel) > 0) conditionParts.push(`痛み:${toIntText(bc.painLevel)}`);
        if (Number(bc.stiffnessLevel) > 0) conditionParts.push(`凝り:${toIntText(bc.stiffnessLevel)}`);
        if (Number(bc.fatigueLevel) > 0) conditionParts.push(`疲労:${toIntText(bc.fatigueLevel)}`);
        const conditionSummary = conditionParts.length > 0 ? conditionParts.join(' / ') : '';

        const menuBadge = r.treatmentMenu
            ? `<span class="menu-badge">${escapeHtml(r.treatmentMenu)}${toIntText(r.duration) ? ` (${toIntText(r.duration)}分)` : ''}</span>`
            : '';

        const recordMediaHtml = (r._media && r._media.length > 0)
            ? `<div class="media-inline-thumbs" data-field-key="treatment.photo">${r._media.map(m =>
                savedMediaImgHtml(m, 'media-inline-thumb')
            ).join('')}</div>`
            : '';

        const rid = escapeHtml(r.id);
        return `<div class="timeline-entry timeline-treatment" data-id="${rid}" data-action="timeline-toggle">
            <div class="timeline-entry-header">
                <span class="timeline-date">${dateStr}</span>
                <span class="timeline-type-label">施術記録</span>
                ${menuBadge}
            </div>
            <div class="timeline-entry-body">
                ${chiefSummary ? `<div class="timeline-chief"><strong>主訴:</strong> ${chiefSummary}</div>` : ''}
                ${conditionSummary ? `<div class="timeline-condition">${escapeHtml(conditionSummary)}</div>` : ''}
                ${typeof r.treatmentContent === 'string' && r.treatmentContent ? `<div class="timeline-treatment-content"><strong>施術:</strong> ${escapeHtml(r.treatmentContent.substring(0, 80))}</div>` : ''}
                ${recordMediaHtml}
                <div class="timeline-actions">
                    <button class="btn btn-sm btn-secondary" data-action="record-detail" data-record-id="${rid}">詳細</button>
                    <button class="btn btn-sm btn-primary" data-action="record-edit" data-record-id="${rid}">編集</button>
                    <button class="btn btn-sm btn-danger" data-action="record-delete" data-record-id="${rid}">削除</button>
                </div>
            </div>
        </div>`;
    }

    return '';
}

function renderTimelinePagination(totalPages) {
    const paginationEl = document.getElementById('timeline-pagination');
    if (!paginationEl) return;

    if (totalPages <= 1) {
        paginationEl.innerHTML = '';
        return;
    }

    let html = '';
    html += `<button class="btn btn-sm" ${historyPage <= 1 ? 'disabled' : ''} data-action="history-page" data-page="${historyPage - 1}">&laquo;</button>`;

    const maxButtons = 5;
    let startPage = Math.max(1, historyPage - Math.floor(maxButtons / 2));
    let endPage = Math.min(totalPages, startPage + maxButtons - 1);
    if (endPage - startPage < maxButtons - 1) {
        startPage = Math.max(1, endPage - maxButtons + 1);
    }

    for (let i = startPage; i <= endPage; i++) {
        html += `<button class="btn btn-sm ${i === historyPage ? 'active' : ''}" data-action="history-page" data-page="${i}">${i}</button>`;
    }

    html += `<button class="btn btn-sm" ${historyPage >= totalPages ? 'disabled' : ''} data-action="history-page" data-page="${historyPage + 1}">&raquo;</button>`;

    paginationEl.innerHTML = html;
}

function initHistoryControls() {
    const sortBtn = document.getElementById('sort-toggle-btn');
    if (sortBtn) {
        sortBtn.addEventListener('click', () => {
            historySortDesc = !historySortDesc;
            historyPage = 1;
            loadHistory();
        });
    }
}

// ============================================================
// Export / Import
// ============================================================

async function exportData() {
    try {
        const customers = await getAllCustomers();
        // 顧客起点で集めると、顧客のいない記録が漏れるため全件を出す
        const allRecords = await getAllFromStore(TREATMENT_RECORDS_STORE);

        const allMedia = await getAllFromStore('media');
        const displaySettings = await loadDisplaySettings();
        const treatmentMenus = await loadTreatmentMenus();
        const imageSettings = await loadImageSettings();

        const data = {
            version: (window.APP_INFO || {}).version || '1.0.0',
            appName: 'smrm',
            exportedAt: new Date().toISOString(),
            customers: customers,
            treatmentRecords: allRecords,
            media: allMedia,
            displaySettings: displaySettings,
            treatmentMenus: treatmentMenus,
            imageSettings: imageSettings
        };

        const json = JSON.stringify(data, null, 2);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);

        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const filename = `smrm_export_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);

        saveLastExportAt();
        hideExportReminderBanner();
        const mediaCount = allMedia.length;
        showMessage('data-message', `${customers.length}件の顧客、${allRecords.length}件の記録、${mediaCount}件のメディアをエクスポートしました`, 'success');
    } catch (error) {
        showMessage('data-message', 'エクスポートに失敗しました: ' + error.message, 'error');
    }
}

/**
 * 進捗バー付きのトーストを出す。自動では消えないので、戻り値の dismiss() で必ず消すこと。
 * （インライン表示欄はトースト統一で廃止済み。要素IDに依存しない）
 */
function showProgressToast() {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = 'toast toast-progress';

    const body = document.createElement('div');
    body.className = 'toast-text';
    const text = document.createElement('span');
    text.className = 'progress-text';
    const barContainer = document.createElement('div');
    barContainer.className = 'progress-bar-container';
    const bar = document.createElement('div');
    bar.className = 'progress-bar-fill';
    barContainer.appendChild(bar);
    body.appendChild(text);
    body.appendChild(barContainer);
    toast.appendChild(body);

    if (container) addToast(toast, 'progress');

    return {
        update(label, pct) {
            text.textContent = label;
            bar.style.width = pct + '%';
        },
        dismiss() {
            dismissToast(toast);
        }
    };
}

async function performImport(data) {
    const progress = showProgressToast();
    try {
        return await importAllData(data, progress);
    } finally {
        progress.dismiss();
    }
}

/**
 * DB にある顧客・記録の id を添えてインポートデータを全件検証する
 * @returns {Promise<{valid: boolean, error?: string, data?: object}>}
 */
async function validateImportAgainstDb(raw) {
    const [customerIds, recordIds] = await Promise.all([
        getAllKeysFromStore(CUSTOMERS_STORE),
        getAllKeysFromStore(TREATMENT_RECORDS_STORE)
    ]);
    return validateImportData(raw, { existingCustomerIds: customerIds, existingRecordIds: recordIds });
}

/** 既存メニューへ取り込むメニューと、記録にだけ出てくるメニュー名を足す（既存の配列は変更しない） */
function buildMergedMenus(existingMenus, data) {
    const merged = mergeMenusByName(existingMenus.map(m => ({ ...m })), data.treatmentMenus || []);
    const knownMenuNames = new Set(merged.map(m => m.name));
    for (const r of data.treatmentRecords) {
        if (r.treatmentMenu && !knownMenuNames.has(r.treatmentMenu)) {
            const maxSort = merged.length > 0
                ? Math.max(...merged.map(m => typeof m.sortOrder === 'number' ? m.sortOrder : -1))
                : -1;
            merged.push({
                id: generateUUID(),
                name: r.treatmentMenu,
                defaultDuration: r.duration || null,
                sortOrder: maxSort + 1
            });
            knownMenuNames.add(r.treatmentMenu);
        }
    }
    return merged;
}

/**
 * 検証済み（validateImportData の data）のデータを、1つのトランザクションで全ストアへ書き込む。
 * 既存と同じ id はスキップする。それ以外の失敗はトランザクションごと取り消し、何も残さない。
 */
async function importAllData(data, progress) {
    const existingMenus = await loadTreatmentMenus();
    const mergedMenus = buildMergedMenus(existingMenus, data);
    const menusChanged = JSON.stringify(mergedMenus) !== JSON.stringify(existingMenus);
    // 記録のメニュー参照を、マージ後のメニューへ名前で付け替える。
    // マージで id を振り直したメニューを、記録が古い id のまま指していると、編集の保存で別のメニューに書き換わる
    const menuIdByName = new Map(mergedMenus.map(m => [m.name, m.id]));
    const menuIds = new Set(mergedMenus.map(m => m.id));
    // 取り込むメニューの「ファイルでの id → マージ後の id」（名前のない記録はこれで付け替える）
    const remappedMenuId = new Map((data.treatmentMenus || [])
        .filter(m => menuIdByName.has(m.name) && menuIdByName.get(m.name) !== m.id)
        .map(m => [m.id, menuIdByName.get(m.name)]));
    const incomingRecords = data.treatmentRecords.map(r => {
        if (r.treatmentMenu && menuIdByName.has(r.treatmentMenu)) {
            return { ...r, treatmentMenuId: menuIdByName.get(r.treatmentMenu) };
        }
        if (r.treatmentMenuId && remappedMenuId.has(r.treatmentMenuId)) {
            return { ...r, treatmentMenuId: remappedMenuId.get(r.treatmentMenuId) };
        }
        if (r.treatmentMenuId && !menuIds.has(r.treatmentMenuId)) {
            return { ...r, treatmentMenuId: null };
        }
        return r;
    });
    const incomingMedia = data.media || [];

    const totalItems = data.customers.length + incomingRecords.length + incomingMedia.length;
    let processedItems = 0;
    const updateProgress = (label) => {
        const pct = totalItems > 0 ? Math.round((processedItems / totalItems) * 100) : 0;
        progress.update(`${label}（${pct}%  ${processedItems.toLocaleString()} / ${totalItems.toLocaleString()}件）`, pct);
    };
    const onWritten = () => {
        processedItems++;
        if (processedItems % 200 === 0 || processedItems === totalItems) updateProgress('インポート中...');
    };

    updateProgress('インポート準備中...');
    const counts = { customers: 0, records: 0, media: 0 };
    let abortReason = null;
    try {
        await runWriteTx([CUSTOMERS_STORE, TREATMENT_RECORDS_STORE, MEDIA_STORE, APP_SETTINGS_STORE], (tx) => {
            // 既存の id は、書き込みと同じトランザクションの中で読む。
            // 確認ダイアログを待つ間に別のタブで親が消えていても、孤立したデータを残さない
            const keyRequests = [CUSTOMERS_STORE, TREATMENT_RECORDS_STORE, MEDIA_STORE]
                .map(name => tx.objectStore(name).getAllKeys());
            let pending = keyRequests.length;
            const writeAll = () => {
                const [customerKeys, recordKeys, mediaKeys] = keyRequests.map(r => new Set(r.result));
                const customerIds = new Set([...customerKeys, ...data.customers.map(c => c.id)]);
                const recordIds = new Set([...recordKeys, ...incomingRecords.map(r => r.id)]);
                const lostRecord = incomingRecords.find(r => !customerIds.has(r.customerId));
                const lostMedia = incomingMedia.find(m =>
                    !(m.parentType === 'customer' ? customerIds : recordIds).has(m.parentId));
                if (lostRecord || lostMedia) {
                    abortReason = new Error('取り込み先の顧客または施術記録が、確認の間に削除されました。もう一度インポートしてください');
                    tx.abort();
                    return;
                }
                const addNew = (storeName, items, existing, key) => {
                    const store = tx.objectStore(storeName);
                    for (const item of items) {
                        if (existing.has(item.id)) continue;   // 既存と同じ id はスキップ
                        store.add(item).onsuccess = onWritten;
                        counts[key]++;
                    }
                };
                addNew(CUSTOMERS_STORE, data.customers, customerKeys, 'customers');
                addNew(TREATMENT_RECORDS_STORE, incomingRecords, recordKeys, 'records');
                addNew(MEDIA_STORE, incomingMedia, mediaKeys, 'media');
                const settingsStore = tx.objectStore(APP_SETTINGS_STORE);
                if (menusChanged) settingsStore.put({ id: 'treatment_menus', menus: mergedMenus });
                if (data.displaySettings) settingsStore.put(data.displaySettings);
                if (data.imageSettings) settingsStore.put(data.imageSettings);
            };
            for (const req of keyRequests) {
                req.onsuccess = () => { if (--pending === 0) writeAll(); };
            }
        });
    } catch (error) {
        throw abortReason || error;
    }

    if (data.displaySettings) await initDisplaySettings();
    if (data.imageSettings) await initImageSettings();
    await initMenuSettings();
    await refreshMenuDropdowns();

    return { importedCustomers: counts.customers, importedRecords: counts.records, importedMedia: counts.media };
}

async function importData(event) {
    const input = event.target;
    const file = input.files[0];
    if (!file) return;

    try {
        const sizeError = checkImportFileSize(file.size);
        if (sizeError) throw new Error(sizeError);

        const text = await file.text();
        let raw;
        try {
            raw = JSON.parse(text);
        } catch (e) {
            throw new Error('JSONとして読めません');
        }

        const validation = await validateImportAgainstDb(raw);
        if (!validation.valid) {
            throw new Error(validation.error);
        }
        const data = validation.data;

        const cCount = data.customers.length;
        const rCount = data.treatmentRecords.length;
        const mCount = data.media.length;

        const confirmed = await showConfirm(
            'データのインポート',
            `${cCount}件の顧客、${rCount}件の施術記録` +
            (mCount > 0 ? `、${mCount}件のメディア` : '') +
            `を読み込みます。既存データとマージされます。`,
            'インポート',
            'btn-primary'
        );
        if (!confirmed) {
            input.value = '';
            return;
        }

        const result = await performImport(data);

        showMessage('data-message',
            `インポート完了: 顧客${result.importedCustomers}件、記録${result.importedRecords}件` +
            (result.importedMedia > 0 ? `、メディア${result.importedMedia}件` : ''),
            'success'
        );

        await renderCustomerList();
    } catch (error) {
        console.error('[SMRM] import failed:', error);
        showMessage('data-message', 'インポートに失敗しました（何も取り込んでいません）:\n' + error.message, 'error');
    }

    input.value = '';
}

function updateSampleImportAvailability() {
    const btn = document.getElementById('import-sample-btn');
    const note = document.getElementById('sample-data-offline-note');
    if (!btn || !note) return;

    if (navigator.onLine) {
        btn.disabled = false;
        note.style.display = 'none';
    } else {
        btn.disabled = true;
        note.style.display = 'block';
    }
}

async function importSampleData() {
    const btn = document.getElementById('import-sample-btn');
    const msgId = 'sample-data-message';

    if (!navigator.onLine) {
        showMessage(msgId, 'オフライン環境ではサンプルデータをインポートできません。', 'error');
        return;
    }

    const confirmed = await showConfirm(
        'サンプルデータのインポート',
        'サンプルデータ（顧客100名、施術記録10,000件）をダウンロードしてインポートします。既存データとマージされます。',
        'インポート',
        'btn-primary'
    );
    if (!confirmed) return;

    btn.disabled = true;
    try {
        showMessage(msgId, 'サンプルデータをダウンロード中...', 'info');

        const response = await fetch('/sample_data.json');
        if (!response.ok) {
            throw new Error(`ダウンロードに失敗しました (HTTP ${response.status})`);
        }

        const raw = await response.json();

        const validation = await validateImportAgainstDb(raw);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        const result = await performImport(validation.data);

        showMessage(msgId,
            `インポート完了: 顧客${result.importedCustomers}件、記録${result.importedRecords}件` +
            (result.importedMedia > 0 ? `、メディア${result.importedMedia}件` : ''),
            'success'
        );

        await renderCustomerList();
    } catch (error) {
        showMessage(msgId, 'サンプルデータのインポートに失敗しました: ' + error.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

/**
 * 全データ削除の後、画面とメモリに残ったカルテを消す（選択・表示・フォーム・写真バッファ・オーバーレイ）
 */
function resetViewAfterDeleteAll() {
    deselectCustomer();
    historyPage = 1;
    customerSearchIndex = new Map();
    ['selected-customer-bar', 'history-customer-bar', 'recent-records-list', 'timeline-container',
        'timeline-pagination', 'prev-after-notes-hint', 'allergy-warning',
        'customer-detail-body', 'record-detail-body'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    });
    const hint = document.getElementById('prev-after-notes-hint');
    if (hint) hint.style.display = 'none';
    resetTreatmentForm();
    const customerForm = document.getElementById('customer-form');
    if (customerForm) customerForm.reset();
    const editForm = document.getElementById('edit-record-form');
    if (editForm) editForm.reset();
    ['allergy-list-form', 'history-list-form'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = '';
    });
    document.querySelectorAll('.media-attach-area .media-thumb-grid').forEach(grid => { grid.innerHTML = ''; });
    Object.keys(mediaStagingBuffers).forEach(key => clearMediaStaging(key));
    ['customer-form-overlay', 'edit-record-overlay', 'record-detail-overlay', 'customer-detail-overlay'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.classList.remove('show');
            delete el.dataset.customerId;
            delete el.dataset.recordId;
        }
    });
    closeLightbox();
    const search = document.getElementById('customer-search');
    if (search) search.value = '';
}

async function deleteAllData() {
    const confirmed = await showConfirm('全データ削除', '全てのデータを削除します。この操作は取り消せません。本当に削除しますか？');
    if (!confirmed) return;

    try {
        const db = await openDB();

        const stores = [CUSTOMERS_STORE, TREATMENT_RECORDS_STORE, MEDIA_STORE, APP_SETTINGS_STORE];
        await new Promise((resolve, reject) => {
            const tx = db.transaction(stores, 'readwrite');
            for (const storeName of stores) {
                tx.objectStore(storeName).clear();
            }
            tx.oncomplete = () => resolve();
            tx.onerror = (event) => reject(event.target.error);
        });

        resetViewAfterDeleteAll();

        await renderCustomerList();
        await initDisplaySettings();
        await initImageSettings();
        await initMenuSettings();
        await refreshMenuDropdowns();

        showMessage('data-message', '全データを削除しました', 'success');
    } catch (error) {
        showMessage('data-message', 'データ削除に失敗しました: ' + error.message, 'error');
    }
}

// ============================================================
// PWA
// ============================================================

let swRegistration = null;
let lastUpdateCheck = 0;
const UPDATE_CHECK_THROTTLE_MS = 30000;
/** Service Worker が版を答えるまでの期限（答えない＝版を持たない古い SW） */
const SW_VERSION_REPLY_TIMEOUT_MS = 3000;
/** 取り込み中の新しい Service Worker が有効になるまでの期限 */
const SW_ACTIVATE_TIMEOUT_MS = 60000;
const UPDATE_STATUS_CLEAR_MS = 3000;

/**
 * 案内を出すかは「この画面の版」と「有効な Service Worker の版」が食い違っているかだけで決める。
 * 以前は Service Worker の出来事（updatefound・controllerchange）が起きたときだけ案内を出していたため、
 * 案内を閉じたあとや、初めて開いた画面のまま裏で新しい版が入ったときに、古い版のまま「最新」と言っていた。
 */
async function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;

    try {
        swRegistration = await navigator.serviceWorker.register('/sw.js');

        swRegistration.addEventListener('updatefound', () => {
            const newWorker = swRegistration.installing;
            if (newWorker) {
                newWorker.addEventListener('statechange', () => {
                    if (newWorker.state === 'activated') refreshUpdateBanner();
                });
            }
        });

        navigator.serviceWorker.addEventListener('controllerchange', () => {
            refreshUpdateBanner();
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                throttledUpdateCheck();
            }
        });

        // 開いた時点で、別のタブなどで新しい版がもう有効になっていることがある
        refreshUpdateBanner();
    } catch (e) {
        // SW登録失敗は無視（HTTP環境等）
    }
}

function throttledUpdateCheck() {
    const now = Date.now();
    if (now - lastUpdateCheck < UPDATE_CHECK_THROTTLE_MS) return;
    lastUpdateCheck = now;
    if (swRegistration) {
        swRegistration.update().then(refreshUpdateBanner).catch(() => {});
    }
}

/**
 * Service Worker に版（CACHE_NAME）を聞く。答えない・送れないときは null
 * @param {ServiceWorker|null} worker
 * @returns {Promise<string|null>}
 */
function askWorkerVersion(worker) {
    if (!worker) return Promise.resolve(null);
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        const timer = setTimeout(() => resolve(null), SW_VERSION_REPLY_TIMEOUT_MS);
        channel.port1.onmessage = (event) => {
            clearTimeout(timer);
            resolve((event.data && event.data.version) || null);
        };
        try {
            worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
        } catch (e) {
            clearTimeout(timer);
            resolve(null);
        }
    });
}

/**
 * この画面が、有効な Service Worker の版より古いか（新しい版が有効になったのに、画面は古い版のまま動いている）
 * @returns {Promise<boolean>}
 */
async function isPageOutdated() {
    const own = (window.APP_INFO || {}).cacheName;
    if (!own || !swRegistration || !swRegistration.active) return false;
    const active = await askWorkerVersion(swRegistration.active);
    return !!active && active !== own;
}

/** 画面が古ければ案内を出す。古いかを返す */
async function refreshUpdateBanner() {
    const outdated = await isPageOutdated();
    if (outdated) showUpdateBanner();
    return outdated;
}

/**
 * 取り込み中・待機中の新しい Service Worker が有効になるまで待つ。
 * 取り込み中に読み直すと、まだ古い Service Worker が古い版を返すため。
 * @returns {Promise<'none'|'activated'|'failed'>} none: 待つものが無い / failed: 取り込みに失敗（redundant）か期限切れ
 */
function waitForPendingWorker() {
    const worker = swRegistration && (swRegistration.installing || swRegistration.waiting);
    if (!worker) return Promise.resolve('none');
    return new Promise((resolve) => {
        const finish = (result) => {
            clearTimeout(timer);
            worker.removeEventListener('statechange', onChange);
            resolve(result);
        };
        const onChange = () => {
            if (worker.state === 'activated') finish('activated');
            else if (worker.state === 'redundant') finish('failed');
            else if (worker.state === 'installed') worker.postMessage({ type: 'SKIP_WAITING' });
        };
        const timer = setTimeout(() => finish('failed'), SW_ACTIVATE_TIMEOUT_MS);
        worker.addEventListener('statechange', onChange);
        onChange();
    });
}

async function checkForUpdate() {
    const statusEl = document.getElementById('update-check-status');
    const setStatus = (text) => { if (statusEl) statusEl.textContent = text; };
    if (!swRegistration) {
        setStatus('Service Workerが未登録です');
        return;
    }

    const checkBtn = document.getElementById('check-update-btn');
    // 確認中にもう一度押させない（先の確認の結果が後から表示を書き換えないように）
    if (checkBtn) checkBtn.disabled = true;
    setStatus('確認中...');

    try {
        await swRegistration.update();
        if (swRegistration.installing || swRegistration.waiting) {
            setStatus('新しいバージョンを準備しています...');
            // 取り込みに失敗したのに、古い版どうしを比べて「最新」と言わない
            if (await waitForPendingWorker() === 'failed') throw new Error('新しいバージョンを取り込めませんでした');
        }
        if (await isPageOutdated()) {
            setStatus('新しいバージョンがあります。「今すぐ更新」を押してください');
            showUpdateBanner();
        } else {
            const text = '最新バージョンです';
            setStatus(text);
            setTimeout(() => {
                if (statusEl && statusEl.textContent === text) statusEl.textContent = '';
            }, UPDATE_STATUS_CLEAR_MS);
        }
    } catch (e) {
        setStatus('確認に失敗しました');
    } finally {
        if (checkBtn) checkBtn.disabled = false;
    }
}

/**
 * 「今すぐ更新」: 新しい Service Worker が有効になるのを待ってから読み直す（取り込み中に読み直すと古い版に戻る）。
 * 取り込みに失敗したら読み直さず、もう一度押せる状態に戻す
 */
async function applyUpdate() {
    const updateBtn = document.getElementById('update-banner-btn');
    const label = updateBtn ? updateBtn.textContent : '';
    if (updateBtn) {
        updateBtn.disabled = true;
        updateBtn.textContent = '更新しています...';
    }
    let result = 'none';
    try {
        result = await waitForPendingWorker();
    } catch (e) {
        result = 'failed';
    }
    if (result !== 'failed') {
        location.reload();
        return;
    }
    if (updateBtn) {
        updateBtn.disabled = false;
        updateBtn.textContent = label;
    }
    // 失敗は、押した場所（案内）の文言で知らせる
    setUpdateBannerText(UPDATE_BANNER_FAILED_TEXT);
}

const UPDATE_BANNER_TEXT = '新しいバージョンが利用可能です';
const UPDATE_BANNER_FAILED_TEXT = '新しいバージョンを取り込めませんでした。通信を確かめて、もう一度押してください';

function setUpdateBannerText(text) {
    const label = document.querySelector('#update-banner span');
    if (label) label.textContent = text;
}

function showUpdateBanner() {
    const banner = document.getElementById('update-banner');
    if (!banner) return;
    banner.style.display = 'flex';
    setUpdateBannerText(UPDATE_BANNER_TEXT);
}

function hideUpdateBanner() {
    const banner = document.getElementById('update-banner');
    if (banner) banner.style.display = 'none';
}

/**
 * いちばん上に開いている窓（.overlay.show）。重なりの順（z-index）が大きいほう、同じなら文書で後のほう
 */
function topOpenOverlay() {
    const open = [...document.querySelectorAll('.overlay.show')];
    if (open.length === 0) return null;
    const z = (el) => Number(getComputedStyle(el).zIndex) || 0;
    return open.reduce((top, el) => (z(el) >= z(top) ? el : top));
}

/**
 * トーストの入れ物の置き場所を決める。ふだんは上の枠（.app-top）の中、タブの並びの下の帯に置き、
 * 出ている間は枠が伸びて中身が下へずれる（題名・案内・タブを覆わない）。
 * 窓（.overlay）が開いている間は、いちばん上の窓の中、見出し（h3）のすぐ下の帯へ移す（入力欄より上。何も覆わない）。
 * 上から重ねると窓の見出しを覆い、枠の中のままだと窓の暗い幕の下に隠れる（2026-12-08）。窓を閉じれば枠の帯に戻る。
 * 自動で消える成功の知らせ（.toast-success）は入れ物の中でも画面の下に浮かせる（style.css）ので、帯の高さを変えない
 */
function placeToastHost() {
    const container = document.getElementById('toast-container');
    const top = document.querySelector('.app-top');
    if (!container || !top) return;
    const overlay = topOpenOverlay();
    if (!overlay) {
        if (container.parentElement !== top) top.appendChild(container);
        return;
    }
    const content = overlay.querySelector('.overlay-content, .media-lightbox-content') || overlay;
    const heading = content.querySelector(':scope > h3');
    if (heading) {
        if (heading.nextElementSibling !== container) heading.after(container);
    } else if (content.firstElementChild !== container) {
        content.prepend(container);
    }
}

/** 重なる窓の開け閉め（.overlay の show）を見張り、トーストの置き場所を合わせる */
function initToastHost() {
    const overlays = document.querySelectorAll('.overlay');
    const observer = new MutationObserver(placeToastHost);
    overlays.forEach((el) => observer.observe(el, { attributes: true, attributeFilter: ['class'] }));
    placeToastHost();
}

/**
 * トーストを入れ物に足す。読み上げの役割を付ける（誤りは alert、それ以外は status・polite）。
 * 窓の中の帯は窓の中身と一緒に送られるので、帯に出した知らせは見える所まで窓の中を送る
 */
function addToast(toast, type) {
    const container = document.getElementById('toast-container');
    if (type === 'error') {
        toast.setAttribute('role', 'alert');
    } else {
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');
    }
    container.appendChild(toast);
    if (type !== 'success' && container.closest('.overlay')) {
        container.scrollIntoView({ block: 'nearest' });
    }
    requestAnimationFrame(() => toast.classList.add('show'));
}

function initUpdateBanner() {
    const updateBtn = document.getElementById('update-banner-btn');
    if (updateBtn) {
        updateBtn.addEventListener('click', applyUpdate);
    }
    const closeBtn = document.getElementById('update-banner-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            hideUpdateBanner();
        });
    }
    const checkUpdateBtn = document.getElementById('check-update-btn');
    if (checkUpdateBtn) {
        checkUpdateBtn.addEventListener('click', checkForUpdate);
    }
}

// ============================================================
// Version Info + Scroll + URL tab
// ============================================================

function initVersionInfo() {
    const info = window.APP_INFO || {};

    const infoDisplay = document.getElementById('app-info-display');
    if (infoDisplay) {
        infoDisplay.textContent = `Build: ${info.buildTime || '---'}`;
    }

    const versionDetail = document.getElementById('app-version-info');
    if (versionDetail) {
        versionDetail.textContent = `Build: ${info.buildTime || '---'}`;
    }
}

function initScrollToTop() {
    try {
        const scrollToTop = () => {
            try {
                window.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
            } catch (e) {
                window.scrollTo(0, 0);
            }
        };
        const scrollTopBtn = document.getElementById('scroll-to-top-btn');
        if (scrollTopBtn) scrollTopBtn.addEventListener('click', scrollToTop);
        const appHeader = document.querySelector('.app-header');
        if (appHeader) appHeader.addEventListener('click', (e) => {
            // ヘッダー内のリンク（使い方）を押したときは先頭へ戻さない
            if (e.target.closest('a')) return;
            scrollToTop();
        });
    } catch (e) {
        // ボタン初期化失敗時は無視
    }
}

function handleTabFromUrl() {
    try {
        const params = new URLSearchParams(window.location.search);
        const tab = params.get('tab');
        if (tab) {
            const btn = document.querySelector(`.tab-nav button[data-tab="${tab}"]`);
            if (btn) btn.click();
        }
    } catch (e) {
        // URLパース失敗は無視
    }
}

// ============================================================
// refreshTreatmentTab helper
// ============================================================

async function refreshTreatmentTab() {
    if (!selectedCustomerId) return;
    await loadRecentRecords();
    await showPrevAfterNotesHint();
}

// ============================================================
// 表示設定の適用・初期化
// ============================================================

function applyDisplaySettings(settings) {
    // 保存値のキーをセレクタへ入れない。既知のキーだけを回す（不正なキーで querySelectorAll が落ちるため）
    const saved = (settings && typeof settings.fields === 'object' && settings.fields) || {};
    for (const section of Object.keys(DISPLAY_SETTING_FIELDS)) {
        const sectionValues = (typeof saved[section] === 'object' && saved[section]) || {};
        for (const fieldName of Object.keys(DISPLAY_SETTING_FIELDS[section])) {
            const visible = sectionValues[fieldName] !== false;
            document.querySelectorAll(`[data-field-key="${section}.${fieldName}"]`).forEach(el => {
                el.classList.toggle('field-hidden', !visible);
            });
        }
    }
    // 中の項目が全部隠れたまとまり（見出しだけのカード）も隠す
    document.querySelectorAll('[data-field-group]').forEach(group => {
        const fields = group.querySelectorAll('[data-field-key]');
        const allHidden = fields.length > 0 && [...fields].every(el => el.classList.contains('field-hidden'));
        group.classList.toggle('field-hidden', allHidden);
    });
}

function collectDisplaySettingsFromUI() {
    const settings = getDefaultDisplaySettings();
    document.querySelectorAll('[data-display-key]').forEach(checkbox => {
        const path = checkbox.dataset.displayKey.split('.');
        if (path.length === 3) {
            settings[path[0]][path[1]][path[2]] = checkbox.checked;
        }
    });
    return settings;
}

async function initDisplaySettings() {
    const settings = await loadDisplaySettings();

    document.querySelectorAll('[data-display-key]').forEach(checkbox => {
        const path = checkbox.dataset.displayKey.split('.');
        let value = settings;
        for (const key of path) {
            value = value && value[key];
        }
        checkbox.checked = value !== false;
    });

    applyDisplaySettings(settings);

    // リスナーは最初の1回だけ付ける（インポートのたびに呼ばれるため）
    if (displaySettingsListenersBound) return;
    displaySettingsListenersBound = true;
    document.querySelectorAll('[data-display-key]').forEach(checkbox => {
        checkbox.addEventListener('change', async () => {
            const newSettings = collectDisplaySettingsFromUI();
            await saveDisplaySettings(newSettings);
            applyDisplaySettings(newSettings);
        });
    });
}
let displaySettingsListenersBound = false;

// ============================================================
// initApp() - メイン初期化
// ============================================================

let imageSettingsListenerBound = false;
async function initImageSettings() {
    const settings = await loadImageSettings();
    currentImageSettings = settings;
    const select = document.getElementById('image-preset-select');
    if (!select) return;
    select.value = settings.preset || 'standard';
    updateImagePresetHint(settings.preset || 'standard');
    // リスナーは最初の1回だけ付ける（インポートのたびに呼ばれるため）
    if (imageSettingsListenerBound) return;
    imageSettingsListenerBound = true;
    select.addEventListener('change', async () => {
        const newSettings = { preset: select.value };
        await saveImageSettings(newSettings);
        currentImageSettings = newSettings;
        updateImagePresetHint(select.value);
    });
}

function updateImagePresetHint(preset) {
    const container = document.getElementById('image-preset-hint');
    if (!container) return;
    container.querySelectorAll('span').forEach(span => {
        span.classList.toggle('active', span.dataset.preset === preset);
    });
}

async function initApp() {
    performance.mark('initApp-start');

    // Phase 0: 同期初期化（I/O なし）
    initVersionInfo();
    initScrollToTop();
    initUpdateBanner();
    initToastHost();
    initTabs();
    initSelectOnFocus();
    initLevelSliders();
    initCustomerSearch();
    initHistoryControls();
    // クリックは委譲で受ける（インラインの onclick は使わない）
    document.addEventListener('click', handleActionClick);

    // Phase 1: 並列IDB読取（全て独立したDOM要素・IDBキーを操作）
    // 1つが失敗しても残りと設定タブ（エクスポート・全削除）は使えるようにする
    const phase1 = [
        ['表示設定', initDisplaySettings],
        ['画像設定', initImageSettings],
        ['施術メニュー', initMenuSettings],
        ['メニュー一覧', refreshMenuDropdowns],
        ['顧客一覧', loadCustomers]
    ];
    const results = await Promise.allSettled(phase1.map(([, fn]) => fn()));
    results.forEach((r, i) => {
        if (r.status === 'rejected') {
            console.error(`[SMRM] 初期化に失敗: ${phase1[i][0]}`, r.reason);
            showMessage(null, `${phase1[i][0]}の読み込みに失敗しました。設定タブからエクスポートや全データ削除はできます。`, 'error');
        }
    });


    // Phase 2: Phase 1の結果に依存する同期処理
    initMenuDropdownDurationSync('input-treatment-menu', 'input-duration');
    initMenuDropdownDurationSync('edit-treatment-menu', 'edit-duration');
    initEditBodyAreasGrid();

    // フォームハンドラのセットアップ
    document.getElementById('save-record-btn').addEventListener('click', saveRecord_handler);
    document.getElementById('add-customer-btn').addEventListener('click', () => openCustomerForm());
    document.getElementById('customer-form').addEventListener('submit', saveCustomer);
    document.getElementById('customer-form-cancel').addEventListener('click', () => {
        closeEditOverlayWithConfirm('customer-form-overlay');
    });
    document.getElementById('add-allergy-btn').addEventListener('click', () => addAllergyRow());
    document.getElementById('add-history-btn').addEventListener('click', () => addHistoryRow());
    document.getElementById('add-menu-btn').addEventListener('click', () => {
        addMenuSettingsRow();
        scheduleMenuSettingsSave();
    });
    document.getElementById('edit-record-form').addEventListener('submit', saveEditRecord);
    document.getElementById('edit-record-cancel').addEventListener('click', () => {
        closeEditOverlayWithConfirm('edit-record-overlay');
    });

    // 施術記録詳細オーバーレイ
    const recordDetailClose = document.getElementById('record-detail-close');
    if (recordDetailClose) {
        recordDetailClose.addEventListener('click', () => {
            document.getElementById('record-detail-overlay').classList.remove('show');
        });
    }
    const recordDetailEdit = document.getElementById('record-detail-edit');
    if (recordDetailEdit) {
        recordDetailEdit.addEventListener('click', () => {
            const rid = document.getElementById('record-detail-overlay').dataset.recordId;
            document.getElementById('record-detail-overlay').classList.remove('show');
            if (rid) openEditRecord(rid);
        });
    }

    // 顧客詳細オーバーレイ
    document.getElementById('customer-detail-close').addEventListener('click', () => {
        document.getElementById('customer-detail-overlay').classList.remove('show');
    });
    document.getElementById('customer-detail-edit').addEventListener('click', () => {
        const cid = document.getElementById('customer-detail-overlay').dataset.customerId;
        document.getElementById('customer-detail-overlay').classList.remove('show');
        if (cid) openCustomerForm(cid);
    });

    // 読取専用オーバーレイ: 背景クリックで即座に閉じる
    ['record-detail-overlay', 'customer-detail-overlay'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('click', (e) => {
                if (e.target === el) el.classList.remove('show');
            });
        }
    });

    // 編集系オーバーレイ: 背景クリックで確認ダイアログ表示
    ['customer-form-overlay', 'edit-record-overlay'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('click', (e) => {
                if (e.target === el) closeEditOverlayWithConfirm(id);
            });
        }
    });

    // 顧客情報バー → 詳細表示
    document.getElementById('selected-customer-bar').addEventListener('click', (e) => {
        if (e.target.tagName === 'IMG') return;
        if (selectedCustomerId) openCustomerDetail(selectedCustomerId);
    });
    document.getElementById('history-customer-bar').addEventListener('click', (e) => {
        if (e.target.tagName === 'IMG') return;
        if (selectedCustomerId) openCustomerDetail(selectedCustomerId);
    });

    // 設定
    document.getElementById('export-btn').addEventListener('click', exportData);
    document.getElementById('import-file').addEventListener('change', importData);
    document.getElementById('delete-all-btn').addEventListener('click', deleteAllData);
    document.getElementById('import-sample-btn').addEventListener('click', importSampleData);
    window.addEventListener('online', updateSampleImportAvailability);
    window.addEventListener('offline', updateSampleImportAvailability);
    updateSampleImportAvailability();
    document.getElementById('confirm-cancel').addEventListener('click', () => {
        document.getElementById('confirm-overlay').classList.remove('show');
    });

    // メディア添付エリア初期化
    initMediaAttachArea(document.getElementById('record-media-area'), 'treatment_record');
    initMediaAttachArea(document.getElementById('customer-media-area'), 'customer');
    initMediaAttachArea(document.getElementById('edit-record-media-area'), 'edit_treatment_record');

    handleTabFromUrl();

    initExportReminder();
    checkExportReminder();
    initNotification();
    checkNotification();

    // Fire-and-forget: SW登録はアプリ準備完了をブロックしない
    registerServiceWorker();

    document.body.dataset.appReady = 'true';

    performance.mark('initApp-end');
    performance.measure('initApp', 'initApp-start', 'initApp-end');
    const measure = performance.getEntriesByName('initApp')[0];
    console.log(`[SMRM] initApp completed in ${Math.round(measure.duration)}ms`);
}

// ===== エクスポート通知バナー =====

function checkExportReminder() {
    if (!getExportReminderEnabled()) return;
    const lastAt = getLastExportAt();
    const days = getExportReminderDays();
    if (!lastAt) {
        showExportReminderBanner();
        return;
    }
    if (Date.now() - new Date(lastAt).getTime() > days * 86400000) {
        showExportReminderBanner();
    }
}

function showExportReminderBanner() {
    const banner = document.getElementById('export-reminder-banner');
    const textEl = document.getElementById('export-reminder-text');
    if (!banner || !textEl) return;
    const days = getExportReminderDays();
    const lastAt = getLastExportAt();
    if (lastAt) {
        const d = new Date(lastAt);
        const lastStr = `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
        textEl.textContent = `最終エクスポート: ${lastStr}。${days}日以上経過しています。バックアップのためエクスポートをお勧めします。`;
    } else {
        textEl.textContent = 'まだエクスポートしていません。バックアップのためエクスポートをお勧めします。';
    }
    const dontShow = document.getElementById('export-reminder-dont-show');
    if (dontShow) dontShow.checked = false;
    banner.style.display = 'flex';
}

function hideExportReminderBanner() {
    const banner = document.getElementById('export-reminder-banner');
    if (banner) banner.style.display = 'none';
}

function initExportReminder() {
    const closeBtn = document.getElementById('export-reminder-close');
    const dontShowCb = document.getElementById('export-reminder-dont-show');
    const toSettingsLink = document.getElementById('export-reminder-to-settings');

    if (closeBtn) {
        closeBtn.addEventListener('click', () => {
            if (dontShowCb && dontShowCb.checked) {
                setExportReminderEnabled(false);
                const enabledCb = document.getElementById('export-reminder-enabled');
                if (enabledCb) enabledCb.checked = false;
            }
            hideExportReminderBanner();
        });
    }
    if (toSettingsLink) {
        toSettingsLink.addEventListener('click', (e) => {
            e.preventDefault();
            hideExportReminderBanner();
            const btn = document.querySelector('.tab-nav button[data-tab="settings"]');
            if (btn) btn.click();
        });
    }

    const daysSelect = document.getElementById('export-reminder-days');
    const enabledCb = document.getElementById('export-reminder-enabled');
    const saveBtn = document.getElementById('save-export-reminder-btn');
    if (daysSelect) {
        daysSelect.value = String(getExportReminderDays());
        if (!daysSelect.querySelector(`option[value="${daysSelect.value}"]`)) daysSelect.value = '7';
    }
    if (enabledCb) enabledCb.checked = getExportReminderEnabled();
    if (saveBtn) {
        saveBtn.addEventListener('click', () => {
            const days = parseInt(document.getElementById('export-reminder-days').value, 10);
            const enabled = document.getElementById('export-reminder-enabled').checked;
            if (!isNaN(days) && days >= 1 && days <= 365) setExportReminderDays(days);
            setExportReminderEnabled(enabled);
            showMessage(null, 'エクスポート通知の設定を保存しました', 'success');
        });
    }

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkExportReminder();
    });
}

// ===== お知らせ =====

async function checkNotification() {
    try {
        const enabled = localStorage.getItem('smrm_notification_enabled');
        if (enabled === '0' || enabled === 'false') return;

        const res = await fetch(NOTIFY_URL + '?_t=' + Date.now());
        if (!res.ok) return;

        const html = await res.text();
        const newHash = await hashString(html);
        const savedHash = localStorage.getItem('smrm_notification_hash');

        if (newHash !== savedHash) {
            _pendingNotificationHash = newHash;
            showNotificationToast('開発元からのお知らせがあります。タップして確認');
        }
    } catch (e) {
        // オフライン or ネットワークエラー時は静かにスキップ
    }
}

function showNotificationToast(text) {
    const toast = document.createElement('div');
    toast.className = 'toast toast-info toast-clickable';

    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-text';
    msgSpan.textContent = text;
    toast.appendChild(msgSpan);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        dismissToast(toast);
    });
    toast.appendChild(closeBtn);

    toast.addEventListener('click', () => {
        dismissToast(toast);
        openNotificationPage();
    });

    addToast(toast, 'info');
}

function openNotificationPage() {
    window.open(NOTIFY_URL, '_blank');
    if (_pendingNotificationHash) {
        localStorage.setItem('smrm_notification_hash', _pendingNotificationHash);
        _pendingNotificationHash = null;
    }
}

function initNotification() {
    const enabledCb = document.getElementById('setting-notify-enabled');
    const openBtn = document.getElementById('btn-open-notification');

    if (enabledCb) {
        const saved = localStorage.getItem('smrm_notification_enabled');
        enabledCb.checked = saved !== '0' && saved !== 'false';
        enabledCb.addEventListener('change', () => {
            localStorage.setItem('smrm_notification_enabled', enabledCb.checked ? '1' : '0');
        });
    }
    if (openBtn) {
        openBtn.addEventListener('click', () => openNotificationPage());
    }
}

document.addEventListener('DOMContentLoaded', initApp);
