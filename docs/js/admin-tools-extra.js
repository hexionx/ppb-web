/**
 * admin-tools-extra.js
 * On-demand lazy bundle for Admin-only diagnostic and QA utilities:
 *   - PBAdminConfigAdvisor (Settings & CMS completeness advisor for Admin Dashboard)
 *   - PBAdminPreviewBugCapture (Admin-Preview-only screenshot & annotation modal)
 *
 * Loaded via window.PBModuleLoader.ensureAdminToolsExtra().
 * Reads shared core shell helpers from window.PBAdminBridge.
 */
(function (global) {
  'use strict';

  function bridge() {
    return (global && global.PBAdminBridge) || {};
  }

  function toast(variant, title, message) {
    var b = bridge();
    var n = (typeof b.getNotify === 'function' ? b.getNotify() : null) || global.PBNotify;
    if (n && typeof n.toast === 'function') {
      n.toast(variant, title, message);
    }
  }

  /* ======================================================================
   * ADMIN CONFIGURATION COMPLETENESS ADVISOR (PBAdminConfigAdvisor)
   * ====================================================================== */
  var PBAdminConfigAdvisor = (function () {
    var PROMPT_DISMISS_KEY = 'pb_admin_cfg_prompt_dismissed_v1';
    var lastReport = null;
    var bound = false;

    function isPlaceholderValue(val, extraRegex) {
      var clean = String(val || '').trim();
      if (!clean) return true;
      if (/placeholder|example\.com/i.test(clean)) return true;
      if (extraRegex && extraRegex.test(clean)) return true;
      return false;
    }

    function evaluatePayload(data) {
      var pub = (data && data.publicSettings) || {};
      var priv = (data && data.privateSettings) || {};
      var cms = (data && data.publicWebsiteCms) || {};

      var missingA = [];
      if (isPlaceholderValue(pub.schoolName)) missingA.push('School Name is missing');
      if (isPlaceholderValue(pub.contactEmail)) missingA.push('Public Contact Email is unconfigured or placeholder');
      if (isPlaceholderValue(pub.contactLineUrl)) missingA.push('LINE Contact Link is unconfigured or placeholder');

      var missingB = [];
      if (isPlaceholderValue(priv.notificationRecipientEmail)) missingB.push('Admin Notification Email is empty');
      if (isPlaceholderValue(priv.promptPayTarget, /^000-?0-?0000$/)) missingB.push('PromptPay ID is placeholder or missing');
      if (isPlaceholderValue(priv.bankAccountName)) missingB.push('Bank Account Name is placeholder or missing');
      if (isPlaceholderValue(priv.bankName)) missingB.push('Bank Name is placeholder or missing');
      if (isPlaceholderValue(priv.bankAccountNumber, /^000-?0-?00000-?0$/)) missingB.push('Bank Account Number is placeholder or missing');

      var missingE = [];
      if (!cms.rawPublishedJson) missingE.push('Custom Public Website Copy has not been published yet');
      if (cms.hasUnpublishedDraft) missingE.push('Unpublished CMS draft changes are waiting to be published');
      if (!cms.instructorPortraitFileId) missingE.push('Instructor Portrait has not been uploaded (using default crest)');

      var sections = [
        {
          key: 'A',
          title: 'A. Public School & Contact Settings',
          subtitle: 'Visible on landing & contact pages',
          targetId: 'admin-settings-section-a',
          focusId: 'input-admin-contact-email',
          missing: missingA
        },
        {
          key: 'B',
          title: 'B. Notification & Banking Settings',
          subtitle: 'Shown only during student checkout',
          targetId: 'admin-settings-section-b',
          focusId: 'input-admin-notification-email',
          missing: missingB
        },
        {
          key: 'E',
          title: 'E. Public Website & Instructor CMS',
          subtitle: 'Hero, DEK cohort & instructor profile',
          targetId: 'admin-public-website-cms-card',
          focusId: 'input-admin-cms-hero-eyebrow',
          missing: missingE
        }
      ];

      var incompleteSections = sections.filter(function (s) { return s.missing.length > 0; });
      return { sections: sections, incompleteCount: incompleteSections.length };
    }

    function jumpToSettingsSection(targetId, focusId) {
      var b = bridge();
      if (typeof b.exitAdminExamsStudioMode === 'function' && typeof b.isExamStudioModeActive === 'function' && b.isExamStudioModeActive()) {
        b.exitAdminExamsStudioMode(true, { targetAdminTab: 'settings', skipDataLoad: false });
      }
      if ((typeof b.getCurrentActiveViewName === 'function' ? b.getCurrentActiveViewName() : '') !== 'admin') {
        if (typeof b.showSectionView === 'function') b.showSectionView('admin');
      }
      if ((typeof b.getCurrentAdminTab === 'function' ? b.getCurrentAdminTab() : '') !== 'settings') {
        if (typeof b.switchAdminSubTab === 'function') b.switchAdminSubTab('settings', true, false);
      }
      setTimeout(function () {
        var targetEl = document.getElementById(targetId);
        if (targetEl) {
          if (typeof b.scrollToSectionHeader === 'function') {
            b.scrollToSectionHeader(targetEl, { fromUserAction: true });
          }
          targetEl.classList.remove('pb-section-focus-pulse');
          void targetEl.offsetWidth;
          targetEl.classList.add('pb-section-focus-pulse');
          setTimeout(function () { targetEl.classList.remove('pb-section-focus-pulse'); }, 2400);
        }
        if (focusId) {
          var focusEl = document.getElementById(focusId);
          if (focusEl && typeof focusEl.focus === 'function') {
            try { focusEl.focus({ preventScroll: true }); } catch (_eFoc) {}
          }
        }
      }, 60);
    }

    function renderReport(report) {
      var b = bridge();
      var setTextFn = typeof b.setText === 'function' ? b.setText : function (id, txt) {
        var el = document.getElementById(id);
        if (el) el.textContent = txt !== undefined && txt !== null ? String(txt) : '';
      };
      var activeAdminTab = typeof b.getCurrentAdminTab === 'function' ? b.getCurrentAdminTab() : '';

      lastReport = report;
      var settingsBanner = document.getElementById('admin-settings-completeness-banner');
      var settingsGrid = document.getElementById('admin-settings-completeness-grid');
      var overviewPrompt = document.getElementById('admin-overview-config-prompt');
      var overviewActions = document.getElementById('admin-overview-config-prompt-actions');

      if (settingsBanner && settingsGrid) {
        while (settingsGrid.firstChild) settingsGrid.removeChild(settingsGrid.firstChild);
        if (report.incompleteCount === 0) {
          settingsBanner.classList.add('hidden');
        } else {
          settingsBanner.classList.remove('hidden');
          setTextFn(
            'admin-settings-completeness-summary',
            report.incompleteCount + ' of 3 core configuration areas (Sections A, B, E) still need attention before students see final school and payment details.'
          );
          report.sections.forEach(function (sec) {
            var card = document.createElement('div');
            card.className = 'pb-settings-section-check ' + (sec.missing.length > 0 ? 'is-missing' : 'is-complete');

            var top = document.createElement('div');
            var badge = document.createElement('span');
            badge.className = 'badge ' + (sec.missing.length > 0 ? 'badge-incomplete' : 'badge-ok');
            badge.textContent = sec.missing.length > 0 ? (sec.missing.length + (sec.missing.length === 1 ? ' Item Incomplete' : ' Items Incomplete')) : 'Configured';
            top.appendChild(badge);

            var h4 = document.createElement('h4');
            h4.style.cssText = 'margin: 6px 0 2px 0; font-size: 0.9rem; color: var(--color-brand-deep);';
            h4.textContent = sec.title;
            top.appendChild(h4);

            var sub = document.createElement('p');
            sub.style.cssText = 'margin: 0; font-size: 0.78rem; color: var(--color-text-muted);';
            sub.textContent = sec.subtitle;
            top.appendChild(sub);

            if (sec.missing.length > 0) {
              var ul = document.createElement('ul');
              ul.className = 'pb-settings-check-items';
              sec.missing.forEach(function (m) {
                var li = document.createElement('li');
                li.textContent = m;
                ul.appendChild(li);
              });
              top.appendChild(ul);
            }
            card.appendChild(top);

            if (sec.missing.length > 0) {
              var btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'btn btn-secondary btn-sm';
              btn.textContent = 'Finish Section ' + sec.key;
              btn.addEventListener('click', function () {
                jumpToSettingsSection(sec.targetId, sec.focusId);
              });
              card.appendChild(btn);
            }
            settingsGrid.appendChild(card);
          });
        }
      }

      if (overviewPrompt && overviewActions) {
        while (overviewActions.firstChild) overviewActions.removeChild(overviewActions.firstChild);
        var promptDismissed = false;
        try {
          promptDismissed = Boolean(window.sessionStorage && window.sessionStorage.getItem(PROMPT_DISMISS_KEY) === '1');
        } catch (_eD) {}
        if (report.incompleteCount === 0 || promptDismissed || activeAdminTab === 'settings') {
          overviewPrompt.classList.add('hidden');
        } else {
          var missingNames = report.sections
            .filter(function (s) { return s.missing.length > 0; })
            .map(function (s) { return s.title; });
          setTextFn(
            'admin-overview-config-prompt-message',
            'The following areas still use defaults or placeholders: ' + missingNames.join(' | ') + '.'
          );
          report.sections.forEach(function (sec) {
            if (sec.missing.length === 0) return;
            var jBtn = document.createElement('button');
            jBtn.type = 'button';
            jBtn.className = 'btn btn-secondary btn-sm';
            jBtn.textContent = 'Complete Section ' + sec.key;
            jBtn.addEventListener('click', function () {
              jumpToSettingsSection(sec.targetId, sec.focusId);
            });
            overviewActions.appendChild(jBtn);
          });
          overviewPrompt.classList.remove('hidden');
        }
      }
    }

    function syncOverviewPromptVisibility() {
      var b = bridge();
      var activeAdminTab = typeof b.getCurrentAdminTab === 'function' ? b.getCurrentAdminTab() : '';
      if (lastReport) {
        renderReport(lastReport);
      } else {
        var p = document.getElementById('admin-overview-config-prompt');
        if (p && activeAdminTab === 'settings') p.classList.add('hidden');
      }
    }

    function updateFromDomAndCms(cmsData) {
      var b = bridge();
      var readVal = function (id) {
        var el = document.getElementById(id);
        return el && typeof el.value === 'string' ? el.value.trim() : '';
      };
      var fallbackCms = typeof b.getCurrentAdminPublicCmsState === 'function' ? b.getCurrentAdminPublicCmsState() : null;
      var payload = {
        publicSettings: {
          schoolName: readVal('input-admin-school-name'),
          contactEmail: readVal('input-admin-contact-email'),
          contactLineUrl: readVal('input-admin-line-url')
        },
        privateSettings: {
          notificationRecipientEmail: readVal('input-admin-notification-email'),
          promptPayTarget: readVal('input-admin-promptpay-target'),
          bankAccountName: readVal('input-admin-bank-account-name'),
          bankName: readVal('input-admin-bank-name'),
          bankAccountNumber: readVal('input-admin-bank-account-number')
        },
        publicWebsiteCms: cmsData || fallbackCms || {}
      };
      renderReport(evaluatePayload(payload));
    }

    function checkAdminSettingsPrompt() {
      var b = bridge();
      var meta = typeof b.getCurrentSessionMeta === 'function' ? b.getCurrentSessionMeta() : null;
      if (!meta || !meta.user || meta.user.role !== 'ADMIN') return Promise.resolve();
      if (typeof b.setText === 'function') {
        b.setText(
          'admin-overview-build-version',
          typeof b.getDeclaredBuildVersion === 'function' ? b.getDeclaredBuildVersion() : 'dev'
        );
      }
      if (typeof b.rpcCallEnvelope !== 'function') return Promise.resolve();
      return b.rpcCallEnvelope('admin.getSettings', {}, { suppressErrorBanner: true, keepSessionOnAuthError: true })
        .then(function (env) {
          var d = env && env.data;
          if (d && (d.publicSettings || d.privateSettings || d.publicWebsiteCms)) {
            renderReport(evaluatePayload(d));
          }
        })
        .catch(function () {});
    }

    function bind() {
      if (bound) return;
      bound = true;
      var dismissBtn = document.getElementById('btn-admin-config-prompt-dismiss');
      if (dismissBtn) {
        dismissBtn.addEventListener('click', function () {
          try {
            if (window.sessionStorage) window.sessionStorage.setItem(PROMPT_DISMISS_KEY, '1');
          } catch (_e) {}
          var p = document.getElementById('admin-overview-config-prompt');
          if (p) p.classList.add('hidden');
        });
      }
    }

    bind();

    return Object.freeze({
      bind: bind,
      checkAdminSettingsPrompt: checkAdminSettingsPrompt,
      syncOverviewPromptVisibility: syncOverviewPromptVisibility,
      updateFromSettingsPayload: function (d) {
        if (d) renderReport(evaluatePayload(d));
      },
      updateFromCmsAndDom: updateFromDomAndCms,
      getLastReport: function () { return lastReport; }
    });
  })();

  /* ======================================================================
   * ADMIN-PREVIEW-ONLY BUG SCREENSHOT & ANNOTATION TOOL
   * Strictly guarded to Admin Preview sessions (never exposed to Students)
   * ====================================================================== */
  var PBAdminPreviewBugCapture = (function () {
    var HTML2CANVAS_CDN = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
    var h2cPromise = null;
    var modalEl = null;
    var canvasEl = null;
    var ctx = null;
    var baseImg = null;
    var shapes = [];
    var activeShape = null;
    var tool = 'pen'; // 'pen' | 'rect' | 'circle' | 'arrow' | 'text'
    var color = '#DC2626';
    var pendingTextPt = null;
    var meta = { examCode: 'EXAM', modeLabel: 'Admin Preview', viewport: '', timestampBkk: '', buildVersion: '' };

    function isStrictAdminPreviewNow() {
      var b = bridge();
      var isAdmin = typeof b.isCurrentSessionAdminUser === 'function' ? b.isCurrentSessionAdminUser() : false;
      if (!isAdmin) return false;
      var snap = (window.PBExamAutosaveEngine && typeof window.PBExamAutosaveEngine.getSnapshot === 'function')
        ? window.PBExamAutosaveEngine.getSnapshot()
        : null;
      return Boolean(snap && snap.attempt && snap.attempt._isAdminPreview === true);
    }

    function ensureHtml2CanvasLoaded() {
      if (typeof window.html2canvas === 'function') return Promise.resolve(window.html2canvas);
      if (h2cPromise) return h2cPromise;
      h2cPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = HTML2CANVAS_CDN;
        s.async = true;
        s.crossOrigin = 'anonymous';
        s.onload = function () {
          if (typeof window.html2canvas === 'function') resolve(window.html2canvas);
          else { h2cPromise = null; reject(new Error('html2canvas did not initialize.')); }
        };
        s.onerror = function () {
          h2cPromise = null;
          reject(new Error('Failed to load html2canvas from CDN.'));
        };
        document.head.appendChild(s);
      });
      return h2cPromise;
    }

    function formatBkkNowStamp() {
      try {
        return new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Bangkok',
          year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).format(new Date()) + ' ICT';
      } catch (_e) {
        return new Date().toISOString();
      }
    }

    function formatFileStamp() {
      var d = new Date();
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    }

    function resolveBuildVersionString() {
      if (window.__PB_PORTAL_VERSION_TAG__) return String(window.__PB_PORTAL_VERSION_TAG__);
      var metaEl = document.querySelector('meta[name="pb-build-version"]');
      if (metaEl && metaEl.content && metaEl.content.trim()) return metaEl.content.trim();
      var attrEl = document.querySelector('[data-build-version]');
      if (attrEl && attrEl.textContent && attrEl.textContent.trim()) return attrEl.textContent.trim();
      var sc = document.querySelector('script[src*="js/app.min.js?v="], script[src*="js/app.js?v="]');
      if (sc) {
        var m = String(sc.getAttribute('src') || '').match(/v=([a-z0-9]+)/i);
        if (m && m[1]) return m[1];
      }
      return 'unknown';
    }

    var preloadScheduled = false;
    function preloadForAdminPreview() {
      if (preloadScheduled || typeof window.html2canvas === 'function') return;
      if (!isStrictAdminPreviewNow()) return;
      preloadScheduled = true;
      var runPreload = function () {
        if (!isStrictAdminPreviewNow()) return;
        ensureHtml2CanvasLoaded().catch(function () {});
      };
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(runPreload, { timeout: 2500 });
      } else {
        setTimeout(runPreload, 1500);
      }
    }

    async function captureViaDisplayMediaFallback() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
        throw new Error('Screen capture API is unavailable in this browser.');
      }
      var stream = await navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never' }, audio: false });
      try {
        var vid = document.createElement('video');
        vid.srcObject = stream;
        vid.muted = true;
        await vid.play();
        await new Promise(function (r) { setTimeout(r, 120); });
        var c = document.createElement('canvas');
        c.width = vid.videoWidth || window.innerWidth;
        c.height = vid.videoHeight || window.innerHeight;
        c.getContext('2d').drawImage(vid, 0, 0, c.width, c.height);
        return c;
      } finally {
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (_eStop) {} });
      }
    }

    function ensureModalDom() {
      if (modalEl && document.body.contains(modalEl)) return modalEl;
      modalEl = document.createElement('div');
      modalEl.id = 'modal-admin-preview-screenshot';
      modalEl.className = 'pb-bugshot-backdrop hidden';
      modalEl.setAttribute('role', 'dialog');
      modalEl.setAttribute('aria-modal', 'true');
      modalEl.setAttribute('aria-label', 'Annotate Bug Screenshot');
      modalEl.innerHTML =
        '<div class="pb-bugshot-dialog">' +
          '<div class="pb-bugshot-header">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<span class="badge" style="background:#EF4444;color:#FFFFFF;border:none;">ADMIN PREVIEW</span>' +
              '<strong style="font-size:1rem;">Annotate Bug Screenshot</strong>' +
              '<span id="pb-bugshot-meta-pill" style="font-size:0.75rem;color:#94A3B8;"></span>' +
            '</div>' +
            '<button type="button" class="pb-icon-only-btn modal-close-btn" id="btn-bugshot-close" aria-label="Close screenshot annotator" title="Close" style="background:rgba(255,255,255,0.12);color:#FFFFFF;border-color:rgba(255,255,255,0.22);">' +
              (typeof window.pbIcon === 'function' ? window.pbIcon('close', { size: 16 }) : '&times;') +
            '</button>' +
          '</div>' +
          '<div class="pb-bugshot-toolbar">' +
            '<div class="pb-bugshot-tool-group" role="group" aria-label="Annotation tools">' +
              '<button type="button" class="pb-bugshot-tool-btn is-active" data-bug-tool="pen">Pen</button>' +
              '<button type="button" class="pb-bugshot-tool-btn" data-bug-tool="rect">Rectangle</button>' +
              '<button type="button" class="pb-bugshot-tool-btn" data-bug-tool="circle">Circle</button>' +
              '<button type="button" class="pb-bugshot-tool-btn" data-bug-tool="arrow">Arrow</button>' +
              '<button type="button" class="pb-bugshot-tool-btn" data-bug-tool="text">Text Note</button>' +
            '</div>' +
            '<div class="pb-bugshot-tool-group" role="group" aria-label="Annotation colors">' +
              '<button type="button" class="pb-bugshot-color-dot is-active" data-bug-color="#DC2626" style="background:#DC2626;" aria-label="Red" title="Red"></button>' +
              '<button type="button" class="pb-bugshot-color-dot" data-bug-color="#EA580C" style="background:#EA580C;" aria-label="Orange" title="Orange"></button>' +
              '<button type="button" class="pb-bugshot-color-dot" data-bug-color="#2563EB" style="background:#2563EB;" aria-label="Blue" title="Blue"></button>' +
              '<button type="button" class="pb-bugshot-color-dot" data-bug-color="#16A34A" style="background:#16A34A;" aria-label="Green" title="Green"></button>' +
            '</div>' +
            '<div class="pb-bugshot-tool-group">' +
              '<button type="button" class="pb-bugshot-tool-btn" id="btn-bugshot-undo">Undo</button>' +
              '<button type="button" class="pb-bugshot-tool-btn" id="btn-bugshot-clear">Clear Annotations</button>' +
            '</div>' +
          '</div>' +
          '<div class="pb-bugshot-note-bar hidden" id="pb-bugshot-note-bar">' +
            '<input type="text" id="input-bugshot-note-text" class="form-input" style="flex:1;min-height:36px;" placeholder="Type Thai or English callout note, then click Place Note..." maxlength="120" />' +
            '<button type="button" class="btn btn-primary btn-sm" id="btn-bugshot-place-note">Place Note</button>' +
            '<button type="button" class="btn btn-outline btn-sm" id="btn-bugshot-cancel-note">Cancel</button>' +
          '</div>' +
          '<div class="pb-bugshot-canvas-wrap">' +
            '<canvas id="pb-bugshot-canvas" class="pb-bugshot-canvas"></canvas>' +
          '</div>' +
          '<div class="pb-bugshot-footer">' +
            '<label style="display:inline-flex;align-items:center;gap:8px;font-size:0.82rem;font-weight:700;color:#0F172A;cursor:pointer;">' +
              '<input type="checkbox" id="chk-bugshot-metadata-strip" checked style="width:16px;height:16px;accent-color:#059669;" />' +
              '<span>Include Auto-Metadata Footer (Build, Exam, Mode, Viewport, Time)</span>' +
            '</label>' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-secondary btn-sm" id="btn-bugshot-copy">Copy Image</button>' +
              '<button type="button" class="btn btn-primary btn-sm" id="btn-bugshot-download">Download PNG</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      document.body.appendChild(modalEl);

      canvasEl = document.getElementById('pb-bugshot-canvas');
      ctx = canvasEl.getContext('2d');

      document.getElementById('btn-bugshot-close').addEventListener('click', close);
      modalEl.addEventListener('click', function (ev) { if (ev.target === modalEl) close(); });

      modalEl.querySelectorAll('[data-bug-tool]').forEach(function (b) {
        b.addEventListener('click', function () {
          tool = b.getAttribute('data-bug-tool') || 'pen';
          modalEl.querySelectorAll('[data-bug-tool]').forEach(function (x) {
            x.classList.toggle('is-active', x === b);
          });
          hideNoteBar();
        });
      });
      modalEl.querySelectorAll('[data-bug-color]').forEach(function (cBtn) {
        cBtn.addEventListener('click', function () {
          color = cBtn.getAttribute('data-bug-color') || '#DC2626';
          modalEl.querySelectorAll('[data-bug-color]').forEach(function (x) {
            x.classList.toggle('is-active', x === cBtn);
          });
        });
      });
      document.getElementById('btn-bugshot-undo').addEventListener('click', function () {
        if (shapes.length > 0) { shapes.pop(); redraw(); }
      });
      document.getElementById('btn-bugshot-clear').addEventListener('click', function () {
        shapes = [];
        hideNoteBar();
        redraw();
      });
      document.getElementById('btn-bugshot-place-note').addEventListener('click', commitPendingNote);
      document.getElementById('btn-bugshot-cancel-note').addEventListener('click', hideNoteBar);
      document.getElementById('input-bugshot-note-text').addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); commitPendingNote(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); hideNoteBar(); }
      });

      document.getElementById('btn-bugshot-copy').addEventListener('click', copyExportedImage);
      document.getElementById('btn-bugshot-download').addEventListener('click', downloadExportedImage);

      // Unified mouse + iPad touch / Apple Pencil pointer events
      canvasEl.addEventListener('pointerdown', function (ev) {
        if (!baseImg) return;
        ev.preventDefault();
        var pt = getCanvasPt(ev);
        if (tool === 'text') {
          pendingTextPt = pt;
          var bar = document.getElementById('pb-bugshot-note-bar');
          var inp = document.getElementById('input-bugshot-note-text');
          if (bar) bar.classList.remove('hidden');
          if (inp) { inp.value = ''; inp.focus(); }
          return;
        }
        if (canvasEl.setPointerCapture) {
          try { canvasEl.setPointerCapture(ev.pointerId); } catch (_eCap) {}
        }
        var lw = Math.max(3, Math.round(canvasEl.width / 320));
        if (tool === 'pen') {
          activeShape = { type: 'pen', color: color, width: lw, points: [pt] };
        } else {
          activeShape = { type: tool, color: color, width: lw, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
        }
        redraw();
      });

      canvasEl.addEventListener('pointermove', function (ev) {
        if (!activeShape) return;
        ev.preventDefault();
        var pt = getCanvasPt(ev);
        if (activeShape.type === 'pen') {
          activeShape.points.push(pt);
        } else {
          activeShape.x2 = pt.x;
          activeShape.y2 = pt.y;
        }
        redraw();
      });

      function endStroke() {
        if (!activeShape) return;
        shapes.push(activeShape);
        activeShape = null;
        redraw();
      }
      canvasEl.addEventListener('pointerup', endStroke);
      canvasEl.addEventListener('pointercancel', endStroke);

      return modalEl;
    }

    function hideNoteBar() {
      pendingTextPt = null;
      var bar = document.getElementById('pb-bugshot-note-bar');
      if (bar) bar.classList.add('hidden');
    }

    function commitPendingNote() {
      var inp = document.getElementById('input-bugshot-note-text');
      var txt = inp ? String(inp.value || '').trim() : '';
      if (pendingTextPt && txt) {
        shapes.push({ type: 'text', color: color, x: pendingTextPt.x, y: pendingTextPt.y, text: txt });
        redraw();
      }
      hideNoteBar();
    }

    function getCanvasPt(ev) {
      var rect = canvasEl.getBoundingClientRect();
      var sx = rect.width > 0 ? (canvasEl.width / rect.width) : 1;
      var sy = rect.height > 0 ? (canvasEl.height / rect.height) : 1;
      return {
        x: (ev.clientX - rect.left) * sx,
        y: (ev.clientY - rect.top) * sy
      };
    }

    function drawShape(targetCtx, s, canvasW) {
      if (!s) return;
      targetCtx.save();
      targetCtx.strokeStyle = s.color || '#DC2626';
      targetCtx.fillStyle = s.color || '#DC2626';
      targetCtx.lineWidth = s.width || Math.max(3, Math.round(canvasW / 320));
      targetCtx.lineCap = 'round';
      targetCtx.lineJoin = 'round';

      if (s.type === 'pen' && Array.isArray(s.points) && s.points.length > 0) {
        targetCtx.beginPath();
        targetCtx.moveTo(s.points[0].x, s.points[0].y);
        for (var i = 1; i < s.points.length; i++) targetCtx.lineTo(s.points[i].x, s.points[i].y);
        targetCtx.stroke();
      } else if (s.type === 'rect') {
        targetCtx.strokeRect(s.x1, s.y1, s.x2 - s.x1, s.y2 - s.y1);
      } else if (s.type === 'circle') {
        var cx = (s.x1 + s.x2) / 2;
        var cy = (s.y1 + s.y2) / 2;
        var rx = Math.abs(s.x2 - s.x1) / 2;
        var ry = Math.abs(s.y2 - s.y1) / 2;
        targetCtx.beginPath();
        targetCtx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
        targetCtx.stroke();
      } else if (s.type === 'arrow') {
        targetCtx.beginPath();
        targetCtx.moveTo(s.x1, s.y1);
        targetCtx.lineTo(s.x2, s.y2);
        targetCtx.stroke();
        var ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
        var headLen = Math.max(14, (s.width || 4) * 4.5);
        targetCtx.beginPath();
        targetCtx.moveTo(s.x2, s.y2);
        targetCtx.lineTo(s.x2 - headLen * Math.cos(ang - Math.PI / 6), s.y2 - headLen * Math.sin(ang - Math.PI / 6));
        targetCtx.lineTo(s.x2 - headLen * Math.cos(ang + Math.PI / 6), s.y2 - headLen * Math.sin(ang + Math.PI / 6));
        targetCtx.closePath();
        targetCtx.fill();
      } else if (s.type === 'text' && s.text) {
        var fontPx = Math.max(16, Math.round(canvasW / 54));
        targetCtx.font = '700 ' + fontPx + 'px "Sarabun", "Inter", system-ui, sans-serif';
        var padX = Math.round(fontPx * 0.6);
        var padY = Math.round(fontPx * 0.36);
        var tw = targetCtx.measureText(s.text).width;
        var boxW = tw + padX * 2;
        var boxH = fontPx + padY * 2;
        var bx = Math.max(6, Math.min(canvasW - boxW - 6, s.x));
        var by = Math.max(6, s.y - boxH / 2);
        var r = Math.min(10, boxH / 2);
        targetCtx.beginPath();
        targetCtx.moveTo(bx + r, by);
        targetCtx.lineTo(bx + boxW - r, by);
        targetCtx.quadraticCurveTo(bx + boxW, by, bx + boxW, by + r);
        targetCtx.lineTo(bx + boxW, by + boxH - r);
        targetCtx.quadraticCurveTo(bx + boxW, by + boxH, bx + boxW - r, by + boxH);
        targetCtx.lineTo(bx + r, by + boxH);
        targetCtx.quadraticCurveTo(bx, by + boxH, bx, by + boxH - r);
        targetCtx.lineTo(bx, by + r);
        targetCtx.quadraticCurveTo(bx, by, bx + r, by);
        targetCtx.closePath();
        targetCtx.fillStyle = s.color || '#DC2626';
        targetCtx.fill();
        targetCtx.fillStyle = '#FFFFFF';
        targetCtx.textBaseline = 'middle';
        targetCtx.fillText(s.text, bx + padX, by + boxH / 2 + 1);
      }
      targetCtx.restore();
    }

    function redraw() {
      if (!ctx || !canvasEl || !baseImg) return;
      ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
      ctx.drawImage(baseImg, 0, 0, canvasEl.width, canvasEl.height);
      for (var i = 0; i < shapes.length; i++) drawShape(ctx, shapes[i], canvasEl.width);
      if (activeShape) drawShape(ctx, activeShape, canvasEl.width);
    }

    function renderFinalExportCanvas() {
      var includeMeta = Boolean((document.getElementById('chk-bugshot-metadata-strip') || {}).checked);
      var footerH = includeMeta ? Math.max(36, Math.round(canvasEl.width / 34)) : 0;
      var out = document.createElement('canvas');
      out.width = canvasEl.width;
      out.height = canvasEl.height + footerH;
      var oCtx = out.getContext('2d');
      oCtx.drawImage(baseImg, 0, 0, canvasEl.width, canvasEl.height);
      for (var i = 0; i < shapes.length; i++) drawShape(oCtx, shapes[i], canvasEl.width);
      if (includeMeta) {
        oCtx.fillStyle = '#0F172A';
        oCtx.fillRect(0, canvasEl.height, out.width, footerH);
        oCtx.fillStyle = '#E2E8F0';
        var fPx = Math.max(13, Math.round(footerH * 0.42));
        oCtx.font = '600 ' + fPx + 'px "Inter", system-ui, sans-serif';
        oCtx.textBaseline = 'middle';
        var stampText =
          'Build: ' + meta.buildVersion +
          '  |  Exam: ' + meta.examCode +
          '  |  Mode: ' + meta.modeLabel +
          '  |  Viewport: ' + meta.viewport +
          '  |  ' + meta.timestampBkk;
        oCtx.fillText(stampText, 14, canvasEl.height + footerH / 2);
      }
      return out;
    }

    function copyExportedImage() {
      var outCanvas = renderFinalExportCanvas();
      if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
        toast('warning', 'Clipboard Copy Unavailable', 'Your browser blocked direct image clipboard copy. Use Download PNG instead.');
        return;
      }
      outCanvas.toBlob(function (blob) {
        if (!blob) return;
        navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
          .then(function () {
            toast('success', 'Screenshot Copied', 'Annotated PNG copied to clipboard \u2014 ready to paste.');
          })
          .catch(function () {
            toast('warning', 'Clipboard Permission Denied', 'Click Download PNG to save the annotated screenshot.');
          });
      }, 'image/png');
    }

    function downloadExportedImage() {
      var outCanvas = renderFinalExportCanvas();
      var safeCode = String(meta.examCode || 'EXAM').replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 32);
      var filename = 'bug-preview-' + safeCode + '-' + formatFileStamp() + '.png';
      outCanvas.toBlob(function (blob) {
        if (!blob) return;
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () {
          if (a.parentNode) a.parentNode.removeChild(a);
          URL.revokeObjectURL(url);
        }, 500);
        toast('success', 'PNG Downloaded', 'Saved as ' + filename);
      }, 'image/png');
    }

    function close() {
      hideNoteBar();
      if (modalEl) modalEl.classList.add('hidden');
    }

    async function capture(opts) {
      if (!isStrictAdminPreviewNow()) return;
      var o = opts || {};
      var targetEl = o.targetEl || document.getElementById('pb-cma-cbt-root') || document.getElementById('view-exam-workspace');
      if (!targetEl) return;

      var trigBtn = o.triggerBtn || null;
      var prevBtnHtml = trigBtn ? trigBtn.innerHTML : '';
      if (trigBtn) {
        trigBtn.disabled = true;
        trigBtn.innerHTML =
          '<svg class="pb-icon pb-icon-sm pb-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>' +
          '<span>Capturing...</span>';
      }

      meta = {
        examCode: String(o.examCode || 'EXAM').trim() || 'EXAM',
        modeLabel: String(o.modeLabel || 'Admin Preview'),
        viewport: window.innerWidth + 'x' + window.innerHeight,
        timestampBkk: formatBkkNowStamp(),
        buildVersion: resolveBuildVersionString()
      };

      var capturedCanvas = null;
      try {
        try {
          var h2c = await ensureHtml2CanvasLoaded();
          var dpr = Math.min(1.5, Math.max(1, Number(window.devicePixelRatio) || 1));
          var rect = targetEl.getBoundingClientRect();
          var capW = Math.max(1, Math.min(window.innerWidth, Math.round(rect.width || window.innerWidth)));
          var capH = Math.max(1, Math.min(window.innerHeight, Math.round(rect.height || window.innerHeight)));
          capturedCanvas = await h2c(targetEl, {
            scale: dpr,
            width: capW,
            height: capH,
            windowWidth: window.innerWidth,
            windowHeight: window.innerHeight,
            scrollX: 0,
            scrollY: 0,
            useCORS: true,
            allowTaint: false,
            backgroundColor: '#ffffff',
            logging: false,
            ignoreElements: function (el) {
              return el && (el.id === 'pbToastStack' || el.id === 'modal-admin-preview-screenshot');
            }
          });
          // Verify canvas is untainted before opening annotator
          capturedCanvas.toDataURL('image/png');
        } catch (_eH2c) {
          try {
            capturedCanvas = await captureViaDisplayMediaFallback();
          } catch (_eFallback) {
            toast(
              'warning',
              'Capture Fallback Notice',
              'A cross-origin image blocked direct canvas capture. You can use your OS screenshot shortcut (PrintScreen is enabled in Admin Preview).'
            );
            return;
          }
        }

        if (!capturedCanvas) return;
        ensureModalDom();
        shapes = [];
        activeShape = null;
        baseImg = capturedCanvas;
        canvasEl.width = capturedCanvas.width;
        canvasEl.height = capturedCanvas.height;
        redraw();

        var pill = document.getElementById('pb-bugshot-meta-pill');
        if (pill) {
          pill.textContent = meta.examCode + ' \u2022 ' + meta.modeLabel + ' \u2022 ' + meta.viewport + ' \u2022 Build ' + meta.buildVersion;
        }
        modalEl.classList.remove('hidden');
      } finally {
        if (trigBtn) {
          trigBtn.disabled = false;
          trigBtn.innerHTML = prevBtnHtml;
        }
      }
    }

    return Object.freeze({
      capture: capture,
      preloadForAdminPreview: preloadForAdminPreview,
      close: close
    });
  })();

  var bundle = Object.freeze({
    PBAdminConfigAdvisor: PBAdminConfigAdvisor,
    PBAdminPreviewBugCapture: PBAdminPreviewBugCapture
  });
  global.PBAdminToolsExtra = bundle;
  global.PBAdminLazyModules = global.PBAdminLazyModules || {};
  global.PBAdminLazyModules.PBAdminConfigAdvisor = PBAdminConfigAdvisor;
  global.PBAdminLazyModules.PBAdminPreviewBugCapture = PBAdminPreviewBugCapture;
  if (!global.PBAdminPreviewBugCapture) {
    global.PBAdminPreviewBugCapture = PBAdminPreviewBugCapture;
  }
})(typeof window !== 'undefined' ? window : this);
