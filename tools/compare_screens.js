/**
 * compare_screens.js - 2つの版の主要な画面を同じ幅で撮り、画素の差を数える
 *
 * CSP の書き換え（インラインの style をクラスへ移す）で見た目が変わっていないかを確かめるために使う。
 * 2つのフォルダを、それぞれの vercel.json のヘッダー（CSP を含む）を付けて配信し、
 * 同じデータ・同じ操作で画面を開いて撮り、pixelmatch で比べる。
 * あわせて、後の版で CSP 違反（securitypolicyviolation）が出ないかも数える。
 *
 * 使い方（テスト用コンテナの中で。日本語フォントと固定の Chrome が入っている）:
 *   docker compose run --rm --no-deps -v <before>:/before:ro -v <out>:/out smrm-test \
 *     node tools/compare_screens.js /before /app/local_app /out
 *
 * 出力: <out>/<名前>-<幅>-{before,after,diff}.png と <out>/result.json
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');

const [BEFORE_DIR, AFTER_DIR, OUT_DIR] = process.argv.slice(2);
if (!BEFORE_DIR || !AFTER_DIR || !OUT_DIR) {
    console.error('usage: node tools/compare_screens.js <beforeDir> <afterDir> <outDir>');
    process.exit(2);
}
const WIDTHS = [375, 1280];
const HEIGHT = { 375: 812, 1280: 900 };
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };

function serve(root) {
    const server = http.createServer((req, res) => {
        const headers = { 'Cache-Control': 'no-store' };
        try {
            const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
            for (const rule of vercel.headers || []) for (const h of rule.headers) headers[h.key] = h.value;
        } catch (e) { /* vercel.json が無い版 */ }
        let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (rel === '/') rel = '/index.html';
        const file = path.join(root, path.normalize(rel));
        if (!file.startsWith(path.resolve(root)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404, headers);
            res.end();
            return;
        }
        headers['Content-Type'] = TYPES[path.extname(file)] || 'application/octet-stream';
        res.writeHead(200, headers);
        res.end(fs.readFileSync(file));
    });
    return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

const SEED = {
    customers: [
        {
            id: 'c-1', customerCode: 'C0001', name: '山田 花子', nameKana: 'やまだ はなこ', gender: 'female',
            birthDate: '1980-04-01', phone: '090-0000-0001', email: 'hanako@example.com', address: '大阪府大阪市北区1-1',
            occupation: '会社員', firstVisitDate: '2026-01-05', practitioner: '佐藤', memo: '腰に古傷あり',
            allergies: [{ allergen: 'ラテックス', severity: 'severe' }], medicalHistory: [{ condition: '腰椎椎間板ヘルニア' }],
            createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z'
        },
        {
            id: 'c-2', customerCode: 'C0002', name: '鈴木 一郎', nameKana: 'すずき いちろう', gender: 'male',
            allergies: [], medicalHistory: [], createdAt: '2026-01-06T00:00:00.000Z', updatedAt: '2026-01-06T00:00:00.000Z'
        }
    ],
    records: [
        {
            id: 'r-1', customerId: 'c-1', visitedAt: '2026-01-05T01:00:00.000Z', chiefComplaint: '肩こりがひどい',
            bodyFindings: '僧帽筋の緊張', treatmentContent: '指圧・ストレッチ', afterNotes: '次回は2週間後',
            treatmentMenuId: null, treatmentMenu: null, duration: 60,
            bodyCondition: { painLevel: 6, stiffnessLevel: 8, fatigueLevel: 3, areas: ['首', '右肩'], notes: '寝不足が続いている' },
            createdAt: '2026-01-05T01:00:00.000Z', updatedAt: '2026-01-05T01:00:00.000Z'
        },
        {
            id: 'r-2', customerId: 'c-1', visitedAt: '2026-01-19T01:00:00.000Z', chiefComplaint: '腰の張り',
            treatmentContent: '腰部の揉捏', afterNotes: 'セルフケアを指導', duration: 45,
            bodyCondition: { painLevel: 4, stiffnessLevel: 5, fatigueLevel: 2, areas: ['腰'], notes: null },
            createdAt: '2026-01-19T01:00:00.000Z', updatedAt: '2026-01-19T01:00:00.000Z'
        }
    ]
};

