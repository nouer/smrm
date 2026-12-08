/**
 * security.e2e.test.js - インポート検証・描画の安全化・配信ヘッダー・不具合修正の E2E テスト
 * 各テストは新しいブラウザコンテキスト（IndexedDB・Service Worker が空）で動かす。
 * 本番の HTML のまま動かし、テストの側で要素を足さない。
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const APP_IP = String(process.env.E2E_APP_IP || '').trim();
const BASE_URL = /^\d+\.\d+\.\d+\.\d+$/.test(APP_IP) ? `http://${APP_IP}:80` : `http://${process.env.E2E_APP_HOST || 'smrm-app'}:80`;
const VERCEL_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf-8'));
const EXPECTED_HEADERS = Object.fromEntries(VERCEL_JSON.headers[0].headers.map(h => [h.key.toLowerCase(), h.value]));
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'smrm-sec-'));

// 1x1 の PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_URL = `data:image/png;base64,${PNG_B64}`;

function writeTmp(name, content) {
    const file = path.join(TMP_DIR, name);
    fs.writeFileSync(file, (typeof content === 'string' || Buffer.isBuffer(content)) ? content : JSON.stringify(content));
    return file;
}

function httpGet(url) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, { timeout: 15000 }, (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

/**
 * 「何も起きないこと」を確かめるためだけに使う固定の待ち（2重送信が後から書き込まないか等）。
 * 起きることを待つときは使わない（条件で待つ）。使う所には1か所ずつ理由を書く
 */
const settleFor = (ms) => new Promise(r => setTimeout(r, ms));

