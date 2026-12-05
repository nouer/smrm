#!/usr/bin/env node
/**
 * take_screenshots.js - ユーザーマニュアル・紹介ページ用の画面写真（docs/images/01〜15）を撮り直す
 *
 * 使い方:
 *   bash scripts/build.sh                      # アプリを http://localhost:8086 で起動
 *   PUPPETEER_SKIP_DOWNLOAD=1 npm ci           # 初回のみ（ブラウザは手元の Chrome を使う）
 *   node tools/take_screenshots.js             # docs/images/*.png を上書き
 *   bash scripts/build-docs.sh                 # local_app/docs-images と manual.html に反映
 *
 * 環境変数:
 *   SMRM_URL    撮影対象（既定 http://localhost:${SMRM_PORT:-8086}）
 *   CHROME_BIN  ブラウザ（既定は chromium-browser / chromium / google-chrome / google-chrome-stable を順に探す）
 *   ONLY        撮る番号をカンマ区切りで限定（例: ONLY=03,12）
 *
 * 日本語フォントが入った環境で動かすこと（テスト用コンテナは ttf-freefont だけなので文字が化ける）。
 * データは公開中のサンプルデータ（local_app/sample_data.json）を使う。ブラウザは毎回新しいプロファイルで開くので、
 * 手元のブラウザのデータには触れない。
 */
const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

const BASE_URL = process.env.SMRM_URL || `http://localhost:${process.env.SMRM_PORT || 8086}`;
const OUT_DIR = path.join(__dirname, '..', 'docs', 'images');
const ONLY = (process.env.ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
const DESKTOP = { width: 1280, height: 900 };

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function findBrowser() {
    const explicit = (process.env.CHROME_BIN || '').trim();
    const candidates = explicit
        ? [explicit]
        : ['chromium-browser', 'chromium', 'google-chrome', 'google-chrome-stable'];
    for (const name of candidates) {
        try {
            return execFileSync('which', [name], { encoding: 'utf-8' }).trim();
        } catch (e) { /* 次の候補へ */ }
    }
    throw new Error(`ブラウザが見つかりません（${candidates.join(' / ')}）。CHROME_BIN で指定してください`);
}

const wanted = (no) => ONLY.length === 0 || ONLY.includes(no);

async function shot(page, no, name, opts = {}) {
    if (!wanted(no)) return;
    await sleep(400);
    await assertNoOverlay(page, opts.overlay ? [opts.overlay] : []);
    // 撮影の邪魔になる一時表示（トースト）を消す
    await page.evaluate(() => document.querySelectorAll('#toast-container .toast').forEach(t => t.remove()));
    const file = path.join(OUT_DIR, `${no}_${name}.png`);
    if (opts.untilSelector) {
        // ページ先頭から、指定した要素の下端（＋余白）までを撮る
        const bottom = await page.evaluate((sel) => {
            const r = document.querySelector(sel).getBoundingClientRect();
            return Math.ceil(r.bottom + window.scrollY);
        }, opts.untilSelector);
        const width = page.viewport().width;
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
            path: file,
            clip: { x: 0, y: 0, width, height: bottom + 24 },
            captureBeyondViewport: true
        });
    } else {
        await page.screenshot({ path: file, fullPage: !!opts.fullPage });
    }
    console.log(`  ${no}_${name}.png`);
}

async function clickTab(page, tab) {
    await page.evaluate(() => document.querySelectorAll('#toast-container .toast').forEach(t => t.remove()));
    await page.click(`.tab-nav button[data-tab="${tab}"]`);
    await sleep(500);
    await page.evaluate(() => window.scrollTo(0, 0));
}

/** 要素がヘッダーのすぐ下に来るようにスクロールする */
async function scrollBelowHeader(page, selector, gap = 0) {
    await page.evaluate((sel, g) => {
        const el = document.querySelector(sel);
        const header = document.querySelector('.app-header');
        const top = el.getBoundingClientRect().top + window.scrollY;
        window.scrollTo(0, top - (header ? header.offsetHeight : 0) - g);
    }, selector, gap);
    await sleep(300);
}

/** 設定タブで見出しが title のカードに目印を付け、そのセレクタを返す */
async function markSettingsCard(page, title) {
    const id = await page.evaluate((t) => {
        const h3 = [...document.querySelectorAll('#tab-settings h3')].find(h => h.textContent.trim() === t);
        if (!h3) return null;
        const card = h3.closest('.card');
        card.dataset.shot = t;
        return t;
    }, title);
    if (!id) throw new Error(`設定タブに「${title}」のカードがありません`);
    return `#tab-settings .card[data-shot="${title}"]`;
}

