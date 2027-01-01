/**
 * config.js — Frontend Deployment Configuration (GitHub Pages: docs/js/config.js)
 *
 * Security note:
 *   - User credentials (`users` & `sessions`) and private server secrets
 *     (`private_server_secrets`) are locked behind RLS and never exposed to browsers.
 *   - All 31 portal tables enforce strict session-token RLS (`x-pb-session`), and
 *     exam answer keys are masked inside PostgreSQL during active student attempts.
 *   - Google Drive OAuth access tokens are minted exclusively via the session-verified
 *     `mint-drive-token` Supabase Edge Function (no GAS secret in client code).
 */
window.PB_CONFIG = {
  /**
   * 1. SUPABASE_URL
   */
  SUPABASE_URL: 'https://uqkbbevzwpbronolqizv.supabase.co',

  /**
   * 2. SUPABASE_ANON_KEY
   */
  SUPABASE_ANON_KEY: 'sb_publishable_R8Ths6aIYSEwk-qFvTm03w_F7WmJfLI',

  /**
   * 3. DRIVE_TOKEN_EDGE_FUNCTION
   * Session-verified Supabase Edge Function slug that mints short-lived Google Drive
   * OAuth tokens using server-side secrets stored in Supabase.
   */
  DRIVE_TOKEN_EDGE_FUNCTION: 'mint-drive-token',

  /**
   * 4. GOOGLE_DRIVE_FOLDER_ID
   * Destination Google Drive folder ID for uploaded images, PDFs, and receipts.
   */
  GOOGLE_DRIVE_FOLDER_ID: '1vtFBqT_vHTBTscK8KQXNZmCU_tf31PZ6',

  /**
   * Client-side HTML5 Canvas image compression settings (before Drive upload).
   */
  IMAGE_MAX_WIDTH: 1280,
  IMAGE_QUALITY: 0.8,

  /**
   * When true, newly uploaded Drive files receive `anyone` (reader) permission so
   * direct `googleusercontent.com` image URLs render immediately without an OAuth
   * header per <img> tag.
   */
  DRIVE_SET_ANYONE_READER: false,

  /**
   * Request timeout (ms) for token/Drive/Supabase HTTP operations.
   */
  REQUEST_TIMEOUT_MS: 120000
};

/**
 * PBModuleLoader — Cached on-demand lazy loader for heavy non-landing modules
 * (`supabase-exams.min.js`, `exam-pdf-export.min.js`, `cma-exam-module.min.js`, `tuition-invoice.min.js`, `exam-analytics-studio.min.js`, `admin-media-croppers.min.js`, `admin-rich-editors.min.js`, `admin-tools-extra.min.js`, `qrcode.js`).
 */
