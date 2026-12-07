'use strict';
/**
 * 配信するファイルを変えたのに Service Worker の版（sw.js の CACHE_NAME）を上げ忘れていないかを見る。
 *
 *   node tools/check_sw_version.js hash    # 今の配信ファイルの中身から作る版の印（12桁）を出す
 *   node tools/check_sw_version.js check   # 版が印と合わなければ失敗（scripts/test.sh の最初の段が呼ぶ）
 *
 * なぜ要るか: sw.js は全ファイルをキャッシュから先に返す。sw.js が1バイトも変わらないまま配信を変えると、
 * すでに入れた端末は古い版を出し続け、更新の案内も出ない。版の更新を手で走らせる手順だけに頼ると、
 * 上げ忘れた push がそのまま端末へ届かなくなる（pado で数か月届かなかった修正があった）。
 *
 * 印は、配信ファイルの中身から作る。中身が変われば必ず変わり、変わらなければ同じになる。
 * 印に入れないもの:
 *   - テスト（*.test.js。配信しない）
 *   - version.js（版そのものを書くファイル）
 *   - sw.js の CACHE_NAME の行（印を書く場所）
 *   - sw.js の NETWORK_ONLY_PATHS（お知らせ・サンプル。Service Worker を通さず毎回ネットワークから読むので、
 *     変えても端末へ届く。版を上げると更新の案内が出てしまう）
 * scripts/generate_version.sh がこの印を sw.js の CACHE_NAME と version.js の cacheName に書く。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const APP_DIR = process.env.SMRM_APP_DIR || path.join(__dirname, '..', 'local_app');
const CACHE_NAME_RE = /const CACHE_NAME = '([^']*)'/;
const NETWORK_ONLY_RE = /const NETWORK_ONLY_PATHS = new Set\(\[([^\]]*)\]\)/;
const VERSION_CACHE_NAME_RE = /cacheName: "([^"]*)"/;

/** sw.js が Service Worker を通さないと決めているパス（'/notify.html' → 'notify.html'） */
function networkOnlyFiles(swSource) {
    const m = swSource.match(NETWORK_ONLY_RE);
    if (!m) throw new Error('sw.js に NETWORK_ONLY_PATHS（new Set([...])）が見つかりません');
    return new Set([...m[1].matchAll(/'\/([^']+)'/g)].map(x => x[1]));
}

/** git が無視していて配信されないディレクトリ。ここに写しを書き出したまま版を作っても、印が変わらないようにする */
const NOT_SERVED_DIRS = new Set(['test-results', 'coverage', 'node_modules']);

function listFiles(dir, base = dir) {
    const out = [];
    for (const name of fs.readdirSync(dir).sort()) {
        // git が無視する書き出し先（テストの写し・到達率など）は配信されないので、印に入れない（.vercelignore は印に入れる）
        if (NOT_SERVED_DIRS.has(name)) continue;
        const full = path.join(dir, name);
        const rel = path.relative(base, full).split(path.sep).join('/');
        if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base));
        else out.push(rel);
    }
    return out;
}

/**
 * 印に入れる配信ファイル（dir からの相対パス、並びは一定）
 * @param {string} [dir]
 * @returns {string[]}
 */
function servedFiles(dir = APP_DIR) {
    const networkOnly = networkOnlyFiles(fs.readFileSync(path.join(dir, 'sw.js'), 'utf-8'));
    return listFiles(dir).filter(rel =>
        !/\.test\.js$/.test(rel) && rel !== 'version.js' && !networkOnly.has(rel));
}

/**
 * @param {string} [dir]
 * @returns {string} 配信ファイルの中身の印（12桁）
 */
function contentHash(dir = APP_DIR) {
    const h = crypto.createHash('sha256');
    for (const rel of servedFiles(dir)) {
        let body = fs.readFileSync(path.join(dir, rel));
        if (rel === 'sw.js') body = Buffer.from(body.toString('utf-8').replace(CACHE_NAME_RE, "const CACHE_NAME = ''"));
        h.update(rel).update('\0').update(body).update('\0');
    }
    return h.digest('hex').slice(0, 12);
}

/**
 * @param {string} [dir]
 * @returns {{ ok: boolean, message: string }}
 */
function check(dir = APP_DIR) {
    const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf-8');
    const m = sw.match(CACHE_NAME_RE);
    if (!m) return { ok: false, message: 'sw.js に CACHE_NAME がありません' };
    const hash = contentHash(dir);
    const fix = 'bash scripts/generate_version.sh を実行して、version.js・sw.js も一緒にコミットしてください';
    if (!m[1].endsWith(`-${hash}`)) {
        return {
            ok: false,
            message: `配信ファイルが変わったのに Service Worker の版が上がっていません（CACHE_NAME '${m[1]}'、中身の印 ${hash}）。${fix}`
        };
    }
    // 画面は version.js の cacheName と有効な SW の CACHE_NAME を比べて更新の案内を出す。食い違うと案内が出続ける
    const v = fs.readFileSync(path.join(dir, 'version.js'), 'utf-8').match(VERSION_CACHE_NAME_RE);
    if (!v || v[1] !== m[1]) {
        return {
            ok: false,
            message: `version.js の cacheName（${v ? v[1] : 'なし'}）が sw.js の CACHE_NAME（${m[1]}）と違います。${fix}`
        };
    }
    return { ok: true, message: `Service Worker の版は配信ファイルの中身と一致しています（${m[1]}）` };
}

module.exports = { contentHash, check, servedFiles, networkOnlyFiles };

if (require.main === module) {
    const cmd = process.argv[2];
    const dir = process.argv[3] || APP_DIR;
    try {
        if (cmd === 'hash') {
            console.log(contentHash(dir));
        } else if (cmd === 'check') {
            const r = check(dir);
            (r.ok ? console.log : console.error)(r.message);
            process.exit(r.ok ? 0 : 1);
        } else {
            console.error('使い方: node tools/check_sw_version.js hash|check [local_app のディレクトリ]');
            process.exit(2);
        }
    } catch (e) {
        console.error(e.message);
        process.exit(1);
    }
}
