/**
 * docs/js/pb-utils.js — Shared Lightweight Utility Module for Pattanabhumi Biology LMS (ppb-web)
 * Exposes window.PBUtils (single source of truth for escaping, numerals, IDs, EMVCo TLV, DEK cohorts).
 * Hand-maintained (never overwritten by tools/build-from-apps-script.ps1).
 */
(function (global) {
  'use strict';

  var HTML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  function escapeHtml(val) {
    return String(val === undefined || val === null ? '' : val).replace(/[&<>"']/g, function (c) {
      return HTML_ESCAPE_MAP[c];
    });
  }

  function pad2(n) {
    var v = Math.max(0, Math.floor(Number(n) || 0));
    return (v < 10 ? '0' : '') + v;
  }

  function toArabicNumerals(val) {
    if (val === undefined || val === null) return '';
    return String(val)
      .replace(/[\u0E50-\u0E59]/g, function (ch) {
        return String(ch.charCodeAt(0) - 0x0E50);
      })
      .replace(/[\uFF10-\uFF19]/g, function (ch) {
        return String(ch.charCodeAt(0) - 0xFF10);
      });
  }

  function genId(prefix) {
    var rnd = '';
    try {
      if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
        var bytes = new Uint8Array(12);
        global.crypto.getRandomValues(bytes);
        for (var i = 0; i < bytes.length; i++) {
          rnd += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        }
        return (prefix || 'id_') + rnd;
      }
    } catch (e) {}
    return (prefix || 'id_') + Math.random().toString(16).slice(2, 14) + Date.now().toString(16);
  }

  function tlv(tag, value) {
    var s = String(value === undefined || value === null ? '' : value);
    var lenStr = String(s.length);
    if (lenStr.length < 2) lenStr = '0' + lenStr;
    return String(tag) + lenStr + s;
  }

  function getBangkokYearFromDate(dateObj) {
    var d = dateObj instanceof Date && !isNaN(dateObj.getTime()) ? dateObj : new Date();
    try {
      if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
        var parts = new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Bangkok',
          year: 'numeric'
        }).formatToParts(d);
        for (var i = 0; i < parts.length; i++) {
          if (parts[i].type === 'year') {
            var parsed = parseInt(parts[i].value, 10);
            if (isFinite(parsed) && parsed >= 2020 && parsed <= 2100) return parsed;
          }
        }
      }
    } catch (e) {}
    var bkk = new Date(d.getTime() + 7 * 60 * 60 * 1000);
    return bkk.getUTCFullYear() || 2026;
  }

  /**
   * Unified DEK cohort calculator (single source of truth for app.js & supabase-backend.js).
   * Note on previously diverged call signatures:
   *  - app.js called calculateDekCohorts(bangkokYear, { mode, baseDekNumber })
   *  - supabase-backend.js called calculateDekCohorts(bangkokYear, mode, manualBase)
   *  - Direct callers may also pass a Date instance as the first argument (nowDate).
   * Formula is identical across both: 2026 -> DEK70/71/72 (70 + (yr - 2026)), or MANUAL_OVERRIDE in [60..150].
   */
  function calculateDekCohorts(yearOrDate, optModeOrOverride, optManualBase) {
    var yr;
    if (yearOrDate instanceof Date) {
      yr = getBangkokYearFromDate(yearOrDate);
    } else {
      yr = Number(yearOrDate);
      if (!isFinite(yr) || yr < 2020 || yr > 2100) {
        yr = getBangkokYearFromDate(new Date());
      } else {
        yr = Math.floor(yr);
      }
    }
    var mode = 'AUTO_YEAR';
    var manual = NaN;
    if (optModeOrOverride && typeof optModeOrOverride === 'object') {
      mode = optModeOrOverride.mode === 'MANUAL_OVERRIDE' ? 'MANUAL_OVERRIDE' : 'AUTO_YEAR';
      manual = Number(optModeOrOverride.baseDekNumber);
    } else {
      mode = optModeOrOverride === 'MANUAL_OVERRIDE' ? 'MANUAL_OVERRIDE' : 'AUTO_YEAR';
      manual = Number(optManualBase);
    }
    var firstDek = mode === 'MANUAL_OVERRIDE' && isFinite(manual) && manual >= 60 && manual <= 150
      ? Math.floor(manual)
      : 70 + (yr - 2026);
    var cohorts = [
      'DEK' + String(firstDek),
      'DEK' + String(firstDek + 1),
      'DEK' + String(firstDek + 2)
    ];
    return {
      bangkokYear: yr,
      mode: mode,
      baseDekNumber: firstDek,
      cohorts: cohorts,
      staticGreetingText: 'Welcome, ' + cohorts[0] + ', ' + cohorts[1] + ' & ' + cohorts[2],
      ariaLabelText: 'Welcome, ' + cohorts[0] + ', ' + cohorts[1] + ', and ' + cohorts[2]
    };
  }

  /**
   * Formats integer satang into Thai Baht (THB) cleanly without float drift.
   * opts: { decimals: 2, suffix: ' THB', numericOnly: false, commas: true, clampZero: false, short: false }
   */
  function formatSatangToThb(satang, opts) {
    var o = opts && typeof opts === 'object' ? opts : {};
    var raw = Number(satang);
    if (!isFinite(raw)) raw = 0;
    var s = o.clampZero ? Math.max(0, Math.floor(raw)) : Math.round(raw);
    var neg = s < 0;
    var abs = Math.abs(s);
    var dec = o.decimals !== undefined ? Math.max(0, Math.min(4, Math.floor(Number(o.decimals) || 0))) : 2;
    var numStr;
    if (dec === 2) {
      var whole = String(Math.floor(abs / 100));
      var rem = abs % 100;
      var remStr = (rem < 10 ? '0' : '') + rem;
      if (!o.numericOnly && o.commas !== false) {
        whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      }
      numStr = (neg ? '-' : '') + (o.short && rem === 0 ? whole : whole + '.' + remStr);
    } else {
      var val = (neg ? -abs : abs) / 100;
      numStr = val.toFixed(dec);
      if (!o.numericOnly && o.commas !== false) {
        var parts = numStr.split('.');
        parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
        numStr = parts.join('.');
      }
    }
    if (o.numericOnly) return numStr;
    var suffix = o.suffix !== undefined ? String(o.suffix) : ' THB';
    return numStr + suffix;
  }

  /**
   * Safe human-readable byte formatter (0 B, KB, MB, GB) guarding NaN, negative, and non-finite inputs.
   */
  function formatBytes(bytes, opts) {
    var o = opts && typeof opts === 'object' ? opts : {};
    var n = Number(bytes);
    if (!isFinite(n) || n < 0) n = 0;
    if (n < 1024) return Math.round(n) + ' B';
    if (n < 1024 * 1024) {
      var kb = n / 1024;
      if (o.fixed) return kb.toFixed(1) + ' KB';
      return (kb >= 100 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')) + ' KB';
    }
    if (n < 1024 * 1024 * 1024) {
      var mb = n / (1024 * 1024);
      if (o.fixed) return mb.toFixed(2) + ' MB';
      return mb.toFixed(1).replace(/\.0$/, '') + ' MB';
    }
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  /**
   * Safe numeric formatter supporting fixed decimals, optional trailing-zero trim, and non-finite fallback.
   * Signatures:
   *  - fmtNum(val, decimals) -> fixed decimals or String(n); '-' on non-finite
   *  - fmtNum(val, { decimals, trimZeros, fallback })
   */
  function fmtNum(val, decimalsOrOpts) {
    var isObj = decimalsOrOpts && typeof decimalsOrOpts === 'object';
    var fallback = isObj && decimalsOrOpts.fallback !== undefined ? String(decimalsOrOpts.fallback) : '-';
    var n = Number(val);
    if (!isFinite(n)) return fallback;
    var dec = isObj ? decimalsOrOpts.decimals : decimalsOrOpts;
    if (isObj && decimalsOrOpts.trimZeros) {
      var d = dec !== undefined ? Math.max(0, Math.floor(Number(dec) || 0)) : 2;
      if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
      return n.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
    }
    return dec !== undefined ? n.toFixed(dec) : String(n);
  }

  var SESSION_STORAGE_KEYS = [
    'pb_lms_session_token_v1',
    'pb_portal_session_token_v1',
    'pb_session_token_v1'
  ];

  function readStoredSessionToken() {
    if (global.__PB_SESSION_TOKEN__) {
      var mem = String(global.__PB_SESSION_TOKEN__).trim();
      if (mem) return mem;
    }
    var stores = [];
    try { if (global.sessionStorage) stores.push(global.sessionStorage); } catch (_eS) {}
    try { if (global.localStorage) stores.push(global.localStorage); } catch (_eL) {}
    for (var s = 0; s < stores.length; s++) {
      for (var k = 0; k < SESSION_STORAGE_KEYS.length; k++) {
        try {
          var v = stores[s].getItem(SESSION_STORAGE_KEYS[k]);
          if (v && String(v).trim()) return String(v).trim();
        } catch (_eG) {}
      }
    }
    return '';
  }

  global.PBUtils = {
    escapeHtml: escapeHtml,
    pad2: pad2,
    toArabicNumerals: toArabicNumerals,
    genId: genId,
    tlv: tlv,
    calculateDekCohorts: calculateDekCohorts,
    formatSatangToThb: formatSatangToThb,
    formatBytes: formatBytes,
    fmtNum: fmtNum,
    SESSION_STORAGE_KEYS: SESSION_STORAGE_KEYS,
    readStoredSessionToken: readStoredSessionToken
  };
})(typeof window !== 'undefined' ? window : globalThis);
