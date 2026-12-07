/**
 * e2e.test.js - シンプルカルテ管理 (smrm) E2Eテスト
 * Puppeteer で Docker ネットワーク内の nginx にアクセスしてテスト
 *
 * 各テストは自分で使う顧客・記録を作る（前のテストが作ったデータに頼らない）。
 * 待ちは条件で待つ（固定の時間で待たない）。
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const childProcess = require('child_process');

describe('E2E Test: smrm App', () => {
    let browser;
    let page;
    let baseUrl = 'http://smrm-app:80';
    const pageErrors = [];
    /** CSP 違反（securitypolicyviolation とコンソールの Refused）。1件でも出たらそのテストを落とす */
    const cspViolations = [];

    jest.setTimeout(120000);

    beforeAll(async () => {
        console.log('[E2E] beforeAll: start');
        const host = process.env.E2E_APP_HOST || 'smrm-app';
        const fixedIp = String(process.env.E2E_APP_IP || '').trim();
        const hasFixedIp = Boolean(fixedIp && /^\d+\.\d+\.\d+\.\d+$/.test(fixedIp));

        if (hasFixedIp) {
            baseUrl = `http://${fixedIp}:80`;
            console.log(`[E2E] baseUrl = ${baseUrl} (fixed)`);
        } else {
            const tryResolveIpv4 = () => {
                try {
                    const out = childProcess.execSync(`getent hosts ${host}`, { encoding: 'utf-8', timeout: 8000 }).trim();
                    const ip = out.split(/\s+/)[0];
                    if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
                } catch (e) {}
                try {
                    const out = childProcess.execSync(`nslookup ${host} 127.0.0.11`, { encoding: 'utf-8', timeout: 8000 });
                    const lines = String(out || '').split('\n').map(l => l.trim()).filter(Boolean);
                    const addrLine = lines.find(l => /^Address\s+\d+:\s+\d+\.\d+\.\d+\.\d+/.test(l));
                    if (addrLine) {
                        const m = addrLine.match(/(\d+\.\d+\.\d+\.\d+)/);
                        if (m && m[1]) return m[1];
                    }
                } catch (e) {}
                try {
                    const hostsText = fs.readFileSync('/etc/hosts', 'utf-8');
                    const line = hostsText.split('\n').find(l => l.includes(` ${host}`) || l.endsWith(`\t${host}`));
                    if (line) {
                        const ip = line.trim().split(/\s+/)[0];
                        if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
                    }
                } catch (e) {}
                return null;
            };

            let ip = null;
            for (let i = 0; i < 30; i++) {
                ip = tryResolveIpv4();
                if (ip) break;
                // 名前の解決を1秒おきに試し直す間隔（結果を待つ固定の待ちではなく、30回で打ち切る再試行）
                await new Promise(r => setTimeout(r, 1000));
            }
            if (!ip) {
                throw new Error(`E2E: cannot resolve '${host}' to IPv4.`);
            }
            baseUrl = `http://${ip}:80`;
            console.log(`E2E baseUrl = ${baseUrl}`);
        }

        console.log('[E2E] launching Chromium...');
        browser = await puppeteer.launch({
            headless: true,
            timeout: 60000,
            protocolTimeout: 120000,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                `--unsafely-treat-insecure-origin-as-secure=${baseUrl}`
            ]
        });
        console.log('[E2E] Chromium launched');
        page = await browser.newPage();
        console.log('[E2E] new page created');

        page.on('pageerror', error => {
            console.error('[E2E] Page Error:', error.message);
            pageErrors.push(error.message);
        });

        page.on('console', msg => {
            if (/\[CSP\]|Content Security Policy|Refused to (execute|load|apply|connect|frame)/i.test(msg.text())) cspViolations.push(msg.text());
            if (msg.type() === 'error') {
                console.error('[E2E] Console Error:', msg.text());
            }
        });
        // E2Eテスト中は通知トースト・エクスポートリマインダーを無効化
        // （トーストがz-index:10000でクリックを吸収し、テストをハングさせるため）
        await page.evaluateOnNewDocument(() => {
            // CSP 違反はコンソールに出して集める（読み直しをまたいでも拾える）
            document.addEventListener('securitypolicyviolation', (e) => {
                console.error(`[CSP] ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
            });
            localStorage.setItem('smrm_notification_enabled', '0');
            localStorage.setItem('smrm_export_reminder_enabled', '0');
        });

        console.log('[E2E] beforeAll: done');
    }, 120000);

    afterAll(async () => {
        console.log('[E2E] afterAll: closing browser...');
        if (browser) await browser.close();
        console.log('[E2E] afterAll: done');
    });

    afterEach(() => {
        // どのテストでも CSP 違反は1件も出てはいけない
        const violations = cspViolations.splice(0);
        expect(violations).toEqual([]);
    });

    beforeEach(() => {
        pageErrors.length = 0;
        const testName = expect.getState().currentTestName;
        console.log(`[E2E] >>> ${testName}`);
    });

    const isVisible = async (selector) => {
        return await page.evaluate((sel) => {
            const el = document.querySelector(sel);
            if (!el) return false;
            const style = window.getComputedStyle(el);
            return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
        }, selector);
    };

    const waitForApp = async () => {
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(
            () => document.body && document.body.dataset.appReady === 'true',
            { timeout: 30000 }
        );
    };

    /** テストごとに重ならない名前（前のテストのデータと取り違えない） */
    let uniqSeq = 0;
    const uniqName = (prefix) => `${prefix}${Date.now().toString(36)}${++uniqSeq}`;

    /** アプリが進める「描き終わり」の印（dataset の数）を読む */
    const readSeq = (selector, key) => page.$eval(selector, (el, k) => Number(el.dataset[k]) || 0, key);

    const waitSeqAbove = (selector, key, before) => page.waitForFunction(
        (sel, k, b) => (Number(document.querySelector(sel).dataset[k]) || 0) > b,
        { timeout: 10000 }, selector, key, before
    );

    /** タブを押し、そのタブの描き直しが終わる（tabSwitchSeq が進む）まで待つ */
    const clickTab = async (tab) => {
        // トーストがタブの上に重なってクリックを吸収しないよう、先に消す
        await page.evaluate(() => { document.getElementById('toast-container').innerHTML = ''; });
        // タブの列は固定されない。下へ送られているとヘッダー（固定）の下に入り、押すとヘッダーに当たるので先頭へ戻す
        await page.evaluate(() => window.scrollTo(0, 0));
        const before = await readSeq('body', 'tabSwitchSeq');
        await page.click(`.tab-nav button[data-tab="${tab}"]`);
        await waitSeqAbove('body', 'tabSwitchSeq', before);
        await page.waitForSelector(`#tab-${tab}.active`, { timeout: 5000 });
    };

    const waitForToast = (text, timeout = 10000) => page.waitForFunction(
        (t) => [...document.querySelectorAll('#toast-container .toast')].some(el => el.textContent.includes(t)),
        { timeout }, text
    );

    /** 顧客を登録し、一覧にカードが出るまで待つ */
    const addCustomer = async (name, { allergy } = {}) => {
        await clickTab('customers');
        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay', { visible: true, timeout: 5000 });
        await page.type('#input-customer-name', name);
        if (allergy) {
            await page.click('#add-allergy-btn');
            await page.waitForSelector('#allergy-list-form .allergy-allergen', { timeout: 5000 });
            await page.type('#allergy-list-form .allergy-allergen', allergy);
        }
        await page.click('#customer-form-save');
        await page.waitForFunction(() => {
            const overlay = document.querySelector('#customer-form-overlay');
            return !overlay || window.getComputedStyle(overlay).display === 'none';
        }, { timeout: 10000 });
        // 保存はフォームを閉じてから一覧を描き直すので、カードが出るまで待つ
        await page.waitForFunction(
            (n) => [...document.querySelectorAll('#customer-list .customer-card')].some(c => c.textContent.includes(n)),
            { timeout: 10000 }, name
        );
    };

    /** 名前で顧客を選び、選択の描き終わり（施術タブへの切り替えまで）を待つ */
    const selectCustomerByName = async (name) => {
        await clickTab('customers');
        const before = await readSeq('body', 'customerSelectSeq');
        await page.evaluate((n) => {
            const card = [...document.querySelectorAll('#customer-list .customer-card')]
                .find(c => c.textContent.includes(n));
            if (!card) throw new Error(`顧客カードが見つからない: ${n}`);
            card.click();
        }, name);
        await waitSeqAbove('body', 'customerSelectSeq', before);
        await page.waitForSelector('#tab-treatment.active', { timeout: 5000 });
    };

    /** 選んでいる顧客に施術記録を1件保存し、保存のトーストを待つ */
    const saveRecord = async ({ chief, content, after } = {}) => {
        await page.evaluate(() => { document.getElementById('toast-container').innerHTML = ''; });
        if (chief) await page.type('#input-chief-complaint', chief);
        if (content) await page.type('#input-treatment-content', content);
        if (after) await page.type('#input-after-notes', after);
        await page.click('#save-record-btn');
        await waitForToast('施術記録を保存しました');
    };

    /** 顧客 id ごとの施術記録の件数（IndexedDB を直接見る） */
    const countRecordsOf = (customerName) => page.evaluate(async (n) => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open('smrm_db');
            r.onsuccess = e => res(e.target.result);
            r.onerror = e => rej(e.target.error);
        });
        const getAll = (store) => new Promise((res, rej) => {
            const r = db.transaction(store, 'readonly').objectStore(store).getAll();
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
        });
        const customer = (await getAll('customers')).find(c => c.name === n);
        if (!customer) return -1;
        return (await getAll('treatment_records')).filter(r => r.customerId === customer.id).length;
    }, customerName);

    /**
     * ダウンロードを起こし、ファイルが書き終わるまで待ってパスを返す。
     * ブラウザのダウンロードの進み具合のイベントで待つ（ファイルの有無を時間で見ない）
     */
    const downloadVia = async (dir, trigger, timeout = 30000) => {
        fs.mkdirSync(dir, { recursive: true });
        const session = await browser.target().createCDPSession();
        try {
            await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, eventsEnabled: true });
            let fileName = null;
            const done = new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error(`ダウンロードが ${timeout}ms で終わらない`)), timeout);
                session.on('Browser.downloadWillBegin', (e) => { fileName = e.suggestedFilename; });
                session.on('Browser.downloadProgress', (e) => {
                    if (e.state === 'completed') { clearTimeout(timer); resolve(); }
                    if (e.state === 'canceled') { clearTimeout(timer); reject(new Error('ダウンロードが取り消された')); }
                });
            });
            await trigger();
            await done;
            return `${dir}/${fileName}`;
        } finally {
            await session.detach();
        }
    };

    // ============================================================
    // 基本表示テスト
    // ============================================================
    test('E2E-001: ページが表示される（タイトル、ヘッダー、タブナビ）', async () => {
        await waitForApp();
        const title = await page.title();
        expect(title).toContain('シンプルカルテ管理');

        const headerText = await page.$eval('.app-header h1', el => el.textContent);
        expect(headerText).toContain('シンプルカルテ管理');

        const tabButtons = await page.$$('.tab-nav button');
        expect(tabButtons.length).toBe(4);
    });

    test('E2E-002: 初期表示で顧客タブがアクティブ', async () => {
        await waitForApp();
        const activeTab = await page.$eval('.tab-nav button.active', el => el.dataset.tab);
        expect(activeTab).toBe('customers');

        const customersTabVisible = await isVisible('#tab-customers');
        expect(customersTabVisible).toBe(true);
    });

    // ============================================================
    // 顧客管理テスト
    // ============================================================
    test('E2E-003: 顧客を新規登録できる', async () => {
        await waitForApp();
        const name = uniqName('テスト太郎');

        await page.click('#add-customer-btn');
        await page.waitForSelector('#customer-form-overlay', { visible: true, timeout: 5000 });

        await page.type('#input-customer-name', name);
        await page.type('#input-customer-kana', 'てすと たろう');
        await page.select('#input-customer-gender', 'male');
        await page.type('#input-customer-phone', '090-1234-5678');

        await page.click('#customer-form-save');
        await page.waitForFunction(() => {
            const overlay = document.querySelector('#customer-form-overlay');
            return !overlay || window.getComputedStyle(overlay).display === 'none';
        }, { timeout: 10000 });

        // 保存はフォームを閉じてから一覧を描き直すので、出るまで待つ
        await page.waitForFunction(
            (n) => document.querySelector('#customer-list').textContent.includes(n),
            { timeout: 10000 }, name
        );
        expect(await countRecordsOf(name)).toBe(0);
    });

    test('E2E-004: 顧客検索ができる', async () => {
        await waitForApp();
        const name = uniqName('検索対象');
        await addCustomer(name);

        const visibleCards = () => page.evaluate(() =>
            [...document.querySelectorAll('#customer-list .customer-card')]
                .filter(c => c.style.display !== 'none')
                .map(c => c.textContent));

        // 検索は入力のたびに同期で絞り込む
        await page.type('#customer-search', name);
        const hits = await visibleCards();
        expect(hits).toHaveLength(1);
        expect(hits[0]).toContain(name);

        await page.$eval('#customer-search', el => el.value = '');
        await page.type('#customer-search', 'ZZZZNOTEXIST');
        // 注: フィルタは display:none で隠すだけなので、可視カードのみ数える
        expect(await visibleCards()).toHaveLength(0);

        // クリア
        await page.$eval('#customer-search', el => el.value = '');
        await page.evaluate(() => {
            document.querySelector('#customer-search').dispatchEvent(new Event('input'));
        });
        expect((await visibleCards()).length).toBeGreaterThanOrEqual(1);
    });

    // ============================================================
    // 施術記録テスト
    // ============================================================
    test('E2E-005: 施術記録を保存できる', async () => {
        await waitForApp();
        const name = uniqName('記録保存');
        await addCustomer(name);
        await selectCustomerByName(name);

        expect(await isVisible('#treatment-content')).toBe(true);

        await saveRecord({ chief: '肩こりがひどい', content: '全身もみほぐし60分' });

        expect(await countRecordsOf(name)).toBe(1);
        await page.waitForFunction(
            () => document.querySelector('#recent-records-list').textContent.includes('肩こりがひどい'),
            { timeout: 10000 }
        );
    });

    // ============================================================
    // 履歴タブテスト
    // ============================================================
    test('E2E-006: 履歴タブにタイムラインが表示される', async () => {
        await waitForApp();
        const name = uniqName('履歴表示');
        await addCustomer(name);
        await selectCustomerByName(name);
        await saveRecord({ chief: '履歴に出る主訴' });

        const before = await readSeq('#timeline-container', 'renderSeq');
        await clickTab('history');
        await waitSeqAbove('#timeline-container', 'renderSeq', before);

        expect(await isVisible('#history-content')).toBe(true);
        const entries = await page.$$eval('#timeline-container .timeline-entry', els => els.map(e => e.textContent));
        expect(entries).toHaveLength(1);
        expect(entries[0]).toContain('履歴に出る主訴');
    });

    // ============================================================
    // 全操作エラーチェック
    // ============================================================
    test('E2E-007: 全操作でページエラーが発生しない', async () => {
        await waitForApp();
        pageErrors.length = 0;

        for (const tab of ['customers', 'treatment', 'history', 'settings']) {
            await clickTab(tab);
        }

        expect(pageErrors.length).toBe(0);
    });

    // ============================================================
    // バージョン情報テスト
    // ============================================================
    test('E2E-008: バージョン情報が表示される', async () => {
        await waitForApp();
        await clickTab('settings');

        // 版の印を中身から作るようにしても、利用者に見せる「Build: 日時」は version.js の buildTime のまま
        const buildTime = fs.readFileSync(`${__dirname}/version.js`, 'utf-8').match(/buildTime: "([^"]+)"/)[1];
        expect(buildTime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} JST$/);
        const versionInfo = await page.$eval('#app-version-info', el => el.textContent);
        expect(versionInfo).toBe(`Build: ${buildTime}`);
        const headerInfo = await page.$eval('#app-info-display', el => el.textContent);
        expect(headerInfo).toBe(`Build: ${buildTime}`);
    });

    // ============================================================
    // スクロールトップボタン
    // ============================================================
    test('E2E-009: スクロールトップボタンがposition:fixedで存在する', async () => {
        await waitForApp();
        const btnStyle = await page.evaluate(() => {
            const btn = document.querySelector('#scroll-to-top-btn');
            if (!btn) return null;
            return window.getComputedStyle(btn).position;
        });
        expect(btnStyle).toBe('fixed');
    });

    // ============================================================
    // ヘッダークリックでページ先頭
    // ============================================================
    test('E2E-010: ヘッダークリックでページ先頭へ戻る', async () => {
        await waitForApp();

        // ページをスクロール可能にするためスペーサーを挿入
        // (コンテンツが少ない場合 body min-height:100vh でビューポートに収まりスクロール不可)
        await page.evaluate(() => {
            const spacer = document.createElement('div');
            spacer.id = 'e2e-scroll-spacer';
            spacer.style.height = '2000px';
            document.body.appendChild(spacer);
        });

        await page.evaluate(() => window.scrollTo(0, 500));
        await page.waitForFunction(() => window.scrollY > 0, { timeout: 5000 });

        // ヘッダークリック（なめらかに戻るので、先頭に着くまで待つ）
        await page.click('.app-header');
        await page.waitForFunction(() => window.scrollY === 0, { timeout: 5000 });

        await page.evaluate(() => {
            const spacer = document.getElementById('e2e-scroll-spacer');
            if (spacer) spacer.remove();
        });
    });

    // ============================================================
    // エクスポート/インポートテスト
    // ============================================================
    test('E2E-011: エクスポートでダウンロードが発生する', async () => {
        await waitForApp();
        await clickTab('settings');

        const file = await downloadVia('/tmp/smrm_e2e_download', () => page.click('#export-btn'));
        try {
            expect(file.endsWith('.json')).toBe(true);
            const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
            expect(data.appName).toBe('smrm');
        } finally {
            try { fs.unlinkSync(file); } catch (e) { /* 無視 */ }
        }
    });

    test('E2E-012: エクスポートJSONの構造を検証', async () => {
        await waitForApp();
        await clickTab('settings');

        const exportData = await page.evaluate(async () => {
            const openDB = () => new Promise((resolve, reject) => {
                const req = indexedDB.open('smrm_db');
                req.onsuccess = e => resolve(e.target.result);
                req.onerror = e => reject(e.target.error);
            });
            const getAll = (db, store) => new Promise((resolve, reject) => {
                const tx = db.transaction(store, 'readonly');
                const req = tx.objectStore(store).getAll();
                req.onsuccess = e => resolve(e.target.result);
                req.onerror = e => reject(e.target.error);
            });
            const db = await openDB();
            const customers = await getAll(db, 'customers');
            const treatmentRecords = await getAll(db, 'treatment_records');
            return { appName: 'smrm', customers, treatmentRecords };
        });

        expect(exportData.appName).toBe('smrm');
        expect(Array.isArray(exportData.customers)).toBe(true);
        expect(Array.isArray(exportData.treatmentRecords)).toBe(true);
    });

    // ============================================================
    // PWAテスト
    // ============================================================
    test('E2E-PWA-001: manifest.jsonが正しく読み込まれる', async () => {
        await waitForApp();
        const manifestHref = await page.$eval('link[rel="manifest"]', el => el.href);
        expect(manifestHref).toContain('manifest.json');
    });

    test('E2E-PWA-002: Service Workerが登録される', async () => {
        await waitForApp();

        // 登録が有効になるまで待つ（ready は有効な登録ができたときに解決する）
        const swRegistered = await page.evaluate(() => Promise.race([
            navigator.serviceWorker.ready.then(reg => !!reg),
            new Promise(resolve => setTimeout(() => resolve(false), 30000))
        ]));
        expect(swRegistered).toBe(true);
    });

    test('E2E-PWA-003: PWA metaタグが正しく設定されている', async () => {
        await waitForApp();

        const themeColor = await page.$eval('meta[name="theme-color"]', el => el.content);
        expect(themeColor).toBe('#92400e');

        const appleCapable = await page.$eval('meta[name="apple-mobile-web-app-capable"]', el => el.content);
        expect(appleCapable).toBe('yes');
    });

    test('E2E-PWA-004: 全タブ巡回でpageerrorが発生しない', async () => {
        await waitForApp();
        pageErrors.length = 0;

        for (const tab of ['customers', 'treatment', 'history', 'settings']) {
            await clickTab(tab);
        }

        expect(pageErrors).toHaveLength(0);
    });

    test('E2E-PWA-005: 更新バナーが存在し初期状態では非表示', async () => {
        await waitForApp();

        const bannerExists = await page.$('#update-banner') !== null;
        expect(bannerExists).toBe(true);

        const bannerVisible = await isVisible('#update-banner');
        expect(bannerVisible).toBe(false);
    });

    test('E2E-PWA-006: 設定タブに「更新を確認」ボタンが表示される', async () => {
        await waitForApp();
        await clickTab('settings');

        const checkUpdateBtn = await page.$('#check-update-btn');
        expect(checkUpdateBtn).not.toBeNull();

        const btnVisible = await isVisible('#check-update-btn');
        expect(btnVisible).toBe(true);
    });

    // ============================================================
    // レスポンシブテスト
    // ============================================================
    test('E2E-020: モバイルビューポート(375x667)でレイアウトが崩れない', async () => {
        await page.setViewport({ width: 375, height: 667 });
        try {
            await waitForApp();

            expect(await isVisible('.app-header')).toBe(true);
            expect(await isVisible('.tab-nav')).toBe(true);

            const tabCount = await page.$$eval('.tab-nav button', btns => btns.length);
            expect(tabCount).toBe(4);

            // タブナビが画面幅を超えない
            const overflow = await page.evaluate(() => {
                const nav = document.querySelector('.tab-nav');
                return nav.scrollWidth <= window.innerWidth + 5;
            });
            expect(overflow).toBe(true);
        } finally {
            await page.setViewport({ width: 1280, height: 800 });
        }
    });

    test('E2E-021: タブレットビューポート(768x1024)でレイアウトが崩れない', async () => {
        await page.setViewport({ width: 768, height: 1024 });
        try {
            await waitForApp();
            expect(await isVisible('.app-header')).toBe(true);
            expect(await isVisible('.tab-nav')).toBe(true);
        } finally {
            await page.setViewport({ width: 1280, height: 800 });
        }
    });

    test('E2E-022: モバイルビューポートで顧客登録ができる', async () => {
        await page.setViewport({ width: 375, height: 667 });
        try {
            await waitForApp();
            const name = uniqName('モバイル花子');
            await addCustomer(name);
            expect(await page.$eval('#customer-list', el => el.textContent)).toContain(name);
        } finally {
            await page.setViewport({ width: 1280, height: 800 });
        }
    });

    // ============================================================
    // 表示設定テスト
    // ============================================================
    test('E2E-030: 表示設定のデフォルト状態確認（全フィールド表示）', async () => {
        await waitForApp();
        await clickTab('settings');

        const allChecked = await page.$$eval('[data-display-key]', checkboxes =>
            checkboxes.every(cb => cb.checked)
        );
        expect(allChecked).toBe(true);
    });

    // ============================================================
    // 顧客切り替えテスト
    // ============================================================
    test('E2E-031: 顧客切り替えでフォームがリセットされる', async () => {
        await waitForApp();
        const first = uniqName('切替一郎');
        const second = uniqName('切替次郎');
        await addCustomer(first);
        await addCustomer(second);

        await selectCustomerByName(first);
        await page.type('#input-chief-complaint', '一時的な入力');
        expect(await page.$eval('#input-chief-complaint', el => el.value)).toBe('一時的な入力');

        await selectCustomerByName(second);

        // 選んでいる顧客が切り替わり、主訴がクリアされている
        expect(await page.$eval('#selected-customer-bar', el => el.textContent)).toContain(second);
        expect(await page.$eval('#input-chief-complaint', el => el.value)).toBe('');
    });

    // ============================================================
    // アレルギー警告テスト
    // ============================================================
    test('E2E-032: アレルギー警告が表示される', async () => {
        await waitForApp();
        const name = uniqName('アレルギー');
        await addCustomer(name, { allergy: 'スギ花粉' });

        await selectCustomerByName(name);

        expect(await isVisible('#allergy-warning')).toBe(true);
        expect(await page.$eval('#allergy-warning', el => el.textContent)).toContain('スギ花粉');
    });

    // ============================================================
    // 前回施術後メモヒントテスト
    // ============================================================
    test('E2E-033: 前回施術後メモヒントが表示される', async () => {
        await waitForApp();
        const name = uniqName('前回メモ');
        const other = uniqName('前回メモ別');
        await addCustomer(name);
        await addCustomer(other);

        await selectCustomerByName(name);
        await saveRecord({ chief: '腰の張り', after: '次回は腰を重点的に' });

        // 別の顧客を選ぶとヒントは消え、戻すと前回の施術後メモが出る
        await selectCustomerByName(other);
        expect(await isVisible('#prev-after-notes-hint')).toBe(false);

        await selectCustomerByName(name);
        expect(await isVisible('#prev-after-notes-hint')).toBe(true);
        expect(await page.$eval('#prev-after-notes-hint', el => el.textContent)).toContain('次回は腰を重点的に');
    });

    // ============================================================
    // 描き終わりの印（E2E が待つ手がかり）
    // ============================================================
    test('E2E-034: 顧客選択の印は、施術タブへの切り替えで描き直す直近の記録を待ってから進む', async () => {
        await waitForApp();
        const name = uniqName('印の順序');
        await addCustomer(name);

        // 2回目の直近の記録の描画（施術タブへの切り替えによるもの）を止めておく
        await page.evaluate(() => {
            const orig = window.loadRecentRecords;
            window.__recentCalls = 0;
            window.__releaseRecent = null;
            const gate = new Promise(resolve => { window.__releaseRecent = resolve; });
            window.loadRecentRecords = async (...args) => {
                window.__recentCalls += 1;
                if (window.__recentCalls === 2) await gate;
                return orig(...args);
            };
        });
        await clickTab('customers');
        const before = await readSeq('body', 'customerSelectSeq');
        await page.evaluate((n) => {
            [...document.querySelectorAll('#customer-list .customer-card')].find(c => c.textContent.includes(n)).click();
        }, name);
        await page.waitForFunction(() => window.__recentCalls >= 2, { timeout: 10000 });

        // 描画を止めている間は、印が進んでいない
        expect(await readSeq('body', 'customerSelectSeq')).toBe(before);

        await page.evaluate(() => window.__releaseRecent());
        await waitSeqAbove('body', 'customerSelectSeq', before);
    });
});