/** 画面ごとの開き方。page は読み込み済み・データ入り・顧客タブの状態で渡る */
const SCREENS = [
    { name: 'customers', open: async () => {} },
    { name: 'customer-form', open: async (p) => { await p.click('#add-customer-btn'); await p.waitForSelector('#customer-form-overlay.show'); }, viewportOnly: true },
    { name: 'customer-detail', open: async (p) => { await p.click('#customer-list [data-action="customer-detail"]'); await p.waitForSelector('#customer-detail-overlay.show'); await p.waitForFunction(() => document.querySelector('#customer-detail-overlay').textContent.includes('ラテックス')); }, viewportOnly: true },
    { name: 'treatment', open: async (p) => { await selectFirstCustomer(p); } },
    { name: 'record-edit', open: async (p) => { await selectFirstCustomer(p); await p.click('#recent-records-list [data-action="record-edit"]'); await p.waitForSelector('#edit-record-overlay.show'); }, viewportOnly: true },
    { name: 'record-detail', open: async (p) => { await selectFirstCustomer(p); await p.click('#recent-records-list [data-action="record-detail"]'); await p.waitForSelector('#record-detail-overlay.show'); }, viewportOnly: true },
    { name: 'confirm', open: async (p) => { await selectFirstCustomer(p); await p.click('#recent-records-list [data-action="record-delete"]'); await p.waitForSelector('#confirm-overlay.show'); }, viewportOnly: true },
    { name: 'history', open: async (p) => { await selectFirstCustomer(p); await clickTab(p, 'history'); await p.waitForFunction(() => document.querySelectorAll('#timeline-container .timeline-entry, #timeline-container [data-id]').length > 0); } },
    { name: 'settings', open: async (p) => { await clickTab(p, 'settings'); } },
    { name: 'update-banner', open: async (p) => { await p.evaluate(() => showUpdateBanner()); } },
    { name: 'export-reminder', open: async (p) => { await p.evaluate(() => showExportReminderBanner()); } },
    { name: 'print-treatment', open: async (p) => { await selectFirstCustomer(p); await p.emulateMediaType('print'); } },
    { name: 'manual', url: '/manual.html' },
    { name: 'promotion', url: '/promotion.html' },
    { name: 'notify', url: '/notify.html' }
];

async function clickTab(p, tab) {
    const before = await p.$eval('body', el => Number(el.dataset.tabSwitchSeq) || 0);
    await p.evaluate((t) => document.querySelector(`.tab-nav button[data-tab="${t}"]`).click(), tab);
    await p.waitForFunction((b) => (Number(document.body.dataset.tabSwitchSeq) || 0) > b, {}, before);
}

async function selectFirstCustomer(p) {
    const before = await p.$eval('body', el => Number(el.dataset.customerSelectSeq) || 0);
    await p.evaluate(() => [...document.querySelectorAll('#customer-list .customer-card')].find(c => c.textContent.includes('山田')).click());
    await p.waitForFunction((b) => (Number(document.body.dataset.customerSelectSeq) || 0) > b, {}, before);
}

async function seed(page) {
    await page.evaluate((data) => new Promise((res, rej) => {
        const r = indexedDB.open('smrm_db');
        r.onsuccess = () => {
            const tx = r.result.transaction(['customers', 'treatment_records'], 'readwrite');
            data.customers.forEach(c => tx.objectStore('customers').put(c));
            data.records.forEach(x => tx.objectStore('treatment_records').put(x));
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        };
        r.onerror = () => rej(r.error);
    }), SEED);
}

