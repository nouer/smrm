/**
 * update.e2e.test.js - 古い版を入れた端末が新しい版へ移る流れ（Service Worker の更新）の E2E
 *
 * ほかの E2E は毎回まっさらなブラウザで動くので、「古い版の Service Worker とキャッシュを持った端末」が
 * 新しい版へ移る流れは確かめられない。ここでは同じプロファイル（userDataDir）を使い回し、
 * 配信する中身を古い版→新しい版へ差し替えて、実際の端末と同じ順で確かめる。
 *
 * 配信は本番（Vercel）と同じヘッダーを返す小さなサーバーをこのテストの中で立てる
 * （Cache-Control: public, max-age=0, must-revalidate・ETag・その版の vercel.json のヘッダー）。
 * 127.0.0.1 は安全なオリジン扱いなので、Service Worker がそのまま動く。
 *
 * 版:
 *   - 古い本番の版: scripts/test.sh が git から書き出した /app/.e2e-versions/<コミット>/
 *     （UPDATE_FROM_COMMITS。新しい版を出したら、その前の本番のコミットを足す）
 *   - 今の版: /app/local_app
 *   - 次の版: 今の版を写し、sw.js の CACHE_NAME と version.js だけを変えたもの（今の版の更新の仕組みを確かめる）
 *
 * 各テストは自分のプロファイルとデータで始める（順序に頼らない）。待ちは条件で待つ（固定の時間で待たない）。
 */
const puppeteer = require('puppeteer');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const CURRENT_DIR = path.resolve(__dirname);
const VERSIONS_DIR = process.env.E2E_VERSIONS_DIR || '/app/.e2e-versions';
/** 中身で版を見分けるファイル（新旧が混ざっていないかをこの5つで見る） */
const CORE_FILES = ['index.html', 'script.js', 'style.css', 'version.js', 'smrm.calc.js'];
const CORE_PATHS = new Set(['/', '/index.html', '/script.js', '/style.css', '/version.js', '/smrm.calc.js']);
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
/** サンプル（sample_data.json）の施術記録の件数 */
const SAMPLE_RECORDS = 10000;
/** 「今すぐ更新」を押してから新しい版の画面が使えるようになるまでの期限（データが多い端末でも） */
const UPDATE_DEADLINE_MS = 20000;
/** 新しい Service Worker が取り込み（installed）から有効（activated）になるまでの期限 */
const ACTIVATE_DEADLINE_MS = 10000;
/**
 * 同じ期限の、Chrome 158 の止めかけ当たりの回の期限（idle timeout 約30秒＋余裕）。
 * skipWaiting の後、古い SW が stopping の瞬間に読み直しが当たると、古い SW が起こし直され、その待ち時間（約30秒）が
 * 過ぎるまで新しい SW は installed のまま止まる（Chrome の不具合。アプリ側では直せない）。当たったかは CDP で見分け、
 * 当たった回だけこちらで確かめる。Chrome 側で直ったら、この期限を使う分岐を外して ACTIVATE_DEADLINE_MS に戻す
 */
const ACTIVATE_DEADLINE_STALL_MS = 45000;
/**
 * 古い SW の起こし直しが installed からこの時間より前なら、sw.js の skipWaiting の呼び直し（installed の約1秒後。
 * SKIP_WAITING_RETRY_MS）が古い SW を止めさせるので、通常の期限で確かめる。呼び直しと前後しうる時機（これ以降）の
 * 起こし直しは呼び直しが効かないことがあるので、ACTIVATE_DEADLINE_STALL_MS で確かめる
 */
const RETRY_RESCUE_BEFORE_MS = 500;
/** 古い版の画面で押して古い版へ戻ったあと、取り込み中・待機中の SW が無くなるまでの期限（止めかけ当たりが無い回） */
const SETTLE_DEADLINE_MS = 30000;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** 古い本番の版（scripts/test.sh が書き出したもの）。古い順に並べる */
function listOldVersions() {
    const manifest = path.join(VERSIONS_DIR, 'versions.txt');
    if (!fs.existsSync(manifest)) return [];
    return fs.readFileSync(manifest, 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
        .map(commit => ({ label: commit.slice(0, 7), dir: path.join(VERSIONS_DIR, commit) }));
}

/** 今の版を写し、CACHE_NAME と version.js だけを変えた「次の版」を作る */
function makeNextVersion() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smrm-next-'));
    fs.cpSync(CURRENT_DIR, dir, { recursive: true, filter: (src) => !/\.test\.js$/.test(src) });
    const swPath = path.join(dir, 'sw.js');
    const sw = fs.readFileSync(swPath, 'utf8');
    const m = sw.match(/const CACHE_NAME = '([^']+)'/);
    if (!m) throw new Error('sw.js に CACHE_NAME が無い');
    const nextName = `${m[1]}-next`;
    fs.writeFileSync(swPath, sw.replace(m[0], `const CACHE_NAME = '${nextName}'`));
    const vPath = path.join(dir, 'version.js');
    const v = fs.readFileSync(vPath, 'utf8')
        .replace(/buildTime: "[^"]*"/, 'buildTime: "next-build"')
        .replace(/cacheName: "[^"]*"/, `cacheName: "${nextName}"`);
    fs.writeFileSync(vPath, v);
    return dir;
}

/** 次の版から precache の1ファイルを抜いた版（取り込み〔install〕が失敗する） */
function makeBrokenVersion(fromDir) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smrm-broken-'));
    fs.cpSync(fromDir, dir, { recursive: true });
    const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8').replace(/const CACHE_NAME = '([^']+)'/, "const CACHE_NAME = '$1-broken'");
    fs.writeFileSync(path.join(dir, 'sw.js'), sw);
    fs.rmSync(path.join(dir, 'icons', 'favicon-16.png'));
    return dir;
}

/** 版ごとの中身の指紋（ファイル名→sha256） */
function fingerprint(dir) {
    return Object.fromEntries(CORE_FILES.map(f => [f, sha(fs.readFileSync(path.join(dir, f)))]));
}