async function waitOverlayClosed(page, id) {
    await page.waitForFunction((i) => !document.getElementById(i).classList.contains('show'), { timeout: 5000 }, id);
    await sleep(300);
}

/** 写真に重なる画面（確認・詳細など）が開いたままになっていないか確かめる */
async function assertNoOverlay(page, allow = []) {
    const open = await page.evaluate(() => [...document.querySelectorAll('.overlay.show')].map(o => o.id));
    const unexpected = open.filter(id => !allow.includes(id));
    if (unexpected.length > 0) throw new Error('重なった画面が開いたまま: ' + unexpected.join(', '));
}

async function waitOverlay(page, id) {
    await page.waitForFunction((i) => document.getElementById(i).classList.contains('show'), { timeout: 5000 }, id);
    await sleep(300);
}

async function setValue(page, selector, value) {
    await page.evaluate((sel, v) => {
        const el = document.querySelector(sel);
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
}

/** 写真に出したい顧客: アレルギーがあり、施術記録が3件以上ある最初の顧客 */
async function pickShowcaseCustomer(page) {
    return page.evaluate(async () => {
        const customers = await getAllFromStore('customers');
        customers.sort((a, b) => (a.customerCode || '').localeCompare(b.customerCode || ''));
        const records = await getAllFromStore('treatment_records');
        const count = {};
        for (const r of records) count[r.customerId] = (count[r.customerId] || 0) + 1;
        const hit = customers.find(c => Array.isArray(c.allergies) && c.allergies.length > 0 && (count[c.id] || 0) >= 3);
        return hit ? hit.id : null;
    });
}

async function openFresh(page) {
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('.tab-nav', { timeout: 10000 });
    // エクスポートを勧めるバナーを出さない（直前にエクスポートした扱い。設定は既定のまま）。
    // お知らせのトーストは設定を変えずに、撮る直前に消す（shot()）
    await page.evaluate(() => {
        localStorage.setItem('smrm_last_export_at', new Date().toISOString());
    });
    await page.goto(BASE_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('#customer-list', { timeout: 10000 });
    await sleep(800);
}

async function main() {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'smrm-shots-'));
    const browser = await puppeteer.launch({
        headless: 'new',
        executablePath: findBrowser(),
        userDataDir: profile,
        args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--lang=ja-JP'],
        defaultViewport: DESKTOP,
        timeout: 60000,
        protocolTimeout: 120000
    });
    try {
        const page = await browser.newPage();
        // 予期せず開いたタブ（お知らせ・マニュアル等）は閉じる。残ると撮影対象のタブが裏に回って止まるため
        browser.on('targetcreated', async (target) => {
            if (target.type() !== 'page') return;
            try {
                const opened = await target.page();
                if (opened && opened !== page) {
                    console.log(`  予期しないタブを閉じました: ${target.url()}`);
                    await opened.close();
                }
            } catch (e) { /* 既に閉じている */ }
        });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        console.log(`撮影: ${BASE_URL} → ${OUT_DIR}`);

        // ---- データなし ----
        await openFresh(page);
        await shot(page, '01', 'customers_empty');

        await page.setViewport({ width: 1280, height: 800 });
        await page.click('#add-customer-btn');
        await waitOverlay(page, 'customer-form-overlay');
        await setValue(page, '#input-customer-name', '山田 花子');
        await setValue(page, '#input-customer-kana', 'やまだ はなこ');
        await setValue(page, '#input-customer-birth', '1985-04-15');
        await setValue(page, '#input-customer-gender', 'female');
        await setValue(page, '#input-customer-phone', '090-1234-5678');
        await setValue(page, '#input-customer-email', 'hanako@example.com');
        await setValue(page, '#input-customer-occupation', '会社員');
        await setValue(page, '#input-customer-address', '東京都渋谷区恵比寿2-10-5');
        await setValue(page, '#input-customer-practitioner', '田中');
        await shot(page, '02', 'customer_form', { overlay: 'customer-form-overlay' });
        // 入力中に閉じると「編集中の内容が失われます」の確認が出るので、閉じるを選ぶ
        await page.click('#customer-form-cancel');
        await waitOverlay(page, 'confirm-overlay');
        await page.click('#confirm-ok');
        await waitOverlayClosed(page, 'customer-form-overlay');
        await waitOverlayClosed(page, 'confirm-overlay');
        await page.setViewport(DESKTOP);

        // ---- サンプルデータを入れる ----
        console.log('  サンプルデータを取り込み中...');
        await page.evaluate(async () => {
            const res = await fetch('/sample_data.json');
            await performImport(await res.json());
            await renderCustomerList();
        });
        await sleep(800);
        const customerId = await pickShowcaseCustomer(page);
        if (!customerId) throw new Error('写真に使う顧客（アレルギーあり・記録3件以上）がサンプルデータにありません');

        await clickTab(page, 'customers');
        await shot(page, '03', 'customers_list');

        await setValue(page, '#customer-search', '田中');
        await sleep(500);
        await shot(page, '04', 'customer_search');
        await setValue(page, '#customer-search', '');

        await page.evaluate((id) => selectCustomer(id), customerId);
        await sleep(500);
        await clickTab(page, 'treatment');
        await shot(page, '05', 'treatment_empty');
        await shot(page, '14', 'allergy_warning');

        await setValue(page, '#input-chief-complaint', '肩こりがひどく、首まで張っている。デスクワークが続いている。');
        await setValue(page, '#input-body-findings', '僧帽筋上部の硬結あり。肩甲骨の可動域がやや狭い。');
        await setValue(page, '#input-treatment-content', '僧帽筋・肩甲骨周りを中心に指圧・揉捏。肩甲骨はがし、ストレッチ。');
        await setValue(page, '#input-after-notes', '施術後、肩の可動域が改善。セルフストレッチを毎日行うよう指導。次回2週間後。');
        await page.evaluate(() => {
            const sel = document.getElementById('input-treatment-menu');
            if (sel.options.length > 1) {
                sel.selectedIndex = 1;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        await setValue(page, '#input-pain-level', '4');
        await setValue(page, '#input-stiffness-level', '7');
        await setValue(page, '#input-fatigue-level', '5');
        await page.evaluate(() => {
            for (const v of ['首', '右肩', '左肩']) {
                const cb = document.querySelector(`#body-areas-grid input[value="${v}"]`);
                if (cb && !cb.checked) cb.click();
            }
        });
        // 入力手順の写真なので「施術記録を保存」ボタンまで（直近の記録は 07 で見せる）
        await shot(page, '06', 'treatment_input', { untilSelector: '#save-record-btn' });

        const before = await page.$$eval('#recent-records-list .btn-secondary', els => els.length);
        await page.click('#save-record-btn');
        await sleep(1200);
        const savedText = await page.$eval('#recent-records-list', el => el.textContent);
        if (!savedText.includes('肩こりがひどく')) {
            throw new Error(`施術記録の保存が写真に出ていません（保存前の詳細ボタン ${before} 件）`);
        }
        await scrollBelowHeader(page, '#save-record-btn');
        await shot(page, '07', 'treatment_saved');

        await clickTab(page, 'history');
        await shot(page, '08', 'history_timeline');

        await clickTab(page, 'treatment');
        await scrollBelowHeader(page, '#recent-records-section', 320);
        await page.evaluate(() => document.querySelector('#recent-records-list .btn-secondary').click());
        await waitOverlay(page, 'record-detail-overlay');
        await shot(page, '15', 'record_detail', { overlay: 'record-detail-overlay' });
        await page.click('#record-detail-close');
        await waitOverlayClosed(page, 'record-detail-overlay');

        await clickTab(page, 'settings');
        await shot(page, '09', 'settings');

        await page.setViewport({ width: 1280, height: 800 });
        await scrollBelowHeader(page, await markSettingsCard(page, '表示設定'), 16);
        await shot(page, '10', 'display_settings');
        await page.setViewport(DESKTOP);
        await scrollBelowHeader(page, await markSettingsCard(page, '画像圧縮設定'), 16);
        await shot(page, '11', 'image_settings');

        // ---- スマホ ----
        await page.setViewport({ width: 375, height: 667 });
        await clickTab(page, 'customers');
        await shot(page, '12', 'mobile_customers');
        await page.setViewport({ width: 375, height: 812 });
        await clickTab(page, 'treatment');
        await shot(page, '13', 'mobile_treatment');

        if (errors.length > 0) {
            throw new Error('撮影中にページでエラー: ' + errors.join(' / '));
        }
        console.log('完了');
    } finally {
        await browser.close();
        fs.rmSync(profile, { recursive: true, force: true });
    }
}

main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
});