async function shoot(browser, baseUrl, screen, width, file) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const violations = [];
    page.on('console', (m) => { if (/Refused to|Content Security Policy/i.test(m.text())) violations.push(m.text()); });
    await page.evaluateOnNewDocument(() => {
        localStorage.setItem('smrm_notification_enabled', '0');
        localStorage.setItem('smrm_export_reminder_enabled', '0');
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`));
        // 時刻で変わる表示（日付の初期値・経過日数）を揃える
        const fixed = new Date('2026-02-01T03:00:00.000Z').getTime();
        const RealDate = Date;
        // eslint-disable-next-line no-global-assign
        Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } };
    });
    await page.setViewport({ width, height: HEIGHT[width] });
    if (screen.url) {
        await page.goto(baseUrl + screen.url, { waitUntil: 'networkidle0' });
    } else {
        await page.goto(baseUrl, { waitUntil: 'load' });
        await page.waitForFunction(() => document.body.dataset.appReady === 'true');
        await seed(page);
        await page.reload({ waitUntil: 'load' });
        await page.waitForFunction(() => document.body.dataset.appReady === 'true');
        await page.waitForFunction(() => document.querySelectorAll('#customer-list .customer-card').length === 2);
        await screen.open(page);
    }
    await page.evaluate(() => document.fonts.ready);
    // カーソルの点滅・アニメーションで差が出ないよう止める（CSSOM なので CSP に当たらない）
    await page.evaluate(() => {
        if (document.activeElement) document.activeElement.blur();
        document.getAnimations().forEach(a => a.finish());
    });
    await page.screenshot({ path: file, fullPage: !screen.viewportOnly });
    const csp = await page.evaluate(() => window.__csp || []);
    await context.close();
    return [...csp, ...violations];
}

function compare(a, b, diffFile) {
    const A = PNG.sync.read(fs.readFileSync(a));
    const B = PNG.sync.read(fs.readFileSync(b));
    if (A.width !== B.width || A.height !== B.height) {
        return { sizeDiffers: true, before: [A.width, A.height], after: [B.width, B.height], diffPixels: null };
    }
    const diff = new PNG({ width: A.width, height: A.height });
    const n = pixelmatch(A.data, B.data, diff.data, A.width, A.height, { threshold: 0.1 });
    fs.writeFileSync(diffFile, PNG.sync.write(diff));
    return { sizeDiffers: false, size: [A.width, A.height], diffPixels: n, ratio: +(n / (A.width * A.height)).toFixed(6) };
}

(async () => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const before = await serve(path.resolve(BEFORE_DIR));
    const after = await serve(path.resolve(AFTER_DIR));
    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--font-render-hinting=none'] });
    const results = [];
    try {
        // ONLY=manual,notify のように名前で絞れる
        const only = (process.env.ONLY || '').split(',').filter(Boolean);
        for (const screen of SCREENS.filter(x => only.length === 0 || only.includes(x.name))) {
            for (const width of WIDTHS) {
                const base = path.join(OUT_DIR, `${screen.name}-${width}`);
                const cspBefore = await shoot(browser, before.url, screen, width, `${base}-before.png`);
                const cspAfter = await shoot(browser, after.url, screen, width, `${base}-after.png`);
                const r = { screen: screen.name, width, ...compare(`${base}-before.png`, `${base}-after.png`, `${base}-diff.png`), cspBefore: cspBefore.length, cspAfter };
                results.push(r);
                console.log(JSON.stringify(r));
            }
        }
    } finally {
        await browser.close();
        before.server.close();
        after.server.close();
    }
    fs.writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(results, null, 1));
    // 画素の差・大きさの違い・後の版の CSP 違反が1つでもあれば失敗で終える（差は目で見て意図どおりか確かめる）
    const bad = results.filter(r => r.sizeDiffers || r.diffPixels > 0 || r.cspAfter.length > 0);
    if (bad.length) {
        console.error(`差または CSP 違反のある画面: ${bad.map(r => `${r.screen}-${r.width}`).join(', ')}`);
        process.exitCode = 1;
    }
})().catch((e) => { console.error(e); process.exit(1); });
