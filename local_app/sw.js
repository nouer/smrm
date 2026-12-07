/**
 * sw.js - シンプルカルテ管理 (smrm) Service Worker
 * アセットキャッシュによる完全オフライン対応
 */

const CACHE_NAME = 'smrm-v1.0.0-f08fde8ce973';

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

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then((cache) => cache.addAll(PRECACHE_ASSETS))
            .then(() => self.skipWaiting())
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