(function (global) {
  var inFlightScripts = Object.create(null);
  var parsedManifestDone = false;

  function hydrateLazyManifest() {
    if (parsedManifestDone && global && global.PB_LAZY_ASSETS && typeof global.PB_LAZY_ASSETS === 'object') {
      return global.PB_LAZY_ASSETS;
    }
    if (typeof document !== 'undefined') {
      try {
        var el = document.getElementById('pb-lazy-assets-manifest');
        if (el && el.textContent) {
          var parsed = JSON.parse(el.textContent);
          if (parsed && typeof parsed === 'object') {
            global.PB_LAZY_ASSETS = parsed;
            parsedManifestDone = true;
            return parsed;
          }
        }
      } catch (_eManifest) {}
    }
    return (global && global.PB_LAZY_ASSETS && typeof global.PB_LAZY_ASSETS === 'object') ? global.PB_LAZY_ASSETS : {};
  }

  hydrateLazyManifest();

  function getLazyUrls() {
    var cfg = hydrateLazyManifest() || {};
    return {
      pdfExport: cfg.pdfExport || 'js/exam-pdf-export.min.js',
      cmaModule: cfg.cmaModule || 'js/cma-exam-module.min.js',
      tuitionInvoice: cfg.tuitionInvoice || 'js/tuition-invoice.min.js',
      examAnalyticsJs: cfg.examAnalyticsJs || 'js/exam-analytics-studio.min.js',
      examAnalyticsCss: cfg.examAnalyticsCss || 'css/pb_exam_analytics.min.css',
      supabaseExamsJs: cfg.supabaseExamsJs || 'js/supabase-exams.min.js',
      adminMediaCroppers: cfg.adminMediaCroppers || 'js/admin-media-croppers.min.js',
      adminRichEditors: cfg.adminRichEditors || 'js/admin-rich-editors.min.js',
      adminToolsExtra: cfg.adminToolsExtra || 'js/admin-tools-extra.min.js',
      qrCode: cfg.qrCode || 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js',
      qrCodeIntegrity: cfg.qrCodeIntegrity || 'sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k'
    };
  }

  var inFlightStyles = Object.create(null);
  function loadStyleOnce(url) {
    if (!url) return Promise.resolve();
    if (inFlightStyles[url]) return inFlightStyles[url];
    var existing = document.querySelector('link[rel="stylesheet"][data-pb-lazy-css="' + url + '"]');
    if (existing) return Promise.resolve();
    inFlightStyles[url] = new Promise(function (resolve) {
      var linkEl = document.createElement('link');
      linkEl.rel = 'stylesheet';
      linkEl.href = url;
      linkEl.setAttribute('data-pb-lazy-css', url);
      linkEl.onload = function () { resolve(); };
      linkEl.onerror = function () { resolve(); };
      (document.head || document.documentElement).appendChild(linkEl);
    });
    return inFlightStyles[url];
  }

  function loadScriptOnce(url, checkFn, opt_integrity) {
    if (typeof checkFn === 'function') {
      try {
        if (checkFn()) return Promise.resolve();
      } catch (_eChk) {}
    }
    if (!url) {
      return Promise.reject(new Error('Missing script URL for module loader.'));
    }
    if (inFlightScripts[url]) {
      return inFlightScripts[url];
    }
    inFlightScripts[url] = new Promise(function (resolve, reject) {
      var scriptEl = document.createElement('script');
      scriptEl.src = url;
      scriptEl.async = true;
      if (opt_integrity) {
        scriptEl.integrity = String(opt_integrity);
        scriptEl.crossOrigin = 'anonymous';
      }
      scriptEl.onload = function () {
        resolve();
      };
      scriptEl.onerror = function () {
        if (scriptEl.parentNode) {
          scriptEl.parentNode.removeChild(scriptEl);
        }
        delete inFlightScripts[url];
        reject(new Error('Failed to load module script: ' + url));
      };
      (document.head || document.documentElement).appendChild(scriptEl);
    });
    return inFlightScripts[url];
  }

  function ensureQrCode() {
    if (typeof global.qrcode === 'function') return Promise.resolve();
    var urls = getLazyUrls();
    return loadScriptOnce(urls.qrCode, function () {
      return typeof global.qrcode === 'function';
    }, urls.qrCodeIntegrity);
  }

  function ensurePdfExport() {
    var urls = getLazyUrls();
    return ensureQrCode().then(function () {
      return loadScriptOnce(urls.pdfExport, function () {
        return Boolean(global.PBExamPdfExport);
      });
    });
  }

  function ensureCmaModule() {
    var urls = getLazyUrls();
    return Promise.all([
      ensurePdfExport(),
      loadScriptOnce(urls.cmaModule, function () {
        return Boolean(global.CMAExamModule);
      })
    ]);
  }

  function ensureTuitionInvoice() {
    var urls = getLazyUrls();
    return ensureQrCode().then(function () {
      return loadScriptOnce(urls.tuitionInvoice, function () {
        return Boolean(global.PBTuitionInvoice);
      });
    });
  }

  function ensureExamAnalytics() {
    var urls = getLazyUrls();
    return Promise.all([
      loadStyleOnce(urls.examAnalyticsCss),
      loadScriptOnce(urls.examAnalyticsJs, function () {
        return Boolean(
          global.PBExamAnalyticsStudio &&
          typeof global.PBExamAnalyticsStudio.mountStandaloneStudentGrowth === 'function'
        );
      })
    ]);
  }

  function ensureSupabaseExams() {
    if (global.PBSupabaseExams && typeof global.PBSupabaseExams.dispatch === 'function') {
      return Promise.resolve();
    }
    var urls = getLazyUrls();
    return loadScriptOnce(urls.supabaseExamsJs, function () {
      return Boolean(global.PBSupabaseExams && typeof global.PBSupabaseExams.dispatch === 'function');
    });
  }

  function ensureAdminMediaCroppers() {
    if (
      global.PBAdminMediaCroppers &&
      global.PBAdminMediaCroppers.PBImageCropperModal &&
      global.PBAdminMediaCroppers.PBCourseBannerCropper
    ) {
      return Promise.resolve(global.PBAdminMediaCroppers);
    }
    var urls = getLazyUrls();
    return loadScriptOnce(urls.adminMediaCroppers, function () {
      return Boolean(
        global.PBAdminMediaCroppers &&
        global.PBAdminMediaCroppers.PBImageCropperModal &&
        global.PBAdminMediaCroppers.PBCourseBannerCropper
      );
    }).then(function () {
      return global.PBAdminMediaCroppers || null;
    });
  }

  function ensureAdminRichEditors() {
    if (
      global.PBAdminRichEditors &&
      global.PBAdminRichEditors.PBSpreadsheetTableImporter &&
      global.PBAdminRichEditors.PBWordRichEditor
    ) {
      return Promise.resolve(global.PBAdminRichEditors);
    }
    var urls = getLazyUrls();
    return loadScriptOnce(urls.adminRichEditors, function () {
      return Boolean(
        global.PBAdminRichEditors &&
        global.PBAdminRichEditors.PBSpreadsheetTableImporter &&
        global.PBAdminRichEditors.PBWordRichEditor
      );
    }).then(function () {
      return global.PBAdminRichEditors || null;
    });
  }

  function ensureAdminToolsExtra() {
    if (
      global.PBAdminToolsExtra &&
      global.PBAdminToolsExtra.PBAdminConfigAdvisor &&
      global.PBAdminToolsExtra.PBAdminPreviewBugCapture
    ) {
      return Promise.resolve(global.PBAdminToolsExtra);
    }
    var urls = getLazyUrls();
    return loadScriptOnce(urls.adminToolsExtra, function () {
      return Boolean(
        global.PBAdminToolsExtra &&
        global.PBAdminToolsExtra.PBAdminConfigAdvisor &&
        global.PBAdminToolsExtra.PBAdminPreviewBugCapture
      );
    }).then(function () {
      return global.PBAdminToolsExtra || null;
    });
  }

  global.PBModuleLoader = {
    loadScriptOnce: loadScriptOnce,
    loadStyleOnce: loadStyleOnce,
    ensureQrCode: ensureQrCode,
    ensurePdfExport: ensurePdfExport,
    ensureCmaModule: ensureCmaModule,
    ensureTuitionInvoice: ensureTuitionInvoice,
    ensureExamAnalytics: ensureExamAnalytics,
    ensureSupabaseExams: ensureSupabaseExams,
    ensureAdminMediaCroppers: ensureAdminMediaCroppers,
    ensureAdminRichEditors: ensureAdminRichEditors,
    ensureAdminToolsExtra: ensureAdminToolsExtra
  };
})(typeof window !== 'undefined' ? window : this);
