/* Pattanabhumi Biology — Production Service Worker (Upgrade 3)
 * Cache Strategy:
 *   - Strict Network-Only bypass: non-GET, cross-origin/API/media hosts
 *     (Supabase, Google APIs, YouTube, reCAPTCHA, Google Accounts), version.json, sw.js.
 *   - Cache-First with stale hash pruning: immutable content-hashed same-origin
 *     /css/*.min.css?v=..., /js/*.min.js?v=..., and /assets/* (icons, logos, favicons).
 *   - Network-First with cached shell & self-contained offline fallback: HTML navigations.
 * Compatible with clearStaleSiteCachesForNewVersion() & pbCheckDeploymentFreshness().
 */
const STATIC_CACHE = 'ppb-static-v1';

const NETWORK_ONLY_HOST_SUFFIXES = [
  'supabase.co',
  'googleapis.com',
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'recaptcha.net',
  'accounts.google.com'
];

const OFFLINE_HTML = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="UTF-8" />',
  '  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
  '  <meta name="theme-color" content="#065F46" />',
  '  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0B0B0D" />',
  '  <title>Offline — Pattanabhumi Biology</title>',
  '  <style>',
  '    :root {',
  '      color-scheme: light dark;',
  '      --bg: #F4F9F6;',
  '      --card: #FFFFFF;',
  '      --border: rgba(6, 95, 70, 0.16);',
  '      --text: #0F172A;',
  '      --muted: #475569;',
  '      --brand: #065F46;',
  '      --brand-hover: #047857;',
  '      --badge-bg: #ECFDF5;',
  '      --badge-text: #047857;',
  '      --shadow: 0 20px 44px rgba(6, 95, 70, 0.10);',
  '    }',
  '    @media (prefers-color-scheme: dark) {',
  '      :root {',
  '        --bg: #0B0B0D;',
  '        --card: #161618;',
  '        --border: rgba(255, 255, 255, 0.11);',
  '        --text: #F5F5F7;',
  '        --muted: #A1A1A6;',
  '        --brand: #10B981;',
  '        --brand-hover: #22C58B;',
  '        --badge-bg: rgba(48, 209, 88, 0.14);',
  '        --badge-text: #30D158;',
  '        --shadow: 0 28px 64px -12px rgba(0, 0, 0, 0.78), inset 0 1px 0 rgba(255, 255, 255, 0.08);',
  '      }',
  '    }',
  '    * { box-sizing: border-box; }',
  '    body {',
  '      margin: 0;',
  '      min-height: 100vh;',
  '      display: flex;',
  '      align-items: center;',
  '      justify-content: center;',
  '      padding: 24px;',
  '      background: var(--bg);',
  '      color: var(--text);',
  '      font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;',
  '      -webkit-font-smoothing: antialiased;',
  '    }',
  '    .card {',
  '      width: 100%;',
  '      max-width: 440px;',
  '      background: var(--card);',
  '      border: 1px solid var(--border);',
  '      border-radius: 20px;',
  '      padding: 32px 28px;',
  '      text-align: center;',
  '      box-shadow: var(--shadow);',
  '    }',
  '    .icon-well {',
  '      width: 56px;',
  '      height: 56px;',
  '      margin: 0 auto 18px;',
  '      border-radius: 16px;',
  '      background: var(--badge-bg);',
  '      color: var(--badge-text);',
  '      display: flex;',
  '      align-items: center;',
  '      justify-content: center;',
  '    }',
  '    .eyebrow {',
  '      display: inline-block;',
  '      padding: 4px 12px;',
  '      border-radius: 9999px;',
  '      background: var(--badge-bg);',
  '      color: var(--badge-text);',
  '      font-size: 0.75rem;',
  '      font-weight: 700;',
  '      letter-spacing: 0.04em;',
  '      text-transform: uppercase;',
  '      margin-bottom: 12px;',
  '    }',
  '    h1 {',
  '      margin: 0 0 10px;',
  '      font-size: 1.38rem;',
  '      line-height: 1.3;',
  '      letter-spacing: -0.01em;',
  '    }',
  '    p {',
  '      margin: 0 0 24px;',
  '      color: var(--muted);',
  '      font-size: 0.95rem;',
  '      line-height: 1.55;',
  '    }',
  '    .actions {',
  '      display: flex;',
  '      justify-content: center;',
  '    }',
  '    .btn {',
  '      display: inline-flex;',
  '      align-items: center;',
  '      justify-content: center;',
  '      gap: 8px;',
  '      min-height: 44px;',
  '      padding: 10px 24px;',
  '      border-radius: 9999px;',
  '      background: var(--brand);',
  '      color: #FFFFFF;',
  '      font-size: 0.94rem;',
  '      font-weight: 600;',
  '      text-decoration: none;',
  '      transition: background-color 150ms ease, transform 150ms ease;',
  '    }',
  '    .btn:hover { background: var(--brand-hover); }',
  '    .btn:active { transform: scale(0.98); }',
  '    .brand-foot {',
  '      margin-top: 22px;',
  '      font-size: 0.78rem;',
  '      color: var(--muted);',
  '    }',
  '  </style>',
  '</head>',
  '<body>',
  '  <main class="card" role="main">',
  '    <div class="icon-well" aria-hidden="true">',
  '      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">',
  '        <line x1="2" y1="2" x2="22" y2="22"></line>',
  '        <path d="M8.5 16.5a5 5 0 0 1 7 0"></path>',
  '        <path d="M2 8.82a15 15 0 0 1 4.17-2.65"></path>',
  '        <path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"></path>',
  '        <path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"></path>',
  '        <path d="M5 13a10 10 0 0 1 5.24-2.76"></path>',
  '        <line x1="12" y1="20" x2="12.01" y2="20"></line>',
  '      </svg>',
  '    </div>',
  '    <span class="eyebrow">Pattanabhumi Biology</span>',
  '    <h1>You Are Currently Offline</h1>',
  '    <p>An internet connection is required to load live courses, examinations, and announcements. Reconnect to your network and try again.</p>',
  '    <div class="actions">',
  '      <a class="btn" href="./">Try Again</a>',
  '    </div>',
  '    <div class="brand-foot">PPB Learning Portal</div>',
  '  </main>',
  '</body>',
  '</html>'
].join('\n');

