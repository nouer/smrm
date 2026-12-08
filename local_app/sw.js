/**
 * sw.js - シンプルカルテ管理 (smrm) Service Worker
 * アセットキャッシュによる完全オフライン対応
 */

const CACHE_NAME = 'smrm-v1.0.0-64a11f2a3afa';

const PRECACHE_ASSETS = [
    '/',
    '/index.html',
    '/style.css',
    '/script.js',
    '/smrm.calc.js',
    '/version.js',
    '/manifest.json',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png',
    '/icons/apple-touch-icon.png',
    '/icons/favicon-32.png',
    '/icons/favicon-16.png'
];

// キャッシュに入れないもの。お知らせは毎回ネットワークから読む。サンプル（約10MB）は1回きりの取得
const NETWORK_ONLY_PATHS = new Set(['/notify.html', '/notify.css', '/sample_data.json']);
const STATIC_ASSET_RE = /\.(?:html|js|css|png|jpe?g|gif|webp|svg|ico|json|webmanifest|woff2?)$/i;

/** キャッシュしてよいのは、同一オリジンで、クエリの無い precache の一覧か静的資産だけ */
function isCacheable(url) {
    if (url.origin !== self.location.origin) return false;
    if (url.search) return false;
    if (NETWORK_ONLY_PATHS.has(url.pathname)) return false;
    return PRECACHE_ASSETS.includes(url.pathname) || STATIC_ASSET_RE.test(url.pathname);
}

/**
 * installed の後で skipWaiting を呼び直すまでの時間。
 * Chrome は、古い Service Worker を止めてから新しいほうを有効にする。止めかけた古い SW が、画面の読み直しで
 * 起こし直されると、古い SW の待ち時間（約30秒）が過ぎるまで新しい SW を有効にしなかった。
 * これまでの版の画面は、案内が出た瞬間に押すと、新しい SW が有効になるのを待たずに読み直す（古いコードは直せない）。
 * installed の後で呼び直すと、Chrome は有効にできるかを確かめ直し、古い SW をすぐ止めさせる。
 * ただし効くかは時機しだいである。古い SW が呼び直しより前に起こし直されていれば止めさせられる（installed の直後の読み直しで、
 * 約2秒で有効になる）。呼び直しと前後して起こし直されると効かないことがあり、Chrome 158 の不具合（止めかけ当たり）として
 * 約30秒止まる。アプリ側では直せないが、約30秒で新しい SW が有効になり、データは消えない。害は無いので残す（docs/detailed_design.md 8.2）
 */
const SKIP_WAITING_RETRY_MS = 1000;

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
            .then(() => {
                // install の中の skipWaiting は、まだ installed になる前なので確かめ直しのきっかけにならない
                setTimeout(() => self.skipWaiting(), SKIP_WAITING_RETRY_MS);
            })
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(
                keys.filter((key) => key !== CACHE_NAME)
                    .map((key) => caches.delete(key))
            ))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
    }
    // 画面が自分の版（version.js の cacheName）と比べて、古い版のまま動いていないかを知るため
    if (event.data && event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
        event.ports[0].postMessage({ version: CACHE_NAME });
    }
});

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') {
        return;
    }
    const url = new URL(event.request.url);
    // 他オリジン・キャッシュしないものは Service Worker を通さずブラウザに任せる（ネットワーク）
    if (url.origin !== self.location.origin || NETWORK_ONLY_PATHS.has(url.pathname)) {
        return;
    }

    const isNavigation = event.request.mode === 'navigate';
    event.respondWith(
        caches.match(event.request, { ignoreSearch: isNavigation })
            .then((cached) => {
                if (cached) {
                    return cached;
                }
                return fetch(event.request).then((response) => {
                    if (!response || response.status !== 200 || response.type !== 'basic' || !isCacheable(url)) {
                        return response;
                    }
                    const responseClone = response.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(event.request, responseClone);
                    });
                    return response;
                });
            })
            .catch(() => {
                if (event.request.destination === 'document') {
                    return caches.match('/index.html');
                }
                return Response.error();
            })
    );
});