/** 本番（Vercel）と同じヘッダーで、差し替えられるフォルダを配信する。offline のときは接続を切る */
function startServer() {
    const state = { root: null, offline: false, slowMs: 0, requests: [] };
    const server = http.createServer((req, res) => {
        if (state.offline) { req.socket.destroy(); return; }
        const send = () => serve(req, res);
        // 新しい版の取り込み（install）が遅い回線を作る。sw.js 自体は遅らせない
        if (state.slowMs && !req.url.startsWith('/sw.js')) setTimeout(send, state.slowMs);
        else send();
    });
    function serve(req, res) {
        const root = state.root;
        const url = new URL(req.url, 'http://local');
        state.requests.push(url.pathname);
        const headers = { 'Cache-Control': 'public, max-age=0, must-revalidate' };
        try {
            const vercel = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
            for (const rule of vercel.headers || []) for (const h of rule.headers) headers[h.key] = h.value;
        } catch (e) { /* 古い版には vercel.json が無い */ }
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const file = path.join(root, path.normalize(rel));
        if (!file.startsWith(root + path.sep) || /\.test\.js$/.test(file) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404, headers);
            res.end('not found');
            return;
        }
        const body = fs.readFileSync(file);
        headers.ETag = `"${sha(body).slice(0, 32)}"`;
        headers['Content-Type'] = TYPES[path.extname(file)] || 'application/octet-stream';
        if (req.headers['if-none-match'] === headers.ETag) {
            res.writeHead(304, headers);
            res.end();
            return;
        }
        res.writeHead(200, headers);
        res.end(body);
    }
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        state, server, url: `http://127.0.0.1:${server.address().port}`
    })));
}

