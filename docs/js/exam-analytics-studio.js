/**
 * docs/js/exam-analytics-studio.js
 * Lazy-loaded 4-Tab Admin Exam Analytics Studio for Pattanabhumi Biology LMS (ppb-web)
 * Pure lightweight SVG/HTML charts (0 external chart dependencies), English UI, Arabic numerals, 0 raw emojis.
 * Exposes window.PBExamAnalyticsStudio.
 */
(function (global) {
  'use strict';

  var esc = global.PBUtils.escapeHtml;

  function icon(name, size) {
    if (typeof global.pbIcon === 'function') {
      return global.pbIcon(name, { size: size || 16 });
    }
    return '';
  }

  function fmtNum(v, dec) {
    return global.PBUtils.fmtNum(v, dec);
  }

  function fmtDur(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0));
    if (s <= 0) return '-';
    var m = Math.floor(s / 60);
    var rem = s % 60;
    if (m >= 60) {
      var h = Math.floor(m / 60);
      var rm = m % 60;
      return h + 'h ' + rm + 'm';
    }
    return m > 0 ? (m + 'm ' + rem + 's') : (rem + 's');
  }

  function bandColor(bandKey) {
    if (bandKey === 'EXCEEDS') return '#047857';
    if (bandKey === 'PROFICIENT') return '#0d9488';
    if (bandKey === 'DEVELOPING') return '#d97706';
    return '#be123c';
  }

  function bandShortLabel(bandKey) {
    if (bandKey === 'EXCEEDS') return 'Exceeds';
    if (bandKey === 'PROFICIENT') return 'Proficient';
    if (bandKey === 'DEVELOPING') return 'Developing';
    return 'Needs Support';
  }

  function reliabilityExplain(band) {
    if (band === 'VERY_GOOD') return 'Very Good (>= 0.80): High internal consistency across exam items.';
    if (band === 'GOOD') return 'Good (0.70-0.79): Reliable for classroom & summative grading.';
    if (band === 'FAIR') return 'Fair (0.50-0.69): Acceptable for short quizzes; review low-discrimination items.';
    if (band === 'NEEDS_REVIEW') return 'Needs Review (< 0.50): Check ambiguous questions, answer keys, or exam length.';
    return 'Insufficient data (requires at least 3 participants and 2 graded items with score variance).';
  }

  var ANALYTICS_PRIVACY_KEY = 'pb_analytics_hide_student_names_v1';
  var GROWTH_PRIVACY_KEY = 'pb_growth_hide_student_names_v1';

  function readAnalyticsPrivacyPref() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(ANALYTICS_PRIVACY_KEY) !== '0';
      }
    } catch (_ePrivAR) {}
    return true;
  }

  function writeAnalyticsPrivacyPref(hideFlag) {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(ANALYTICS_PRIVACY_KEY, hideFlag ? '1' : '0');
      }
    } catch (_ePrivAW) {}
  }

  function readGrowthPrivacyPref() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(GROWTH_PRIVACY_KEY) === '1';
      }
    } catch (_ePrivGR) {}
    return false;
  }

  function writeGrowthPrivacyPref(hideFlag) {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(GROWTH_PRIVACY_KEY, hideFlag ? '1' : '0');
      }
    } catch (_ePrivGW) {}
  }

  var state = {
    mode: 'exam', // 'exam' | 'standalone-growth'
    standaloneReturnExamSetId: '',
    rootEl: null,
    data: null,
    callbacks: {},
    hideAnalyticsNames: readAnalyticsPrivacyPref(),
    hideGrowthNames: readGrowthPrivacyPref(),
    activeTab: 'overview', // 'overview' | 'questions' | 'topics' | 'students' | 'growth'
    histMode: 'decile', // 'decile' | 'quintile'
    qFilter: 'ALL', // 'ALL' | 'RETEACH' | 'FLAGGED' | 'QUALITY'
    qSort: 'ORDER', // 'ORDER' | 'MISSED' | 'FLAGGED' | 'DISC'
    qSearch: '',
    stuSubTab: 'heatmap', // 'heatmap' | 'compare'
    stuBandFilter: 'ALL',
    stuSearch: '',
    selectedStudentIndex: -1,
    projectorOpen: false,
    projectorView: 'summary', // 'summary' | 'question'
    projectorIndex: 0,
    projectorFilter: 'all', // 'all' | 'hardest'
    projectorSplitPdf: false,
    projectorRevealAnswer: false,
    projectorReturnFocusEl: null,
    isNativeFullscreen: false,
    zoomImage: null, // { src, alt, caption }
    compareExamIds: [],
    compareData: null,
    compareLoading: false,
    compareSelectedUserId: '',
    growthUserId: '',
    growthScope: 'COURSE', // 'COURSE' | 'ALL'
    growthData: null,
    growthLoading: false,
    growthError: '',
    growthTopicFilter: 'ALL', // 'ALL' | 'PRIORITY_RETEACH' | 'IMPROVING' | 'SLIPPING' | 'MASTERED'
    growthIncludeGoalInPrint: false,
    growthNoteText: '',
    growthNextGoal: '',
    growthSelectedTopics: [],
    growthSavingNote: false
  };
  var growthReqSeq = 0;

  var resolvedImageCache = {};
  var globalListenersBound = false;
  var projectorPortalEl = null;
  var projectorRenderToken = 0;
  var projectorPdfLoadToken = 0;

  function buildStudentPrivacyIndexMap() {
    var map = Object.create(null);
    var nextNum = 1;
    function register(uid, nameFallback) {
      var key = String(uid || '').trim() || ('name:' + String(nameFallback || '').trim().toLowerCase());
      if (!key || key === 'name:') return;
      if (!map[key]) {
        map[key] = nextNum++;
      }
    }
    var d = state.data || {};
    var matrixStus = (d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    for (var i = 0; i < matrixStus.length; i++) {
      if (matrixStus[i]) register(matrixStus[i].userId, matrixStus[i].studentName);
    }
    var scPts = Array.isArray(d.scatterPoints) ? d.scatterPoints : [];
    for (var j = 0; j < scPts.length; j++) {
      if (scPts[j]) register(scPts[j].userId, scPts[j].studentName);
    }
    var cTrends = (state.compareData && Array.isArray(state.compareData.studentTrends)) ? state.compareData.studentTrends : [];
    for (var k = 0; k < cTrends.length; k++) {
      if (cTrends[k]) register(cTrends[k].userId, cTrends[k].studentName);
    }
    var gRoster = (state.growthData && Array.isArray(state.growthData.roster)) ? state.growthData.roster : [];
    for (var m = 0; m < gRoster.length; m++) {
      if (gRoster[m]) register(gRoster[m].userId, gRoster[m].studentName);
    }
    if (state.growthData && state.growthData.student) {
      register(state.growthData.student.userId, state.growthData.student.studentName);
    }
    return map;
  }

  function isCurrentViewPrivacyHidden() {
    if (state.mode === 'standalone-growth' || state.activeTab === 'growth') {
      return Boolean(state.hideGrowthNames);
    }
    return Boolean(state.hideAnalyticsNames);
  }

  function maskStudentName(stuOrName, userId, fallbackIdx) {
    var rawName = '';
    var uid = userId || '';
    if (stuOrName && typeof stuOrName === 'object') {
      rawName = String(stuOrName.studentName || stuOrName.studentFullName || stuOrName.username || 'Student');
      if (!uid) uid = String(stuOrName.userId || stuOrName.studentUserId || '');
    } else {
      rawName = String(stuOrName || 'Student');
    }
    if (!isCurrentViewPrivacyHidden()) return rawName;
    var map = buildStudentPrivacyIndexMap();
    var key = String(uid || '').trim() || ('name:' + rawName.trim().toLowerCase());
    var num = (key && map[key]) || ((typeof fallbackIdx === 'number' && fallbackIdx >= 0) ? (fallbackIdx + 1) : 1);
    return 'Student #' + String(num);
  }

  function maskUsername(username) {
    if (isCurrentViewPrivacyHidden()) return '';
    return String(username || '');
  }

  function renderPrivacyToggleHtml() {
    var isHidden = isCurrentViewPrivacyHidden();
    var eyeSvg = typeof window.pbIcon === 'function'
      ? window.pbIcon(isHidden ? 'privacy-eye-mask' : 'preview', { sizeClass: 'pb-icon-sm' })
      : '';
    var lbl = isHidden ? 'Show student names (Names hidden)' : 'Hide student names for classroom projection';
    return (
      '<button type="button" class="pb-eas-privacy-eye-btn' + (isHidden ? ' is-active' : '') + '" data-eas-action="toggle-hide-names" aria-pressed="' + (isHidden ? 'true' : 'false') + '" aria-label="' + esc(lbl) + '" title="' + esc(lbl) + '">' +
        eyeSvg +
      '</button>'
    );
  }

  function formatQuestionTypeLabel(qType) {
    var t = String(qType || '').toUpperCase();
    if (t === 'SINGLE_CHOICE') return 'Single Choice';
    if (t === 'MULTIPLE_SELECT' || t === 'MULTI_SELECT') return 'Multiple Select';
    if (t === 'COMPLEX_MULTIPLE_CHOICE') return 'Complex MCQ (Yes/No)';
    if (t === 'TRUE_FALSE') return 'True / False';
    if (t === 'SHORT_ANSWER') return 'Short Answer';
    if (t === 'NUMERIC_RESPONSE' || t === 'NUMERIC') return 'Numeric Response';
    if (t === 'ESSAY' || t === 'WRITTEN') return 'Written / Essay';
    return t ? t.replace(/_/g, ' ') : 'Question';
  }

  function isDocumentFullscreen() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function exitDocumentFullscreenSafe() {
    if (!isDocumentFullscreen()) return;
    try {
      if (document.exitFullscreen) {
        var p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch (_fsExitErr) {}
  }

  function getHardestProjectorInfo(d) {
    var allItems = Array.isArray(d && d.itemAnalytics) ? d.itemAnalytics : [];
    var under50 = allItems.filter(function (it) { return (Number(it.correctRatePct) || 0) < 50; });
    var sortByHardest = function (a, b) {
      var diff = (Number(a.correctRatePct) || 0) - (Number(b.correctRatePct) || 0);
      return diff !== 0 ? diff : ((Number(a.displayOrder) || 0) - (Number(b.displayOrder) || 0));
    };
    if (under50.length > 0) {
      return { items: under50.slice().sort(sortByHardest), under50Count: under50.length, isFallbackLowest: false };
    }
    return { items: allItems.slice().sort(sortByHardest).slice(0, 5), under50Count: 0, isFallbackLowest: true };
  }

  function getActiveProjectorItems(d) {
    var allItems = Array.isArray(d && d.itemAnalytics) ? d.itemAnalytics : [];
    if (state.projectorFilter === 'hardest') {
      return getHardestProjectorInfo(d).items;
    }
    return allItems;
  }

  function ensureProjectorPortal() {
    if (projectorPortalEl && document.body && document.body.contains(projectorPortalEl)) {
      return projectorPortalEl;
    }
    var existing = document.getElementById('pb-eas-projector-portal');
    if (existing) {
      projectorPortalEl = existing;
      bindProjectorPortalEventsOnce(projectorPortalEl);
      return projectorPortalEl;
    }
    var portal = document.createElement('div');
    portal.id = 'pb-eas-projector-portal';
    portal.className = 'pb-eas-projector-portal hidden';
    portal.setAttribute('aria-hidden', 'true');
    portal.innerHTML =
      '<div class="pb-eas-projector-overlay" id="pb-eas-projector-overlay" role="dialog" aria-modal="true" aria-label="Anonymous Classroom Projection Mode">' +
        '<div class="pb-eas-projector-shell" id="pb-eas-projector-shell">' +
          '<div class="pb-eas-projector-topbar-host" id="pb-eas-projector-topbar-host"></div>' +
          '<div class="pb-eas-projector-workspace" id="pb-eas-projector-workspace">' +
            '<aside class="pb-eas-projector-pdf-pane hidden" id="pb-eas-projector-pdf-pane" aria-label="Exam Booklet PDF">' +
              '<div class="pb-eas-projector-pdf-bar">' +
                '<span class="pb-eas-projector-pdf-title" id="pb-eas-projector-pdf-title">' + icon('open-exam-paper', 14) + '<span>Exam Booklet PDF</span></span>' +
                '<button type="button" class="pb-eas-btn pb-eas-btn--proj-ghost" data-eas-action="proj-toggle-split-pdf">Hide PDF</button>' +
              '</div>' +
              '<div class="pb-eas-projector-pdf-body">' +
                '<div class="pb-eas-projector-pdf-status" id="pb-eas-projector-pdf-status">Loading Exam Booklet PDF...</div>' +
                '<iframe class="pb-eas-projector-pdf-iframe hidden" id="pb-eas-projector-pdf-iframe" title="Exam Booklet PDF"></iframe>' +
              '</div>' +
            '</aside>' +
            '<div class="pb-eas-projector-stage" id="pb-eas-projector-stage-host"></div>' +
          '</div>' +
        '</div>' +
        '<div id="pb-eas-projector-zoom-host"></div>' +
      '</div>' +
      '<div id="pb-eas-projector-mobile-dock-host"></div>';
    if (document.body) {
      document.body.appendChild(portal);
    }
    projectorPortalEl = portal;
    bindProjectorPortalEventsOnce(portal);
    return portal;
  }

  function syncProjectorPdfPane(portal, d, forceRetry) {
    if (!portal) return;
    var shell = portal.querySelector('#pb-eas-projector-shell');
    var ws = portal.querySelector('#pb-eas-projector-workspace');
    var pane = portal.querySelector('#pb-eas-projector-pdf-pane');
    var statusEl = portal.querySelector('#pb-eas-projector-pdf-status');
    var iframeEl = portal.querySelector('#pb-eas-projector-pdf-iframe');
    var pdfFid = String((d && d.examPdfFileId) || '').trim();
    var showSplit = Boolean(state.projectorOpen && state.projectorSplitPdf && pdfFid);
    if (shell) shell.classList.toggle('is-split-pdf', showSplit);
    if (ws) ws.classList.toggle('is-split-pdf', showSplit);
    if (pane) pane.classList.toggle('hidden', !showSplit);
    if (!showSplit || !iframeEl || !statusEl) return;

    var loadedFid = iframeEl.getAttribute('data-loaded-fid') || '';
    var currentSrc = iframeEl.getAttribute('src') || '';
    if (!forceRetry && loadedFid === pdfFid && currentSrc && currentSrc !== 'about:blank') {
      statusEl.classList.add('hidden');
      iframeEl.classList.remove('hidden');
      return;
    }

    var mgr = global.PBObjectUrlManager;
    if (!mgr || typeof mgr.fetchAndCreateObjectUrl !== 'function') {
      statusEl.classList.remove('hidden');
      statusEl.innerHTML = '<span>Exam Booklet PDF preview is unavailable.</span>';
      iframeEl.classList.add('hidden');
      return;
    }

    projectorPdfLoadToken += 1;
    var tok = projectorPdfLoadToken;
    statusEl.classList.remove('hidden');
    statusEl.textContent = 'Loading Exam Booklet PDF...';
    iframeEl.classList.add('hidden');
    if (forceRetry) {
      iframeEl.removeAttribute('data-loaded-fid');
      iframeEl.src = 'about:blank';
    }
    mgr.fetchAndCreateObjectUrl(pdfFid, (d && d.courseId) || '', { skipRevokeCheck: true })
      .then(function (entry) {
        if (tok !== projectorPdfLoadToken || !document.body.contains(iframeEl)) return;
        var objUrl = (entry && entry.objectUrl) ? String(entry.objectUrl) : '';
        if (!objUrl) throw new Error('Empty PDF URL');
        iframeEl.src = objUrl;
        iframeEl.setAttribute('data-loaded-fid', pdfFid);
        statusEl.classList.add('hidden');
        iframeEl.classList.remove('hidden');
      })
      .catch(function () {
        if (tok !== projectorPdfLoadToken || !document.body.contains(statusEl)) return;
        iframeEl.classList.add('hidden');
        statusEl.classList.remove('hidden');
        statusEl.innerHTML =
          '<div style="display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;">' +
            '<span>Could not load Exam Booklet PDF.</span>' +
            '<button type="button" class="pb-eas-btn pb-eas-btn--proj-ghost" data-eas-action="proj-retry-pdf">Retry PDF</button>' +
          '</div>';
      });
  }

  function toggleProjectorFullscreen() {
    if (isDocumentFullscreen()) {
      exitDocumentFullscreenSafe();
      return;
    }
    var target = ensureProjectorPortal() || document.getElementById('pb-eas-projector-overlay') || document.documentElement;
    var reqFn = target && (target.requestFullscreen || target.webkitRequestFullscreen);
    if (typeof reqFn === 'function') {
      try {
        var res = reqFn.call(target);
        if (res && typeof res.catch === 'function') {
          res.catch(function () {
            if (global.PBNotify) {
              global.PBNotify.toast('info', 'Full-Viewport Projection', 'Your browser restricts native fullscreen; Projection is expanded to fill the full screen.');
            }
          });
        }
      } catch (_fsErr) {
        if (global.PBNotify) {
          global.PBNotify.toast('info', 'Full-Viewport Projection', 'Your browser restricts native fullscreen; Projection is expanded to fill the full screen.');
        }
      }
    } else if (global.PBNotify) {
      global.PBNotify.toast('info', 'Full-Viewport Projection', 'Native Fullscreen is not supported on this device; Projection fills the entire viewport.');
    }
  }

  function syncFullscreenButtonInPortal() {
    var nowFs = isDocumentFullscreen();
    state.isNativeFullscreen = nowFs;
    var portal = projectorPortalEl || document.getElementById('pb-eas-projector-portal');
    if (!portal) return;
    var fsBtn = portal.querySelector('[data-eas-action="proj-toggle-fullscreen"]');
    if (fsBtn) {
      fsBtn.setAttribute('aria-pressed', nowFs ? 'true' : 'false');
      fsBtn.innerHTML = icon('zoom-fit', 14) + '<span class="pb-eas-proj-long">' + (nowFs ? 'Exit Fullscreen' : 'Fullscreen') + '</span>';
    }
  }

  function openProjectorSummary() {
    var items = (state.data && state.data.itemAnalytics) || [];
    if (items.length === 0) {
      if (global.PBNotify) {
        global.PBNotify.toast('info', 'No Questions to Project', 'No item analytics are available for projection yet.');
      }
      return;
    }
    if (!state.projectorOpen) {
      state.projectorReturnFocusEl = document.activeElement || null;
    }
    state.projectorOpen = true;
    state.projectorView = 'summary';
    state.projectorFilter = 'all';
    state.projectorIndex = 0;
    state.projectorRevealAnswer = false;
    state.zoomImage = null;
    paintProjector();
    var portal = ensureProjectorPortal();
    var firstFocus = portal && portal.querySelector('[data-eas-action="proj-start-hardest"], [data-eas-action="proj-start-all"], [data-eas-action="close-projector"]');
    if (firstFocus && typeof firstFocus.focus === 'function') {
      try { firstFocus.focus({ preventScroll: true }); } catch (_fErr) {}
    }
  }

  function openProjectorAt(idx) {
    var items = (state.data && state.data.itemAnalytics) || [];
    if (items.length === 0) {
      if (global.PBNotify) {
        global.PBNotify.toast('info', 'No Questions to Project', 'No item analytics are available for projection yet.');
      }
      return;
    }
    if (!state.projectorOpen) {
      state.projectorReturnFocusEl = document.activeElement || null;
    }
    state.projectorOpen = true;
    state.projectorView = 'question';
    state.projectorFilter = 'all';
    state.projectorIndex = Math.max(0, Math.min(items.length - 1, Number(idx) || 0));
    state.projectorRevealAnswer = false;
    state.zoomImage = null;
    paintProjector();
    var portal = ensureProjectorPortal();
    var firstFocus = portal && portal.querySelector('[data-eas-action="proj-toggle-key"]');
    if (firstFocus && typeof firstFocus.focus === 'function') {
      try { firstFocus.focus({ preventScroll: true }); } catch (_fErr) {}
    }
  }

  function closeProjector() {
    var retEl = state.projectorReturnFocusEl;
    state.projectorReturnFocusEl = null;
    exitDocumentFullscreenSafe();
    projectorPdfLoadToken += 1;
    var portal = projectorPortalEl || document.getElementById('pb-eas-projector-portal');
    var iframeEl = portal && portal.querySelector('#pb-eas-projector-pdf-iframe');
    if (iframeEl) {
      iframeEl.removeAttribute('data-loaded-fid');
      iframeEl.src = 'about:blank';
      iframeEl.classList.add('hidden');
    }
    state.zoomImage = null;
    state.projectorOpen = false;
    state.projectorView = 'summary';
    state.projectorIndex = 0;
    state.projectorSplitPdf = false;
    state.projectorRevealAnswer = false;
    paintProjector();
    if (retEl && typeof retEl.focus === 'function' && document.body && document.body.contains(retEl)) {
      try { retEl.focus({ preventScroll: true }); } catch (_rfErr) {}
    }
  }

  function navigateProjectorStep(delta) {
    var activeItems = getActiveProjectorItems(state.data);
    if (activeItems.length === 0) return;
    if (delta > 0) {
      if (state.projectorView === 'summary') {
        state.projectorView = 'question';
        state.projectorIndex = 0;
      } else if (state.projectorIndex < activeItems.length - 1) {
        state.projectorIndex += 1;
      } else {
        return;
      }
    } else if (delta < 0) {
      if (state.projectorView === 'question' && state.projectorIndex > 0) {
        state.projectorIndex -= 1;
      } else if (state.projectorView === 'question') {
        state.projectorView = 'summary';
      } else {
        return;
      }
    }
    state.projectorRevealAnswer = false;
    state.zoomImage = null;
    paintProjector();
  }

  function toggleProjectorFilter() {
    var nextFilter = state.projectorFilter === 'hardest' ? 'all' : 'hardest';
    var currentItems = getActiveProjectorItems(state.data);
    var currentQid = (state.projectorView === 'question' && currentItems[state.projectorIndex])
      ? currentItems[state.projectorIndex].questionId
      : '';
    state.projectorFilter = nextFilter;
    var updatedItems = getActiveProjectorItems(state.data);
    if (state.projectorView === 'question') {
      var foundIdx = -1;
      if (currentQid) {
        for (var fi = 0; fi < updatedItems.length; fi++) {
          if (updatedItems[fi].questionId === currentQid) { foundIdx = fi; break; }
        }
      }
      state.projectorIndex = foundIdx >= 0 ? foundIdx : 0;
    }
    state.projectorRevealAnswer = false;
    state.zoomImage = null;
    paintProjector();
  }

  function ensureGlobalProjectorListeners() {
    if (globalListenersBound) return;
    globalListenersBound = true;
    function onFsChange() {
      syncFullscreenButtonInPortal();
    }
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);

    function matchShortcutKey(ev, expectedCode, fallbackKeys) {
      if (!ev) return false;
      var code = String(ev.code || '');
      if (code) {
        if (Array.isArray(expectedCode)) {
          if (expectedCode.indexOf(code) !== -1) return true;
        } else if (code === expectedCode) {
          return true;
        }
      }
      var k = String(ev.key || '');
      return Array.isArray(fallbackKeys) && fallbackKeys.indexOf(k) !== -1;
    }

    document.addEventListener('keydown', function (ev) {
      if (!state.projectorOpen) {
        if (ev.key === 'Escape') {
          var csvMenu = state.rootEl && state.rootEl.querySelector('#pb-eas-csv-menu');
          if (csvMenu && !csvMenu.classList.contains('hidden')) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
            csvMenu.classList.add('hidden');
            return;
          }
          if (state.selectedStudentIndex >= 0) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
            state.selectedStudentIndex = -1;
            paint();
            return;
          }
        }
        return;
      }
      var tag = String((ev.target && ev.target.tagName) || '').toUpperCase();
      var isField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
      if (ev.key === 'Escape') {
        if (state.zoomImage) {
          ev.preventDefault();
          ev.stopPropagation();
          state.zoomImage = null;
          paintProjectorZoom();
          return;
        }
        if (!isDocumentFullscreen()) {
          ev.preventDefault();
          ev.stopPropagation();
          closeProjector();
        }
        return;
      }
      if (isField || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (matchShortcutKey(ev, 'KeyF', ['f', 'F', '\u0E14', '\u0E42'])) {
        ev.preventDefault();
        toggleProjectorFullscreen();
      } else if (matchShortcutKey(ev, 'KeyK', ['k', 'K', '\u0E32', '\u0E29']) && !state.zoomImage && state.projectorView === 'question') {
        ev.preventDefault();
        state.projectorRevealAnswer = !state.projectorRevealAnswer;
        paintProjector();
      } else if (matchShortcutKey(ev, 'KeyS', ['s', 'S', '\u0E2B', '\u0E06']) && !state.zoomImage) {
        ev.preventDefault();
        state.projectorView = state.projectorView === 'summary' ? 'question' : 'summary';
        state.projectorRevealAnswer = false;
        paintProjector();
      } else if (matchShortcutKey(ev, 'KeyH', ['h', 'H', '\u0E49', '\u0E47']) && !state.zoomImage) {
        ev.preventDefault();
        toggleProjectorFilter();
      } else if (matchShortcutKey(ev, 'KeyP', ['p', 'P', '\u0E22', '\u0E0D']) && !state.zoomImage && state.data && state.data.examPdfFileId) {
        ev.preventDefault();
        state.projectorSplitPdf = !state.projectorSplitPdf;
        paintProjector();
      } else if (ev.key === 'ArrowLeft' && !state.zoomImage) {
        ev.preventDefault();
        navigateProjectorStep(-1);
      } else if (ev.key === 'ArrowRight' && !state.zoomImage) {
        ev.preventDefault();
        navigateProjectorStep(1);
      }
    }, true);
  }

  function hydrateSingleAnalyticsImage(imgEl, expectedToken) {
    if (!imgEl) return;
    var fid = imgEl.getAttribute('data-eas-file-id') || '';
    var cid = imgEl.getAttribute('data-eas-course-id') || '';
    var triggerWrap = imgEl.closest ? imgEl.closest('.pb-eas-img-trigger') : null;
    if (!fid) return;

    function isStale() {
      if (!document.body.contains(imgEl)) return true;
      if (expectedToken !== undefined && expectedToken !== null && expectedToken !== projectorRenderToken) return true;
      return false;
    }

    function finishLoadedVisual() {
      if (isStale()) return;
      imgEl.classList.remove('is-error', 'is-loading');
      imgEl.classList.add('is-loaded');
      if (triggerWrap) {
        triggerWrap.classList.remove('is-loading', 'is-error');
        var retryEl = triggerWrap.parentNode && triggerWrap.parentNode.querySelector('.pb-eas-img-retry-row');
        if (retryEl) retryEl.remove();
      }
    }

    function applyResolvedEntry(entryOrUrl) {
      if (isStale()) return;
      var entryObj = (entryOrUrl && typeof entryOrUrl === 'object') ? entryOrUrl : { objectUrl: String(entryOrUrl || '') };
      var url = entryObj.objectUrl || '';
      if (!url) {
        markError();
        return;
      }
      var mgrRef = global.PBObjectUrlManager;
      imgEl.referrerPolicy = 'no-referrer';
      imgEl.onload = function () {
        finishLoadedVisual();
      };
      if (mgrRef && typeof mgrRef.attachDriveImageFallback === 'function') {
        mgrRef.attachDriveImageFallback(imgEl, entryObj, function () {
          markError();
        });
      } else {
        imgEl.onerror = function () {
          markError();
        };
      }
      imgEl.src = url;
      if (imgEl.complete && imgEl.naturalWidth > 0) {
        finishLoadedVisual();
      }
    }

    function markError() {
      if (isStale()) return;
      imgEl.alt = 'Diagram unavailable';
      imgEl.classList.remove('is-loading');
      imgEl.classList.add('is-error');
      if (triggerWrap) {
        triggerWrap.classList.remove('is-loading');
        triggerWrap.classList.add('is-error');
        var host = triggerWrap.parentNode;
        if (host && !host.querySelector('[data-eas-retry-img="' + fid + '"]')) {
          var row = document.createElement('div');
          row.className = 'pb-eas-img-retry-row';
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pb-eas-btn pb-eas-retry-img-btn';
          btn.setAttribute('data-eas-retry-img', fid);
          btn.setAttribute('data-eas-retry-course', cid);
          btn.textContent = 'Retry Image';
          row.appendChild(btn);
          host.appendChild(row);
        }
      }
    }

    imgEl.classList.add('is-loading');
    if (triggerWrap) triggerWrap.classList.add('is-loading');

    if (resolvedImageCache[fid]) {
      applyResolvedEntry(resolvedImageCache[fid]);
      return;
    }

    var mgr = global.PBObjectUrlManager;
    if (mgr && typeof mgr.fetchAndCreateObjectUrl === 'function') {
      mgr.fetchAndCreateObjectUrl(fid, cid, { skipRevokeCheck: true })
        .then(function (entry) {
          var url = (entry && entry.objectUrl) || (typeof entry === 'string' ? entry : '');
          if (url) {
            resolvedImageCache[fid] = (entry && typeof entry === 'object') ? entry : { objectUrl: url };
            applyResolvedEntry(resolvedImageCache[fid]);
          } else {
            markError();
          }
        })
        .catch(function () {
          markError();
        });
    } else {
      markError();
    }
  }

  function hydrateAnalyticsImages(rootEl, expectedToken) {
    if (!rootEl) return;
    var imgs = rootEl.querySelectorAll('img[data-eas-file-id]');
    if (!imgs || imgs.length === 0) return;
    for (var i = 0; i < imgs.length; i++) {
      hydrateSingleAnalyticsImage(imgs[i], expectedToken);
    }
  }

  function renderImageMarkup(imgObj, courseId, clsName, renderTok) {
    if (!imgObj || (!imgObj.fileId && !imgObj.url)) return '';
    var altTxt = imgObj.alt || imgObj.caption || 'Biology diagram';
    var hasDirectUrlOnly = !imgObj.fileId && Boolean(imgObj.url);
    var srcAttr = hasDirectUrlOnly ? (' src="' + esc(imgObj.url) + '"') : '';
    var fidAttr = imgObj.fileId ? (' data-eas-file-id="' + esc(imgObj.fileId) + '" data-eas-course-id="' + esc(courseId || '') + '"') : '';
    var tokAttr = renderTok !== undefined ? (' data-eas-render-token="' + String(renderTok) + '"') : '';
    var loadCls = hasDirectUrlOnly ? ' is-loaded' : ' is-loading';
    return (
      '<div class="pb-eas-img-slot">' +
        '<button type="button" class="pb-eas-img-trigger' + (hasDirectUrlOnly ? '' : ' is-loading') + '" data-eas-zoom-trigger="1" data-zoom-alt="' + esc(altTxt) + '" data-zoom-caption="' + esc(imgObj.caption || '') + '" title="Click to zoom diagram">' +
          '<img class="' + esc(clsName) + loadCls + '"' + srcAttr + fidAttr + tokAttr + ' alt="' + esc(altTxt) + '" referrerpolicy="no-referrer" />' +
        '</button>' +
      '</div>'
    );
  }

  var RAW_MATH_DETECT_RE = /(\$[^$\n]+\$|\\(?:frac|sqrt|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|phi|omega|Delta|Sigma|Omega|rightarrow|leftarrow|leftrightarrow|rightleftharpoons|pm|times|div|le|leq|ge|geq|neq|approx|cdot|circ|infty|text|mathrm|mathbf)\b|[A-Za-z0-9)\]}](?:_\{[^}]+\}|\^\{[^}]+\}|_[0-9]+|\^[0-9+-]+))/;

  function filterRichDocForMediaStrip(richDoc, stripImages) {
    if (!richDoc || typeof richDoc !== 'object' || !Array.isArray(richDoc.blocks)) return null;
    var outBlocks = [];
    for (var i = 0; i < richDoc.blocks.length; i++) {
      var blk = richDoc.blocks[i];
      if (!blk || typeof blk !== 'object') continue;
      if (stripImages && (blk.type === 'image_attachment' || blk.type === 'image')) continue;
      if (blk.type === 'paragraph' && Array.isArray(blk.spans)) {
        var cleanSpans = [];
        for (var s = 0; s < blk.spans.length; s++) {
          var sp = blk.spans[s];
          if (!sp || typeof sp !== 'object') continue;
          var txt = sp.text === null || sp.text === undefined ? '' : String(sp.text);
          if (stripImages) {
            txt = txt.replace(/\[(?:Image|Img)\s*:[^\]]+\]/gi, '');
          }
          if (txt.length > 0 || !stripImages) {
            cleanSpans.push(Object.assign({}, sp, { text: txt }));
          }
        }
        var joined = cleanSpans.map(function (x) { return x.text || ''; }).join('').trim();
        if (joined.length > 0) {
          outBlocks.push(Object.assign({}, blk, { spans: cleanSpans }));
        }
      } else {
        outBlocks.push(blk);
      }
    }
    if (outBlocks.length === 0) return null;
    return Object.assign({}, richDoc, { blocks: outBlocks });
  }

  function upgradeMathTextNodesInEl(rootNode) {
    var parser = global.PBMathEquationParser;
    if (!rootNode || !parser || typeof parser.parseTextWithEmbeddedMath !== 'function' || typeof parser.spansToDomFragment !== 'function') {
      return;
    }
    var textNodes = [];
    (function collect(node) {
      if (!node || !node.childNodes) return;
      for (var i = 0; i < node.childNodes.length; i++) {
        var ch = node.childNodes[i];
        if (ch.nodeType === 3) {
          var v = ch.nodeValue || '';
          if (v && RAW_MATH_DETECT_RE.test(v)) {
            textNodes.push(ch);
          }
        } else if (ch.nodeType === 1) {
          var tag = String(ch.tagName || '').toUpperCase();
          if (tag !== 'CODE' && tag !== 'PRE' && tag !== 'SCRIPT' && tag !== 'STYLE' && tag !== 'SUB' && tag !== 'SUP') {
            collect(ch);
          }
        }
      }
    })(rootNode);

    for (var k = 0; k < textNodes.length; k++) {
      var tn = textNodes[k];
      if (!tn.parentNode) continue;
      var raw = tn.nodeValue || '';
      try {
        var spans = parser.parseTextWithEmbeddedMath(raw, {});
        if (Array.isArray(spans) && spans.length > 0) {
          var built = parser.spansToDomFragment(spans);
          var frag = built && built.fragment ? built.fragment : built;
          if (frag && frag.childNodes && frag.childNodes.length > 0) {
            tn.parentNode.replaceChild(frag, tn);
          }
        }
      } catch (_mathErr) {}
    }
  }

  function hydrateRichOrMathInto(targetEl, richDoc, plainText, courseId, isInlineOption, hasDedicatedImages) {
    if (!targetEl) return;
    var filteredDoc = filterRichDocForMediaStrip(richDoc, Boolean(hasDedicatedImages));
    if (filteredDoc && typeof global.PBRenderRichTextToDom === 'function') {
      try {
        global.PBRenderRichTextToDom(targetEl, filteredDoc, courseId || '', { inline: Boolean(isInlineOption) });
        upgradeMathTextNodesInEl(targetEl);
        return;
      } catch (_rtErr) {}
    }
    var txt = String(plainText || '').trim();
    var parser = global.PBMathEquationParser;
    if (txt && parser && typeof parser.parseTextWithEmbeddedMath === 'function' && typeof parser.spansToDomFragment === 'function') {
      try {
        while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
        var lines = txt.split(/\r?\n/);
        for (var li = 0; li < lines.length; li++) {
          if (li > 0) targetEl.appendChild(document.createElement('br'));
          var lineSpans = parser.parseTextWithEmbeddedMath(lines[li], {});
          if (Array.isArray(lineSpans) && lineSpans.length > 0) {
            var lineBuilt = parser.spansToDomFragment(lineSpans, Boolean(isInlineOption));
            var lineFrag = lineBuilt && lineBuilt.fragment ? lineBuilt.fragment : lineBuilt;
            if (lineFrag && lineFrag.childNodes && lineFrag.childNodes.length > 0) {
              targetEl.appendChild(lineFrag);
            } else {
              targetEl.appendChild(document.createTextNode(lines[li]));
            }
          } else {
            targetEl.appendChild(document.createTextNode(lines[li]));
          }
        }
      } catch (_plainMathErr) {}
    }
  }

  function hydrateItemRichTextInContainer(containerEl, itemObj, courseId) {
    if (!containerEl || !itemObj) return;
    var stemEl = containerEl.querySelector('[data-eas-rt-slot="stem"]');
    if (stemEl) {
      var hasStemImgs = Array.isArray(itemObj.stemImages) && itemObj.stemImages.length > 0;
      hydrateRichOrMathInto(stemEl, itemObj.stemRichDoc || null, itemObj.stemFull || itemObj.stemPreview || '', courseId, false, hasStemImgs);
    }
    var expEl = containerEl.querySelector('[data-eas-rt-slot="explanation"]');
    if (expEl) {
      hydrateRichOrMathInto(expEl, itemObj.explanationRichDoc || null, itemObj.explanationFull || itemObj.explanationPreview || '', courseId, false, false);
    }
    var optEls = containerEl.querySelectorAll('[data-eas-rt-slot="option"]');
    if (optEls && optEls.length > 0 && Array.isArray(itemObj.choiceDistribution)) {
      var chByKey = {};
      for (var c = 0; c < itemObj.choiceDistribution.length; c++) {
        var ch = itemObj.choiceDistribution[c];
        if (ch && ch.optionKey !== undefined) chByKey[String(ch.optionKey)] = ch;
      }
      for (var i = 0; i < optEls.length; i++) {
        var oEl = optEls[i];
        var key = oEl.getAttribute('data-eas-rt-opt-key') || '';
        var chObj = chByKey[key];
        if (!chObj || key === 'UNANSWERED') continue;
        var hasOptImgs = Array.isArray(chObj.optionImages) && chObj.optionImages.length > 0;
        var rawFallbackTxt = String(chObj.optionLabel || '').trim();
        var cleanFallbackTxt = rawFallbackTxt.replace(/\s*\(See\s+Exam\s+Booklet\s+PDF\)\s*$/i, '').trim();
        var isStrippedPdfChoice = !hasOptImgs && /^(?:choice|option)\s*[a-z0-9]+$/i.test(cleanFallbackTxt);
        if (chObj.optionRichDoc && !isStrippedPdfChoice) {
          hydrateRichOrMathInto(oEl, chObj.optionRichDoc, cleanFallbackTxt || rawFallbackTxt, courseId, true, hasOptImgs);
        } else if (!chObj.optionRichDoc && cleanFallbackTxt) {
          hydrateRichOrMathInto(oEl, null, cleanFallbackTxt, courseId, true, hasOptImgs);
        }
      }
    }
    var stmtEls = containerEl.querySelectorAll('[data-eas-rt-slot="statement"]');
    if (stmtEls && stmtEls.length > 0 && Array.isArray(itemObj.statementDistribution)) {
      var stmtByKey = {};
      for (var sc = 0; sc < itemObj.statementDistribution.length; sc++) {
        var sdItem = itemObj.statementDistribution[sc];
        if (sdItem && sdItem.optionKey !== undefined) stmtByKey[String(sdItem.optionKey)] = sdItem;
      }
      for (var si = 0; si < stmtEls.length; si++) {
        var sEl = stmtEls[si];
        var sKey = sEl.getAttribute('data-eas-rt-stmt-key') || '';
        var sdObj = stmtByKey[sKey];
        if (!sdObj) continue;
        var hasStmtImgs = Array.isArray(sdObj.statementImages) && sdObj.statementImages.length > 0;
        var cleanStmtTxt = String(sdObj.statementLabel || '')
          .replace(/\s*\([^)]*See\s+Exam\s+Booklet\s+PDF[^)]*\)\s*$/i, '')
          .replace(/\s*\(See\s+Exam\s+Booklet\s+PDF\)\s*$/i, '')
          .trim();
        var isStubStmt = !hasStmtImgs && /^(?:statement|item)\s*\d+(?:\.\d+)?$/i.test(cleanStmtTxt);
        if (sdObj.statementRichDoc && !isStubStmt) {
          hydrateRichOrMathInto(sEl, sdObj.statementRichDoc, cleanStmtTxt, courseId, true, hasStmtImgs);
        } else if (!sdObj.statementRichDoc && cleanStmtTxt && !isStubStmt) {
          hydrateRichOrMathInto(sEl, null, cleanStmtTxt, courseId, true, hasStmtImgs);
        }
      }
    }
  }

  function hydrateProjectorRichText(stageHost, itemObj, courseId) {
    hydrateItemRichTextInContainer(stageHost, itemObj, courseId);
  }

  function hydrateQuestionsTabRichText(rootEl, data) {
    if (!rootEl || !data || !Array.isArray(data.itemAnalytics)) return;
    var cards = rootEl.querySelectorAll('.pb-eas-q-card[data-eas-q-idx]');
    for (var i = 0; i < cards.length; i++) {
      var idx = parseInt(cards[i].getAttribute('data-eas-q-idx'), 10);
      if (isFinite(idx) && idx >= 0 && idx < data.itemAnalytics.length) {
        hydrateItemRichTextInContainer(cards[i], data.itemAnalytics[idx], data.courseId);
      }
    }
  }

  var tooltipEl = null;
  function ensureTooltip() {
    if (tooltipEl && document.body.contains(tooltipEl)) return tooltipEl;
    tooltipEl = document.getElementById('pb-eas-global-tooltip');
    if (!tooltipEl) {
      tooltipEl = document.createElement('div');
      tooltipEl.id = 'pb-eas-global-tooltip';
      tooltipEl.className = 'pb-eas-tooltip hidden';
      tooltipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tooltipEl);
    }
    return tooltipEl;
  }

  function showTip(ev, text) {
    var tip = ensureTooltip();
    tip.textContent = String(text || '');
    tip.classList.remove('hidden');
    var rect = tip.getBoundingClientRect();
    var w = Math.max(120, Math.ceil(rect.width || 240));
    var h = Math.max(28, Math.ceil(rect.height || 64));
    var vw = Math.max(320, window.innerWidth || 1024);
    var vh = Math.max(320, window.innerHeight || 768);
    var cx = (ev && typeof ev.clientX === 'number') ? ev.clientX : 120;
    var cy = (ev && typeof ev.clientY === 'number') ? ev.clientY : 120;
    var x = cx + 12;
    var y = cy + 14;
    if (x + w > vw - 8) x = Math.max(8, vw - w - 8);
    if (x < 8) x = 8;
    if (y + h > vh - 8) y = Math.max(8, cy - h - 10);
    if (y < 8) y = 8;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTip() {
    if (tooltipEl) tooltipEl.classList.add('hidden');
  }

  // ==================== PURE-SVG CHART GENERATORS ====================

  function buildHistogramSvg(bins, summary) {
    var list = Array.isArray(bins) ? bins : [];
    var W = 540, H = 234, padL = 36, padR = 16, padT = 44, padB = 34;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxCnt = 1;
    for (var i = 0; i < list.length; i++) {
      if ((list[i].count || 0) > maxCnt) maxCnt = list[i].count;
    }
    var n = list.length || 10;
    var step = plotW / n;
    var barW = Math.max(12, step - 8);

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Score distribution histogram">';
    // Horizontal gridlines (avoid duplicate integer Y-axis ticks when maxCnt < 4)
    var ySteps = Math.min(4, Math.max(1, maxCnt));
    for (var g = 0; g <= ySteps; g++) {
      var gy = padT + plotH - (plotH * g) / ySteps;
      var gv = Math.round((maxCnt * g) / ySteps);
      svg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="#e2e8f0" stroke-width="1"/>';
      svg += '<text x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="10" fill="#64748b">' + gv + '</text>';
    }

    // Bars
    list.forEach(function (bin, idx) {
      var cnt = Number(bin.count) || 0;
      var h = cnt > 0 ? Math.max(4, (cnt / maxCnt) * plotH) : 0;
      var x = padL + idx * step + (step - barW) / 2;
      var y = padT + plotH - h;
      var midPct = ((bin.minPct || 0) + (bin.maxPct || 0)) / 2;
      var fill = bandColor(midPct >= 80 ? 'EXCEEDS' : (midPct >= 65 ? 'PROFICIENT' : (midPct >= 50 ? 'DEVELOPING' : 'NEEDS_SUPPORT')));
      var tip = esc(bin.binLabel + ': ' + cnt + ' student(s)');
      svg += '<rect class="pb-eas-tip-target" tabindex="0" data-tip="' + tip + '" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + barW.toFixed(1) + '" height="' + h.toFixed(1) + '" rx="5" fill="' + fill + '" opacity="0.9"/>';
      if (cnt > 0) {
        svg += '<text x="' + (x + barW / 2).toFixed(1) + '" y="' + (y - 5).toFixed(1) + '" text-anchor="middle" font-size="10" font-weight="700" fill="#0f172a" paint-order="stroke" stroke="#ffffff" stroke-width="3">' + cnt + '</text>';
      }
      // Place boundary tick labels at exact bin left edges so Pass/Mean/Med dashed lines align pixel-accurately with X-axis ticks
      var tickX = padL + idx * step;
      svg += '<text x="' + tickX.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="9" fill="#475569">' + esc(String(bin.minPct) + '%') + '</text>';
    });
    if (n > 0) {
      svg += '<text x="' + (padL + n * step).toFixed(1) + '" y="' + (H - 12) + '" text-anchor="end" font-size="9" fill="#475569">100%</text>';
    }

    // Reference dashed lines: Pass Threshold, Mean, Median (stacked cleanly above bar counts)
    function refLine(pctVal, color, label, labelY) {
      var v = Number(pctVal);
      if (!isFinite(v) || v < 0 || v > 100) return '';
      var rx = padL + (v / 100) * plotW;
      var tx = Math.min(W - padR - 28, Math.max(padL + 28, rx));
      return (
        '<line x1="' + rx.toFixed(1) + '" y1="' + (padT - 14) + '" x2="' + rx.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="' + color + '" stroke-width="1.6" stroke-dasharray="4 3"/>' +
        '<text x="' + tx.toFixed(1) + '" y="' + labelY + '" text-anchor="middle" font-size="9.5" font-weight="700" fill="' + color + '" paint-order="stroke" stroke="#ffffff" stroke-width="3">' + esc(label) + '</text>'
      );
    }
    if (summary && summary.participantCount > 0) {
      svg += refLine(summary.passThresholdPct, '#b45309', 'Pass ' + fmtNum(summary.passThresholdPct, 0) + '%', 11);
      svg += refLine(summary.meanPct, '#0369a1', 'Mean ' + fmtNum(summary.meanPct, 1) + '%', 23);
      if (Math.abs((summary.medianPct || 0) - (summary.meanPct || 0)) >= 4) {
        var medY = Math.abs((summary.medianPct || 0) - (summary.passThresholdPct || 0)) < 14 ? 23 : 11;
        svg += refLine(summary.medianPct, '#4338ca', 'Med ' + fmtNum(summary.medianPct, 1) + '%', medY);
      }
    }
    svg += '</svg>';
    return svg;
  }

  function buildScatterSvg(points, summary) {
    var pts = Array.isArray(points) ? points : [];
    var W = 540, H = 234, padL = 40, padR = 18, padT = 26, padB = 34;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var maxDataMin = 0;
    pts.forEach(function (p) {
      var mins = (Number(p.timeSpentSec) || 0) / 60;
      if (mins > maxDataMin) maxDataMin = mins;
    });
    var maxMin = Math.max(10, Math.ceil(((maxDataMin || 8) * 1.25) / 5) * 5);

    var passY = padT + plotH - ((Number(summary && summary.passThresholdPct) || 60) / 100) * plotH;
    var medMins = ((Number(summary && summary.medianTimeSec) || 0) / 60);
    var medX = medMins > 0 ? (padL + Math.min(0.88, Math.max(0.12, medMins / maxMin)) * plotW) : (padL + plotW / 2);

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Time spent versus score scatter plot">';
    // Grid & Y labels (0, 25, 50, 75, 100%)
    [0, 25, 50, 75, 100].forEach(function (pct) {
      var gy = padT + plotH - (pct / 100) * plotH;
      svg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="#e2e8f0" stroke-width="1"/>';
      svg += '<text x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="#64748b">' + pct + '%</text>';
    });
    // X axis labels
    for (var t = 0; t <= 4; t++) {
      var mv = Math.round((maxMin * t) / 4);
      var gx = padL + (plotW * t) / 4;
      svg += '<text x="' + gx.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="9.5" fill="#64748b">' + mv + 'm</text>';
    }

    // Quadrant guidelines
    svg += '<line x1="' + padL + '" y1="' + passY.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + passY.toFixed(1) + '" stroke="#d97706" stroke-width="1.2" stroke-dasharray="4 3"/>';
    svg += '<line x1="' + medX.toFixed(1) + '" y1="' + padT + '" x2="' + medX.toFixed(1) + '" y2="' + (padT + plotH) + '" stroke="#64748b" stroke-width="1.2" stroke-dasharray="4 3"/>';

    // Quadrant corner tags positioned cleanly away from the vertical dashed median line
    var rightQuadW = (W - padR) - medX;
    var topRightLabelY = rightQuadW < 96 ? (padT - 7) : (padT + 12);
    svg += '<text x="' + (padL + 6) + '" y="' + (padT + 12) + '" font-size="9" font-weight="700" fill="#047857" opacity="0.85" paint-order="stroke" stroke="#ffffff" stroke-width="3">Fast Mastery</text>';
    svg += '<text x="' + (W - padR - 4) + '" y="' + topRightLabelY + '" text-anchor="end" font-size="9" font-weight="700" fill="#0369a1" opacity="0.85" paint-order="stroke" stroke="#ffffff" stroke-width="3">Thorough Mastery</text>';
    svg += '<text x="' + (padL + 6) + '" y="' + (padT + plotH - 5) + '" font-size="9" font-weight="700" fill="#b45309" opacity="0.85" paint-order="stroke" stroke="#ffffff" stroke-width="3">Fast Guesser</text>';
    svg += '<text x="' + (W - padR - 4) + '" y="' + (padT + plotH - 5) + '" text-anchor="end" font-size="9" font-weight="700" fill="#be123c" opacity="0.85" paint-order="stroke" stroke="#ffffff" stroke-width="3">Needs Support</text>';

    var passT = Number(summary && summary.passThresholdPct) || 60;
    var medS = Number(summary && summary.medianTimeSec) || 0;
    pts.forEach(function (p) {
      var mins = (Number(p.timeSpentSec) || 0) / 60;
      var cx = padL + Math.max(0, Math.min(1, mins / maxMin)) * plotW;
      var cy = padT + plotH - (Math.max(0, Math.min(100, Number(p.scorePct) || 0)) / 100) * plotH;
      var quad = (p.scorePct >= passT)
        ? ((p.timeSpentSec <= medS || medS === 0) ? 'Fast Mastery' : 'Thorough Mastery')
        : ((p.timeSpentSec <= medS || medS === 0) ? 'Fast Guesser' : 'Needs Support');
      var tip = esc(maskStudentName(p, p.userId) + ' • ' + fmtNum(p.scorePct, 1) + '% • ' + fmtDur(p.timeSpentSec) + ' • ' + quad);
      svg += '<circle class="pb-eas-tip-target" tabindex="0" data-tip="' + tip + '" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="5.5" fill="' + bandColor(p.bandKey) + '" stroke="#ffffff" stroke-width="1.5"/>';
    });
    svg += '</svg>';
    return svg;
  }

  function buildTrendSvg(compareData, selectedUserId) {
    var exams = (compareData && Array.isArray(compareData.exams)) ? compareData.exams : [];
    var W = 620, H = 220, padL = 40, padR = 24, padT = 20, padB = 38;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var n = exams.length;
    if (n === 0) return '<div class="pb-eas-empty">Select at least 2 exams to plot a cross-exam trend.</div>';

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Cross-exam class mean trend chart">';
    [0, 25, 50, 75, 100].forEach(function (pct) {
      var gy = padT + plotH - (pct / 100) * plotH;
      svg += '<line x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '" stroke="#e2e8f0" stroke-width="1"/>';
      svg += '<text x="' + (padL - 6) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" font-size="9.5" fill="#64748b">' + pct + '%</text>';
    });

    function xFor(i) {
      return n === 1 ? (padL + plotW / 2) : (padL + (i / (n - 1)) * plotW);
    }
    function yFor(pct) {
      return padT + plotH - (Math.max(0, Math.min(100, Number(pct) || 0)) / 100) * plotH;
    }

    // Class mean polyline
    var meanPts = exams.map(function (ex, idx) { return xFor(idx).toFixed(1) + ',' + yFor(ex.meanPct).toFixed(1); }).join(' ');
    svg += '<polyline fill="none" stroke="#0f766e" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="' + meanPts + '"/>';

    exams.forEach(function (ex, idx) {
      var cx = xFor(idx), cy = yFor(ex.meanPct);
      var tip = esc(ex.examCode + ' (' + ex.title + ') • Mean: ' + fmtNum(ex.meanPct, 1) + '% • Median: ' + fmtNum(ex.medianPct, 1) + '% • Pass: ' + fmtNum(ex.passRatePct, 1) + '% (n=' + ex.participantCount + ')');
      svg += '<circle class="pb-eas-tip-target" tabindex="0" data-tip="' + tip + '" cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="5" fill="#0f766e" stroke="#ffffff" stroke-width="2"/>';
      svg += '<text x="' + cx.toFixed(1) + '" y="' + (cy - 9).toFixed(1) + '" text-anchor="middle" font-size="9.5" font-weight="700" fill="#0f766e">' + fmtNum(ex.meanPct, 1) + '%</text>';
      var shortCode = String(ex.examCode || ('E' + (idx + 1))).slice(0, 14);
      svg += '<text x="' + cx.toFixed(1) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="9.5" font-weight="700" fill="#334155">' + esc(shortCode) + '</text>';
    });

    // Optional selected student overlay polyline
    if (selectedUserId && Array.isArray(compareData.studentTrends)) {
      var stu = compareData.studentTrends.find(function (s) { return s.userId === selectedUserId; });
      if (stu && Array.isArray(stu.series)) {
        var validPts = [];
        stu.series.forEach(function (pt, idx) {
          if (pt && pt.scorePct !== null && isFinite(Number(pt.scorePct))) {
            validPts.push({ idx: idx, x: xFor(idx), y: yFor(pt.scorePct), scorePct: Number(pt.scorePct), rank: pt.rank });
          }
        });
        if (validPts.length >= 2) {
          svg += '<polyline fill="none" stroke="#4338ca" stroke-width="2.2" stroke-dasharray="5 3" points="' + validPts.map(function (p) { return p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join(' ') + '"/>';
        }
        validPts.forEach(function (p) {
          var sTip = esc(maskStudentName(stu, stu.userId) + ' • ' + fmtNum(p.scorePct, 1) + '%' + (p.rank ? (' (Rank #' + p.rank + ')') : ''));
          svg += '<circle class="pb-eas-tip-target" tabindex="0" data-tip="' + sTip + '" cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="4.5" fill="#4338ca" stroke="#ffffff" stroke-width="1.5"/>';
        });
      }
    }
    svg += '</svg>';
    return svg;
  }

  // ==================== TAB RENDERERS ====================

  function renderHeader(d) {
    var sm = d.summaryMetrics || {};
    var nP = Number(sm.participantCount) || 0;
    return (
      '<div class="pb-eas-header">' +
        '<div class="pb-eas-header-id">' +
          '<div class="pb-eas-header-badges">' +
            '<span class="pb-eas-code-pill">' + esc(d.examCode || 'EXAM') + '</span>' +
            '<span class="pb-eas-count-pill">' + icon('admin-users', 13) + ' ' + nP + ' Graded Participant' + (nP === 1 ? '' : 's') + '</span>' +
          '</div>' +
          '<h2 class="pb-eas-title">' + esc(d.examTitle || 'Exam Analytics Studio') + '</h2>' +
        '</div>' +
        '<div class="pb-eas-header-actions">' +
          (state.activeTab !== 'growth' ? renderPrivacyToggleHtml() : '') +
          '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="refresh" title="Refresh Analytics">' + icon('refresh-sync', 14) + '<span>Refresh</span></button>' +
          '<div class="pb-eas-menu-wrap">' +
            '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="toggle-csv-menu" aria-haspopup="true" aria-expanded="false">' + icon('export-csv', 14) + '<span>Export CSV</span></button>' +
            '<div class="pb-eas-menu-pop hidden" id="pb-eas-csv-menu" role="menu">' +
              '<button type="button" class="pb-eas-menu-item" role="menuitem" data-eas-action="csv-matrix">' + icon('export-csv', 14) + '<span>Student Score Matrix CSV</span></button>' +
              '<button type="button" class="pb-eas-menu-item" role="menuitem" data-eas-action="csv-items">' + icon('export-csv', 14) + '<span>Item Analysis Report CSV</span></button>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="print-brief" title="Print Class Teaching Brief (A4 PDF)">' + icon('teaching-brief', 14) + '<span>Teaching Brief PDF</span></button>' +
          '<button type="button" class="pb-eas-btn pb-eas-btn--indigo pb-vbtn" data-eas-action="open-projector" title="Anonymous Classroom Projection Mode">' + icon('classroom-project', 14) + '<span>Classroom Projection</span></button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderStandaloneGrowthHeader(d) {
    var roster = getGrowthRoster(d);
    var nS = roster.length;
    var hasReturnExam = Boolean(state.standaloneReturnExamSetId);
    var isInitialGrowthLoad = Boolean(state.growthLoading && nS === 0);
    var countPillText = isInitialGrowthLoad
      ? 'Loading students...'
      : (nS + ' Student' + (nS === 1 ? '' : 's'));
    return (
      '<div class="pb-eas-header pb-eas-header--growth">' +
        '<div class="pb-eas-header-id">' +
          '<div class="pb-eas-header-badges">' +
            '<span class="pb-eas-code-pill">' + icon('student-growth', 14) + '<span>LONGITUDINAL</span></span>' +
            '<span class="pb-eas-count-pill">' + icon('admin-users', 13) + ' ' + countPillText + '</span>' +
          '</div>' +
          '<h2 class="pb-eas-title">Student Growth &amp; Coaching</h2>' +
        '</div>' +
        '<div class="pb-eas-header-actions">' +
          (hasReturnExam
            ? '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="back-to-exam-analytics" title="Return to Exam Analytics">' + icon('back-arrow', 14) + '<span>Back to Exam Analytics</span></button>'
            : '') +
          '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="refresh-growth" title="Refresh Student Growth Data">' + icon('refresh-sync', 14) + '<span>Refresh</span></button>' +
        '</div>' +
      '</div>'
    );
  }

  function renderTabsBar(d) {
    var qCnt = (d.itemAnalytics || []).length;
    var tCnt = (d.topicAnalytics || []).length;
    var sCnt = ((d.studentMatrix && d.studentMatrix.students) || []).length;
    var tabs = [
      { id: 'overview', label: 'Overview', ic: 'score-histogram', badge: '' },
      { id: 'questions', label: 'Questions', ic: 'distractor-alert', badge: String(qCnt) },
      { id: 'topics', label: 'Topics (Blueprint)', ic: 'topic-blueprint', badge: String(tCnt) },
      { id: 'students', label: 'Class Matrix', ic: 'matrix-heatmap', badge: String(sCnt) }
    ];
    return (
      '<div class="pb-eas-tabs" role="tablist" aria-label="Exam Analytics Sections">' +
        tabs.map(function (t) {
          var active = state.activeTab === t.id;
          return (
            '<button type="button" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" class="pb-eas-tab pb-vbtn' + (active ? ' is-active' : '') + '" data-eas-tab="' + t.id + '">' +
              icon(t.ic, 15) +
              '<span>' + esc(t.label) + '</span>' +
              (t.badge ? '<span class="pb-eas-tab-badge">' + esc(t.badge) + '</span>' : '') +
            '</button>'
          );
        }).join('') +
      '</div>'
    );
  }

  function renderOverviewTab(d) {
    var sm = d.summaryMetrics || {};
    var nP = Number(sm.participantCount) || 0;
    var hl = sm.teachingHighlights || {};
    var bands = Array.isArray(d.performanceBands) ? d.performanceBands : [];

    var calloutHtml = '';
    if (nP > 0) {
      var pills = [];
      if (Array.isArray(hl.topMissedItems) && hl.topMissedItems.length > 0) {
        var missedLbl = hl.topMissedItems.map(function (x) { return 'Q' + x.displayOrder + ' (' + fmtNum(x.correctRatePct, 0) + '%)'; }).join(', ');
        pills.push('<button type="button" class="pb-eas-jump-pill is-alert" data-eas-jump="reteach">' + icon('distractor-alert', 13) + '<span>Priority Reteach: ' + esc(missedLbl) + '</span></button>');
      }
      if (Array.isArray(hl.topFlaggedItems) && hl.topFlaggedItems.length > 0) {
        var flagLbl = hl.topFlaggedItems.map(function (x) { return 'Q' + x.displayOrder + ' (' + fmtNum(x.flaggedRatePct, 0) + '%)'; }).join(', ');
        pills.push('<button type="button" class="pb-eas-jump-pill" data-eas-jump="flagged">' + icon('flag-review', 13) + '<span>High Uncertainty Flagged: ' + esc(flagLbl) + '</span></button>');
      }
      if (Array.isArray(hl.qualityAlertItems) && hl.qualityAlertItems.length > 0) {
        pills.push('<button type="button" class="pb-eas-jump-pill is-alert" data-eas-jump="quality">' + icon('psychometric-split', 13) + '<span>' + hl.qualityAlertItems.length + ' Psychometric Alert(s)</span></button>');
      }
      if (hl.weakestTopic && hl.weakestTopic.topicName) {
        pills.push('<button type="button" class="pb-eas-jump-pill is-teal" data-eas-jump="topics">' + icon('topic-blueprint', 13) + '<span>Weakest Topic: ' + esc(hl.weakestTopic.topicName) + ' (' + fmtNum(hl.weakestTopic.avgCorrectPct, 1) + '%)</span></button>');
      }
      if (pills.length > 0) {
        calloutHtml =
          '<div class="pb-eas-callout">' +
            '<div class="pb-eas-callout-head">' + icon('teaching-brief', 14) + '<span>Smart Teaching Action Callout</span></div>' +
            '<div class="pb-eas-callout-pills">' + pills.join('') + '</div>' +
          '</div>';
      }
    }

    var alphaVal = sm.reliabilityAlpha !== null && sm.reliabilityAlpha !== undefined ? fmtNum(sm.reliabilityAlpha, 2) : 'N/A';
    var alphaBandTxt = sm.reliabilityBand ? String(sm.reliabilityBand).replace(/_/g, ' ') : 'Insufficient Data';
    var alphaTip = esc(reliabilityExplain(sm.reliabilityBand));

    var kpiHtml =
      '<div class="pb-eas-kpi-grid">' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl"><span>Participants</span></div>' +
          '<div class="pb-eas-kpi-val">' + nP + '</div>' +
          '<div class="pb-eas-kpi-sub">' + ((d.statusCounts && d.statusCounts.published) || 0) + ' Published • ' + ((d.statusCounts && d.statusCounts.excluded) || 0) + ' Excluded</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl"><span>Mean / Median</span></div>' +
          '<div class="pb-eas-kpi-val">' + fmtNum(sm.meanPct, 1) + '% / ' + fmtNum(sm.medianPct, 1) + '%</div>' +
          '<div class="pb-eas-kpi-sub">SD: ' + fmtNum(sm.stdDevPct, 1) + '%</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl"><span>Pass Rate</span></div>' +
          '<div class="pb-eas-kpi-val">' + fmtNum(sm.passRatePct, 1) + '%</div>' +
          '<div class="pb-eas-kpi-sub">Threshold >= ' + fmtNum(sm.passThresholdPct || 60, 0) + '%</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl"><span>High / Low</span></div>' +
          '<div class="pb-eas-kpi-val">' + fmtNum(sm.highestPct, 1) + '% / ' + fmtNum(sm.lowestPct, 1) + '%</div>' +
          '<div class="pb-eas-kpi-sub">' + esc((d.scoreDistribution && d.scoreDistribution.highestScoreDisplay) || '-') + ' | ' + esc((d.scoreDistribution && d.scoreDistribution.lowestScoreDisplay) || '-') + '</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl"><span>Avg Time</span></div>' +
          '<div class="pb-eas-kpi-val">' + esc(fmtDur(sm.meanTimeSec)) + '</div>' +
          '<div class="pb-eas-kpi-sub">Median: ' + esc(fmtDur(sm.medianTimeSec)) + '</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card pb-eas-tip-target" tabindex="0" data-tip="' + alphaTip + '">' +
          '<div class="pb-eas-kpi-lbl"><span>Reliability (<span style="text-transform:none;">\u03B1</span>)</span>' + icon('reliability-alpha', 14) + '</div>' +
          '<div class="pb-eas-kpi-val">' + esc(alphaVal) + '</div>' +
          '<div class="pb-eas-kpi-sub">' + esc(alphaBandTxt) + '</div>' +
        '</div>' +
      '</div>';

    if (nP === 0) {
      return kpiHtml + '<div class="pb-eas-empty">No eligible graded submissions recorded yet for this examination. Charts and psychometrics will appear automatically once students submit.</div>';
    }

    var activeBins = state.histMode === 'quintile' ? (d.scoreQuintiles || d.scoreHistogram) : d.scoreHistogram;
    var histCard =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('score-histogram', 16) + '<span>Score Distribution</span></h3>' +
          '<div class="pb-eas-pill-group">' +
            '<button type="button" class="pb-eas-btn' + (state.histMode === 'decile' ? ' is-active' : '') + '" data-eas-hist-mode="decile">10 Bins</button>' +
            '<button type="button" class="pb-eas-btn' + (state.histMode === 'quintile' ? ' is-active' : '') + '" data-eas-hist-mode="quintile">5 Quintiles</button>' +
          '</div>' +
        '</div>' +
        '<div class="pb-eas-svg-wrap">' + buildHistogramSvg(activeBins, sm) + '</div>' +
        '<div class="pb-eas-band-bar" role="group" aria-label="Performance bands proportional bar">' +
          bands.map(function (b) {
            if (!b.pctOfClass) return '';
            return '<button type="button" class="pb-eas-band-seg pb-eas-tip-target" aria-label="Filter students by ' + esc(b.label + ', ' + b.count + ' students') + '" data-eas-band-jump="' + esc(b.key) + '" data-tip="' + esc(b.label + ': ' + b.count + ' (' + fmtNum(b.pctOfClass, 1) + '%) — Click to filter students') + '" style="width:' + b.pctOfClass + '%;background:' + bandColor(b.key) + ';"></button>';
          }).join('') +
        '</div>' +
        '<div class="pb-eas-band-grid">' +
          bands.map(function (b) {
            return (
              '<button type="button" class="pb-eas-band-pill" data-eas-band-jump="' + esc(b.key) + '">' +
                '<div class="pb-eas-band-pill-label"><span class="pb-eas-band-dot" style="background:' + bandColor(b.key) + ';"></span><span>' + esc(bandShortLabel(b.key)) + '</span></div>' +
                '<div class="pb-eas-band-pill-val">' + b.count + ' <span class="pb-eas-band-pill-pct">(' + fmtNum(b.pctOfClass, 1) + '%)</span></div>' +
              '</button>'
            );
          }).join('') +
        '</div>' +
      '</div>';

    var scatterCard =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('scatter-time-score', 16) + '<span>Time Spent vs. Score Quadrants</span></h3>' +
          '<span class="pb-eas-card-sub">Hover or tap any point to inspect student quadrant</span>' +
        '</div>' +
        '<div class="pb-eas-svg-wrap">' + buildScatterSvg(d.timeVsScorePoints, sm) + '</div>' +
      '</div>';

    return calloutHtml + kpiHtml + '<div class="pb-eas-grid-2">' + histCard + scatterCard + '</div>';
  }

  function renderQuestionsTab(d) {
    var allItems = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var nP = Number((d.summaryMetrics && d.summaryMetrics.participantCount) || 0);
    if (allItems.length === 0) {
      return '<div class="pb-eas-empty">No item-level analytics available yet.</div>';
    }

    var reteachCnt = allItems.filter(function (x) { return x.correctRatePct < 50; }).length;
    var flaggedCnt = allItems.filter(function (x) { return x.flaggedRatePct >= 20; }).length;
    var qualityCnt = allItems.filter(function (x) { return x.qualityFlag === 'CHECK_KEY' || x.qualityFlag === 'LOW_DISCRIMINATION'; }).length;

    var filtered = allItems.filter(function (it) {
      if (state.qFilter === 'RETEACH' && !(it.correctRatePct < 50)) return false;
      if (state.qFilter === 'FLAGGED' && !(it.flaggedRatePct >= 20)) return false;
      if (state.qFilter === 'QUALITY' && !(it.qualityFlag === 'CHECK_KEY' || it.qualityFlag === 'LOW_DISCRIMINATION')) return false;
      if (state.qSearch) {
        var hay = ('Q' + it.displayOrder + ' ' + it.questionCode + ' ' + it.title + ' ' + it.stemPreview + ' ' + (it.topicTags || []).join(' ')).toLowerCase();
        if (hay.indexOf(state.qSearch.toLowerCase()) === -1) return false;
      }
      return true;
    }).slice();

    filtered.sort(function (a, b) {
      if (state.qSort === 'MISSED') return a.correctRatePct - b.correctRatePct;
      if (state.qSort === 'FLAGGED') return b.flaggedRatePct - a.flaggedRatePct;
      if (state.qSort === 'DISC') {
        var da = a.pointBiserial !== null ? a.pointBiserial : 99;
        var db = b.pointBiserial !== null ? b.pointBiserial : 99;
        return da - db;
      }
      return (a.displayOrder || 0) - (b.displayOrder || 0);
    });

    var toolbar =
      '<div class="pb-eas-q-toolbar">' +
        '<div class="pb-eas-pill-group">' +
          '<button type="button" class="pb-eas-btn' + (state.qFilter === 'ALL' ? ' is-active' : '') + '" data-eas-q-filter="ALL">All Items (' + allItems.length + ')</button>' +
          '<button type="button" class="pb-eas-btn' + (state.qFilter === 'RETEACH' ? ' is-active' : '') + '" data-eas-q-filter="RETEACH">Needs Reteach &lt; 50% (' + reteachCnt + ')</button>' +
          '<button type="button" class="pb-eas-btn' + (state.qFilter === 'FLAGGED' ? ' is-active' : '') + '" data-eas-q-filter="FLAGGED">Most Flagged &gt;= 20% (' + flaggedCnt + ')</button>' +
          '<button type="button" class="pb-eas-btn' + (state.qFilter === 'QUALITY' ? ' is-active' : '') + '" data-eas-q-filter="QUALITY">Quality Alert (' + qualityCnt + ')</button>' +
        '</div>' +
        '<div class="pb-eas-q-controls-row">' +
          '<input type="search" id="pb-eas-q-search" class="form-input pb-eas-q-search-input" value="' + esc(state.qSearch) + '" placeholder="Search question or topic..."/>' +
          '<select id="pb-eas-q-sort" class="form-input pb-eas-q-sort-select" aria-label="Sort questions">' +
            '<option value="ORDER"' + (state.qSort === 'ORDER' ? ' selected' : '') + '>Sort: Question Order</option>' +
            '<option value="MISSED"' + (state.qSort === 'MISSED' ? ' selected' : '') + '>Sort: Most Missed First</option>' +
            '<option value="FLAGGED"' + (state.qSort === 'FLAGGED' ? ' selected' : '') + '>Sort: Most Flagged First</option>' +
            '<option value="DISC"' + (state.qSort === 'DISC' ? ' selected' : '') + '>Sort: Lowest Discrimination</option>' +
          '</select>' +
        '</div>' +
      '</div>';

    var cardsHtml = filtered.length === 0
      ? '<div class="pb-eas-empty">No questions match the current filter.</div>'
      : '<div class="pb-eas-q-list">' + filtered.map(function (it) {
          var origIdx = allItems.indexOf(it);
          var accPct = Number(it.correctRatePct) || 0;
          var sevCls = accPct < 50 ? ' is-hard' : (accPct < 80 ? ' is-warn' : '');
          var diffCls = accPct >= 80 ? 'is-good' : (accPct >= 50 ? 'is-warn' : 'is-danger');
          var discLabel = nP < 6
            ? 'Disc: Small N (<6)'
            : ('D=' + (it.discriminationIndex !== null ? fmtNum(it.discriminationIndex, 2) : 'N/A') + ' | r=' + (it.pointBiserial !== null ? fmtNum(it.pointBiserial, 2) : 'N/A'));
          var discCls = it.qualityFlag === 'CHECK_KEY'
            ? 'is-danger'
            : (it.qualityFlag === 'LOW_DISCRIMINATION' ? 'is-warn' : (it.qualityFlag === 'GOOD' ? 'is-good' : ''));
          var alertPill = it.qualityFlag === 'CHECK_KEY'
            ? '<span class="pb-eas-mpill is-danger">' + icon('distractor-alert', 12) + ' Check Key / Ambiguous</span>'
            : '';

          var bodyBars = '';
          if (Array.isArray(it.choiceDistribution) && it.choiceDistribution.length > 0) {
            bodyBars = '<div class="pb-eas-choice-bars">' + it.choiceDistribution.map(function (ch) {
              var fillCls = ch.optionKey === 'UNANSWERED'
                ? 'is-unanswered'
                : (ch.isCorrect ? 'is-correct' : (ch.isTopMisconception ? 'is-misconception' : ''));
              var itemToneCls = ch.isCorrect ? ' is-correct-choice' : (ch.isTopMisconception ? ' is-misconception-choice' : '');
              var inlineTags = (ch.isCorrect || ch.isTopMisconception)
                ? '<span class="pb-eas-choice-badges-inline">' +
                    (ch.isCorrect ? '<span class="pb-eas-key-tag">Key</span>' : '') +
                    (ch.isTopMisconception ? '<span class="pb-eas-misc-tag">Top Misconception</span>' : '') +
                  '</span>'
                : '';
              var optThumbsHtml = (Array.isArray(ch.optionImages) && ch.optionImages.length > 0)
                ? '<div class="pb-eas-choice-thumbs">' + ch.optionImages.map(function (im) { return renderImageMarkup(im, d.courseId, 'pb-eas-choice-thumb'); }).join('') + '</div>'
                : '';
              return (
                '<div class="pb-eas-choice-item' + itemToneCls + '">' +
                  '<div class="pb-eas-choice-top">' +
                    '<div class="pb-eas-choice-lbl">' +
                      '<span class="pb-eas-choice-key-badge' + (ch.isCorrect ? ' is-correct' : '') + '">' + esc(ch.optionKey) + '</span>' +
                      '<span class="pb-eas-choice-lbl-text"><span class="pb-eas-choice-opt-body" data-eas-rt-slot="option" data-eas-rt-opt-key="' + esc(ch.optionKey) + '">' + esc(ch.optionLabel || ch.optionKey) + '</span>' + inlineTags + optThumbsHtml + '</span>' +
                    '</div>' +
                    '<div class="pb-eas-choice-val">' + fmtNum(ch.pct, 1) + '% (' + (ch.count || 0) + ')</div>' +
                  '</div>' +
                  '<div class="pb-eas-choice-track"><div class="pb-eas-choice-fill ' + fillCls + '" style="width:' + Math.min(100, Math.max(0, Number(ch.pct) || 0)) + '%;"></div></div>' +
                '</div>'
              );
            }).join('') + '</div>';
          } else if (it.questionType === 'COMPLEX_MULTIPLE_CHOICE' && Array.isArray(it.statementDistribution) && it.statementDistribution.length > 0) {
            var tab2StmtRows = it.statementDistribution.map(function (sd) {
              var yesIsCorr = sd.correctDecision === 'YES';
              var accCls = sd.correctPct >= 80 ? 'is-good' : (sd.correctPct >= 50 ? 'is-warn' : 'is-danger');
              var wrongIsHigh = (yesIsCorr ? sd.noPct : sd.yesPct) >= 50;
              var yesSegCls = yesIsCorr ? 'is-correct' : (wrongIsHigh ? 'is-misconception' : 'is-wrong');
              var noSegCls = !yesIsCorr ? 'is-correct' : (wrongIsHigh ? 'is-misconception' : 'is-wrong');
              var stmtThumbsHtml = (Array.isArray(sd.statementImages) && sd.statementImages.length > 0)
                ? '<div class="pb-eas-choice-thumbs">' + sd.statementImages.map(function (im) { return renderImageMarkup(im, d.courseId, 'pb-eas-choice-thumb'); }).join('') + '</div>'
                : '';
              return (
                '<div class="pb-eas-tab2-stmt-row">' +
                  '<div class="pb-eas-tab2-stmt-top">' +
                    '<div class="pb-eas-tab2-stmt-lbl">' +
                      '<span class="pb-eas-tab2-stmt-num">' + esc(sd.subNumber) + '</span>' +
                      '<span class="pb-eas-tab2-stmt-text" data-eas-rt-slot="statement" data-eas-rt-stmt-key="' + esc(sd.optionKey) + '">' + esc(sd.statementLabel || ('Statement ' + sd.subNumber)) + '</span>' +
                      stmtThumbsHtml +
                    '</div>' +
                    '<div class="pb-eas-tab2-stmt-badges">' +
                      '<span class="pb-eas-key-tag pb-eas-tab2-stmt-key">' + icon('check', 11) + '<span>Key: ' + (yesIsCorr ? 'Yes' : 'No') + '</span></span>' +
                      '<span class="pb-eas-mpill ' + accCls + '">' + fmtNum(sd.correctPct, 1) + '%</span>' +
                    '</div>' +
                  '</div>' +
                  '<div class="pb-eas-tab2-stmt-stats">' +
                    '<span class="' + (yesIsCorr ? 'is-key-txt' : '') + '">Yes: ' + fmtNum(sd.yesPct, 1) + '% (' + (sd.yesCount || 0) + ')</span>' +
                    '<span class="' + (!yesIsCorr ? 'is-key-txt' : '') + '">No: ' + fmtNum(sd.noPct, 1) + '% (' + (sd.noCount || 0) + ')</span>' +
                    ((sd.unansweredCount || 0) > 0 ? '<span class="is-skip-txt">Skipped: ' + fmtNum(sd.unansweredPct, 1) + '% (' + sd.unansweredCount + ')</span>' : '') +
                  '</div>' +
                  '<div class="pb-eas-tab2-stmt-seg" role="img" aria-label="Statement ' + esc(sd.subNumber) + ' Yes ' + fmtNum(sd.yesPct, 1) + '% No ' + fmtNum(sd.noPct, 1) + '%">' +
                    (sd.yesPct > 0 ? '<span class="pb-eas-tab2-seg-fill ' + yesSegCls + '" style="width:' + Math.min(100, Math.max(0, Number(sd.yesPct) || 0)) + '%;"></span>' : '') +
                    (sd.noPct > 0 ? '<span class="pb-eas-tab2-seg-fill ' + noSegCls + '" style="width:' + Math.min(100, Math.max(0, Number(sd.noPct) || 0)) + '%;"></span>' : '') +
                    (sd.unansweredPct > 0 ? '<span class="pb-eas-tab2-seg-fill is-skipped" style="width:' + Math.min(100, Math.max(0, Number(sd.unansweredPct) || 0)) + '%;"></span>' : '') +
                  '</div>' +
                '</div>'
              );
            }).join('');
            var cmcBuckets = Array.isArray(it.scoreBuckets) ? it.scoreBuckets : [];
            var cmcSummaryPills = cmcBuckets.map(function (bk) {
              var bCls = bk.label === 'Full Credit' ? 'is-good' : (bk.label === 'Partial Credit' ? 'is-warn' : (bk.label === 'Zero Credit' ? 'is-danger' : ''));
              return '<span class="pb-eas-mpill ' + bCls + '">' + esc(bk.label) + ': ' + fmtNum(bk.pct, 1) + '% (' + (bk.count || 0) + ')</span>';
            }).join('');
            bodyBars =
              '<div class="pb-eas-tab2-stmt-kicker">' + icon('complex-mc', 15) + '<span>Sub-Statement Yes / No Breakdown</span></div>' +
              '<div class="pb-eas-tab2-stmt-list">' + tab2StmtRows + '</div>' +
              '<div class="pb-eas-tab2-stmt-summary">' + cmcSummaryPills + '</div>';
            if (Array.isArray(it.topCommonAnswers) && it.topCommonAnswers.length > 0) {
              bodyBars += '<div style="font-size:0.74rem;color:#475569;margin-top:4px;"><strong>Top Responses:</strong> ' +
                it.topCommonAnswers.map(function (ca) { return '<code>' + esc(ca.text) + '</code> (' + ca.count + ')'; }).join(' &middot; ') +
              '</div>';
            }
          } else {
            var buckets = Array.isArray(it.scoreBuckets) ? it.scoreBuckets : [];
            bodyBars = '<div class="pb-eas-choice-bars">' + buckets.map(function (bk) {
              var fCls = bk.label === 'Full Credit' ? 'is-correct' : (bk.label === 'Zero Credit' ? 'is-misconception' : 'is-unanswered');
              return (
                '<div class="pb-eas-choice-item">' +
                  '<div class="pb-eas-choice-top">' +
                    '<div class="pb-eas-choice-lbl"><span class="pb-eas-choice-lbl-text">' + esc(bk.label) + '</span></div>' +
                    '<div class="pb-eas-choice-val">' + fmtNum(bk.pct, 1) + '% (' + (bk.count || 0) + ')</div>' +
                  '</div>' +
                  '<div class="pb-eas-choice-track"><div class="pb-eas-choice-fill ' + fCls + '" style="width:' + Math.min(100, Math.max(0, Number(bk.pct) || 0)) + '%;"></div></div>' +
                '</div>'
              );
            }).join('') + '</div>';
            if (Array.isArray(it.topCommonAnswers) && it.topCommonAnswers.length > 0) {
              bodyBars += '<div style="font-size:0.74rem;color:#475569;margin-top:4px;"><strong>Top Responses:</strong> ' +
                it.topCommonAnswers.map(function (ca) { return '<code>' + esc(ca.text) + '</code> (' + ca.count + ')'; }).join(' &middot; ') +
              '</div>';
            }
          }

          return (
            '<div class="pb-eas-q-card' + sevCls + '" data-eas-q-idx="' + origIdx + '">' +
              '<div class="pb-eas-q-head">' +
                '<div class="pb-eas-q-head-meta">' +
                  '<strong class="pb-eas-q-num-title">Q' + it.displayOrder + '</strong>' +
                  '<span class="pb-eas-mpill">' + esc(formatQuestionTypeLabel(it.questionType)) + '</span>' +
                  (it.topicTags || []).map(function (t) { return '<span class="pb-eas-mpill is-indigo">' + esc(t) + '</span>'; }).join('') +
                  (it.questionCode ? '<span class="pb-eas-q-code-sub" title="Internal ID: ' + esc(it.questionCode) + '">' + esc(it.questionCode) + '</span>' : '') +
                '</div>' +
                '<button type="button" class="pb-eas-btn pb-eas-btn--indigo pb-vbtn" data-eas-project-q="' + origIdx + '">' + icon('classroom-project', 13) + '<span>Project for Class</span></button>' +
              '</div>' +
              ((it.stemPreview || it.stemRichDoc) ? '<div class="pb-eas-q-stem" data-eas-rt-slot="stem">' + esc(it.stemPreview || it.stemFull || '') + '</div>' : '') +
              '<div class="pb-eas-metric-pills">' +
                '<span class="pb-eas-mpill ' + diffCls + '">Correct: ' + fmtNum(it.correctRatePct, 1) + '% (p=' + fmtNum(it.difficultyIndex, 2) + ')</span>' +
                '<span class="pb-eas-mpill ' + discCls + '">' + icon('psychometric-split', 12) + ' ' + esc(discLabel) + '</span>' +
                '<span class="pb-eas-mpill' + (it.flaggedRatePct >= 20 ? ' is-warn' : '') + '">Flagged: ' + fmtNum(it.flaggedRatePct, 1) + '% (' + (it.flaggedCount || 0) + ')</span>' +
                '<span class="pb-eas-mpill">Avg: ' + esc(it.averagePointsDisplay || '-') + '</span>' +
                alertPill +
              '</div>' +
              bodyBars +
            '</div>'
          );
        }).join('') + '</div>';

    return toolbar + cardsHtml;
  }

  function renderTopicsTab(d) {
    var topics = Array.isArray(d.topicAnalytics) ? d.topicAnalytics : [];
    var students = (d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    if (topics.length === 0) {
      return '<div class="pb-eas-empty">No topic blueprint data available yet.</div>';
    }

    var barCard =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('topic-blueprint', 16) + '<span>Topic Mastery Breakdown (Weakest to Strongest)</span></h3>' +
          '<span class="pb-eas-card-sub">Based on MyTCAS Bio Blueprint topic tags</span>' +
        '</div>' +
        '<div class="pb-eas-choice-bars">' +
          topics.map(function (t) {
            return (
              '<div class="pb-inline-callout-subtle" style="display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:10px;">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">' +
                  '<strong style="font-size:0.84rem;color:var(--pb-text-primary, #0f172a);">' + esc(t.topicName) + ' <span style="font-weight:600;color:var(--pb-text-muted, #64748b);">(' + t.itemCount + ' item' + (t.itemCount === 1 ? '' : 's') + ')</span></strong>' +
                  '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' +
                    '<span class="pb-eas-mpill is-warn">Suggested Reteach Focus: ' + fmtNum(t.suggestedReteachWeightPct, 1) + '%</span>' +
                    '<span class="pb-eas-mpill" style="background:' + bandColor(t.bandKey) + ';color:#ffffff;">' + fmtNum(t.avgCorrectPct, 1) + '%</span>' +
                  '</div>' +
                '</div>' +
                '<div class="pb-eas-choice-track" style="height:12px;"><div class="pb-eas-choice-fill" style="width:' + Math.min(100, Math.max(0, Number(t.avgCorrectPct) || 0)) + '%;background:' + bandColor(t.bandKey) + ';"></div></div>' +
                (t.hardestQuestionCodes && t.hardestQuestionCodes.length > 0
                  ? '<div style="font-size:0.72rem;color:#64748b;">Hardest items: ' + esc(t.hardestQuestionCodes.join(' • ')) + '</div>'
                  : '') +
              '</div>'
            );
          }).join('') +
        '</div>' +
      '</div>';

    var heatCard = '';
    if (students.length > 0) {
      heatCard =
        '<div class="pb-eas-card">' +
          '<div class="pb-eas-card-head">' +
            '<h3 class="pb-eas-card-title">' + icon('matrix-heatmap', 16) + '<span>Student x Topic Mastery Heatmap</span></h3>' +
            '<span class="pb-eas-card-sub">Click any student name to open their drill-down report</span>' +
          '</div>' +
          '<div class="pb-eas-matrix-wrap" role="region" aria-label="Scrollable results table" tabindex="0">' +
            '<table class="pb-eas-matrix-table pb-eas-topic-heatmap-table">' +
              '<thead><tr><th class="is-sticky-col">Student</th>' +
                topics.map(function (t) { return '<th class="pb-eas-topic-th" title="' + esc(t.topicName) + '">' + esc(t.topicName) + '</th>'; }).join('') +
              '</tr></thead>' +
              '<tbody>' +
                '<tr class="pb-eas-avg-row"><td class="is-sticky-col">Class Avg %</td>' +
                  topics.map(function (t) { return '<td>' + fmtNum(t.avgCorrectPct, 0) + '%</td>'; }).join('') +
                '</tr>' +
                students.map(function (stu, sIdx) {
                  return '<tr><td class="is-sticky-col"><button type="button" class="pb-eas-stu-link" data-eas-open-stu="' + sIdx + '">' + esc(maskStudentName(stu, stu.userId, sIdx)) + '</button></td>' +
                    topics.map(function (t) {
                      var val = stu.topicPctMap && stu.topicPctMap[t.topicName] !== undefined ? stu.topicPctMap[t.topicName] : null;
                      if (val === null) return '<td class="pb-eas-muted-dash">-</td>';
                      var bg = val >= 80 ? '#d1fae5' : (val >= 65 ? '#ccfbf1' : (val >= 50 ? '#fef3c7' : '#ffe4e6'));
                      var fg = val >= 80 ? '#065f46' : (val >= 65 ? '#0f766e' : (val >= 50 ? '#92400e' : '#be123c'));
                      return '<td style="background:' + bg + ';color:' + fg + ';font-weight:700;">' + fmtNum(val, 0) + '%</td>';
                    }).join('') +
                  '</tr>';
                }).join('') +
              '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>';
    }

    return barCard + heatCard;
  }

  function renderStudentsAndCompareTab(d) {
    var subBar =
      '<div class="pb-eas-toolbar">' +
        '<div class="pb-eas-pill-group">' +
          '<button type="button" class="pb-eas-btn pb-vbtn' + (state.stuSubTab === 'heatmap' ? ' is-active' : '') + '" data-eas-stu-sub="heatmap">' + icon('matrix-heatmap', 14) + '<span>Class Heatmap</span></button>' +
          '<button type="button" class="pb-eas-btn pb-vbtn' + (state.stuSubTab === 'compare' ? ' is-active' : '') + '" data-eas-stu-sub="compare">' + icon('cross-exam-trend', 14) + '<span>Cross-Exam Trend</span></button>' +
        '</div>' +
      '</div>';

    if (state.stuSubTab === 'compare') {
      return subBar + renderCrossExamCompareSubTab(d);
    }

    var students = (d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    if (students.length === 0) {
      return subBar + '<div class="pb-eas-empty">No eligible student attempts to display in the class matrix yet.</div>';
    }

    var filteredStu = students.filter(function (stu, sIdx) {
      if (state.stuBandFilter !== 'ALL' && stu.bandKey !== state.stuBandFilter) return false;
      if (state.stuSearch) {
        var dispName = maskStudentName(stu, stu.userId, sIdx);
        var dispUser = maskUsername(stu.username);
        var hay = (dispName + ' ' + dispUser).toLowerCase();
        if (hay.indexOf(state.stuSearch.toLowerCase()) === -1) return false;
      }
      return true;
    });

    var filterBar =
      '<div class="pb-eas-toolbar">' +
        '<div class="pb-eas-pill-group">' +
          ['ALL', 'EXCEEDS', 'PROFICIENT', 'DEVELOPING', 'NEEDS_SUPPORT'].map(function (bk) {
            var lbl = bk === 'ALL' ? ('All (' + students.length + ')') : bandShortLabel(bk);
            return '<button type="button" class="pb-eas-btn' + (state.stuBandFilter === bk ? ' is-active' : '') + '" data-eas-stu-band="' + bk + '">' + esc(lbl) + '</button>';
          }).join('') +
        '</div>' +
        '<input type="search" id="pb-eas-stu-search" class="form-input" value="' + esc(state.stuSearch) + '" placeholder="Search student name..." style="width:190px;padding:5px 10px;font-size:0.78rem;min-height:32px;"/>' +
      '</div>';

    var matrixLegend =
      '<div class="pb-eas-matrix-legend" role="note" aria-label="Class matrix symbol legend">' +
        '<span><span class="pb-eas-legend-sym is-correct">\u2713</span> Correct</span>' +
        '<span><span class="pb-eas-legend-sym is-partial">~</span> Partial</span>' +
        '<span><span class="pb-eas-legend-sym is-wrong">\u00D7</span> Wrong</span>' +
        '<span><span class="pb-eas-legend-sym is-unanswered">-</span> Unanswered</span>' +
        '<span><span class="pb-eas-legend-dot" aria-hidden="true"></span> Orange dot = Flagged for Review</span>' +
      '</div>';

    var matrixHtml =
      matrixLegend +
      '<div class="pb-eas-matrix-wrap" role="region" aria-label="Scrollable results table" tabindex="0">' +
        '<table class="pb-eas-matrix-table">' +
          '<thead><tr>' +
            '<th class="is-sticky-col">Student (Rank)</th>' +
            '<th>Score</th>' +
            '<th>Time</th>' +
            items.map(function (it) { return '<th title="' + esc(it.questionCode) + '">Q' + it.displayOrder + '</th>'; }).join('') +
          '</tr></thead>' +
          '<tbody>' +
            '<tr class="pb-eas-avg-row">' +
              '<td class="is-sticky-col">Class Avg %</td>' +
              '<td>' + fmtNum(d.summaryMetrics && d.summaryMetrics.meanPct, 1) + '%</td>' +
              '<td>' + esc(fmtDur(d.summaryMetrics && d.summaryMetrics.meanTimeSec)) + '</td>' +
              items.map(function (it) { return '<td>' + fmtNum(it.correctRatePct, 0) + '%</td>'; }).join('') +
            '</tr>' +
            filteredStu.map(function (stu) {
              var realIdx = students.indexOf(stu);
              var maskedStuName = maskStudentName(stu, stu.userId, realIdx);
              return (
                '<tr>' +
                  '<td class="is-sticky-col">' +
                    '<button type="button" class="pb-eas-stu-link" data-eas-open-stu="' + realIdx + '">#' + stu.rank + ' ' + esc(maskedStuName) + '</button>' +
                  '</td>' +
                  '<td style="font-weight:800;color:' + bandColor(stu.bandKey) + ';">' + fmtNum(stu.scorePct, 1) + '%</td>' +
                  '<td>' + esc(fmtDur(stu.timeSpentSec)) + '</td>' +
                  items.map(function (it) {
                    var cell = stu.cellsByQuestionId && stu.cellsByQuestionId[it.questionId];
                    if (!cell) return '<td class="pb-eas-muted-dash">-</td>';
                    var cls = cell.state === 'CORRECT' ? 'is-correct' : (cell.state === 'PARTIAL' ? 'is-partial' : (cell.state === 'UNANSWERED' ? 'is-unanswered' : 'is-wrong'));
                    var sym = cell.state === 'CORRECT' ? '\u2713' : (cell.state === 'PARTIAL' ? '~' : (cell.state === 'UNANSWERED' ? '-' : '\u00D7'));
                    var tip = esc(maskedStuName + ' • Q' + it.displayOrder + ': ' + cell.selectedSummary + ' (' + cell.awardedDisplay + ')' + (cell.isFlagged ? ' [Flagged]' : ''));
                    return '<td><button type="button" class="pb-eas-cell-btn pb-eas-tip-target ' + cls + '" data-tip="' + tip + '" data-eas-open-stu="' + realIdx + '" aria-label="Q' + it.displayOrder + ' ' + esc(cell.state) + (cell.isFlagged ? ' Flagged' : '') + '">' + sym + (cell.isFlagged ? '<span class="pb-eas-flag-dot" aria-hidden="true"></span>' : '') + '</button></td>';
                  }).join('') +
                '</tr>'
              );
            }).join('') +
          '</tbody>' +
        '</table>' +
      '</div>';

    return subBar + filterBar + matrixHtml;
  }

  function renderCrossExamCompareSubTab(d) {
    var siblings = Array.isArray(d.courseExamsForCompare) ? d.courseExamsForCompare : [];
    if (siblings.length < 2) {
      return '<div class="pb-eas-empty">Cross-Exam Trend requires at least 2 published or closed exams in the same course.</div>';
    }

    var selectorHtml =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('cross-exam-trend', 16) + '<span>Select 2-5 Exams to Compare</span></h3>' +
          '<button type="button" class="pb-eas-btn pb-eas-btn--primary" data-eas-action="run-compare"' + (state.compareLoading ? ' disabled' : '') + '>' + (state.compareLoading ? 'Loading Trend...' : 'Compare Selected Exams') + '</button>' +
        '</div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
          siblings.map(function (ce) {
            var checked = state.compareExamIds.indexOf(ce.examSetId) !== -1;
            return (
              '<label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;border:1px solid ' + (checked ? '#0f766e' : '#cbd5e1') + ';background:' + (checked ? '#f0fdfa' : '#ffffff') + ';font-size:0.78rem;font-weight:700;cursor:pointer;">' +
                '<input type="checkbox" data-eas-compare-chk="' + esc(ce.examSetId) + '"' + (checked ? ' checked' : '') + ' style="accent-color:#0f766e;"/>' +
                '<span>' + esc(ce.examCode) + '</span>' +
              '</label>'
            );
          }).join('') +
        '</div>' +
      '</div>';

    if (state.compareLoading) {
      return selectorHtml + '<div class="pb-eas-empty">Computing multi-exam trends...</div>';
    }
    if (!state.compareData || !Array.isArray(state.compareData.exams) || state.compareData.exams.length === 0) {
      return selectorHtml + '<div class="pb-eas-empty">Choose 2-5 exams above and click "Compare Selected Exams" to plot class mean & student growth trends.</div>';
    }

    var cd = state.compareData;
    var stuOpts = (cd.studentTrends || []).map(function (st, stIdx) {
      return '<option value="' + esc(st.userId) + '"' + (state.compareSelectedUserId === st.userId ? ' selected' : '') + '>' + esc(maskStudentName(st, st.userId, stIdx)) + '</option>';
    }).join('');

    var deltaRows = (cd.studentTrends || []).map(function (st, stIdx) {
      var validScores = (st.series || []).map(function (p) { return p && p.scorePct !== null ? Number(p.scorePct) : null; }).filter(function (v) { return v !== null; });
      var delta = validScores.length >= 2 ? (validScores[validScores.length - 1] - validScores[0]) : null;
      var deltaHtml = delta === null
        ? '<span class="pb-eas-muted-dash">-</span>'
        : '<span style="font-weight:800;color:' + (delta >= 0 ? '#047857' : '#be123c') + ';">' + (delta >= 0 ? '+' : '') + delta.toFixed(1) + '%</span>';
      return (
        '<tr>' +
          '<td class="is-sticky-col" style="font-weight:700;">' +
            '<button type="button" class="pb-eas-growth-link-btn" data-eas-open-growth="' + esc(st.userId) + '" title="Open longitudinal Student Growth profile">' + esc(maskStudentName(st, st.userId, stIdx)) + '</button>' +
          '</td>' +
          (st.series || []).map(function (p) {
            return '<td>' + (p && p.scorePct !== null ? (fmtNum(p.scorePct, 1) + '%') : '-') + '</td>';
          }).join('') +
          '<td>' + deltaHtml + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      selectorHtml +
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('cross-exam-trend', 16) + '<span>Class Mean &amp; Individual Growth Overlay</span></h3>' +
          '<select id="pb-eas-compare-stu-select" class="form-input" style="width:210px;padding:5px 10px;font-size:0.78rem;min-height:32px;">' +
            '<option value="">Overlay Student (Optional)</option>' + stuOpts +
          '</select>' +
        '</div>' +
        '<div class="pb-eas-svg-wrap">' + buildTrendSvg(cd, state.compareSelectedUserId) + '</div>' +
        '<div class="pb-eas-matrix-wrap" role="region" aria-label="Scrollable results table" tabindex="0" style="max-height:280px;">' +
          '<table class="pb-eas-matrix-table">' +
            '<thead><tr><th class="is-sticky-col">Student</th>' +
              cd.exams.map(function (ex) { return '<th>' + esc(ex.examCode) + '</th>'; }).join('') +
              '<th>Delta</th></tr></thead>' +
            '<tbody>' + deltaRows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>'
    );
  }

  // ==================== STUDENT GROWTH (5TH TAB) ====================

  function formatQuadrantLabel(qKey) {
    if (qKey === 'FAST_MASTERY') return 'Fast Mastery';
    if (qKey === 'THOROUGH_MASTERY') return 'Thorough Mastery';
    if (qKey === 'FAST_STRUGGLER') return 'Fast Struggler';
    if (qKey === 'SLOW_STRUGGLER') return 'Slow Struggler';
    return 'Not Available';
  }

  function formatTrendStatusMeta(ts) {
    if (ts === 'ACCELERATING') return { label: 'Accelerating', cls: 'is-good' };
    if (ts === 'STEADY') return { label: 'Steady', cls: 'is-teal' };
    if (ts === 'PLATEAU') return { label: 'Plateau', cls: 'is-warn' };
    if (ts === 'NEEDS_ATTENTION') return { label: 'Needs Attention', cls: 'is-danger' };
    return { label: 'Insufficient Data', cls: 'is-muted' };
  }

  function formatTopicStatusMeta(stKey) {
    if (stKey === 'MASTERED') return { label: 'Mastered', cls: 'is-good' };
    if (stKey === 'IMPROVING') return { label: 'Improving', cls: 'is-teal' };
    if (stKey === 'PRIORITY_RETEACH') return { label: 'Priority Reteach', cls: 'is-danger' };
    if (stKey === 'SLIPPING') return { label: 'Slipping', cls: 'is-warn' };
    return { label: 'Developing', cls: 'is-muted' };
  }

  function growthCellBg(pct) {
    if (pct === null || pct === undefined || !isFinite(Number(pct))) return { bg: '#f8fafc', fg: '#64748b' };
    var p = Number(pct);
    if (p >= 75) return { bg: '#d1fae5', fg: '#065f46' };
    if (p >= 60) return { bg: '#ccfbf1', fg: '#115e59' };
    if (p >= 45) return { bg: '#fef3c7', fg: '#92400e' };
    return { bg: '#ffe4e6', fg: '#9f1239' };
  }

  function buildStudentGrowthSvg(gd, isPrint) {
    var tl = (gd && Array.isArray(gd.timeline)) ? gd.timeline : [];
    if (tl.length === 0) {
      return '<div class="pb-eas-empty">No completed eligible exam attempts recorded for this student in the selected scope.</div>';
    }
    var nPts = tl.length;
    var isDense = nPts >= 11;
    var isMedium = nPts >= 7 && nPts <= 10;
    var W = 720;
    var padL = isDense ? 54 : 46;
    var padR = 44;
    var padT = 30;
    var padB = isDense ? 76 : (isMedium ? 64 : 48);
    var H = 176 + padT + padB;
    var pW = W - padL - padR, pH = H - padT - padB;
    function xAt(i) { return nPts === 1 ? (padL + pW / 2) : (padL + (i / (nPts - 1)) * pW); }
    function yAt(v) { return padT + pH - (Math.max(0, Math.min(100, Number(v) || 0)) / 100) * pH; }

    var grid = '';
    [0, 25, 50, 75, 100].forEach(function (tick) {
      var y = yAt(tick);
      grid += '<line x1="' + padL + '" y1="' + y + '" x2="' + (W - padR) + '" y2="' + y + '" stroke="#e2e8f0" stroke-width="1"/>';
      grid += '<text x="' + (padL - 8) + '" y="' + (y + 3.5) + '" text-anchor="end" font-size="10" fill="#64748b">' + tick + '%</text>';
    });

    var meanPts = [], scorePts = [], pctilePts = [];
    var xLabels = '', dots = '';
    var maxCodeChars = isDense ? 12 : (isMedium ? 12 : 15);
    tl.forEach(function (pt, idx) {
      var x = xAt(idx);
      var yM = yAt(pt.classMeanPct);
      var yS = yAt(pt.scorePct);
      var yP = yAt(pt.percentile);
      meanPts.push(x.toFixed(1) + ',' + yM.toFixed(1));
      scorePts.push(x.toFixed(1) + ',' + yS.toFixed(1));
      pctilePts.push(x.toFixed(1) + ',' + yP.toFixed(1));

      var shortCode = String(pt.examCode || ('Exam ' + (idx + 1)));
      if (shortCode.length > maxCodeChars) shortCode = shortCode.slice(0, maxCodeChars - 1) + '\u2026';
      var baseY = padT + pH;
      var xAnchor = (idx === nPts - 1 && nPts > 1) ? 'end' : 'middle';
      if (isDense) {
        var rotY = baseY + 14;
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + rotY.toFixed(1) + '" transform="rotate(-30 ' + x.toFixed(1) + ' ' + rotY.toFixed(1) + ')" text-anchor="end" font-size="8.8" font-weight="700" fill="#334155">' + esc(shortCode) + '</text>';
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + xAnchor + '" font-size="8" fill="#64748b">#' + pt.rank + '</text>';
      } else if (isMedium) {
        var stagger = (idx % 2 === 1) ? 16 : 0;
        if (stagger > 0) {
          xLabels += '<line x1="' + x.toFixed(1) + '" y1="' + (baseY + 2) + '" x2="' + x.toFixed(1) + '" y2="' + (baseY + 18) + '" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="2,2"/>';
        }
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (baseY + 16 + stagger) + '" text-anchor="' + xAnchor + '" font-size="9" font-weight="700" fill="#334155">' + esc(shortCode) + '</text>';
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (baseY + 28 + stagger) + '" text-anchor="' + xAnchor + '" font-size="8.2" fill="#64748b">#' + pt.rank + '/' + pt.participantCount + '</text>';
      } else {
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (baseY + 18) + '" text-anchor="' + xAnchor + '" font-size="9.5" font-weight="700" fill="#334155">' + esc(shortCode) + '</text>';
        xLabels += '<text x="' + x.toFixed(1) + '" y="' + (baseY + 31) + '" text-anchor="' + xAnchor + '" font-size="8.5" fill="#64748b">#' + pt.rank + '/' + pt.participantCount + '</text>';
      }

      var tipTxt = esc(pt.examCode + ' (' + (pt.dateBkk || '-') + ')\nRaw Score: ' + fmtNum(pt.scorePct, 1) + '%\nClass Mean: ' + fmtNum(pt.classMeanPct, 1) + '%\nPercentile: ' + fmtNum(pt.percentile, 1) + 'th (Rank #' + pt.rank + '/' + pt.participantCount + ')\nTime: ' + fmtDur(pt.timeSpentSec));
      var tipCls = isPrint ? '' : ' class="pb-eas-tip-target" data-tip="' + tipTxt + '"';
      var focusTipCls = isPrint ? '' : ' class="pb-eas-tip-target" tabindex="0" data-tip="' + tipTxt + '"';
      dots += '<circle cx="' + x.toFixed(1) + '" cy="' + yM.toFixed(1) + '" r="3.5" fill="#64748b" stroke="#ffffff" stroke-width="1.2"' + tipCls + '/>';
      dots += '<circle cx="' + x.toFixed(1) + '" cy="' + yP.toFixed(1) + '" r="4.2" fill="#4338ca" stroke="#ffffff" stroke-width="1.5"' + tipCls + '/>';
      dots += '<circle cx="' + x.toFixed(1) + '" cy="' + yS.toFixed(1) + '" r="5" fill="#0f766e" stroke="#ffffff" stroke-width="1.8"' + focusTipCls + '/>';
    });

    var legend =
      '<g transform="translate(' + padL + ',14)" font-size="10.2" font-weight="700">' +
        '<line x1="0" y1="0" x2="18" y2="0" stroke="#0f766e" stroke-width="2.8"/>' +
        '<circle cx="9" cy="0" r="3" fill="#0f766e"/>' +
        '<text x="23" y="3.5" fill="#0f766e">Student Raw Score %</text>' +
        '<line x1="154" y1="0" x2="172" y2="0" stroke="#4338ca" stroke-width="2.4" stroke-dasharray="5,3"/>' +
        '<circle cx="163" cy="0" r="2.8" fill="#4338ca"/>' +
        '<text x="177" y="3.5" fill="#4338ca">Class Percentile (0-100)</text>' +
        '<line x1="336" y1="0" x2="354" y2="0" stroke="#64748b" stroke-width="2"/>' +
        '<text x="359" y="3.5" fill="#475569">Class Mean %</text>' +
      '</g>';

    return (
      '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Student Growth Dual-Line Trajectory Chart" style="width:100%;height:auto;display:block;font-variant-numeric:tabular-nums;">' +
        legend +
        grid +
        (nPts > 1 ? '<polyline fill="none" stroke="#94a3b8" stroke-width="2" points="' + meanPts.join(' ') + '"/>' : '') +
        (nPts > 1 ? '<polyline fill="none" stroke="#4338ca" stroke-width="2.4" stroke-dasharray="5,4" points="' + pctilePts.join(' ') + '"/>' : '') +
        (nPts > 1 ? '<polyline fill="none" stroke="#0f766e" stroke-width="3" points="' + scorePts.join(' ') + '"/>' : '') +
        dots +
        xLabels +
      '</svg>'
    );
  }

  function loadStudentGrowth(userId, opt_scope) {
    if (typeof state.callbacks.onLoadStudentGrowth !== 'function') {
      state.growthError = 'Student growth callback is not configured.';
      state.growthLoading = false;
      paint();
      return;
    }
    var nextScope = opt_scope || state.growthScope || 'COURSE';
    var nextUser = userId !== undefined && userId !== null ? String(userId) : state.growthUserId;
    state.growthScope = nextScope;
    state.growthUserId = nextUser;
    state.growthLoading = true;
    state.growthError = '';
    var reqId = ++growthReqSeq;
    paint();

    Promise.resolve(state.callbacks.onLoadStudentGrowth({
      studentUserId: nextUser || '',
      courseId: (state.data && state.data.courseId) || '',
      scope: nextScope,
      limit: 15
    })).then(function (gd) {
      if (reqId !== growthReqSeq) return;
      state.growthLoading = false;
      state.growthData = gd || null;
      if (gd && gd.student && gd.student.userId) {
        state.growthUserId = gd.student.userId;
        if (state.mode === 'standalone-growth' && typeof state.callbacks.onStudentChange === 'function') {
          state.callbacks.onStudentChange(gd.student.userId);
        }
      }
      state.growthTopicFilter = 'ALL';
      // Pre-suggest priority reteach/slipping topics in composer only when empty
      if (gd && Array.isArray(gd.topicMatrix) && state.growthSelectedTopics.length === 0) {
        state.growthSelectedTopics = gd.topicMatrix
          .filter(function (t) { return t.status === 'PRIORITY_RETEACH' || t.status === 'SLIPPING'; })
          .slice(0, 3)
          .map(function (t) { return t.topicName; });
      }
      paint();
    }).catch(function (err) {
      if (reqId !== growthReqSeq) return;
      state.growthLoading = false;
      state.growthError = String((err && err.message) || 'Could not load student growth profile.');
      paint();
    });
  }

  function getGrowthRoster(d) {
    if (state.growthData && Array.isArray(state.growthData.roster) && state.growthData.roster.length > 0) {
      return state.growthData.roster;
    }
    var local = (d && d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    return local.map(function (s) {
      return { userId: s.userId, studentName: s.studentName, username: s.username || '' };
    });
  }

  function renderStudentGrowthTab(d) {
    var roster = getGrowthRoster(d);
    var activeUid = state.growthUserId || (roster[0] ? roster[0].userId : '');
    var activeIdx = -1;
    for (var i = 0; i < roster.length; i++) {
      if (roster[i].userId === activeUid) { activeIdx = i; break; }
    }

    var stuOpts = roster.length > 0
      ? roster.map(function (r, rIdx) {
          var dispRName = maskStudentName(r, r.userId, rIdx);
          var dispRUser = maskUsername(r.username);
          return '<option value="' + esc(r.userId) + '"' + (r.userId === activeUid ? ' selected' : '') + '>' + esc(dispRName) + (dispRUser ? ' (' + esc(dispRUser) + ')' : '') + '</option>';
        }).join('')
      : (state.growthLoading
          ? '<option value="">Loading students...</option>'
          : '<option value="">No students available</option>');

    var activeCourseId = (state.data && state.data.courseId) ? String(state.data.courseId) : '';
    var availCourses = (state.growthData && Array.isArray(state.growthData.availableCourses)) ? state.growthData.availableCourses : [];
    var scopeCtrlHtml = '';
    if (state.mode === 'standalone-growth') {
      var courseOptsHtml = '<option value=""' + (state.growthScope !== 'COURSE' || !activeCourseId ? ' selected' : '') + '>All Courses</option>' +
        availCourses.map(function (c) {
          var cid = String(c.courseId || '');
          var cLabel = c.courseCode ? (c.courseCode + ' \u00b7 ' + (c.title || cid)) : (c.title || cid);
          var isSel = (state.growthScope === 'COURSE' && activeCourseId === cid);
          return '<option value="' + esc(cid) + '"' + (isSel ? ' selected' : '') + '>' + esc(cLabel) + '</option>';
        }).join('');
      scopeCtrlHtml =
        '<select id="pb-eas-growth-course-select" class="form-input pb-eas-growth-course-select" aria-label="Filter student growth by course"' + (state.growthLoading ? ' disabled' : '') + '>' +
          courseOptsHtml +
        '</select>';
    } else {
      scopeCtrlHtml =
        '<div class="pb-eas-seg" role="group" aria-label="Growth scope">' +
          '<button type="button" class="pb-eas-seg-btn' + (state.growthScope === 'COURSE' ? ' is-active' : '') + '" data-eas-growth-scope="COURSE">This Course</button>' +
          '<button type="button" class="pb-eas-seg-btn' + (state.growthScope === 'ALL' ? ' is-active' : '') + '" data-eas-growth-scope="ALL">All Courses</button>' +
        '</div>';
    }

    var topBar =
      '<div class="pb-eas-card pb-eas-growth-toolbar">' +
        '<div class="pb-eas-growth-sel-group">' +
          '<button type="button" class="pb-eas-btn" data-eas-growth-nav="-1"' + (activeIdx <= 0 || state.growthLoading ? ' disabled' : '') + ' aria-label="Previous student" title="Previous student">Previous</button>' +
          '<select id="pb-eas-growth-stu-select" class="form-input pb-eas-growth-select" aria-label="Select student for longitudinal growth"' + (state.growthLoading && roster.length === 0 ? ' disabled' : '') + '>' + stuOpts + '</select>' +
          '<button type="button" class="pb-eas-btn" data-eas-growth-nav="1"' + (activeIdx < 0 || activeIdx >= roster.length - 1 || state.growthLoading ? ' disabled' : '') + ' aria-label="Next student" title="Next student">Next</button>' +
          renderPrivacyToggleHtml() +
        '</div>' +
        '<div class="pb-eas-growth-actions">' +
          scopeCtrlHtml +
          '<div class="pb-eas-growth-export-group">' +
            '<label class="pb-eas-growth-goal-chk" title="Include the latest Next Study Goal line in the printed report (private teacher notes are never printed)">' +
              '<input type="checkbox" id="pb-eas-growth-include-goal"' + (state.growthIncludeGoalInPrint ? ' checked' : '') + '/>' +
              '<span>Include Next Study Goal</span>' +
            '</label>' +
            '<button type="button" class="pb-eas-btn pb-eas-btn--primary pb-vbtn" data-eas-action="print-growth-report"' + (roster.length === 0 || !state.growthData || !state.growthData.student || state.growthLoading ? ' disabled' : '') + '>' + icon('student-report', 14) + '<span>Print Growth Report (PDF)</span></button>' +
          '</div>' +
        '</div>' +
      '</div>';

    if (state.growthLoading) {
      return '<div class="pb-eas-growth-wrap">' + topBar + '<div class="pb-eas-empty">Loading longitudinal student growth profile...</div></div>';
    }
    if (state.growthError) {
      return '<div class="pb-eas-growth-wrap">' + topBar + '<div class="pb-eas-empty is-error">' + esc(state.growthError) + '</div></div>';
    }
    if (!state.growthData || !state.growthData.student) {
      return '<div class="pb-eas-growth-wrap">' + topBar + '<div class="pb-eas-empty">Select a student above to inspect longitudinal performance, topic mastery trends, calibration, and private coaching notes.</div></div>';
    }

    var gd = state.growthData;
    var sm = gd.summary || {};
    var tl = Array.isArray(gd.timeline) ? gd.timeline : [];
    var tMatrix = Array.isArray(gd.topicMatrix) ? gd.topicMatrix : [];
    var qtList = Array.isArray(gd.questionTypeProfile) ? gd.questionTypeProfile : [];
    var diffList = Array.isArray(gd.difficultyProfile) ? gd.difficultyProfile : [];
    var bp = gd.behaviorProfile || {};
    var notes = Array.isArray(gd.coachingNotes) ? gd.coachingNotes : [];
    var trMeta = formatTrendStatusMeta(sm.trendStatus);

    var deltaText = sm.latestDeltaPct !== null && sm.latestDeltaPct !== undefined
      ? ((Number(sm.latestDeltaPct) >= 0 ? '+' : '') + fmtNum(sm.latestDeltaPct, 1) + '% vs prior')
      : 'Need 2+ exams';
    if (tl.length >= 3 && sm.latestDeltaPct !== null && sm.latestDeltaPct !== undefined) {
      var tailSpan = Math.round((Number(tl[tl.length - 1].scorePct) - Number(tl[Math.max(0, tl.length - 3)].scorePct)) * 10) / 10;
      deltaText = ((Number(sm.latestDeltaPct) >= 0 ? '+' : '') + fmtNum(sm.latestDeltaPct, 1) + '% vs prior \u00B7 ' + (tailSpan >= 0 ? '+' : '') + fmtNum(tailSpan, 1) + '% (3-exam)');
    }
    var avgAnsPct = Math.max(0, Math.min(100, Math.round((100 - (Number(bp.avgUnansweredPct) || 0)) * 10) / 10));

    // Section 2: 4-Card KPI Strip
    var kpiHtml =
      '<div class="pb-eas-growth-kpi-grid">' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl">Cumulative Average</div>' +
          '<div class="pb-eas-kpi-val" style="color:#0f766e;">' + fmtNum(sm.avgScorePct, 1) + '%</div>' +
          '<div class="pb-eas-kpi-sub">Across ' + (sm.examsTaken || 0) + ' of ' + (sm.totalExamsInScope || 0) + ' Exams</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl">Growth Momentum</div>' +
          '<div class="pb-eas-kpi-val"><span class="pb-eas-growth-pill ' + trMeta.cls + '">' + esc(trMeta.label) + '</span></div>' +
          '<div class="pb-eas-kpi-sub">' + esc(deltaText) + '</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl">Avg Class Percentile</div>' +
          '<div class="pb-eas-kpi-val" style="color:#4338ca;">' + fmtNum(sm.avgPercentile, 0) + 'th</div>' +
          '<div class="pb-eas-kpi-sub">Avg Z-Score: ' + (Number(sm.avgZScore) >= 0 ? '+' : '') + fmtNum(sm.avgZScore, 2) + '</div>' +
        '</div>' +
        '<div class="pb-eas-kpi-card">' +
          '<div class="pb-eas-kpi-lbl">Completion &amp; Pacing</div>' +
          '<div class="pb-eas-kpi-val">' + fmtNum(avgAnsPct, 1) + '%</div>' +
          '<div class="pb-eas-kpi-sub">Answered &middot; ' + esc(formatQuadrantLabel(bp.latestQuadrant)) + '</div>' +
        '</div>' +
      '</div>';

    // Section 3: Dual-Line Trajectory SVG
    var chartHtml =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('cross-exam-trend', 16) + '<span>Growth Trajectory — Raw Score %, Class Mean &amp; Percentile</span></h3>' +
          '<span class="pb-eas-count-pill">' + esc(maskStudentName(gd.student, gd.student.userId)) + '</span>' +
        '</div>' +
        '<div class="pb-eas-svg-wrap">' + buildStudentGrowthSvg(gd, false) + '</div>' +
      '</div>';

    // Section 4: Topic Mastery Over Time Heatmap
    var topicFilters = [
      { id: 'ALL', label: 'All Topics (' + tMatrix.length + ')' },
      { id: 'PRIORITY_RETEACH', label: 'Priority Reteach' },
      { id: 'IMPROVING', label: 'Improving' },
      { id: 'SLIPPING', label: 'Slipping' },
      { id: 'MASTERED', label: 'Mastered' }
    ];
    var filteredTopics = tMatrix.filter(function (t) {
      return state.growthTopicFilter === 'ALL' || t.status === state.growthTopicFilter;
    });

    var topicTableHtml = filteredTopics.length === 0
      ? '<div class="pb-eas-empty">No topics match the selected filter.</div>'
      : '<div class="pb-eas-matrix-wrap" role="region" aria-label="Scrollable results table" tabindex="0">' +
          '<table class="pb-eas-matrix-table pb-eas-growth-heatmap">' +
            '<thead><tr><th class="is-sticky-col" style="text-align:left;">Topic (Blueprint)</th>' +
              tl.map(function (ex) { return '<th>' + esc(ex.examCode) + '</th>'; }).join('') +
              '<th>Overall</th><th>Trend</th><th>Status</th></tr></thead>' +
            '<tbody>' +
              filteredTopics.map(function (tm) {
                var stm = formatTopicStatusMeta(tm.status);
                var dTxt = tm.deltaPct === null || tm.deltaPct === undefined
                  ? '<span class="pb-eas-muted-dash">-</span>'
                  : '<span style="font-weight:800;color:' + (Number(tm.deltaPct) >= 0 ? '#047857' : '#be123c') + ';">' + (Number(tm.deltaPct) >= 0 ? '+' : '') + fmtNum(tm.deltaPct, 1) + '%</span>';
                return (
                  '<tr>' +
                    '<td class="is-sticky-col" style="text-align:left;font-weight:700;">' + esc(tm.topicName) + '</td>' +
                    (tm.examCells || []).map(function (c) {
                      var col = growthCellBg(c.pct);
                      return '<td style="background:' + col.bg + ';color:' + col.fg + ';font-weight:700;">' + (c.pct !== null ? (fmtNum(c.pct, 0) + '%') : '-') + '</td>';
                    }).join('') +
                    '<td style="font-weight:800;">' + fmtNum(tm.overallPct, 1) + '%</td>' +
                    '<td>' + dTxt + '</td>' +
                    '<td><span class="pb-eas-growth-pill is-sm ' + stm.cls + '">' + esc(stm.label) + '</span></td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';

    var heatmapHtml =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('topic-blueprint', 16) + '<span>Topic Mastery Over Time</span></h3>' +
          '<div class="pb-eas-growth-chips">' +
            topicFilters.map(function (tf) {
              return '<button type="button" class="pb-eas-chip' + (state.growthTopicFilter === tf.id ? ' is-active' : '') + '" data-eas-growth-topic-filter="' + tf.id + '">' + esc(tf.label) + '</button>';
            }).join('') +
          '</div>' +
        '</div>' +
        topicTableHtml +
      '</div>';

    // Section 5: 2-Column Question Type/Difficulty & Pacing/Flagging Calibration
    var qtBarsHtml = qtList.length === 0
      ? '<div style="font-size:0.78rem;color:#64748b;">No item type records yet.</div>'
      : qtList.map(function (q) {
          var shift = Math.round(((Number(q.latestPct) || 0) - (Number(q.earliestPct) || 0)) * 10) / 10;
          return (
            '<div class="pb-eas-growth-bar-row">' +
              '<div class="pb-eas-growth-bar-head">' +
                '<span>' + esc(formatQuestionTypeLabel(q.questionType)) + ' <span style="color:#64748b;font-weight:600;">(' + q.totalItems + ' items)</span></span>' +
                '<span style="font-variant-numeric:tabular-nums;">' + fmtNum(q.overallPct, 1) + '% <span style="color:' + (shift >= 0 ? '#047857' : '#be123c') + ';font-size:0.71rem;">(' + fmtNum(q.earliestPct, 0) + '% &rarr; ' + fmtNum(q.latestPct, 0) + '%)</span></span>' +
              '</div>' +
              '<div class="pb-eas-growth-track"><div style="width:' + Math.max(0, Math.min(100, q.overallPct)) + '%;background:#0f766e;"></div></div>' +
            '</div>'
          );
        }).join('');

    var diffBarsHtml = diffList.map(function (df) {
      var lbl = df.bucket === 'EASY' ? 'Easy (>=75% class)' : (df.bucket === 'MEDIUM' ? 'Medium (45-74%)' : 'Hard (<45%)');
      return (
        '<div class="pb-eas-growth-bar-row">' +
          '<div class="pb-eas-growth-bar-head">' +
            '<span>' + esc(lbl) + ' <span style="color:#64748b;font-weight:600;">(' + df.itemCount + ')</span></span>' +
            '<span style="font-variant-numeric:tabular-nums;">Student ' + fmtNum(df.studentPct, 0) + '% vs Class ' + fmtNum(df.classPct, 0) + '%</span>' +
          '</div>' +
          '<div class="pb-eas-growth-track is-relative">' +
            '<div style="width:' + Math.max(0, Math.min(100, df.studentPct)) + '%;background:' + (df.studentPct >= df.classPct ? '#10b981' : '#f59e0b') + ';"></div>' +
            '<span class="pb-eas-growth-marker" style="left:' + Math.max(0, Math.min(100, df.classPct)) + '%;" title="Class Avg ' + fmtNum(df.classPct, 1) + '%"></span>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    var calibHtml =
      '<div class="pb-eas-growth-2col">' +
        '<div class="pb-eas-card">' +
          '<h3 class="pb-eas-card-title">' + icon('distractor-alert', 16) + '<span>Question Type &amp; Difficulty Profile</span></h3>' +
          '<div class="pb-eas-growth-subhead">By Question Type (Earliest &rarr; Latest Shift)</div>' +
          qtBarsHtml +
          '<div class="pb-eas-growth-subhead" style="margin-top:10px;">By Class Item Difficulty (Line = Class Avg)</div>' +
          diffBarsHtml +
        '</div>' +
        '<div class="pb-eas-card">' +
          '<h3 class="pb-eas-card-title">' + icon('flag-review', 16) + '<span>Pacing &amp; Flagging Calibration</span></h3>' +
          '<div class="pb-eas-growth-quad-shift">' +
            '<div><div class="q-lbl">First Exam</div><div class="q-val">' + esc(formatQuadrantLabel(bp.earliestQuadrant)) + '</div></div>' +
            '<div class="q-arrow">&rarr;</div>' +
            '<div><div class="q-lbl">Latest Exam</div><div class="q-val is-accent">' + esc(formatQuadrantLabel(bp.latestQuadrant)) + '</div></div>' +
          '</div>' +
          '<div class="pb-eas-growth-cal-pills">' +
            '<div class="pb-eas-growth-cal-item"><span>Flagged &amp; Correct</span><strong>' + (bp.flaggedCorrectPct !== null && bp.flaggedCorrectPct !== undefined ? (fmtNum(bp.flaggedCorrectPct, 1) + '%') : '-') + '</strong><small>' + (bp.flaggedTotal || 0) + ' total flagged items (hesitation check)</small></div>' +
            '<div class="pb-eas-growth-cal-item"><span>Unflagged &amp; Wrong</span><strong>' + (bp.unflaggedWrongPct !== null && bp.unflaggedWrongPct !== undefined ? (fmtNum(bp.unflaggedWrongPct, 1) + '%') : '-') + '</strong><small>Overconfidence / careless error check</small></div>' +
            '<div class="pb-eas-growth-cal-item"><span>Avg Unanswered</span><strong>' + fmtNum(bp.avgUnansweredPct, 1) + '%</strong><small>Time pressure indicator across exams</small></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Section 6: Teacher Private Coaching Notes & Next Focus
    var suggestedTopics = tMatrix.slice(0, 8).map(function (t) { return t.topicName; });
    var topicTagsHtml = suggestedTopics.length > 0
      ? '<div class="pb-eas-growth-chips">' +
          suggestedTopics.map(function (tn) {
            var active = state.growthSelectedTopics.indexOf(tn) !== -1;
            return '<button type="button" class="pb-eas-chip' + (active ? ' is-active' : '') + '" data-eas-growth-note-topic="' + esc(tn) + '">' + esc(tn) + '</button>';
          }).join('') +
        '</div>'
      : '';

    var notesListHtml = notes.length === 0
      ? '<div style="font-size:0.78rem;color:#64748b;padding:8px 0;">No coaching notes saved for this student yet.</div>'
      : '<div class="pb-eas-growth-notes-list">' +
          notes.map(function (n) {
            var rawNoteTs = n.createdAtBangkok || n.createdAtUtc || '';
            var fmtNoteTs =
              typeof window !== 'undefined' &&
              window.PBClientCore &&
              typeof window.PBClientCore.formatFriendlyBkkTimestamp === 'function'
                ? window.PBClientCore.formatFriendlyBkkTimestamp(rawNoteTs)
                : { text: rawNoteTs, fullText: rawNoteTs };
            return (
              '<div class="pb-eas-growth-note-card">' +
                '<div class="pb-eas-growth-note-head">' +
                  '<div class="pb-eas-growth-note-meta"' + (fmtNoteTs.fullText ? ' title="' + esc(fmtNoteTs.fullText) + '"' : '') + '>' + esc(fmtNoteTs.text) + '</div>' +
                  '<button type="button" class="pb-eas-growth-note-del" data-eas-delete-note="' + esc(n.noteId) + '" title="Delete coaching note" aria-label="Delete coaching note">' + icon('delete', 14) + '</button>' +
                '</div>' +
                (n.nextGoal ? '<div class="pb-eas-growth-note-goal"><strong>Next Study Goal:</strong> ' + esc(n.nextGoal) + '</div>' : '') +
                '<div class="pb-eas-growth-note-body">' + esc(n.noteText || '') + '</div>' +
                (Array.isArray(n.focusTopics) && n.focusTopics.length > 0
                  ? '<div class="pb-eas-growth-note-tags">' + n.focusTopics.map(function (ft) { return '<span class="pb-eas-growth-tag">' + esc(ft) + '</span>'; }).join('') + '</div>'
                  : '') +
              '</div>'
            );
          }).join('') +
        '</div>';

    var notesHtml =
      '<div class="pb-eas-card">' +
        '<div class="pb-eas-card-head">' +
          '<h3 class="pb-eas-card-title">' + icon('edit', 16) + '<span>Teacher Coaching Notes &amp; Next Focus</span></h3>' +
          '<span class="pb-eas-growth-lock-badge">' + icon('modal-locked', 13) + '<span>Admin Only &mdash; Hidden from Students</span></span>' +
        '</div>' +
        '<div class="pb-eas-growth-note-composer">' +
          '<input type="text" id="pb-eas-growth-next-goal" class="form-input" maxlength="500" placeholder="Next Study Goal (optional — e.g., Review cellular respiration ATP tally before next mock)" value="' + esc(state.growthNextGoal) + '"/>' +
          '<textarea id="pb-eas-growth-note-text" class="form-input" rows="3" maxlength="4000" placeholder="Private coaching observation, strengths, or action plan for this student...">' + esc(state.growthNoteText) + '</textarea>' +
          (topicTagsHtml ? '<div class="pb-eas-growth-subhead">Tag Focus Topics:</div>' + topicTagsHtml : '') +
          '<div style="display:flex;justify-content:flex-end;">' +
            '<button type="button" class="pb-eas-btn pb-eas-btn--primary" data-eas-action="save-growth-note"' + (state.growthSavingNote ? ' disabled' : '') + '>' + icon('check', 14) + '<span>' + (state.growthSavingNote ? 'Saving...' : 'Save Note') + '</span></button>' +
          '</div>' +
        '</div>' +
        notesListHtml +
      '</div>';

    return '<div class="pb-eas-growth-wrap">' + topBar + kpiHtml + chartHtml + heatmapHtml + calibHtml + notesHtml + '</div>';
  }

  function printStudentGrowthReportPdf(d, gd, includeGoal) {
    if (!d || !gd || !gd.student) return;
    var sm = gd.summary || {};
    var tMatrix = Array.isArray(gd.topicMatrix) ? gd.topicMatrix : [];
    var qtList = Array.isArray(gd.questionTypeProfile) ? gd.questionTypeProfile : [];
    var bp = gd.behaviorProfile || {};
    var notes = Array.isArray(gd.coachingNotes) ? gd.coachingNotes : [];
    var trMeta = formatTrendStatusMeta(sm.trendStatus);

    var improvingTopics = tMatrix.filter(function (t) { return t.status === 'IMPROVING' || t.status === 'MASTERED'; }).slice(0, 4);
    var priorityTopics = tMatrix.filter(function (t) { return t.status === 'PRIORITY_RETEACH' || t.status === 'SLIPPING'; }).slice(0, 4);
    var latestGoal = '';
    if (includeGoal) {
      for (var ni = 0; ni < notes.length; ni++) {
        if (notes[ni] && notes[ni].nextGoal) { latestGoal = String(notes[ni].nextGoal); break; }
      }
      if (!latestGoal && state.growthNextGoal) latestGoal = String(state.growthNextGoal).trim();
    }

    var selectedCourseLabel = '';
    if (gd.scope !== 'ALL') {
      var targetCid = String((d && d.courseId) || gd.courseId || '');
      var courseList = Array.isArray(gd.availableCourses) ? gd.availableCourses : [];
      for (var ci = 0; ci < courseList.length; ci++) {
        if (courseList[ci] && String(courseList[ci].courseId) === targetCid) {
          selectedCourseLabel = courseList[ci].courseCode
            ? (courseList[ci].courseCode + ' \u00b7 ' + (courseList[ci].title || ''))
            : String(courseList[ci].title || '');
          break;
        }
      }
    }
    var scopeLbl = gd.scope === 'ALL'
      ? 'All Published Courses'
      : ('Course: ' + (selectedCourseLabel || d.courseName || d.examCode || 'Current Course'));
    // STRICT PRIVACY: Zero other students' names, IDs, or individual scores; NEVER print confidential teacher noteText.
    var html =
      '<div class="pb-eas-print-page">' +
        '<div class="pb-eas-print-header">' +
          '<div class="pb-eas-print-brand">' +
            '<img src="assets/logo.webp" alt="Pattanabhumi Biology" class="pb-eas-print-logo"/>' +
            '<div>' +
              '<div class="pb-eas-print-kicker">Pattanabhumi Biology &middot; Longitudinal Student Growth Report</div>' +
              '<h1 class="pb-eas-print-h1">' + esc(maskStudentName(gd.student, gd.student.userId)) + (maskUsername(gd.student.username) ? ' (' + esc(maskUsername(gd.student.username)) + ')' : '') + '</h1>' +
              '<div class="pb-eas-print-sub">' + esc(scopeLbl) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="pb-eas-print-meta">Exams Analyzed: ' + (sm.examsTaken || 0) + '<br/>Generated: ' + esc(formatNowBkkLabel()) + '</div>' +
        '</div>' +

        '<div class="pb-eas-print-kpi-grid">' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Cumulative Average</div><div class="k-val" style="color:#0f766e;">' + fmtNum(sm.avgScorePct, 1) + '%</div><div class="k-sub">' + (sm.examsTaken || 0) + ' exams taken</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Growth Momentum</div><div class="k-val">' + esc(trMeta.label) + '</div><div class="k-sub">' + (sm.latestDeltaPct !== null ? ((Number(sm.latestDeltaPct) >= 0 ? '+' : '') + fmtNum(sm.latestDeltaPct, 1) + '% vs prior') : 'Single exam') + '</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Avg Class Percentile</div><div class="k-val" style="color:#4338ca;">' + fmtNum(sm.avgPercentile, 0) + 'th</div><div class="k-sub">Avg Z-Score ' + (Number(sm.avgZScore) >= 0 ? '+' : '') + fmtNum(sm.avgZScore, 2) + '</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Pacing Profile</div><div class="k-val">' + esc(formatQuadrantLabel(bp.latestQuadrant)) + '</div><div class="k-sub">Avg Unanswered ' + fmtNum(bp.avgUnansweredPct, 1) + '%</div></div>' +
        '</div>' +

        '<div class="pb-eas-print-section">' +
          '<h2 class="pb-eas-print-h2">Score &amp; Percentile Progression</h2>' +
          buildStudentGrowthSvg(gd, true) +
        '</div>' +

        '<div class="pb-eas-print-section pb-eas-print-2col">' +
          '<div class="pb-eas-print-focus-box">' +
            '<h2 class="pb-eas-print-h2" style="margin-top:0;">Strong &amp; Improving Topics</h2>' +
            (improvingTopics.length > 0
              ? '<ul style="margin:4px 0 0 16px;padding:0;font-size:10px;line-height:1.5;">' + improvingTopics.map(function (t) { return '<li><strong>' + esc(t.topicName) + '</strong>: ' + fmtNum(t.overallPct, 1) + '% (' + esc(formatTopicStatusMeta(t.status).label) + ')</li>'; }).join('') + '</ul>'
              : '<div style="font-size:10px;color:#475569;">Continue building consistency across core topics.</div>') +
          '</div>' +
          '<div class="pb-eas-print-focus-box" style="background:#fff1f2;border-color:#fecdd3;">' +
            '<h2 class="pb-eas-print-h2" style="margin-top:0;color:#9f1239;">Priority Review Topics</h2>' +
            (priorityTopics.length > 0
              ? '<ul style="margin:4px 0 0 16px;padding:0;font-size:10px;line-height:1.5;">' + priorityTopics.map(function (t) { return '<li><strong>' + esc(t.topicName) + '</strong>: ' + fmtNum(t.overallPct, 1) + '% (' + esc(formatTopicStatusMeta(t.status).label) + ')</li>'; }).join('') + '</ul>'
              : '<div style="font-size:10px;color:#475569;">No priority review flags at this time.</div>') +
          '</div>' +
        '</div>' +

        (qtList.length > 0
          ? '<div class="pb-eas-print-section">' +
              '<h2 class="pb-eas-print-h2">Question Type Mastery &amp; Pacing Guidance</h2>' +
              '<table class="pb-eas-print-table"><thead><tr><th>Question Type</th><th>Items</th><th>Earliest %</th><th>Latest %</th><th>Overall %</th></tr></thead><tbody>' +
                qtList.map(function (q) {
                  return '<tr><td><strong>' + esc(formatQuestionTypeLabel(q.questionType)) + '</strong></td><td>' + q.totalItems + '</td><td>' + fmtNum(q.earliestPct, 1) + '%</td><td>' + fmtNum(q.latestPct, 1) + '%</td><td>' + fmtNum(q.overallPct, 1) + '%</td></tr>';
                }).join('') +
              '</tbody></table>' +
            '</div>'
          : '') +

        (latestGoal
          ? '<div class="pb-eas-print-section pb-eas-print-focus-box">' +
              '<h2 class="pb-eas-print-h2" style="margin-top:0;">Next Study Goal</h2>' +
              '<div style="font-size:10.5px;line-height:1.5;color:#0f172a;">' + esc(latestGoal) + '</div>' +
            '</div>'
          : '') +
      '</div>';

    invokeScopedNativePrint(
      'pb-print-student-report',
      safeFilenamePart(maskStudentName(gd.student, gd.student.userId)) + '_Growth_Report',
      html
    );
  }

  // ==================== STUDENT DRILL-DOWN DRAWER & PROJECTOR ====================

  function renderStudentDrawer(d) {
    var students = (d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    if (state.selectedStudentIndex < 0 || state.selectedStudentIndex >= students.length) {
      return '<div class="pb-eas-drawer-backdrop hidden" id="pb-eas-student-drawer-bd"></div>';
    }
    var stu = students[state.selectedStudentIndex];
    var sm = d.summaryMetrics || {};
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var topics = Array.isArray(d.topicAnalytics) ? d.topicAnalytics : [];
    var deltaVsClass = (Number(stu.scorePct) || 0) - (Number(sm.meanPct) || 0);
    var totalQ = Math.max(1, stu.correctCount + stu.partialCount + stu.wrongCount + stu.unansweredCount);

    var topicRows = topics.map(function (t) {
      var sv = stu.topicPctMap && stu.topicPctMap[t.topicName] !== undefined ? stu.topicPctMap[t.topicName] : 0;
      return (
        '<div class="pb-eas-drawer-topic-row">' +
          '<div class="pb-eas-drawer-topic-head">' +
            '<span>' + esc(t.topicName) + '</span>' +
            '<span class="pb-eas-drawer-topic-vals">Student ' + fmtNum(sv, 0) + '% vs Class ' + fmtNum(t.avgCorrectPct, 0) + '%</span>' +
          '</div>' +
          '<div class="pb-eas-drawer-topic-track">' +
            '<div class="pb-eas-drawer-topic-fill" style="width:' + Math.min(100, Math.max(0, sv)) + '%;background:' + bandColor(sv >= 80 ? 'EXCEEDS' : (sv >= 65 ? 'PROFICIENT' : (sv >= 50 ? 'DEVELOPING' : 'NEEDS_SUPPORT'))) + ';"></div>' +
            '<div class="pb-eas-drawer-topic-marker" title="Class Avg ' + fmtNum(t.avgCorrectPct, 1) + '%" style="left:' + Math.min(100, Math.max(0, t.avgCorrectPct)) + '%;"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    var itemRows = items.map(function (it) {
      var cell = stu.cellsByQuestionId && stu.cellsByQuestionId[it.questionId];
      if (!cell) return '';
      var badgeCls = cell.state === 'CORRECT' ? 'is-good' : (cell.state === 'PARTIAL' ? 'is-warn' : (cell.state === 'WRONG' ? 'is-danger' : ''));
      return (
        '<tr>' +
          '<td style="text-align:left;font-weight:700;">Q' + it.displayOrder + '</td>' +
          '<td style="text-align:left;">' + esc((it.topicTags && it.topicTags[0]) || 'General') + '</td>' +
          '<td>' + esc(cell.selectedSummary) + '</td>' +
          '<td><span class="pb-eas-mpill ' + badgeCls + '">' + esc(cell.state) + '</span></td>' +
          '<td>' + esc(cell.awardedDisplay) + '</td>' +
          '<td>' + (cell.isFlagged ? 'Flagged' : '-') + '</td>' +
        '</tr>'
      );
    }).join('');

    return (
      '<div class="pb-eas-drawer-backdrop" id="pb-eas-student-drawer-bd" role="dialog" aria-modal="true" aria-label="Student Performance Drill-Down">' +
        '<div class="pb-eas-drawer">' +
          '<div class="pb-eas-drawer-head">' +
            '<div style="min-width:0;">' +
              '<div style="font-size:0.72rem;font-weight:800;color:#0f766e;text-transform:uppercase;">Rank #' + stu.rank + ' &middot; ' + fmtNum(stu.percentile, 0) + 'th Percentile</div>' +
              '<h3 style="margin:2px 0 0 0;font-size:1.05rem;color:#0f172a;">' + esc(maskStudentName(stu, stu.userId, state.selectedStudentIndex)) + '</h3>' +
            '</div>' +
            '<div style="display:flex;gap:6px;align-items:center;">' +
              '<button type="button" class="pb-eas-btn" data-eas-stu-nav="-1"' + (state.selectedStudentIndex <= 0 ? ' disabled' : '') + ' aria-label="Previous student" title="Previous student">Previous</button>' +
              '<button type="button" class="pb-eas-btn" data-eas-stu-nav="1"' + (state.selectedStudentIndex >= students.length - 1 ? ' disabled' : '') + ' aria-label="Next student" title="Next student">Next</button>' +
              '<button type="button" class="pb-eas-btn" data-eas-action="close-drawer" aria-label="Close student drawer">Close</button>' +
            '</div>' +
          '</div>' +
          '<div class="pb-eas-drawer-body">' +
            '<div style="display:flex;flex-wrap:wrap;gap:8px;">' +
              '<button type="button" class="pb-eas-btn pb-eas-btn--primary pb-vbtn" data-eas-action="print-student-report">' + icon('student-report', 14) + '<span>Print Individual Report (PDF)</span></button>' +
              '<button type="button" class="pb-eas-btn pb-eas-btn--indigo pb-vbtn" data-eas-open-growth="' + esc(stu.userId) + '">' + icon('cross-exam-trend', 14) + '<span>Open Growth Tab</span></button>' +
              '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="inspect-attempt" data-attempt-id="' + esc(stu.attemptId) + '">' + icon('inspect-grade', 14) + '<span>Inspect / Manual Grade</span></button>' +
            '</div>' +
            '<div class="pb-eas-drawer-kpi-grid">' +
              '<div class="pb-eas-kpi-card"><div class="pb-eas-kpi-lbl">Score</div><div class="pb-eas-kpi-val" style="color:' + bandColor(stu.bandKey) + ';">' + fmtNum(stu.scorePct, 1) + '%</div><div class="pb-eas-kpi-sub">' + esc(stu.scoreDisplay) + '</div></div>' +
              '<div class="pb-eas-kpi-card"><div class="pb-eas-kpi-lbl">vs Class Mean</div><div class="pb-eas-kpi-val" style="color:' + (deltaVsClass >= 0 ? '#047857' : '#be123c') + ';">' + (deltaVsClass >= 0 ? '+' : '') + deltaVsClass.toFixed(1) + '%</div><div class="pb-eas-kpi-sub">Class Avg ' + fmtNum(sm.meanPct, 1) + '%</div></div>' +
              '<div class="pb-eas-kpi-card"><div class="pb-eas-kpi-lbl">Time Spent</div><div class="pb-eas-kpi-val">' + esc(fmtDur(stu.timeSpentSec)) + '</div><div class="pb-eas-kpi-sub">Flagged: ' + stu.flaggedCount + '</div></div>' +
            '</div>' +
            '<div>' +
              '<div style="font-size:0.75rem;font-weight:700;color:#475569;margin-bottom:4px;">Accuracy Breakdown (' + stu.correctCount + ' Correct &middot; ' + stu.partialCount + ' Partial &middot; ' + stu.wrongCount + ' Wrong &middot; ' + stu.unansweredCount + ' Unanswered)</div>' +
              '<div class="pb-eas-band-bar">' +
                '<div style="width:' + ((stu.correctCount / totalQ) * 100) + '%;background:#10b981;"></div>' +
                '<div style="width:' + ((stu.partialCount / totalQ) * 100) + '%;background:#f59e0b;"></div>' +
                '<div style="width:' + ((stu.wrongCount / totalQ) * 100) + '%;background:#e11d48;"></div>' +
                '<div style="width:' + ((stu.unansweredCount / totalQ) * 100) + '%;background:#cbd5e1;"></div>' +
              '</div>' +
            '</div>' +
            (topicRows ? '<div class="pb-eas-card"><h3 class="pb-eas-card-title">' + icon('topic-blueprint', 15) + '<span>Topic Comparison (Line = Class Avg)</span></h3><div style="display:flex;flex-direction:column;gap:8px;">' + topicRows + '</div></div>' : '') +
            '<div class="pb-eas-matrix-wrap" role="region" aria-label="Scrollable results table" tabindex="0" style="max-height:280px;">' +
              '<table class="pb-eas-matrix-table"><thead><tr><th style="text-align:left;">Q#</th><th style="text-align:left;">Topic</th><th>Response</th><th>Result</th><th>Points</th><th>Flag</th></tr></thead><tbody>' + itemRows + '</tbody></table>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function cleanChoiceLabel(rawLabel, optKey) {
    var k = String(optKey || '').trim();
    if (k === 'UNANSWERED') return 'Unanswered / Skipped';
    var cleaned = String(rawLabel || '').replace(/\s*\(See\s+Exam\s+Booklet\s+PDF\)\s*$/i, '').trim();
    if (!cleaned || cleaned === k) return 'Choice ' + k;
    return cleaned;
  }

  function buildProjectorTopbarHtml(d, activeItems) {
    var allItems = Array.isArray(d && d.itemAnalytics) ? d.itemAnalytics : [];
    var isSummary = state.projectorView === 'summary';
    var isHardest = state.projectorFilter === 'hardest';
    var isFs = isDocumentFullscreen();
    state.isNativeFullscreen = isFs;
    var revealed = Boolean(state.projectorRevealAnswer);
    var hasPdf = Boolean(d && d.examPdfFileId);
    var hardestInfo = getHardestProjectorInfo(d);
    var filterLabelLong = isHardest
      ? (hardestInfo.isFallbackLowest ? ('Lowest ' + hardestInfo.items.length) : ('Hardest (<50%: ' + hardestInfo.under50Count + ')'))
      : ('All (' + allItems.length + ')');
    var filterLabelShort = isHardest
      ? ('Hardest (' + hardestInfo.items.length + ')')
      : ('All (' + allItems.length + ')');

    var jumpOptionsHtml =
      '<option value="summary"' + (isSummary ? ' selected' : '') + '>Slide 0 &middot; Class Summary</option>' +
      activeItems.map(function (q, qIdx) {
        var qTag = q.partLabel || ((q.topicTags || [])[0]) || '';
        var optTxt = 'Q' + q.displayOrder + (qTag ? (' \u00B7 ' + qTag.slice(0, 22)) : '');
        return '<option value="' + qIdx + '"' + (!isSummary && qIdx === state.projectorIndex ? ' selected' : '') + '>' + esc(optTxt) + '</option>';
      }).join('');

    return (
      '<div class="pb-eas-projector-topbar">' +
        '<div class="pb-eas-projector-brand">' +
          '<span class="pb-eas-code-pill">PROJECTION</span>' +
          '<span class="pb-eas-proj-exam-code" title="' + esc(d.examCode || '') + '">' + esc(d.examCode || '') + '</span>' +
          '<span class="pb-eas-proj-anon-note"> &middot; Anonymous</span>' +
          '<button type="button" class="pb-eas-btn pb-eas-proj-brand-exit" data-eas-action="close-projector" title="Exit Projection (Esc)">Exit</button>' +
        '</div>' +
        '<div class="pb-eas-projector-controls">' +
          '<button type="button" class="pb-eas-btn pb-vbtn' + (isSummary ? ' is-active' : '') + '" data-eas-action="proj-open-summary" title="Anonymous Class Summary (Shortcut: S)">' + icon('analytics', 13) + '<span>Summary</span></button>' +
          '<button type="button" class="pb-eas-btn pb-vbtn' + (isHardest ? ' is-active-amber' : '') + '" data-eas-action="proj-toggle-filter" aria-pressed="' + (isHardest ? 'true' : 'false') + '" title="Toggle Hardest Questions Filter (Shortcut: H)">' + icon('filter', 13) + '<span class="pb-eas-proj-long">' + esc(filterLabelLong) + '</span><span class="pb-eas-proj-short">' + esc(filterLabelShort) + '</span></button>' +
          '<button type="button" class="pb-eas-btn pb-eas-proj-nav-btn" data-eas-proj-nav="-1"' + (isSummary ? ' disabled' : '') + ' title="Previous Slide (Left Arrow)"><span>Prev</span><span class="pb-eas-proj-long"> Q</span></button>' +
          '<select id="pb-eas-proj-jump-select" class="pb-eas-proj-jump-select" aria-label="Jump to slide or question">' + jumpOptionsHtml + '</select>' +
          '<button type="button" class="pb-eas-btn pb-eas-proj-nav-btn" data-eas-proj-nav="1"' + (!isSummary && state.projectorIndex >= activeItems.length - 1 ? ' disabled' : '') + ' title="Next Slide (Right Arrow)"><span>Next</span><span class="pb-eas-proj-long"> Q</span></button>' +
          '<button type="button" class="pb-eas-btn pb-eas-btn--primary pb-eas-proj-key-btn" data-eas-action="proj-toggle-key"' + (isSummary ? ' disabled' : '') + ' title="Toggle Answer Key (Shortcut: K)"><span>' + (revealed ? 'Hide' : 'Reveal') + '</span><span class="pb-eas-proj-long"> Answer</span><span> Key</span></button>' +
          (hasPdf
            ? '<button type="button" class="pb-eas-btn pb-vbtn' + (state.projectorSplitPdf ? ' is-active' : '') + '" data-eas-action="proj-toggle-split-pdf" aria-pressed="' + (state.projectorSplitPdf ? 'true' : 'false') + '" title="Toggle Split-Screen Exam Booklet PDF">' + icon('split-pdf', 16) + '<span class="pb-eas-proj-long">Split PDF</span><span class="pb-eas-proj-short">PDF</span></button>'
            : '') +
          '<button type="button" class="pb-eas-btn pb-vbtn" data-eas-action="proj-toggle-fullscreen" aria-pressed="' + (isFs ? 'true' : 'false') + '" title="Toggle Fullscreen (Shortcut: F)">' + icon('zoom-fit', 14) + '<span class="pb-eas-proj-long">' + (isFs ? 'Exit Fullscreen' : 'Fullscreen') + '</span></button>' +
          '<button type="button" class="pb-eas-btn pb-eas-proj-exit-btn" data-eas-action="close-projector" title="Exit Projection (Esc)">Exit</button>' +
        '</div>' +
      '</div>'
    );
  }

  function buildProjectorMobileDockHtml(d, activeItems) {
    var isSummary = state.projectorView === 'summary';
    var revealed = Boolean(state.projectorRevealAnswer);
    var isAtLast = !isSummary && state.projectorIndex >= activeItems.length - 1;
    return (
      '<div class="pb-eas-projector-mobile-dock" role="toolbar" aria-label="Classroom projection quick controls">' +
        '<button type="button" class="pb-eas-btn" data-eas-proj-nav="-1"' + (isSummary ? ' disabled' : '') + ' aria-label="Previous slide">Prev</button>' +
        '<button type="button" class="pb-eas-btn pb-eas-btn--primary" data-eas-action="proj-toggle-key"' + (isSummary ? ' disabled' : '') + ' aria-label="' + (revealed ? 'Hide Answer Key' : 'Reveal Answer Key') + '">' + (revealed ? 'Hide Key' : 'Reveal Key') + '</button>' +
        '<button type="button" class="pb-eas-btn" data-eas-proj-nav="1"' + (isAtLast ? ' disabled' : '') + ' aria-label="Next slide">Next</button>' +
      '</div>'
    );
  }

  function buildProjectorSummaryHtml(d) {
    var sm = d.summaryMetrics || {};
    var sd = d.scoreDistribution || {};
    var allItems = Array.isArray(d && d.itemAnalytics) ? d.itemAnalytics : [];
    var meanPct = Math.max(0, Math.min(100, Number(sm.meanPct) || 0));
    var passRatePct = Math.max(0, Math.min(100, Number(sm.passRatePct) || 0));
    var avgTimeLabel = sd.averageTimeSpentFormatted || fmtDur(sm.meanTimeSec);
    var bandClr = meanPct >= 80 ? '#059669' : (meanPct >= 50 ? '#d97706' : '#e11d48');
    var bandCls = meanPct >= 80 ? 'is-good' : (meanPct >= 50 ? 'is-warn' : 'is-danger');
    var radius = 58;
    var circ = 2 * Math.PI * radius;
    var dashOffset = circ * (1 - (meanPct / 100));

    var donutSvg =
      '<svg class="pb-eas-proj-donut-svg" viewBox="0 0 148 148" width="148" height="148" role="img" aria-label="Class Average ' + fmtNum(meanPct, 1) + '%">' +
        '<circle cx="74" cy="74" r="' + radius + '" fill="none" stroke="#e2e8f0" stroke-width="14"></circle>' +
        '<circle cx="74" cy="74" r="' + radius + '" fill="none" stroke="' + bandClr + '" stroke-width="14" stroke-linecap="round" ' +
          'stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + dashOffset.toFixed(2) + '" ' +
          'transform="rotate(-90 74 74)" class="pb-eas-proj-donut-arc"></circle>' +
        '<text x="74" y="69" text-anchor="middle" font-size="28" font-weight="800" fill="#0f172a" style="font-variant-numeric:tabular-nums;">' + fmtNum(meanPct, 1) + '%</text>' +
        '<text x="74" y="90" text-anchor="middle" font-size="11.5" font-weight="700" fill="#475569">Class Average</text>' +
      '</svg>';

    var highlights = sm.teachingHighlights || {};
    var topicList = Array.isArray(d.topicAnalytics) ? d.topicAnalytics : [];
    var topicPillsHtml = '';
    if (highlights.weakestTopic || highlights.strongestTopic) {
      var sameSingleTopic =
        topicList.length <= 1 ||
        (highlights.weakestTopic && highlights.strongestTopic && highlights.weakestTopic.topicName === highlights.strongestTopic.topicName);
      if (sameSingleTopic) {
        var soloT = highlights.weakestTopic || highlights.strongestTopic;
        topicPillsHtml =
          '<div class="pb-eas-proj-topic-strip">' +
            '<div class="pb-eas-proj-topic-pill is-neutral"><span class="t-lbl">Topic Overview</span><span class="t-val">' + esc(soloT.topicName) + ' &middot; ' + fmtNum(soloT.avgCorrectPct, 1) + '%</span></div>' +
          '</div>';
      } else {
        topicPillsHtml =
          '<div class="pb-eas-proj-topic-strip">' +
            (highlights.weakestTopic
              ? '<div class="pb-eas-proj-topic-pill is-weak"><span class="t-lbl">Weakest Topic</span><span class="t-val">' + esc(highlights.weakestTopic.topicName) + ' &middot; ' + fmtNum(highlights.weakestTopic.avgCorrectPct, 1) + '%</span></div>'
              : '') +
            (highlights.strongestTopic
              ? '<div class="pb-eas-proj-topic-pill is-strong"><span class="t-lbl">Strongest Topic</span><span class="t-val">' + esc(highlights.strongestTopic.topicName) + ' &middot; ' + fmtNum(highlights.strongestTopic.avgCorrectPct, 1) + '%</span></div>'
              : '') +
          '</div>';
      }
    }

    var hardestInfo = getHardestProjectorInfo(d);
    var priorityList = hardestInfo.items.slice(0, 6);
    var badgeTxt = hardestInfo.under50Count > 0
      ? (hardestInfo.under50Count + ' Difficult Item' + (hardestInfo.under50Count === 1 ? '' : 's') + ' (<50%)')
      : ('Lowest ' + priorityList.length + ' Item' + (priorityList.length === 1 ? '' : 's'));

    var diffRowsHtml = priorityList.map(function (it) {
      var acc = Math.max(0, Math.min(100, Number(it.correctRatePct) || 0));
      var rCls = acc >= 80 ? 'is-good' : (acc >= 50 ? 'is-warn' : 'is-danger');
      var rClr = acc >= 80 ? '#059669' : (acc >= 50 ? '#d97706' : '#e11d48');
      var tag = String(it.partLabel || ((it.topicTags || [])[0]) || formatQuestionTypeLabel(it.questionType)).trim();
      return (
        '<button type="button" class="pb-eas-proj-diff-item" data-eas-proj-jump-qid="' + esc(it.questionId) + '">' +
          '<span class="pb-eas-proj-diff-q">Q' + it.displayOrder + '</span>' +
          '<span class="pb-eas-proj-diff-meta">' +
            '<span class="pb-eas-proj-diff-tag">' + esc(tag) + '</span>' +
            '<span class="pb-eas-proj-diff-track"><span class="pb-eas-proj-diff-fill" style="width:' + acc.toFixed(1) + '%;background:' + rClr + ';"></span></span>' +
          '</span>' +
          '<span class="pb-eas-mpill ' + rCls + ' pb-eas-proj-diff-pct">' + fmtNum(acc, 1) + '%</span>' +
        '</button>'
      );
    }).join('');

    return (
      '<div class="pb-eas-projector-card pb-eas-proj-summary-card">' +
        '<div class="pb-eas-proj-summary-head">' +
          '<div style="min-width:0;">' +
            '<div class="pb-eas-proj-summary-kicker">Slide 0 &middot; Anonymous Class Overview</div>' +
            '<h2 class="pb-eas-proj-summary-title">' + esc(d.examTitle || d.examCode || 'Exam Review Summary') + '</h2>' +
            '<div class="pb-eas-proj-meta-strip">' +
              '<span class="pb-eas-proj-meta-pill">' + esc(d.examCode || '') + '</span>' +
              '<span class="pb-eas-proj-meta-pill">' + (sm.participantCount || 0) + ' Graded Participants</span>' +
              '<span class="pb-eas-proj-meta-pill">' + allItems.length + ' Questions</span>' +
              (d.isPdfBookletExam ? '<span class="pb-eas-proj-meta-pill is-pdf-badge">PDF Booklet / OMR</span>' : '') +
            '</div>' +
          '</div>' +
          '<span class="pb-eas-mpill ' + bandCls + '" style="font-size:0.86rem;padding:6px 14px;white-space:nowrap;">Zero Student Names Shown</span>' +
        '</div>' +
        '<div class="pb-eas-proj-summary-grid">' +
          '<section class="pb-eas-proj-hero-band">' +
            '<div class="pb-eas-proj-donut-row">' +
              '<div class="pb-eas-proj-donut-wrap">' + donutSvg + '</div>' +
              '<div class="pb-eas-proj-kpi-grid">' +
                '<div class="pb-eas-proj-kpi-tile"><span class="k-lbl">Participants</span><strong class="k-val">' + (sm.participantCount || 0) + '</strong></div>' +
                '<div class="pb-eas-proj-kpi-tile"><span class="k-lbl">Questions</span><strong class="k-val">' + allItems.length + '</strong></div>' +
                '<div class="pb-eas-proj-kpi-tile"><span class="k-lbl">Pass Rate</span><strong class="k-val" style="color:' + (passRatePct >= 80 ? '#059669' : (passRatePct >= 50 ? '#d97706' : '#e11d48')) + ';">' + fmtNum(passRatePct, 1) + '%</strong></div>' +
                '<div class="pb-eas-proj-kpi-tile"><span class="k-lbl">Avg. Time</span><strong class="k-val">' + esc(avgTimeLabel) + '</strong></div>' +
              '</div>' +
            '</div>' +
            topicPillsHtml +
          '</section>' +
          '<section class="pb-eas-proj-diff-panel">' +
            '<div class="pb-eas-proj-diff-head">' +
              '<h3>' + icon('distractor-alert', 15) + '<span>Priority Reteach Questions</span></h3>' +
              '<span class="pb-eas-mpill ' + (hardestInfo.under50Count > 0 ? 'is-danger' : 'is-warn') + '">' + esc(badgeTxt) + '</span>' +
            '</div>' +
            '<div class="pb-eas-proj-diff-list">' + diffRowsHtml + '</div>' +
          '</section>' +
        '</div>' +
        '<div class="pb-eas-proj-summary-cta">' +
          '<button type="button" class="pb-eas-btn pb-eas-btn--primary pb-vbtn pb-eas-proj-cta-btn" data-eas-action="proj-start-hardest">' + icon('filter', 14) + '<span>Start Reviewing Hardest First</span></button>' +
          '<button type="button" class="pb-eas-btn pb-vbtn pb-eas-proj-cta-btn is-secondary" data-eas-action="proj-start-all">' + icon('apply', 14) + '<span>Review From Question 1</span></button>' +
        '</div>' +
      '</div>'
    );
  }

  function buildProjectorStageHtml(d, activeItems, renderTok) {
    if (state.projectorView === 'summary') {
      return buildProjectorSummaryHtml(d);
    }
    var items = Array.isArray(activeItems) ? activeItems : [];
    var allCount = (d && Array.isArray(d.itemAnalytics)) ? d.itemAnalytics.length : items.length;
    if (state.projectorIndex < 0 || state.projectorIndex >= items.length) return buildProjectorSummaryHtml(d);
    var it = items[state.projectorIndex];
    var pAcc = Number(it.correctRatePct) || 0;
    var pAccCls = pAcc >= 80 ? 'is-good' : (pAcc >= 50 ? 'is-warn' : 'is-danger');
    var revealed = Boolean(state.projectorRevealAnswer);

    var stemText = String(it.stemFull || it.stemPreview || '').trim();
    var expText = String(it.explanationFull || it.explanationPreview || '').trim();
    var typeLabel = formatQuestionTypeLabel(it.questionType);
    var partOrTopic = String(it.partLabel || ((it.topicTags || [])[0]) || '').trim();
    var isPdfItem = Boolean(it.isPdfBookletItem || (d.isPdfBookletExam && !stemText));
    var responseCountTxt = String(it.answeredCount || 0) + '/' + String(it.deliveredCount || 0) + ' Responses';

    var stemImgsHtml = (Array.isArray(it.stemImages) && it.stemImages.length > 0)
      ? '<div class="pb-eas-proj-media-strip">' +
          it.stemImages.map(function (im) { return renderImageMarkup(im, d.courseId, 'pb-eas-proj-img', renderTok); }).join('') +
          '<div class="pb-eas-proj-media-hint">Click or tap diagram to zoom full screen</div>' +
        '</div>'
      : '';

    var bodyDistributionHtml = '';
    if (Array.isArray(it.choiceDistribution) && it.choiceDistribution.length > 0) {
      var choices = it.choiceDistribution;
      var maxCount = 1;
      for (var mc = 0; mc < choices.length; mc++) {
        var cVal = Number(choices[mc].count) || 0;
        if (cVal > maxCount) maxCount = cVal;
      }

      var vColsHtml = choices.map(function (ch) {
        var isUnans = ch.optionKey === 'UNANSWERED';
        var showKey = revealed && Boolean(ch.isCorrect);
        var showMisc = revealed && Boolean(ch.isTopMisconception);
        var barCls = isUnans
          ? 'is-unanswered'
          : (revealed
              ? (showKey ? 'is-correct' : (showMisc ? 'is-misconception' : 'is-dimmed'))
              : 'is-neutral');
        var cnt = Number(ch.count) || 0;
        var hPct = cnt > 0 ? Math.max(10, Math.round((cnt / maxCount) * 100)) : 0;
        var keyCls = showKey ? ' is-correct' : (showMisc ? ' is-misconception' : (revealed && !isUnans ? ' is-dimmed' : ''));
        var checkHtml = showKey ? '<span class="pb-eas-proj-vcheck" aria-label="Correct">' + icon('check', 13) + '</span>' : '';
        return (
          '<div class="pb-eas-proj-vcol' + (isUnans ? ' is-unanswered-col' : '') + '">' +
            '<div class="pb-eas-proj-vval' + (showKey ? ' is-correct' : (showMisc ? ' is-misconception' : '')) + '">' +
              checkHtml +
              '<span>' + fmtNum(ch.pct, 1) + '%</span>' +
              '<span class="pb-eas-proj-vcnt">(' + cnt + ')</span>' +
            '</div>' +
            '<div class="pb-eas-proj-vtrack">' +
              '<div class="pb-eas-proj-vbar ' + barCls + (cnt === 0 ? ' is-zero' : '') + '" style="height:' + hPct + '%;"></div>' +
            '</div>' +
            '<div class="pb-eas-proj-vkey' + keyCls + '">' + esc(isUnans ? '\u2014' : ch.optionKey) + '</div>' +
          '</div>'
        );
      }).join('');

      var choiceCardsHtml = choices.map(function (ch) {
        var isUnans = ch.optionKey === 'UNANSWERED';
        var showKey = revealed && Boolean(ch.isCorrect);
        var showMisc = revealed && Boolean(ch.isTopMisconception);
        var cardCls = isUnans
          ? ' is-unanswered-choice'
          : (revealed
              ? (showKey ? ' is-correct-choice' : (showMisc ? ' is-misconception-choice' : ' is-dimmed-choice'))
              : '');
        var inlineTags = (showKey || showMisc)
          ? '<span class="pb-eas-choice-badges-inline">' +
              (showKey ? '<span class="pb-eas-key-tag">Correct Key</span>' : '') +
              (showMisc ? '<span class="pb-eas-misc-tag">Top Misconception</span>' : '') +
            '</span>'
          : '';
        var chThumbsHtml = (Array.isArray(ch.optionImages) && ch.optionImages.length > 0)
          ? '<div class="pb-eas-choice-thumbs is-projector">' + ch.optionImages.map(function (im) { return renderImageMarkup(im, d.courseId, 'pb-eas-choice-thumb is-projector', renderTok); }).join('') + '</div>'
          : '';
        var displayOptLabel = cleanChoiceLabel(ch.optionLabel, ch.optionKey);
        return (
          '<div class="pb-eas-proj-choice-card' + cardCls + '">' +
            '<span class="pb-eas-choice-key-badge' + (showKey ? ' is-correct' : (showMisc ? ' is-misconception' : '')) + '">' + (showKey ? icon('check', 15) : esc(isUnans ? '\u2014' : ch.optionKey)) + '</span>' +
            '<div class="pb-eas-proj-choice-main">' +
              '<span class="pb-eas-choice-opt-body" data-eas-rt-slot="option" data-eas-rt-opt-key="' + esc(ch.optionKey) + '">' + esc(displayOptLabel) + '</span>' +
              inlineTags +
              chThumbsHtml +
            '</div>' +
            '<span class="pb-eas-proj-choice-stat">' + fmtNum(ch.pct, 1) + '% <span>(' + (ch.count || 0) + ')</span></span>' +
          '</div>'
        );
      }).join('');

      bodyDistributionHtml =
        '<div class="pb-eas-proj-vchart" role="img" aria-label="Anonymous vertical response distribution chart">' + vColsHtml + '</div>' +
        '<div class="pb-eas-proj-choice-grid">' + choiceCardsHtml + '</div>';
    } else if (it.questionType === 'COMPLEX_MULTIPLE_CHOICE' && Array.isArray(it.statementDistribution) && it.statementDistribution.length > 0) {
      var stmtCardsHtml = it.statementDistribution.map(function (sd) {
        var yesIsCorr = sd.correctDecision === 'YES';
        var noIsCorr = !yesIsCorr;
        var wrongPct = yesIsCorr ? (Number(sd.noPct) || 0) : (Number(sd.yesPct) || 0);
        var hasCommonMistake = revealed && wrongPct >= 50;
        var accCls = sd.correctPct >= 80 ? 'is-good' : (sd.correctPct >= 50 ? 'is-warn' : 'is-danger');

        var yesBarCls = !revealed
          ? 'is-yes-neutral'
          : (yesIsCorr ? 'is-stmt-correct' : (sd.yesPct >= 50 ? 'is-stmt-misconception' : 'is-stmt-wrong-dim'));
        var noBarCls = !revealed
          ? 'is-no-neutral'
          : (noIsCorr ? 'is-stmt-correct' : (sd.noPct >= 50 ? 'is-stmt-misconception' : 'is-stmt-wrong-dim'));

        var stmtThumbsHtml = (Array.isArray(sd.statementImages) && sd.statementImages.length > 0)
          ? '<div class="pb-eas-choice-thumbs is-projector">' + sd.statementImages.map(function (im) { return renderImageMarkup(im, d.courseId, 'pb-eas-choice-thumb is-projector', renderTok); }).join('') + '</div>'
          : '';

        var headBadgesHtml = revealed
          ? '<div class="pb-eas-proj-stmt-badges">' +
              '<span class="pb-eas-proj-stmt-key-pill">' + icon('check', 13) + '<span>Answer: ' + (yesIsCorr ? 'Yes' : 'No') + '</span></span>' +
              '<span class="pb-eas-mpill ' + accCls + '">' + fmtNum(sd.correctPct, 1) + '% Correct</span>' +
              (hasCommonMistake ? '<span class="pb-eas-misc-tag">Common Mistake</span>' : '') +
            '</div>'
          : '';

        var skippedHtml = (sd.unansweredCount || 0) > 0
          ? '<div class="pb-eas-proj-stmt-skipped">Skipped: ' + fmtNum(sd.unansweredPct, 1) + '% (' + sd.unansweredCount + ')</div>'
          : '';

        return (
          '<div class="pb-eas-proj-stmt-card' + (hasCommonMistake ? ' is-stmt-card-alert' : '') + '">' +
            '<div class="pb-eas-proj-stmt-head">' +
              '<div class="pb-eas-proj-stmt-title-grp">' +
                '<span class="pb-eas-proj-stmt-num' + (revealed ? (' ' + accCls) : '') + '">' + esc(sd.subNumber) + '</span>' +
                '<div class="pb-eas-proj-stmt-body">' +
                  '<span class="pb-eas-proj-stmt-text" data-eas-rt-slot="statement" data-eas-rt-stmt-key="' + esc(sd.optionKey) + '">' + esc(sd.statementLabel || ('Statement ' + sd.subNumber)) + '</span>' +
                  stmtThumbsHtml +
                '</div>' +
              '</div>' +
              headBadgesHtml +
            '</div>' +
            '<div class="pb-eas-proj-stmt-bars">' +
              '<div class="pb-eas-proj-stmt-bar-box ' + yesBarCls + '">' +
                '<div class="pb-eas-proj-stmt-bar-top">' +
                  '<span class="pb-eas-proj-stmt-dec">' + (revealed && yesIsCorr ? icon('check', 13) : '') + '<span>Yes</span></span>' +
                  '<span class="pb-eas-proj-stmt-val">' + fmtNum(sd.yesPct, 1) + '% <span>(' + (sd.yesCount || 0) + ')</span></span>' +
                '</div>' +
                '<div class="pb-eas-proj-stmt-track"><div class="pb-eas-proj-stmt-fill ' + yesBarCls + '" style="width:' + Math.min(100, Math.max(0, Number(sd.yesPct) || 0)) + '%;"></div></div>' +
              '</div>' +
              '<div class="pb-eas-proj-stmt-bar-box ' + noBarCls + '">' +
                '<div class="pb-eas-proj-stmt-bar-top">' +
                  '<span class="pb-eas-proj-stmt-dec">' + (revealed && noIsCorr ? icon('check', 13) : '') + '<span>No</span></span>' +
                  '<span class="pb-eas-proj-stmt-val">' + fmtNum(sd.noPct, 1) + '% <span>(' + (sd.noCount || 0) + ')</span></span>' +
                '</div>' +
                '<div class="pb-eas-proj-stmt-track"><div class="pb-eas-proj-stmt-fill ' + noBarCls + '" style="width:' + Math.min(100, Math.max(0, Number(sd.noPct) || 0)) + '%;"></div></div>' +
              '</div>' +
            '</div>' +
            skippedHtml +
          '</div>'
        );
      }).join('');

      var projCmcBuckets = Array.isArray(it.scoreBuckets) ? it.scoreBuckets : [];
      var projCmcBucketPills = projCmcBuckets.filter(function (bk) {
        return bk.label !== 'Unanswered' || (bk.count || 0) > 0;
      }).map(function (bk) {
        var bkTone = '';
        if (revealed) {
          bkTone = bk.label === 'Full Credit' ? 'is-good' : (bk.label === 'Partial Credit' ? 'is-warn' : (bk.label === 'Zero Credit' ? 'is-danger' : ''));
        }
        return '<span class="pb-eas-mpill ' + bkTone + '">' + esc(bk.label) + ': ' + fmtNum(bk.pct, 1) + '% (' + (bk.count || 0) + ')</span>';
      }).join('');

      var projCmcCommon = Array.isArray(it.topCommonAnswers) ? it.topCommonAnswers : [];
      var projCmcCommonHtml = projCmcCommon.length > 0
        ? '<div class="pb-eas-proj-stmt-patterns">' +
            '<span class="pb-eas-proj-stmt-pat-lbl">Most Common Patterns:</span>' +
            projCmcCommon.slice(0, 4).map(function (ca) {
              return '<span class="pb-eas-proj-common-chip"><span>' + esc(ca.text) + '</span><strong>' + (ca.count || 0) + '</strong></span>';
            }).join('') +
          '</div>'
        : '';

      bodyDistributionHtml =
        '<div class="pb-eas-proj-stmt-kicker">' + icon('complex-mc', 15) + '<span>Sub-Statement Yes / No Breakdown</span></div>' +
        '<div class="pb-eas-proj-stmt-list">' + stmtCardsHtml + '</div>' +
        '<div class="pb-eas-proj-stmt-summary">' +
          '<div class="pb-eas-proj-stmt-sum-pills">' + projCmcBucketPills + '</div>' +
          projCmcCommonHtml +
        '</div>';
    } else {
      // Non-MCQ items: real scoreBuckets bars + anonymized top common student responses
      var buckets = Array.isArray(it.scoreBuckets) ? it.scoreBuckets : [];
      var bucketBarsHtml = buckets.length > 0
        ? '<div class="pb-eas-choice-bars is-projector">' + buckets.map(function (bk, bkIdx) {
            var bkFill = revealed
              ? (bkIdx === 0 ? 'is-correct' : (bkIdx === 1 ? 'is-partial' : (bkIdx === 2 ? 'is-misconception' : 'is-unanswered')))
              : (bkIdx === 3 ? 'is-unanswered' : 'is-neutral');
            return (
              '<div class="pb-eas-choice-item">' +
                '<div class="pb-eas-choice-top">' +
                  '<div class="pb-eas-choice-lbl"><span class="pb-eas-choice-lbl-text" style="font-weight:700;">' + esc(bk.label) + '</span></div>' +
                  '<div class="pb-eas-choice-val">' + fmtNum(bk.pct, 1) + '% (' + (bk.count || 0) + ')</div>' +
                '</div>' +
                '<div class="pb-eas-choice-track"><div class="pb-eas-choice-fill ' + bkFill + '" style="width:' + Math.min(100, Math.max(0, Number(bk.pct) || 0)) + '%;"></div></div>' +
              '</div>'
            );
          }).join('') + '</div>'
        : '';

      var commonAns = Array.isArray(it.topCommonAnswers) ? it.topCommonAnswers : [];
      var commonHtml = commonAns.length > 0
        ? '<div class="pb-eas-proj-common-box">' +
            '<div class="pb-eas-proj-common-title">Most Common Anonymized Responses</div>' +
            '<div class="pb-eas-proj-common-list">' +
              commonAns.map(function (ca) {
                return '<span class="pb-eas-proj-common-chip"><span>' + esc(ca.text) + '</span><strong>' + (ca.count || 0) + '</strong></span>';
              }).join('') +
            '</div>' +
          '</div>'
        : '';

      bodyDistributionHtml = bucketBarsHtml + commonHtml;
    }

    var filterTagHtml = state.projectorFilter === 'hardest'
      ? '<span class="pb-eas-proj-meta-pill is-focus-badge">Focus ' + (state.projectorIndex + 1) + ' of ' + items.length + '</span>'
      : '';

    var metaStripHtml =
      '<div class="pb-eas-proj-meta-strip">' +
        '<span class="pb-eas-proj-meta-pill">Question ' + it.displayOrder + ' of ' + allCount + '</span>' +
        filterTagHtml +
        (partOrTopic ? '<span class="pb-eas-proj-meta-pill">' + esc(partOrTopic) + '</span>' : '') +
        '<span class="pb-eas-proj-meta-pill">' + esc(typeLabel) + '</span>' +
        '<span class="pb-eas-proj-meta-pill">' + esc(responseCountTxt) + '</span>' +
        (isPdfItem ? '<span class="pb-eas-proj-meta-pill is-pdf-badge">PDF Booklet / OMR</span>' : '') +
      '</div>';

    var revealedKeyBoxHtml = revealed && it.correctAnswerSummary
      ? '<div class="pb-eas-proj-key-callout">' +
          '<div class="pb-eas-proj-key-title">Official Answer Key</div>' +
          '<div class="pb-eas-proj-key-val">' + esc(it.correctAnswerSummary) + '</div>' +
        '</div>'
      : '';

    var hasExplanationContent = Boolean(expText || filterRichDocForMediaStrip(it.explanationRichDoc, false));
    var explanationBoxHtml = revealed && hasExplanationContent
      ? '<div class="pb-eas-proj-exp-box"><strong>Explanation:</strong><div class="pb-eas-proj-exp-text" data-eas-rt-slot="explanation">' + esc(expText) + '</div></div>'
      : '';

    return (
      '<div class="pb-eas-projector-card">' +
        '<div class="pb-eas-proj-card-head">' +
          '<div style="min-width:0;">' +
            '<h2 class="pb-eas-proj-q-title">Question ' + it.displayOrder + ' <span class="pb-eas-proj-q-code">(' + esc(it.questionCode) + ')</span></h2>' +
            metaStripHtml +
          '</div>' +
          (revealed
            ? '<span class="pb-eas-mpill ' + pAccCls + ' pb-eas-proj-acc-pill">Class Accuracy: ' + fmtNum(it.correctRatePct, 1) + '%</span>'
            : '<span class="pb-eas-mpill is-neutral-pill pb-eas-proj-acc-pill">Key Hidden &middot; Press K</span>') +
        '</div>' +
        (!isPdfItem && (stemText || it.stemRichDoc) ? '<div class="pb-eas-projector-stem" data-eas-rt-slot="stem">' + esc(stemText) + '</div>' : '') +
        stemImgsHtml +
        bodyDistributionHtml +
        revealedKeyBoxHtml +
        explanationBoxHtml +
      '</div>'
    );
  }

  function paintProjectorZoom() {
    var portal = projectorPortalEl || document.getElementById('pb-eas-projector-portal');
    if (!portal) return;
    var zHost = portal.querySelector('#pb-eas-projector-zoom-host');
    if (!zHost) return;
    if (!state.zoomImage) {
      zHost.innerHTML = '';
      return;
    }
    zHost.innerHTML =
      '<div class="pb-eas-img-zoom-backdrop" id="pb-eas-img-zoom-overlay" role="dialog" aria-modal="true" aria-label="Zoomed Biology Diagram">' +
        '<div class="pb-eas-img-zoom-dialog">' +
          '<div class="pb-eas-img-zoom-bar">' +
            '<span class="pb-eas-img-zoom-caption">' + esc(state.zoomImage.caption || state.zoomImage.alt || 'Question Diagram') + '</span>' +
            '<button type="button" class="pb-eas-btn" data-eas-action="close-img-zoom">Close Zoom (Esc)</button>' +
          '</div>' +
          '<img class="pb-eas-img-zoom-full" src="' + esc(state.zoomImage.src) + '" alt="' + esc(state.zoomImage.alt || 'Zoomed diagram') + '" />' +
        '</div>' +
      '</div>';
  }

  function paintProjector() {
    var portal = ensureProjectorPortal();
    if (!portal) return;
    var activeItems = getActiveProjectorItems(state.data);
    var allItems = (state.data && state.data.itemAnalytics) || [];
    var isOpen = Boolean(state.projectorOpen && allItems.length > 0);
    portal.classList.toggle('hidden', !isOpen);
    portal.setAttribute('aria-hidden', isOpen ? 'false' : 'true');
    if (document.body && document.body.classList) {
      document.body.classList.toggle('pb-eas-projector-active', isOpen);
    }
    var topbarHost = portal.querySelector('#pb-eas-projector-topbar-host');
    var stageHost = portal.querySelector('#pb-eas-projector-stage-host');
    var mobileDockHost = portal.querySelector('#pb-eas-projector-mobile-dock-host');
    if (!isOpen) {
      if (topbarHost) topbarHost.innerHTML = '';
      if (stageHost) stageHost.innerHTML = '';
      if (mobileDockHost) mobileDockHost.innerHTML = '';
      syncProjectorPdfPane(portal, state.data, false);
      paintProjectorZoom();
      return;
    }
    if (state.projectorView === 'question') {
      if (activeItems.length === 0) {
        state.projectorView = 'summary';
        state.projectorIndex = 0;
      } else if (state.projectorIndex < 0 || state.projectorIndex >= activeItems.length) {
        state.projectorIndex = 0;
      }
    }
    projectorRenderToken += 1;
    var thisToken = projectorRenderToken;
    if (topbarHost) {
      topbarHost.innerHTML = buildProjectorTopbarHtml(state.data, activeItems);
    }
    if (mobileDockHost) {
      mobileDockHost.innerHTML = buildProjectorMobileDockHtml(state.data, activeItems);
    }
    syncProjectorPdfPane(portal, state.data, false);
    if (stageHost) {
      stageHost.innerHTML = buildProjectorStageHtml(state.data, activeItems, thisToken);
      if (state.projectorView === 'question' && activeItems[state.projectorIndex]) {
        hydrateProjectorRichText(stageHost, activeItems[state.projectorIndex], state.data.courseId);
        hydrateAnalyticsImages(stageHost, thisToken);
      }
    }
    paintProjectorZoom();
  }

  function bindProjectorPortalEventsOnce(portalEl) {
    if (!portalEl || portalEl.getAttribute('data-pb-eas-portal-bound') === '1') return;
    portalEl.setAttribute('data-pb-eas-portal-bound', '1');

    portalEl.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;

      if (t.id === 'pb-eas-img-zoom-overlay' || t.closest('[data-eas-action="close-img-zoom"]')) {
        state.zoomImage = null;
        paintProjectorZoom();
        return;
      }

      var retryBtn = t.closest('[data-eas-retry-img]');
      if (retryBtn) {
        var rFid = retryBtn.getAttribute('data-eas-retry-img') || '';
        if (rFid) {
          delete resolvedImageCache[rFid];
          var slot = retryBtn.closest('.pb-eas-img-slot');
          var imgNode = slot && slot.querySelector('img[data-eas-file-id="' + rFid + '"]');
          var row = retryBtn.closest('.pb-eas-img-retry-row');
          if (row) row.remove();
          if (imgNode) {
            hydrateSingleAnalyticsImage(imgNode, projectorRenderToken);
          }
        }
        return;
      }

      var zoomBtn = t.closest('[data-eas-zoom-trigger]');
      if (zoomBtn) {
        var zImg = zoomBtn.querySelector('img');
        var zSrc = (zImg && zImg.getAttribute('src')) || '';
        if (zSrc && !zImg.classList.contains('is-error')) {
          state.zoomImage = {
            src: zSrc,
            alt: zoomBtn.getAttribute('data-zoom-alt') || 'Biology diagram',
            caption: zoomBtn.getAttribute('data-zoom-caption') || ''
          };
          paintProjectorZoom();
        }
        return;
      }

      var jumpQBtn = t.closest('[data-eas-proj-jump-qid]');
      if (jumpQBtn) {
        var targetQid = jumpQBtn.getAttribute('data-eas-proj-jump-qid') || '';
        var allForJump = (state.data && state.data.itemAnalytics) || [];
        var fIdx = -1;
        for (var jqi = 0; jqi < allForJump.length; jqi++) {
          if (String(allForJump[jqi].questionId) === targetQid) { fIdx = jqi; break; }
        }
        if (fIdx >= 0) {
          state.projectorFilter = 'all';
          state.projectorView = 'question';
          state.projectorIndex = fIdx;
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
        }
        return;
      }

      var projNavBtn = t.closest('[data-eas-proj-nav]');
      if (projNavBtn) {
        var pDelta = parseInt(projNavBtn.getAttribute('data-eas-proj-nav'), 10) || 0;
        navigateProjectorStep(pDelta);
        return;
      }

      var actBtn = t.closest('[data-eas-action]');
      if (actBtn) {
        var act = actBtn.getAttribute('data-eas-action');
        if (act === 'proj-open-summary') {
          state.projectorView = 'summary';
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
        } else if (act === 'proj-toggle-filter') {
          toggleProjectorFilter();
        } else if (act === 'proj-start-hardest') {
          state.projectorFilter = 'hardest';
          state.projectorView = 'question';
          state.projectorIndex = 0;
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
        } else if (act === 'proj-start-all') {
          state.projectorFilter = 'all';
          state.projectorView = 'question';
          state.projectorIndex = 0;
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
        } else if (act === 'proj-toggle-split-pdf') {
          state.projectorSplitPdf = !state.projectorSplitPdf;
          paintProjector();
        } else if (act === 'proj-retry-pdf') {
          syncProjectorPdfPane(portalEl, state.data, true);
        } else if (act === 'proj-toggle-key') {
          if (state.projectorView === 'question') {
            state.projectorRevealAnswer = !state.projectorRevealAnswer;
            paintProjector();
          }
        } else if (act === 'proj-toggle-fullscreen') {
          toggleProjectorFullscreen();
        } else if (act === 'close-projector') {
          closeProjector();
        }
      }
    });

    portalEl.addEventListener('change', function (ev) {
      var t = ev.target;
      if (t && t.id === 'pb-eas-proj-jump-select') {
        if (t.value === 'summary') {
          state.projectorView = 'summary';
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
          return;
        }
        var idx = parseInt(t.value, 10);
        var its = getActiveProjectorItems(state.data);
        if (isFinite(idx) && idx >= 0 && idx < its.length) {
          state.projectorView = 'question';
          state.projectorIndex = idx;
          state.projectorRevealAnswer = false;
          state.zoomImage = null;
          paintProjector();
        }
      }
    });

    var swipeStageHost = portalEl.querySelector('#pb-eas-projector-stage-host');
    if (swipeStageHost) {
      var touchStartX = 0;
      var touchStartY = 0;
      var touchTracking = false;
      swipeStageHost.addEventListener('touchstart', function (ev) {
        touchTracking = false;
        if (!state.projectorOpen || state.zoomImage) return;
        if (!ev.touches || ev.touches.length !== 1) return;
        var tgt = ev.target;
        if (tgt && tgt.closest && tgt.closest('select, button, input, .pb-rt-table-wrap')) return;
        touchStartX = ev.touches[0].clientX;
        touchStartY = ev.touches[0].clientY;
        touchTracking = true;
      }, { passive: true });

      swipeStageHost.addEventListener('touchend', function (ev) {
        if (!touchTracking) return;
        touchTracking = false;
        if (!state.projectorOpen || state.zoomImage) return;
        var ch = ev.changedTouches && ev.changedTouches[0];
        if (!ch) return;
        var dx = ch.clientX - touchStartX;
        var dy = ch.clientY - touchStartY;
        if (Math.abs(dx) >= 56 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          navigateProjectorStep(dx < 0 ? 1 : -1);
        }
      }, { passive: true });
    }
  }

  // ==================== MAIN RENDER & EVENT DELEGATION ====================

  function paint() {
    if (!state.rootEl || !state.data) return;
    hideTip();
    var d = state.data;
    if (state.mode === 'standalone-growth') {
      state.rootEl.innerHTML =
        '<div class="pb-eas-root pb-eas-root--standalone-growth">' +
          renderStandaloneGrowthHeader(d) +
          '<div class="pb-eas-panel">' + renderStudentGrowthTab(d) + '</div>' +
        '</div>';
      return;
    }
    var tabBody = '';
    if (state.activeTab === 'overview') tabBody = renderOverviewTab(d);
    else if (state.activeTab === 'questions') tabBody = renderQuestionsTab(d);
    else if (state.activeTab === 'topics') tabBody = renderTopicsTab(d);
    else tabBody = renderStudentsAndCompareTab(d);

    state.rootEl.innerHTML =
      '<div class="pb-eas-root">' +
        renderHeader(d) +
        renderTabsBar(d) +
        '<div class="pb-eas-panel">' + tabBody + '</div>' +
        renderStudentDrawer(d) +
      '</div>';
    if (state.activeTab === 'questions') {
      hydrateQuestionsTabRichText(state.rootEl, d);
    }
    hydrateAnalyticsImages(state.rootEl);
    if (state.projectorOpen) {
      paintProjector();
    }
  }

  function bindEventsOnce(rootEl) {
    if (!rootEl || rootEl.getAttribute('data-pb-eas-bound') === '1') return;
    rootEl.setAttribute('data-pb-eas-bound', '1');

    rootEl.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;

      // Close CSV menu when clicking outside
      var csvMenu = rootEl.querySelector('#pb-eas-csv-menu');
      var csvToggle = t.closest('[data-eas-action="toggle-csv-menu"]');
      if (csvToggle && csvMenu) {
        var openNow = csvMenu.classList.contains('hidden');
        csvMenu.classList.toggle('hidden', !openNow);
        csvToggle.setAttribute('aria-expanded', openNow ? 'true' : 'false');
        return;
      }
      if (csvMenu && !csvMenu.classList.contains('hidden') && !t.closest('#pb-eas-csv-menu')) {
        csvMenu.classList.add('hidden');
      }

      // Tabs
      var tabBtn = t.closest('[data-eas-tab]');
      if (tabBtn) {
        state.activeTab = tabBtn.getAttribute('data-eas-tab') || 'overview';
        if (state.activeTab === 'growth' && !state.growthData && !state.growthLoading) {
          var initRoster = getGrowthRoster(state.data);
          var defaultUid = state.growthUserId || (initRoster[0] ? initRoster[0].userId : '');
          if (defaultUid) {
            loadStudentGrowth(defaultUid, state.growthScope);
            return;
          }
        }
        paint();
        return;
      }

      // Deep-link to standalone Student Growth tab
      var openGrowthBtn = t.closest('[data-eas-open-growth]');
      if (openGrowthBtn) {
        var gUid = openGrowthBtn.getAttribute('data-eas-open-growth') || '';
        state.selectedStudentIndex = -1;
        if (typeof state.callbacks.onOpenStandaloneGrowth === 'function') {
          state.callbacks.onOpenStandaloneGrowth(
            gUid,
            (state.data && state.data.examSetId) || '',
            (state.data && state.data.courseId) || ''
          );
          return;
        }
        state.activeTab = 'growth';
        state.growthSelectedTopics = [];
        loadStudentGrowth(gUid, state.growthScope);
        return;
      }

      // Growth Prev / Next student
      var gNavBtn = t.closest('[data-eas-growth-nav]');
      if (gNavBtn) {
        var gDelta = parseInt(gNavBtn.getAttribute('data-eas-growth-nav'), 10) || 0;
        var gRoster = getGrowthRoster(state.data);
        var curGIdx = 0;
        for (var gi = 0; gi < gRoster.length; gi++) {
          if (gRoster[gi].userId === state.growthUserId) { curGIdx = gi; break; }
        }
        var nextGIdx = Math.max(0, Math.min(gRoster.length - 1, curGIdx + gDelta));
        if (gRoster[nextGIdx] && gRoster[nextGIdx].userId !== state.growthUserId) {
          state.growthSelectedTopics = [];
          loadStudentGrowth(gRoster[nextGIdx].userId, state.growthScope);
        }
        return;
      }

      // Growth Scope toggle
      var gScopeBtn = t.closest('[data-eas-growth-scope]');
      if (gScopeBtn) {
        var gScope = gScopeBtn.getAttribute('data-eas-growth-scope') || 'COURSE';
        if (gScope !== state.growthScope) {
          loadStudentGrowth(state.growthUserId, gScope);
        }
        return;
      }

      // Growth Topic Heatmap Filter chips
      var gTfBtn = t.closest('[data-eas-growth-topic-filter]');
      if (gTfBtn) {
        state.growthTopicFilter = gTfBtn.getAttribute('data-eas-growth-topic-filter') || 'ALL';
        paint();
        return;
      }

      // Growth Note focus topic chips
      var gNtBtn = t.closest('[data-eas-growth-note-topic]');
      if (gNtBtn) {
        var ntName = gNtBtn.getAttribute('data-eas-growth-note-topic') || '';
        var ntIdx = state.growthSelectedTopics.indexOf(ntName);
        if (ntIdx === -1) state.growthSelectedTopics.push(ntName);
        else state.growthSelectedTopics.splice(ntIdx, 1);
        paint();
        return;
      }

      // Delete coaching note
      var delNoteBtn = t.closest('[data-eas-delete-note]');
      if (delNoteBtn) {
        var delId = delNoteBtn.getAttribute('data-eas-delete-note') || '';
        if (delId && typeof state.callbacks.onDeleteCoachingNote === 'function') {
          delNoteBtn.disabled = true;
          Promise.resolve(state.callbacks.onDeleteCoachingNote(delId)).then(function () {
            if (state.growthData && Array.isArray(state.growthData.coachingNotes)) {
              state.growthData.coachingNotes = state.growthData.coachingNotes.filter(function (n) { return n.noteId !== delId; });
            }
            if (global.PBNotify) global.PBNotify.toast('success', 'Note Deleted', 'Private coaching note removed.');
            paint();
          }).catch(function (err) {
            delNoteBtn.disabled = false;
            if (global.PBNotify) global.PBNotify.toast('danger', 'Delete Failed', (err && err.message) || 'Could not delete note.');
          });
        }
        return;
      }

      // Histogram mode toggle
      var histBtn = t.closest('[data-eas-hist-mode]');
      if (histBtn) {
        state.histMode = histBtn.getAttribute('data-eas-hist-mode') || 'decile';
        paint();
        return;
      }

      // Smart jump pills
      var jumpBtn = t.closest('[data-eas-jump]');
      if (jumpBtn) {
        var j = jumpBtn.getAttribute('data-eas-jump');
        if (j === 'reteach') { state.activeTab = 'questions'; state.qFilter = 'RETEACH'; state.qSort = 'MISSED'; }
        else if (j === 'flagged') { state.activeTab = 'questions'; state.qFilter = 'FLAGGED'; state.qSort = 'FLAGGED'; }
        else if (j === 'quality') { state.activeTab = 'questions'; state.qFilter = 'QUALITY'; state.qSort = 'DISC'; }
        else if (j === 'topics') { state.activeTab = 'topics'; }
        paint();
        return;
      }

      // Performance Band click -> filter Student Matrix
      var bandBtn = t.closest('[data-eas-band-jump]');
      if (bandBtn) {
        state.activeTab = 'students';
        state.stuSubTab = 'heatmap';
        state.stuBandFilter = bandBtn.getAttribute('data-eas-band-jump') || 'ALL';
        paint();
        return;
      }

      // Question filters
      var qfBtn = t.closest('[data-eas-q-filter]');
      if (qfBtn) {
        state.qFilter = qfBtn.getAttribute('data-eas-q-filter') || 'ALL';
        paint();
        return;
      }

      // Student sub-tabs & band filter
      var stuSubBtn = t.closest('[data-eas-stu-sub]');
      if (stuSubBtn) {
        state.stuSubTab = stuSubBtn.getAttribute('data-eas-stu-sub') || 'heatmap';
        if (state.stuSubTab === 'compare' && !state.compareData && state.compareExamIds.length >= 2) {
          triggerCompare();
          return;
        }
        paint();
        return;
      }
      var stuBandBtn = t.closest('[data-eas-stu-band]');
      if (stuBandBtn) {
        state.stuBandFilter = stuBandBtn.getAttribute('data-eas-stu-band') || 'ALL';
        paint();
        return;
      }

      // Open Student Drill-Down Drawer
      var openStuBtn = t.closest('[data-eas-open-stu]');
      if (openStuBtn) {
        state.selectedStudentIndex = parseInt(openStuBtn.getAttribute('data-eas-open-stu'), 10);
        paint();
        return;
      }
      var stuNavBtn = t.closest('[data-eas-stu-nav]');
      if (stuNavBtn) {
        var delta = parseInt(stuNavBtn.getAttribute('data-eas-stu-nav'), 10) || 0;
        var stus = (state.data && state.data.studentMatrix && state.data.studentMatrix.students) || [];
        state.selectedStudentIndex = Math.max(0, Math.min(stus.length - 1, state.selectedStudentIndex + delta));
        paint();
        return;
      }
      if (t.id === 'pb-eas-student-drawer-bd' || t.closest('[data-eas-action="close-drawer"]')) {
        state.selectedStudentIndex = -1;
        paint();
        return;
      }

      // Zoom diagram trigger & lightbox backdrop close
      if (t.id === 'pb-eas-img-zoom-overlay' || t.closest('[data-eas-action="close-img-zoom"]')) {
        state.zoomImage = null;
        paint();
        return;
      }
      var zoomBtn = t.closest('[data-eas-zoom-trigger]');
      if (zoomBtn) {
        var zImg = zoomBtn.querySelector('img');
        var zSrc = (zImg && zImg.getAttribute('src')) || '';
        if (zSrc) {
          state.zoomImage = {
            src: zSrc,
            alt: zoomBtn.getAttribute('data-zoom-alt') || 'Biology diagram',
            caption: zoomBtn.getAttribute('data-zoom-caption') || ''
          };
          paint();
        }
        return;
      }

      // Classroom Projection Mode (routed to persistent body-level portal so Fullscreen never drops)
      var projQBtn = t.closest('[data-eas-project-q]');
      if (projQBtn) {
        openProjectorAt(parseInt(projQBtn.getAttribute('data-eas-project-q'), 10) || 0);
        return;
      }

      // Retry failed diagram in Questions tab
      var qRetryBtn = t.closest('[data-eas-retry-img]');
      if (qRetryBtn) {
        var rFidQ = qRetryBtn.getAttribute('data-eas-retry-img') || '';
        if (rFidQ) {
          delete resolvedImageCache[rFidQ];
          var qSlot = qRetryBtn.closest('.pb-eas-img-slot');
          var qImg = qSlot && qSlot.querySelector('img[data-eas-file-id="' + rFidQ + '"]');
          var qRow = qRetryBtn.closest('.pb-eas-img-retry-row');
          if (qRow) qRow.remove();
          if (qImg) hydrateSingleAnalyticsImage(qImg);
        }
        return;
      }

      // Action buttons
      var actBtn = t.closest('[data-eas-action]');
      if (actBtn) {
        var act = actBtn.getAttribute('data-eas-action');
        if (act === 'toggle-hide-names') {
          if (state.mode === 'standalone-growth' || state.activeTab === 'growth') {
            state.hideGrowthNames = !state.hideGrowthNames;
            writeGrowthPrivacyPref(state.hideGrowthNames);
          } else {
            state.hideAnalyticsNames = !state.hideAnalyticsNames;
            writeAnalyticsPrivacyPref(state.hideAnalyticsNames);
          }
          paint();
        } else if (act === 'refresh' && typeof state.callbacks.onRefresh === 'function') {
          state.callbacks.onRefresh();
        } else if (act === 'refresh-growth') {
          loadStudentGrowth(state.growthUserId, state.growthScope);
        } else if (act === 'back-to-exam-analytics' && typeof state.callbacks.onBackToExamAnalytics === 'function') {
          state.callbacks.onBackToExamAnalytics(state.standaloneReturnExamSetId);
        } else if (act === 'open-projector') {
          openProjectorSummary();
        } else if (act === 'proj-toggle-key') {
          state.projectorRevealAnswer = !state.projectorRevealAnswer;
          paintProjector();
        } else if (act === 'proj-toggle-fullscreen') {
          toggleProjectorFullscreen();
        } else if (act === 'close-projector') {
          closeProjector();
        } else if (act === 'run-compare') {
          triggerCompare();
        } else if (act === 'inspect-attempt') {
          var aid = actBtn.getAttribute('data-attempt-id') || '';
          state.selectedStudentIndex = -1;
          paint();
          if (aid && typeof state.callbacks.onInspectAttempt === 'function') {
            state.callbacks.onInspectAttempt(aid);
          }
        } else if (act === 'csv-matrix') {
          if (csvMenu) csvMenu.classList.add('hidden');
          exportStudentMatrixCsv(state.data);
        } else if (act === 'csv-items') {
          if (csvMenu) csvMenu.classList.add('hidden');
          exportItemAnalysisCsv(state.data);
        } else if (act === 'print-brief') {
          printTeachingBriefPdf(state.data);
        } else if (act === 'print-student-report') {
          var stuList = (state.data && state.data.studentMatrix && state.data.studentMatrix.students) || [];
          var activeStu = stuList[state.selectedStudentIndex];
          if (activeStu) printStudentReportPdf(state.data, activeStu);
        } else if (act === 'print-growth-report') {
          printStudentGrowthReportPdf(state.data, state.growthData, Boolean(state.growthIncludeGoalInPrint));
        } else if (act === 'save-growth-note') {
          if (typeof state.callbacks.onSaveCoachingNote !== 'function' || !state.growthData || !state.growthData.student) return;
          var ntText = String(state.growthNoteText || '').trim();
          if (!ntText) {
            if (global.PBNotify) global.PBNotify.toast('warning', 'Note Required', 'Write a coaching observation before saving.');
            return;
          }
          state.growthSavingNote = true;
          paint();
          Promise.resolve(state.callbacks.onSaveCoachingNote({
            studentUserId: state.growthData.student.userId,
            courseId: (state.data && state.data.courseId) || '',
            examSetId: (state.data && state.data.examSetId) || '',
            focusTopics: state.growthSelectedTopics.slice(),
            noteText: ntText,
            nextGoal: String(state.growthNextGoal || '').trim()
          })).then(function (savedEnv) {
            state.growthSavingNote = false;
            state.growthNoteText = '';
            state.growthNextGoal = '';
            var savedNote = savedEnv && savedEnv.note ? savedEnv.note : null;
            if (savedNote && state.growthData) {
              if (!Array.isArray(state.growthData.coachingNotes)) state.growthData.coachingNotes = [];
              state.growthData.coachingNotes.unshift(savedNote);
            }
            if (global.PBNotify) global.PBNotify.toast('success', 'Coaching Note Saved', 'Saved privately for administrators only.');
            paint();
          }).catch(function (err) {
            state.growthSavingNote = false;
            if (global.PBNotify) global.PBNotify.toast('danger', 'Save Failed', (err && err.message) || 'Could not save note.');
            paint();
          });
        }
      }
    });

    rootEl.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t) return;
      if (t.id === 'pb-eas-q-sort') {
        state.qSort = t.value || 'ORDER';
        paint();
        return;
      }
      if (t.id === 'pb-eas-compare-stu-select') {
        state.compareSelectedUserId = t.value || '';
        paint();
        return;
      }
      if (t.id === 'pb-eas-growth-stu-select') {
        state.growthSelectedTopics = [];
        loadStudentGrowth(t.value || '', state.growthScope);
        return;
      }
      if (t.id === 'pb-eas-growth-course-select') {
        var nextCid = String(t.value || '').trim();
        if (!state.data) state.data = {};
        state.data.courseId = nextCid;
        state.growthScope = nextCid ? 'COURSE' : 'ALL';
        state.growthSelectedTopics = [];
        loadStudentGrowth(state.growthUserId, state.growthScope);
        return;
      }
      if (t.id === 'pb-eas-growth-include-goal') {
        state.growthIncludeGoalInPrint = Boolean(t.checked);
        return;
      }
      var cmpId = t.getAttribute && t.getAttribute('data-eas-compare-chk');
      if (cmpId) {
        var idx = state.compareExamIds.indexOf(cmpId);
        if (t.checked && idx === -1) {
          if (state.compareExamIds.length >= 5) {
            t.checked = false;
            if (global.PBNotify) global.PBNotify.toast('warning', 'Maximum 5 Exams', 'Select up to 5 exams for comparison.');
            return;
          }
          state.compareExamIds.push(cmpId);
        } else if (!t.checked && idx !== -1) {
          state.compareExamIds.splice(idx, 1);
        }
        paint();
      }
    });

    rootEl.addEventListener('input', function (ev) {
      var t = ev.target;
      if (!t) return;
      if (t.id === 'pb-eas-q-search') {
        state.qSearch = t.value || '';
        var pos = t.selectionStart;
        paint();
        var ref = rootEl.querySelector('#pb-eas-q-search');
        if (ref) { ref.focus(); try { ref.setSelectionRange(pos, pos); } catch (_e) {} }
      } else if (t.id === 'pb-eas-stu-search') {
        state.stuSearch = t.value || '';
        var pos2 = t.selectionStart;
        paint();
        var ref2 = rootEl.querySelector('#pb-eas-stu-search');
        if (ref2) { ref2.focus(); try { ref2.setSelectionRange(pos2, pos2); } catch (_e) {} }
      } else if (t.id === 'pb-eas-growth-note-text') {
        state.growthNoteText = t.value || '';
      } else if (t.id === 'pb-eas-growth-next-goal') {
        state.growthNextGoal = t.value || '';
      }
    });

    // Tooltip delegation (mouse & keyboard focus)
    rootEl.addEventListener('pointerover', function (ev) {
      var tgt = ev.target && ev.target.closest ? ev.target.closest('.pb-eas-tip-target') : null;
      if (tgt && tgt.getAttribute('data-tip')) {
        showTip(ev, tgt.getAttribute('data-tip'));
      }
    });
    rootEl.addEventListener('pointermove', function (ev) {
      var tgt = ev.target && ev.target.closest ? ev.target.closest('.pb-eas-tip-target') : null;
      if (tgt && tgt.getAttribute('data-tip')) {
        showTip(ev, tgt.getAttribute('data-tip'));
      }
    });
    rootEl.addEventListener('pointerout', function (ev) {
      var tgt = ev.target && ev.target.closest ? ev.target.closest('.pb-eas-tip-target') : null;
      if (tgt) hideTip();
    });
    rootEl.addEventListener('focusin', function (ev) {
      var tgt = ev.target && ev.target.closest ? ev.target.closest('.pb-eas-tip-target') : null;
      if (tgt && tgt.getAttribute('data-tip')) {
        var r = tgt.getBoundingClientRect();
        showTip({ clientX: r.left + r.width / 2, clientY: r.top }, tgt.getAttribute('data-tip'));
      }
    });
    rootEl.addEventListener('focusout', function () { hideTip(); });
  }

  function triggerCompare() {
    if (typeof state.callbacks.onCompare !== 'function') return;
    if (state.compareExamIds.length < 2) {
      if (global.PBNotify) global.PBNotify.toast('info', 'Select Exams', 'Select at least 2 exams to plot a trend.');
      return;
    }
    state.compareLoading = true;
    paint();
    Promise.resolve(state.callbacks.onCompare(state.compareExamIds.slice()))
      .then(function (cmpData) {
        state.compareData = cmpData || { exams: [], studentTrends: [] };
        state.compareLoading = false;
        paint();
      })
      .catch(function (err) {
        state.compareLoading = false;
        paint();
        if (global.PBNotify) global.PBNotify.toast('danger', 'Comparison Failed', (err && err.message) || 'Could not load cross-exam comparison.');
      });
  }

  // ==================== PHASE 6C: UTF-8 BOM INJECTION-SAFE CSV EXPORTS ====================

  function sanitizeCsvCell(val) {
    var s = String(val === undefined || val === null ? '' : val).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    // CSV Formula Injection Neutralization (=, +, -, @, tab, CR)
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    if (/[",\n\r]/.test(s) || s.charAt(0) === "'") {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function buildCsvContent(headers, rows) {
    var lines = [headers.map(sanitizeCsvCell).join(',')];
    for (var i = 0; i < rows.length; i++) {
      lines.push(rows[i].map(sanitizeCsvCell).join(','));
    }
    return lines.join('\r\n');
  }

  function downloadUtf8BomCsv(filename, headers, rows) {
    var csvBody = buildCsvContent(headers, rows);
    var blob = new Blob(['\uFEFF' + csvBody], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      try { document.body.removeChild(a); } catch (_e1) {}
      try { URL.revokeObjectURL(url); } catch (_e2) {}
    }, 1000);
    if (global.PBNotify) {
      global.PBNotify.toast('success', 'CSV Exported', 'Downloaded ' + filename);
    }
  }

  function safeFilenamePart(raw) {
    return String(raw || 'EXAM').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'EXAM';
  }

  function exportStudentMatrixCsv(d) {
    if (!d) return;
    var students = (d.studentMatrix && Array.isArray(d.studentMatrix.students)) ? d.studentMatrix.students : [];
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var headers = [
      'Rank', 'Percentile', 'Student Name', 'Username', 'Score Display', 'Score (%)',
      'Performance Band', 'Time Spent', 'Correct', 'Partial', 'Wrong', 'Unanswered', 'Flagged'
    ];
    items.forEach(function (it) {
      headers.push('Q' + it.displayOrder + ' (' + it.questionCode + ')');
    });
    var rows = students.map(function (stu, sIdx) {
      var r = [
        stu.rank,
        fmtNum(stu.percentile, 1),
        maskStudentName(stu, stu.userId, sIdx),
        maskUsername(stu.username),
        stu.scoreDisplay,
        fmtNum(stu.scorePct, 1),
        bandShortLabel(stu.bandKey),
        fmtDur(stu.timeSpentSec),
        stu.correctCount,
        stu.partialCount,
        stu.wrongCount,
        stu.unansweredCount,
        stu.flaggedCount
      ];
      items.forEach(function (it) {
        var cell = stu.cellsByQuestionId && stu.cellsByQuestionId[it.questionId];
        r.push(cell ? (cell.state + ' [' + cell.selectedSummary + ']') : '');
      });
      return r;
    });
    downloadUtf8BomCsv(safeFilenamePart(d.examCode) + '_Student_Score_Matrix.csv', headers, rows);
  }

  function exportItemAnalysisCsv(d) {
    if (!d) return;
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var headers = [
      'Q#', 'Question Code', 'Question Type', 'Topics', 'Delivered', 'Answered',
      'Correct', 'Partial', 'Wrong', 'Unanswered', 'Correct (%)', 'Difficulty (p)',
      'Difficulty Band', 'Discrimination (D)', 'Point-Biserial (r_pb)', 'Quality Flag',
      'Flagged (%)', 'Average Score', 'Top Misconception'
    ];
    var rows = items.map(function (it) {
      var topMisc = '';
      if (Array.isArray(it.choiceDistribution)) {
        var hit = it.choiceDistribution.find(function (c) { return c.isTopMisconception; });
        if (hit) topMisc = hit.optionKey + ' (' + fmtNum(hit.pct, 1) + '%)';
      }
      return [
        'Q' + it.displayOrder,
        it.questionCode,
        it.questionType,
        (it.topicTags || []).join('; ') || 'General / Uncategorized',
        it.deliveredCount,
        it.answeredCount,
        it.correctCount,
        it.partialCount,
        it.wrongCount,
        it.unansweredCount,
        fmtNum(it.correctRatePct, 1),
        fmtNum(it.difficultyIndex, 3),
        it.difficultyBand,
        it.discriminationIndex !== null ? fmtNum(it.discriminationIndex, 3) : 'N/A',
        it.pointBiserial !== null ? fmtNum(it.pointBiserial, 3) : 'N/A',
        it.qualityFlag,
        fmtNum(it.flaggedRatePct, 1),
        it.averagePointsDisplay,
        topMisc || '-'
      ];
    });
    downloadUtf8BomCsv(safeFilenamePart(d.examCode) + '_Item_Analysis_Report.csv', headers, rows);
  }

  // ==================== PHASE 6C: SCOPED NATIVE A4 PRINTABLE PDF REPORTS ====================

  function formatNowBkkLabel() {
    var nowIso = new Date().toISOString();
    if (
      typeof window !== 'undefined' &&
      window.PBClientCore &&
      typeof window.PBClientCore.formatFriendlyBkkTimestamp === 'function'
    ) {
      return window.PBClientCore.formatFriendlyBkkTimestamp(nowIso, { includeTz: true }).text;
    }
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Bangkok',
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: false
      }).format(new Date()).replace(', ', ' \u00B7 ') + ' ICT';
    } catch (_e) {
      return nowIso;
    }
  }

  function ensurePrintRoot() {
    var el = document.getElementById('pb-eas-print-root');
    if (!el) {
      el = document.createElement('div');
      el.id = 'pb-eas-print-root';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    return el;
  }

  function invokeScopedNativePrint(bodyClassName, docTitle, htmlContent) {
    var root = ensurePrintRoot();
    root.innerHTML = htmlContent;
    var prevTitle = document.title;
    var cleaned = false;
    var fallbackTimer = null;
    var hiddenPrintSiblings = [];
    var siblingsHidden = false;

    function hideSiblingsForPrint() {
      if (siblingsHidden) return;
      siblingsHidden = true;
      hiddenPrintSiblings = [];
      var children = document.body ? document.body.children : [];
      for (var i = 0; i < children.length; i++) {
        var child = children[i];
        if (!child || child === root || child.id === 'pb-eas-print-root') continue;
        hiddenPrintSiblings.push({
          el: child,
          val: child.style.getPropertyValue('display'),
          prio: child.style.getPropertyPriority('display')
        });
        child.style.setProperty('display', 'none', 'important');
      }
      // Explicitly guard portaled modal / backdrop / drawer if nested anywhere
      var explicitOverlays = document.querySelectorAll('#admin-exam-regrade-analytics-modal-card, .pb-admin-modal-card, .pb-admin-modal-backdrop, #pb-eas-student-drawer, #pb-eas-student-drawer-bd, .pb-eas-drawer-backdrop, #admin-exams-studio-header-card, #admin-exams-studio-subnav, .pb-analytics-page-bar, #pb-analytics-pub-regrade-drawer, #pb-analytics-legacy-table-drawer');
      for (var j = 0; j < explicitOverlays.length; j++) {
        var ov = explicitOverlays[j];
        if (!ov || ov === root || root.contains(ov)) continue;
        var alreadyTracked = false;
        for (var k = 0; k < hiddenPrintSiblings.length; k++) {
          if (hiddenPrintSiblings[k].el === ov) { alreadyTracked = true; break; }
        }
        if (!alreadyTracked) {
          hiddenPrintSiblings.push({
            el: ov,
            val: ov.style.getPropertyValue('display'),
            prio: ov.style.getPropertyPriority('display')
          });
          ov.style.setProperty('display', 'none', 'important');
        }
      }
    }

    function restoreHiddenSiblings() {
      if (!siblingsHidden) return;
      siblingsHidden = false;
      for (var i = 0; i < hiddenPrintSiblings.length; i++) {
        var rec = hiddenPrintSiblings[i];
        if (!rec || !rec.el || !rec.el.style) continue;
        if (rec.val) {
          rec.el.style.setProperty('display', rec.val, rec.prio || '');
        } else {
          rec.el.style.removeProperty('display');
        }
      }
      hiddenPrintSiblings = [];
    }

    function cleanup() {
      if (cleaned) return;
      cleaned = true;
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
      restoreHiddenSiblings();
      document.body.classList.remove('pb-print-analytics-brief', 'pb-print-student-report');
      document.title = prevTitle;
      window.removeEventListener('afterprint', cleanup);
      window.removeEventListener('focus', onFocusCleanup);
    }
    function onFocusCleanup() {
      setTimeout(cleanup, 250);
    }

    document.body.classList.remove('pb-print-analytics-brief', 'pb-print-student-report');
    document.body.classList.add(bodyClassName);
    if (docTitle) document.title = docTitle;
    window.addEventListener('afterprint', cleanup);
    window.addEventListener('focus', onFocusCleanup);
    fallbackTimer = setTimeout(cleanup, 60000);

    var printed = false;
    function firePrint() {
      if (printed || cleaned) return;
      printed = true;
      hideSiblingsForPrint();
      try {
        window.print();
      } catch (_ePrint) {
        cleanup();
      }
    }

    var waitPromises = [];
    if (document.fonts && document.fonts.ready) {
      waitPromises.push(document.fonts.ready.catch(function () {}));
    }
    var pImgs = root.querySelectorAll('img');
    for (var ii = 0; ii < pImgs.length; ii++) {
      if (!pImgs[ii].complete) {
        waitPromises.push(new Promise(function (res) {
          var im = pImgs[ii];
          im.addEventListener('load', res, { once: true });
          im.addEventListener('error', res, { once: true });
        }));
      }
    }
    var safetyCap = setTimeout(firePrint, 350);
    Promise.all(waitPromises).then(function () {
      clearTimeout(safetyCap);
      setTimeout(firePrint, 40);
    });
  }

  function buildStudentTopicComparisonSvg(topics, stu) {
    var list = Array.isArray(topics) ? topics : [];
    if (list.length === 0) return '';
    var rowH = 26;
    var padL = 205, padR = 54, padT = 18, padB = 18;
    var W = 640;
    var H = padT + padB + list.length * rowH;
    var plotW = W - padL - padR;

    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Student versus class topic mastery chart" style="width:100%;height:auto;display:block;">';
    [0, 25, 50, 75, 100].forEach(function (g) {
      var gx = padL + (g / 100) * plotW;
      svg += '<line x1="' + gx.toFixed(1) + '" y1="' + (padT - 4) + '" x2="' + gx.toFixed(1) + '" y2="' + (H - padB) + '" stroke="#e2e8f0" stroke-width="1"/>';
      svg += '<text x="' + gx.toFixed(1) + '" y="' + (H - 4) + '" text-anchor="middle" font-size="9" fill="#64748b">' + g + '%</text>';
    });
    list.forEach(function (t, idx) {
      var y = padT + idx * rowH;
      var sVal = stu.topicPctMap && stu.topicPctMap[t.topicName] !== undefined ? Number(stu.topicPctMap[t.topicName]) : 0;
      var cVal = Number(t.avgCorrectPct) || 0;
      var fill = sVal >= 80 ? '#047857' : (sVal >= 65 ? '#0d9488' : (sVal >= 50 ? '#d97706' : '#be123c'));
      var barW = (Math.max(0, Math.min(100, sVal)) / 100) * plotW;
      var classX = padL + (Math.max(0, Math.min(100, cVal)) / 100) * plotW;
      var labelTrim = t.topicName.length > 34 ? (t.topicName.slice(0, 32) + '..') : t.topicName;
      svg += '<text x="' + (padL - 8) + '" y="' + (y + 13) + '" text-anchor="end" font-size="10" font-weight="700" fill="#1e293b">' + esc(labelTrim) + '</text>';
      svg += '<rect x="' + padL + '" y="' + (y + 3) + '" width="' + plotW + '" height="14" rx="4" fill="#f1f5f9"/>';
      svg += '<rect x="' + padL + '" y="' + (y + 3) + '" width="' + barW.toFixed(1) + '" height="14" rx="4" fill="' + fill + '"/>';
      svg += '<line x1="' + classX.toFixed(1) + '" y1="' + (y + 1) + '" x2="' + classX.toFixed(1) + '" y2="' + (y + 19) + '" stroke="#0f172a" stroke-width="2"/>';
      svg += '<text x="' + (padL + plotW + 6) + '" y="' + (y + 13) + '" font-size="10" font-weight="800" fill="' + fill + '">' + fmtNum(sVal, 0) + '%</text>';
    });
    svg += '</svg>';
    return svg;
  }

  function printTeachingBriefPdf(d) {
    if (!d) return;
    var sm = d.summaryMetrics || {};
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var topics = Array.isArray(d.topicAnalytics) ? d.topicAnalytics : [];
    var bands = Array.isArray(d.performanceBands) ? d.performanceBands : [];
    var reteachItems = items.slice().sort(function (a, b) { return a.correctRatePct - b.correctRatePct; }).slice(0, 6);

    var html =
      '<div class="pb-eas-print-page">' +
        '<div class="pb-eas-print-header">' +
          '<div class="pb-eas-print-brand">' +
            '<img src="assets/logo.webp" alt="Pattanabhumi Biology" class="pb-eas-print-logo"/>' +
            '<div>' +
              '<div class="pb-eas-print-kicker">Pattanabhumi Biology LMS &middot; Class Teaching Brief</div>' +
              '<h1 class="pb-eas-print-h1">[' + esc(d.examCode || 'EXAM') + '] ' + esc(d.examTitle || 'Examination Analytics') + '</h1>' +
            '</div>' +
          '</div>' +
          '<div class="pb-eas-print-meta">Generated: ' + esc(formatNowBkkLabel()) + '<br/>Participants: <strong>' + (sm.participantCount || 0) + '</strong></div>' +
        '</div>' +
        '<div class="pb-eas-print-kpi-grid">' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Mean / Median</div><div class="k-val">' + fmtNum(sm.meanPct, 1) + '% / ' + fmtNum(sm.medianPct, 1) + '%</div><div class="k-sub">SD ' + fmtNum(sm.stdDevPct, 1) + '%</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Pass Rate</div><div class="k-val">' + fmtNum(sm.passRatePct, 1) + '%</div><div class="k-sub">Threshold ' + fmtNum(sm.passThresholdPct || 60, 0) + '%</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">High / Low</div><div class="k-val">' + fmtNum(sm.highestPct, 1) + '% / ' + fmtNum(sm.lowestPct, 1) + '%</div><div class="k-sub">Avg Time ' + esc(fmtDur(sm.meanTimeSec)) + '</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Reliability (<span style="text-transform:none;">\u03B1</span>)</div><div class="k-val">' + (sm.reliabilityAlpha !== null && sm.reliabilityAlpha !== undefined ? fmtNum(sm.reliabilityAlpha, 2) : 'N/A') + '</div><div class="k-sub">' + esc(String(sm.reliabilityBand || 'INSUFFICIENT_DATA').replace(/_/g, ' ')) + '</div></div>' +
        '</div>' +
        '<div class="pb-eas-print-section">' +
          '<h2 class="pb-eas-print-h2">Score Distribution &amp; Mastery Bands</h2>' +
          buildHistogramSvg(d.scoreHistogram, sm) +
          '<div class="pb-eas-print-bands">' +
            bands.map(function (b) {
              return '<span class="pb-eas-print-band-chip" style="border-color:' + bandColor(b.key) + ';color:' + bandColor(b.key) + ';">' + esc(b.label) + ': <strong>' + b.count + ' (' + fmtNum(b.pctOfClass, 1) + '%)</strong></span>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="pb-eas-print-section">' +
          '<h2 class="pb-eas-print-h2">Priority Reteach Questions &amp; Top Misconceptions</h2>' +
          '<table class="pb-eas-print-table"><thead><tr><th>Q#</th><th>Code / Topic</th><th>Correct %</th><th>Flagged %</th><th>Disc (D / r)</th><th>Top Misconception</th></tr></thead><tbody>' +
            reteachItems.map(function (it) {
              var misc = '-';
              if (Array.isArray(it.choiceDistribution)) {
                var hit = it.choiceDistribution.find(function (c) { return c.isTopMisconception; });
                if (hit) misc = hit.optionKey + ' (' + fmtNum(hit.pct, 1) + '%)';
              }
              return '<tr><td><strong>Q' + it.displayOrder + '</strong></td><td>' + esc(it.questionCode) + ' &middot; ' + esc((it.topicTags || [])[0] || 'General') + '</td><td>' + fmtNum(it.correctRatePct, 1) + '%</td><td>' + fmtNum(it.flaggedRatePct, 1) + '%</td><td>' + (it.discriminationIndex !== null ? fmtNum(it.discriminationIndex, 2) : 'N/A') + ' / ' + (it.pointBiserial !== null ? fmtNum(it.pointBiserial, 2) : 'N/A') + '</td><td>' + esc(misc) + '</td></tr>';
            }).join('') +
          '</tbody></table>' +
        '</div>' +
        '<div class="pb-eas-print-section">' +
          '<h2 class="pb-eas-print-h2">Weakest Topics &amp; Suggested Reteach Allocation</h2>' +
          '<table class="pb-eas-print-table"><thead><tr><th>Topic</th><th>Items</th><th>Class Mastery</th><th>Suggested Reteach %</th><th>Hardest Questions</th></tr></thead><tbody>' +
            topics.slice(0, 8).map(function (t) {
              return '<tr><td><strong>' + esc(t.topicName) + '</strong></td><td>' + t.itemCount + '</td><td>' + fmtNum(t.avgCorrectPct, 1) + '%</td><td>' + fmtNum(t.suggestedReteachWeightPct, 1) + '%</td><td>' + esc((t.hardestQuestionCodes || []).join(', ') || '-') + '</td></tr>';
            }).join('') +
          '</tbody></table>' +
        '</div>' +
      '</div>';

    invokeScopedNativePrint('pb-print-analytics-brief', safeFilenamePart(d.examCode) + '_Teaching_Brief', html);
  }

  function printStudentReportPdf(d, stu) {
    if (!d || !stu) return;
    var sm = d.summaryMetrics || {};
    var items = Array.isArray(d.itemAnalytics) ? d.itemAnalytics : [];
    var topics = Array.isArray(d.topicAnalytics) ? d.topicAnalytics : [];
    var deltaMean = (Number(stu.scorePct) || 0) - (Number(sm.meanPct) || 0);
    var totalQ = Math.max(1, stu.correctCount + stu.partialCount + stu.wrongCount + stu.unansweredCount);

    // Strictly private student study focus (zero other students' names/scores exposed)
    var sortedTopics = topics.map(function (t) {
      var sv = stu.topicPctMap && stu.topicPctMap[t.topicName] !== undefined ? Number(stu.topicPctMap[t.topicName]) : 0;
      return { topicName: t.topicName, studentPct: sv, classPct: Number(t.avgCorrectPct) || 0 };
    }).sort(function (a, b) { return a.studentPct - b.studentPct; });
    var priorityTopics = sortedTopics.filter(function (t) { return t.studentPct < 70; }).slice(0, 3);
    var strongTopics = sortedTopics.slice().reverse().filter(function (t) { return t.studentPct >= 75; }).slice(0, 3);
    var missedCodes = [];
    items.forEach(function (it) {
      var cell = stu.cellsByQuestionId && stu.cellsByQuestionId[it.questionId];
      if (cell && (cell.state === 'WRONG' || cell.state === 'UNANSWERED' || cell.isFlagged)) {
        missedCodes.push('Q' + it.displayOrder + (cell.isFlagged ? ' (Flagged)' : ''));
      }
    });

    var studyGuidance = [];
    if (priorityTopics.length > 0) {
      studyGuidance.push('Priority review topics: ' + priorityTopics.map(function (t) { return t.topicName + ' (' + fmtNum(t.studentPct, 0) + '%)'; }).join(', ') + '.');
    } else {
      studyGuidance.push('Strong overall mastery across all assessed topics. Maintain accuracy under timed exam pacing.');
    }
    if (strongTopics.length > 0) {
      studyGuidance.push('Strongest areas: ' + strongTopics.map(function (t) { return t.topicName + ' (' + fmtNum(t.studentPct, 0) + '%)'; }).join(', ') + '.');
    }
    if (missedCodes.length > 0) {
      studyGuidance.push('Recommended questions to revisit first: ' + missedCodes.slice(0, 10).join(', ') + (missedCodes.length > 10 ? ' (+' + (missedCodes.length - 10) + ' more)' : '') + '.');
    }

    var html =
      '<div class="pb-eas-print-page">' +
        '<div class="pb-eas-print-header">' +
          '<div class="pb-eas-print-brand">' +
            '<img src="assets/logo.webp" alt="Pattanabhumi Biology" class="pb-eas-print-logo"/>' +
            '<div>' +
              '<div class="pb-eas-print-kicker">Pattanabhumi Biology &middot; Individual Examination Performance Report</div>' +
              '<h1 class="pb-eas-print-h1">' + esc(maskStudentName(stu, stu.userId, state.selectedStudentIndex)) + (maskUsername(stu.username) ? ' (' + esc(maskUsername(stu.username)) + ')' : '') + '</h1>' +
              '<div class="pb-eas-print-sub">[' + esc(d.examCode || 'EXAM') + '] ' + esc(d.examTitle || '') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="pb-eas-print-meta">Attempt Date: ' + esc(
            (typeof window !== 'undefined' &&
              window.PBClientCore &&
              typeof window.PBClientCore.formatFriendlyBkkTimestamp === 'function')
              ? window.PBClientCore.formatFriendlyBkkTimestamp(stu.submittedAtBangkok || stu.submittedAtUtc || '', { fallback: '\u2014' }).text
              : (stu.submittedAtBangkok || '\u2014')
          ) + '<br/>Generated: ' + esc(formatNowBkkLabel()) + '</div>' +
        '</div>' +

        '<div class="pb-eas-print-kpi-grid">' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Student Score</div><div class="k-val" style="color:' + bandColor(stu.bandKey) + ';">' + fmtNum(stu.scorePct, 1) + '%</div><div class="k-sub">' + esc(stu.scoreDisplay) + ' &middot; ' + esc(bandShortLabel(stu.bandKey)) + '</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">vs Class Avg / Med</div><div class="k-val" style="color:' + (deltaMean >= 0 ? '#047857' : '#be123c') + ';">' + (deltaMean >= 0 ? '+' : '') + deltaMean.toFixed(1) + '%</div><div class="k-sub">Avg ' + fmtNum(sm.meanPct, 1) + '% &middot; Med ' + fmtNum(sm.medianPct, 1) + '%</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Rank &amp; Percentile</div><div class="k-val">#' + stu.rank + ' / ' + (sm.participantCount || 1) + '</div><div class="k-sub">' + fmtNum(stu.percentile, 0) + 'th Percentile</div></div>' +
          '<div class="pb-eas-print-kpi"><div class="k-lbl">Time &amp; Flagged</div><div class="k-val">' + esc(fmtDur(stu.timeSpentSec)) + '</div><div class="k-sub">Class Avg ' + esc(fmtDur(sm.meanTimeSec)) + ' &middot; ' + stu.flaggedCount + ' Flagged</div></div>' +
        '</div>' +

        '<div class="pb-eas-print-section">' +
          '<div style="font-size:10px;font-weight:700;color:#475569;margin-bottom:4px;">Accuracy Breakdown: ' + stu.correctCount + ' Correct &middot; ' + stu.partialCount + ' Partial &middot; ' + stu.wrongCount + ' Wrong &middot; ' + stu.unansweredCount + ' Unanswered</div>' +
          '<div class="pb-eas-print-acc-bar">' +
            '<span style="width:' + ((stu.correctCount / totalQ) * 100).toFixed(2) + '%;background:#10b981;"></span>' +
            '<span style="width:' + ((stu.partialCount / totalQ) * 100).toFixed(2) + '%;background:#f59e0b;"></span>' +
            '<span style="width:' + ((stu.wrongCount / totalQ) * 100).toFixed(2) + '%;background:#e11d48;"></span>' +
            '<span style="width:' + ((stu.unansweredCount / totalQ) * 100).toFixed(2) + '%;background:#cbd5e1;"></span>' +
          '</div>' +
        '</div>' +

        (topics.length > 0
          ? '<div class="pb-eas-print-section">' +
              '<h2 class="pb-eas-print-h2">Topic Mastery Comparison (Bar = Student % &middot; Vertical Line = Class Avg %)</h2>' +
              buildStudentTopicComparisonSvg(topics, stu) +
            '</div>'
          : '') +

        '<div class="pb-eas-print-focus-box">' +
          '<div style="font-size:10.5px;font-weight:800;text-transform:uppercase;color:#0f766e;margin-bottom:4px;">Personalized Study Focus</div>' +
          '<div style="font-size:10.5px;line-height:1.45;color:#0f172a;">' + studyGuidance.map(esc).join(' ') + '</div>' +
        '</div>' +

        '<div class="pb-eas-print-section">' +
          '<h2 class="pb-eas-print-h2">Per-Question Response Summary</h2>' +
          '<table class="pb-eas-print-table"><thead><tr><th>Q#</th><th>Topic</th><th>Result</th><th>Earned / Max</th><th>Flagged</th></tr></thead><tbody>' +
            items.map(function (it) {
              var cell = stu.cellsByQuestionId && stu.cellsByQuestionId[it.questionId];
              if (!cell) return '';
              return '<tr><td><strong>Q' + it.displayOrder + '</strong></td><td>' + esc((it.topicTags || [])[0] || 'General') + '</td><td>' + esc(cell.state) + '</td><td>' + esc(cell.awardedDisplay) + '</td><td>' + (cell.isFlagged ? 'Yes' : '-') + '</td></tr>';
            }).join('') +
          '</tbody></table>' +
        '</div>' +
      '</div>';

    invokeScopedNativePrint(
      'pb-print-student-report',
      safeFilenamePart(d.examCode) + '_' + safeFilenamePart(maskStudentName(stu, stu.userId, state.selectedStudentIndex)) + '_Report',
      html
    );
  }

  function render(containerEl, analyticsData, callbacks) {
    if (!containerEl) return;
    state.hideAnalyticsNames = readAnalyticsPrivacyPref();
    state.hideGrowthNames = readGrowthPrivacyPref();
    var modalCard = containerEl.closest ? containerEl.closest('#admin-exam-regrade-analytics-modal-card') : null;
    if (modalCard) modalCard.classList.add('is-analytics-studio-mounted');
    state.mode = 'exam';
    state.standaloneReturnExamSetId = '';
    if (state.activeTab === 'growth') state.activeTab = 'overview';
    state.rootEl = containerEl;
    state.data = analyticsData || {};
    state.callbacks = callbacks && typeof callbacks === 'object' ? callbacks : {};
    state.selectedStudentIndex = -1;
    state.projectorOpen = false;
    state.projectorView = 'summary';
    state.projectorIndex = 0;
    state.projectorFilter = 'all';
    state.projectorSplitPdf = false;
    state.projectorRevealAnswer = false;
    state.projectorReturnFocusEl = null;
    state.zoomImage = null;
    paintProjector();
    state.compareData = null;
    state.compareLoading = false;
    state.compareSelectedUserId = '';
    growthReqSeq += 1;
    state.growthUserId = '';
    state.growthScope = 'COURSE';
    state.growthData = null;
    state.growthLoading = false;
    state.growthError = '';
    state.growthTopicFilter = 'ALL';
    state.growthIncludeGoalInPrint = false;
    state.growthNoteText = '';
    state.growthNextGoal = '';
    state.growthSelectedTopics = [];
    state.growthSavingNote = false;
    var siblings = Array.isArray(state.data.courseExamsForCompare) ? state.data.courseExamsForCompare : [];
    state.compareExamIds = siblings.slice(-4).map(function (x) { return x.examSetId; });
    ensureGlobalProjectorListeners();
    bindEventsOnce(containerEl);
    paint();
  }

  function mountStandaloneStudentGrowth(hostEl, options) {
    if (!hostEl) return;
    state.hideAnalyticsNames = readAnalyticsPrivacyPref();
    state.hideGrowthNames = readGrowthPrivacyPref();
    var opts = options && typeof options === 'object' ? options : {};
    closeProjector();
    state.mode = 'standalone-growth';
    state.standaloneReturnExamSetId = String(opts.returnExamSetId || '');
    state.rootEl = hostEl;
    state.data = {
      courseId: String(opts.courseId || ''),
      examSetId: state.standaloneReturnExamSetId,
      examCode: '',
      title: 'Student Growth & Coaching',
      studentMatrix: { students: [] }
    };
    state.callbacks = opts.callbacks && typeof opts.callbacks === 'object' ? opts.callbacks : {};
    state.activeTab = 'growth';
    state.selectedStudentIndex = -1;
    state.growthScope = opts.scope || (opts.courseId ? 'COURSE' : 'ALL');
    state.growthUserId = String(opts.studentUserId || '');
    state.growthData = null;
    state.growthLoading = false;
    state.growthError = '';
    state.growthTopicFilter = 'ALL';
    state.growthNoteText = '';
    state.growthNextGoal = '';
    state.growthSelectedTopics = [];
    state.growthSavingNote = false;
    bindEventsOnce(hostEl);
    loadStudentGrowth(state.growthUserId, state.growthScope);
  }

  global.PBExamAnalyticsStudio = {
    render: render,
    mountStandaloneStudentGrowth: mountStandaloneStudentGrowth,
    closeProjector: closeProjector,
    exportStudentMatrixCsv: function () { return exportStudentMatrixCsv(state.data); },
    exportItemAnalysisCsv: function () { return exportItemAnalysisCsv(state.data); },
    printTeachingBriefPdf: function () { return printTeachingBriefPdf(state.data); },
    printStudentReportPdf: function (stu) { return printStudentReportPdf(state.data, stu); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