describe('セキュリティ・不具合修正 E2E', () => {
    let browser;
    let context;
    let page;
    let pageErrors;
    let cspViolations;

    jest.setTimeout(120000);

    beforeAll(async () => {
        browser = await puppeteer.launch({
            headless: true,
            timeout: 60000,
            protocolTimeout: 90000,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                `--unsafely-treat-insecure-origin-as-secure=${BASE_URL}`
            ]
        });
    }, 90000);

    afterAll(async () => {
        if (browser) await browser.close();
        try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (e) { /* 無視 */ }
    });

    /**
     * @param {string} [url]
     * @param {{notices?: boolean, viewport?: {width: number, height: number}}} [opts]
     *   notices: 初めて開いた端末と同じく、お知らせのトーストとエクスポートのお勧めを止めない。viewport: 開く前に画面の幅を決める
     */
    async function openFreshPage(url = BASE_URL, opts = {}) {
        context = await browser.createBrowserContext();
        // アプリが開く別タブ（使い方のリンク・お知らせ）の CSP 違反も集める。
        // 付ける前に出たコンソールも Log.enable で送り直されるので取りこぼさない
        context.on('targetcreated', async (target) => {
            if (target.type() !== 'page') return;
            const other = await target.page();
            if (!other || other === page) return;
            other.on('console', msg => {
                if (/\[CSP\]|Content Security Policy|Refused to (execute|load|apply|connect|frame)/i.test(msg.text())) cspViolations.push(`${other.url()} ${msg.text()}`);
            });
        });
        page = await context.newPage();
        page.setDefaultTimeout(20000);
        pageErrors = [];
        cspViolations = [];
        page.on('pageerror', e => pageErrors.push(e.message));
        page.on('console', msg => {
            const text = msg.text();
            if (/\[CSP\]|Content Security Policy|Refused to (execute|load|apply|connect|frame)/i.test(text)) cspViolations.push(text);
        });
        page.on('dialog', d => d.dismiss());
        if (opts.viewport) await page.setViewport(opts.viewport);
        await page.evaluateOnNewDocument((notices) => {
            window.__x = [];
            window.__csp = [];
            document.addEventListener('securitypolicyviolation', e => {
                window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
                // 読み直し・画面の移動をまたいで集められるよう、コンソールにも出す（テスト側が拾う）
                console.error(`[CSP] ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
            });
            if (notices) return;
            localStorage.setItem('smrm_notification_enabled', '0');
            localStorage.setItem('smrm_export_reminder_enabled', '0');
        }, !!opts.notices);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (url === BASE_URL) await waitReady();
    }

    async function waitReady() {
        await page.waitForFunction(() => document.body && document.body.dataset.appReady === 'true', { timeout: 30000 });
    }

    afterEach(async () => {
        // どのテストでも CSP 違反は1件も出てはいけない（違反は画面が崩れる・動かない原因になる）
        const violations = cspViolations || [];
        if (context) await context.close();
        context = null;
        cspViolations = [];
        expect(violations).toEqual([]);
    });

    /** アプリが進める「描き終わり」の印（dataset の数）を読む */
    const readSeq = (selector, key) => page.$eval(selector, (el, k) => Number(el.dataset[k]) || 0, key);
    const waitSeqAbove = (selector, key, before) => page.waitForFunction(
        (sel, k, b) => (Number(document.querySelector(sel).dataset[k]) || 0) > b,
        {}, selector, key, before
    );

    /** タブを押し、そのタブの描き直しが終わる（tabSwitchSeq が進む）まで待つ */
    const clickTab = async (tab) => {
        const before = await readSeq('body', 'tabSwitchSeq');
        await page.evaluate((t) => document.querySelector(`#tab-nav button[data-tab="${t}"]`).click(), tab);
        await waitSeqAbove('body', 'tabSwitchSeq', before);
        await page.waitForSelector(`#tab-${tab}.active`);
    };

    const toasts = () => page.$$eval('#toast-container .toast', ts => ts.map(t => t.textContent.trim()));

    async function waitToast(text) {
        await page.waitForFunction(
            (t) => [...document.querySelectorAll('#toast-container .toast')].some(el => el.textContent.includes(t)),
            { timeout: 30000 }, text
        );
    }

    /** DB の件数（アプリの関数ではなく IndexedDB を直接見る） */
    const dbCounts = () => page.evaluate(async () => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open('smrm_db');
            r.onsuccess = e => res(e.target.result);
            r.onerror = e => rej(e.target.error);
        });
        const count = (s) => new Promise((res, rej) => {
            const r = db.transaction(s, 'readonly').objectStore(s).count();
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
        return {
            customers: await count('customers'),
            records: await count('treatment_records'),
            media: await count('media'),
            settings: await count('app_settings')
        };
    });

    /** インポート。valid=true なら確認ダイアログで OK を押し、完了を待つ */
    async function importJson(obj, { expectConfirm = true } = {}) {
        await clickTab('settings');
        const file = writeTmp(`import-${Date.now()}-${Math.random().toString(36).slice(2)}.json`, obj);
        const input = await page.$('#import-file');
        await input.uploadFile(file);
        if (expectConfirm) {
            await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
            await page.click('#confirm-ok');
            await waitToast('インポート完了');
        } else {
            await waitToast('インポートに失敗しました');
        }
    }

    const validData = (over = {}) => ({
        appName: 'smrm',
        customers: [
            { id: 'c-yamada', customerCode: 'C0001', name: '山田 花子', nameKana: 'やまだ はなこ', allergies: [], medicalHistory: [] },
            { id: 'c-suzuki', customerCode: 'C0002', name: '鈴木 一郎', nameKana: 'すずき いちろう', allergies: [], medicalHistory: [] }
        ],
        treatmentRecords: [
            { id: 'r-1', customerId: 'c-yamada', visitedAt: '2026-01-02T03:04:05.000Z', chiefComplaint: '肩こり', bodyCondition: { painLevel: 2, areas: [] } }
        ],
        media: [1, 2, 3].map(i => ({
            id: `p-${i}`, parentId: 'r-1', parentType: 'treatment_record', fileName: `p${i}.png`,
            mimeType: 'image/png', dataUrl: PNG_URL, thumbnail: PNG_URL, createdAt: '2026-01-02T03:04:05.000Z'
        })),
        ...over
    });

    async function selectCustomerByName(name) {
        await clickTab('customers');
        // インポート完了のトーストの後に一覧を描き直すので、カードが出るまで待つ
        await page.waitForFunction(
            (n) => [...document.querySelectorAll('.customer-card')].some(c => c.textContent.includes(n)),
            {}, name
        );
        const before = await readSeq('body', 'customerSelectSeq');
        await page.evaluate((n) => {
            [...document.querySelectorAll('.customer-card')].find(c => c.textContent.includes(n)).click();
        }, name);
        // 選択は直近の記録・前回メモを描いてから施術タブへ切り替え、最後に印を進める
        await waitSeqAbove('body', 'customerSelectSeq', before);
        await page.waitForSelector('#tab-treatment.active');
    }

    // ============================================================
    // インポートの検証
    // ============================================================
    test('SEC-001: 悪意あるJSON（id・thumbnail・duration に HTML）は拒否され、DB は空・スクリプトは動かない', async () => {
        await openFreshPage();
        const xss = {
            appName: 'smrm',
            customers: [
                { id: 'c2"><img src=x onerror=__x.push(`cust-id-attr`)>', customerCode: 'C0002', name: 'ID属性' },
                { id: 'c3', customerCode: 'C0003', name: 'サムネ' },
                { id: "c1');__x.push('cust-onclick');('", customerCode: 'C0001', name: 'onclick' }
            ],
            treatmentRecords: [
                { id: 'r1', customerId: 'c3', visitedAt: '2026-01-01T00:00:00Z', chiefComplaint: '主訴', treatmentMenu: 'm', duration: '<img src=x onerror=__x.push(`duration`)>' }
            ],
            media: [
                { id: 'm1', parentId: 'c3', parentType: 'customer', fileName: 'a.jpg', thumbnail: 'x" onerror="__x.push(`thumb`)', dataUrl: 'https://example.invalid/track.png' }
            ]
        };
        await importJson(xss, { expectConfirm: false });
        const msgs = await toasts();
        expect(msgs.join('\n')).toContain('customers[0]');
        expect(await dbCounts()).toEqual({ customers: 0, records: 0, media: 0, settings: 0 });
        await clickTab('customers');
        // 一覧は空の表示になる。onerror を持つ img が DOM に無ければ、後からスクリプトが動くことも無い
        await page.waitForSelector('#customer-list .empty-state');
        expect(await page.$$eval('img[src="x"], img[onerror]', els => els.length)).toBe(0);
        expect(await page.evaluate(() => window.__x)).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-002: 1件だけ不正なファイルは全体を拒否し、正常な行も書き込まない', async () => {
        await openFreshPage();
        await importJson({
            appName: 'smrm',
            customers: [{ id: 'ok1', name: '正常1' }, { id: { a: 1 }, name: '壊れ' }, { id: 'ok2', name: '正常2' }],
            treatmentRecords: []
        }, { expectConfirm: false });
        expect(await dbCounts()).toEqual({ customers: 0, records: 0, media: 0, settings: 0 });
    });

    test('SEC-003: 表示設定に不正なキーを持つファイル（dos.json 相当）は拒否され、起動不能にならない', async () => {
        await openFreshPage();
        await importJson({
            appName: 'smrm', customers: [], treatmentRecords: [],
            displaySettings: { id: 'display_settings', fields: { 'customer"]': { code: true } } }
        }, { expectConfirm: false });
        expect(await dbCounts()).toEqual({ customers: 0, records: 0, media: 0, settings: 0 });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitReady();
        expect(pageErrors).toEqual([]);
    });

    test('SEC-004: 既に壊れた表示設定が DB にあっても起動し、エクスポートと全削除が使える', async () => {
        await openFreshPage();
        await page.evaluate(async () => {
            const db = await new Promise((res, rej) => {
                const r = indexedDB.open('smrm_db');
                r.onsuccess = e => res(e.target.result);
                r.onerror = e => rej(e.target.error);
            });
            await new Promise((res, rej) => {
                const tx = db.transaction('app_settings', 'readwrite');
                tx.objectStore('app_settings').put({ id: 'display_settings', fields: { 'customer"]': { code: true } } });
                tx.oncomplete = res;
                tx.onerror = () => rej(tx.error);
            });
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitReady();
        expect(pageErrors).toEqual([]);
        await clickTab('settings');
        await page.click('#delete-all-btn');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await waitToast('全データを削除しました');
        expect((await dbCounts()).settings).toBe(0);
    });

    test('SEC-005: 正しい形式で文字列に HTML を含むデータは、文字として表示されスクリプトは動かない', async () => {
        await openFreshPage();
        const evil = '<img src=x onerror=__x.push(1)>';
        await importJson(validData({
            customers: [{ id: 'c-yamada', customerCode: 'C0001', name: evil, nameKana: null, allergies: [evil] }],
            treatmentRecords: [{ id: 'r-1', customerId: 'c-yamada', visitedAt: '2026-01-02T03:04:05.000Z', chiefComplaint: evil, treatmentMenu: evil, duration: 30 }],
            treatmentMenus: [{ id: 'm-1', name: evil, defaultDuration: 30 }]
        }));
        await selectCustomerByName('<img');
        const before = await readSeq('#timeline-container', 'renderSeq');
        await clickTab('history');
        await waitSeqAbove('#timeline-container', 'renderSeq', before);
        expect(await page.$eval('#timeline-container', el => el.textContent)).toContain(evil);
        await clickTab('settings');
        // HTML が文字として描かれていれば、onerror を持つ img は DOM に1つも無い（後からスクリプトが動く余地が無い）
        expect(await page.$$eval('img[src="x"], img[onerror]', els => els.length)).toBe(0);
        expect(await page.evaluate(() => window.__x)).toEqual([]);
        expect(await page.$eval('#customer-list', el => el.textContent)).toContain(evil);
        expect(pageErrors).toEqual([]);
    });

    test('SEC-006: CSP の下でアプリを一通り操作しても違反が出ない（インラインの onclick が無い）', async () => {
        await openFreshPage();
        await importJson(validData());
        await selectCustomerByName('山田');
        // 直近の記録の写真 → ライトボックス → 閉じる
        await page.click('#recent-records-list img[data-action="open-media"]');
        await page.waitForSelector('#media-lightbox-overlay.show');
        await page.click('.media-lightbox-close');
        await page.waitForFunction(() => !document.getElementById('media-lightbox-overlay').classList.contains('show'));
        // 詳細・編集
        await page.click('#recent-records-list [data-action="record-detail"]');
        await page.waitForSelector('#record-detail-overlay.show');
        await page.click('#record-detail-close');
        await clickTab('history');
        await page.waitForSelector('.timeline-entry');
        await page.click('.timeline-entry .timeline-entry-header');
        await page.waitForSelector('.timeline-entry.expanded');
        await clickTab('customers');
        await page.click('.customer-card [data-action="customer-detail"]');
        await page.waitForSelector('#customer-detail-overlay.show');
        await page.click('#customer-detail-close');
        await page.waitForFunction(() => !document.getElementById('customer-detail-overlay').classList.contains('show'));

        // 顧客の登録画面（アレルギー・既往歴の行を足す）
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        await page.click('#add-allergy-btn');
        await page.waitForSelector('#allergy-list-form .allergy-allergen');
        await page.click('#customer-form-cancel');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.getElementById('customer-form-overlay').classList.contains('show'));

        // 記録の編集画面・削除の確認
        await selectCustomerByName('山田');
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForSelector('#edit-record-overlay.show');
        await page.click('#edit-record-cancel');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        await page.click('#recent-records-list [data-action="record-delete"]');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-cancel');
        await page.waitForFunction(() => !document.getElementById('confirm-overlay').classList.contains('show'));

        // 設定タブ・更新の案内・エクスポートの案内・印刷の表示
        await clickTab('settings');
        await page.evaluate(() => { showUpdateBanner(); showExportReminderBanner(); });
        await page.waitForFunction(() => getComputedStyle(document.getElementById('update-banner')).display === 'flex'
            && getComputedStyle(document.getElementById('export-reminder-banner')).display === 'flex');
        await page.emulateMediaType('print');
        await clickTab('treatment');
        await page.emulateMediaType('screen');

        expect(await page.$$eval('[onclick]', els => els.length)).toBe(0);
        expect(await page.evaluate(() => window.__csp)).toEqual([]);
        expect(cspViolations).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test.each(['/manual.html', '/promotion.html', '/notify.html'])('SEC-007: %s も CSP 違反なく表示できる', async (p) => {
        await openFreshPage(`${BASE_URL}${p}`);
        await page.waitForFunction(() => document.readyState === 'complete');
        expect(await page.evaluate(() => window.__csp)).toEqual([]);
        expect(cspViolations).toEqual([]);
    });

    test('SEC-007b: アプリから別タブで開くマニュアルとお知らせも CSP 違反なく表示できる', async () => {
        await openFreshPage();
        const openTab = async (trigger) => {
            // Service Worker などのページでない target も来るので、ページだけを待つ
            const created = new Promise((resolve) => {
                const onTarget = (t) => {
                    if (t.type() !== 'page') return;
                    context.off('targetcreated', onTarget);
                    resolve(t);
                };
                context.on('targetcreated', onTarget);
            });
            await trigger();
            const tab = await (await created).page();
            // 開いた直後の読み込みの違反は、聞き始める前に出ることがある。聞く用意をしてから同じページを読み直し、
            // 読み込みの初めから確実に集める
            await tab.evaluateOnNewDocument(() => {
                document.addEventListener('securitypolicyviolation', (e) => {
                    console.error(`[CSP] ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
                });
            });
            await tab.reload({ waitUntil: 'load' });
            await tab.waitForFunction(() => document.readyState === 'complete');
            // スタイルが当たっている（CSS が読めている）: 本文の背景か文字の色が既定のままではない
            const styled = await tab.evaluate(() => getComputedStyle(document.querySelector('.container') || document.body).maxWidth !== 'none');
            const title = await tab.title();
            await tab.close();
            return { styled, title };
        };
        const manual = await openTab(() => page.click('#header-manual-link'));
        expect(manual.styled).toBe(true);
        expect(manual.title).toContain('マニュアル');
        await clickTab('settings');
        const notify = await openTab(() => page.click('#btn-open-notification'));
        expect(notify.styled).toBe(true);
        expect(notify.title).toContain('お知らせ');
        expect(cspViolations).toEqual([]);
    });

    // ============================================================
    // 配信のヘッダー
    // ============================================================
    test('SEC-010b: CSP の style-src は \'self\' だけ（\'unsafe-inline\' を許さない）', async () => {
        const res = await httpGet(`${BASE_URL}/`);
        const csp = res.headers['content-security-policy'];
        expect(csp).toMatch(/(^|;\s*)style-src 'self';/);
        expect(csp).not.toMatch(/unsafe-inline/);
    });

    test.each(['/', '/index.html', '/script.js', '/style.css', '/manifest.json', '/manual.html', '/docs.css', '/notify.html', '/notify.css'])('SEC-010: %s にセキュリティヘッダーが付く（vercel.json と同じ値）', async (p) => {
        const res = await httpGet(`${BASE_URL}${p}`);
        expect(res.status).toBe(200);
        for (const [key, value] of Object.entries(EXPECTED_HEADERS)) {
            expect(res.headers[key]).toBe(value);
        }
    });

    test('SEC-011: テスト（*.test.js）は配信しない', async () => {
        expect((await httpGet(`${BASE_URL}/smrm.calc.test.js`)).status).toBe(404);
        expect((await httpGet(`${BASE_URL}/e2e.test.js`)).status).toBe(404);
    });

    // ============================================================
    // 不具合修正
    // ============================================================
    test('BUG-B3: 顧客の保存を連打しても1件だけ登録される', async () => {
        await openFreshPage();
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        await page.type('#input-customer-name', '連打 太郎');
        await page.evaluate(() => {
            const btn = document.getElementById('customer-form-save');
            btn.click(); btn.click(); btn.click();
        });
        await page.waitForFunction(() => !document.getElementById('customer-form-overlay').classList.contains('show'));
        await page.waitForFunction(() => !document.getElementById('customer-form-save').disabled);
        // 固定の待ちを残す: 2回目・3回目のクリックが「後から」書き込まないことを確かめる（何も起きないことは条件で待てない）
        await settleFor(800);
        expect((await dbCounts()).customers).toBe(1);
    });

    test('BUG-B3b: 施術記録の保存を連打しても1件だけ', async () => {
        await openFreshPage();
        await importJson(validData({ treatmentRecords: [], media: [] }));
        await selectCustomerByName('鈴木');
        await page.type('#input-chief-complaint', '連打の記録');
        await page.evaluate(() => {
            const btn = document.getElementById('save-record-btn');
            btn.click(); btn.click(); btn.click();
        });
        await waitToast('施術記録を保存しました');
        // 固定の待ちを残す: 2回目・3回目のクリックが「後から」書き込まないことを確かめる（何も起きないことは条件で待てない）
        await settleFor(800);
        expect((await dbCounts()).records).toBe(1);
    });

    test('BUG-B3c: 既存と同じ顧客コードでは登録できない', async () => {
        await openFreshPage();
        await importJson(validData({ treatmentRecords: [], media: [] }));
        await clickTab('customers');
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        await page.type('#input-customer-code', 'C0001');
        await page.type('#input-customer-name', '重複 コード');
        await page.click('#customer-form-save');
        await waitToast('既に使われています');
        expect((await dbCounts()).customers).toBe(2);
    });

    test('BUG-B4: 新規記録の施術時間は1〜480の整数のみ', async () => {
        await openFreshPage();
        await importJson(validData({ treatmentRecords: [], media: [] }));
        await selectCustomerByName('鈴木');
        await page.type('#input-chief-complaint', '時間の検証');
        await page.type('#input-duration', '9999');
        await page.click('#save-record-btn');
        await waitToast('施術時間は1〜480の整数で入力してください');
        expect((await dbCounts()).records).toBe(0);
        await page.$eval('#input-duration', el => { el.value = '-5'; });
        await page.evaluate(() => { document.getElementById('toast-container').innerHTML = ''; });
        await page.click('#save-record-btn');
        await waitToast('施術時間は1〜480の整数で入力してください');
        expect((await dbCounts()).records).toBe(0);
        await page.$eval('#input-duration', el => { el.value = '60'; });
        await page.click('#save-record-btn');
        await waitToast('施術記録を保存しました');
        expect((await dbCounts()).records).toBe(1);
    });

    async function openEditOfFirstRecord() {
        await selectCustomerByName('山田');
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForSelector('#edit-record-overlay.show');
        await page.waitForFunction(() => document.querySelectorAll('#edit-record-media-area .media-thumb-item[data-saved]').length === 3);
    }

    test('BUG-B5: 写真の上限5枚は保存済みも数える', async () => {
        await openFreshPage();
        await importJson(validData());
        await openEditOfFirstRecord();
        const files = [1, 2, 3].map(i => writeTmp(`add${i}.png`, Buffer.from(PNG_B64, 'base64')));
        const input = await page.$('#edit-record-media-area .media-file-input');
        await input.uploadFile(...files);
        await waitToast('写真は最大5枚までです');
        expect(await page.$$eval('#edit-record-media-area .media-thumb-item', els => els.length)).toBe(5);
        await page.click('#edit-record-save');
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        expect((await dbCounts()).media).toBe(5);
    });

    test('BUG-B6: 編集中に保存済み写真を消してもキャンセルすれば戻る。保存すれば消える', async () => {
        await openFreshPage();
        await importJson(validData());
        await openEditOfFirstRecord();
        await page.click('#edit-record-media-area .media-thumb-item[data-saved] .media-thumb-remove');
        expect(await page.$$eval('#edit-record-media-area .media-thumb-item[data-saved]', els => els.length)).toBe(2);
        expect((await dbCounts()).media).toBe(3);
        await page.click('#edit-record-cancel');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        expect((await dbCounts()).media).toBe(3);
        // もう一度開くと3枚。今度は消して保存する
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForFunction(() => document.querySelectorAll('#edit-record-media-area .media-thumb-item[data-saved]').length === 3);
        await page.click('#edit-record-media-area .media-thumb-item[data-saved] .media-thumb-remove');
        await page.click('#edit-record-save');
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        await page.waitForFunction(() => !document.getElementById('edit-record-save').disabled);
        expect((await dbCounts()).media).toBe(2);
    });

    test('BUG-B7: ふりがなで検索できる', async () => {
        await openFreshPage();
        await importJson(validData({ treatmentRecords: [], media: [] }));
        await clickTab('customers');
        await page.type('#customer-search', 'すずき');
        const visible = await page.$$eval('.customer-card', cards => cards.filter(c => c.style.display !== 'none').map(c => c.textContent));
        expect(visible).toHaveLength(1);
        expect(visible[0]).toContain('鈴木');
    });

    test('BUG-B8: 顧客のいない記録もエクスポートに含める', async () => {
        await openFreshPage();
        await importJson(validData({ treatmentRecords: [], media: [] }));
        await page.evaluate(async () => {
            const db = await new Promise((res, rej) => {
                const r = indexedDB.open('smrm_db');
                r.onsuccess = e => res(e.target.result);
                r.onerror = e => rej(e.target.error);
            });
            await new Promise((res, rej) => {
                const tx = db.transaction('treatment_records', 'readwrite');
                tx.objectStore('treatment_records').put({ id: 'orphan-1', customerId: 'gone', visitedAt: '2026-01-01T00:00:00.000Z', chiefComplaint: '孤立' });
                tx.oncomplete = res;
                tx.onerror = () => rej(tx.error);
            });
            const orig = URL.createObjectURL.bind(URL);
            URL.createObjectURL = (blob) => { window.__exportBlob = blob; return orig(blob); };
        });
        await clickTab('settings');
        await page.click('#export-btn');
        await page.waitForFunction(() => !!window.__exportBlob);
        const exported = JSON.parse(await page.evaluate(() => window.__exportBlob.text()));
        expect(exported.treatmentRecords.map(r => r.id)).toContain('orphan-1');
    });

    test('BUG-R1-1: 顧客と別顧客の施術記録の id が同じでも、写真は混ざらず、顧客を消しても他人の写真は残る', async () => {
        await openFreshPage();
        const base = validData();
        await importJson({
            ...base,
            customers: [
                { ...base.customers[0], id: 'same-id' },
                base.customers[1]
            ],
            // 鈴木さんの記録に、山田さんの顧客 id と同じ id を付け、写真を3枚持たせる
            treatmentRecords: [{ ...base.treatmentRecords[0], id: 'same-id', customerId: 'c-suzuki' }],
            media: base.media.map(m => ({ ...m, parentId: 'same-id', parentType: 'treatment_record' }))
        });
        const shown = await page.evaluate(async () => ({
            customer: (await getMediaByParent('same-id', 'customer')).length,
            record: (await getMediaByParent('same-id', 'treatment_record')).length
        }));
        expect(shown).toEqual({ customer: 0, record: 3 });

        // 山田さんを削除する
        const deleting = page.evaluate(() => deleteCustomer('same-id'));
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await deleting;
        const left = await page.evaluate(async () => ({
            customers: (await getAllFromStore('customers')).map(c => c.id).sort(),
            records: (await getAllFromStore('treatment_records')).map(r => r.id),
            media: (await getAllFromStore('media')).length
        }));
        expect(left).toEqual({ customers: ['c-suzuki'], records: ['same-id'], media: 3 });
    });

    /** IDBObjectStore.delete を、指定したストアでだけ失敗させる（途中で失敗したときの巻き戻しを確かめる） */
    const failDeleteOn = (storeName) => page.evaluate((name) => {
        const orig = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (key) {
            if (this.name === name) throw new Error(`injected: ${name}`);
            return orig.call(this, key);
        };
    }, storeName);

    /** 顧客の写真を1枚足したデータ（顧客・記録・写真がそろう） */
    const dataWithCustomerPhoto = () => {
        const base = validData();
        return {
            ...base,
            media: [...base.media, {
                id: 'p-cust', parentId: 'c-yamada', parentType: 'customer', fileName: 'face.png',
                mimeType: 'image/png', dataUrl: PNG_URL, thumbnail: PNG_URL, createdAt: '2026-01-02T03:04:05.000Z'
            }]
        };
    };

    test('BUG-D1: 顧客を消すと、その顧客の記録・記録の写真・顧客の写真がまとめて消え、他の顧客は残る', async () => {
        await openFreshPage();
        await importJson(dataWithCustomerPhoto());
        expect(await dbCounts()).toMatchObject({ customers: 2, records: 1, media: 4 });
        await clickTab('customers');
        await page.click('.customer-card[data-customer-id="c-yamada"] [data-action="customer-delete"]');
        await page.waitForSelector('#confirm-overlay.show');
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.querySelector('.customer-card[data-customer-id="c-yamada"]'));
        expect(await dbCounts()).toMatchObject({ customers: 1, records: 0, media: 0 });
        expect(await page.$$eval('.customer-card', els => els.map(e => e.dataset.customerId))).toEqual(['c-suzuki']);
    });

    test.each(['customers', 'treatment_records', 'media'])(
        'BUG-D2: 顧客の削除が途中（%s の削除）で失敗したら、何も消えない（1つのトランザクション）',
        async (storeName) => {
            await openFreshPage();
            await importJson(dataWithCustomerPhoto());
            await failDeleteOn(storeName);
            const deleting = page.evaluate(() => deleteCustomer('c-yamada'));
            await page.waitForSelector('#confirm-overlay.show');
            await page.click('#confirm-ok');
            await deleting;
            await waitToast('削除に失敗しました');
            expect(await dbCounts()).toMatchObject({ customers: 2, records: 1, media: 4 });
        }
    );

    test('BUG-D3: 施術記録の削除が途中で失敗したら、記録も写真も消えない（1つのトランザクション）', async () => {
        await openFreshPage();
        await importJson(validData());
        await selectCustomerByName('山田');
        await failDeleteOn('treatment_records');
        await page.click('#recent-records-list [data-action="record-delete"]');
        await page.waitForSelector('#confirm-overlay.show');
        await page.click('#confirm-ok');
        await waitToast('削除に失敗しました');
        expect(await dbCounts()).toMatchObject({ customers: 2, records: 1, media: 3 });
    });

    test('BUG-D4: 施術記録を消すと、その記録の写真も消え、直近の記録から外れる', async () => {
        await openFreshPage();
        await importJson(validData());
        await selectCustomerByName('山田');
        await page.click('#recent-records-list [data-action="record-delete"]');
        await page.waitForSelector('#confirm-overlay.show');
        await page.click('#confirm-ok');
        await page.waitForFunction(() => document.querySelectorAll('#recent-records-list .recent-record-card').length === 0);
        expect(await dbCounts()).toMatchObject({ customers: 2, records: 0, media: 0 });
    });

    test('BUG-R1-3: 確認の間に別タブで親の顧客が消えたら、インポートは何も書き込まず失敗する', async () => {
        await openFreshPage();
        const base = validData();
        await importJson({ ...base, treatmentRecords: [], media: [] });
        // 既存の山田さんだけを参照する記録のファイル
        await clickTab('settings');
        const file = writeTmp(`race-${Date.now()}.json`, {
            appName: 'smrm', customers: [],
            treatmentRecords: [{ ...base.treatmentRecords[0], id: 'r-race' }],
            media: base.media.map(m => ({ ...m, id: `race-${m.id}`, parentId: 'r-race' }))
        });
        await (await page.$('#import-file')).uploadFile(file);
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        // 確認ダイアログの間に、別タブで山田さんが消された状態を作る
        await page.evaluate(() => deleteFromStore('customers', 'c-yamada'));
        await page.click('#confirm-ok');
        await waitToast('インポートに失敗しました');
        const left = await page.evaluate(async () => ({
            records: (await getAllFromStore('treatment_records')).length,
            media: (await getAllFromStore('media')).length
        }));
        expect(left).toEqual({ records: 0, media: 0 });
    });

    test('BUG-R2-1: 改名後に旧バックアップを取り込むと、記録は旧名のメニューを指す（編集で別メニューに書き換わらない）', async () => {
        await openFreshPage();
        await page.evaluate(() => new Promise((res, rej) => {
            const r = indexedDB.open('smrm_db');
            r.onsuccess = () => {
                const tx = r.result.transaction('app_settings', 'readwrite');
                tx.objectStore('app_settings').put({ id: 'treatment_menus', menus: [{ id: 'm1', name: '改名後', defaultDuration: 60, sortOrder: 0 }] });
                tx.oncomplete = res; tx.onerror = () => rej(tx.error);
            };
            r.onerror = () => rej(r.error);
        }));
        const base = validData();
        await importJson({
            ...base, media: [],
            treatmentMenus: [{ id: 'm1', name: '改名前', defaultDuration: 60, sortOrder: 0 }],
            treatmentRecords: [
                { ...base.treatmentRecords[0], treatmentMenu: '改名前', treatmentMenuId: 'm1', duration: 60 },
                // メニュー名を持たず id だけを持つ記録（codex R3-1）
                { ...base.treatmentRecords[0], id: 'r-2', treatmentMenuId: 'm1' }
            ]
        });
        const result = await page.evaluate(async () => {
            const menus = (await getFromStore('app_settings', 'treatment_menus')).menus;
            const nameOf = async (id) => { const rec = await getFromStore('treatment_records', id); return (menus.find(m => m.id === rec.treatmentMenuId) || {}).name; };
            return { names: menus.map(m => m.name).sort(), ids: new Set(menus.map(m => m.id)).size, r1: await nameOf('r-1'), r2: await nameOf('r-2') };
        });
        expect(result).toEqual({ names: ['改名前', '改名後'].sort(), ids: 2, r1: '改名前', r2: '改名前' });
    });

    test('BUG-B10: 全データ削除の後、選んでいた顧客のカルテが画面に残らない', async () => {
        await openFreshPage();
        await importJson(validData());
        await selectCustomerByName('山田');
        await clickTab('history');
        await page.waitForSelector('.timeline-entry');
        await clickTab('settings');
        await page.click('#delete-all-btn');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await waitToast('全データを削除しました');
        const state = await page.evaluate(() => ({
            bodyHasName: document.getElementById('app-main') ? document.getElementById('app-main').textContent.includes('山田') : document.body.textContent.includes('山田'),
            treatmentShown: document.getElementById('treatment-content').style.display !== 'none',
            historyShown: document.getElementById('history-content').style.display !== 'none',
            bar: document.getElementById('selected-customer-bar').textContent.trim(),
            timeline: document.getElementById('timeline-container').textContent.trim(),
            recent: document.getElementById('recent-records-list').textContent.trim()
        }));
        expect(state).toEqual({ bodyHasName: false, treatmentShown: false, historyShown: false, bar: '', timeline: '', recent: '' });
    });

    test('BUG-B12: Service Worker はお知らせ（クエリ付き）とサンプルをキャッシュに入れない', async () => {
        await openFreshPage();
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await waitReady();
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 30000 });
        await page.evaluate(async () => {
            await fetch('/notify.html?_t=' + Date.now());
            await fetch('/manifest.json');
        });
        // 固定の待ちを残す: Service Worker は応答を返したあと非同期にキャッシュへ入れる。
        // 「入れないこと」を確かめるので、入れるなら入り終わる時間だけ置く（何も起きないことは条件で待てない）
        await settleFor(500);
        const urls = await page.evaluate(async () => {
            const out = [];
            for (const name of await caches.keys()) {
                const cache = await caches.open(name);
                for (const req of await cache.keys()) out.push(new URL(req.url).pathname + new URL(req.url).search);
            }
            return out;
        });
        expect(urls.length).toBeGreaterThan(0);
        expect(urls.filter(u => u.includes('notify') || u.includes('sample_data') || u.includes('?'))).toEqual([]);
    });

    // ============================================================
    // 表示設定で隠した記録の項目・編集画面の「気になる部位」
    // ============================================================

    /** IndexedDB から記録を直接読む（アプリの関数を通さない） */
    const readRecord = (id) => page.evaluate((rid) => new Promise((res, rej) => {
        const r = indexedDB.open('smrm_db');
        r.onsuccess = () => {
            const g = r.result.transaction('treatment_records', 'readonly').objectStore('treatment_records').get(rid);
            g.onsuccess = () => res(g.result);
            g.onerror = () => rej(g.error);
        };
        r.onerror = () => rej(r.error);
    }), id);

    /** 記録が条件を満たすまで、期限つきで読み直す */
    const waitRecord = async (id, pred, timeout = 10000) => {
        const deadline = Date.now() + timeout;
        let last;
        for (;;) {
            last = await readRecord(id);
            if (pred(last)) return last;
            if (Date.now() > deadline) throw new Error(`${id} が ${timeout}ms で期待の値にならない: ${JSON.stringify(last)}`);
            // 読み直す間隔（結果を待つ固定の待ちではなく、期限つきの読み直し）
            await new Promise(r => setTimeout(r, 100));
        }
    };

    /** 表示設定の記録の項目を切り替え、DB に入って画面に当たるまで待つ */
    async function setTreatmentFieldVisible(name, visible) {
        await clickTab('settings');
        await page.evaluate((n, v) => {
            const cb = document.querySelector(`[data-display-key="fields.treatment.${n}"]`);
            if (cb.checked !== v) cb.click();
        }, name, visible);
        await page.waitForFunction((n, v) => {
            const els = document.querySelectorAll(`[data-field-key="treatment.${n}"]`);
            return els.length > 0 && [...els].every(el => el.classList.contains('field-hidden') === !v);
        }, {}, name, visible);
    }

    const recordWithAll = () => ({
        ...validData(),
        treatmentMenus: [{ id: 'm1', name: '全身もみほぐし', defaultDuration: 60, sortOrder: 0 }],
        treatmentRecords: [{
            id: 'r-1', customerId: 'c-yamada', visitedAt: '2026-01-02T03:04:05.000Z', chiefComplaint: '肩こり',
            treatmentMenuId: 'm1', treatmentMenu: '全身もみほぐし', duration: 45,
            // stiffnessLevel を持たない記録と、選択肢に無い部位（取り込みで入りうる）
            bodyCondition: { painLevel: 7, fatigueLevel: 3, areas: ['首', '腰', '古傷'], notes: '寝不足' }
        }]
    });

    /** 編集画面をキャンセルで閉じる（確認で「閉じる」を押す） */
    async function cancelEdit() {
        await page.click('#edit-record-cancel');
        await page.waitForFunction(() => document.getElementById('confirm-overlay').classList.contains('show'));
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
    }

    const TREATMENT_INPUTS = {
        menu: { form: ['#input-treatment-menu'], edit: ['#edit-treatment-menu'] },
        duration: { form: ['#input-duration'], edit: ['#edit-duration'] },
        bodyCondition: {
            form: ['#input-pain-level', '#input-stiffness-level', '#input-fatigue-level', '#body-areas-grid', '#input-condition-notes'],
            edit: ['#edit-pain-level', '#edit-stiffness-level', '#edit-fatigue-level', '#edit-body-areas-grid', '#edit-condition-notes']
        },
        photo: { form: ['#record-media-area'], edit: ['#edit-record-media-area'] }
    };

    /** 欄が見えているか（要素が無いときは null を返し、「無いから見えない」で通さない） */
    const shownMap = (selectors) => page.evaluate((sels) => Object.fromEntries(sels.map(s => {
        const el = document.querySelector(s);
        return [s, el ? el.getClientRects().length > 0 : null];
    })), selectors);

    for (const name of Object.keys(TREATMENT_INPUTS)) {
        test(`BUG-F1-${name}: 表示設定で隠した記録の項目（${name}）は、新規入力と編集画面の両方で消え、戻すと出る`, async () => {
            await openFreshPage();
            await importJson(recordWithAll());
            const { form, edit } = TREATMENT_INPUTS[name];

            await setTreatmentFieldVisible(name, false);
            await selectCustomerByName('山田');
            expect(await shownMap(form)).toEqual(Object.fromEntries(form.map(s => [s, false])));
            // 主訴の欄は見えている（タブごと隠れているのではない）
            expect(await shownMap(['#input-chief-complaint'])).toEqual({ '#input-chief-complaint': true });

            await page.click('#recent-records-list [data-action="record-edit"]');
            await page.waitForSelector('#edit-record-overlay.show');
            expect(await shownMap(edit)).toEqual(Object.fromEntries(edit.map(s => [s, false])));
            expect(await shownMap(['#edit-chief-complaint'])).toEqual({ '#edit-chief-complaint': true });
            await cancelEdit();

            await setTreatmentFieldVisible(name, true);
            await clickTab('treatment');
            expect(await shownMap(form)).toEqual(Object.fromEntries(form.map(s => [s, true])));
        });
    }

    test('BUG-F1-menu-card: 施術メニューと施術時間を両方隠すと、見出しだけのカードも残らない', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        await setTreatmentFieldVisible('menu', false);
        await setTreatmentFieldVisible('duration', false);
        await selectCustomerByName('山田');
        const cardShown = await page.evaluate(() => {
            const card = document.getElementById('input-treatment-menu').closest('.card');
            return card.getClientRects().length > 0;
        });
        expect(cardShown).toBe(false);
    });

    test('BUG-F1-keep: 編集で隠れている項目は、元の値のまま保存される（写真も消えない）', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        const before = await readRecord('r-1');
        for (const name of Object.keys(TREATMENT_INPUTS)) await setTreatmentFieldVisible(name, false);
        // 隠す前に入っていた削除予定などに頼らないよう、編集画面を開き直して主訴だけ変える
        await selectCustomerByName('山田');
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForSelector('#edit-record-overlay.show');
        // 隠れた欄に入っている値が保存されないこと（画面の値ではなく元の値が残ること）も見る
        await page.evaluate(() => {
            document.getElementById('edit-treatment-menu').value = '';
            document.getElementById('edit-duration').value = '120';
            document.getElementById('edit-pain-level').value = '0';
            document.querySelectorAll('#edit-body-areas-grid input[type="checkbox"]').forEach(cb => { cb.checked = false; });
            document.getElementById('edit-condition-notes').value = '隠れた欄で書き換えたメモ';
            document.getElementById('edit-chief-complaint').value = '肩こり（編集後）';
        });
        await page.click('#edit-record-save');
        const after = await waitRecord('r-1', r => r.chiefComplaint === '肩こり（編集後）');
        expect({
            treatmentMenuId: after.treatmentMenuId, treatmentMenu: after.treatmentMenu,
            duration: after.duration, bodyCondition: after.bodyCondition
        }).toEqual({
            treatmentMenuId: before.treatmentMenuId, treatmentMenu: before.treatmentMenu,
            duration: before.duration, bodyCondition: before.bodyCondition
        });
        expect((await dbCounts()).media).toBe(3);
    });

    test('BUG-F1-new: 新規入力で隠れている項目は、隠す前に入れた値を保存しない', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        await selectCustomerByName('鈴木');
        // 見えているうちに値を入れてから隠す
        await page.select('#input-treatment-menu', 'm1');
        await page.$eval('#input-duration', el => { el.value = '30'; });
        await page.$eval('#input-pain-level', el => { el.value = '8'; el.dispatchEvent(new Event('input')); });
        await page.click('#body-areas-grid input[value="腰"]');
        await page.type('#input-condition-notes', '隠す前のメモ');
        await page.type('#input-chief-complaint', '隠した項目の新規');
        const photoInput = await page.$('#record-media-area .media-file-input');
        await photoInput.uploadFile(writeTmp('new-hidden.png', Buffer.from(PNG_B64, 'base64')));
        await page.waitForFunction(() => document.querySelectorAll('#record-media-area .media-thumb-item').length === 1);
        for (const name of ['menu', 'duration', 'bodyCondition', 'photo']) await setTreatmentFieldVisible(name, false);
        await clickTab('treatment');
        await page.click('#save-record-btn');
        await waitToast('施術記録を保存しました');
        const saved = await page.evaluate(() => new Promise((res, rej) => {
            const r = indexedDB.open('smrm_db');
            r.onsuccess = () => {
                const g = r.result.transaction('treatment_records', 'readonly').objectStore('treatment_records').getAll();
                g.onsuccess = () => res(g.result.find(x => x.chiefComplaint === '隠した項目の新規'));
                g.onerror = () => rej(g.error);
            };
            r.onerror = () => rej(r.error);
        }));
        expect({
            treatmentMenuId: saved.treatmentMenuId, treatmentMenu: saved.treatmentMenu, duration: saved.duration,
            bodyCondition: saved.bodyCondition
        }).toEqual({
            treatmentMenuId: null, treatmentMenu: null, duration: null,
            bodyCondition: { painLevel: 0, stiffnessLevel: 0, fatigueLevel: 0, areas: [], notes: null }
        });
        // 取り込んだ3枚だけ。隠す前に選んだ写真は保存されない
        expect((await dbCounts()).media).toBe(3);
    });

    test('BUG-F2: 編集画面で「気になる部位」を直せる（新規入力と同じ16の選択肢・選択肢に無い部位は残す）', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        await selectCustomerByName('山田');
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForSelector('#edit-record-overlay.show');

        const grids = await page.evaluate(() => {
            const values = (sel) => [...document.querySelectorAll(`${sel} input[type="checkbox"]`)].map(cb => cb.value);
            const checked = (sel) => [...document.querySelectorAll(`${sel} input[type="checkbox"]:checked`)].map(cb => cb.value);
            return { form: values('#body-areas-grid'), edit: values('#edit-body-areas-grid'), editChecked: checked('#edit-body-areas-grid') };
        });
        expect(grids.form).toHaveLength(16);
        expect(grids.edit).toEqual(grids.form);
        expect(grids.editChecked).toEqual(['首', '腰']);

        await page.click('#edit-body-areas-grid input[value="首"]');
        await page.click('#edit-body-areas-grid input[value="右肩"]');
        await page.click('#edit-record-save');
        const after = await waitRecord('r-1', r => r.bodyCondition.areas.includes('右肩'));
        expect(after.bodyCondition.areas).toEqual(['右肩', '腰', '古傷']);
        // 部位以外の体調の値は変わらない
        expect(after.bodyCondition.painLevel).toBe(7);
        expect(after.bodyCondition.notes).toBe('寝不足');

        // 開き直すと、保存した値が反映されている
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        await page.waitForFunction(() => !document.getElementById('edit-record-save').disabled);
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForSelector('#edit-record-overlay.show');
        const checkedAgain = await page.$$eval('#edit-body-areas-grid input[type="checkbox"]:checked', els => els.map(e => e.value));
        expect(checkedAgain).toEqual(['右肩', '腰']);
    });

    test('BUG-F2b: 別の記録を開くと、前の記録の部位のチェックが残らない', async () => {
        await openFreshPage();
        const data = recordWithAll();
        data.treatmentRecords.push({ id: 'r-2', customerId: 'c-yamada', visitedAt: '2026-01-01T03:04:05.000Z', chiefComplaint: '腰痛', bodyCondition: { painLevel: 1, areas: [] } });
        await importJson(data);
        await selectCustomerByName('山田');
        const editButtons = await page.$$('#recent-records-list [data-action="record-edit"]');
        expect(editButtons.length).toBe(2);
        await editButtons[0].click();
        await page.waitForFunction(() => document.getElementById('edit-record-id').value === 'r-1');
        await page.waitForSelector('#edit-record-overlay.show');
        await cancelEdit();
        await (await page.$$('#recent-records-list [data-action="record-edit"]'))[1].click();
        await page.waitForFunction(() => document.getElementById('edit-record-id').value === 'r-2');
        await page.waitForSelector('#edit-record-overlay.show');
        const boxes = await page.$$eval('#edit-body-areas-grid input[type="checkbox"]', els => els.map(e => e.checked));
        expect(boxes).toHaveLength(16);
        expect(boxes.filter(Boolean)).toEqual([]);
    });
    // ============================================================
    // S1: 編集画面の「体調メモ」
    // ============================================================

    /** 山田さんの記録 r-1 の編集画面を開く */
    async function openEditR1() {
        await selectCustomerByName('山田');
        await page.waitForFunction(() => !document.getElementById('edit-record-save').disabled);
        await page.click('#recent-records-list [data-action="record-edit"]');
        await page.waitForFunction(() => document.getElementById('edit-record-id').value === 'r-1');
        await page.waitForSelector('#edit-record-overlay.show');
    }

    test('S1-1: 編集画面に体調メモの欄があり、開くと記録の値が入り、保存で書き戻す', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        await openEditR1();
        const field = await page.$eval('#edit-condition-notes', el => ({
            value: el.value, maxLength: el.maxLength, tag: el.tagName,
            inCondition: !!el.closest('[data-field-key="treatment.bodyCondition"]')
        }));
        // 新規入力の #input-condition-notes と同じ上限
        const inputMax = await page.$eval('#input-condition-notes', el => el.maxLength);
        expect(field).toEqual({ value: '寝不足', maxLength: inputMax, tag: 'TEXTAREA', inCondition: true });
        expect(inputMax).toBe(2000);

        await page.$eval('#edit-condition-notes', el => { el.value = ''; });
        await page.type('#edit-condition-notes', '  よく眠れた  ');
        await page.click('#edit-record-save');
        const after = await waitRecord('r-1', r => r.bodyCondition.notes === 'よく眠れた');
        // 体調メモ以外の体調の値は変わらない
        expect(after.bodyCondition.painLevel).toBe(7);
        expect(after.bodyCondition.areas).toEqual(['首', '腰', '古傷']);

        // 開き直すと保存した値が入っている。空にして保存すると null になる
        await page.waitForFunction(() => !document.getElementById('edit-record-overlay').classList.contains('show'));
        await openEditR1();
        expect(await page.$eval('#edit-condition-notes', el => el.value)).toBe('よく眠れた');
        await page.$eval('#edit-condition-notes', el => { el.value = '   '; });
        await page.click('#edit-record-save');
        await waitRecord('r-1', r => r.bodyCondition.notes === null);
    });

    test('S1-2: 編集画面の体調メモが2000文字を超えると、新規入力と同じ検証で止まり、記録は変わらない', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        const before = await readRecord('r-1');
        await openEditR1();
        // maxlength を超える値は貼り付け等の入力では入らないので、検証そのものを見るために直接入れる
        await page.$eval('#edit-condition-notes', el => { el.value = 'あ'.repeat(2001); });
        await page.click('#edit-record-save');
        await waitToast('体調メモは2000文字以内で入力してください');
        expect(await page.$eval('#edit-record-overlay', el => el.classList.contains('show'))).toBe(true);
        expect(await readRecord('r-1')).toEqual(before);

        // 新規入力でも同じ検証で止まる
        await cancelEdit();
        await page.$eval('#input-condition-notes', el => { el.value = 'あ'.repeat(2001); });
        await page.type('#input-chief-complaint', '体調メモの上限');
        await page.click('#save-record-btn');
        await waitToast('体調メモは2000文字以内で入力してください');
        expect((await dbCounts()).records).toBe(1);
    });

    test('S1-3: 表示設定で体調レベルを隠すと、編集画面の体調メモも隠れ、保存しても値は保たれる', async () => {
        await openFreshPage();
        await importJson(recordWithAll());
        await setTreatmentFieldVisible('bodyCondition', false);
        await openEditR1();
        expect(await shownMap(['#edit-condition-notes'])).toEqual({ '#edit-condition-notes': false });
        await page.$eval('#edit-condition-notes', el => { el.value = '見えない欄の値'; });
        await page.$eval('#edit-chief-complaint', el => { el.value = '肩こり（隠したまま編集）'; });
        await page.click('#edit-record-save');
        const after = await waitRecord('r-1', r => r.chiefComplaint === '肩こり（隠したまま編集）');
        expect(after.bodyCondition.notes).toBe('寝不足');

        // 戻すと欄が出て、保たれた値が入る
        await setTreatmentFieldVisible('bodyCondition', true);
        await openEditR1();
        expect(await shownMap(['#edit-condition-notes'])).toEqual({ '#edit-condition-notes': true });
        expect(await page.$eval('#edit-condition-notes', el => el.value)).toBe('寝不足');
    });
    // ============================================================
    // 初めて開いた端末のトースト（BUG-T1）
    // ============================================================

    /** 描き終わるまで（トーストの出入りで上の枠の高さが変わった後）待つ */
    const nextFrames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

    /**
     * 上の部品（題名・更新の案内・エクスポートのお勧め・タブの並び）とトーストの重なりと、上の操作が押せるか（elementFromPoint）を調べる。
     * tabs: false は下へ送った画面。タブの並びは上に固定しないので、固定の枠の下へ流れて見えなくなるのが本来の形で、見ない
     */
    const topLayout = ({ tabs = true } = {}) => page.evaluate((checkTabs) => {
        const shown = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
        const crosses = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const parts = { header: '.app-header', update: '#update-banner', exportReminder: '#export-reminder-banner' };
        if (checkTabs) parts.tabs = '#tab-nav';
        const toasts = [...document.querySelectorAll('#toast-container .toast')].filter(shown);
        const overlaps = [];
        for (const [name, sel] of Object.entries(parts)) {
            const el = document.querySelector(sel);
            if (!shown(el)) continue;
            toasts.forEach((t, i) => {
                if (crosses(t.getBoundingClientRect(), el.getBoundingClientRect())) overlaps.push(`トースト${i + 1}×${name}`);
            });
        }
        const controls = ['#header-manual-link', '#scroll-to-top-btn', '#update-banner-btn', '#update-banner-close',
            '#export-reminder-dont-show', '#export-reminder-to-settings', '#export-reminder-close', '#toast-container .toast-clickable'];
        if (checkTabs) controls.push(...[...document.querySelectorAll('#tab-nav button')].map(b => `#tab-nav button[data-tab="${b.dataset.tab}"]`));
        const blocked = [];
        for (const sel of controls) {
            const el = document.querySelector(sel);
            if (!shown(el)) continue;
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (!hit || !(hit === el || el.contains(hit))) blocked.push(`${sel} → ${hit ? (hit.id || hit.className || hit.tagName) : 'null'}`);
        }
        return { toasts: toasts.length, overlaps, blocked };
    }, tabs);

    // 本番を幅 375px で初めて開くと、お知らせのトースト（自動で消えない）が題名とエクスポートのお勧めの文字を覆っていた（2026-12-08）。
    // トーストは上の枠（.app-top: 題名・更新の案内・エクスポートのお勧め・タブの並び）の中、タブの並びの下の帯として出し、
    // 出ている間は枠が伸びて中身が下へずれる。何も覆わない
    test.each([[375, 667], [1280, 800]])('BUG-T1: 幅 %dpx・初めて開いた端末で、お知らせのトーストがタブの並びの下の帯に出て、題名・エクスポートのお勧め・更新の案内・タブの並びを覆わず、上の操作とタブが押せる', async (width, height) => {
        await openFreshPage(BASE_URL, { notices: true, viewport: { width, height } });
        await page.waitForFunction(() => !!document.querySelector('#toast-container .toast-clickable.show')
            && getComputedStyle(document.getElementById('export-reminder-banner')).display !== 'none', { timeout: 30000 });
        await nextFrames();
        // 開いた直後。帯はタブの並びの下
        expect(await topLayout()).toEqual({ toasts: 1, overlaps: [], blocked: [] });
        expect(await page.evaluate(() => document.querySelector('#toast-container .toast-clickable').getBoundingClientRect().top
            >= document.getElementById('tab-nav').getBoundingClientRect().bottom)).toBe(true);

        // 更新の案内が出ても
        await page.evaluate(() => showUpdateBanner());
        await nextFrames();
        expect(await topLayout()).toEqual({ toasts: 1, overlaps: [], blocked: [] });

        // 帯に出る別のトースト（誤り）が足されても
        await page.evaluate(() => showMessage(null, '入力を確かめてください', 'error'));
        await page.waitForFunction(() => document.querySelectorAll('#toast-container .toast.show').length === 2);
        await nextFrames();
        expect(await topLayout()).toEqual({ toasts: 2, overlaps: [], blocked: [] });

        // 下へ送った画面でも（設定のタブは長い）。タブの並びも上に固定したので、送っても押せる
        await clickTab('settings');
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await nextFrames();
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        expect(await topLayout()).toEqual({ toasts: 2, overlaps: [], blocked: [] });
        expect(pageErrors).toEqual([]);
    });

    /** 開いている窓の見出し・入力欄・ボタンと、帯のトーストの重なり。窓の帯の位置（見出しの下・最初の入力欄やボタンより上）も見る */
    const overlayLayout = (overlaySel) => page.evaluate((sel) => {
        const ov = document.querySelector(sel);
        const crosses = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const toasts = [...document.querySelectorAll('#toast-container .toast:not(.toast-success)')];
        const heading = ov.querySelector('h3');
        const controls = [...ov.querySelectorAll('input:not([type="hidden"]), select, textarea, button, .form-group label')]
            .filter(el => el.getClientRects().length > 0 && !el.closest('#toast-container'));
        const overlaps = [];
        toasts.forEach((t, i) => {
            const tr = t.getBoundingClientRect();
            if (crosses(tr, heading.getBoundingClientRect())) overlaps.push(`トースト${i + 1}×見出し`);
            controls.forEach((c) => { if (crosses(tr, c.getBoundingClientRect())) overlaps.push(`トースト${i + 1}×${c.id || c.tagName}`); });
        });
        const box = document.getElementById('toast-container');
        const first = controls[0];
        return {
            inOverlay: !!box.closest(sel),
            belowHeading: box.getBoundingClientRect().top >= heading.getBoundingClientRect().bottom,
            aboveFirstControl: !first || box.getBoundingClientRect().bottom <= first.getBoundingClientRect().top,
            toasts: toasts.length,
            overlaps
        };
    }, overlaySel);

    // 窓（.overlay）を開いている間のトーストは、窓の見出し（「新規顧客登録」）を覆っていた（2026-12-08。上に重ねていたため）。
    // 窓が開いている間は、トーストを窓の中の帯（見出しのすぐ下・入力欄より上）に置き、閉じたら上の枠の帯に戻す
    test.each([[375, 667], [1280, 800]])('BUG-T2: 幅 %dpx・窓を開いている間のトーストは窓の見出しの下の帯に出て、見出し・入力欄・ボタンを覆わず、閉じると上の枠の帯に戻る', async (width, height) => {
        await openFreshPage(BASE_URL, { notices: true, viewport: { width, height } });
        await page.waitForFunction(() => !!document.querySelector('#toast-container .toast-clickable.show'), { timeout: 30000 });
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        await page.evaluate(() => showMessage(null, '氏名を入力してください', 'error'));
        await nextFrames();
        // お知らせ（開く前から出ていた）と誤りの2つが、窓の中の帯にある
        expect(await overlayLayout('#customer-form-overlay')).toEqual({
            inOverlay: true, belowHeading: true, aboveFirstControl: true, toasts: 2, overlaps: []
        });
        // 窓の中を一番下まで送ってから出した誤りも、帯（見出しの下）が見える所まで送って見せる
        await page.evaluate(() => { const c = document.querySelector('#customer-form-overlay .overlay-content'); c.scrollTop = c.scrollHeight; });
        await page.evaluate(() => showMessage(null, '電話番号の形式が正しくありません', 'error'));
        await nextFrames();
        expect(await page.evaluate(() => {
            const t = [...document.querySelectorAll('#toast-container .toast-error')].pop();
            const r = t.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !!hit && t.contains(hit);
        })).toBe(true);
        expect((await overlayLayout('#customer-form-overlay')).overlaps).toEqual([]);

        // 確認の窓が重なると、帯はいちばん上の窓（確認）へ移る（入力があるので、キャンセルで確認が出る）
        await page.type('#input-customer-name', '山田');
        await page.click('#customer-form-cancel');
        await page.waitForSelector('#confirm-overlay.show');
        await nextFrames();
        expect(await overlayLayout('#confirm-overlay')).toEqual(expect.objectContaining({ inOverlay: true, belowHeading: true, aboveFirstControl: true, overlaps: [] }));
        await page.click('#confirm-ok');
        await page.waitForFunction(() => !document.querySelector('.overlay.show'));
        await nextFrames();
        // 窓を閉じると、残ったトースト（誤り・お知らせは自動で消えない）は上の枠の帯に戻り、何も覆わない
        expect(await page.evaluate(() => document.getElementById('toast-container').closest('.app-top') !== null)).toBe(true);
        expect(await topLayout()).toEqual(expect.objectContaining({ overlaps: [], blocked: [] }));
        expect(pageErrors).toEqual([]);
    });

    /** 帯の外の目印の位置（中身がずれていないか） */
    const contentTop = (sel) => page.$eval(sel, el => Math.round(el.getBoundingClientRect().top));
    /** いま浮いている成功の知らせの真ん中の高さに el の真ん中が来るよう送り、その点で el が押せるか */
    const pressableUnderSuccess = (sel, scroller) => page.evaluate((s, sc) => {
        const t = [...document.querySelectorAll('#toast-container .toast-success')].pop();
        const el = document.querySelector(s);
        const tr = t.getBoundingClientRect();
        const box = sc ? document.querySelector(sc) : null;
        const delta = (el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2) - (tr.top + tr.height / 2);
        if (box) box.scrollTop += delta; else window.scrollBy(0, delta);
        const r = el.getBoundingClientRect();
        const t2 = t.getBoundingClientRect();
        // ボタンと知らせ（と、窓の中なら窓の見えている範囲）が重なる矩形の真ん中で押す
        const clip = box ? box.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
        const left = Math.max(r.left, t2.left, clip.left);
        const right = Math.min(r.right, t2.right, clip.right);
        const top = Math.max(r.top, t2.top, clip.top);
        const bottom = Math.min(r.bottom, t2.bottom, clip.bottom);
        const underToast = left < right && top < bottom;
        const x = (left + right) / 2;
        const y = (top + bottom) / 2;
        const hit = document.elementFromPoint(x, y);
        return { underToast, pressable: !!hit && (hit === el || el.contains(hit)) };
    }, sel, scroller || null);

    // 自動で消える短い知らせ（success）は帯に入れると、消えるときに上の枠が縮んで中身が上へずれた。
    // success だけは画面の下に浮かせ、押す操作を下へ通す（pointer-events: none）。info・error・お知らせは帯のまま
    test.each([[375, 667], [1280, 800]])('BUG-T3: 幅 %dpx・成功の知らせは画面の下に浮き、出ている間も消えた後も中身がずれず、真下のボタンが押せる（窓を開いている間も）。知らせには読み上げの役割が付く', async (width, height) => {
        await openFreshPage(BASE_URL, { viewport: { width, height } });
        // 顧客を25人入れ、一覧の下の「新規顧客登録」（幅いっぱいのボタン）を知らせの高さまで送れるようにする
        const customers = Array.from({ length: 25 }, (_, i) => ({
            id: `c-${i}`, customerCode: `C${String(i + 1).padStart(4, '0')}`, name: `顧客 ${i + 1}`, nameKana: `こきゃく ${i + 1}`, allergies: [], medicalHistory: []
        }));
        await importJson(validData({ customers, treatmentRecords: [], media: [] }));
        await page.waitForFunction(() => !document.querySelector('#toast-container .toast-success'), { timeout: 10000 });
        await clickTab('customers');
        await page.waitForFunction(() => document.querySelectorAll('.customer-card').length >= 10);
        const mark = '#customer-search';
        const before = await contentTop(mark);
        await page.evaluate(() => showMessage(null, '保存しました', 'success'));
        await page.waitForSelector('#toast-container .toast-success.show');
        await nextFrames();
        expect(await contentTop(mark)).toBe(before);
        expect(await page.evaluate(() => {
            const r = document.querySelector('#toast-container .toast-success').getBoundingClientRect();
            return r.bottom <= window.innerHeight && r.top > window.innerHeight / 2;
        })).toBe(true);
        // 真下のボタン（一覧の下の「新規顧客登録」を知らせの高さへ送る）が押せる
        expect(await pressableUnderSuccess('#add-customer-btn')).toEqual({ underToast: true, pressable: true });
        // 消えた後も中身はずれない
        await page.evaluate(() => window.scrollTo(0, 0));
        await nextFrames();
        const beforeGone = await contentTop(mark);
        await page.waitForFunction(() => !document.querySelector('#toast-container .toast-success'), { timeout: 10000 });
        await nextFrames();
        expect(await contentTop(mark)).toBe(beforeGone);

        // 窓を開いている間も同じ（窓の帯に入れず、下に浮かせる）
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        const heading = () => page.$eval('#customer-form-title', el => Math.round(el.getBoundingClientRect().top));
        const headBefore = await heading();
        await page.evaluate(() => showMessage(null, '保存しました', 'success'));
        await page.waitForSelector('#toast-container .toast-success.show');
        await nextFrames();
        expect(await heading()).toBe(headBefore);
        // 窓の中の幅いっぱいの欄（メモ）を知らせの高さへ送る。375px では右下の保存ボタンも知らせの下に来る
        const underInOverlay = ['#input-customer-memo', ...(width < 600 ? ['#customer-form-save'] : [])];
        for (const sel of underInOverlay) {
            expect({ sel, ...(await pressableUnderSuccess(sel, '#customer-form-overlay .overlay-content')) })
                .toEqual({ sel, underToast: true, pressable: true });
        }

        // 読み上げの役割: 誤りは alert、それ以外は status（polite）
        await page.evaluate(() => {
            showMessage(null, '誤り', 'error');
            showMessage(null, '知らせ', 'info');
            showNotificationToast('お知らせ');
        });
        expect(await page.$$eval('#toast-container .toast', ts => ts.map(t => [t.className.replace(/\s*show\s*/, ' ').trim(), t.getAttribute('role'), t.getAttribute('aria-live')])))
            .toEqual(expect.arrayContaining([
                ['toast toast-success', 'status', 'polite'],
                ['toast toast-error', 'alert', null],
                ['toast toast-info', 'status', 'polite'],
                ['toast toast-info toast-clickable', 'status', 'polite']
            ]));
        expect(pageErrors).toEqual([]);
    });

    /**
     * 窓（.overlay）を1つずつ開き、右上の版の表示（#app-info-display）と左上の先頭へ戻るボタンの真ん中、
     * 窓の中身の左上・右上の角あたりを elementFromPoint で当て、窓の中の要素に当たるかを見る。
     * 窓は DOM にあるものを全部たどる（窓を足しても漏れない）。開き方は class の show を付けるだけで、重なりの順だけを見る
     */
    const overlayCornerHits = () => page.evaluate(() => {
        const name = (el) => el ? (el.id ? `#${el.id}` : (el.className || el.tagName)) : 'null';
        const center = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
        const result = {};
        for (const overlay of document.querySelectorAll('.overlay')) {
            overlay.classList.add('show');
            const content = overlay.querySelector('.overlay-content, .media-lightbox-content');
            const points = {
                版の表示: center(document.getElementById('app-info-display')),
                先頭へ戻る: center(document.getElementById('scroll-to-top-btn'))
            };
            const r = content && content.getBoundingClientRect();
            if (r && r.width > 0 && r.height > 0) {
                points.左上の角 = [r.left + 6, r.top + 6];
                points.右上の角 = [r.right - 6, r.top + 6];
            }
            const outside = [];
            for (const [label, [x, y]] of Object.entries(points)) {
                const hit = document.elementFromPoint(x, y);
                if (!hit || !overlay.contains(hit)) outside.push(`${label} → ${name(hit)}`);
            }
            result[overlay.id] = outside;
            overlay.classList.remove('show');
        }
        return result;
    });

    // 窓（新規顧客登録など）を開くと、右上の版の表示と左上の先頭へ戻るボタン（どちらも z-index 9999）が窓の上に重なって見えていた（2026-12-08・幅 375px）。
    // 窓が開いている間は窓の下に描き、窓が開いていないときは今までどおり題名の帯の上に出す
    test.each([[375, 667], [1280, 800]])('BUG-T4: 幅 %dpx・どの窓を開いても、版の表示と先頭へ戻るボタンは窓の上に出ず、窓の中身の左上・右上は窓の中の要素に当たる。窓が無いときは2つとも題名の帯の上に出る', async (width, height) => {
        await openFreshPage(BASE_URL, { viewport: { width, height } });
        await page.waitForFunction(() => (document.getElementById('app-info-display').textContent || '').startsWith('Build:'));
        // 版の表示は押せない（pointer-events: none）ので当てても素通りする。描く順を当てで見るため、この試験の間だけ当たるようにする
        await page.evaluate(() => { document.getElementById('app-info-display').style.pointerEvents = 'auto'; });
        // 窓が無いときは、題名の帯の上で2つとも当たる
        expect(await page.evaluate(() => ['app-info-display', 'scroll-to-top-btn'].map((id) => {
            const el = document.getElementById(id);
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return [id, hit === el || el.contains(hit) ? 'その要素' : (hit ? (hit.id || hit.className || hit.tagName) : 'null')];
        }))).toEqual([['app-info-display', 'その要素'], ['scroll-to-top-btn', 'その要素']]);
        const ids = await page.evaluate(() => [...document.querySelectorAll('.overlay')].map(o => o.id));
        expect(ids).toEqual(expect.arrayContaining(['confirm-overlay', 'customer-form-overlay', 'edit-record-overlay',
            'media-lightbox-overlay', 'record-detail-overlay', 'customer-detail-overlay']));
        const hits = await overlayCornerHits();
        expect(hits).toEqual(Object.fromEntries(ids.map(id => [id, []])));
        // 実際の操作で開いた窓（新規顧客登録）でも同じ
        await clickTab('customers');
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay.show');
        expect(await page.evaluate(() => {
            const overlay = document.getElementById('customer-form-overlay');
            const r = overlay.querySelector('.overlay-content').getBoundingClientRect();
            const badge = document.getElementById('app-info-display').getBoundingClientRect();
            const back = document.getElementById('scroll-to-top-btn').getBoundingClientRect();
            return [[r.left + 6, r.top + 6], [r.right - 6, r.top + 6],
                [badge.left + badge.width / 2, badge.top + badge.height / 2], [back.left + back.width / 2, back.top + back.height / 2]]
                .map(([x, y]) => overlay.contains(document.elementFromPoint(x, y)));
        })).toEqual([true, true, true, true]);
    });
});
