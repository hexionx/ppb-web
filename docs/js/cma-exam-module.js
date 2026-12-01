/**
 * cma-exam-module.js — Standalone Official Thai CMA (ศรว. / EasyExam) Split-Screen CBT Module
 *
 * Completely decoupled from Standard Mode (#view-exam-workspace).
 * Connects directly to PBExamAutosaveEngine, localStorage backup, server deadlines,
 * PBExamPdfExport (Clinical Lab Reference Appendix & RichText renderer), and the existing
 * exams.submitAttempt & Result/Review pipeline.
 */
(function (global) {
  'use strict';

  var COLORS = [
    { key: 'blue', hex: '#2563eb', label: 'Blue' },
    { key: 'red', hex: '#dc2626', label: 'Red' },
    { key: 'green', hex: '#16a34a', label: 'Green' },
    { key: 'yellow', hex: '#eab308', label: 'Yellow' }
  ];

  var st = {
    isOpen: false,
    rootEl: null,
    autosaveEngine: null,
    workspaceBundle: null,
    sessionUser: {},
    paperTemplate: 'cma',
    includeLabTable: true,
    zoom: 1,
    tool: 'arrow', // 'arrow' | 'eraser' | 'pen' | 'highlight'
    penSize: 3,
    penColor: '#2563eb',
    hlColor: '#eab308',
    isRuleOpen: false,
    isPrivacyHidden: false,
    savedScrollTop: 0,
    strokes: [],
    activeStroke: null,
    eraserDragging: false,
    clockTimer: null,
    fileUrlMap: {},
    maxChoices: 5,
    onSubmitExam: null,
    onAutoSubmitExpired: null,
    onExitExam: null,
    renderRichTextToDom: null,
    renderPrivateImage: null,
    autoSubmitted: false
  };

  function iconSvg(name, extraCls) {
    if (typeof global.pbIcon === 'function') {
      return global.pbIcon(name, { size: 17, className: extraCls || '' });
    }
    return '';
  }

  function esc(val) {
    return String(val == null ? '' : val).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function pad2(n) {
    var v = Math.max(0, Math.floor(Number(n) || 0));
    return (v < 10 ? '0' : '') + v;
  }

  function formatHms(sec) {
    if (sec === null || sec === undefined || !isFinite(Number(sec))) return 'Untimed';
    var s = Math.max(0, Math.floor(Number(sec)));
    var hh = Math.floor(s / 3600);
    var mm = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    return pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss);
  }

  function formatBangkokNowHms() {
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Bangkok',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).format(new Date());
    } catch (_e) {
      var d = new Date();
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }
  }

  function deriveSeatNumber(user, attempt) {
    var seed = String((user && (user.studentCode || user.username || user.userId)) || (attempt && attempt.attemptId) || '101');
    var sum = 0;
    for (var i = 0; i < seed.length; i++) sum = (sum * 31 + seed.charCodeAt(i)) % 900;
    return 'A-' + String(100 + sum);
  }

  function getOfficialRulesHtml() {
    return (
      '<div class="cma-rules-sheet">' +
        '<h2>กฎระเบียบและคำแนะนำการสอบด้วยระบบคอมพิวเตอร์ (CMA EasyExam CBT Rules)</h2>' +
        '<p style="margin:0 0 12px 0;color:#475569;font-size:0.9rem;">อ้างอิงตามคู่มือการสอบ ศูนย์ประเมินและรับรองความรู้ความสามารถในการประกอบวิชาชีพเวชกรรม (ศรว. / Official CMA rule.pdf)</p>' +
        '<h3>1. การแสดงผลหน้าจอและแถบเครื่องมือด้านบน (Upper Toolbar Commands)</h3>' +
        '<ol>' +
          '<li><strong>Zoom In / Zoom Out / Zoom Fit:</strong> ใช้ขยาย (สูงสุด 200%), ย่อ (ต่ำสุด 50%) หรือปรับขนาดกระดาษข้อสอบฝั่งซ้ายให้พอดีกับหน้าจอ</li>' +
          '<li><strong>Arrow / Eraser (ลูกศรและยางลบ):</strong> โหมดลูกศรใช้สำหรับเลื่อนอ่านข้อสอบตามปกติ หากต้องการลบรอยขีดเขียนเฉพาะเส้น สามารถ<strong>ดับเบิลคลิก (Double-Click)</strong> ที่เส้นนั้นได้ทันที หรือคลิกปุ่ม <strong>Eraser</strong> เพื่อถูลบรอยปากกา/ไฮไลท์</li>' +
          '<li><strong>Pen (ปากกาทดเลข/ขีดเขียน):</strong> เลือกขนาดหัวปากกาได้ตั้งแต่ระดับ <strong>1 ถึง 10</strong> และเลือกสีหมึกได้ <strong>4 สี</strong> (น้ำเงิน, แดง, เขียว, เหลือง) สำหรับขีดเขียนหรือทดบนตัวข้อสอบฝั่งซ้าย</li>' +
          '<li><strong>Highlight (ปากกาเน้นข้อความ):</strong> เลือกสีไฮไลท์ได้ <strong>4 สี</strong> (น้ำเงิน, แดง, เขียว, เหลือง) เพื่อเน้นคำสำคัญในโจทย์ผู้ป่วย</li>' +
          '<li><strong>Rule (ระเบียบการสอบ):</strong> คลิกเพื่อสลับเปิด/ปิดหน้าคำแนะนำและกฎการสอบนี้ โดยเมื่อกดปิดจะกลับไปยังตำแหน่งข้อสอบเดิมพร้อมรอยขีดเขียนทั้งหมด</li>' +
          '<li><strong>Hide / Show (ซ่อนหน้าจอชั่วคราว):</strong> คลิกปุ่ม <strong>Hide</strong> เพื่อบังหน้าจอข้อสอบและกระดาษคำตอบทั้งหมดเพื่อความเป็นส่วนตัว (เวลาสอบยังคงเดินตามปกติ) และคลิก <strong>SHOW</strong> เพื่อกลับมาทำข้อสอบต่อ</li>' +
        '</ol>' +
        '<h3>2. การตอบคำถามในกระดาษคำตอบ (Right-Hand OMR Answer Sheet — กระดาษคำตอบ)</h3>' +
        '<ul>' +
          '<li>คลิกเลือกวงกลมตัวเลือก (1–5) ในช่อง <strong>กระดาษคำตอบ</strong> ด้านขวา เมื่อเลือกแล้วช่องหมายเลข <strong>"ข้อ n"</strong> จะเปลี่ยนเป็น<strong>สีเขียว</strong> แสดงว่าบันทึกคำตอบแล้ว</li>' +
          '<li>ผู้เข้าสอบสามารถ<strong>เปลี่ยนตัวเลือกใหม่ได้ไม่จำกัดจำนวนครั้ง</strong>ก่อนหมดเวลาสอบ แต่เมื่อเลือกคำตอบในข้อนั้นแล้ว <strong>จะไม่สามารถยกเลิกให้กลับเป็นข้อว่าง (Unselect to blank) ได้</strong> ตามเกณฑ์มาตรฐาน ศรว.</li>' +
          '<li><strong>การข้ามไปยังข้อสอบอย่างรวดเร็ว:</strong> <strong>ดับเบิลคลิก (Double-Click)</strong> ที่ปุ่มหมายเลข <strong>"ข้อ n"</strong> ในกระดาษคำตอบฝั่งขวา ระบบจะเลื่อนกระดาษข้อสอบฝั่งซ้ายไปยัง <code>Item: n</code> ทันที</li>' +
          '<li>คำตอบทุกข้อจะถูกบันทึกอัตโนมัติ (Auto-Save) ลงในระบบทันทีที่คลิก ส่วนรอยขีดเขียนด้วย Pen / Highlight ใช้สำหรับทดระหว่างสอบในเซสชันปัจจุบัน</li>' +
        '</ul>' +
        '<h3>3. การแจ้งเตือนเวลาสอบและการส่งข้อสอบ (Time Warnings &amp; Auto-Submission)</h3>' +
        '<ul>' +
          '<li>ระบบจะแสดงหน้าต่างแจ้งเตือนเวลาคงเหลืออัตโนมัติเมื่อเหลือเวลา <strong>45 นาที</strong>, <strong>15 นาที</strong> และ <strong>2 นาทีสุดท้าย</strong></li>' +
          '<li>เมื่อเวลาที่เหลือนับถอยหลังถึง <strong>00:00:00</strong> ระบบจะรวบรวมคำตอบล่าสุดทั้งหมดและส่งข้อสอบเข้าสู่ระบบตรวจคะแนนโดยอัตโนมัติทันที</li>' +
        '</ul>' +
        '<h3>4. English Summary for International / English-Track Examinees</h3>' +
        '<ul>' +
          '<li><strong>Split-Screen Interface:</strong> Scroll and annotate clinical vignettes on the left sheet; record official answers in the right-hand OMR Answer Sheet (<code>กระดาษคำตอบ</code>).</li>' +
          '<li><strong>OMR Navigation &amp; Selection:</strong> Answered rows highlight in green. You may change your selected choice anytime before time expires, but an answered item cannot be cleared back to blank. <strong>Double-click</strong> any <code>ข้อ n</code> pill to scroll straight to <code>Item: n</code>.</li>' +
          '<li><strong>Laboratory Normal Ranges:</strong> Click <em>"The normal range of laboratory investigations (click here)."</em> at the top of the exam paper to jump directly to the clinical chemistry &amp; hematology reference tables.</li>' +
        '</ul>' +
        '<div style="margin-top:20px;text-align:center;">' +
          '<button type="button" class="btn btn-primary btn-sm" id="cma-btn-return-to-paper">กลับสู่กระดาษข้อสอบ (Return to Exam Paper)</button>' +
        '</div>' +
      '</div>'
    );
  }

  function ensureRootDom() {
    if (st.rootEl && document.body.contains(st.rootEl)) return st.rootEl;
    var root = document.getElementById('pb-cma-cbt-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'pb-cma-cbt-root';
      root.className = 'hidden';
      root.setAttribute('role', 'application');
      root.setAttribute('aria-label', 'CMA Computer-Based Testing Workspace');
      document.body.appendChild(root);
    }

    var penOptsHtml = '';
    for (var sz = 1; sz <= 10; sz++) {
      penOptsHtml += '<option value="' + sz + '"' + (sz === 3 ? ' selected' : '') + '>Size ' + sz + '</option>';
    }
    var penSwatchesHtml = COLORS.map(function (c) {
      return '<button type="button" class="cma-color-swatch' + (c.hex === st.penColor ? ' is-selected' : '') + '" data-cma-pen-color="' + c.hex + '" style="background:' + c.hex + ';" aria-label="Pen color ' + c.label + '" title="Pen: ' + c.label + '"></button>';
    }).join('');
    var hlSwatchesHtml = COLORS.map(function (c) {
      return '<button type="button" class="cma-color-swatch' + (c.hex === st.hlColor ? ' is-selected' : '') + '" data-cma-hl-color="' + c.hex + '" style="background:' + c.hex + ';" aria-label="Highlight color ' + c.label + '" title="Highlight: ' + c.label + '"></button>';
    }).join('');

    root.innerHTML =
      // Row 1: Top Header (div role="region" so global <header> remains unique)
      '<div class="cma-top-header" role="region" aria-label="CMA Examinee Header">' +
        '<div class="cma-brand-group">' +
          '<img src="assets/logo.webp" alt="Pattanabhumi Biology" class="cma-brand-logo" onerror="this.style.display=\'none\'"/>' +
          '<div style="min-width:0;">' +
            '<div class="cma-brand-org">ศูนย์ประเมินและรับรองความรู้ความสามารถฯ (ศรว. / CMA CBT)</div>' +
            '<div class="cma-brand-sub" id="cma-hdr-subject">รายวิชาสอบ</div>' +
          '</div>' +
        '</div>' +
        '<div class="cma-examinee-strip">' +
          '<span>เลขประจำตัวสอบ: <strong id="cma-hdr-exam-id">-</strong></span>' +
          '<span>ชื่อ–สกุล: <strong id="cma-hdr-student-name">-</strong></span>' +
          '<span>เลขที่นั่งสอบ: <strong id="cma-hdr-seat-no">-</strong></span>' +
        '</div>' +
        '<div class="cma-clock-cluster">' +
          '<span class="cma-clock-pill" title="Server Sync Status">' +
            '<span class="cma-save-dot" id="cma-hdr-save-dot"></span>' +
            '<span id="cma-hdr-save-text">Auto-Save Ready</span>' +
          '</span>' +
          '<span class="cma-clock-pill">เวลาปัจจุบัน: <strong id="cma-hdr-now-clock">--:--:--</strong></span>' +
          '<span class="cma-clock-pill is-countdown" id="cma-hdr-rem-pill">เวลาที่เหลือ: <span id="cma-hdr-rem-clock">--:--:--</span></span>' +
        '</div>' +
      '</div>' +

      // Row 2: Official CMA Toolbar
      '<div class="cma-toolbar" role="toolbar" aria-label="CMA Examination Tools">' +
        '<div class="cma-toolbar-left">' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-pop" id="cma-btn-zoom-in" aria-label="Zoom In" title="Zoom In (+)" data-tip="Zoom In">' + iconSvg('zoom-in') + '</button>' +
          '<span class="cma-zoom-readout" id="cma-zoom-label">100%</span>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-pop" id="cma-btn-zoom-out" aria-label="Zoom Out" title="Zoom Out (-)" data-tip="Zoom Out">' + iconSvg('zoom-out') + '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-pop" id="cma-btn-zoom-fit" aria-label="Zoom Fit (100%)" title="Zoom Fit (100%)" data-tip="Zoom Fit">' + iconSvg('zoom-fit') + '</button>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn is-active" id="cma-btn-tool-arrow" aria-label="Arrow Cursor (Double-click stroke to delete)" title="Arrow (Scroll & Double-click stroke to erase)" data-tip="Arrow">' + iconSvg('tool-arrow') + '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-eraser" id="cma-btn-tool-eraser" aria-label="Eraser Tool" title="Eraser (Drag over strokes to erase)" data-tip="Eraser">' + iconSvg('tool-eraser') + '</button>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn pb-anim-wiggle" id="cma-btn-tool-pen" title="Pen Tool">' + iconSvg('edit') + '<span>Pen</span></button>' +
          '<select class="cma-pen-size-select" id="cma-select-pen-size" data-no-enhance="1" aria-label="Pen stroke size">' + penOptsHtml + '</select>' +
          '<div class="cma-swatch-group" role="group" aria-label="Pen colors">' + penSwatchesHtml + '</div>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn pb-anim-wiggle" id="cma-btn-tool-hl" title="Highlighter Tool">' + iconSvg('tool-highlight') + '<span>Highlight</span></button>' +
          '<div class="cma-swatch-group" role="group" aria-label="Highlighter colors">' + hlSwatchesHtml + '</div>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn" id="cma-btn-rule" title="View Official Exam Rules">' + iconSvg('tool-ruler') + '<span>Rule</span></button>' +
          '<button type="button" class="cma-tool-btn" id="cma-btn-hide" title="Hide Screen Privately">' + iconSvg('preview') + '<span id="cma-lbl-hide">Hide</span></button>' +
        '</div>' +
        '<div class="cma-toolbar-right">' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-shake" id="cma-btn-clear-notes" aria-label="Clear All Annotations" title="Clear All Notes" data-tip="Clear Notes">' + iconSvg('delete') + '</button>' +
          '<button type="button" class="cma-tool-btn cma-mobile-omr-btn" id="cma-btn-mobile-omr" title="Open OMR Answer Sheet">' +
            iconSvg('questions') + '<span id="cma-lbl-mobile-omr">OMR 0/0</span>' +
          '</button>' +
          '<button type="button" class="cma-tool-btn cma-submit-btn pb-anim-lift" id="cma-btn-submit" title="Submit Examination">' +
            iconSvg('submit-exam') + '<span>Submit</span>' +
          '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn" id="cma-btn-exit" aria-label="Exit Examination" title="Exit" data-tip="Exit">' + iconSvg('logout') + '</button>' +
        '</div>' +
      '</div>' +

      // Split-Screen Body
      '<div class="cma-split-body">' +
        '<div class="cma-left-pane" id="cma-left-pane">' +
          '<div class="cma-paper-zoom-stage" id="cma-paper-zoom-stage">' +
            '<div class="cma-paper-sheet is-tpl-cma" id="cma-paper-sheet">' +
              '<div id="cma-paper-content"></div>' +
              '<svg class="cma-annotation-svg is-arrow" id="cma-annotation-svg" xmlns="http://www.w3.org/2000/svg"></svg>' +
            '</div>' +
          '</div>' +
          '<div class="hidden" id="cma-rules-container">' + getOfficialRulesHtml() + '</div>' +
        '</div>' +

        '<div class="cma-omr-backdrop" id="cma-omr-backdrop"></div>' +
        '<aside class="cma-right-omr" id="cma-right-omr" aria-label="กระดาษคำตอบ OMR Answer Sheet">' +
          '<div class="cma-omr-header">' +
            '<div class="cma-omr-title-row">' +
              '<span class="cma-omr-title">กระดาษคำตอบ</span>' +
              '<span class="cma-omr-progress-pill" id="cma-omr-progress-pill">0 / 0</span>' +
            '</div>' +
            '<div class="cma-omr-hint">ดับเบิลคลิก "ข้อ n" เพื่อไปยังข้อสอบ • คลิกวงกลมเพื่อตอบ</div>' +
          '</div>' +
          '<div class="cma-omr-col-head" id="cma-omr-col-head"></div>' +
          '<div class="cma-omr-rows-scroll" id="cma-omr-rows"></div>' +
        '</aside>' +

        // Privacy Curtain (Hide / Show)
        '<div class="cma-privacy-curtain hidden" id="cma-privacy-curtain" role="dialog" aria-label="Screen Hidden">' +
          '<div style="max-width:440px;">' +
            '<div style="margin-bottom:12px;">' + iconSvg('eye-off') + '</div>' +
            '<h2 style="margin:0 0 8px 0;font-size:1.35rem;">ซ่อนหน้าจอข้อสอบชั่วคราว (Screen Hidden)</h2>' +
            '<p style="margin:0 0 18px 0;color:#cbd5e1;font-size:0.92rem;line-height:1.55;">ระบบซ่อนกระดาษข้อสอบและกระดาษคำตอบเพื่อความเป็นส่วนตัว เวลาสอบยังคงนับถอยหลังตามปกติ คลิกปุ่ม <strong>SHOW</strong> ด้านบนหรือปุ่มด้านล่างเพื่อทำข้อสอบต่อ</p>' +
            '<button type="button" class="btn btn-primary" id="cma-btn-curtain-show">SHOW — กลับสู่หน้าข้อสอบ</button>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // Reusable CMA Modal Dialog (Submit / Clear Notes / Time Alerts / Exit)
      '<div class="cma-dialog-backdrop hidden" id="cma-dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="cma-dialog-title">' +
        '<div class="cma-dialog-card">' +
          '<h3 class="cma-dialog-title" id="cma-dialog-title">Confirm</h3>' +
          '<div class="cma-dialog-desc" id="cma-dialog-body"></div>' +
          '<div class="cma-dialog-actions" id="cma-dialog-actions"></div>' +
        '</div>' +
      '</div>';

    st.rootEl = root;
    bindRootEventsOnce(root);
    return root;
  }

  function openCmaDialog(opts) {
    var bd = document.getElementById('cma-dialog-backdrop');
    var ttl = document.getElementById('cma-dialog-title');
    var body = document.getElementById('cma-dialog-body');
    var acts = document.getElementById('cma-dialog-actions');
    if (!bd || !ttl || !body || !acts) return;
    ttl.textContent = opts.title || 'Notification';
    body.innerHTML = opts.html || '<p style="margin:0;">' + esc(opts.message || '') + '</p>';
    acts.innerHTML = '';

    if (opts.cancelText !== false) {
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-outline btn-sm';
      cancelBtn.textContent = opts.cancelText || 'Cancel';
      cancelBtn.addEventListener('click', function () {
        bd.classList.add('hidden');
      });
      acts.appendChild(cancelBtn);
    }

    var okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn ' + (opts.confirmClass || 'btn-primary') + ' btn-sm';
    okBtn.textContent = opts.confirmText || 'OK';
    okBtn.addEventListener('click', function () {
      bd.classList.add('hidden');
      if (typeof opts.onConfirm === 'function') opts.onConfirm();
    });
    acts.appendChild(okBtn);
    bd.classList.remove('hidden');
  }

  function syncToolButtonsUi() {
    var map = {
      arrow: 'cma-btn-tool-arrow',
      eraser: 'cma-btn-tool-eraser',
      pen: 'cma-btn-tool-pen',
      highlight: 'cma-btn-tool-hl'
    };
    Object.keys(map).forEach(function (k) {
      var b = document.getElementById(map[k]);
      if (b) b.classList.toggle('is-active', st.tool === k);
    });

    var svg = document.getElementById('cma-annotation-svg');
    if (svg) {
      svg.classList.remove('is-arrow', 'is-drawing', 'is-eraser');
      if (st.tool === 'pen' || st.tool === 'highlight') svg.classList.add('is-drawing');
      else if (st.tool === 'eraser') svg.classList.add('is-eraser');
      else svg.classList.add('is-arrow');
    }

    var ruleBtn = document.getElementById('cma-btn-rule');
    if (ruleBtn) ruleBtn.classList.toggle('is-rule-active', st.isRuleOpen);

    var hideBtn = document.getElementById('cma-btn-hide');
    var hideLbl = document.getElementById('cma-lbl-hide');
    var curtain = document.getElementById('cma-privacy-curtain');
    if (hideBtn) hideBtn.classList.toggle('is-hide-active', st.isPrivacyHidden);
    if (hideLbl) hideLbl.textContent = st.isPrivacyHidden ? 'SHOW' : 'Hide';
    if (curtain) curtain.classList.toggle('hidden', !st.isPrivacyHidden);
  }

  function applyZoom(newZoom) {
    st.zoom = Math.max(0.5, Math.min(2.0, Math.round(newZoom * 100) / 100));
    var lbl = document.getElementById('cma-zoom-label');
    if (lbl) lbl.textContent = Math.round(st.zoom * 100) + '%';
    var sheet = document.getElementById('cma-paper-sheet');
    var stage = document.getElementById('cma-paper-zoom-stage');
    if (sheet && stage) {
      sheet.style.transform = 'scale(' + st.zoom + ')';
      var unscaledH = sheet.offsetHeight || 1060;
      stage.style.height = Math.ceil(unscaledH * st.zoom + 24) + 'px';
      syncSvgCanvasDimensions();
    }
  }

  function syncSvgCanvasDimensions() {
    var sheet = document.getElementById('cma-paper-sheet');
    var svg = document.getElementById('cma-annotation-svg');
    if (!sheet || !svg) return;
    var w = sheet.offsetWidth || 820;
    var h = sheet.scrollHeight || sheet.offsetHeight || 1060;
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
  }

  function pointsToPathD(pts) {
    if (!pts || pts.length === 0) return '';
    if (pts.length === 1) {
      var p0 = pts[0];
      return 'M ' + p0.x.toFixed(1) + ' ' + p0.y.toFixed(1) + ' L ' + (p0.x + 0.5).toFixed(1) + ' ' + (p0.y + 0.5).toFixed(1);
    }
    var d = 'M ' + pts[0].x.toFixed(1) + ' ' + pts[0].y.toFixed(1);
    for (var i = 1; i < pts.length; i++) {
      d += ' L ' + pts[i].x.toFixed(1) + ' ' + pts[i].y.toFixed(1);
    }
    return d;
  }

  function renderAllStrokes() {
    var svg = document.getElementById('cma-annotation-svg');
    if (!svg) return;
    syncSvgCanvasDimensions();
    svg.innerHTML = st.strokes.map(function (s) {
      var opacity = s.kind === 'highlight' ? '0.34' : '1';
      var blend = s.kind === 'highlight' ? 'mix-blend-mode:multiply;' : '';
      return (
        '<path data-stroke-id="' + s.id + '" d="' + pointsToPathD(s.points) + '" fill="none" stroke="' + s.color + '" stroke-width="' + s.width + '" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="' + opacity + '" style="' + blend + '"/>'
      );
    }).join('');
  }

  function getPaperCoords(evt) {
    var sheet = document.getElementById('cma-paper-sheet');
    if (!sheet) return { x: 0, y: 0 };
    var rect = sheet.getBoundingClientRect();
    return {
      x: (evt.clientX - rect.left) / st.zoom,
      y: (evt.clientY - rect.top) / st.zoom
    };
  }

  function eraseStrokesNear(pt, radius) {
    var r2 = radius * radius;
    var before = st.strokes.length;
    st.strokes = st.strokes.filter(function (s) {
      for (var i = 0; i < s.points.length; i++) {
        var dx = s.points[i].x - pt.x;
        var dy = s.points[i].y - pt.y;
        if (dx * dx + dy * dy <= r2) return false;
      }
      return true;
    });
    if (st.strokes.length !== before) {
      renderAllStrokes();
    }
  }

  function toggleRulePanel(forceState) {
    var leftPane = document.getElementById('cma-left-pane');
    var stage = document.getElementById('cma-paper-zoom-stage');
    var rules = document.getElementById('cma-rules-container');
    if (!leftPane || !stage || !rules) return;

    var next = typeof forceState === 'boolean' ? forceState : !st.isRuleOpen;
    if (next === st.isRuleOpen) return;

    if (next) {
      st.savedScrollTop = leftPane.scrollTop;
      st.isRuleOpen = true;
      stage.classList.add('hidden');
      rules.classList.remove('hidden');
      leftPane.scrollTop = 0;
    } else {
      st.isRuleOpen = false;
      rules.classList.add('hidden');
      stage.classList.remove('hidden');
      leftPane.scrollTop = st.savedScrollTop || 0;
      applyZoom(st.zoom);
    }
    syncToolButtonsUi();
  }

  function scrollLeftPaneToTarget(targetEl, blockMode) {
    var leftPane = document.getElementById('cma-left-pane');
    if (!leftPane || !targetEl) return;
    var paneRect = leftPane.getBoundingClientRect();
    var targetRect = targetEl.getBoundingClientRect();
    var offsetInPane = targetRect.top - paneRect.top;
    var desiredTop = blockMode === 'center'
      ? leftPane.scrollTop + offsetInPane - Math.max(24, (paneRect.height - targetRect.height) * 0.35)
      : leftPane.scrollTop + offsetInPane - 16;
    leftPane.scrollTo({ top: Math.max(0, desiredTop), behavior: 'smooth' });
  }

  function scrollToQuestionNumber(qNum) {
    if (st.isRuleOpen) toggleRulePanel(false);
    var target = document.getElementById('cma-item-row-' + qNum);
    if (!target) return;
    scrollLeftPaneToTarget(target, 'center');
    target.classList.remove('cma-q-flash');
    void target.offsetWidth;
    target.classList.add('cma-q-flash');
    setTimeout(function () {
      target.classList.remove('cma-q-flash');
    }, 1300);
  }

  function getChoicePrefix(idx) {
    if (st.paperTemplate === 'posn') {
      var th = ['ก.', 'ข.', 'ค.', 'ง.', 'จ.', 'ฉ.'];
      return th[idx] || ((idx + 1) + '.');
    }
    return (idx + 1) + '.';
  }

  function renderRichHtmlSafe(richDoc) {
    if (global.PBExamPdfExport && typeof global.PBExamPdfExport.renderRichDocToHtml === 'function') {
      var html = global.PBExamPdfExport.renderRichDocToHtml(richDoc, st.fileUrlMap, false);
      if (html) return html;
    }
    if (typeof richDoc === 'string') return '<p>' + esc(richDoc) + '</p>';
    return '';
  }

  function renderPaperQuestions() {
    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    var host = document.getElementById('cma-paper-content');
    var sheet = document.getElementById('cma-paper-sheet');
    if (!snap || !host || !sheet) return;

    sheet.className = 'cma-paper-sheet is-tpl-' + (st.paperTemplate || 'cma');
    var items = Array.isArray(snap.items) ? snap.items : [];
    var examTitle = (snap.exam && snap.exam.title) || 'Medical Licensing Examination';

    var headerHtml =
      '<div class="cma-paper-doc-title">' + esc(examTitle) + ' (' + items.length + ' items)</div>' +
      (st.includeLabTable
        ? '<div class="cma-paper-lab-link-row">The normal range of laboratory investigations (<button type="button" class="cma-paper-lab-link" id="cma-btn-jump-lab">click here</button>).</div>'
        : '');

    var seenStim = {};
    var itemsHtml = items.map(function (it, idx) {
      var qNum = it.displayNumber || (idx + 1);
      var q = it.question || {};
      var stimBlock = '';
      if (q.stimulus && q.stimulus.stimulusId && !seenStim[q.stimulus.stimulusId]) {
        seenStim[q.stimulus.stimulusId] = true;
        var sHtml = renderRichHtmlSafe(q.stimulus.contentRichText);
        var sImg = q.stimulus.imageFileId && st.fileUrlMap[q.stimulus.imageFileId]
          ? '<img class="cma-item-img" src="' + esc(st.fileUrlMap[q.stimulus.imageFileId]) + '" alt="Stimulus" referrerpolicy="no-referrer"/>'
          : '';
        if (sHtml || sImg) {
          stimBlock =
            '<div class="pb-pdf-stimulus-box" style="margin-bottom:10px;">' +
            (q.stimulus.title ? '<div style="font-weight:700;margin-bottom:4px;">' + esc(q.stimulus.title) + '</div>' : '') +
            sHtml + sImg +
            '</div>';
        }
      }

      var stemHtml = renderRichHtmlSafe(q.stemRichText) || ('<p style="margin:0;">' + esc(q.title || '') + '</p>');
      var imgIds = [];
      if (q.imageFileId) imgIds.push(q.imageFileId);
      if (Array.isArray(q.imageFileIds)) {
        q.imageFileIds.forEach(function (fid) { if (fid && imgIds.indexOf(fid) === -1) imgIds.push(fid); });
      }
      var imgsHtml = imgIds.map(function (fid) {
        var url = st.fileUrlMap[fid];
        return url ? '<img class="cma-item-img" src="' + esc(url) + '" alt="Diagram" referrerpolicy="no-referrer"/>' : '';
      }).join('');

      var opts = Array.isArray(q.options) ? q.options : [];
      var qType = String(q.questionType || 'SINGLE_CHOICE').toUpperCase();
      var choicesHtml = '';

      if (opts.length > 0 && (qType === 'SINGLE_CHOICE' || qType === 'TRUE_FALSE' || qType === 'MULTIPLE_SELECT')) {
        choicesHtml = '<ol class="cma-item-choices">' + opts.map(function (o, oIdx) {
          var optBody = (global.PBExamPdfExport && typeof global.PBExamPdfExport.renderRichDocToHtml === 'function')
            ? (global.PBExamPdfExport.renderRichDocToHtml(o.contentRichText, st.fileUrlMap, true) || esc(o.plainText || ''))
            : esc(o.plainText || '');
          var oImg = o.imageFileId && st.fileUrlMap[o.imageFileId]
            ? '<div><img class="cma-item-img" style="max-height:140px;margin:4px 0;" src="' + esc(st.fileUrlMap[o.imageFileId]) + '" alt="" referrerpolicy="no-referrer"/></div>'
            : '';
          return (
            '<li class="cma-item-choice-li">' +
              '<span class="cma-item-choice-key">' + esc(getChoicePrefix(oIdx)) + '</span>' +
              '<div style="flex:1;min-width:0;">' + optBody + oImg + '</div>' +
            '</li>'
          );
        }).join('') + '</ol>';
      } else if (qType === 'NUMERIC_RESPONSE' || qType === 'SHORT_ANSWER' || qType === 'WRITTEN_RESPONSE') {
        var locR = (snap.localResponsesByItemId && snap.localResponsesByItemId[it.attemptItemId]) || {};
        var curVal = (locR.responsePayload && (locR.responsePayload.numericText || locR.responsePayload.textResponse)) || '';
        choicesHtml =
          '<div style="margin-top:8px;">' +
            '<input type="text" class="form-input cma-inline-text-ans" data-attempt-item-id="' + esc(it.attemptItemId) + '" data-q-type="' + esc(qType) + '" value="' + esc(curVal) + '" placeholder="พิมพ์คำตอบที่นี่ (Type answer here)..." style="max-width:340px;" />' +
          '</div>';
      }

      var itemLabel = st.paperTemplate === 'cma'
        ? ('Item: ' + String(qNum).padStart(3, '0'))
        : (qNum + '.');

      return (
        stimBlock +
        '<article class="cma-item-block" id="cma-item-row-' + qNum + '" data-q-num="' + qNum + '">' +
          '<div class="cma-item-grid">' +
            '<div class="cma-item-num-col">' + esc(itemLabel) + '</div>' +
            '<div class="cma-item-stem-col">' + stemHtml + imgsHtml + choicesHtml + '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    var labAppendixHtml = '';
    if (st.includeLabTable && global.PBExamPdfExport && typeof global.PBExamPdfExport.buildCmaLabReferenceInnerHtml === 'function') {
      labAppendixHtml =
        '<div id="cma-lab-reference-anchor" class="cma-lab-appendix-section">' +
          '<div class="cma-lab-back-bar">' +
            '<strong>Normal Range of Laboratory Investigations (ตารางค่าปกติทางห้องปฏิบัติการ)</strong>' +
            '<button type="button" class="btn btn-outline btn-sm cma-lab-back-btn" id="cma-btn-back-from-lab">&uarr; กลับไปยังข้อสอบ (Back to Questions)</button>' +
          '</div>' +
          global.PBExamPdfExport.buildCmaLabReferenceInnerHtml() +
        '</div>';
    }

    host.innerHTML = headerHtml + itemsHtml + labAppendixHtml;

    var jumpLabBtn = document.getElementById('cma-btn-jump-lab');
    if (jumpLabBtn) {
      jumpLabBtn.addEventListener('click', function () {
        if (st.isRuleOpen) toggleRulePanel(false);
        var leftPane = document.getElementById('cma-left-pane');
        if (leftPane) st.preLabScrollTop = leftPane.scrollTop || 0;
        var labEl = document.getElementById('cma-lab-reference-anchor') || host.querySelector('#cma-lab-reference');
        if (labEl) {
          scrollLeftPaneToTarget(labEl, 'start');
          labEl.classList.remove('cma-q-flash');
          void labEl.offsetWidth;
          labEl.classList.add('cma-q-flash');
          setTimeout(function () { labEl.classList.remove('cma-q-flash'); }, 1300);
        }
      });
    }

    var backLabBtn = document.getElementById('cma-btn-back-from-lab');
    if (backLabBtn) {
      backLabBtn.addEventListener('click', function () {
        var leftPane = document.getElementById('cma-left-pane');
        if (leftPane) {
          leftPane.scrollTo({ top: Math.max(0, st.preLabScrollTop || 0), behavior: 'smooth' });
        }
      });
    }

    var textInps = host.querySelectorAll('.cma-inline-text-ans');
    for (var ti = 0; ti < textInps.length; ti++) {
      (function (inp) {
        inp.addEventListener('input', function () {
          var itemId = inp.getAttribute('data-attempt-item-id');
          var qt = inp.getAttribute('data-q-type');
          var payload = qt === 'NUMERIC_RESPONSE' ? { numericText: inp.value } : { textResponse: inp.value };
          st.autosaveEngine.queueResponseChange(itemId, payload, false);
          renderOmrSheet();
          syncHeaderAndClocks();
        });
      })(textInps[ti]);
    }

    setTimeout(function () {
      applyZoom(st.zoom);
      renderAllStrokes();
    }, 50);
  }

  function renderOmrSheet() {
    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    var headEl = document.getElementById('cma-omr-col-head');
    var rowsEl = document.getElementById('cma-omr-rows');
    var rightAside = document.getElementById('cma-right-omr');
    if (!snap || !headEl || !rowsEl || !rightAside) return;

    var items = Array.isArray(snap.items) ? snap.items : [];
    var maxCols = 4;
    items.forEach(function (it) {
      var len = (it.question && Array.isArray(it.question.options)) ? it.question.options.length : 0;
      if (len > maxCols) maxCols = Math.min(6, len);
    });
    if (maxCols < 5) maxCols = 5; // Official CMA standard shows 1..5 columns
    st.maxChoices = maxCols;
    rightAside.style.setProperty('--cma-omr-cols', String(maxCols));

    var colNumsHtml = '<span>ข้อ</span>';
    for (var c = 1; c <= maxCols; c++) {
      colNumsHtml += '<span>' + c + '</span>';
    }
    headEl.innerHTML = colNumsHtml;

    var answeredCount = 0;
    rowsEl.innerHTML = items.map(function (it, idx) {
      var qNum = it.displayNumber || (idx + 1);
      var q = it.question || {};
      var opts = Array.isArray(q.options) ? q.options : [];
      var loc = (snap.localResponsesByItemId && snap.localResponsesByItemId[it.attemptItemId]) || {};
      var resp = loc.responsePayload || {};
      var selectedOptId = resp.selectedOptionId || (Array.isArray(resp.selectedOptionIds) ? resp.selectedOptionIds[0] : '') || '';
      var isAns = Boolean(loc.isAnsweredLocal || selectedOptId);
      if (isAns) answeredCount += 1;

      var bubbles = '';
      for (var b = 0; b < maxCols; b++) {
        var opt = opts[b];
        if (opt) {
          var isSel = selectedOptId && opt.optionId === selectedOptId;
          bubbles +=
            '<div class="cma-omr-bubble-cell">' +
              '<button type="button" class="cma-omr-bubble' + (isSel ? ' is-selected' : '') + '" data-omr-item-id="' + esc(it.attemptItemId) + '" data-omr-opt-id="' + esc(opt.optionId) + '" aria-label="Item ' + qNum + ' choice ' + (b + 1) + '" aria-pressed="' + (isSel ? 'true' : 'false') + '">' + (b + 1) + '</button>' +
            '</div>';
        } else {
          bubbles += '<div class="cma-omr-bubble-cell"><span style="color:#cbd5e1;font-size:10px;">-</span></div>';
        }
      }

      return (
        '<div class="cma-omr-row">' +
          '<button type="button" class="cma-omr-qbtn' + (isAns ? ' is-answered' : '') + '" data-omr-jump-q="' + qNum + '" title="Double-click to jump to Item ' + qNum + '">ข้อ ' + qNum + '</button>' +
          bubbles +
        '</div>'
      );
    }).join('');

    var progPill = document.getElementById('cma-omr-progress-pill');
    if (progPill) progPill.textContent = answeredCount + ' / ' + items.length;
    var mobLbl = document.getElementById('cma-lbl-mobile-omr');
    if (mobLbl) mobLbl.textContent = 'OMR ' + answeredCount + '/' + items.length;
  }

  function checkTimeWarnings(remSec) {
    if (remSec === null || remSec === undefined || !isFinite(remSec) || remSec <= 0) return;
    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    if (!snap || !snap.attempt) return;
    var totalDurSec = (Number(snap.exam && snap.exam.durationMinutes) || 90) * 60;
    var attemptId = snap.attempt.attemptId || 'preview';

    var thresholds = [
      { min: 45, sec: 45 * 60, label: 'เหลือเวลาทำข้อสอบอีก 45 นาที (45 Minutes Remaining)' },
      { min: 15, sec: 15 * 60, label: 'เหลือเวลาทำข้อสอบอีก 15 นาที (15 Minutes Remaining)' },
      { min: 2, sec: 2 * 60, label: 'เหลือเวลาทำข้อสอบอีก 2 นาทีสุดท้าย กรุณาตรวจสอบกระดาษคำตอบ (Final 2 Minutes!)' }
    ];

    thresholds.forEach(function (th) {
      if (totalDurSec <= th.sec) return;
      if (remSec <= th.sec && remSec >= th.sec - 4) {
        var key = 'pb_cma_warn_' + attemptId + '_' + th.min;
        try {
          if (global.sessionStorage && global.sessionStorage.getItem(key) === '1') return;
          if (global.sessionStorage) global.sessionStorage.setItem(key, '1');
        } catch (_e) {}
        if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
          global.PBNotify.toast({
            type: 'warning',
            title: 'แจ้งเตือนเวลาสอบ (CMA Time Alert)',
            desc: th.label,
            duration: 6500
          });
        }
        openCmaDialog({
          title: 'แจ้งเตือนเวลาสอบ (CMA Time Warning)',
          message: th.label,
          cancelText: false,
          confirmText: 'รับทราบ (Continue Exam)'
        });
      }
    });
  }

  function syncHeaderAndClocks() {
    var nowEl = document.getElementById('cma-hdr-now-clock');
    if (nowEl) nowEl.textContent = formatBangkokNowHms();

    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    if (!snap || !snap.attempt) return;

    var remEl = document.getElementById('cma-hdr-rem-clock');
    var remPill = document.getElementById('cma-hdr-rem-pill');
    var remSec = snap.remainingSeconds;
    if (remEl) remEl.textContent = formatHms(remSec);
    if (remPill) {
      remPill.classList.toggle('is-warn', remSec !== null && remSec > 120 && remSec <= 900);
      remPill.classList.toggle('is-critical', remSec !== null && remSec <= 120);
    }

    var dot = document.getElementById('cma-hdr-save-dot');
    var stxt = document.getElementById('cma-hdr-save-text');
    if (dot && stxt) {
      dot.className = 'cma-save-dot';
      if (snap.saveState === 'SAVING' || snap.saveState === 'UNSAVED_CHANGES') {
        dot.classList.add('is-saving');
        stxt.textContent = 'Saving...';
      } else if (snap.saveState === 'SAVE_FAILED' || snap.saveState === 'LEASE_CONFLICT') {
        dot.classList.add('is-error');
        stxt.textContent = 'Draft Saved Locally';
      } else {
        stxt.textContent = snap.attempt._isAdminPreview ? 'Admin Preview' : 'Saved';
      }
    }

    checkTimeWarnings(remSec);

    if (remSec !== null && remSec <= 0 && !st.autoSubmitted && snap.attempt.attemptStatus === 'IN_PROGRESS') {
      st.autoSubmitted = true;
      if (st.clockTimer) {
        clearInterval(st.clockTimer);
        st.clockTimer = null;
      }
      close();
      if (typeof st.onAutoSubmitExpired === 'function') {
        st.onAutoSubmitExpired(snap.attempt.attemptId);
      }
    }
  }

  function bindRootEventsOnce(root) {
    if (root.getAttribute('data-cma-bound') === '1') return;
    root.setAttribute('data-cma-bound', '1');

    document.getElementById('cma-btn-zoom-in').addEventListener('click', function () { applyZoom(st.zoom + 0.15); });
    document.getElementById('cma-btn-zoom-out').addEventListener('click', function () { applyZoom(st.zoom - 0.15); });
    document.getElementById('cma-btn-zoom-fit').addEventListener('click', function () { applyZoom(1.0); });

    document.getElementById('cma-btn-tool-arrow').addEventListener('click', function () {
      st.tool = 'arrow';
      if (st.isRuleOpen) toggleRulePanel(false);
      syncToolButtonsUi();
    });
    document.getElementById('cma-btn-tool-eraser').addEventListener('click', function () {
      st.tool = 'eraser';
      if (st.isRuleOpen) toggleRulePanel(false);
      syncToolButtonsUi();
    });
    document.getElementById('cma-btn-tool-pen').addEventListener('click', function () {
      st.tool = 'pen';
      if (st.isRuleOpen) toggleRulePanel(false);
      syncToolButtonsUi();
    });
    document.getElementById('cma-btn-tool-hl').addEventListener('click', function () {
      st.tool = 'highlight';
      if (st.isRuleOpen) toggleRulePanel(false);
      syncToolButtonsUi();
    });

    var sizeSel = document.getElementById('cma-select-pen-size');
    sizeSel.addEventListener('change', function () {
      st.penSize = Math.max(1, Math.min(10, Number(sizeSel.value) || 3));
      st.tool = 'pen';
      syncToolButtonsUi();
    });

    root.addEventListener('click', function (e) {
      var penSw = e.target.closest('[data-cma-pen-color]');
      if (penSw) {
        st.penColor = penSw.getAttribute('data-cma-pen-color');
        st.tool = 'pen';
        var allP = root.querySelectorAll('[data-cma-pen-color]');
        for (var i = 0; i < allP.length; i++) allP[i].classList.toggle('is-selected', allP[i] === penSw);
        syncToolButtonsUi();
        return;
      }
      var hlSw = e.target.closest('[data-cma-hl-color]');
      if (hlSw) {
        st.hlColor = hlSw.getAttribute('data-cma-hl-color');
        st.tool = 'highlight';
        var allH = root.querySelectorAll('[data-cma-hl-color]');
        for (var j = 0; j < allH.length; j++) allH[j].classList.toggle('is-selected', allH[j] === hlSw);
        syncToolButtonsUi();
        return;
      }
      if (e.target.id === 'cma-btn-return-to-paper') {
        toggleRulePanel(false);
      }
    });

    document.getElementById('cma-btn-rule').addEventListener('click', function () {
      toggleRulePanel();
    });

    function togglePrivacy() {
      st.isPrivacyHidden = !st.isPrivacyHidden;
      syncToolButtonsUi();
    }
    document.getElementById('cma-btn-hide').addEventListener('click', togglePrivacy);
    document.getElementById('cma-btn-curtain-show').addEventListener('click', function () {
      st.isPrivacyHidden = false;
      syncToolButtonsUi();
    });

    document.getElementById('cma-btn-clear-notes').addEventListener('click', function () {
      if (st.strokes.length === 0) {
        if (global.PBNotify) global.PBNotify.toast({ type: 'info', title: 'No Annotations', desc: 'There are no pen or highlighter strokes on the exam paper.' });
        return;
      }
      openCmaDialog({
        title: 'ล้างรอยขีดเขียนทั้งหมด (Clear All Notes?)',
        message: 'ต้องการลบรอยปากกาและไฮไลท์ทั้งหมดบนกระดาษข้อสอบหรือไม่? (คำตอบที่เลือกในกระดาษคำตอบฝั่งขวาจะยังคงอยู่ครบถ้วน)',
        confirmText: 'Clear All Notes',
        confirmClass: 'btn-danger',
        onConfirm: function () {
          st.strokes = [];
          renderAllStrokes();
        }
      });
    });

    // Mobile OMR Drawer
    var mobOmrBtn = document.getElementById('cma-btn-mobile-omr');
    var omrAside = document.getElementById('cma-right-omr');
    var omrBackdrop = document.getElementById('cma-omr-backdrop');
    mobOmrBtn.addEventListener('click', function () {
      var openNow = !omrAside.classList.contains('is-drawer-open');
      omrAside.classList.toggle('is-drawer-open', openNow);
      omrBackdrop.classList.toggle('is-open', openNow);
    });
    omrBackdrop.addEventListener('click', function () {
      omrAside.classList.remove('is-drawer-open');
      omrBackdrop.classList.remove('is-open');
    });

    // OMR Bubble Selection (Cannot unselect back to blank per CMA rule.pdf) & Double-Click Jump
    var rowsEl = document.getElementById('cma-omr-rows');
    rowsEl.addEventListener('click', function (e) {
      var bubble = e.target.closest('.cma-omr-bubble');
      if (bubble) {
        var attemptItemId = bubble.getAttribute('data-omr-item-id');
        var optId = bubble.getAttribute('data-omr-opt-id');
        if (!attemptItemId || !optId || !st.autosaveEngine) return;
        // Official CMA rule: clicking already-selected bubble keeps it selected (cannot clear to blank)
        if (bubble.classList.contains('is-selected')) return;
        st.autosaveEngine.queueResponseChange(attemptItemId, { selectedOptionId: optId }, false);
        try {
          var snapNow = st.autosaveEngine.getSnapshot();
          if (snapNow && snapNow.attempt && global.localStorage) {
            global.localStorage.setItem(
              'pb_cma_omr_backup_' + snapNow.attempt.attemptId,
              JSON.stringify({ updatedAt: Date.now(), itemId: attemptItemId, optionId: optId })
            );
          }
        } catch (_eLs) {}
        renderOmrSheet();
        syncHeaderAndClocks();
      }
    });

    rowsEl.addEventListener('dblclick', function (e) {
      var qBtn = e.target.closest('[data-omr-jump-q]');
      if (!qBtn) return;
      var qNum = Number(qBtn.getAttribute('data-omr-jump-q'));
      omrAside.classList.remove('is-drawer-open');
      omrBackdrop.classList.remove('is-open');
      scrollToQuestionNumber(qNum);
    });

    // SVG Pointer Drawing & Erasing
    var svg = document.getElementById('cma-annotation-svg');
    svg.addEventListener('pointerdown', function (e) {
      if (st.tool === 'pen' || st.tool === 'highlight') {
        e.preventDefault();
        if (svg.setPointerCapture) {
          try { svg.setPointerCapture(e.pointerId); } catch (_eCap) {}
        }
        var pt = getPaperCoords(e);
        st.activeStroke = {
          id: 'stk_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          kind: st.tool,
          color: st.tool === 'highlight' ? st.hlColor : st.penColor,
          width: st.tool === 'highlight' ? 18 : st.penSize,
          points: [pt]
        };
        st.strokes.push(st.activeStroke);
        renderAllStrokes();
      } else if (st.tool === 'eraser') {
        e.preventDefault();
        st.eraserDragging = true;
        eraseStrokesNear(getPaperCoords(e), 16);
      }
    });

    svg.addEventListener('pointermove', function (e) {
      if (st.activeStroke && (st.tool === 'pen' || st.tool === 'highlight')) {
        e.preventDefault();
        st.activeStroke.points.push(getPaperCoords(e));
        renderAllStrokes();
      } else if (st.eraserDragging && st.tool === 'eraser') {
        e.preventDefault();
        eraseStrokesNear(getPaperCoords(e), 16);
      }
    });

    function finishStroke() {
      st.activeStroke = null;
      st.eraserDragging = false;
    }
    svg.addEventListener('pointerup', finishStroke);
    svg.addEventListener('pointercancel', finishStroke);

    // Double-click any stroke in Arrow mode to delete it (official CMA rule.pdf feature)
    svg.addEventListener('dblclick', function (e) {
      var pathEl = e.target.closest('path[data-stroke-id]');
      if (!pathEl) return;
      var sid = pathEl.getAttribute('data-stroke-id');
      st.strokes = st.strokes.filter(function (s) { return s.id !== sid; });
      renderAllStrokes();
    });

    // Submit Exam Confirmation
    document.getElementById('cma-btn-submit').addEventListener('click', function () {
      var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
      if (!snap || !snap.attempt) return;
      var total = snap.items.length;
      var answered = snap.answeredLocalCount || 0;
      var unanswered = Math.max(0, total - answered);

      var summaryHtml =
        '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-bottom:12px;">' +
          '<div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span>ตอบแล้ว (Answered):</span><strong style="color:#059669;">' + answered + ' / ' + total + ' ข้อ</strong></div>' +
          '<div style="display:flex;justify-content:space-between;"><span>ยังไม่ได้ตอบ (Unanswered):</span><strong style="color:' + (unanswered > 0 ? '#dc2626' : '#475569') + ';">' + unanswered + ' ข้อ</strong></div>' +
        '</div>' +
        (unanswered > 0
          ? '<p style="margin:0;color:#b45309;font-weight:600;font-size:0.86rem;">คำเตือน: ยังมีข้อสอบที่ยังไม่ได้เลือกคำตอบจำนวน ' + unanswered + ' ข้อ ยืนยันการส่งกระดาษคำตอบหรือไม่?</p>'
          : '<p style="margin:0;color:#334155;font-size:0.88rem;">คุณตอบคำถามครบทุกข้อแล้ว ยืนยันการส่งข้อสอบเพื่อตรวจให้คะแนนทันทีหรือไม่?</p>');

      openCmaDialog({
        title: 'ยืนยันการส่งข้อสอบ (Confirm Examination Submission)',
        html: summaryHtml,
        cancelText: 'กลับไปตรวจทาน (Review)',
        confirmText: 'ยืนยันส่งข้อสอบ (Submit Now)',
        confirmClass: 'btn-primary',
        onConfirm: function () {
          st.autosaveEngine.flushPendingSaves(false).catch(function () {}).then(function () {
            var attemptId = snap.attempt.attemptId;
            var isAdmPrev = Boolean(snap.attempt._isAdminPreview);
            close();
            if (typeof st.onSubmitExam === 'function') {
              st.onSubmitExam(attemptId, isAdmPrev, snap);
            }
          });
        }
      });
    });

    // Exit Exam
    document.getElementById('cma-btn-exit').addEventListener('click', function () {
      var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
      var isPreview = Boolean(snap && snap.attempt && snap.attempt._isAdminPreview);
      var isPractice = Boolean(snap && snap.exam && snap.exam.examMode === 'PRACTICE');
      if (!isPreview && !isPractice) {
        if (global.PBNotify) {
          global.PBNotify.toast({
            type: 'warning',
            title: 'ไม่อนุญาตให้ออกระหว่างสอบ (Exit Locked)',
            desc: 'สำหรับการสอบจับเวลา กรุณากดปุ่ม Submit เมื่อทำข้อสอบเสร็จสิ้น หรือใช้ปุ่ม Hide เพื่อบังหน้าจอชั่วคราว'
          });
        }
        return;
      }
      openCmaDialog({
        title: 'ออกจากห้องสอบ (Exit CMA Workspace?)',
        message: 'คำตอบที่เลือกไว้ในกระดาษคำตอบถูกบันทึกอัตโนมัติแล้ว (รอยทดปากกาจะถูกล้างเมื่อออกจากหน้านี้) ต้องการออกหรือไม่?',
        confirmText: 'Exit Workspace',
        onConfirm: function () {
          st.autosaveEngine.flushPendingSaves(false).catch(function () {}).then(function () {
            close();
            if (typeof st.onExitExam === 'function') st.onExitExam(isPreview);
          });
        }
      });
    });
  }

  function setGlobalChromeLockdown(locked) {
    if (document.body && document.body.classList) {
      document.body.classList.toggle('pb-cma-cbt-active', Boolean(locked));
      if (locked) {
        document.body.classList.add('pb-exam-lockdown-active');
      } else if (document.body.getAttribute('data-active-view') !== 'examWorkspace') {
        document.body.classList.remove('pb-exam-lockdown-active');
      }
    }
    var keepLocked = Boolean(locked) || (document.body && document.body.getAttribute('data-active-view') === 'examWorkspace');
    var chromeEls = [
      document.getElementById('site-header-navbar') || document.querySelector('header.site-header'),
      document.getElementById('site-footer-bar') || document.querySelector('footer.site-footer')
    ];
    for (var i = 0; i < chromeEls.length; i++) {
      var el = chromeEls[i];
      if (!el) continue;
      el.classList.toggle('hidden', keepLocked);
      if (keepLocked) {
        el.setAttribute('aria-hidden', 'true');
        el.setAttribute('inert', '');
        try { el.inert = true; } catch (_e) {}
      } else {
        el.removeAttribute('aria-hidden');
        el.removeAttribute('inert');
        try { el.inert = false; } catch (_e2) {}
      }
    }
  }

  async function open(options) {
    var o = options || {};
    st.autosaveEngine = o.autosaveEngine || global.PBExamAutosaveEngine;
    st.workspaceBundle = o.workspaceBundle || null;
    st.sessionUser = o.sessionUser || {};
    st.paperTemplate = (o.launchPrefs && o.launchPrefs.paperTemplate) || 'cma';
    st.includeLabTable = !o.launchPrefs || o.launchPrefs.includeLabTable !== false;
    st.onSubmitExam = o.onSubmitExam || null;
    st.onAutoSubmitExpired = o.onAutoSubmitExpired || null;
    st.onExitExam = o.onExitExam || null;
    st.zoom = 1;
    st.tool = 'arrow';
    st.isRuleOpen = false;
    st.isPrivacyHidden = false;
    st.strokes = [];
    st.autoSubmitted = false;

    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    if (!snap || !snap.attempt) return;

    try {
      if (global.localStorage && snap.attempt.attemptId) {
        global.localStorage.setItem('pb_cma_mode_attempt_' + snap.attempt.attemptId, JSON.stringify({
          paperTemplate: st.paperTemplate,
          includeLabTable: st.includeLabTable
        }));
      }
    } catch (_ePersist) {}

    var root = ensureRootDom();

    // Populate Row 1 Examinee & Subject Metadata
    var subjEl = document.getElementById('cma-hdr-subject');
    var idEl = document.getElementById('cma-hdr-exam-id');
    var nameEl = document.getElementById('cma-hdr-student-name');
    var seatEl = document.getElementById('cma-hdr-seat-no');
    if (subjEl) subjEl.textContent = ((snap.exam && snap.exam.examCode) ? '[' + snap.exam.examCode + '] ' : '') + ((snap.exam && snap.exam.title) || 'Examination');
    if (idEl) idEl.textContent = st.sessionUser.studentCode || st.sessionUser.username || st.sessionUser.userId || 'STD-001';
    if (nameEl) nameEl.textContent = st.sessionUser.fullName || st.sessionUser.username || 'Student Examinee';
    if (seatEl) seatEl.textContent = deriveSeatNumber(st.sessionUser, snap.attempt);

    // Preload private fonts & question images via PBExamPdfExport if available
    st.fileUrlMap = {};
    if (global.PBExamPdfExport) {
      try {
        if (typeof global.PBExamPdfExport.loadPrivateFonts === 'function') {
          await global.PBExamPdfExport.loadPrivateFonts(st.paperTemplate);
        }
        if (typeof global.PBExamPdfExport.preloadAllExamImageUrls === 'function') {
          var syntheticExamDto = {
            courseId: snap.attempt.courseId || (snap.exam && snap.exam.courseId) || '',
            sections: [{
              items: (snap.items || []).map(function (it) {
                return { questionPreview: it.question };
              })
            }]
          };
          var assets = await global.PBExamPdfExport.preloadAllExamImageUrls(syntheticExamDto, { template: st.paperTemplate });
          st.fileUrlMap = (assets && assets.fileUrlMap) || {};
        }
      } catch (_eImg) {}
    }

    setGlobalChromeLockdown(true);
    root.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    st.isOpen = true;

    toggleRulePanel(false);
    syncToolButtonsUi();
    renderPaperQuestions();
    renderOmrSheet();
    syncHeaderAndClocks();

    st.autosaveEngine.setOnStateChange(function () {
      if (!st.isOpen) return;
      renderOmrSheet();
      syncHeaderAndClocks();
    });

    if (st.clockTimer) clearInterval(st.clockTimer);
    st.clockTimer = setInterval(syncHeaderAndClocks, 1000);
  }

  function close() {
    st.isOpen = false;
    if (st.clockTimer) {
      clearInterval(st.clockTimer);
      st.clockTimer = null;
    }
    var bd = document.getElementById('cma-dialog-backdrop');
    if (bd) bd.classList.add('hidden');
    if (st.rootEl) st.rootEl.classList.add('hidden');
    document.body.style.overflow = '';
    setGlobalChromeLockdown(false);
  }

  global.CMAExamModule = {
    open: open,
    close: close,
    isOpen: function () { return st.isOpen; },
    getSavedAttemptPrefs: function (attemptId) {
      if (!attemptId || !global.localStorage) return null;
      try {
        var raw = global.localStorage.getItem('pb_cma_mode_attempt_' + attemptId);
        return raw ? JSON.parse(raw) : null;
      } catch (_e) {
        return null;
      }
    }
  };
})(typeof window !== 'undefined' ? window : this);