function isNetworkOnlyHostOrOrigin(url) {
  var host = String(url.hostname || '').toLowerCase();
  for (var i = 0; i < NETWORK_ONLY_HOST_SUFFIXES.length; i++) {
    var suffix = NETWORK_ONLY_HOST_SUFFIXES[i];
    if (host === suffix || host.endsWith('.' + suffix)) {
      return true;
    }
  }
  if (
    (host === 'google.com' || host.endsWith('.google.com')) &&
    String(url.pathname || '').toLowerCase().indexOf('/recaptcha') === 0
  ) {
    return true;
  }
  if (url.origin !== self.location.origin) {
    return true;
  }
  return false;
}

function isVersionManifestOrWorker(url) {
  var p = String(url.pathname || '').toLowerCase();
  return (
    p === '/version.json' ||
    p.endsWith('/version.json') ||
    p === '/sw.js' ||
    p.endsWith('/sw.js')
  );
}

function isImmutableStaticAsset(url) {
  var p = String(url.pathname || '');
  var vParam = url.searchParams ? String(url.searchParams.get('v') || '').trim() : '';
  if (vParam && /\/css\/[^/]+\.min\.css$/i.test(p)) {
    return true;
  }
  if (vParam && /\/js\/[^/]+\.min\.js$/i.test(p)) {
    return true;
  }
  if (/\/assets\/.+$/i.test(p)) {
    return true;
  }
  if (/\/favicon\.ico$/i.test(p)) {
    return true;
  }
  return false;
}

function getNavigationShellKey() {
  try {
    var scope = self.registration && self.registration.scope ? self.registration.scope : self.location.href;
    return new URL('./', scope).href;
  } catch (_eScope) {
    return './';
  }
}

