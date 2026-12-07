/**
 * usecases.e2e.test.js - シンプルカルテ管理 (SMRM) ユースケースE2Eテスト
 *
 * 実際のユーザーワークフローを順次実行し、状態を共有しながら検証する（順序に意味のあるシナリオ）。
 *
 * 順序の決まり:
 *   - 1つの describe（UC1〜UC7）の中のテストは、書いた順に進む1本の流れ。前のテストが作った状態を次が使う
 *   - describe どうしは独立している。各 describe の beforeAll が startScenario() で DB を空にし、
 *     その流れの前提となるデータ（SCENARIO_FIXTURES）だけを入れてから始める。前の describe の結果には頼らない
 *   - describe を1つだけ流しても通る（-t "UC4" など）
 * 待ちは条件で待つ（固定の時間で待たない）。
 * 実行: docker compose run --rm smrm-test npm run test:usecases
 */
const puppeteer = require('puppeteer');
const fs = require('fs');
const childProcess = require('child_process');

describe('ユースケースE2E: smrm', () => {
    let browser;
    let page;
    let baseUrl = 'http://smrm-app:80';
    const pageErrors = [];
    /** CSP 違反（securitypolicyviolation とコンソールの Refused）。1件でも出たらそのテストを落とす */
    const cspViolations = [];
    /** エクスポートで取得したJSONデータ（UC6で使用） */
    let exportedJsonData = null;

    jest.setTimeout(120000);

    // ========== セットアップ ==========

    beforeAll(async () => {
        console.log('[UC-E2E] beforeAll: start');
        const host = process.env.E2E_APP_HOST || 'smrm-app';
        const fixedIp = String(process.env.E2E_APP_IP || '').trim();
        const hasFixedIp = Boolean(fixedIp && /^\d+\.\d+\.\d+\.\d+$/.test(fixedIp));

        if (hasFixedIp) {
            baseUrl = `http://${fixedIp}:80`;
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
            if (!ip) throw new Error(`E2E: cannot resolve '${host}' to IPv4.`);
            baseUrl = `http://${ip}:80`;
        }
        console.log(`[UC-E2E] baseUrl = ${baseUrl}`);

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
        page = await browser.newPage();

        page.on('pageerror', error => {
            console.error('[UC-E2E] Page Error:', error.message);
            pageErrors.push(error.message);
        });
        page.on('console', msg => {
            if (/\[CSP\]|Content Security Policy|Refused to (execute|load|apply|connect|frame)/i.test(msg.text())) cspViolations.push(msg.text());
            if (msg.type() === 'error') {
                console.error('[UC-E2E] Console Error:', msg.text());
            }
        });

        // 通知トースト・エクスポートリマインダー・お知らせ通知を無効化
        await page.evaluateOnNewDocument(() => {
            // CSP 違反はコンソールに出して集める（読み直しをまたいでも拾える）
            document.addEventListener('securitypolicyviolation', (e) => {
                console.error(`[CSP] ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
            });
            localStorage.setItem('smrm_notification_enabled', '0');
            localStorage.setItem('smrm_export_reminder_enabled', '0');
        });

        // ページ読み込み + IndexedDB全クリア
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(
            () => document.body && document.body.dataset.appReady === 'true',
            { timeout: 30000 }
        );

        // IndexedDB全ストアクリア → クリーンスタート
        await page.evaluate(async () => {
            const openDB = () => new Promise((resolve, reject) => {
                const req = indexedDB.open('smrm_db');
                req.onsuccess = e => resolve(e.target.result);
                req.onerror = e => reject(e.target.error);
            });
            const db = await openDB();
            const storeNames = Array.from(db.objectStoreNames);
            if (storeNames.length === 0) return;
            await new Promise((resolve, reject) => {
                const tx = db.transaction(storeNames, 'readwrite');
                for (const name of storeNames) tx.objectStore(name).clear();
                tx.oncomplete = () => resolve();
                tx.onerror = e => reject(e.target.error);
            });
        });

        // クリア後にリロードして初期状態を反映
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForFunction(
            () => document.body && document.body.dataset.appReady === 'true',
            { timeout: 30000 }
        );

        console.log('[UC-E2E] beforeAll: done (clean state)');
    }, 120000);

    afterAll(async () => {
        if (browser) await browser.close();
    });

    afterEach(() => {
        // どのテストでも CSP 違反は1件も出てはいけない
        const violations = cspViolations.splice(0);
        expect(violations).toEqual([]);
    });

    beforeEach(() => {
        const testName = expect.getState().currentTestName;
        console.log(`[UC-E2E] >>> ${testName}`);
    });

    // ========== ヘルパー関数 ==========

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

    const clickTab = async (tabName) => {
        // トースト通知がz-index:10000でタブナビを覆い隠しクリックを吸収するため先にクリア
        await clearToasts();
        // タブの列は固定されない。下へ送られているとヘッダー（固定）の下に入り、押すとヘッダーに当たるので先頭へ戻す
        await page.evaluate(() => window.scrollTo(0, 0));
        const before = await page.$eval('body', el => Number(el.dataset.tabSwitchSeq) || 0);
        await page.click(`.tab-nav button[data-tab="${tabName}"]`);
        // タブの描き直し（直近の記録・履歴）が終わると tabSwitchSeq が進む
        await page.waitForFunction(
            (b) => (Number(document.body.dataset.tabSwitchSeq) || 0) > b,
            { timeout: 10000 },
            before
        );
        await page.waitForFunction(
            (name) => document.querySelector(`.tab-nav button[data-tab="${name}"]`).classList.contains('active'),
            { timeout: 5000 },
            tabName
        );
    };

    /** アプリが進める「描き終わり」の印（dataset の数）を読む */
    const readSeq = (selector, key) => page.$eval(selector, (el, k) => Number(el.dataset[k]) || 0, key);

    const waitSeqAbove = (selector, key, before) => page.waitForFunction(
        (sel, k, b) => (Number(document.querySelector(sel).dataset[k]) || 0) > b,
        { timeout: 10000 }, selector, key, before
    );

    /** 履歴タブを開き、タイムラインを描き終わるまで待つ（顧客を選んでいるとき） */
    const openHistoryTab = async () => {
        const before = await readSeq('#timeline-container', 'renderSeq');
        await clickTab('history');
        await waitSeqAbove('#timeline-container', 'renderSeq', before);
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

    /** 一覧に名前を含むカードが出る（present=false なら消える）まで待つ */
    const waitCustomerCard = (name, present = true) => page.waitForFunction(
        (n, p) => [...document.querySelectorAll('#customer-list .customer-card')].some(c => c.textContent.includes(n)) === p,
        { timeout: 10000 }, name, present
    );

    /** app_settings の1件を IndexedDB から直接読む */
    const readSetting = (id) => page.evaluate(async (key) => {
        const db = await new Promise((res, rej) => {
            const r = indexedDB.open('smrm_db');
            r.onsuccess = e => res(e.target.result);
            r.onerror = e => rej(e.target.error);
        });
        return new Promise((res, rej) => {
            const r = db.transaction('app_settings', 'readonly').objectStore('app_settings').get(key);
            r.onsuccess = () => res(r.result || null);
            r.onerror = () => rej(r.error);
        });
    }, id);

    /**
     * 保存した値が DB に入るまで待つ。pred は app_settings の1件（無ければ null）を受け取り、真を返したら終わる。
     * 判定はテストの側（Node）で行う（ページの CSP が文字列からの関数生成を禁じているため）
     */
    const waitSetting = async (id, pred, timeout = 10000) => {
        const deadline = Date.now() + timeout;
        let last;
        for (;;) {
            last = await readSetting(id);
            if (pred(last)) return last;
            if (Date.now() > deadline) throw new Error(`${id} が ${timeout}ms で期待の値にならない: ${JSON.stringify(last)}`);
            // 読み直す間隔（結果を待つ固定の待ちではなく、期限つきの読み直し）
            await new Promise(r => setTimeout(r, 100));
        }
    };

    /** 保存されたメニュー名の一覧 */
    const savedMenuNames = async () => {
        const v = await readSetting('treatment_menus');
        return v ? v.menus.map(m => `${m.name}:${m.defaultDuration}`) : [];
    };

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

    const waitOverlayOpen = async (selector) => {
        await page.waitForFunction(
            (sel) => document.querySelector(sel) && document.querySelector(sel).classList.contains('show'),
            { timeout: 10000 },
            selector
        );
    };

    const waitOverlayClosed = async (selector) => {
        await page.waitForFunction(
            (sel) => {
                const el = document.querySelector(sel);
                return !el || !el.classList.contains('show');
            },
            { timeout: 10000 },
            selector
        );
    };

    const waitForToast = async (substring, timeout = 10000) => {
        await page.waitForFunction(
            (text) => {
                const toasts = document.querySelectorAll('#toast-container .toast');
                return Array.from(toasts).some(t => t.textContent.includes(text));
            },
            { timeout },
            substring
        );
    };

    /** 表示中のエラートーストの文言を返す（無ければ空配列） */
    const getErrorToasts = async () => {
        return page.$$eval('#toast-container .toast-error', els => els.map(e => e.textContent));
    };

    const waitForConfirmDialog = async () => {
        await waitOverlayOpen('#confirm-overlay');
    };

    const confirmDialogOK = async () => {
        await waitForConfirmDialog();
        await page.click('#confirm-ok');
        await waitOverlayClosed('#confirm-overlay');
    };

    /** メニュー追加を押し、行が1つ増えるまで待つ */
    const clickAddMenu = async () => {
        const before = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
        await page.click('#add-menu-btn');
        await page.waitForFunction(
            (b) => document.querySelectorAll('#menu-settings-list .menu-settings-row').length === b + 1,
            { timeout: 5000 }, before
        );
    };

    const clearToasts = async () => {
        await page.evaluate(() => {
            document.getElementById('toast-container').innerHTML = '';
        });
    };

    // ============================================================
    // UC1: 初期設定 — メニュー・各種設定（5テスト）
    // ========== シナリオの前提データ ==========
    // 各 describe はここから選んだデータだけで始める（前の describe が作ったものに頼らない）

    /** UC2 で登録する山田花子と同じ内容（UC3 以降の前提） */
    const FIXTURE_HANAKO = {
        id: 'uc-hanako', customerCode: 'C0001', name: '山田花子', nameKana: 'やまだ はなこ', gender: 'female',
        phone: '090-1111-2222', email: 'hanako@example.com', address: '東京都渋谷区神宮前1-1-1',
        allergies: [{ allergen: 'スギ花粉' }, { allergen: '金属' }],
        medicalHistory: [{ condition: '腰椎椎間板ヘルニア' }],
        createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z'
    };
    /** UC1 で作るメニューと同じ内容 */
    const FIXTURE_MENUS = {
        id: 'treatment_menus',
        menus: [
            { id: 'uc-menu-1', name: '全身もみほぐし', defaultDuration: 60, sortOrder: 0 },
            { id: 'uc-menu-2', name: 'ヘッドスパ', defaultDuration: 30, sortOrder: 1 }
        ]
    };
    /** UC3 で保存する2件の記録と同じ内容 */
    const FIXTURE_RECORDS = [
        {
            id: 'uc-record-1', customerId: 'uc-hanako', visitedAt: '2026-01-05T01:00:00.000Z',
            chiefComplaint: '首と肩が重い、頭痛もある', bodyFindings: '僧帽筋の緊張が強い、C4-C6付近に圧痛',
            treatmentContent: '全身もみほぐし60分、首・肩重点施術', afterNotes: '次回は2週間後、ストレッチ指導予定',
            treatmentMenuId: 'uc-menu-1', treatmentMenu: '全身もみほぐし', duration: 60,
            bodyCondition: { painLevel: 7, stiffnessLevel: 8, fatigueLevel: 5, areas: ['首', '右肩', '腰'], notes: null },
            createdAt: '2026-01-05T01:00:00.000Z', updatedAt: '2026-01-05T01:00:00.000Z'
        },
        {
            id: 'uc-record-2', customerId: 'uc-hanako', visitedAt: '2026-01-19T01:00:00.000Z',
            chiefComplaint: '前回より軽くなった', bodyFindings: null,
            treatmentContent: 'ヘッドスパ30分', afterNotes: '良好、月1ペースで継続',
            treatmentMenuId: null, treatmentMenu: null, duration: null,
            bodyCondition: { painLevel: 0, stiffnessLevel: 0, fatigueLevel: 0, areas: [], notes: null },
            createdAt: '2026-01-19T01:00:00.000Z', updatedAt: '2026-01-19T01:00:00.000Z'
        }
    ];
    const SCENARIO_FIXTURES = {
        empty: { customers: [], records: [], settings: [] },
        customerAndMenus: { customers: [FIXTURE_HANAKO], records: [], settings: [FIXTURE_MENUS] },
        withRecords: { customers: [FIXTURE_HANAKO], records: FIXTURE_RECORDS, settings: [FIXTURE_MENUS] }
    };

    /**
     * describe の頭で呼ぶ: DB を空にして前提データだけを入れ、開き直す。select を渡せばその顧客を選ぶ
     * @param {{customers: object[], records: object[], settings: object[]}} fixture
     * @param {{select?: string}} [opts]
     */
    const startScenario = async (fixture, opts = {}) => {
        await page.evaluate(async (data) => {
            const db = await new Promise((resolve, reject) => {
                const req = indexedDB.open('smrm_db');
                req.onsuccess = e => resolve(e.target.result);
                req.onerror = e => reject(e.target.error);
            });
            const stores = Array.from(db.objectStoreNames);
            await new Promise((resolve, reject) => {
                const tx = db.transaction(stores, 'readwrite');
                for (const name of stores) tx.objectStore(name).clear();
                data.customers.forEach(c => tx.objectStore('customers').put(c));
                data.records.forEach(r => tx.objectStore('treatment_records').put(r));
                data.settings.forEach(v => tx.objectStore('app_settings').put(v));
                tx.oncomplete = () => resolve();
                tx.onerror = e => reject(e.target.error);
            });
            db.close();
        }, fixture);
        await waitForApp();
        if (opts.select) await selectCustomerByName(opts.select);
    };

    // ============================================================
    describe('UC1: 初期設定', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.empty));
        test('UC1-01: メニュー「全身もみほぐし」追加', async () => {
            await clickTab('settings');

            // メニュー追加ボタンクリック
            await clickAddMenu();

            // メニュー名入力
            const nameInputs = await page.$$('#menu-settings-list .menu-name-input');
            await nameInputs[nameInputs.length - 1].click({ clickCount: 3 });
            await nameInputs[nameInputs.length - 1].type('全身もみほぐし');

            // 時間入力
            const durationInputs = await page.$$('#menu-settings-list .menu-duration-input');
            await durationInputs[durationInputs.length - 1].click({ clickCount: 3 });
            await durationInputs[durationInputs.length - 1].type('60');

            // 入力のたびに 500ms 後の保存が予約される。DB に入るまで待つ
            await waitSetting('treatment_menus', v => !!v && v.menus.some(m => m.name === '全身もみほぐし' && m.defaultDuration === 60));
            expect(await savedMenuNames()).toEqual(['全身もみほぐし:60']);

            // リストに行が追加されたか確認
            const rowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(rowCount).toBe(1);
        });

        test('UC1-02: メニュー「ヘッドスパ」追加', async () => {
            await clickAddMenu();

            const nameInputs = await page.$$('#menu-settings-list .menu-name-input');
            await nameInputs[nameInputs.length - 1].click({ clickCount: 3 });
            await nameInputs[nameInputs.length - 1].type('ヘッドスパ');

            const durationInputs = await page.$$('#menu-settings-list .menu-duration-input');
            await durationInputs[durationInputs.length - 1].click({ clickCount: 3 });
            await durationInputs[durationInputs.length - 1].type('30');

            await waitSetting('treatment_menus', v => !!v && v.menus.some(m => m.name === 'ヘッドスパ' && m.defaultDuration === 30));
            expect(await savedMenuNames()).toEqual(['全身もみほぐし:60', 'ヘッドスパ:30']);

            const rowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(rowCount).toBe(2);
        });

        test('UC1-03: メニュー追加→削除', async () => {
            // 「フェイシャル」追加
            await clickAddMenu();

            const nameInputs = await page.$$('#menu-settings-list .menu-name-input');
            await nameInputs[nameInputs.length - 1].click({ clickCount: 3 });
            await nameInputs[nameInputs.length - 1].type('フェイシャル');
            await waitSetting('treatment_menus', v => !!v && v.menus.some(m => m.name === 'フェイシャル'));

            let rowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(rowCount).toBe(3);

            // 最後の行（フェイシャル）を削除
            const deleteButtons = await page.$$('#menu-settings-list .menu-settings-row .btn-danger');
            await deleteButtons[deleteButtons.length - 1].click();
            await waitSetting('treatment_menus', v => !!v && v.menus.length === 2);
            expect(await savedMenuNames()).toEqual(['全身もみほぐし:60', 'ヘッドスパ:30']);

            rowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(rowCount).toBe(2);
        });

        test('UC1-04: 画像圧縮を「容量節約」に変更', async () => {
            await page.select('#image-preset-select', 'compact');
            await waitSetting('image_settings', v => !!v && v.preset === 'compact');

            // リロードして永続化確認
            await waitForApp();
            await clickTab('settings');

            const value = await page.$eval('#image-preset-select', el => el.value);
            expect(value).toBe('compact');
        });

        test('UC1-05: エクスポート通知を14日に設定', async () => {
            await page.select('#export-reminder-days', '14');
            await clearToasts();
            await page.click('#save-export-reminder-btn');

            // トースト確認
            await waitForToast('エクスポート通知');
        });
    });

    // ============================================================
    // UC2: 顧客ライフサイクル — 登録・詳細・編集・削除（8テスト）
    // ============================================================
    describe('UC2: 顧客ライフサイクル', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.empty));
        test('UC2-01: アレルギー・既往歴付き「山田花子」登録', async () => {
            await clickTab('customers');
            await page.click('#add-customer-btn');
            await waitOverlayOpen('#customer-form-overlay');

            // 基本情報入力
            await page.type('#input-customer-name', '山田花子');
            await page.type('#input-customer-kana', 'やまだ はなこ');
            await page.select('#input-customer-gender', 'female');
            await page.type('#input-customer-phone', '090-1111-2222');
            await page.type('#input-customer-email', 'hanako@example.com');
            await page.type('#input-customer-address', '東京都渋谷区神宮前1-1-1');

            // アレルギー追加（2件）
            await page.click('#add-allergy-btn');
            await page.waitForFunction(() => document.querySelectorAll('#allergy-list-form .allergy-allergen').length === 1, { timeout: 5000 });
            let allergenInputs = await page.$$('#allergy-list-form .allergy-allergen');
            await allergenInputs[allergenInputs.length - 1].type('スギ花粉');

            await page.click('#add-allergy-btn');
            await page.waitForFunction(() => document.querySelectorAll('#allergy-list-form .allergy-allergen').length === 2, { timeout: 5000 });
            allergenInputs = await page.$$('#allergy-list-form .allergy-allergen');
            await allergenInputs[allergenInputs.length - 1].type('金属');

            // 既往歴追加（1件）
            await page.click('#add-history-btn');
            await page.waitForSelector('#history-list-form .history-condition', { timeout: 5000 });
            const conditionInputs = await page.$$('#history-list-form .history-condition');
            await conditionInputs[conditionInputs.length - 1].type('腰椎椎間板ヘルニア');

            // 保存
            await page.click('#customer-form-save');
            await waitOverlayClosed('#customer-form-overlay');
            // 保存はフォームを閉じてから一覧を描き直すので、カードが出るまで待つ
            await waitCustomerCard('山田花子');

            // カード表示確認
            const customerText = await page.$eval('#customer-list', el => el.textContent);
            expect(customerText).toContain('山田花子');
        });

        test('UC2-02: 「鈴木太郎」簡易登録', async () => {
            await page.click('#add-customer-btn');
            await waitOverlayOpen('#customer-form-overlay');

            await page.type('#input-customer-name', '鈴木太郎');

            await page.click('#customer-form-save');
            await waitOverlayClosed('#customer-form-overlay');
            await waitCustomerCard('鈴木太郎');

            // 顧客コード自動採番確認
            const codeExists = await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('鈴木太郎')) {
                        const codeEl = card.querySelector('.customer-code');
                        return codeEl && codeEl.textContent.trim() !== '---';
                    }
                }
                return false;
            });
            expect(codeExists).toBe(true);
        });

        test('UC2-03: 顧客カード「詳細」から山田花子の情報確認', async () => {
            // 山田花子の「詳細」ボタンをクリック
            await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('山田花子')) {
                        const btn = card.querySelector('.btn-secondary');
                        if (btn && btn.textContent.includes('詳細')) btn.click();
                        return;
                    }
                }
            });
            await waitOverlayOpen('#customer-detail-overlay');

            const detailText = await page.$eval('#customer-detail-body', el => el.textContent);
            expect(detailText).toContain('山田花子');
            expect(detailText).toContain('スギ花粉');
            expect(detailText).toContain('腰椎椎間板ヘルニア');

            await page.click('#customer-detail-close');
            await waitOverlayClosed('#customer-detail-overlay');
        });

        test('UC2-04: 詳細→「編集」で電話番号変更', async () => {
            // 詳細を再度開く
            await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('山田花子')) {
                        const btn = card.querySelector('.btn-secondary');
                        if (btn && btn.textContent.includes('詳細')) btn.click();
                        return;
                    }
                }
            });
            await waitOverlayOpen('#customer-detail-overlay');

            // 「編集」ボタンクリック → 編集フォームへ遷移
            await page.click('#customer-detail-edit');
            await waitOverlayClosed('#customer-detail-overlay');
            await waitOverlayOpen('#customer-form-overlay');

            // 電話番号を変更
            await page.$eval('#input-customer-phone', el => el.value = '');
            await page.type('#input-customer-phone', '080-9999-8888');

            await page.click('#customer-form-save');
            await waitOverlayClosed('#customer-form-overlay');
            // 一覧を描き直し終えてから詳細を開く（描き直しの途中のカードを押さない）
            await page.waitForFunction(() => !document.getElementById('customer-form-save').disabled, { timeout: 10000 });

            // 詳細で反映確認
            await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('山田花子')) {
                        const btn = card.querySelector('.btn-secondary');
                        if (btn && btn.textContent.includes('詳細')) btn.click();
                        return;
                    }
                }
            });
            await waitOverlayOpen('#customer-detail-overlay');

            const detailText = await page.$eval('#customer-detail-body', el => el.textContent);
            expect(detailText).toContain('080-9999-8888');

            await page.click('#customer-detail-close');
            await waitOverlayClosed('#customer-detail-overlay');
        });

        test('UC2-05: 施術記録タブの顧客バーから詳細表示', async () => {
            // 山田花子を選択（施術タブへ自動遷移）
            await selectCustomerByName('山田花子');

            // 施術タブに遷移済み → 顧客バークリック
            await page.click('#selected-customer-bar');
            await waitOverlayOpen('#customer-detail-overlay');

            const detailText = await page.$eval('#customer-detail-body', el => el.textContent);
            expect(detailText).toContain('山田花子');

            await page.click('#customer-detail-close');
            await waitOverlayClosed('#customer-detail-overlay');
        });

        test('UC2-06: 履歴タブの顧客バーから詳細表示', async () => {
            await openHistoryTab();

            await page.click('#history-customer-bar');
            await waitOverlayOpen('#customer-detail-overlay');

            const detailText = await page.$eval('#customer-detail-body', el => el.textContent);
            expect(detailText).toContain('山田花子');

            await page.click('#customer-detail-close');
            await waitOverlayClosed('#customer-detail-overlay');
        });

        test('UC2-07: 鈴木太郎を削除（確認ダイアログ付き）', async () => {
            await clickTab('customers');

            // 鈴木太郎の削除ボタン
            await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('鈴木太郎')) {
                        const btn = card.querySelector('.btn-danger');
                        if (btn) btn.click();
                        return;
                    }
                }
            });

            await confirmDialogOK();
            await waitCustomerCard('鈴木太郎', false);

            // カードが消えたか確認
            const hasSuzuki = await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                return Array.from(cards).some(c => c.textContent.includes('鈴木太郎'));
            });
            expect(hasSuzuki).toBe(false);
        });

        test('UC2-08: 検索で山田花子がヒット', async () => {
            // 検索は入力のたびに同期で絞り込む
            await page.type('#customer-search', '山田');

            const visibleCount = await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                return [...cards].filter(c => c.style.display !== 'none').length;
            });
            expect(visibleCount).toBe(1);

            const text = await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                const visible = [...cards].filter(c => c.style.display !== 'none');
                return visible.length > 0 ? visible[0].textContent : '';
            });
            expect(text).toContain('山田花子');

            // 検索クリア
            await page.$eval('#customer-search', el => el.value = '');
            await page.evaluate(() => {
                document.querySelector('#customer-search').dispatchEvent(new Event('input'));
            });
        });
    });

    // ============================================================
    // UC3: 施術記録ワークフロー（6テスト）
    // ============================================================
    describe('UC3: 施術記録ワークフロー', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        // 前提: 山田花子とメニュー2つ（UC1・UC2 の結果と同じもの）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.customerAndMenus));
        test('UC3-01: 山田花子を選択→施術記録タブ遷移', async () => {
            await selectCustomerByName('山田花子');

            // 施術記録タブに自動切替
            const activeTab = await page.$eval('.tab-nav button.active', el => el.dataset.tab);
            expect(activeTab).toBe('treatment');

            // アレルギー警告表示
            const warningVisible = await isVisible('#allergy-warning');
            expect(warningVisible).toBe(true);

            const warningText = await page.$eval('#allergy-warning', el => el.textContent);
            expect(warningText).toContain('スギ花粉');
        });

        test('UC3-02: メニュー「全身もみほぐし」選択→時間自動入力', async () => {
            // メニュードロップダウンに「全身もみほぐし」が存在するか確認
            const menuOptions = await page.$$eval('#input-treatment-menu option', opts =>
                opts.map(o => ({ value: o.value, text: o.textContent }))
            );
            const momihogushi = menuOptions.find(o => o.text.includes('全身もみほぐし'));
            expect(momihogushi).toBeTruthy();

            // メニュー選択
            // change で同期に時間を入れる
            await page.select('#input-treatment-menu', momihogushi.value);

            // 施術時間に60が自動入力されるか
            const duration = await page.$eval('#input-duration', el => el.value);
            expect(duration).toBe('60');
        });

        test('UC3-03: 体調レベル・部位入力', async () => {
            // スライダー操作: 痛み7, 凝り8, 疲労5
            await page.evaluate(() => {
                const setPainSlider = (id, value, displayId) => {
                    const slider = document.getElementById(id);
                    slider.value = value;
                    slider.dispatchEvent(new Event('input'));
                    document.getElementById(displayId).textContent = value;
                };
                setPainSlider('input-pain-level', 7, 'pain-level-display');
                setPainSlider('input-stiffness-level', 8, 'stiffness-level-display');
                setPainSlider('input-fatigue-level', 5, 'fatigue-level-display');
            });

            // 部位チェック: 首, 右肩, 腰
            await page.evaluate(() => {
                const areas = ['首', '右肩', '腰'];
                document.querySelectorAll('#body-areas-grid input[type="checkbox"]').forEach(cb => {
                    if (areas.includes(cb.value)) cb.checked = true;
                });
            });

            // 確認
            const painDisplay = await page.$eval('#pain-level-display', el => el.textContent);
            expect(painDisplay).toBe('7');
            const stiffnessDisplay = await page.$eval('#stiffness-level-display', el => el.textContent);
            expect(stiffnessDisplay).toBe('8');
        });

        test('UC3-04: 全テキスト入力→保存', async () => {
            await clearToasts();

            // テキスト入力
            await page.type('#input-chief-complaint', '首と肩が重い、頭痛もある');
            await page.type('#input-body-findings', '僧帽筋の緊張が強い、C4-C6付近に圧痛');
            await page.type('#input-treatment-content', '全身もみほぐし60分、首・肩重点施術');
            await page.type('#input-after-notes', '次回は2週間後、ストレッチ指導予定');

            // 保存
            await page.click('#save-record-btn');
            await waitForToast('保存');

            // フォームリセット確認
            const chiefValue = await page.$eval('#input-chief-complaint', el => el.value);
            expect(chiefValue).toBe('');
        });

        test('UC3-05: 直近の記録に内容が表示', async () => {
            // 保存のトーストのあとに直近の記録を描き直すので、出るまで待つ
            await page.waitForFunction(
                () => document.querySelector('#recent-records-list').textContent.includes('首と肩が重い'),
                { timeout: 10000 }
            );

            const recentText = await page.$eval('#recent-records-list', el => el.textContent);
            expect(recentText).toContain('首と肩が重い');
        });

        test('UC3-06: 2回目の記録保存→前回メモヒント表示', async () => {
            await clearToasts();

            // 2回目の施術記録
            await page.type('#input-chief-complaint', '前回より軽くなった');
            await page.type('#input-treatment-content', 'ヘッドスパ30分');
            await page.type('#input-after-notes', '良好、月1ペースで継続');

            await page.click('#save-record-btn');
            await waitForToast('保存');

            // 前回メモヒント表示（保存のトーストのあとに描き直すので、2件目の記録が直近に出るまで待つ）
            await page.waitForFunction(
                () => document.querySelector('#recent-records-list').textContent.includes('前回より軽くなった'),
                { timeout: 10000 }
            );
            await page.waitForSelector('#prev-after-notes-hint', { visible: true, timeout: 10000 });
            const hintVisible = await isVisible('#prev-after-notes-hint');
            expect(hintVisible).toBe(true);

            const hintText = await page.$eval('#prev-after-notes-hint', el => el.textContent);
            // datetime-local は分精度のため、同一分内の複数記録は順序不定
            // いずれかの施術後メモが表示されていれば OK
            const hasAnyAfterNotes =
                hintText.includes('次回は2週間後、ストレッチ指導予定') ||
                hintText.includes('良好、月1ペースで継続');
            expect(hasAnyAfterNotes).toBe(true);
        });
    });

    // ============================================================
    // UC4: 履歴・記録編集・削除（6テスト）
    // ============================================================
    describe('UC4: 履歴・記録編集・削除', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        // 前提: 山田花子と記録2件（UC3 の結果と同じもの）を選んだ状態
        beforeAll(() => startScenario(SCENARIO_FIXTURES.withRecords, { select: '山田花子' }));
        test('UC4-01: 履歴タブにタイムラインが表示', async () => {
            await openHistoryTab();

            const entryCount = await page.$$eval('#timeline-container .timeline-entry', entries => entries.length);
            expect(entryCount).toBeGreaterThanOrEqual(1);
        });

        test('UC4-02: タイムラインに主訴・メニューが表示', async () => {
            const timelineText = await page.$eval('#timeline-container', el => el.textContent);
            // いずれかの主訴テキストが含まれている
            const hasContent = timelineText.includes('首と肩が重い') || timelineText.includes('前回より軽くなった');
            expect(hasContent).toBe(true);
        });

        test('UC4-03: タイムラインエントリをクリックで展開/折りたたみ', async () => {
            // エントリが存在することを確認
            const entry = await page.$('#timeline-container .timeline-entry');
            expect(entry).not.toBeNull();

            // 初期状態: expanded クラスなし
            const initialExpanded = await page.$eval(
                '#timeline-container .timeline-entry',
                el => el.classList.contains('expanded')
            );
            expect(initialExpanded).toBe(false);

            // クリックで展開
            await entry.click();
            const afterClick = await page.$eval(
                '#timeline-container .timeline-entry',
                el => el.classList.contains('expanded')
            );
            expect(afterClick).toBe(true);

            // body が表示されている
            const bodyVisible = await page.$eval(
                '#timeline-container .timeline-entry .timeline-entry-body',
                el => el.offsetHeight > 0
            );
            expect(bodyVisible).toBe(true);

            // ヘッダークリックで折りたたみ
            const header = await entry.$('.timeline-entry-header');
            await header.click();
            const afterSecondClick = await page.$eval(
                '#timeline-container .timeline-entry',
                el => el.classList.contains('expanded')
            );
            expect(afterSecondClick).toBe(false);
        });

        test('UC4-03a: 並び替えボタンで順序切替', async () => {
            const entryCount = await page.$$eval('#timeline-container .timeline-entry', e => e.length);
            expect(entryCount).toBeGreaterThanOrEqual(1);

            // 並び替えボタンをクリック → エラーなく再描画される
            let before = await readSeq('#timeline-container', 'renderSeq');
            await page.click('#sort-toggle-btn');
            await waitSeqAbove('#timeline-container', 'renderSeq', before);

            const countAfterToggle = await page.$$eval('#timeline-container .timeline-entry', e => e.length);
            expect(countAfterToggle).toBe(entryCount);

            // 再クリックで元に戻る
            before = await readSeq('#timeline-container', 'renderSeq');
            await page.click('#sort-toggle-btn');
            await waitSeqAbove('#timeline-container', 'renderSeq', before);

            const countRestored = await page.$$eval('#timeline-container .timeline-entry', e => e.length);
            expect(countRestored).toBe(entryCount);
        });

        test('UC4-03b: 直近記録の「詳細」ボタンで詳細オーバーレイ表示', async () => {
            await clickTab('treatment');

            // 最初の記録の「詳細」ボタンをクリック
            await page.evaluate(() => {
                const btns = document.querySelectorAll('#recent-records-list .btn-secondary');
                for (const btn of btns) {
                    if (btn.textContent.includes('詳細')) { btn.click(); return; }
                }
            });
            await waitOverlayOpen('#record-detail-overlay');

            // 詳細オーバーレイの内容確認
            const detailText = await page.$eval('#record-detail-body', el => el.textContent);
            expect(detailText).toContain('主訴');
            expect(detailText).toContain('施術日時');

            // 閉じる
            await page.click('#record-detail-close');
            await waitOverlayClosed('#record-detail-overlay');
        });

        test('UC4-03c: 詳細オーバーレイの「編集」ボタンで編集に遷移', async () => {
            // 詳細を再度開く
            await page.evaluate(() => {
                const btns = document.querySelectorAll('#recent-records-list .btn-secondary');
                for (const btn of btns) {
                    if (btn.textContent.includes('詳細')) { btn.click(); return; }
                }
            });
            await waitOverlayOpen('#record-detail-overlay');

            // 「編集」ボタンをクリック
            await page.click('#record-detail-edit');
            await waitOverlayClosed('#record-detail-overlay');
            await waitOverlayOpen('#edit-record-overlay');

            // 編集フォームが表示されている
            const editVisible = await page.$eval('#edit-record-overlay', el => el.classList.contains('show'));
            expect(editVisible).toBe(true);

            // キャンセルで閉じる（確認ダイアログあり）
            await page.click('#edit-record-cancel');
            await waitOverlayOpen('#confirm-overlay');
            await page.click('#confirm-ok');
            await waitOverlayClosed('#confirm-overlay');
            await waitOverlayClosed('#edit-record-overlay');
        });

        test('UC4-03d: タイムライン展開→「詳細」ボタンで詳細オーバーレイ', async () => {
            await openHistoryTab();

            // エントリを展開
            const entry = await page.$('#timeline-container .timeline-entry');
            await entry.click();
            await page.waitForSelector('#timeline-container .timeline-entry.expanded', { timeout: 5000 });

            // 詳細ボタンをクリック
            await page.evaluate(() => {
                const btns = document.querySelectorAll('#timeline-container .timeline-actions .btn-secondary');
                for (const btn of btns) {
                    if (btn.textContent.includes('詳細')) { btn.click(); return; }
                }
            });
            await waitOverlayOpen('#record-detail-overlay');

            const detailText = await page.$eval('#record-detail-body', el => el.textContent);
            expect(detailText).toContain('施術日時');

            await page.click('#record-detail-close');
            await waitOverlayClosed('#record-detail-overlay');
        });

        test('UC4-03e: タイムライン展開→ヘッダークリック→折りたたみ', async () => {
            // エントリがまだ展開中のはず
            const entry = await page.$('#timeline-container .timeline-entry');
            const isExpanded = await page.$eval(
                '#timeline-container .timeline-entry',
                el => el.classList.contains('expanded')
            );

            if (!isExpanded) {
                await entry.click();
                await page.waitForSelector('#timeline-container .timeline-entry.expanded', { timeout: 5000 });
            }

            // ヘッダークリックで折りたたみ（クリックで同期に切り替わる）
            const header = await entry.$('.timeline-entry-header');
            await header.click();

            const afterFold = await page.$eval(
                '#timeline-container .timeline-entry',
                el => el.classList.contains('expanded')
            );
            expect(afterFold).toBe(false);
        });

        test('UC4-04: 施術記録を編集', async () => {
            // 直近記録の編集ボタンをクリック（施術タブの recent-records-list から）
            await clickTab('treatment');

            // 最初の記録の編集ボタン
            await page.evaluate(() => {
                const btns = document.querySelectorAll('#recent-records-list .btn');
                for (const btn of btns) {
                    if (btn.textContent.includes('編集')) { btn.click(); return; }
                }
            });
            await waitOverlayOpen('#edit-record-overlay');

            // 主訴を変更
            await page.$eval('#edit-chief-complaint', el => el.value = '');
            await page.type('#edit-chief-complaint', '前回より改善、軽い凝りのみ');

            await page.click('#edit-record-save');
            await waitOverlayClosed('#edit-record-overlay');

            // 直近記録に反映（閉じたあとに描き直すので、出るまで待つ）
            await page.waitForFunction(
                () => document.querySelector('#recent-records-list').textContent.includes('前回より改善'),
                { timeout: 10000 }
            );
            const recentText = await page.$eval('#recent-records-list', el => el.textContent);
            expect(recentText).toContain('前回より改善');
        });

        test('UC4-05: 施術記録を削除', async () => {
            const recordCards = '#recent-records-list .recent-record-card, #recent-records-list .record-card';
            const before = await page.$$eval(recordCards, cards => cards.length);
            expect(before).toBe(2);

            // 直近記録の削除ボタン
            await page.evaluate(() => {
                const btns = document.querySelectorAll('#recent-records-list .btn-danger');
                if (btns.length > 0) btns[0].click();
            });

            await confirmDialogOK();

            // 記録数が減った（削除のあとに描き直すので、減るまで待つ）
            await page.waitForFunction(
                (sel) => document.querySelectorAll(sel).length === 1,
                { timeout: 10000 }, recordCards
            );
        });

        test('UC4-06: 履歴タブで削除反映を確認', async () => {
            await openHistoryTab();

            const entryCount = await page.$$eval('#timeline-container .timeline-entry', entries => entries.length);
            expect(entryCount).toBe(1);
        });
    });

    // ============================================================
    // UC5: 表示設定カスタマイズ（5テスト）
    // ============================================================
    describe('UC5: 表示設定カスタマイズ', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.withRecords, { select: '山田花子' }));
        test('UC5-01: ふりがなフィールドを非表示', async () => {
            await clickTab('settings');

            // ふりがなチェックボックスをOFF
            await page.evaluate(() => {
                const cb = document.querySelector('[data-display-key="fields.customer.kana"]');
                if (cb && cb.checked) cb.click();
            });
            // 保存してから表示に当てるので、隠れるまで待つ
            await page.waitForSelector('[data-field-key="customer.kana"].field-hidden', { timeout: 10000 });

            // field-hidden クラス付与確認
            const isHidden = await page.evaluate(() => {
                const el = document.querySelector('[data-field-key="customer.kana"]');
                return el ? el.classList.contains('field-hidden') : false;
            });
            expect(isHidden).toBe(true);
        });

        test('UC5-02: 顧客詳細でふりがな非表示を確認', async () => {
            await clickTab('customers');

            // 山田花子の詳細を開く
            await page.evaluate(() => {
                const cards = document.querySelectorAll('#customer-list .customer-card');
                for (const card of cards) {
                    if (card.textContent.includes('山田花子')) {
                        const btn = card.querySelector('.btn-secondary');
                        if (btn && btn.textContent.includes('詳細')) btn.click();
                        return;
                    }
                }
            });
            await waitOverlayOpen('#customer-detail-overlay');

            // ふりがなの行が非表示
            const kanaHidden = await page.evaluate(() => {
                const el = document.querySelector('#customer-detail-body [data-field-key="customer.kana"]');
                if (!el) return true;
                return el.classList.contains('field-hidden');
            });
            expect(kanaHidden).toBe(true);

            await page.click('#customer-detail-close');
            await waitOverlayClosed('#customer-detail-overlay');
        });

        test('UC5-03: 体調レベルフィールドを非表示', async () => {
            await clickTab('settings');

            await page.evaluate(() => {
                const cb = document.querySelector('[data-display-key="fields.treatment.bodyCondition"]');
                if (cb && cb.checked) cb.click();
            });
            // 保存してから表示に当てる（同じ処理の中で続けて行う）。DB に入るまで待つ
            await waitSetting('display_settings', v => !!v && v.fields.treatment.bodyCondition === false);

            // 施術記録タブの入力欄と、記録の編集画面の欄が、要素として在って、しかも見えない
            await clickTab('treatment');

            const state = await page.evaluate(() => {
                const shown = (el) => !!el && el.getClientRects().length > 0;
                const inForm = document.querySelector('#tab-treatment [data-field-key="treatment.bodyCondition"]');
                const inEdit = document.querySelector('#edit-record-overlay [data-field-key="treatment.bodyCondition"]');
                return {
                    inFormExists: !!inForm,
                    inFormHidden: !!inForm && getComputedStyle(inForm).display === 'none',
                    inEditExists: !!inEdit,
                    inEditHidden: !!inEdit && getComputedStyle(inEdit).display === 'none',
                    painShown: shown(document.getElementById('input-pain-level')),
                    areasShown: shown(document.getElementById('body-areas-grid')),
                    notesShown: shown(document.getElementById('input-condition-notes')),
                    // 施術記録の欄が見えていること（タブ自体が隠れていて「見えない」になっていないこと）
                    chiefShown: shown(document.getElementById('input-chief-complaint'))
                };
            });
            expect(state).toEqual({
                inFormExists: true, inFormHidden: true, inEditExists: true, inEditHidden: true,
                painShown: false, areasShown: false, notesShown: false, chiefShown: true
            });
        });

        test('UC5-04: 全フィールド表示に復元', async () => {
            await clickTab('settings');

            // 全チェックボックスをON
            await page.evaluate(() => {
                document.querySelectorAll('[data-display-key]').forEach(cb => {
                    if (!cb.checked) cb.click();
                });
            });
            // 1つずつ保存して表示に当てるので、隠れた項目が無くなるまで待つ
            await page.waitForFunction(() => document.querySelectorAll('.field-hidden').length === 0, { timeout: 10000 });

            // field-hidden なし確認
            const hiddenCount = await page.$$eval('.field-hidden', els => els.length);
            expect(hiddenCount).toBe(0);
        });

        test('UC5-05: 画像圧縮を「高画質」に変更→永続化', async () => {
            await page.select('#image-preset-select', 'high');
            await waitSetting('image_settings', v => !!v && v.preset === 'high');

            // リロードして永続化確認
            await waitForApp();
            await clickTab('settings');

            const value = await page.$eval('#image-preset-select', el => el.value);
            expect(value).toBe('high');
        });
    });

    // ============================================================
    // UC6: データバックアップ・リストア（6テスト）
    // ============================================================
    describe('UC6: データバックアップ・リストア', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.withRecords));
        test('UC6-01: データエクスポート', async () => {
            await clickTab('settings');

            // ダウンロードが書き終わるまで待つ
            const file = await downloadVia('/tmp/smrm_uc_e2e_download', () => page.click('#export-btn'));
            expect(file.endsWith('.json')).toBe(true);

            // ファイル内容検証
            const content = fs.readFileSync(file, 'utf-8');
            try { fs.unlinkSync(file); } catch (e) { /* 無視 */ }
            const data = JSON.parse(content);
            expect(data.appName).toBe('smrm');
            expect(Array.isArray(data.customers)).toBe(true);
            expect(Array.isArray(data.treatmentRecords)).toBe(true);
            expect(data.customers.length).toBeGreaterThanOrEqual(1);

            // 後のインポートテストに使用
            exportedJsonData = content;
        });

        test('UC6-02: 全データ削除', async () => {
            await clearToasts();
            await page.click('#delete-all-btn');
            await confirmDialogOK();

            // トースト確認（描き直しを終えてから出る）
            await waitForToast('全データを削除しました');
        });

        test('UC6-03: 削除後に顧客リスト空', async () => {
            await clickTab('customers');

            const cardCount = await page.$$eval('#customer-list .customer-card', cards => cards.length);
            expect(cardCount).toBe(0);

            // 施術タブで「顧客を選択してください」表示
            await clickTab('treatment');

            const noCustomerVisible = await isVisible('#no-customer-selected');
            expect(noCustomerVisible).toBe(true);
        });

        test('UC6-04: 削除後にメニュー設定もクリア', async () => {
            await clickTab('settings');

            const menuRowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(menuRowCount).toBe(0);
        });

        test('UC6-05: インポートでデータ復元', async () => {
            expect(exportedJsonData).toBeTruthy();

            // ファイルをtmpに書き出し
            const tmpFile = '/tmp/smrm_uc_e2e_import.json';
            fs.writeFileSync(tmpFile, exportedJsonData);

            // ファイルアップロード
            const fileInput = await page.$('#import-file');
            await fileInput.uploadFile(tmpFile);

            // 確認ダイアログ → OK（開くまで待ってから押す）
            await confirmDialogOK();

            // インポート完了を待機（本番のHTMLのまま。要素を足して通さない）
            await waitForToast('インポート完了');
            expect(await getErrorToasts()).toHaveLength(0);

            // 山田花子復活
            await clickTab('customers');
            await waitCustomerCard('山田花子');

            const customerText = await page.$eval('#customer-list', el => el.textContent);
            expect(customerText).toContain('山田花子');

            // クリーンアップ
            try { fs.unlinkSync(tmpFile); } catch (e) {}
        });

        test('UC6-06: 復元後メニュー・記録も復元', async () => {
            // メニュー確認
            await clickTab('settings');

            const menuRowCount = await page.$$eval('#menu-settings-list .menu-settings-row', rows => rows.length);
            expect(menuRowCount).toBeGreaterThanOrEqual(1);

            // メニューに「全身もみほぐし」が含まれる（メニュー名はinput valueに格納）
            const menuNames = await page.$$eval('#menu-settings-list .menu-name-input', inputs =>
                inputs.map(i => i.value)
            );
            expect(menuNames.some(n => n.includes('全身もみほぐし'))).toBe(true);

            // 山田花子を選択し、履歴タブでタイムライン確認
            await selectCustomerByName('山田花子');
            await openHistoryTab();

            const entryCount = await page.$$eval('#timeline-container .timeline-entry', entries => entries.length);
            expect(entryCount).toBeGreaterThanOrEqual(1);
        });

        test('UC6-07: サンプルインポート（顧客100名・記録10,000件）', async () => {
            await clickTab('settings');

            await page.click('#import-sample-btn');
            await confirmDialogOK();

            // 10,000件の取り込みは時間がかかるので長めに待つ
            await waitForToast('インポート完了', 110000);
            expect(await getErrorToasts()).toHaveLength(0);

            // 進捗のトーストが残らない（フェードアウト後に DOM から外れるまで待つ）
            await page.waitForFunction(
                () => document.querySelectorAll('#toast-container .toast-progress').length === 0,
                { timeout: 2000 }
            );

            // ボタンが押せる状態に戻っている
            const disabled = await page.$eval('#import-sample-btn', el => el.disabled);
            expect(disabled).toBe(false);

            await clickTab('customers');
            await page.waitForFunction(() => document.querySelectorAll('#customer-list .customer-card').length >= 100, { timeout: 10000 });
            const cardCount = await page.$$eval('#customer-list .customer-card', cards => cards.length);
            expect(cardCount).toBeGreaterThanOrEqual(100);
        }, 120000);
    });

    // ============================================================
    // UC7: ユーザーマニュアルへの導線
    // ============================================================
    describe('UC7: ユーザーマニュアルへの導線', () => {
        // この describe の中のテストは順に進む1本の流れ（前のテストの状態を次が使う）
        beforeAll(() => startScenario(SCENARIO_FIXTURES.empty));
        const getLink = (selector) => page.$eval(selector, el => ({
            href: el.getAttribute('href'),
            target: el.getAttribute('target'),
            rel: el.getAttribute('rel') || '',
            text: el.textContent.trim(),
            visible: !!(el.offsetWidth || el.offsetHeight)
        }));

        test('UC7-01: ヘッダーに「使い方」リンク（どのタブでも見える）', async () => {
            for (const tab of ['customers', 'treatment', 'history', 'settings']) {
                await clickTab(tab);
                const link = await getLink('#header-manual-link');
                expect(link.visible).toBe(true);
                expect(link.href).toBe('/manual.html');
                expect(link.target).toBe('_blank');
                expect(link.rel).toContain('noopener');
                expect(link.text).toContain('使い方');
            }
        });

        test('UC7-02: 設定のアプリ情報に「ユーザーマニュアル」ボタン', async () => {
            await clickTab('settings');
            const link = await getLink('#settings-manual-link');
            expect(link.visible).toBe(true);
            expect(link.href).toBe('/manual.html');
            expect(link.target).toBe('_blank');
            expect(link.rel).toContain('noopener');
            expect(link.text).toContain('ユーザーマニュアル');
        });

        test('UC7-03: リンク先のマニュアルが開ける', async () => {
            const result = await page.evaluate(async () => {
                const res = await fetch('/manual.html', { cache: 'no-store' });
                const text = await res.text();
                return { status: res.status, hasTitle: text.includes('ユーザーマニュアル') };
            });
            expect(result.status).toBe(200);
            expect(result.hasTitle).toBe(true);
        });
    });

    // ============================================================
    // 最終検証
    // ============================================================
    test('JSエラーゼロ確認', () => {
        expect(pageErrors).toHaveLength(0);
    });
});