describe('アップデート: 古い版の端末が新しい版へ移る', () => {
    jest.setTimeout(180000);

    let srv;
    let nextDir;
    let brokenDir;
    const browsers = [];
    /** CSP 違反（各版の vercel.json の CSP のもとで）。1件でも出たらそのテストを落とす */
    const cspViolations = [];
    const profiles = [];
    const current = { label: 'current', dir: CURRENT_DIR };

    beforeAll(async () => {
        srv = await startServer();
        nextDir = makeNextVersion();
        brokenDir = makeBrokenVersion(nextDir);
    });

    afterEach(async () => {
        while (browsers.length) await browsers.pop().close().catch(() => {});
        srv.state.offline = false;
        srv.state.slowMs = 0;
        expect(cspViolations.splice(0)).toEqual([]);
    });

    afterAll(async () => {
        await new Promise(r => srv.server.close(r));
        for (const dir of [nextDir, brokenDir, ...profiles]) fs.rmSync(dir, { recursive: true, force: true });
    });

    const newProfile = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smrm-profile-'));
        profiles.push(dir);
        return dir;
    };

    const launch = async (profile) => {
        const browser = await puppeteer.launch({
            headless: true,
            userDataDir: profile,
            protocolTimeout: 120000,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
        });
        browsers.push(browser);
        return browser;
    };

    /**
     * 画面を開き、読み込んだ中核ファイル（index.html など）の中身を集める。
     * pageerror は配列に貯め、テストの最後に空であることを見る
     */
    const openPage = async (browser, opts = {}) => {
        const page = await browser.newPage();
        page.loaded = [];
        page.errors = [];
        page.on('pageerror', (e) => page.errors.push(e.message));
        page.on('console', (m) => {
            if (/\[CSP\]|Content Security Policy|Refused to (execute|load|apply|connect|frame)/i.test(m.text())) cspViolations.push(m.text());
        });
        page.on('response', async (res) => {
            const p = new URL(res.url()).pathname;
            if (!CORE_PATHS.has(p) || res.status() !== 200) return;
            try {
                page.loaded.push({ file: p === '/' ? 'index.html' : p.slice(1), sha: sha(await res.buffer()) });
            } catch (e) { /* 次の読み込みで中身が捨てられたもの */ }
        });
        // 通知のトーストとエクスポートの案内を止める（古い版も同じキーを読む）。
        // opts.notices: 実際の端末と同じく止めない。お知らせはまだ読んでいない扱いにする（このタブで最初の1回だけ）
        await page.evaluateOnNewDocument((notices) => {
            document.addEventListener('securitypolicyviolation', (e) => {
                console.error(`[CSP] ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`);
            });
            if (!notices) {
                localStorage.setItem('smrm_notification_enabled', '0');
                localStorage.setItem('smrm_export_reminder_enabled', '0');
            } else if (!sessionStorage.getItem('e2e-notices')) {
                sessionStorage.setItem('e2e-notices', '1');
                localStorage.setItem('smrm_notification_enabled', '1');
                localStorage.setItem('smrm_export_reminder_enabled', '1');
                localStorage.removeItem('smrm_notification_hash');
            }
        }, !!opts.notices);
        return page;
    };

    const waitReady = (page) => page.waitForFunction(() => document.body && document.body.dataset.appReady === 'true', { timeout: 30000 });

    /** 画面の読み込みを1回分数え直して、開く・読み直す */
    const gotoApp = async (page) => {
        page.loaded.length = 0;
        await page.goto(srv.url, { waitUntil: 'load' });
        await waitReady(page);
    };

    const waitControlled = (page) => page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 30000 });

    /** Service Worker のキャッシュが1つだけ（＝その版の SW が有効になり、古いキャッシュを消し終えた）になるまで待つ */
    const waitSingleCache = (page, suffix) => page.waitForFunction(async (s) => {
        const keys = await caches.keys();
        return keys.length === 1 && (!s || keys[0].endsWith(s));
    }, { timeout: 30000, polling: 200 }, suffix || '');

    /** この画面が読み込んだ中核ファイルが、すべて dir の版のものか（新旧が混ざっていないか） */
    const expectLoadedFrom = async (page, dir) => {
        const want = fingerprint(dir);
        // 5つすべての中身が届くまで待つ（response のイベントは非同期に届く）
        const deadline = Date.now() + 10000;
        while (new Set(page.loaded.map(l => l.file)).size < CORE_FILES.length && Date.now() < deadline) {
            // 届くのを待つ間隔（固定の待ちではなく、期限つきの読み直し）
            await new Promise(r => setTimeout(r, 50));
        }
        const got = {};
        for (const l of page.loaded) got[l.file] = l.sha;
        expect(Object.keys(got).sort()).toEqual([...CORE_FILES].sort());
        const mismatched = CORE_FILES.filter(f => got[f] !== want[f]);
        expect(mismatched).toEqual([]);
    };

    /** 表示の版から、どの版のフォルダかを引く（古い版へ戻ったときの「混ざっていないか」の確認に使う） */
    const dirOfBuild = (build) => {
        const all = [current, ...listOldVersions()];
        const hit = all.find(v => buildTimeOf(v.dir) === build);
        if (!hit) throw new Error(`知らない版: ${build}`);
        return hit.dir;
    };
    const currentCacheName = () => fs.readFileSync(path.join(CURRENT_DIR, 'sw.js'), 'utf8').match(/const CACHE_NAME = '([^']+)'/)[1];
    const buildTimeOf = (dir) => fs.readFileSync(path.join(dir, 'version.js'), 'utf8').match(/buildTime: "([^"]*)"/)[1];
    const runningBuild = (page) => page.evaluate(() => (window.APP_INFO || {}).buildTime);

    /** 更新の案内が見えていて、押せる（ほかの要素の下に隠れていない） */
    const bannerState = (page) => page.evaluate(() => {
        const banner = document.getElementById('update-banner');
        const btn = document.getElementById('update-banner-btn');
        if (!banner || !btn || getComputedStyle(banner).display === 'none' || banner.getClientRects().length === 0) {
            return { shown: false, clickable: false };
        }
        const r = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { shown: true, clickable: !!hit && (hit === btn || btn.contains(hit)) };
    });
    const waitBanner = (page, timeout = 30000) => page.waitForFunction(() => {
        const b = document.getElementById('update-banner');
        return !!b && getComputedStyle(b).display !== 'none' && b.getClientRects().length > 0;
    }, { timeout, polling: 100 });

    /** 古い版にデータを1件入れる（版によらず同じ形の顧客） */
    const putCustomer = (page, name) => page.evaluate((n) => new Promise((res, rej) => {
        const r = indexedDB.open('smrm_db');
        r.onsuccess = () => {
            const tx = r.result.transaction('customers', 'readwrite');
            const now = new Date().toISOString();
            tx.objectStore('customers').put({ id: `keep-${n}`, name: n, customerCode: 'K-001', createdAt: now, updatedAt: now });
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        };
        r.onerror = () => rej(r.error);
    }), name);
    const customerNames = (page) => page.evaluate(() => new Promise((res, rej) => {
        const r = indexedDB.open('smrm_db');
        r.onsuccess = () => {
            const g = r.result.transaction('customers', 'readonly').objectStore('customers').getAll();
            g.onsuccess = () => res(g.result.map(c => c.name));
            g.onerror = () => rej(g.error);
        };
        r.onerror = () => rej(r.error);
    }));

    const recordCount = (page) => page.evaluate(() => new Promise((res, rej) => {
        const r = indexedDB.open('smrm_db');
        r.onsuccess = () => {
            const c = r.result.transaction('treatment_records', 'readonly').objectStore('treatment_records').count();
            c.onsuccess = () => res(c.result);
            c.onerror = () => rej(c.error);
        };
        r.onerror = () => rej(r.error);
    }));
    /** サンプル（顧客100名・施術記録10,000件・写真）を、画面の「サンプルデータ」と同じ経路で入れる */
    const importSample = (page) => page.evaluate(async () => {
        const raw = await (await fetch('/sample_data.json')).json();
        const v = await validateImportAgainstDb(raw);
        if (!v.valid) throw new Error(v.error);
        return performImport(v.data);
    });
    /** お知らせのトーストが出るまで待つ */
    const waitNoticeToast = (page) => page.waitForFunction(
        () => !!document.querySelector('#toast-container .toast-clickable.show'), { timeout: 30000, polling: 100 });

    /**
     * from の版を入れた端末を作る: 開いて SW とキャッシュを入れ、データを入れ、読み直して SW の制御下で開き直す
     * @param {{reload?: boolean, sample?: boolean}} [opts] reload: false なら初めて開いた画面のまま返す。sample: サンプル（施術記録10,000件）も入れる
     */
    const installVersion = async (from, opts = {}) => {
        srv.state.root = from.dir;
        const profile = newProfile();
        const browser = await launch(profile);
        const page = await openPage(browser);
        await gotoApp(page);
        await waitControlled(page);
        await waitSingleCache(page);
        await putCustomer(page, '残る太郎');
        if (opts.sample) {
            const result = await importSample(page);
            expect(result.importedRecords).toBe(SAMPLE_RECORDS);
        }
        if (opts.reload !== false) {
            await gotoApp(page);
            await expectLoadedFrom(page, from.dir);
        }
        expect(await runningBuild(page)).toBe(buildTimeOf(from.dir));
        return { profile, browser, page };
    };

    /**
     * Service Worker の状態の移り変わりを CDP で見張り、古い SW の止めかけ当たり（Chrome 158 の不具合）を見分ける。
     * 新しい SW が installed になった後、有効な古い SW が stopping から starting へ戻ったら「起こし直された」とする。
     * restartAfterInstalledMs は、起こし直しが installed の何 ms 後だったか。activatedAt は新しい SW が activated になった時刻。
     * reloadOnOldStopping（回数）なら、古い SW が stopping になった瞬間に CDP で読み直す。最初の stopping から数えてその回数まで
     * （当たる時機をわざと作る。UPD-OLD-*-reload-at-stopping）。restarts は起こし直しのすべての時刻（installed からの ms）。
     * trace は時刻つきの記録（期限を超えた回に出して、何が起きていたかを見る）
     */
    const watchOldSwRestart = async (page, { reloadOnOldStopping = 0 } = {}) => {
        const cdp = await page.target().createCDPSession();
        const t0 = Date.now();
        const watch = {
            trace: [], newId: null, installedAt: 0, activatedAt: 0, oldStopping: false, oldStoppedAfterInstalledMs: null,
            stoppings: [], reloads: [], restarts: [], reloadedAt: 0, oldRestarted: false, restartAfterInstalledMs: null, cdp,
            detach: () => cdp.detach().catch(() => {})
        };
        const lastStatus = new Map();
        cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
            for (const sw of versions) {
                watch.trace.push(`${Date.now() - t0}ms 版${sw.versionId} ${sw.status} ${sw.runningStatus}`);
                if (sw.status === 'installed' && watch.newId === null) {
                    watch.newId = sw.versionId;
                    watch.installedAt = Date.now();
                }
                if (watch.newId !== null && sw.versionId === watch.newId && sw.status === 'activated' && !watch.activatedAt) {
                    watch.activatedAt = Date.now();
                }
                const isOld = watch.newId !== null && sw.versionId !== watch.newId && sw.status === 'activated';
                if (!isOld) continue;
                const sinceInstalled = Date.now() - watch.installedAt;
                // 同じ状態の知らせが続けて来ることがある（starting が3回など）。移り変わった時だけ数える
                const prev = lastStatus.get(sw.versionId);
                lastStatus.set(sw.versionId, sw.runningStatus);
                if (prev === sw.runningStatus) continue;
                if (sw.runningStatus === 'stopping') {
                    if (!watch.oldStopping) watch.oldStoppedAfterInstalledMs = sinceInstalled;
                    watch.oldStopping = true;
                    watch.stoppings.push(sinceInstalled);
                    if (watch.reloads.length < Number(reloadOnOldStopping)) {
                        watch.reloadedAt = Date.now();
                        watch.reloads.push(sinceInstalled);
                        cdp.send('Page.reload').catch(() => {});
                    }
                }
                if (sw.runningStatus === 'starting' && watch.oldStopping
                    && watch.restarts.length < watch.stoppings.length) {
                    watch.restarts.push(sinceInstalled);
                    if (!watch.oldRestarted) {
                        watch.oldRestarted = true;
                        watch.restartAfterInstalledMs = sinceInstalled;
                    }
                }
            }
        });
        await cdp.send('ServiceWorker.enable');
        return watch;
    };

    /** 案内の「今すぐ更新」を押し、読み直しが終わるのを待つ */
    const pressUpdate = async (page) => {
        page.loaded.length = 0;
        const nav = page.waitForNavigation({ waitUntil: 'load', timeout: 30000 });
        await page.click('#update-banner-btn');
        await nav;
        await waitReady(page);
    };

    /**
     * 古い版の画面で「今すぐ更新」を押し、dir の版へ移るまでを利用者と同じ操作で進める。
     * 古い版のコードは、新しい SW の取り込み中に押すと古い版のまま読み直し、案内がもう一度出る（今の版で直した不具合）。
     * また古い版の案内は、画面が下へ送られているとヘッダーの下に潜る。押すとヘッダーに当たり先頭へ戻るので、利用者は先頭で押し直す
     * 古い版のコードは押すとすぐ読み直す（新しい SW の取り込み中でも）。その読み直しが止めかけの古い SW に当たると（Chrome 158 の
     * 止めかけ当たり）新しい SW が約30秒 installed のまま止まるので、次の操作の前の「取り込み中・待機中の SW が無くなる」待ちは
     * 2段の期限で見る。watch（画面を開く前・更新を確かめる前に付けた watchOldSwRestart）で古い SW の起こし直しを見た回だけ
     * ACTIVATE_DEADLINE_STALL_MS、見なかった回は SETTLE_DEADLINE_MS
     * @param {object} [watch] watchOldSwRestart の結果。無ければ SETTLE_DEADLINE_MS だけで見る
     * @returns {Promise<string>} どう移ったか（例: press、press→reopen）
     */
    const pressUntilOn = async (page, dir, watch = null) => {
        const steps = [];
        await waitBanner(page);
        for (let round = 0; round < 3; round++) {
            if ((await bannerState(page)).shown) {
                await page.evaluate(() => window.scrollTo(0, 0));
                await pressUpdate(page);
                steps.push('press');
            } else {
                // 古い版のコードは、読み直しの最中に新しい SW が有効になると出来事を取りこぼして案内を出さない。
                // そのとき利用者はアプリを開き直す
                await gotoApp(page);
                steps.push('reopen');
            }
            if (await runningBuild(page) === buildTimeOf(dir)) return steps.join('→');
            // 古い版へ戻った。古い版はそろっている（混ざっていない）
            await expectLoadedFrom(page, dirOfBuild(await runningBuild(page)));
            // 取り込み中・待機中の SW が無くなる（有効になるか、失敗して捨てられる）まで待ってから次の操作へ
            const started = Date.now();
            await page.waitForFunction(() => navigator.serviceWorker.getRegistration()
                .then(r => !!r && !r.installing && !r.waiting), { timeout: ACTIVATE_DEADLINE_STALL_MS + 5000, polling: 200 });
            const waited = Date.now() - started;
            const stalled = !!watch && watch.oldRestarted;
            if (stalled || waited >= SETTLE_DEADLINE_MS) {
                console.log(`[UPD] 押した後の有効化の待ち ${waited}ms・古い SW の起こし直し${stalled ? `あり（installed の ${watch.restartAfterInstalledMs}ms 後）` : 'なし'}`
                    + (watch ? '\n  ' + watch.trace.join('\n  ') : ''));
            }
            expect(waited).toBeLessThan(stalled ? ACTIVATE_DEADLINE_STALL_MS : SETTLE_DEADLINE_MS);
        }
        throw new Error(`3回の操作で新しい版へ移らない: ${steps.join('→')}`);
    };

    /** 設定タブの「更新を確認」を押し、結果の文言が出るまで待って返す */
    const pressCheck = async (page) => {
        await page.evaluate(() => document.querySelector('.tab-nav button[data-tab="settings"]').click());
        await page.waitForSelector('#tab-settings.active');
        await page.$eval('#update-check-status', el => { el.textContent = ''; });
        await page.click('#check-update-btn');
        await page.waitForFunction(() => {
            const t = document.getElementById('update-check-status').textContent;
            return t !== '' && !/確認中|準備/.test(t);
        }, { timeout: 60000 });
        return page.$eval('#update-check-status', el => el.textContent);
    };

    /**
     * 新しい版へ移り終えた画面: 全ファイルがその版・データが残る・案内は出ていない・確認すると最新
     * @param {{records?: number}} [opts] records: 施術記録がこの件数残っていること（サンプルを入れた端末。顧客が多く一覧の先頭に出るとは限らないので、一覧の表示は見ない）
     */
    const expectSettledOn = async (page, dir, opts = {}) => {
        await expectLoadedFrom(page, dir);
        expect(await runningBuild(page)).toBe(buildTimeOf(dir));
        expect(await customerNames(page)).toContain('残る太郎');
        if (opts.records !== undefined) {
            expect(await recordCount(page)).toBe(opts.records);
        } else {
            expect(await page.$$eval('#customer-list .customer-card', els => els.some(e => e.textContent.includes('残る太郎')))).toBe(true);
        }
        expect(await pressCheck(page)).toBe('最新バージョンです');
        expect((await bannerState(page)).shown).toBe(false);
        expect(page.errors).toEqual([]);
    };

    // ============================================================
    // 古い本番の版 → 今の版
    // ============================================================
    const oldVersions = listOldVersions();

    test('UPD-000: 古い本番の版が書き出されている（scripts/test.sh で回す）', () => {
        expect(oldVersions.length).toBeGreaterThanOrEqual(2);
        for (const v of oldVersions) expect(fs.existsSync(path.join(v.dir, 'sw.js'))).toBe(true);
    });

    for (const from of oldVersions) {
        test(`UPD-OLD-${from.label}: 古い版（${from.label}）を入れた端末を開き直すと案内が出て、押すと今の版へそろって移り、データが残る`, async () => {
            const { profile, browser } = await installVersion(from);
            await browser.close();
            browsers.pop();

            srv.state.root = current.dir;
            const page = await openPage(await launch(profile));
            // 開くと新しい SW が入り始めるので、開く前に古い SW の起こし直しの見張りを付ける
            const watch = await watchOldSwRestart(page);
            await gotoApp(page);
            // 開き直した画面はキャッシュの古い版のまま、そろって古い（混ざらない）
            await expectLoadedFrom(page, from.dir);
            console.log(`[UPD] ${from.label}: 移り方 = ${await pressUntilOn(page, current.dir, watch)}`);
            await watch.detach();
            await expectSettledOn(page, current.dir);
        });

        test(`UPD-OLD-${from.label}-dismissed: 古い版の画面で案内を閉じると古い版のまま残るが、開き直すと今の版でそろって開く`, async () => {
            const { profile, browser, page } = await installVersion(from);
            srv.state.root = current.dir;
            await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
            await waitBanner(page);
            await waitSingleCache(page, currentCacheName());
            await page.click('#update-banner-close');
            // 古い版のコードは、閉じたあとの「更新を確認」で古い版のまま「最新」と出す（今の版で直した不具合。古い版は直せない）
            const status = await pressCheck(page);
            expect(await runningBuild(page)).toBe(buildTimeOf(from.dir));
            console.log(`[UPD] ${from.label}: 案内を閉じたあとの「更新を確認」= ${status}`);
            await browser.close();
            browsers.pop();

            // 開き直すと、新しい SW が今の版をそろって返す（古い版のまま固まらない）
            const reopened = await openPage(await launch(profile));
            await gotoApp(reopened);
            await expectSettledOn(reopened, current.dir);
        });

        test(`UPD-OLD-${from.label}-offline: 古い版の端末をオフラインで開くと古い版のまま動き、つながってから確認すると移れる`, async () => {
            const { profile, browser } = await installVersion(from);
            await browser.close();
            browsers.pop();

            srv.state.root = current.dir;
            srv.state.offline = true;
            const page = await openPage(await launch(profile));
            await gotoApp(page);
            await expectLoadedFrom(page, from.dir);
            expect(await customerNames(page)).toContain('残る太郎');
            expect(await pressCheck(page)).toBe('確認に失敗しました');
            expect((await bannerState(page)).shown).toBe(false);

            srv.state.offline = false;
            // 更新を確かめると新しい SW が入り始めるので、その前に古い SW の起こし直しの見張りを付ける
            const watch = await watchOldSwRestart(page);
            await pressCheck(page);
            await waitBanner(page);
            // 古い版のコードは取り込み中に押すと古い版へ戻るので、そのときは利用者と同じくもう一度押す。
            // 古い4つの版は取り込み中に案内を出し、押すとすぐ読み直すので、止めかけの古い SW に当たりうる
            console.log(`[UPD] ${from.label}: 移り方 = ${await pressUntilOn(page, current.dir, watch)}`);
            await watch.detach();
            await expectSettledOn(page, current.dir);
        });
    }

    // データが多い端末（サンプルの施術記録10,000件と写真）でも、押してから期限内に移り、データが残る
    if (oldVersions.length) {
        const newest = oldVersions[0];
        test(`UPD-OLD-${newest.label}-heavy: 施術記録10,000件の入った古い版（${newest.label}）の端末でも、押してから期限内に今の版へそろって移り、データが残る`, async () => {
            const { profile, browser } = await installVersion(newest, { sample: true });
            await browser.close();
            browsers.pop();

            srv.state.root = current.dir;
            const page = await openPage(await launch(profile));
            const watch = await watchOldSwRestart(page);
            await gotoApp(page);
            await expectLoadedFrom(page, newest.dir);
            await waitBanner(page);
            const started = Date.now();
            console.log(`[UPD] ${newest.label} heavy: 移り方 = ${await pressUntilOn(page, current.dir, watch)}・${Date.now() - started}ms`);
            await watch.detach();
            expect(Date.now() - started).toBeLessThan(UPDATE_DEADLINE_MS);
            await expectSettledOn(page, current.dir, { records: SAMPLE_RECORDS });
        });
    }

    // 直近の本番の版の画面では、未読のお知らせのトーストが案内の「今すぐ更新」を覆う（古い版の CSS とコードは端末に残っていて直せない。
    // 強制の読み直しは入力途中のデータを消すのでしない）。1回目はトーストに当たってお知らせが開き、トーストが閉じる。2回目で移れる
    if (oldVersions.length) {
        const newest = oldVersions[0];
        test(`UPD-OLD-${newest.label}-notices: 古い版（${newest.label}）の画面でお知らせのトーストが案内を覆っていても、1回目でトーストが閉じ、2回目で今の版へ移れる`, async () => {
            const { profile, browser } = await installVersion(newest);
            await browser.close();
            browsers.pop();
            srv.state.root = current.dir;
            const reopened = await launch(profile);
            const page = await openPage(reopened, { notices: true });
            await gotoApp(page);
            await expectLoadedFrom(page, newest.dir);
            await waitNoticeToast(page);
            await waitBanner(page);
            await page.evaluate(() => window.scrollTo(0, 0));
            // 古い版では覆われている（この試験の前提。直せない古いコードの動き）
            expect(await bannerState(page)).toEqual({ shown: true, clickable: false });
            const noticeTab = reopened.waitForTarget(t => /\/notify\.html$/.test(t.url()), { timeout: 30000 });
            await page.click('#update-banner-btn');
            await noticeTab;
            await page.waitForFunction(() => !document.querySelector('#toast-container .toast-clickable'), { timeout: 30000 });
            expect(await runningBuild(page)).toBe(buildTimeOf(newest.dir));
            // トーストが閉じたので、案内は押せる
            await page.bringToFront();
            expect(await bannerState(page)).toEqual({ shown: true, clickable: true });
            // 2回目の1回だけで移る（開き直しなどの救済を入れない）
            await pressUpdate(page);
            await expectSettledOn(page, current.dir);
        });
    }

    // 古い版のコードは、案内が出た瞬間（新しい SW が installed になった直後）に押すと、有効になるのを待たずに読み直す。
    // その読み直しが、止まりかけた（stopping の）古い SW に当たると、Chrome 158 は古い SW を起こし直し、古い SW の待ち時間
    // （約30秒）が過ぎるまで新しい SW を有効にしない（Chrome の不具合。skipWaiting の呼び直しでも直らない）。
    // 起こし直しを CDP（ServiceWorker.workerVersionUpdated）で古い SW の stopping→starting から見分ける。起こし直しが無い回と、
    // installed の直後に起こし直され sw.js の skipWaiting の呼び直し（約1秒後）が古い SW を止めさせる回は通常の期限
    // （ACTIVATE_DEADLINE_MS）、呼び直しと前後しうる時機の起こし直し（止めかけ当たり）は ACTIVATE_DEADLINE_STALL_MS で確かめる。
    // どちらの回も、終わったあと開き直すと今の版にそろい、データが残る
    if (oldVersions.length) {
        const newest = oldVersions[0];
        test(`UPD-OLD-${newest.label}-reload-at-installed: 古い版（${newest.label}）の画面が、新しい SW の installed の瞬間に読み直しても、新しい SW が期限内に有効になる（3回）`, async () => {
            for (let round = 0; round < 3; round++) {
                const { profile, browser } = await installVersion(newest);
                await browser.close();
                browsers.pop();
                srv.state.root = current.dir;
                const page = await openPage(await launch(profile));
                await gotoApp(page);
                await expectLoadedFrom(page, newest.dir);
                const watch = await watchOldSwRestart(page);
                // 古い版のコードが案内を出して押されたのと同じ時点で読み直す
                const reloaded = page.waitForNavigation({ waitUntil: 'load', timeout: 30000 });
                await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => {
                    const watch = (w) => w.addEventListener('statechange', () => {
                        if (w.state !== 'installed') return;
                        sessionStorage.setItem('e2e-installed-at', String(Date.now()));
                        location.reload();
                    });
                    if (r.installing) watch(r.installing);
                    else r.addEventListener('updatefound', () => watch(r.installing));
                    r.update().catch(() => {});
                }));
                await reloaded;
                const installedAt = Number(await page.evaluate(() => sessionStorage.getItem('e2e-installed-at')));
                expect(installedAt).toBeGreaterThan(0);
                await page.waitForFunction(() => navigator.serviceWorker.getRegistration()
                    .then(r => !!r && !r.installing && !r.waiting && !!r.active && r.active.state === 'activated'),
                { timeout: ACTIVATE_DEADLINE_STALL_MS + 15000, polling: 100 });
                const elapsed = Date.now() - installedAt;
                // 起こし直しが skipWaiting の呼び直し（installed の SKIP_WAITING_RETRY_MS 後）より十分前なら、呼び直しが古い SW を
                // 止めさせ、約2秒で有効になる（2026-12-08 に CDP の記録で確かめた。呼び直しの効き目をここで確かめ続ける）。
                // 呼び直しと前後しうる時機の起こし直しだけを、Chrome 158 の止めかけ当たりとして長い期限で確かめる
                const stall = watch.oldRestarted && watch.restartAfterInstalledMs >= RETRY_RESCUE_BEFORE_MS;
                const deadline = stall ? ACTIVATE_DEADLINE_STALL_MS : ACTIVATE_DEADLINE_MS;
                const restartNote = watch.oldRestarted ? `あり（installed の ${watch.restartAfterInstalledMs}ms 後${stall ? '・止めかけ当たり' : '・呼び直しで止まる時機'}）` : 'なし';
                console.log(`[UPD] ${newest.label} reload-at-installed ${round}: 古い SW の起こし直し${restartNote}・installed から有効まで ${elapsed}ms（期限 ${deadline}ms）`
                    + (elapsed < ACTIVATE_DEADLINE_MS ? '' : '\n  ' + watch.trace.join('\n  ')));
                expect(elapsed).toBeLessThan(deadline);
                await watch.detach();
                // 開き直すと、全ファイルが今の版にそろい、データが残る
                await gotoApp(page);
                await expectSettledOn(page, current.dir);
                await browsers.pop().close();
            }
        }, 3 * (ACTIVATE_DEADLINE_STALL_MS + 60000));
    }

    // 上の試験は installed の瞬間に読み直すが、止めかけ当たり（古い SW が stopping の瞬間の読み直し）になるかは時機しだいで、
    // 2026-12-08 までに6回流して、呼び直しの後の起こし直し（ACTIVATE_DEADLINE_STALL_MS で確かめる分岐）は一度も出なかった。
    // ここでは CDP（ServiceWorker.workerVersionUpdated）で古い SW が stopping になった瞬間に読み直して当たる時機をわざと作り、
    // 画面の CPU も絞る（全テストと同じく混んだ状態）。回ごとに2つの当て方を交互に試す。
    //   - 最初の stopping（installed の直後）だけに当てる: sw.js の skipWaiting の呼び直し（installed の約1秒後）が古い SW を
    //     止めさせ、数秒で有効になるはず（ACTIVATE_DEADLINE_MS で確かめる。呼び直しの効き目）
    //   - 呼び直しが起こす2回目の stopping にも当てる: 呼び直しの後の起こし直しで、もう救う手が無い。古い SW の待ち時間（約30秒）
    //     まで止まる（ACTIVATE_DEADLINE_STALL_MS で確かめる。Chrome 158 の制約の分岐）
    // 期限は reload-at-installed と同じく、起こし直しが installed から RETRY_RESCUE_BEFORE_MS 以降にあった回だけ長いほう。
    // どちらの回も、開き直すと今の版にそろい、データが残ること。当たり（起こし直し）が1回以上、長い期限の分岐も1回以上通ること
    if (oldVersions.length) {
        const newest = oldVersions[0];
        test(`UPD-OLD-${newest.label}-reload-at-stopping: 古い版（${newest.label}）の画面で、止めかけた古い SW に読み直しが当たって起こし直されても、新しい SW が期限内に有効になり、開き直すと今の版でデータが残る（CPU を絞って最大10回・当たり3回まで）`, async () => {
            const CPU_THROTTLE_RATE = 4;
            const MAX_ROUNDS = 10;
            const WANT_HITS = 3;
            const rounds = [];
            let hits = 0;
            let stalls = 0;
            for (let round = 0; round < MAX_ROUNDS && (hits < WANT_HITS || stalls === 0); round++) {
                // 偶数回は最初の stopping だけ、奇数回は呼び直しの後の stopping にも読み直しを当てる
                const reloadsWanted = round % 2 === 0 ? 1 : 2;
                const { profile, browser } = await installVersion(newest);
                await browser.close();
                browsers.pop();
                srv.state.root = current.dir;
                const page = await openPage(await launch(profile));
                // 開く前に見張りを付ける（開いた画面の更新の確かめで新しい SW が入り始める）
                const watch = await watchOldSwRestart(page, { reloadOnOldStopping: reloadsWanted });
                await watch.cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE_RATE });
                // 開く途中で読み直しが割り込むことがある（その回の読み込みは中断されてよい）
                await page.goto(srv.url, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
                // installed・activated の時刻は CDP の記録から取る（画面は読み直しの最中のことがあり、画面の中を読むと壊れる）
                const installedDeadline = Date.now() + 30000;
                while (!watch.installedAt && Date.now() < installedDeadline) await new Promise(r => setTimeout(r, 100));
                expect(watch.installedAt).toBeGreaterThan(0);
                const activatedDeadline = watch.installedAt + ACTIVATE_DEADLINE_STALL_MS + 5000;
                while (!watch.activatedAt && Date.now() < activatedDeadline) await new Promise(r => setTimeout(r, 100));
                const elapsed = watch.activatedAt ? watch.activatedAt - watch.installedAt : null;
                const stall = watch.restarts.some(ms => ms >= RETRY_RESCUE_BEFORE_MS);
                if (watch.oldRestarted) hits++;
                if (stall) stalls++;
                const deadline = stall ? ACTIVATE_DEADLINE_STALL_MS : ACTIVATE_DEADLINE_MS;
                const result = {
                    round: round + 1, reloadsWanted, stoppingsMs: watch.stoppings, reloadsMs: watch.reloads,
                    restartsMs: watch.restarts, activateMs: elapsed, deadline
                };
                rounds.push(result);
                console.log(`[UPD] ${newest.label} reload-at-stopping ${round + 1}回目（stopping ${reloadsWanted}回目まで読み直す）: `
                    + `古い SW の stopping は installed の [${watch.stoppings.join(', ')}]ms 後・読み直し [${watch.reloads.join(', ')}]ms 後`
                    + `・起こし直し [${watch.restarts.join(', ')}]ms 後${stall ? '（呼び直しの後・止めかけ当たり）' : ''}`
                    + `・installed から有効まで ${elapsed === null ? '期限切れ' : elapsed + 'ms'}（期限 ${deadline}ms）`
                    + (elapsed !== null && elapsed < ACTIVATE_DEADLINE_MS ? '' : '\n  ' + watch.trace.join('\n  ')));
                expect(elapsed).not.toBeNull();
                expect(elapsed).toBeLessThan(deadline);
                // CPU の絞りを戻し、開き直す。全ファイルが今の版にそろい、データが残る
                await watch.cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
                await watch.detach();
                await gotoApp(page);
                await expectSettledOn(page, current.dir);
                await browsers.pop().close();
            }
            console.log(`[UPD] ${newest.label} reload-at-stopping まとめ: ${JSON.stringify(rounds)}`);
            expect(hits).toBeGreaterThanOrEqual(1);
            expect(stalls).toBeGreaterThanOrEqual(1);
        }, 900000);
    }

    // ============================================================
    // 今の版 → 次の版（今の版に入っている更新の仕組みを確かめる）
    // ============================================================
    const next = () => ({ label: 'next', dir: nextDir });

    test('UPD-NEXT-reopen: 今の版の端末を開き直すと案内が出て、押すと次の版へそろって移る', async () => {
        const { profile, browser } = await installVersion(current);
        await browser.close();
        browsers.pop();
        srv.state.root = next().dir;
        const page = await openPage(await launch(profile));
        await gotoApp(page);
        await expectLoadedFrom(page, current.dir);
        await waitBanner(page);
        expect((await bannerState(page)).clickable).toBe(true);
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-notices-heavy: お知らせのトーストとエクスポートのお勧めが出ている、施術記録10,000件の端末でも、案内が隠れず押せて、期限内に1回で次の版へ移る', async () => {
        const { profile, browser } = await installVersion(current, { sample: true });
        await browser.close();
        browsers.pop();
        srv.state.root = next().dir;
        // 実際の端末と同じく、お知らせ（まだ読んでいない）とエクスポートのお勧めを止めずに開く
        const page = await openPage(await launch(profile), { notices: true });
        await gotoApp(page);
        await expectLoadedFrom(page, current.dir);
        await waitNoticeToast(page);
        await waitBanner(page);
        // お知らせのトーストが案内の「今すぐ更新」に重なると、押してもお知らせが開くだけで読み直さない（本番 2026-12-07）
        expect(await bannerState(page)).toEqual({ shown: true, clickable: true });
        const started = Date.now();
        await pressUpdate(page);
        console.log(`[UPD] notices-heavy: 押してから ${Date.now() - started}ms`);
        expect(Date.now() - started).toBeLessThan(UPDATE_DEADLINE_MS);
        // 押したのは案内で、お知らせのページは開いていない
        expect((await page.browser().pages()).map(p => new URL(p.url()).pathname)).not.toContain('/notify.html');
        await expectSettledOn(page, next().dir, { records: SAMPLE_RECORDS });
    });

    test('UPD-NEXT-check-scrolled: 設定の下で「更新を確認」を押すと、案内がヘッダーに隠れず押せて、1回で次の版へ移る', async () => {
        const { page } = await installVersion(current);
        srv.state.root = next().dir;
        expect(await pressCheck(page)).toMatch(/新しいバージョン/);
        // 「更新を確認」は設定の下のほうにあり、押したとき画面は下へ送られている
        expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await waitBanner(page);
        expect(await bannerState(page)).toEqual({ shown: true, clickable: true });
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-dismissed: 案内を閉じたあとに「更新を確認」を押しても「最新」とは言わず、案内を出し直して移れる', async () => {
        const { page } = await installVersion(current);
        srv.state.root = next().dir;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await waitBanner(page);
        // 次の版の SW が有効になり切ってから閉じる（このあと SW の出来事はもう起きない）
        await waitSingleCache(page, '-next');
        await page.click('#update-banner-close');
        expect((await bannerState(page)).shown).toBe(false);
        expect(await runningBuild(page)).toBe(buildTimeOf(current.dir));

        const status = await pressCheck(page);
        expect(status).not.toBe('最新バージョンです');
        await waitBanner(page);
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-first-session: 初めて開いた画面のまま裏で次の版が入っても、案内が出る', async () => {
        const { page } = await installVersion(current, { reload: false });
        srv.state.root = next().dir;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await waitSingleCache(page, '-next');
        await waitBanner(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-slow: 次の版の取り込み中に「今すぐ更新」を押しても、古い版へ読み直さず1回で次の版へ移る', async () => {
        const { page } = await installVersion(current);
        srv.state.root = next().dir;
        srv.state.slowMs = 1500;
        // 取り込み（install）を始めさせ、終わる前に押す
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(r => !!r.installing), { timeout: 30000, polling: 50 });
        // 取り込み中に案内が出ている状態（「更新を確認」が取り込み中に案内を出す）を作る
        await page.evaluate(() => { showUpdateBanner(); window.scrollTo(0, 0); });
        await pressUpdate(page);
        srv.state.slowMs = 0;
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-two-tabs: 2つのタブで開いていて片方で移ると、もう片方にも案内が出て、押すと移れる', async () => {
        const { browser, page } = await installVersion(current);
        const page2 = await openPage(browser);
        await gotoApp(page2);
        await expectLoadedFrom(page2, current.dir);

        srv.state.root = next().dir;
        await page2.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await waitBanner(page2);
        await page2.evaluate(() => window.scrollTo(0, 0));
        await pressUpdate(page2);
        await expectSettledOn(page2, next().dir);

        // 残ったタブは古い版のまま動いていて、案内が出ている
        await page.bringToFront();
        await waitBanner(page);
        expect(await runningBuild(page)).toBe(buildTimeOf(current.dir));
        await page.evaluate(() => window.scrollTo(0, 0));
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-tab-return: 別のタブから戻ると更新を確かめ、案内が出る', async () => {
        const { browser, page } = await installVersion(current);
        srv.state.root = next().dir;
        const other = await browser.newPage();
        await other.goto('about:blank');
        await other.bringToFront();
        await page.waitForFunction(() => document.visibilityState === 'hidden');
        await page.bringToFront();
        await page.waitForFunction(() => document.visibilityState === 'visible');
        await waitBanner(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });

    test('UPD-NEXT-offline: 今の版の端末をオフラインで開いても動き、確認は失敗と出て、つながれば移れる', async () => {
        const { profile, browser } = await installVersion(current);
        await browser.close();
        browsers.pop();
        srv.state.root = next().dir;
        srv.state.offline = true;
        const page = await openPage(await launch(profile));
        await gotoApp(page);
        await expectLoadedFrom(page, current.dir);
        expect(await customerNames(page)).toContain('残る太郎');
        expect(await pressCheck(page)).toBe('確認に失敗しました');
        expect((await bannerState(page)).shown).toBe(false);
        srv.state.offline = false;
        expect(await pressCheck(page)).toMatch(/新しいバージョン/);
        await waitBanner(page);
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });
    test('UPD-NEXT-install-fails-check: 次の版の取り込みに失敗したら、「更新を確認」は「最新」と言わず失敗と出す', async () => {
        const { page } = await installVersion(current);
        srv.state.root = brokenDir;
        expect(await pressCheck(page)).toBe('確認に失敗しました');
        expect((await bannerState(page)).shown).toBe(false);
        expect(await runningBuild(page)).toBe(buildTimeOf(current.dir));
        expect(page.errors).toEqual([]);
    });

    test('UPD-NEXT-install-fails-apply: 取り込み中に「今すぐ更新」を押して取り込みが失敗したら、読み直さず押し直せる', async () => {
        const { page } = await installVersion(current);
        srv.state.root = brokenDir;
        srv.state.slowMs = 1000;
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
        await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then(r => !!r.installing), { timeout: 30000, polling: 50 });
        await page.evaluate(() => { showUpdateBanner(); window.scrollTo(0, 0); });
        let navigated = false;
        page.once('framenavigated', () => { navigated = true; });
        await page.click('#update-banner-btn');
        await page.waitForFunction(() => document.getElementById('update-banner').textContent.includes('新しいバージョンを取り込めませんでした'), { timeout: 30000 });
        expect(navigated).toBe(false);
        expect(await page.$eval('#update-banner-btn', b => ({ disabled: b.disabled, text: b.textContent }))).toEqual({ disabled: false, text: '今すぐ更新' });
        expect(await runningBuild(page)).toBe(buildTimeOf(current.dir));

        // 配信が直れば、確認して移れる
        srv.state.slowMs = 0;
        srv.state.root = next().dir;
        expect(await pressCheck(page)).toMatch(/新しいバージョン/);
        await pressUpdate(page);
        await expectSettledOn(page, next().dir);
    });
});