function pruneOlderCachedVersions(cache, currentUrl) {
  return cache
    .keys()
    .then(function (requests) {
      var deletions = [];
      for (var i = 0; i < requests.length; i++) {
        var req = requests[i];
        try {
          var reqUrl = new URL(req.url);
          if (
            reqUrl.origin === currentUrl.origin &&
            reqUrl.pathname === currentUrl.pathname &&
            reqUrl.search !== currentUrl.search
          ) {
            deletions.push(cache.delete(req));
          }
        } catch (_eUrl) {}
      }
      return deletions.length > 0 ? Promise.all(deletions) : Promise.resolve();
    })
    .catch(function () {});
}

function createOfflineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 200,
    statusText: 'OK',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function handleCacheFirstStatic(event, url) {
  if (typeof caches === 'undefined' || !caches) {
    return fetch(event.request);
  }
  return caches.open(STATIC_CACHE).then(function (cache) {
    return cache.match(event.request).then(function (cached) {
      if (cached) {
        return cached;
      }
      return fetch(event.request).then(function (networkRes) {
        if (networkRes && networkRes.ok && (networkRes.type === 'basic' || networkRes.type === 'default')) {
          var copy = networkRes.clone();
          var writeAndPrune = cache
            .put(event.request, copy)
            .then(function () {
              return pruneOlderCachedVersions(cache, url);
            })
            .catch(function () {});
          if (typeof event.waitUntil === 'function') {
            event.waitUntil(writeAndPrune);
          }
        }
        return networkRes;
      });
    });
  });
}

function handleNavigationNetworkFirst(event) {
  var shellKey = getNavigationShellKey();
  return fetch(event.request)
    .then(function (networkRes) {
      if (networkRes && networkRes.ok && typeof caches !== 'undefined' && caches) {
        var contentType = String(networkRes.headers.get('content-type') || '').toLowerCase();
        if (!contentType || contentType.indexOf('text/html') !== -1) {
          var copy = networkRes.clone();
          var updateShell = caches
            .open(STATIC_CACHE)
            .then(function (cache) {
              return cache.put(shellKey, copy);
            })
            .catch(function () {});
          if (typeof event.waitUntil === 'function') {
            event.waitUntil(updateShell);
          }
        }
      }
      return networkRes;
    })
    .catch(function () {
      if (typeof caches === 'undefined' || !caches) {
        return createOfflineResponse();
      }
      return caches
        .open(STATIC_CACHE)
        .then(function (cache) {
          return cache.match(event.request).then(function (directMatch) {
            if (directMatch) return directMatch;
            return cache.match(shellKey);
          });
        })
        .then(function (cachedShell) {
          return cachedShell || createOfflineResponse();
        })
        .catch(function () {
          return createOfflineResponse();
        });
    });
}

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    (typeof caches !== 'undefined' && caches && typeof caches.keys === 'function'
      ? caches
          .keys()
          .then(function (keys) {
            var stale = keys.filter(function (k) {
              return k !== STATIC_CACHE;
            });
            return Promise.all(
              stale.map(function (k) {
                return caches.delete(k);
              })
            );
          })
          .catch(function () {})
      : Promise.resolve()
    ).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event && event.request;
  if (!req || req.method !== 'GET') {
    return;
  }

  var url;
  try {
    url = new URL(req.url);
  } catch (_eParse) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return;
  }

  // Strict Network-Only bypass: cross-origin hosts, APIs, media, version.json, sw.js
  if (isNetworkOnlyHostOrOrigin(url) || isVersionManifestOrWorker(url)) {
    return;
  }

  // Network-First with offline fallback for HTML navigations
  if (req.mode === 'navigate') {
    event.respondWith(handleNavigationNetworkFirst(event));
    return;
  }

  // Cache-First with stale hash pruning for immutable versioned static assets & /assets/*
  if (isImmutableStaticAsset(url)) {
    event.respondWith(handleCacheFirstStatic(event, url));
  }
});
