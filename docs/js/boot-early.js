/**
 * docs/js/boot-early.js — Synchronous Strict-CSP Boot Helper (Pattanabhumi Biology LMS)
 * Hand-maintained (minified to docs/js/boot-early.min.js by tools/minify-assets.mjs).
 *
 * Responsibilities (zero inline scripts or on* HTML handlers required):
 *   0. Zero-FOUC theme boot (reads pb_theme_preference_v1, sets data-theme & theme-color).
 *   1. Instant unauthenticated landing reveal (zero loading-spinner flash on /#/landing).
 *   2. Async CSS activation for <link media="print" data-pb-async-css="1">.
 *   3. Capture-phase image fallback for <img data-pb-fallback-show="<fallbackId>">.
 *   4. Delegated submit prevention for <form data-pb-prevent-submit="1">.
 */
(function () {
  'use strict';

  // 0. Zero-FOUC synchronous pre-paint color theme boot
  try {
    var themeKey = 'pb_theme_preference_v1';
    var rawPref = '';
    try {
      if (window.localStorage) {
        rawPref = String(window.localStorage.getItem(themeKey) || '').trim().toLowerCase();
      }
    } catch (_eThemeLs) {
      rawPref = '';
    }
    var pref = (rawPref === 'light' || rawPref === 'dark' || rawPref === 'system') ? rawPref : 'system';
    var resolved = pref;
    if (pref === 'system') {
      resolved = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    var rootEl = document.documentElement;
    if (rootEl) {
      rootEl.setAttribute('data-theme', resolved);
      rootEl.setAttribute('data-theme-preference', pref);
      rootEl.style.colorScheme = resolved;
    }
    var themeColor = resolved === 'dark' ? '#0B1A14' : '#065F46';
    var metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', themeColor);
    }
  } catch (_eBootTheme) {}

  // 1. Instant unauthenticated landing reveal + legacy session key migration (Med #29)
  try {
    var canonicalKey = 'pb_lms_session_token_v1';
    var legacyKeys = ['pb_portal_session_token_v1', 'pb_session_token_v1'];
    var hexRe = /^[0-9a-f]{64}$/i;
    var hasTok = false;
    var stores = [];
    try { if (window.sessionStorage) stores.push(window.sessionStorage); } catch (_eS1) {}
    try { if (window.localStorage) stores.push(window.localStorage); } catch (_eS2) {}
    for (var si = 0; si < stores.length; si++) {
      var st = stores[si];
      try {
        var curVal = String(st.getItem(canonicalKey) || '').trim();
        if (hexRe.test(curVal)) {
          hasTok = true;
          continue;
        }
        for (var li = 0; li < legacyKeys.length; li++) {
          var legVal = String(st.getItem(legacyKeys[li]) || '').trim();
          if (hexRe.test(legVal)) {
            st.setItem(canonicalKey, legVal);
            st.removeItem(legacyKeys[li]);
            hasTok = true;
            break;
          } else if (legVal) {
            st.removeItem(legacyKeys[li]);
          }
        }
      } catch (_eSt) {}
    }
    var loadEl = document.getElementById('view-loading');
    var landEl = document.getElementById('view-landing');
    if (!hasTok && loadEl && landEl) {
      loadEl.classList.add('hidden');
      loadEl.hidden = true;
      loadEl.setAttribute('aria-hidden', 'true');
      loadEl.setAttribute('aria-busy', 'false');
      landEl.classList.remove('hidden');
      landEl.hidden = false;
      landEl.removeAttribute('aria-hidden');
    } else if (hasTok && landEl) {
      landEl.classList.add('hidden');
      landEl.hidden = true;
      landEl.setAttribute('aria-hidden', 'true');
    }
  } catch (_eBootView) {}

  // 2. Activate async stylesheets (replaces inline onload="this.media='all'")
  function activateAsyncCss(forceAll) {
    try {
      var links = document.querySelectorAll('link[data-pb-async-css="1"]');
      for (var i = 0; i < links.length; i++) {
        (function (lnk) {
          if (!lnk || lnk.media === 'all') return;
          var hasSheet = false;
          try {
            hasSheet = Boolean(lnk.sheet);
          } catch (_eSheet) {
            hasSheet = false;
          }
          if (forceAll || hasSheet) {
            lnk.media = 'all';
            return;
          }
          if (!lnk.dataset || lnk.dataset.pbAsyncBound !== '1') {
            if (lnk.dataset) lnk.dataset.pbAsyncBound = '1';
            lnk.addEventListener('load', function () {
              lnk.media = 'all';
            }, { once: true });
          }
        })(links[i]);
      }
    } catch (_eCss) {}
  }
  activateAsyncCss(false);
  document.addEventListener('DOMContentLoaded', function () {
    activateAsyncCss(false);
  }, { once: true });
  window.addEventListener('load', function () {
    activateAsyncCss(true);
  }, { once: true });

  // 3. Logo / image error fallback handler (replaces inline onerror="...")
  function applyImgFallback(img) {
    if (!img || img.tagName !== 'IMG') return;
    var fallbackId = img.getAttribute('data-pb-fallback-show');
    if (!fallbackId) return;
    img.classList.add('hidden');
    var fb = document.getElementById(fallbackId);
    if (fb) fb.classList.remove('hidden');
  }

  document.addEventListener('error', function (e) {
    var img = e && e.target;
    if (img && img.tagName === 'IMG' && img.getAttribute('data-pb-fallback-show')) {
      applyImgFallback(img);
    }
  }, true);

  function scanFailedFallbackImages() {
    try {
      var imgs = document.querySelectorAll('img[data-pb-fallback-show]');
      for (var i = 0; i < imgs.length; i++) {
        var img = imgs[i];
        if (img && img.getAttribute('src') && img.complete && img.naturalWidth === 0) {
          applyImgFallback(img);
        }
      }
    } catch (_eImg) {}
  }
  scanFailedFallbackImages();
  document.addEventListener('DOMContentLoaded', scanFailedFallbackImages, { once: true });

  // 4. Delegated form submit guard (replaces inline onsubmit="return false;")
  document.addEventListener('submit', function (e) {
    var form = e && e.target;
    if (form && typeof form.matches === 'function' && form.matches('form[data-pb-prevent-submit="1"]')) {
      e.preventDefault();
    }
  });
})();
