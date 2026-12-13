/**
 * cma-exam-module.js — Standalone Official Thai CMA (ศรว. / EasyExam) Split-Screen CBT Module
 *
 * Completely decoupled from Standard Mode (#view-exam-workspace) while sharing
 * 100% parity with PBExamAutosaveEngine, PBExamIntegrityGuard (Anti-Fraud Proctoring),
 * PBExamPdfExport (Clinical Lab Reference Appendix & RichText renderer), and per-exam
 * full-system English ('en') or Thai ('th') UI localization.
 */
(function (global) {
  'use strict';

  var COLORS = [
    { key: 'blue', hex: '#2563eb', en: 'Blue', th: 'น้ำเงิน' },
    { key: 'red', hex: '#dc2626', en: 'Red', th: 'แดง' },
    { key: 'green', hex: '#16a34a', en: 'Green', th: 'เขียว' },
    { key: 'yellow', hex: '#eab308', en: 'Yellow', th: 'เหลือง' }
  ];

  var CMA_I18N = {
    en: {
      appAria: 'CMA Computer-Based Testing Workspace',
      headerAria: 'CMA Examinee Header',
      orgTitle: 'Center for Medical Competency Assessment (CMA CBT)',
      defaultSubject: 'Examination Subject',
      adminPreviewSuffix: ' (Admin Preview)',
      examIdLabel: 'Examinee ID:',
      fullNameLabel: 'Full Name:',
      seatNoLabel: 'Seat No.:',
      focusGuardFmt: 'Focus: {c}/{m}',
      focusGuardReady: 'Focus Guard',
      copyGuardFmt: 'Copy: {c}/{m}',
      copyGuardFree: 'Practice Mode',
      saveReady: 'Auto-Save Ready',
      saveSaving: 'Saving...',
      saveLocal: 'Saved Locally',
      savePreview: 'Admin Preview',
      saveSaved: 'Saved',
      syncStatusTip: 'Server Sync Status',
      nowClockLabel: 'Current Time:',
      remClockLabel: 'Time Left:',
      untimed: 'Untimed',
      toolbarAria: 'CMA Examination Tools',
      zoomInTip: 'Zoom In (+)',
      zoomOutTip: 'Zoom Out (-)',
      zoomFitTip: 'Zoom Fit (100%)',
      arrowTip: 'Arrow (Scroll & double-click stroke to erase)',
      arrowShortTip: 'Arrow',
      eraserTip: 'Eraser (Drag over strokes to erase)',
      eraserShortTip: 'Eraser',
      penLabel: 'Pen',
      penTip: 'Pen Tool',
      penSizeAria: 'Pen stroke size',
      sizePrefix: 'Size ',
      penColorPrefix: 'Pen: ',
      hlLabel: 'Highlight',
      hlTip: 'Highlighter Tool',
      hlColorPrefix: 'Highlight: ',
      ruleLabel: 'Rule',
      ruleTip: 'View Official Exam Rules & Security Policy',
      hideLabel: 'Hide',
      showLabel: 'SHOW',
      hideTip: 'Hide Screen Privately',
      clearNotesTip: 'Clear All Notes',
      clearNotesShort: 'Clear Notes',
      mobileOmrFmt: 'OMR {a}/{t}',
      mobileOmrTip: 'Open OMR Answer Sheet',
      mobileBarOmrFmt: 'Answer Sheet ({a}/{t})',
      mobileBarCloseOmr: 'Back to Paper',
      omrDrawerCloseBtn: 'Done',
      q0RowLabel: 'Q0 (Set)',
      q0Hint: 'Exam Set Code (Non-scored)',
      q0SummaryLbl: 'Question 0 (Set Code):',
      q0NotBubbled: 'Not selected',
      q0SetPrefix: 'Set ',
      q0MissingWarn: 'Warning: Question 0 (Exam Set Code: 1 or 2) has not been bubbled yet!',
      submitLabel: 'Submit',
      submitTip: 'Submit Examination',
      exitTip: 'Exit Examination',
      exitShort: 'Exit',
      itemsCountFmt: '{n} items',
      labJumpLead: 'The normal range of laboratory investigations (',
      labJumpBtn: 'click here',
      labJumpTrail: ').',
      itemPrefix: 'Item: ',
      inlinePlaceholder: 'Type your answer here...',
      labBackTitle: 'Normal Reference Ranges for Laboratory Investigations',
      labBackBtn: '\u2191 Back to Questions',
      omrAria: 'OMR Answer Sheet',
      omrTitle: 'Answer Sheet',
      omrHint: 'Tap / Click "Item n" to jump \u2022 Tap circle to answer',
      omrColItem: 'Item',
      omrRowFmt: 'Item {n}',
      omrJumpTipFmt: 'Tap / Click to jump to Item {n}',
      omrBubbleAriaFmt: 'Item {q} choice {c}',
      curtainAria: 'Screen Hidden',
      curtainTitle: 'Examination Screen Temporarily Hidden',
      curtainDesc: 'Your examination paper and answer sheet are hidden for privacy. The examination countdown timer continues running normally. Click <strong>SHOW</strong> on the toolbar or the button below to resume.',
      curtainBtn: 'SHOW \u2014 Return to Examination',
      dialogCancel: 'Cancel',
      dialogOk: 'OK',
      noNotesTitle: 'No Annotations',
      noNotesDesc: 'There are no pen or highlighter strokes on the exam paper.',
      clearTitle: 'Clear All Annotations?',
      clearDesc: 'Remove all pen and highlighter strokes from the examination paper? (All answers selected in the right-hand Answer Sheet remain intact.)',
      clearConfirm: 'Clear All Notes',
      warnToastTitle: 'CMA Time Alert',
      warnDialogTitle: 'CMA Examination Time Warning',
      warnConfirm: 'Continue Examination',
      warn45: '45 minutes remaining in this examination.',
      warn15: '15 minutes remaining in this examination.',
      warn2: 'Final 2 minutes remaining! Please verify your Answer Sheet.',
      subTitle: 'Confirm Examination Submission',
      subAnswered: 'Answered:',
      subUnanswered: 'Unanswered:',
      subUnit: 'items',
      subWarnFmt: 'Warning: You still have {n} unanswered item(s). Are you sure you want to submit your Answer Sheet now?',
      subAllDone: 'All items have been answered. Submit your examination for official grading now?',
      subCancel: 'Review Paper',
      subConfirm: 'Submit Now',
      exitLockedTitle: 'Exit Disabled During Exam',
      exitLockedDesc: 'For timed examinations, please click Submit when finished, or click Hide to temporarily conceal your screen.',
      exitTitle: 'Exit CMA Workspace?',
      exitDesc: 'Your OMR answers are saved automatically (temporary pen/highlighter scratch notes will be cleared upon exit). Leave workspace now?',
      exitConfirm: 'Exit Workspace',
      rulesReturnBtn: 'Return to Examination Paper',
      pdfLoading: 'Loading Exam Booklet PDF pages...',
      pdfPageFmt: 'Page {p} of {t}',
      pdfJumpLabel: 'Jump to Page:',
      pdfLoadError: 'Unable to render PDF pages inline. Falling back to embedded booklet view.',
      pdfRetryBtn: 'Retry PDF',
      complexHint: '1 = Yes \u2022 2 = No',
      complexPaperPrompt: 'Evaluate each statement below and select 1 = Yes or 2 = No (synced with Answer Sheet):',
      complexHeaderStmt: 'Statement',
      complexYesCol: '1 = Yes',
      complexNoCol: '2 = No',
      yesShort: '1 (Yes)',
      noShort: '2 (No)'
    },
    th: {
      appAria: 'ห้องสอบคอมพิวเตอร์มาตรฐาน ศรว. (CMA CBT)',
      headerAria: 'ข้อมูลผู้เข้าสอบ ศรว.',
      orgTitle: 'ศูนย์ประเมินและรับรองความรู้ความสามารถในการประกอบวิชาชีพเวชกรรม (ศรว.)',
      defaultSubject: 'รายวิชาสอบ',
      adminPreviewSuffix: ' (โหมดตัวอย่างผู้ดูแลระบบ)',
      examIdLabel: 'เลขประจำตัวสอบ:',
      fullNameLabel: 'ชื่อ–สกุล:',
      seatNoLabel: 'เลขที่นั่งสอบ:',
      focusGuardFmt: 'สลับจอ: {c}/{m}',
      focusGuardReady: 'ป้องกันสลับจอ',
      copyGuardFmt: 'คัดลอก: {c}/{m}',
      copyGuardFree: 'โหมดฝึกทำ',
      saveReady: 'พร้อมบันทึกอัตโนมัติ',
      saveSaving: 'กำลังบันทึก...',
      saveLocal: 'บันทึกในเครื่องแล้ว',
      savePreview: 'โหมดตัวอย่าง',
      saveSaved: 'บันทึกแล้ว',
      syncStatusTip: 'สถานะการบันทึกข้อมูลกับเซิร์ฟเวอร์',
      nowClockLabel: 'เวลาปัจจุบัน:',
      remClockLabel: 'เวลาที่เหลือ:',
      untimed: 'ไม่จำกัดเวลา',
      toolbarAria: 'แถบเครื่องมือการสอบ ศรว.',
      zoomInTip: 'ขยายกระดาษ (+)',
      zoomOutTip: 'ย่อกระดาษ (-)',
      zoomFitTip: 'ขนาดมาตรฐาน (100%)',
      arrowTip: 'ลูกศร (เลื่อนอ่านข้อสอบ / ดับเบิลคลิกที่เส้นเพื่อลบ)',
      arrowShortTip: 'ลูกศร',
      eraserTip: 'ยางลบ (ลากทับรอยขีดเขียนเพื่อลบ)',
      eraserShortTip: 'ยางลบ',
      penLabel: 'ปากกา',
      penTip: 'ปากกาทดเลข/ขีดเขียน',
      penSizeAria: 'ขนาดหัวปากกา',
      sizePrefix: 'ขนาด ',
      penColorPrefix: 'สีปากกา: ',
      hlLabel: 'ไฮไลท์',
      hlTip: 'ปากกาเน้นข้อความ',
      hlColorPrefix: 'สีไฮไลท์: ',
      ruleLabel: 'ระเบียบ',
      ruleTip: 'ดูระเบียบการสอบและมาตรการป้องกันการทุจริต',
      hideLabel: 'ซ่อนจอ',
      showLabel: 'แสดงจอ',
      hideTip: 'ซ่อนหน้าจอข้อสอบชั่วคราว',
      clearNotesTip: 'ล้างรอยขีดเขียนทั้งหมด',
      clearNotesShort: 'ล้างรอยทด',
      mobileOmrFmt: 'คำตอบ {a}/{t}',
      mobileOmrTip: 'เปิดกระดาษคำตอบ',
      mobileBarOmrFmt: 'กระดาษคำตอบ ({a}/{t})',
      mobileBarCloseOmr: 'กลับไปดูข้อสอบ',
      omrDrawerCloseBtn: 'กลับไปข้อสอบ',
      q0RowLabel: 'ข้อ 0 (ชุด)',
      q0Hint: 'รหัสชุดข้อสอบ (ไม่คิดคะแนน)',
      q0SummaryLbl: 'ข้อที่ 0 (รหัสชุดข้อสอบ):',
      q0NotBubbled: 'ยังไม่ได้ระบาย',
      q0SetPrefix: 'ชุดที่ ',
      q0MissingWarn: 'คำเตือน: คุณยังไม่ได้ระบายข้อที่ 0 (รหัสชุดข้อสอบ 1 หรือ 2) ในกระดาษคำตอบ!',
      submitLabel: 'ส่งข้อสอบ',
      submitTip: 'ยืนยันการส่งข้อสอบ',
      exitTip: 'ออกจากห้องสอบ',
      exitShort: 'ออก',
      itemsCountFmt: 'จำนวน {n} ข้อ',
      labJumpLead: 'ตารางแสดงชื่อและค่าปกติของการตรวจวิเคราะห์ทางห้องปฏิบัติการ (',
      labJumpBtn: 'คลิกที่นี่',
      labJumpTrail: ')',
      itemPrefix: 'ข้อที่ ',
      inlinePlaceholder: 'พิมพ์คำตอบของคุณที่นี่...',
      labBackTitle: 'ตารางแสดงชื่อและค่าปกติของการตรวจวิเคราะห์ทางห้องปฏิบัติการ',
      labBackBtn: '\u2191 กลับไปยังข้อสอบ',
      omrAria: 'กระดาษคำตอบ',
      omrTitle: 'กระดาษคำตอบ',
      omrHint: 'แตะ / คลิก "ข้อ n" เพื่อข้ามข้อ \u2022 แตะวงกลมเพื่อตอบ',
      omrColItem: 'ข้อ',
      omrRowFmt: 'ข้อ {n}',
      omrJumpTipFmt: 'แตะ / คลิกเพื่อไปยังข้อที่ {n}',
      omrBubbleAriaFmt: 'ข้อที่ {q} ตัวเลือกที่ {c}',
      curtainAria: 'ซ่อนหน้าจอข้อสอบชั่วคราว',
      curtainTitle: 'ซ่อนหน้าจอข้อสอบชั่วคราว',
      curtainDesc: 'ระบบซ่อนกระดาษข้อสอบและกระดาษคำตอบเพื่อความเป็นส่วนตัว เวลาสอบยังคงนับถอยหลังตามปกติ คลิกปุ่ม <strong>แสดงจอ</strong> ด้านบนหรือปุ่มด้านล่างเพื่อทำข้อสอบต่อ',
      curtainBtn: 'แสดงจอ \u2014 กลับสู่หน้าข้อสอบ',
      dialogCancel: 'ยกเลิก',
      dialogOk: 'ตกลง',
      noNotesTitle: 'ไม่มีรอยขีดเขียน',
      noNotesDesc: 'ยังไม่มีรอยปากกาหรือไฮไลท์บนกระดาษข้อสอบ',
      clearTitle: 'ล้างรอยขีดเขียนทั้งหมดหรือไม่?',
      clearDesc: 'ต้องการลบรอยปากกาและไฮไลท์ทั้งหมดบนกระดาษข้อสอบหรือไม่? (คำตอบที่เลือกไว้ในกระดาษคำตอบด้านขวาจะยังคงอยู่ครบถ้วน)',
      clearConfirm: 'ล้างรอยขีดเขียน',
      warnToastTitle: 'แจ้งเตือนเวลาสอบ',
      warnDialogTitle: 'ประกาศแจ้งเตือนเวลาสอบ',
      warnConfirm: 'รับทราบ ทำข้อสอบต่อ',
      warn45: 'เหลือเวลาทำข้อสอบอีก 45 นาที',
      warn15: 'เหลือเวลาทำข้อสอบอีก 15 นาที',
      warn2: 'เหลือเวลาทำข้อสอบอีก 2 นาทีสุดท้าย กรุณาตรวจสอบกระดาษคำตอบให้เรียบร้อย',
      subTitle: 'ยืนยันการส่งกระดาษคำตอบ',
      subAnswered: 'ตอบแล้ว:',
      subUnanswered: 'ยังไม่ได้ตอบ:',
      subUnit: 'ข้อ',
      subWarnFmt: 'คำเตือน: ยังมีข้อสอบที่ยังไม่ได้เลือกคำตอบจำนวน {n} ข้อ ยืนยันการส่งกระดาษคำตอบทันทีหรือไม่?',
      subAllDone: 'คุณเลือกคำตอบครบทุกข้อแล้ว ยืนยันการส่งข้อสอบเข้าสู่ระบบตรวจคะแนนทันทีหรือไม่?',
      subCancel: 'กลับไปตรวจทาน',
      subConfirm: 'ยืนยันส่งข้อสอบ',
      exitLockedTitle: 'ไม่อนุญาตให้ออกจากห้องสอบระหว่างเวลาสอบ',
      exitLockedDesc: 'สำหรับการสอบจับเวลา กรุณากดปุ่ม "ส่งข้อสอบ" เมื่อทำเสร็จสิ้น หรือใช้ปุ่ม "ซ่อนจอ" เพื่อบังหน้าจอชั่วคราว',
      exitTitle: 'ออกจากห้องสอบหรือไม่?',
      exitDesc: 'คำตอบที่เลือกในกระดาษคำตอบถูกบันทึกอัตโนมัติแล้ว (รอยทดปากกาชั่วคราวจะถูกล้างเมื่อออกจากหน้านี้) ต้องการออกจากห้องสอบหรือไม่?',
      exitConfirm: 'ออกจากห้องสอบ',
      rulesReturnBtn: 'กลับสู่กระดาษข้อสอบ',
      pdfLoading: 'กำลังโหลดหน้ากระดาษข้อสอบ PDF...',
      pdfPageFmt: 'หน้า {p} จาก {t}',
      pdfJumpLabel: 'ข้ามไปหน้าที่:',
      pdfLoadError: 'ไม่สามารถแปลงหน้า PDF แบบแคนวาสได้ กำลังสลับไปยังโหมดแสดงไฟล์สำรอง',
      pdfRetryBtn: 'ลองโหลด PDF ใหม่',
      complexHint: '1 = ใช่ \u2022 2 = ไม่ใช่',
      complexPaperPrompt: 'พิจารณาข้อความย่อยต่อไปนี้ แล้วระบายคำตอบ 1 = ใช่ หรือ 2 = ไม่ใช่ (เชื่อมกับกระดาษคำตอบ):',
      complexHeaderStmt: 'ข้อความพิจารณา',
      complexYesCol: '1 = ใช่',
      complexNoCol: '2 = ไม่ใช่',
      yesShort: '1 (ใช่)',
      noShort: '2 (ไม่ใช่)'
    }
  };

  var st = {
    isOpen: false,
    rootEl: null,
    autosaveEngine: null,
    workspaceBundle: null,
    sessionUser: {},
    lang: 'en', // 'en' | 'th' (configured per-exam by administrator)
    paperTemplate: 'cma',
    paperSourceMode: 'questions', // 'questions' | 'pdf'
    paperPdfFileId: '',
    includeLabTable: true,
    enableSetCodeQ0: false,
    setCodeChoices: ['1', '2'],
    expectedSetCode: '',
    setCodeQ0: '',
    pdfRenderToken: 0,
    pdfQuestionPageMap: {},
    pdfQuestionStartPage: 1,
    pdfTotalPages: 0,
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
    autoSubmitted: false
  };

  function normalizeLang(raw) {
    return String(raw || '').trim().toLowerCase() === 'th' ? 'th' : 'en';
  }

  function tr(key, vars) {
    var dict = CMA_I18N[st.lang] || CMA_I18N.en;
    var s = dict[key] !== undefined ? dict[key] : (CMA_I18N.en[key] || '');
    if (vars && typeof vars === 'object') {
      Object.keys(vars).forEach(function (k) {
        s = s.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
      });
    }
    return s;
  }

  function iconSvg(name, extraCls) {
    if (typeof global.pbIcon === 'function') {
      return global.pbIcon(name, { size: 17, className: extraCls || '' });
    }
    return '';
  }

  function esc(val) {
    if (global.PBUtils && typeof global.PBUtils.escapeHtml === 'function') {
      return global.PBUtils.escapeHtml(val);
    }
    return String(val == null ? '' : val).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function pad2(n) {
    if (global.PBUtils && typeof global.PBUtils.pad2 === 'function') {
      return global.PBUtils.pad2(n);
    }
    var v = Math.max(0, Math.floor(Number(n) || 0));
    return (v < 10 ? '0' : '') + v;
  }

  function formatHms(sec) {
    if (sec === null || sec === undefined || !isFinite(Number(sec))) return tr('untimed');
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

  function isIntegrityBlockedNow() {
    return Boolean(st.rootEl && st.rootEl.getAttribute('data-integrity-blocked') === 'true');
  }

  function getOfficialRulesHtml(lang) {
    if (normalizeLang(lang) === 'th') {
      return (
        '<div class="cma-rules-sheet">' +
          '<h2>กฎระเบียบและคำแนะนำการสอบด้วยระบบคอมพิวเตอร์ (ศรว.)</h2>' +
          '<p style="margin:0 0 12px 0;color:#475569;font-size:0.9rem;">อ้างอิงตามคู่มือการสอบด้วยระบบคอมพิวเตอร์ ศูนย์ประเมินและรับรองความรู้ความสามารถในการประกอบวิชาชีพเวชกรรม (ศรว.)</p>' +
          '<h3>1. การใช้งานแถบเครื่องมือด้านบน</h3>' +
          '<ol>' +
            '<li><strong>ขยาย / ย่อ / ขนาดมาตรฐาน:</strong> ปรับขนาดกระดาษข้อสอบฝั่งซ้ายได้ตั้งแต่ 50% ถึง 200% หรือคลิกเพื่อคืนค่า 100%</li>' +
            '<li><strong>ลูกศรและยางลบ:</strong> โหมดลูกศรใช้เลื่อนอ่านข้อสอบตามปกติ หากต้องการลบรอยขีดเขียนเฉพาะเส้น สามารถ<strong>ดับเบิลคลิก</strong>ที่เส้นนั้นได้ทันที หรือเลือกปุ่ม<strong>ยางลบ</strong>เพื่อลากถูลบรอยทด</li>' +
            '<li><strong>ปากกาและไฮไลท์:</strong> เลือกขนาดหัวปากกาได้ตั้งแต่ระดับ <strong>1 ถึง 10</strong> และเลือกสีหมึกหรือสีเน้นข้อความได้ <strong>4 สี</strong> (น้ำเงิน, แดง, เขียว, เหลือง) สำหรับทดบนกระดาษข้อสอบฝั่งซ้าย</li>' +
            '<li><strong>ระเบียบและซ่อนจอ:</strong> คลิกปุ่ม<strong>ระเบียบ</strong>เพื่อสลับดูคำแนะนำโดยรอยขีดเขียนเดิมไม่สูญหาย และคลิกปุ่ม<strong>ซ่อนจอ</strong>เพื่อบังหน้าจอชั่วคราว (เวลาสอบยังคงเดินตามปกติ)</li>' +
          '</ol>' +
          '<h3>2. การตอบคำถามในกระดาษคำตอบด้านขวา</h3>' +
          '<ul>' +
            '<li>คลิกวงกลมตัวเลือก (1–5) ใน<strong>กระดาษคำตอบ</strong>ด้านขวา เมื่อเลือกแล้วปุ่ม <strong>"ข้อ n"</strong> จะเปลี่ยนเป็น<strong>สีเขียว</strong> แสดงว่าบันทึกคำตอบแล้ว</li>' +
            '<li>สามารถเปลี่ยนตัวเลือกใหม่ได้ตลอดเวลาก่อนหมดเวลาสอบ แต่เมื่อเลือกคำตอบในข้อนั้นแล้ว <strong>ไม่สามารถยกเลิกให้กลับเป็นข้อว่างได้</strong> ตามเกณฑ์มาตรฐาน ศรว.</li>' +
            '<li><strong>แตะหรือคลิก</strong>ที่ปุ่ม <strong>"ข้อ n"</strong> ในกระดาษคำตอบด้านขวา เพื่อเลื่อนไปยังข้อสอบข้อนั้นทันที</li>' +
          '</ul>' +
          '<h3>3. การแจ้งเตือนเวลาสอบและระบบป้องกันการทุจริต</h3>' +
          '<ul>' +
            '<li>ระบบจะแจ้งเตือนเวลาคงเหลืออัตโนมัติเมื่อเหลือเวลา <strong>45 นาที</strong>, <strong>15 นาที</strong> และ <strong>2 นาทีสุดท้าย</strong> และส่งข้อสอบอัตโนมัติทันทีเมื่อเวลาถึง <strong>00:00:00</strong></li>' +
            '<li><strong>มาตรการป้องกันการทุจริต:</strong> ห้ามสลับแท็บ ออกนอกหน้าต่าง ออกจากโหมดเต็มจอ กดปุ่มจับภาพหน้าจอ หรือคัดลอกเนื้อหาข้อสอบ หากสลับออกนอกหน้าจอเกิน <strong>3 ครั้ง</strong> ระบบจะบังคับส่งข้อสอบทันที และหากพยายามคัดลอกเนื้อหาข้อสอบจะถูกระงับหน้าจอครั้งละ 5 วินาที (ครบ 6 ครั้งจะถูกตัดสิทธิ์การสอบ)</li>' +
          '</ul>' +
          '<div style="margin-top:20px;text-align:center;">' +
            '<button type="button" class="btn btn-primary btn-sm pb-anim-pop" id="cma-btn-return-to-paper">' + esc(CMA_I18N.th.rulesReturnBtn) + '</button>' +
          '</div>' +
        '</div>'
      );
    }

    return (
      '<div class="cma-rules-sheet">' +
        '<h2>Official CMA Computer-Based Testing (CBT) Rules &amp; Instructions</h2>' +
        '<p style="margin:0 0 12px 0;color:#475569;font-size:0.9rem;">Standardized split-screen examination interface modeled on the Center for Medical Competency Assessment (CMA) CBT guidelines.</p>' +
        '<h3>1. Upper Toolbar Controls</h3>' +
        '<ol>' +
          '<li><strong>Zoom In / Zoom Out / Zoom Fit:</strong> Scale the left-hand examination booklet between 50% and 200%, or reset directly to 100%.</li>' +
          '<li><strong>Arrow &amp; Eraser:</strong> Use the Arrow cursor for normal scrolling. You may <strong>double-click</strong> any individual stroke to remove it, or select the <strong>Eraser</strong> to rub across annotations.</li>' +
          '<li><strong>Pen &amp; Highlight:</strong> Select pen stroke sizes from <strong>Size 1 to Size 10</strong> and choose from <strong>4 ink/highlighter colors</strong> (Blue, Red, Green, Yellow) to annotate clinical stems on the exam paper.</li>' +
          '<li><strong>Rule &amp; Hide:</strong> Toggle <strong>Rule</strong> anytime without losing your scroll position or annotations. Click <strong>Hide</strong> to privately conceal your screen (the exam timer continues running).</li>' +
        '</ol>' +
        '<h3>2. Recording Answers on the Right-Hand OMR Answer Sheet</h3>' +
        '<ul>' +
          '<li>Click a numbered bubble (1–5) in the right-hand <strong>Answer Sheet</strong>. Once answered, the <strong>"Item n"</strong> button turns <strong>green</strong> and syncs automatically to the server.</li>' +
          '<li>You may change your selected answer as many times as needed before time expires, but once an item is answered it <strong>cannot be cleared back to blank</strong> per official CMA rules.</li>' +
          '<li><strong>Tap or click</strong> any <strong>"Item n"</strong> button in the Answer Sheet to jump straight to that question on the exam paper.</li>' +
        '</ul>' +
        '<h3>3. Time Warnings &amp; Anti-Fraud Proctoring System</h3>' +
        '<ul>' +
          '<li>Automatic time alerts appear at <strong>45 minutes</strong>, <strong>15 minutes</strong>, and <strong>2 minutes</strong> remaining. When the countdown reaches <strong>00:00:00</strong>, your saved answers are submitted automatically.</li>' +
          '<li><strong>Active Anti-Fraud Enforcement:</strong> Switching tabs/windows, exiting fullscreen, pressing PrintScreen, using developer tools, or copying exam content is strictly monitored. Exceeding <strong>3 off-screen warnings</strong> triggers immediate automatic submission, and restricted copy attempts enforce a 5-second lockout (the 6th attempt invalidates the exam).</li>' +
        '</ul>' +
        '<div style="margin-top:20px;text-align:center;">' +
          '<button type="button" class="btn btn-primary btn-sm pb-anim-pop" id="cma-btn-return-to-paper">' + esc(CMA_I18N.en.rulesReturnBtn) + '</button>' +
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
      root.setAttribute('aria-label', tr('appAria'));
      document.body.appendChild(root);
    }

    var penOptsHtml = '';
    for (var sz = 1; sz <= 10; sz++) {
      penOptsHtml += '<option value="' + sz + '"' + (sz === 3 ? ' selected' : '') + '>' + esc(tr('sizePrefix') + sz) + '</option>';
    }
    var penSwatchesHtml = COLORS.map(function (c) {
      var cName = c[st.lang] || c.en;
      return '<button type="button" class="cma-color-swatch' + (c.hex === st.penColor ? ' is-selected' : '') + '" data-cma-color-key="' + c.key + '" data-cma-pen-color="' + c.hex + '" style="background:' + c.hex + ';" aria-label="' + esc(tr('penColorPrefix') + cName) + '" title="' + esc(tr('penColorPrefix') + cName) + '"></button>';
    }).join('');
    var hlSwatchesHtml = COLORS.map(function (c) {
      var cName = c[st.lang] || c.en;
      return '<button type="button" class="cma-color-swatch' + (c.hex === st.hlColor ? ' is-selected' : '') + '" data-cma-color-key="' + c.key + '" data-cma-hl-color="' + c.hex + '" style="background:' + c.hex + ';" aria-label="' + esc(tr('hlColorPrefix') + cName) + '" title="' + esc(tr('hlColorPrefix') + cName) + '"></button>';
    }).join('');

    var resolvedSchoolLogo = 'assets/logo.webp';
    try {
      var hdrLogo = document.querySelector('#header-brand-logo img, .site-header .brand-logo img, img.brand-logo');
      if (hdrLogo && hdrLogo.getAttribute('src') && !/cma-logo\.(png|webp)/i.test(hdrLogo.getAttribute('src'))) {
        resolvedSchoolLogo = hdrLogo.getAttribute('src');
      }
    } catch (_eLogo) {}

    root.innerHTML =
      // Row 1: Top Header (School Logo + Examinee Identity on Left | Seat No., Current Time & Remaining Time in Top-Right Corner)
      '<div class="cma-top-header" id="cma-top-header" role="region" aria-label="' + esc(tr('headerAria')) + '">' +
        '<div class="cma-header-left">' +
          '<div class="cma-brand-group">' +
            '<img src="' + esc(resolvedSchoolLogo) + '" alt="Pattanabhumi Biology" width="44" height="44" decoding="async" class="cma-brand-logo" draggable="false" onerror="this.src=\'assets/logo.webp\'"/>' +
            '<div style="min-width:0;">' +
              '<div class="cma-brand-org" id="cma-hdr-org-title">' + esc(tr('orgTitle')) + '</div>' +
              '<div class="cma-brand-sub" id="cma-hdr-subject">' + esc(tr('defaultSubject')) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="cma-examinee-strip">' +
            '<span><span id="cma-lbl-exam-id">' + esc(tr('examIdLabel')) + '</span> <strong id="cma-hdr-exam-id">-</strong></span>' +
            '<span><span id="cma-lbl-student-name">' + esc(tr('fullNameLabel')) + '</span> <strong id="cma-hdr-student-name">-</strong></span>' +
            '<span class="cma-sec-pill is-ok" id="cma-hdr-offscreen-pill">' + esc(tr('focusGuardFmt', { c: 0, m: 3 })) + '</span>' +
            '<span class="cma-sec-pill is-ok" id="cma-hdr-copy-pill">' + esc(tr('copyGuardFmt', { c: 0, m: 5 })) + '</span>' +
            '<span class="cma-clock-pill" id="cma-hdr-save-pill" title="' + esc(tr('syncStatusTip')) + '">' +
              '<span class="cma-save-dot" id="cma-hdr-save-dot"></span>' +
              '<span id="cma-hdr-save-text">' + esc(tr('saveReady')) + '</span>' +
            '</span>' +
          '</div>' +
        '</div>' +
        '<div class="cma-topright-corner">' +
          '<div class="cma-topright-row">' +
            '<span class="cma-clock-pill is-seat" id="cma-hdr-seat-pill"><span id="cma-lbl-seat-no">' + esc(tr('seatNoLabel')) + '</span> <strong id="cma-hdr-seat-no">-</strong></span>' +
            '<span class="cma-clock-pill" id="cma-hdr-now-pill"><span id="cma-lbl-now-clock">' + esc(tr('nowClockLabel')) + '</span> <strong id="cma-hdr-now-clock">--:--:--</strong></span>' +
            '<span class="cma-clock-pill is-countdown" id="cma-hdr-rem-pill"><span id="cma-lbl-rem-clock">' + esc(tr('remClockLabel')) + '</span> <span id="cma-hdr-rem-clock">--:--:--</span></span>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // Row 2: Official CMA Toolbar (with complete vector icon micro-animations)
      '<div class="cma-toolbar" id="cma-toolbar" role="toolbar" aria-label="' + esc(tr('toolbarAria')) + '">' +
        '<div class="cma-toolbar-left">' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-zoom" id="cma-btn-zoom-in" aria-label="Zoom In" title="Zoom In (+)" data-tip="Zoom In">' + iconSvg('zoom-in') + '</button>' +
          '<span class="cma-zoom-readout" id="cma-zoom-label">100%</span>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-zoom" id="cma-btn-zoom-out" aria-label="Zoom Out" title="Zoom Out (-)" data-tip="Zoom Out">' + iconSvg('zoom-out') + '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-zoom" id="cma-btn-zoom-fit" aria-label="Zoom Fit (100%)" title="Zoom Fit (100%)" data-tip="Zoom Fit">' + iconSvg('zoom-fit') + '</button>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-pop is-active" id="cma-btn-tool-arrow" aria-label="Arrow" title="Arrow" data-tip="Arrow">' + iconSvg('tool-arrow') + '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-eraser" id="cma-btn-tool-eraser" aria-label="Eraser" title="Eraser" data-tip="Eraser">' + iconSvg('tool-eraser') + '</button>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn pb-anim-write" id="cma-btn-tool-pen" aria-label="Pen Tool" title="Pen Tool">' + iconSvg('edit') + '<span id="cma-lbl-pen">' + esc(tr('penLabel')) + '</span></button>' +
          '<select class="cma-pen-size-select" id="cma-select-pen-size" data-no-enhance="1" aria-label="' + esc(tr('penSizeAria')) + '">' + penOptsHtml + '</select>' +
          '<div class="cma-swatch-group" role="group" aria-label="Pen colors">' + penSwatchesHtml + '</div>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn pb-anim-write" id="cma-btn-tool-hl" aria-label="Highlighter Tool" title="Highlighter Tool">' + iconSvg('tool-highlight') + '<span id="cma-lbl-hl">' + esc(tr('hlLabel')) + '</span></button>' +
          '<div class="cma-swatch-group" role="group" aria-label="Highlighter colors">' + hlSwatchesHtml + '</div>' +
          '<span class="cma-tb-sep" aria-hidden="true"></span>' +
          '<button type="button" class="cma-tool-btn pb-anim-pop" id="cma-btn-rule" aria-label="Rule" title="Rule">' + iconSvg('tool-ruler') + '<span id="cma-lbl-rule">' + esc(tr('ruleLabel')) + '</span></button>' +
          '<button type="button" class="cma-tool-btn pb-vbtn" id="cma-btn-hide" aria-label="Hide" title="Hide (B)">' + iconSvg('privacy-curtain') + '<span id="cma-lbl-hide">' + esc(tr('hideLabel')) + '</span></button>' +
        '</div>' +
        '<div class="cma-toolbar-right">' +
          '<div class="cma-shortcuts-wrap">' +
            '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-vbtn" id="cma-btn-shortcuts" aria-label="Keyboard Shortcuts" aria-expanded="false" aria-controls="cma-shortcuts-popover" title="Keyboard Shortcuts" data-tip="Shortcuts">' + iconSvg('keyboard-shortcut') + '</button>' +
            '<div class="cma-shortcuts-popover hidden" id="cma-shortcuts-popover" role="dialog" aria-label="Keyboard Shortcuts">' +
              '<div class="cma-shortcuts-title">Keyboard Shortcuts</div>' +
              '<div class="cma-shortcuts-grid">' +
                '<span><kbd>V</kbd> Arrow</span><span><kbd>P</kbd> Pen</span>' +
                '<span><kbd>H</kbd> Highlight</span><span><kbd>E</kbd> Eraser</span>' +
                '<span><kbd>+</kbd> / <kbd>-</kbd> Zoom</span><span><kbd>0</kbd> Reset 100%</span>' +
                '<span><kbd>R</kbd> Exam Rules</span><span><kbd>B</kbd> Privacy Curtain</span>' +
                '<span><kbd>O</kbd> OMR Sheet</span><span><kbd>L</kbd> Lab Reference</span>' +
                '<span><kbd>Esc</kbd> Close Overlay</span><span></span>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-shake" id="cma-btn-clear-notes" aria-label="Clear Notes" title="Clear Notes" data-tip="Clear Notes">' + iconSvg('delete') + '</button>' +
          '<button type="button" class="cma-tool-btn cma-mobile-omr-btn pb-anim-pop pb-vbtn" id="cma-btn-mobile-omr" title="Open OMR Answer Sheet">' +
            iconSvg('omr-sheet') + '<span id="cma-lbl-mobile-omr">OMR 0/0</span>' +
          '</button>' +
          '<button type="button" class="cma-tool-btn cma-submit-btn pb-anim-launch" id="cma-btn-submit" title="Submit">' +
            iconSvg('submit-exam') + '<span id="cma-lbl-submit">' + esc(tr('submitLabel')) + '</span>' +
          '</button>' +
          '<button type="button" class="cma-tool-btn is-icon-only pb-icon-only-btn pb-anim-logout" id="cma-btn-exit" aria-label="Exit" title="Exit" data-tip="Exit">' + iconSvg('logout') + '</button>' +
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
          '<div class="hidden" id="cma-rules-container">' + getOfficialRulesHtml(st.lang) + '</div>' +
        '</div>' +

        '<div class="cma-split-resizer pb-vbtn" id="cma-split-resizer" role="separator" aria-orientation="vertical" aria-label="Resize exam paper and OMR sheet" title="Drag to resize split panes">' +
          iconSvg('split-grip') +
        '</div>' +
        '<div class="cma-omr-backdrop" id="cma-omr-backdrop"></div>' +
        '<aside class="cma-right-omr" id="cma-right-omr" aria-label="' + esc(tr('omrAria')) + '">' +
          '<div class="cma-omr-header">' +
            '<div class="cma-omr-title-row">' +
              '<span class="cma-omr-title" id="cma-omr-title">' + esc(tr('omrTitle')) + '</span>' +
              '<div style="display:inline-flex;align-items:center;gap:6px;">' +
                '<span class="cma-omr-progress-pill" id="cma-omr-progress-pill">0 / 0</span>' +
                '<button type="button" class="cma-omr-close-drawer-btn" id="cma-btn-omr-close-drawer">' + esc(tr('omrDrawerCloseBtn')) + '</button>' +
              '</div>' +
            '</div>' +
            '<div class="cma-omr-hint" id="cma-omr-hint">' + esc(tr('omrHint')) + '</div>' +
          '</div>' +
          '<div class="cma-omr-col-head" id="cma-omr-col-head"></div>' +
          '<div class="cma-omr-rows-scroll" id="cma-omr-rows"></div>' +
        '</aside>' +

        // Privacy Curtain (Hide / Show)
        '<div class="cma-privacy-curtain hidden" id="cma-privacy-curtain" role="dialog" aria-label="' + esc(tr('curtainAria')) + '">' +
          '<div style="max-width:460px;">' +
            '<div style="margin-bottom:12px;">' + iconSvg('eye-off') + '</div>' +
            '<h2 id="cma-curtain-title" style="margin:0 0 8px 0;font-size:1.35rem;">' + esc(tr('curtainTitle')) + '</h2>' +
            '<p id="cma-curtain-desc" style="margin:0 0 18px 0;color:#cbd5e1;font-size:0.92rem;line-height:1.6;">' + tr('curtainDesc') + '</p>' +
            '<button type="button" class="btn btn-primary pb-anim-blink" id="cma-btn-curtain-show">' + esc(tr('curtainBtn')) + '</button>' +
          '</div>' +
        '</div>' +
      '</div>' +

      // Persistent Mobile/Tablet Bottom Action Bar (<=1023px): ALWAYS visible, never clipped off-screen
      '<div class="cma-mobile-bottom-bar" id="cma-mobile-bottom-bar" role="region" aria-label="' + esc(tr('omrAria')) + '">' +
        '<button type="button" class="cma-bottom-omr-btn pb-vbtn" id="cma-btn-bottom-omr">' +
          iconSvg('omr-sheet') + '<span id="cma-lbl-bottom-omr">' + esc(tr('mobileBarOmrFmt', { a: 0, t: 0 })) + '</span>' +
        '</button>' +
        '<button type="button" class="cma-bottom-submit-btn" id="cma-btn-bottom-submit">' +
          iconSvg('submit-exam') + '<span id="cma-lbl-bottom-submit">' + esc(tr('submitLabel')) + '</span>' +
        '</button>' +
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

  function applyStaticLanguageToChrome() {
    var root = st.rootEl;
    if (!root) return;
    root.setAttribute('lang', st.lang);
    root.setAttribute('aria-label', tr('appAria'));

    var setTxt = function (id, val) {
      var el = document.getElementById(id);
      if (el) el.textContent = val;
    };
    var setBtnMeta = function (id, titleTxt, shortTip) {
      var el = document.getElementById(id);
      if (!el) return;
      if (titleTxt) {
        el.title = titleTxt;
        el.setAttribute('aria-label', titleTxt);
      }
      if (shortTip) el.setAttribute('data-tip', shortTip);
    };

    var topHdr = document.getElementById('cma-top-header');
    if (topHdr) topHdr.setAttribute('aria-label', tr('headerAria'));
    setTxt('cma-hdr-org-title', tr('orgTitle'));
    setTxt('cma-lbl-exam-id', tr('examIdLabel'));
    setTxt('cma-lbl-student-name', tr('fullNameLabel'));
    setTxt('cma-lbl-seat-no', tr('seatNoLabel'));
    setTxt('cma-lbl-now-clock', tr('nowClockLabel'));
    setTxt('cma-lbl-rem-clock', tr('remClockLabel'));

    var savePill = document.getElementById('cma-hdr-save-pill');
    if (savePill) savePill.title = tr('syncStatusTip');

    var tb = document.getElementById('cma-toolbar');
    if (tb) tb.setAttribute('aria-label', tr('toolbarAria'));
    setBtnMeta('cma-btn-zoom-in', tr('zoomInTip'), tr('zoomInTip'));
    setBtnMeta('cma-btn-zoom-out', tr('zoomOutTip'), tr('zoomOutTip'));
    setBtnMeta('cma-btn-zoom-fit', tr('zoomFitTip'), tr('zoomFitTip'));
    setBtnMeta('cma-btn-tool-arrow', tr('arrowTip'), tr('arrowShortTip'));
    setBtnMeta('cma-btn-tool-eraser', tr('eraserTip'), tr('eraserShortTip'));

    setTxt('cma-lbl-pen', tr('penLabel'));
    var penBtn = document.getElementById('cma-btn-tool-pen');
    if (penBtn) penBtn.title = tr('penTip');

    var sizeSel = document.getElementById('cma-select-pen-size');
    if (sizeSel) {
      sizeSel.setAttribute('aria-label', tr('penSizeAria'));
      var curVal = sizeSel.value || String(st.penSize || 3);
      for (var i = 0; i < sizeSel.options.length; i++) {
        var opt = sizeSel.options[i];
        opt.textContent = tr('sizePrefix') + opt.value;
      }
      sizeSel.value = curVal;
    }

    var colorByKey = {};
    COLORS.forEach(function (c) { colorByKey[c.key] = c; });
    var penSws = root.querySelectorAll('[data-cma-pen-color]');
    for (var ps = 0; ps < penSws.length; ps++) {
      var pc = colorByKey[penSws[ps].getAttribute('data-cma-color-key')] || COLORS[0];
      var pLbl = tr('penColorPrefix') + (pc[st.lang] || pc.en);
      penSws[ps].title = pLbl;
      penSws[ps].setAttribute('aria-label', pLbl);
    }
    var hlSws = root.querySelectorAll('[data-cma-hl-color]');
    for (var hs = 0; hs < hlSws.length; hs++) {
      var hc = colorByKey[hlSws[hs].getAttribute('data-cma-color-key')] || COLORS[0];
      var hLbl = tr('hlColorPrefix') + (hc[st.lang] || hc.en);
      hlSws[hs].title = hLbl;
      hlSws[hs].setAttribute('aria-label', hLbl);
    }

    setTxt('cma-lbl-hl', tr('hlLabel'));
    var hlBtn = document.getElementById('cma-btn-tool-hl');
    if (hlBtn) hlBtn.title = tr('hlTip');

    setTxt('cma-lbl-rule', tr('ruleLabel'));
    var ruleBtn = document.getElementById('cma-btn-rule');
    if (ruleBtn) ruleBtn.title = tr('ruleTip');

    var hideBtn = document.getElementById('cma-btn-hide');
    if (hideBtn) hideBtn.title = tr('hideTip');
    setTxt('cma-lbl-hide', st.isPrivacyHidden ? tr('showLabel') : tr('hideLabel'));

    setBtnMeta('cma-btn-clear-notes', tr('clearNotesTip'), tr('clearNotesShort'));
    var mobOmr = document.getElementById('cma-btn-mobile-omr');
    if (mobOmr) mobOmr.title = tr('mobileOmrTip');

    setTxt('cma-lbl-submit', tr('submitLabel'));
    var subBtn = document.getElementById('cma-btn-submit');
    if (subBtn) subBtn.title = tr('submitTip');
    setBtnMeta('cma-btn-exit', tr('exitTip'), tr('exitShort'));

    var rulesBox = document.getElementById('cma-rules-container');
    if (rulesBox) rulesBox.innerHTML = getOfficialRulesHtml(st.lang);

    var omrAside = document.getElementById('cma-right-omr');
    if (omrAside) omrAside.setAttribute('aria-label', tr('omrAria'));
    setTxt('cma-omr-title', tr('omrTitle'));
    setTxt('cma-omr-hint', tr('omrHint'));
    setTxt('cma-btn-omr-close-drawer', tr('omrDrawerCloseBtn'));
    setTxt('cma-lbl-bottom-submit', tr('submitLabel'));

    var curtain = document.getElementById('cma-privacy-curtain');
    if (curtain) curtain.setAttribute('aria-label', tr('curtainAria'));
    setTxt('cma-curtain-title', tr('curtainTitle'));
    var cDesc = document.getElementById('cma-curtain-desc');
    if (cDesc) cDesc.innerHTML = tr('curtainDesc');
    setTxt('cma-btn-curtain-show', tr('curtainBtn'));
  }

  function syncSecurityPills() {
    var offEl = document.getElementById('cma-hdr-offscreen-pill');
    var copyEl = document.getElementById('cma-hdr-copy-pill');
    if (!offEl && !copyEl) return;

    var sec = (global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.getSecuritySnapshot === 'function')
      ? global.PBExamIntegrityGuard.getSecuritySnapshot()
      : null;

    if (offEl) {
      if (!sec || !sec.proctoringActive) {
        offEl.className = 'cma-sec-pill is-ok';
        offEl.textContent = tr('focusGuardReady');
      } else {
        var oc = Number(sec.offScreenCount) || 0;
        var om = Number(sec.maxOffScreenWarnings) || 3;
        offEl.className = 'cma-sec-pill ' + (oc >= om ? 'is-danger' : (oc > 0 ? 'is-warn' : 'is-ok'));
        offEl.textContent = tr('focusGuardFmt', { c: oc, m: om });
      }
    }

    if (copyEl) {
      if (!sec || !sec.copyPolicyEnabled) {
        copyEl.className = 'cma-sec-pill is-ok';
        copyEl.textContent = tr('copyGuardFree');
      } else {
        var wc = Number(sec.warningCount) || 0;
        var wm = Number(sec.maxCopyWarnings) || 5;
        copyEl.className = 'cma-sec-pill ' + (wc >= wm ? 'is-danger' : (wc > 0 ? 'is-warn' : 'is-ok'));
        copyEl.textContent = tr('copyGuardFmt', { c: wc, m: wm });
      }
    }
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
      cancelBtn.textContent = opts.cancelText || tr('dialogCancel');
      cancelBtn.addEventListener('click', function () {
        bd.classList.add('hidden');
      });
      acts.appendChild(cancelBtn);
    }

    var okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'btn ' + (opts.confirmClass || 'btn-primary') + ' btn-sm';
    okBtn.textContent = opts.confirmText || tr('dialogOk');
    okBtn.addEventListener('click', function () {
      if (opts.keepOpenOnConfirm) {
        okBtn.disabled = true;
        if (cancelBtn) cancelBtn.disabled = true;
        if (opts.confirmBusyText) okBtn.textContent = opts.confirmBusyText;
        var closeDlg = function () {
          bd.classList.add('hidden');
        };
        if (typeof opts.onConfirm === 'function') {
          Promise.resolve()
            .then(function () { return opts.onConfirm(closeDlg, okBtn, cancelBtn); })
            .catch(function () {})
            .then(closeDlg);
        } else {
          closeDlg();
        }
        return;
      }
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
    if (hideLbl) hideLbl.textContent = st.isPrivacyHidden ? tr('showLabel') : tr('hideLabel');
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
        '<path data-stroke-id="' + esc(s.id) + '" d="' + pointsToPathD(s.points) + '" fill="none" stroke="' + esc(s.color) + '" stroke-width="' + (Number(s.width) || 3) + '" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="' + opacity + '" style="' + blend + '"/>'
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

  function setMobileOmrDrawerOpen(openNow) {
    var omrAside = document.getElementById('cma-right-omr');
    var omrBackdrop = document.getElementById('cma-omr-backdrop');
    var botOmrBtn = document.getElementById('cma-btn-bottom-omr');
    var nextOpen = Boolean(openNow);
    if (omrAside) omrAside.classList.toggle('is-drawer-open', nextOpen);
    if (omrBackdrop) omrBackdrop.classList.toggle('is-open', nextOpen);
    if (botOmrBtn) botOmrBtn.classList.toggle('is-drawer-open', nextOpen);
    var botLbl = document.getElementById('cma-lbl-bottom-omr');
    if (botLbl && st.autosaveEngine) {
      var snapB = st.autosaveEngine.getSnapshot();
      var totB = (snapB && Array.isArray(snapB.items)) ? snapB.items.length : 0;
      var ansB = (snapB && snapB.answeredLocalCount) || 0;
      botLbl.textContent = nextOpen
        ? tr('mobileBarCloseOmr')
        : tr('mobileBarOmrFmt', { a: ansB, t: totB });
    }
  }

  function flashCmaJumpTarget(el) {
    if (!el) return;
    el.classList.remove('cma-q-flash');
    void el.offsetWidth;
    el.classList.add('cma-q-flash');
    setTimeout(function () {
      el.classList.remove('cma-q-flash');
    }, 1400);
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
    var parsedQ = Math.max(1, Math.floor(Number(qNum) || 0));
    if (!parsedQ) return;
    if (st.isRuleOpen) toggleRulePanel(false);
    if (typeof window !== 'undefined' && window.innerWidth <= 1023) {
      setMobileOmrDrawerOpen(false);
    }

    var target = document.getElementById('cma-item-row-' + parsedQ);
    if (target) {
      scrollLeftPaneToTarget(target, 'center');
      flashCmaJumpTarget(target);
      return;
    }

    if (st.paperSourceMode === 'pdf') {
      var leftPane = document.getElementById('cma-left-pane');
      var hit = st.pdfQuestionPageMap && st.pdfQuestionPageMap[parsedQ];
      var targetPageNo = 0;
      var targetYRatio = null;

      if (hit && hit.pageNo >= 1) {
        targetPageNo = hit.pageNo;
        if (typeof hit.yRatio === 'number' && isFinite(hit.yRatio)) {
          targetYRatio = Math.max(0, Math.min(0.95, hit.yRatio));
        }
      } else {
        var renderedWraps = document.querySelectorAll('#cma-pdf-pages-stage .cma-pdf-page-wrap');
        var numPages = st.pdfTotalPages || (renderedWraps ? renderedWraps.length : 0);
        if (numPages > 0) {
          var snapNow = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
          var totalItems = (snapNow && Array.isArray(snapNow.items) && snapNow.items.length > 0)
            ? snapNow.items.length
            : parsedQ;
          var startPage = Math.max(1, Math.min(numPages, Number(st.pdfQuestionStartPage) || 1));
          var usablePages = Math.max(1, numPages - startPage + 1);
          targetPageNo = Math.min(
            numPages,
            startPage + Math.floor(((parsedQ - 1) / Math.max(1, totalItems)) * usablePages)
          );
        }
      }

      if (targetPageNo >= 1) {
        var pageWrap = document.getElementById('cma-pdf-page-wrap-' + targetPageNo);
        if (!pageWrap) {
          var fallbackWraps = document.querySelectorAll('#cma-pdf-pages-stage .cma-pdf-page-wrap');
          if (fallbackWraps && fallbackWraps.length > 0) {
            pageWrap = fallbackWraps[Math.min(fallbackWraps.length - 1, Math.max(0, targetPageNo - 1))];
          }
        }
        if (pageWrap) {
          if (leftPane && targetYRatio !== null) {
            var canvasEl = pageWrap.querySelector('.cma-pdf-page-canvas') || pageWrap;
            var paneRect = leftPane.getBoundingClientRect();
            var canvasRect = canvasEl.getBoundingClientRect();
            var desiredTop =
              leftPane.scrollTop +
              (canvasRect.top - paneRect.top) +
              (canvasRect.height * targetYRatio) -
              28;
            leftPane.scrollTo({ top: Math.max(0, desiredTop), behavior: 'smooth' });
          } else {
            scrollLeftPaneToTarget(pageWrap, 'start');
          }
          flashCmaJumpTarget(pageWrap);
        }
      }
    }
  }

  function normalizeThaiDigits(str) {
    return String(str || '').replace(/[\u0E50-\u0E59]/g, function (ch) {
      return String(ch.charCodeAt(0) - 0x0E50);
    });
  }

  async function indexPdfPageQuestionHeaders(page, viewport, pageNo, totalItems, tracker) {
    if (!page || typeof page.getTextContent !== 'function' || !viewport) return;
    var tc = await page.getTextContent();
    var rawItems = tc && Array.isArray(tc.items) ? tc.items : [];
    if (rawItems.length === 0) return;

    var vpW = Math.max(1, Number(viewport.width) || 1);
    var vpH = Math.max(1, Number(viewport.height) || 1);
    var lineTol = Math.max(4, vpH * 0.006);
    var fragments = [];

    for (var i = 0; i < rawItems.length; i++) {
      var it = rawItems[i];
      if (!it || typeof it.str !== 'string') continue;
      var txt = it.str.replace(/\s+/g, ' ');
      if (!txt.trim()) continue;
      var trMat = Array.isArray(it.transform) && it.transform.length >= 6 ? it.transform : [1, 0, 0, 1, 0, 0];
      var vx = 0;
      var vy = 0;
      if (typeof viewport.convertToViewportPoint === 'function') {
        var pt = viewport.convertToViewportPoint(trMat[4], trMat[5]);
        vx = Number(pt && pt[0]) || 0;
        vy = Number(pt && pt[1]) || 0;
      } else {
        var vb = Array.isArray(viewport.viewBox) && viewport.viewBox.length >= 4 ? viewport.viewBox : [0, 0, vpW, vpH];
        var sc = Number(viewport.scale) || 1;
        vx = (trMat[4] - vb[0]) * sc;
        vy = vpH - ((trMat[5] - vb[1]) * sc);
      }
      fragments.push({ str: txt, x: vx, y: vy });
    }

    if (fragments.length === 0) return;

    // Group fragments into visual lines (top-to-bottom, left-to-right; split widely separated 2-column blocks)
    fragments.sort(function (a, b) {
      if (Math.abs(a.y - b.y) <= lineTol) return a.x - b.x;
      return a.y - b.y;
    });

    var lines = [];
    for (var f = 0; f < fragments.length; f++) {
      var fr = fragments[f];
      var placed = false;
      for (var l = lines.length - 1; l >= 0 && l >= lines.length - 4; l--) {
        var ln = lines[l];
        if (Math.abs(ln.y - fr.y) <= lineTol && (fr.x - ln.maxX) < vpW * 0.16) {
          ln.text += (ln.text.endsWith(' ') || fr.str.startsWith(' ') ? '' : ' ') + fr.str;
          ln.maxX = Math.max(ln.maxX, fr.x + 12);
          placed = true;
          break;
        }
      }
      if (!placed) {
        lines.push({ y: fr.y, minX: fr.x, maxX: fr.x + 12, text: fr.str });
      }
    }

    var fullPageText = lines.map(function (ln) { return ln.text; }).join(' ');
    var hasExplicitOnPage = /(?:ข้อที่|ข้อ\s*[:.]?\s*[0-9\u0E50-\u0E59]|(?:Item|Question)\s*[:.#]?\s*[0-9\u0E50-\u0E59])/i.test(fullPageText);
    var looksLikeCoverOrInstructions =
      pageNo === 1 &&
      !hasExplicitOnPage &&
      /(คำชี้แจง|คำสั่ง|ระเบียบการสอบ|ห้ามเปิดข้อสอบ|ห้ามเปิดแบบทดสอบ|General\s+Directions|Instructions\s+for\s+Examinees|Exam\s+Instructions)/i.test(fullPageText);

    var maxQ = totalItems > 0 ? totalItems : 300;
    var explicitRe = /^(?:ข้อที่|ข้อ)\s*[:.]?\s*0*(\d{1,3})(?=\s|[.:)\-]|$)|^(?:Item|Question|Q)\s*[:.#]?\s*0*(\d{1,3})(?=\s|[.:)\-]|$)/i;
    var bareRe = /^0*(\d{1,3})\s*[.)]\s+\S/;

    // Determine leftmost bare-number margin on this page so indented choice rows (1. 2. 3. 4.) are ignored
    var minBareLeftX = Infinity;
    for (var b = 0; b < lines.length; b++) {
      var normCheck = normalizeThaiDigits(lines[b].text).trim();
      if (bareRe.test(normCheck)) {
        var xRat = lines[b].minX / vpW;
        if (xRat <= 0.24 && lines[b].minX < minBareLeftX) {
          minBareLeftX = lines[b].minX;
        }
      }
    }

    for (var k = 0; k < lines.length; k++) {
      var lineObj = lines[k];
      var normText = normalizeThaiDigits(lineObj.text).trim();
      if (!normText) continue;

      var qMatchNum = 0;
      var confidence = 0;
      var mExp = normText.match(explicitRe);
      if (mExp) {
        qMatchNum = parseInt(mExp[1] || mExp[2], 10);
        confidence = 2;
      } else if (!looksLikeCoverOrInstructions) {
        var mBare = normText.match(bareRe);
        if (mBare) {
          var candNum = parseInt(mBare[1], 10);
          var xRatio = lineObj.minX / vpW;
          var nearLeftCol = isFinite(minBareLeftX)
            ? (lineObj.minX - minBareLeftX) <= Math.max(18, vpW * 0.028)
            : xRatio <= 0.22;
          var nearSecondCol = xRatio >= 0.47 && xRatio <= 0.58;
          if ((nearLeftCol || nearSecondCol) && (tracker.highestQ < 3 || candNum >= tracker.highestQ - 2)) {
            qMatchNum = candNum;
            confidence = 1;
          }
        }
      }

      if (!qMatchNum || qMatchNum < 1 || qMatchNum > maxQ) continue;

      var existing = st.pdfQuestionPageMap[qMatchNum];
      if (!existing || confidence > existing.confidence) {
        var yRatio = Math.max(0, Math.min(0.95, (lineObj.y - 10) / vpH));
        st.pdfQuestionPageMap[qMatchNum] = {
          pageNo: pageNo,
          yRatio: yRatio,
          confidence: confidence
        };
        if (qMatchNum > tracker.highestQ) {
          tracker.highestQ = qMatchNum;
        }
      }
    }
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

  function cleanExamSubjectTitle(rawTitle, isPreview) {
    var base = String(rawTitle || '').replace(/\s*\(Admin Preview\)\s*$/i, '').trim() || tr('defaultSubject');
    return isPreview ? (base + tr('adminPreviewSuffix')) : base;
  }

  var pdfJsLoadPromise = null;
  function ensurePdfJsLoaded() {
    if (global.pdfjsLib && typeof global.pdfjsLib.getDocument === 'function') {
      return Promise.resolve(global.pdfjsLib);
    }
    if (pdfJsLoadPromise) return pdfJsLoadPromise;
    pdfJsLoadPromise = new Promise(function (resolve, reject) {
      var scr = document.createElement('script');
      scr.src = 'js/vendor/pdf.min.js';
      scr.async = true;
      scr.onload = function () {
        if (global.pdfjsLib) {
          global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'js/vendor/pdf.worker.min.js';
          resolve(global.pdfjsLib);
        } else {
          pdfJsLoadPromise = null;
          reject(new Error('pdfjsLib did not initialize.'));
        }
      };
      scr.onerror = function () {
        pdfJsLoadPromise = null;
        reject(new Error('Failed to load js/vendor/pdf.min.js'));
      };
      document.head.appendChild(scr);
    });
    return pdfJsLoadPromise;
  }

  function extractPaperPdfFileIdFromExam(examObj) {
    if (!examObj) return '';
    var pcfg = examObj.pdfConfig && typeof examObj.pdfConfig === 'object' ? examObj.pdfConfig : {};
    if (pcfg.paperPdfFileId && /^fil_[a-z0-9_-]{4,64}$/i.test(String(pcfg.paperPdfFileId).trim())) {
      return String(pcfg.paperPdfFileId).trim();
    }
    var rawStr = '';
    try {
      rawStr = JSON.stringify(examObj.instructionsRichText || examObj.descriptionRichText || '');
    } catch (_e) {}
    var m = rawStr.match(/\[\[PB_EXAM_PAPER_PDF:(fil_[a-zA-Z0-9_-]+)(?:\|[^\]]*)?\]\]/);
    return m && m[1] ? m[1] : '';
  }

  function bindPaperLabJumpButtons(host) {
    var jumpLabBtn = document.getElementById('cma-btn-jump-lab');
    if (jumpLabBtn) {
      jumpLabBtn.addEventListener('click', function () {
        if (st.isRuleOpen) toggleRulePanel(false);
        var leftPane = document.getElementById('cma-left-pane');
        if (leftPane) st.preLabScrollTop = leftPane.scrollTop || 0;
        var labEl = document.getElementById('cma-lab-reference-anchor') || (host && host.querySelector('#cma-lab-reference'));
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
  }

  function resolveSessionTokenSafe() {
    if (global.PBSupabaseBackend && typeof global.PBSupabaseBackend.getActiveSessionToken === 'function') {
      var bt = String(global.PBSupabaseBackend.getActiveSessionToken() || '').trim();
      if (bt) return bt;
    }
    try {
      if (global.sessionStorage) {
        var stTok = global.sessionStorage.getItem('pb_portal_session_token_v1');
        if (stTok) return String(stTok).trim();
      }
    } catch (_e1) {}
    try {
      if (global.localStorage) {
        var lsTok = global.localStorage.getItem('pb_portal_session_token_v1');
        if (lsTok) return String(lsTok).trim();
      }
    } catch (_e2) {}
    return '';
  }

  async function fetchPdfBookletEntryWithFallback(fileId, courseId) {
    var objMgr = (global.PB_PORTAL_APP && global.PB_PORTAL_APP.objectUrlManager) || global.PBObjectUrlManager || null;
    var firstErr = null;
    if (objMgr && typeof objMgr.fetchAndCreateObjectUrl === 'function') {
      try {
        var entry = await objMgr.fetchAndCreateObjectUrl(fileId, courseId, { skipRevokeCheck: true });
        if (entry && (entry.blob instanceof Blob || entry.objectUrl)) {
          return entry;
        }
      } catch (eObj) {
        firstErr = eObj;
      }
    }
    // Direct authenticated Drive API v3 fallback if objectUrlManager missed or was unavailable
    if (global.PB_API && typeof global.PB_API.dispatchDirect === 'function' && global.PB_DRIVE && typeof global.PB_DRIVE.downloadDriveFileBlobAuthorized === 'function') {
      var tok = resolveSessionTokenSafe();
      var env = await global.PB_API.dispatchDirect({
        action: 'file.getContent',
        payload: { fileId: fileId, courseId: courseId || '' },
        sessionToken: tok
      });
      var d = (env && env.data) || env || {};
      if (d && d.driveFileId) {
        var dl = await global.PB_DRIVE.downloadDriveFileBlobAuthorized(d.driveFileId);
        if (dl && dl.blob) {
          var blobUrl = (global.URL && typeof global.URL.createObjectURL === 'function')
            ? global.URL.createObjectURL(dl.blob)
            : '';
          return {
            blob: dl.blob,
            objectUrl: blobUrl,
            driveFileId: d.driveFileId,
            mimeType: dl.mimeType || 'application/pdf',
            originalFilename: d.originalFilename || 'ExamBooklet.pdf'
          };
        }
      }
    }
    throw firstErr || new Error(tr('pdfLoadError'));
  }

  async function renderUploadedPdfBookletIntoHost(host, headerHtml, labAppendixHtml, snap) {
    var myToken = ++st.pdfRenderToken;
    st.pdfQuestionPageMap = {};
    st.pdfTotalPages = 0;
    var totalItemsCount = (snap && Array.isArray(snap.items)) ? snap.items.length : 0;
    var pdfIndexTracker = { highestQ: 0 };
    var courseId = (snap && snap.attempt && snap.attempt.courseId) || (snap && snap.exam && snap.exam.courseId) || '';
    host.innerHTML =
      headerHtml +
      '<div class="cma-pdf-booklet-bar" id="cma-pdf-booklet-status-bar">' +
        '<span id="cma-pdf-booklet-status" style="font-weight:700;color:#0f766e;">' + esc(tr('pdfLoading')) + '</span>' +
        '<button type="button" class="cma-pdf-page-pill hidden" id="cma-btn-retry-pdf">' + esc(tr('pdfRetryBtn')) + '</button>' +
      '</div>' +
      '<div id="cma-pdf-pages-stage"></div>' +
      labAppendixHtml;

    bindPaperLabJumpButtons(host);
    var retryBtn = document.getElementById('cma-btn-retry-pdf');
    if (retryBtn) {
      retryBtn.addEventListener('click', function () {
        renderUploadedPdfBookletIntoHost(host, headerHtml, labAppendixHtml, snap);
      });
    }

    var entry = null;
    try {
      entry = await fetchPdfBookletEntryWithFallback(st.paperPdfFileId, courseId);
    } catch (errFetch) {
      if (myToken !== st.pdfRenderToken) return;
      var stElErr = document.getElementById('cma-pdf-booklet-status');
      if (stElErr) {
        stElErr.style.color = '#b91c1c';
        stElErr.textContent = (errFetch && errFetch.message) || tr('pdfLoadError');
      }
      if (retryBtn) retryBtn.classList.remove('hidden');
      return;
    }

    if (myToken !== st.pdfRenderToken || !entry || (!entry.blob && !entry.objectUrl)) return;

    try {
      var pdfjsLib = await ensurePdfJsLoaded();
      var arrayBuf = null;
      if (entry.blob && typeof entry.blob.arrayBuffer === 'function') {
        arrayBuf = await entry.blob.arrayBuffer();
      } else {
        var resp = await fetch(entry.objectUrl);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        arrayBuf = await resp.arrayBuffer();
      }
      var pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(arrayBuf) }).promise;
      if (myToken !== st.pdfRenderToken) return;

      var numPages = pdfDoc.numPages || 1;
      st.pdfTotalPages = numPages;
      var statusBar = document.getElementById('cma-pdf-booklet-status-bar');
      var pagesStage = document.getElementById('cma-pdf-pages-stage');
      if (!pagesStage) return;

      // Dynamic HiDPI/Retina canvas scale for sharp text & biology diagrams while staying safely within iPad GPU memory
      var isTouchLike = Boolean(
        (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1) ||
        (typeof window !== 'undefined' && window.innerWidth <= 1180)
      );
      var dpr = Math.min(2.5, Math.max(1, Number(window.devicePixelRatio) || 1));
      var renderScale;
      if (isTouchLike) {
        renderScale = numPages <= 25
          ? Math.min(2.35, Math.max(2.1, dpr * 1.15))
          : 1.9;
      } else {
        renderScale = Math.min(2.6, Math.max(2.25, dpr * 1.45));
      }

      var startPage = Math.max(1, Math.min(numPages, Number(st.pdfQuestionStartPage) || 1));
      for (var pageNo = 1; pageNo <= numPages; pageNo++) {
        if (myToken !== st.pdfRenderToken) return;
        var page = await pdfDoc.getPage(pageNo);
        var viewport = page.getViewport({ scale: renderScale });
        var wrap = document.createElement('div');
        wrap.className = 'cma-pdf-page-wrap';
        wrap.id = 'cma-pdf-page-wrap-' + pageNo;
        wrap.setAttribute('data-pdf-page', String(pageNo));

        var canvas = document.createElement('canvas');
        canvas.className = 'cma-pdf-page-canvas';
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        wrap.appendChild(canvas);
        pagesStage.appendChild(wrap);

        var ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
        }
        await page.render({ canvasContext: ctx, viewport: viewport }).promise;
        if (pageNo >= startPage) {
          try {
            await indexPdfPageQuestionHeaders(page, viewport, pageNo, totalItemsCount, pdfIndexTracker);
          } catch (_ePdfTextIdx) {}
        }
        applyZoom(st.zoom);
      }
      if (statusBar) statusBar.classList.add('hidden');
      renderAllStrokes();
    } catch (_pdfErr) {
      if (myToken !== st.pdfRenderToken) return;
      var pagesStageFb = document.getElementById('cma-pdf-pages-stage');
      var statusElFb = document.getElementById('cma-pdf-booklet-status');
      if (statusElFb) statusElFb.textContent = tr('pdfLoadError');
      if (retryBtn) retryBtn.classList.remove('hidden');
      if (pagesStageFb && entry && entry.objectUrl) {
        pagesStageFb.innerHTML =
          '<iframe src="' + esc(entry.objectUrl) + '#toolbar=0&navpanes=0" title="Exam Booklet PDF" style="width:100%;height:980px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;"></iframe>';
        setTimeout(function () { applyZoom(st.zoom); }, 80);
      }
    }
  }

  function renderPaperQuestions() {
    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    var host = document.getElementById('cma-paper-content');
    var sheet = document.getElementById('cma-paper-sheet');
    if (!snap || !host || !sheet) return;

    sheet.className = 'cma-paper-sheet is-tpl-' + (st.paperTemplate || 'cma');
    var items = Array.isArray(snap.items) ? snap.items : [];
    var rawExamTitle = String((snap.exam && snap.exam.title) || '').replace(/\s*\(Admin Preview\)\s*$/i, '').trim() || tr('defaultSubject');

    var headerHtml =
      '<div class="cma-paper-doc-title">' + esc(rawExamTitle) + ' (' + esc(tr('itemsCountFmt', { n: items.length })) + ')</div>' +
      (st.includeLabTable
        ? '<div class="cma-paper-lab-link-row">' + esc(tr('labJumpLead')) + '<button type="button" class="cma-paper-lab-link" id="cma-btn-jump-lab">' + esc(tr('labJumpBtn')) + '</button>' + esc(tr('labJumpTrail')) + '</div>'
        : '');

    var labAppendixHtml = '';
    if (st.includeLabTable && global.PBExamPdfExport && typeof global.PBExamPdfExport.buildCmaLabReferenceInnerHtml === 'function') {
      labAppendixHtml =
        '<div id="cma-lab-reference-anchor" class="cma-lab-appendix-section">' +
          '<div class="cma-lab-back-bar">' +
            '<strong>' + esc(tr('labBackTitle')) + '</strong>' +
            '<button type="button" class="btn btn-outline btn-sm cma-lab-back-btn pb-anim-float-up" id="cma-btn-back-from-lab">' + esc(tr('labBackBtn')) + '</button>' +
          '</div>' +
          global.PBExamPdfExport.buildCmaLabReferenceInnerHtml(st.lang) +
        '</div>';
    }

    // Uploaded PDF Booklet Mode: render actual PDF pages directly on the annotatable paper canvas!
    if (st.paperSourceMode === 'pdf' && st.paperPdfFileId) {
      renderUploadedPdfBookletIntoHost(host, headerHtml, labAppendixHtml, snap);
      return;
    }

    var seenStim = {};
    var itemsHtml = items.map(function (it, idx) {
      var qNum = it.displayNumber || (idx + 1);
      var q = it.question || {};
      var stimBlock = '';
      if (q.stimulus && q.stimulus.stimulusId && !seenStim[q.stimulus.stimulusId]) {
        seenStim[q.stimulus.stimulusId] = true;
        var sHtml = renderRichHtmlSafe(q.stimulus.contentRichText);
        var sImg = q.stimulus.imageFileId && st.fileUrlMap[q.stimulus.imageFileId]
          ? '<img class="cma-item-img" draggable="false" src="' + esc(st.fileUrlMap[q.stimulus.imageFileId]) + '" alt="Stimulus" referrerpolicy="no-referrer"/>'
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
        return url ? '<img class="cma-item-img" draggable="false" src="' + esc(url) + '" alt="Diagram" referrerpolicy="no-referrer"/>' : '';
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
            ? '<div><img class="cma-item-img" draggable="false" style="max-height:140px;margin:4px 0;" src="' + esc(st.fileUrlMap[o.imageFileId]) + '" alt="" referrerpolicy="no-referrer"/></div>'
            : '';
          return (
            '<li class="cma-item-choice-li">' +
              '<span class="cma-item-choice-key">' + esc(getChoicePrefix(oIdx)) + '</span>' +
              '<div style="flex:1;min-width:0;">' + optBody + oImg + '</div>' +
            '</li>'
          );
        }).join('') + '</ol>';
      } else if (qType === 'COMPLEX_MULTIPLE_CHOICE' && opts.length > 0) {
        var locCmx = (snap.localResponsesByItemId && snap.localResponsesByItemId[it.attemptItemId]) || {};
        var decMapCmx = (locCmx.responsePayload && locCmx.responsePayload.statementDecisions && typeof locCmx.responsePayload.statementDecisions === 'object')
          ? locCmx.responsePayload.statementDecisions
          : {};
        var blockedCmx = isIntegrityBlockedNow();
        var subRowsPaperHtml = opts.map(function (o, oIdx) {
          var stmtBody = (global.PBExamPdfExport && typeof global.PBExamPdfExport.renderRichDocToHtml === 'function')
            ? (global.PBExamPdfExport.renderRichDocToHtml(o.contentRichText, st.fileUrlMap, true) || esc(o.plainText || o.text || ''))
            : esc(o.plainText || o.text || '');
          var oImgCmx = o.imageFileId && st.fileUrlMap[o.imageFileId]
            ? '<div><img class="cma-item-img" draggable="false" style="max-height:160px;margin:4px 0;" src="' + esc(st.fileUrlMap[o.imageFileId]) + '" alt="" referrerpolicy="no-referrer"/></div>'
            : '';
          var curChoice = decMapCmx[o.optionId] || '';
          var isYesSel = curChoice === 'YES';
          var isNoSel = curChoice === 'NO';
          var subLabel = qNum + '.' + (oIdx + 1);
          return (
            '<tr>' +
              '<td class="cma-complex-paper-num">' + (oIdx + 1) + '.</td>' +
              '<td class="cma-complex-paper-stmt">' + stmtBody + oImgCmx + '</td>' +
              '<td class="cma-complex-paper-ans-cell">' +
                '<button type="button" class="cma-complex-paper-pill is-yes' + (isYesSel ? ' is-selected' : '') + '"' + (blockedCmx ? ' disabled' : '') + ' data-paper-complex-item-id="' + esc(it.attemptItemId) + '" data-paper-stmt-id="' + esc(o.optionId) + '" data-paper-stmt-val="YES" aria-pressed="' + (isYesSel ? 'true' : 'false') + '" title="' + esc(subLabel + ' : ' + tr('yesShort')) + '">' + esc(tr('yesShort')) + '</button>' +
                '<button type="button" class="cma-complex-paper-pill is-no' + (isNoSel ? ' is-selected' : '') + '"' + (blockedCmx ? ' disabled' : '') + ' data-paper-complex-item-id="' + esc(it.attemptItemId) + '" data-paper-stmt-id="' + esc(o.optionId) + '" data-paper-stmt-val="NO" aria-pressed="' + (isNoSel ? 'true' : 'false') + '" title="' + esc(subLabel + ' : ' + tr('noShort')) + '">' + esc(tr('noShort')) + '</button>' +
              '</td>' +
            '</tr>'
          );
        }).join('');
        choicesHtml =
          '<div class="cma-complex-paper-wrap">' +
            '<div class="cma-complex-paper-hint">' + esc(tr('complexPaperPrompt')) + '</div>' +
            '<table class="cma-complex-paper-table">' +
              '<thead><tr>' +
                '<th style="width:36px;">#</th>' +
                '<th>' + esc(tr('complexHeaderStmt')) + '</th>' +
                '<th style="width:168px;text-align:center;">' + esc(tr('complexYesCol')) + ' &nbsp;|&nbsp; ' + esc(tr('complexNoCol')) + '</th>' +
              '</tr></thead>' +
              '<tbody>' + subRowsPaperHtml + '</tbody>' +
            '</table>' +
          '</div>';
      } else if (qType === 'NUMERIC_RESPONSE' || qType === 'SHORT_ANSWER' || qType === 'WRITTEN_RESPONSE') {
        var locR = (snap.localResponsesByItemId && snap.localResponsesByItemId[it.attemptItemId]) || {};
        var curVal = (locR.responsePayload && (locR.responsePayload.numericText || locR.responsePayload.textResponse)) || '';
        choicesHtml =
          '<div style="margin-top:8px;">' +
            '<input type="text" class="form-input cma-inline-text-ans" data-attempt-item-id="' + esc(it.attemptItemId) + '" data-q-type="' + esc(qType) + '" value="' + esc(curVal) + '" placeholder="' + esc(tr('inlinePlaceholder')) + '" style="max-width:340px;" />' +
          '</div>';
      }

      var itemLabel = st.paperTemplate === 'cma'
        ? (tr('itemPrefix') + String(qNum).padStart(3, '0'))
        : (qNum + '.');

      return (
        stimBlock +
        '<article class="cma-item-block" id="cma-item-row-' + qNum + '" data-q-num="' + qNum + '" data-attempt-item-id="' + esc(it.attemptItemId || '') + '" data-question-id="' + esc(it.questionId || '') + '">' +
          '<div class="cma-item-grid">' +
            '<div class="cma-item-num-col">' + esc(itemLabel) + '</div>' +
            '<div class="cma-item-stem-col">' + stemHtml + imgsHtml + choicesHtml + '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    host.innerHTML = headerHtml + itemsHtml + labAppendixHtml;

    bindPaperLabJumpButtons(host);

    var textInps = host.querySelectorAll('.cma-inline-text-ans');
    for (var ti = 0; ti < textInps.length; ti++) {
      (function (inp) {
        inp.addEventListener('input', function () {
          if (isIntegrityBlockedNow()) return;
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
    if (maxCols < 5) maxCols = 5;
    st.maxChoices = maxCols;
    rightAside.style.setProperty('--cma-omr-cols', String(maxCols));

    var colNumsHtml = '<span>' + esc(tr('omrColItem')) + '</span>';
    for (var c = 1; c <= maxCols; c++) {
      colNumsHtml += '<span>' + c + '</span>';
    }
    headEl.innerHTML = colNumsHtml;

    var blocked = isIntegrityBlockedNow();
    var answeredCount = 0;

    // Optional Question 0 (Exam Booklet Set Code — Bubble 1 or 2, non-scored metadata)
    var q0RowHtml = '';
    if (st.enableSetCodeQ0) {
      var q0Choices = Array.isArray(st.setCodeChoices) && st.setCodeChoices.length >= 2 ? st.setCodeChoices : ['1', '2'];
      var q0Bubbles = q0Choices.map(function (chVal) {
        var chStr = String(chVal);
        var isSelQ0 = st.setCodeQ0 === chStr;
        return (
          '<button type="button" class="cma-omr-bubble cma-omr-q0-bubble' + (isSelQ0 ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') +
          ' data-omr-q0-val="' + esc(chStr) + '" aria-pressed="' + (isSelQ0 ? 'true' : 'false') + '" title="' + esc(tr('q0RowLabel') + ' ' + chStr) + '">' +
            esc(chStr) +
          '</button>'
        );
      }).join('');
      q0RowHtml =
        '<div class="cma-omr-q0-row' + (st.setCodeQ0 ? ' is-filled' : ' is-missing') + '" id="cma-omr-q0-row">' +
          '<div class="cma-omr-q0-head">' +
            '<span class="cma-omr-q0-badge">' + esc(tr('q0RowLabel')) + '</span>' +
            '<span class="cma-omr-q0-hint">' + esc(tr('q0Hint')) + '</span>' +
          '</div>' +
          '<div class="cma-omr-q0-bubbles">' + q0Bubbles + '</div>' +
        '</div>';
    }

    rowsEl.innerHTML = q0RowHtml + items.map(function (it, idx) {
      var qNum = it.displayNumber || (idx + 1);
      var q = it.question || {};
      var qType = String(q.questionType || 'SINGLE_CHOICE').toUpperCase();
      var opts = Array.isArray(q.options) ? q.options : [];
      var loc = (snap.localResponsesByItemId && snap.localResponsesByItemId[it.attemptItemId]) || {};
      var resp = loc.responsePayload || {};

      // A-Level Complex Multiple-Choice (Questions 36-40: Bubble 1 = Yes, 2 = No per statement)
      if (qType === 'COMPLEX_MULTIPLE_CHOICE' && opts.length > 0) {
        var decMap = (resp.statementDecisions && typeof resp.statementDecisions === 'object') ? resp.statementDecisions : {};
        var allDecided = opts.every(function (so) {
          return decMap[so.optionId] === 'YES' || decMap[so.optionId] === 'NO';
        });
        var anyDecided = opts.some(function (so) {
          return decMap[so.optionId] === 'YES' || decMap[so.optionId] === 'NO';
        });
        if (allDecided || loc.isAnsweredLocal) answeredCount += 1;

        var subRowsHtml = opts.map(function (so, sIdx) {
          var curDec = decMap[so.optionId] || '';
          var isYes = curDec === 'YES';
          var isNo = curDec === 'NO';
          var subNumLbl = qNum + '.' + (sIdx + 1);
          return (
            '<div class="cma-omr-complex-subrow">' +
              '<span class="cma-omr-complex-sublbl">' + esc(subNumLbl) + '</span>' +
              '<div class="cma-omr-bubble-cell">' +
                '<button type="button" class="cma-omr-bubble' + (isYes ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-complex-item-id="' + esc(it.attemptItemId) + '" data-omr-stmt-id="' + esc(so.optionId) + '" data-omr-stmt-val="YES" title="' + esc(subNumLbl + ' : ' + tr('yesShort')) + '" aria-pressed="' + (isYes ? 'true' : 'false') + '">1</button>' +
              '</div>' +
              '<div class="cma-omr-bubble-cell">' +
                '<button type="button" class="cma-omr-bubble' + (isNo ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-complex-item-id="' + esc(it.attemptItemId) + '" data-omr-stmt-id="' + esc(so.optionId) + '" data-omr-stmt-val="NO" title="' + esc(subNumLbl + ' : ' + tr('noShort')) + '" aria-pressed="' + (isNo ? 'true' : 'false') + '">2</button>' +
              '</div>' +
            '</div>'
          );
        }).join('');

        return (
          '<div class="cma-omr-complex-group">' +
            '<div class="cma-omr-complex-head">' +
              '<button type="button" class="cma-omr-qbtn' + ((allDecided || anyDecided) ? ' is-answered' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-jump-q="' + qNum + '" title="' + esc(tr('omrJumpTipFmt', { n: qNum })) + '">' + esc(tr('omrRowFmt', { n: qNum })) + '</button>' +
              '<span>' + esc(tr('complexHint')) + '</span>' +
            '</div>' +
            subRowsHtml +
          '</div>'
        );
      }

      // True / False item (clean True / False OMR pills)
      if (qType === 'TRUE_FALSE' && opts.length >= 2) {
        var tfSelId = resp.selectedOptionId || '';
        var tfAns = Boolean(loc.isAnsweredLocal || tfSelId);
        if (tfAns) answeredCount += 1;
        var tfHtml = opts.slice(0, 2).map(function (tfOpt, tfIdx) {
          var isSelTf = tfSelId && tfOpt.optionId === tfSelId;
          var tfLbl = tfIdx === 0 ? 'True' : 'False';
          return (
            '<button type="button" class="cma-omr-bubble is-tf' + (isSelTf ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-item-id="' + esc(it.attemptItemId) + '" data-omr-opt-id="' + esc(tfOpt.optionId) + '" aria-pressed="' + (isSelTf ? 'true' : 'false') + '">' + tfLbl + '</button>'
          );
        }).join('');
        return (
          '<div class="cma-omr-tf-row">' +
            '<button type="button" class="cma-omr-qbtn' + (tfAns ? ' is-answered' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-jump-q="' + qNum + '" title="' + esc(tr('omrJumpTipFmt', { n: qNum })) + '">' + esc(tr('omrRowFmt', { n: qNum })) + '</button>' +
            '<div class="cma-omr-tf-pills">' + tfHtml + '</div>' +
          '</div>'
        );
      }

      // Numeric Response / Short Answer / Written Response (inline OMR input for PDF Booklet Mode)
      if (qType === 'NUMERIC_RESPONSE' || qType === 'SHORT_ANSWER' || qType === 'WRITTEN_RESPONSE') {
        var curTextVal = qType === 'NUMERIC_RESPONSE'
          ? String(resp.numericText !== undefined && resp.numericText !== null ? resp.numericText : '')
          : String(resp.textResponse !== undefined && resp.textResponse !== null ? resp.textResponse : '');
        var hasTextAns = Boolean(curTextVal.trim() || loc.isAnsweredLocal);
        if (hasTextAns) answeredCount += 1;
        var dataAttr = qType === 'NUMERIC_RESPONSE' ? 'data-omr-numeric-item-id' : 'data-omr-text-item-id';
        var placeholderTxt = qType === 'NUMERIC_RESPONSE' ? 'Numeric value...' : 'Short answer...';
        return (
          '<div class="cma-omr-input-row">' +
            '<button type="button" class="cma-omr-qbtn' + (hasTextAns ? ' is-answered' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-jump-q="' + qNum + '" title="' + esc(tr('omrJumpTipFmt', { n: qNum })) + '">' + esc(tr('omrRowFmt', { n: qNum })) + '</button>' +
            '<input type="text"' + (qType === 'NUMERIC_RESPONSE' ? ' inputmode="decimal"' : '') + ' class="cma-omr-text-input" ' + dataAttr + '="' + esc(it.attemptItemId) + '" value="' + esc(curTextVal) + '" placeholder="' + esc(placeholderTxt) + '"' + (blocked ? ' disabled' : '') + ' aria-label="Answer for item ' + qNum + '" />' +
          '</div>'
        );
      }

      // Multiple-Select item (multi-toggle bubbles 1..N)
      if (qType === 'MULTIPLE_SELECT' && opts.length > 0) {
        var multiIds = Array.isArray(resp.selectedOptionIds) ? resp.selectedOptionIds.map(String) : [];
        var multiAns = Boolean(loc.isAnsweredLocal || multiIds.length > 0);
        if (multiAns) answeredCount += 1;
        var multiBubbles = '';
        for (var mb = 0; mb < maxCols; mb++) {
          var mOpt = opts[mb];
          if (mOpt) {
            var isMSel = multiIds.indexOf(String(mOpt.optionId)) !== -1;
            multiBubbles +=
              '<div class="cma-omr-bubble-cell">' +
                '<button type="button" class="cma-omr-bubble' + (isMSel ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-multi-item-id="' + esc(it.attemptItemId) + '" data-omr-opt-id="' + esc(mOpt.optionId) + '" aria-label="' + esc(tr('omrBubbleAriaFmt', { q: qNum, c: mb + 1 })) + ' (Multi)" aria-pressed="' + (isMSel ? 'true' : 'false') + '">' + (mb + 1) + '</button>' +
              '</div>';
          } else {
            multiBubbles += '<div class="cma-omr-bubble-cell"><span style="color:#cbd5e1;font-size:10px;">-</span></div>';
          }
        }
        return (
          '<div class="cma-omr-row">' +
            '<button type="button" class="cma-omr-qbtn' + (multiAns ? ' is-answered' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-jump-q="' + qNum + '" title="' + esc(tr('omrJumpTipFmt', { n: qNum })) + '">' + esc(tr('omrRowFmt', { n: qNum })) + '<span class="cma-omr-multi-tag">M</span></button>' +
            multiBubbles +
          '</div>'
        );
      }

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
              '<button type="button" class="cma-omr-bubble' + (isSel ? ' is-selected' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-item-id="' + esc(it.attemptItemId) + '" data-omr-opt-id="' + esc(opt.optionId) + '" aria-label="' + esc(tr('omrBubbleAriaFmt', { q: qNum, c: b + 1 })) + '" aria-pressed="' + (isSel ? 'true' : 'false') + '">' + (b + 1) + '</button>' +
            '</div>';
        } else {
          bubbles += '<div class="cma-omr-bubble-cell"><span style="color:#cbd5e1;font-size:10px;">-</span></div>';
        }
      }

      return (
        '<div class="cma-omr-row">' +
          '<button type="button" class="cma-omr-qbtn' + (isAns ? ' is-answered' : '') + '"' + (blocked ? ' disabled' : '') + ' data-omr-jump-q="' + qNum + '" title="' + esc(tr('omrJumpTipFmt', { n: qNum })) + '">' + esc(tr('omrRowFmt', { n: qNum })) + '</button>' +
          bubbles +
        '</div>'
      );
    }).join('');

    var progPill = document.getElementById('cma-omr-progress-pill');
    if (progPill) progPill.textContent = answeredCount + ' / ' + items.length;
    var mobLbl = document.getElementById('cma-lbl-mobile-omr');
    if (mobLbl) mobLbl.textContent = tr('mobileOmrFmt', { a: answeredCount, t: items.length });
    var botOmrLbl = document.getElementById('cma-lbl-bottom-omr');
    if (botOmrLbl) {
      var omrDrawerEl = document.getElementById('cma-right-omr');
      var isDrawerOpenNow = Boolean(omrDrawerEl && omrDrawerEl.classList.contains('is-drawer-open'));
      botOmrLbl.textContent = isDrawerOpenNow
        ? tr('mobileBarCloseOmr')
        : tr('mobileBarOmrFmt', { a: answeredCount, t: items.length });
    }

    // Keep inline Complex Multiple-Choice 1=Yes / 2=No pills on the exam paper in sync with OMR bubbles
    var paperHost = document.getElementById('cma-paper-content');
    if (paperHost) {
      var paperPills = paperHost.querySelectorAll('[data-paper-complex-item-id]');
      for (var pi = 0; pi < paperPills.length; pi++) {
        var pp = paperPills[pi];
        var pItemId = pp.getAttribute('data-paper-complex-item-id');
        var pStmtId = pp.getAttribute('data-paper-stmt-id');
        var pVal = pp.getAttribute('data-paper-stmt-val');
        var pLoc = (snap.localResponsesByItemId && snap.localResponsesByItemId[pItemId]) || {};
        var pDec = (pLoc.responsePayload && pLoc.responsePayload.statementDecisions) || {};
        var pSel = pDec[pStmtId] === pVal;
        pp.classList.toggle('is-selected', pSel);
        pp.setAttribute('aria-pressed', pSel ? 'true' : 'false');
        pp.disabled = Boolean(blocked);
      }
    }
  }

  function checkTimeWarnings(remSec) {
    if (remSec === null || remSec === undefined || !isFinite(remSec) || remSec <= 0) return;
    var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
    if (!snap || !snap.attempt) return;
    var totalDurSec = (Number(snap.exam && snap.exam.durationMinutes) || 90) * 60;
    var attemptId = snap.attempt.attemptId || 'preview';

    var thresholds = [
      { min: 45, sec: 45 * 60, label: tr('warn45') },
      { min: 15, sec: 15 * 60, label: tr('warn15') },
      { min: 2, sec: 2 * 60, label: tr('warn2') }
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
            title: tr('warnToastTitle'),
            desc: th.label,
            duration: 6500
          });
        }
        openCmaDialog({
          title: tr('warnDialogTitle'),
          message: th.label,
          cancelText: false,
          confirmText: tr('warnConfirm')
        });
      }
    });
  }

  function syncHeaderAndClocks() {
    var nowEl = document.getElementById('cma-hdr-now-clock');
    if (nowEl) nowEl.textContent = formatBangkokNowHms();

    syncSecurityPills();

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
        stxt.textContent = tr('saveSaving');
      } else if (snap.saveState === 'SAVE_FAILED' || snap.saveState === 'LEASE_CONFLICT') {
        dot.classList.add('is-error');
        stxt.textContent = tr('saveLocal');
      } else {
        stxt.textContent = snap.attempt._isAdminPreview ? tr('savePreview') : tr('saveSaved');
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

    // Anti-Fraud Proctoring: bind copy, cut, contextmenu & dragstart directly to PBExamIntegrityGuard
    root.addEventListener('copy', function (ev) {
      if (global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.handleWorkspaceClipboardEvent === 'function') {
        global.PBExamIntegrityGuard.handleWorkspaceClipboardEvent(ev);
      }
    });
    root.addEventListener('cut', function (ev) {
      if (global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.handleWorkspaceClipboardEvent === 'function') {
        global.PBExamIntegrityGuard.handleWorkspaceClipboardEvent(ev);
      }
    });
    root.addEventListener('contextmenu', function (ev) {
      if (global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.onWorkspaceContextMenu === 'function') {
        global.PBExamIntegrityGuard.onWorkspaceContextMenu(ev);
      }
    });
    root.addEventListener('dragstart', function (ev) {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    });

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
      if (e.target.id === 'cma-btn-return-to-paper' || (e.target.closest && e.target.closest('#cma-btn-return-to-paper'))) {
        toggleRulePanel(false);
        return;
      }
      var paperCmxBtn = e.target.closest ? e.target.closest('[data-paper-complex-item-id]') : null;
      if (paperCmxBtn && st.autosaveEngine && !isIntegrityBlockedNow()) {
        var cItemId = paperCmxBtn.getAttribute('data-paper-complex-item-id');
        var cStmtId = paperCmxBtn.getAttribute('data-paper-stmt-id');
        var cStmtVal = paperCmxBtn.getAttribute('data-paper-stmt-val');
        if (cItemId && cStmtId && (cStmtVal === 'YES' || cStmtVal === 'NO')) {
          var snapPaperCmx = st.autosaveEngine.getSnapshot();
          var locPaperCmx = (snapPaperCmx && snapPaperCmx.localResponsesByItemId && snapPaperCmx.localResponsesByItemId[cItemId]) || {};
          var prevPaperDec = (locPaperCmx.responsePayload && locPaperCmx.responsePayload.statementDecisions) || {};
          var nextPaperDec = Object.assign({}, prevPaperDec);
          nextPaperDec[cStmtId] = cStmtVal;
          st.autosaveEngine.queueResponseChange(cItemId, { statementDecisions: nextPaperDec }, false);
          renderOmrSheet();
          syncHeaderAndClocks();
        }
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

    // Keyboard Shortcuts Popover Toggle
    var shortcutsBtn = document.getElementById('cma-btn-shortcuts');
    var shortcutsPop = document.getElementById('cma-shortcuts-popover');
    function setShortcutsPopoverOpen(openNow) {
      if (!shortcutsPop) return;
      var next = Boolean(openNow);
      shortcutsPop.classList.toggle('hidden', !next);
      if (shortcutsBtn) {
        shortcutsBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
        shortcutsBtn.classList.toggle('is-active', next);
      }
    }
    if (shortcutsBtn && shortcutsPop) {
      shortcutsBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        setShortcutsPopoverOpen(shortcutsPop.classList.contains('hidden'));
      });
      document.addEventListener('click', function (ev) {
        if (!st.isOpen || shortcutsPop.classList.contains('hidden')) return;
        if (ev.target && (shortcutsPop.contains(ev.target) || shortcutsBtn.contains(ev.target))) return;
        setShortcutsPopoverOpen(false);
      });
    }

    // Proctoring-Safe Keyboard Shortcuts for CMA CBT Studio
    document.addEventListener('keydown', function (ev) {
      if (!st.isOpen || isIntegrityBlockedNow()) return;
      if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var dialogBd = document.getElementById('cma-dialog-backdrop');
      if (dialogBd && !dialogBd.classList.contains('hidden')) return;
      var ae = document.activeElement;
      if (ae) {
        var tag = String(ae.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || ae.isContentEditable) return;
      }
      var key = String(ev.key || '');
      var lower = key.toLowerCase();

      // When Privacy Curtain is active, only Escape or B may reveal the screen
      if (st.isPrivacyHidden) {
        if (key === 'Escape' || lower === 'b') {
          ev.preventDefault();
          st.isPrivacyHidden = false;
          syncToolButtonsUi();
        }
        return;
      }

      if (key === 'Escape') {
        if (shortcutsPop && !shortcutsPop.classList.contains('hidden')) {
          ev.preventDefault();
          setShortcutsPopoverOpen(false);
          return;
        }
        if (st.isRuleOpen) {
          ev.preventDefault();
          toggleRulePanel(false);
          return;
        }
        var asideEsc = document.getElementById('cma-right-omr');
        if (asideEsc && asideEsc.classList.contains('is-drawer-open')) {
          ev.preventDefault();
          setMobileOmrDrawerOpen(false);
          return;
        }
        return;
      }

      if (lower === 'v') {
        ev.preventDefault();
        st.tool = 'arrow';
        if (st.isRuleOpen) toggleRulePanel(false);
        syncToolButtonsUi();
      } else if (lower === 'p') {
        ev.preventDefault();
        st.tool = 'pen';
        if (st.isRuleOpen) toggleRulePanel(false);
        syncToolButtonsUi();
      } else if (lower === 'h') {
        ev.preventDefault();
        st.tool = 'highlight';
        if (st.isRuleOpen) toggleRulePanel(false);
        syncToolButtonsUi();
      } else if (lower === 'e') {
        ev.preventDefault();
        st.tool = 'eraser';
        if (st.isRuleOpen) toggleRulePanel(false);
        syncToolButtonsUi();
      } else if (key === '+' || key === '=') {
        ev.preventDefault();
        applyZoom(st.zoom + 0.1);
      } else if (key === '-') {
        ev.preventDefault();
        applyZoom(st.zoom - 0.1);
      } else if (key === '0') {
        ev.preventDefault();
        applyZoom(1);
      } else if (lower === 'r') {
        ev.preventDefault();
        toggleRulePanel();
      } else if (lower === 'b') {
        ev.preventDefault();
        togglePrivacy();
      } else if (lower === 'o') {
        ev.preventDefault();
        var asideToggle = document.getElementById('cma-right-omr');
        if (asideToggle) {
          setMobileOmrDrawerOpen(!asideToggle.classList.contains('is-drawer-open'));
        }
      } else if (lower === 'l') {
        var labBtn = document.getElementById('cma-btn-jump-lab');
        if (labBtn && labBtn.offsetParent !== null) {
          ev.preventDefault();
          labBtn.click();
        }
      }
    });

    document.getElementById('cma-btn-clear-notes').addEventListener('click', function () {
      if (st.strokes.length === 0) {
        if (global.PBNotify) global.PBNotify.toast({ type: 'info', title: tr('noNotesTitle'), desc: tr('noNotesDesc') });
        return;
      }
      openCmaDialog({
        title: tr('clearTitle'),
        message: tr('clearDesc'),
        cancelText: tr('dialogCancel'),
        confirmText: tr('clearConfirm'),
        confirmClass: 'btn-danger',
        onConfirm: function () {
          st.strokes = [];
          renderAllStrokes();
        }
      });
    });

    // Mobile OMR Drawer & Persistent Mobile Bottom Bar
    var mobOmrBtn = document.getElementById('cma-btn-mobile-omr');
    var botOmrBtn = document.getElementById('cma-btn-bottom-omr');
    var botSubmitBtn = document.getElementById('cma-btn-bottom-submit');
    var omrCloseDrawerBtn = document.getElementById('cma-btn-omr-close-drawer');
    var omrAside = document.getElementById('cma-right-omr');
    var omrBackdrop = document.getElementById('cma-omr-backdrop');

    mobOmrBtn.addEventListener('click', function () {
      setMobileOmrDrawerOpen(!omrAside.classList.contains('is-drawer-open'));
    });
    if (botOmrBtn) {
      botOmrBtn.addEventListener('click', function () {
        setMobileOmrDrawerOpen(!omrAside.classList.contains('is-drawer-open'));
      });
    }
    if (omrCloseDrawerBtn) {
      omrCloseDrawerBtn.addEventListener('click', function () {
        setMobileOmrDrawerOpen(false);
      });
    }
    omrBackdrop.addEventListener('click', function () {
      setMobileOmrDrawerOpen(false);
    });
    if (botSubmitBtn) {
      botSubmitBtn.addEventListener('click', function () {
        var mainSub = document.getElementById('cma-btn-submit');
        if (mainSub) mainSub.click();
      });
    }

    // Automatically close mobile OMR drawer state when resizing back to Desktop split-screen (>= 1024px)
    window.addEventListener('resize', function () {
      if (window.innerWidth >= 1024 && omrAside && omrAside.classList.contains('is-drawer-open')) {
        setMobileOmrDrawerOpen(false);
      }
    });

    // Desktop Split-Screen Resizer Handle (drag to widen/narrow OMR pane between 240px and 440px)
    var splitResizer = document.getElementById('cma-split-resizer');
    if (splitResizer && omrAside) {
      splitResizer.addEventListener('pointerdown', function (ev) {
        if (window.innerWidth < 1024) return;
        ev.preventDefault();
        var startX = ev.clientX;
        var startW = omrAside.getBoundingClientRect().width || 278;
        splitResizer.classList.add('is-dragging');
        var onMove = function (mv) {
          var nextW = Math.max(240, Math.min(440, Math.round(startW - (mv.clientX - startX))));
          omrAside.style.width = nextW + 'px';
        };
        var onUp = function () {
          splitResizer.classList.remove('is-dragging');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    }

    // OMR Bubble Selection (Cannot unselect back to blank per CMA rule.pdf) & Instant Tap/Click Jump
    var rowsEl = document.getElementById('cma-omr-rows');
    rowsEl.addEventListener('click', function (e) {
      if (isIntegrityBlockedNow()) return;
      var jumpBtn = e.target && e.target.closest ? e.target.closest('[data-omr-jump-q]') : null;
      if (jumpBtn) {
        var jumpQNum = Number(jumpBtn.getAttribute('data-omr-jump-q'));
        if (jumpQNum >= 1) {
          st._lastOmrJumpQ = jumpQNum;
          st._lastOmrJumpAt = Date.now();
          setMobileOmrDrawerOpen(false);
          scrollToQuestionNumber(jumpQNum);
        }
        return;
      }
      var bubble = e.target.closest('.cma-omr-bubble');
      if (!bubble || !st.autosaveEngine) return;

      // Handle Question 0 (Exam Booklet Set Code — 1 or 2, non-scored)
      var q0Val = bubble.getAttribute('data-omr-q0-val');
      if (q0Val) {
        st.setCodeQ0 = String(q0Val);
        var snapQ0 = st.autosaveEngine.getSnapshot();
        var attIdQ0 = snapQ0 && snapQ0.attempt ? snapQ0.attempt.attemptId : '';
        if (attIdQ0) {
          try {
            if (global.localStorage) {
              global.localStorage.setItem('pb_cma_setcode_q0_' + attIdQ0, st.setCodeQ0);
            }
          } catch (_eLsQ0) {}
          if (snapQ0 && snapQ0.attempt && !snapQ0.attempt._isAdminPreview && global.PBClientCore && typeof global.PBClientCore.rpcCallEnvelope === 'function') {
            global.PBClientCore.rpcCallEnvelope(
              'exams.saveResponses',
              { attemptId: attIdQ0, setCodeQ0: st.setCodeQ0, items: [] },
              { suppressErrorBanner: true, allowConcurrent: true }
            ).catch(function () {});
          }
        }
        renderOmrSheet();
        return;
      }

      // Handle Complex Multiple-Choice (1=YES, 2=NO)
      var complexItemId = bubble.getAttribute('data-omr-complex-item-id');
      if (complexItemId) {
        var stmtId = bubble.getAttribute('data-omr-stmt-id');
        var stmtVal = bubble.getAttribute('data-omr-stmt-val');
        if (!stmtId || (stmtVal !== 'YES' && stmtVal !== 'NO')) return;
        if (bubble.classList.contains('is-selected')) return;
        var snapComplex = st.autosaveEngine.getSnapshot();
        var curLoc = (snapComplex && snapComplex.localResponsesByItemId && snapComplex.localResponsesByItemId[complexItemId]) || {};
        var prevDec = (curLoc.responsePayload && curLoc.responsePayload.statementDecisions) || {};
        var nextDec = Object.assign({}, prevDec);
        nextDec[stmtId] = stmtVal;
        st.autosaveEngine.queueResponseChange(complexItemId, { statementDecisions: nextDec }, false);
        renderOmrSheet();
        syncHeaderAndClocks();
        return;
      }

      // Handle Multiple-Select toggle bubbles
      var multiItemId = bubble.getAttribute('data-omr-multi-item-id');
      if (multiItemId) {
        var mOptId = bubble.getAttribute('data-omr-opt-id');
        if (!mOptId) return;
        var snapMulti = st.autosaveEngine.getSnapshot();
        var mLoc = (snapMulti && snapMulti.localResponsesByItemId && snapMulti.localResponsesByItemId[multiItemId]) || {};
        var prevIds = Array.isArray(mLoc.responsePayload && mLoc.responsePayload.selectedOptionIds)
          ? mLoc.responsePayload.selectedOptionIds.map(String)
          : [];
        var existsAt = prevIds.indexOf(String(mOptId));
        var nextIds = prevIds.slice();
        if (existsAt !== -1) nextIds.splice(existsAt, 1);
        else nextIds.push(String(mOptId));
        st.autosaveEngine.queueResponseChange(multiItemId, { selectedOptionIds: nextIds }, false);
        renderOmrSheet();
        syncHeaderAndClocks();
        return;
      }

      var attemptItemId = bubble.getAttribute('data-omr-item-id');
      var optId = bubble.getAttribute('data-omr-opt-id');
      if (!attemptItemId || !optId) return;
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
    });

    // Inline OMR Numeric & Short Answer text input (preserve focus without re-rendering rows)
    rowsEl.addEventListener('input', function (e) {
      if (isIntegrityBlockedNow() || !st.autosaveEngine) return;
      var inp = e.target && e.target.closest ? e.target.closest('.cma-omr-text-input') : null;
      if (!inp) return;
      var numItemId = inp.getAttribute('data-omr-numeric-item-id');
      var txtItemId = inp.getAttribute('data-omr-text-item-id');
      var targetId = numItemId || txtItemId;
      if (!targetId) return;
      var val = String(inp.value || '');
      var payload = numItemId ? { numericText: val } : { textResponse: val };
      st.autosaveEngine.queueResponseChange(targetId, payload, false);
      var rowEl = inp.closest('.cma-omr-input-row');
      var qBtn = rowEl ? rowEl.querySelector('.cma-omr-qbtn') : null;
      if (qBtn) qBtn.classList.toggle('is-answered', Boolean(val.trim()));
      syncHeaderAndClocks();
    });

    rowsEl.addEventListener('dblclick', function (e) {
      if (isIntegrityBlockedNow()) return;
      var qBtn = e.target && e.target.closest ? e.target.closest('[data-omr-jump-q]') : null;
      if (!qBtn) return;
      var qNum = Number(qBtn.getAttribute('data-omr-jump-q'));
      if (!(qNum >= 1)) return;
      if (st._lastOmrJumpQ === qNum && (Date.now() - (st._lastOmrJumpAt || 0)) < 450) return;
      st._lastOmrJumpQ = qNum;
      st._lastOmrJumpAt = Date.now();
      setMobileOmrDrawerOpen(false);
      scrollToQuestionNumber(qNum);
    });

    // SVG Pointer Drawing & Erasing
    var svg = document.getElementById('cma-annotation-svg');
    svg.addEventListener('pointerdown', function (e) {
      if (isIntegrityBlockedNow()) return;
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
      if (isIntegrityBlockedNow()) return;
      var pathEl = e.target.closest('path[data-stroke-id]');
      if (!pathEl) return;
      var sid = pathEl.getAttribute('data-stroke-id');
      st.strokes = st.strokes.filter(function (s) { return s.id !== sid; });
      renderAllStrokes();
    });

    // Submit Exam Confirmation
    document.getElementById('cma-btn-submit').addEventListener('click', function () {
      if (isIntegrityBlockedNow()) return;
      var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
      if (!snap || !snap.attempt) return;
      var total = snap.items.length;
      var answered = snap.answeredLocalCount || 0;
      var unanswered = Math.max(0, total - answered);

      var q0SummaryRow = st.enableSetCodeQ0
        ? '<div style="display:flex;justify-content:space-between;margin-top:6px;padding-top:6px;border-top:1px dashed #cbd5e1;"><span>' +
            esc(tr('q0SummaryLbl')) + '</span><strong style="color:' + (st.setCodeQ0 ? '#059669' : '#d97706') + ';">' +
            esc(st.setCodeQ0 ? (tr('q0SetPrefix') + st.setCodeQ0) : tr('q0NotBubbled')) +
          '</strong></div>'
        : '';
      var q0WarnHtml = (st.enableSetCodeQ0 && !st.setCodeQ0)
        ? '<p style="margin:0 0 8px 0;padding:8px 10px;border-radius:8px;background:#fef3c7;border:1px solid #f59e0b;color:#92400e;font-weight:700;font-size:0.84rem;">' + esc(tr('q0MissingWarn')) + '</p>'
        : '';

      var summaryHtml =
        '<div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 14px;margin-bottom:12px;">' +
          '<div style="display:flex;justify-content:space-between;margin-bottom:6px;"><span>' + esc(tr('subAnswered')) + '</span><strong style="color:#059669;">' + answered + ' / ' + total + ' ' + esc(tr('subUnit')) + '</strong></div>' +
          '<div style="display:flex;justify-content:space-between;"><span>' + esc(tr('subUnanswered')) + '</span><strong style="color:' + (unanswered > 0 ? '#dc2626' : '#475569') + ';">' + unanswered + ' ' + esc(tr('subUnit')) + '</strong></div>' +
          q0SummaryRow +
        '</div>' +
        q0WarnHtml +
        (unanswered > 0
          ? '<p style="margin:0;color:#b45309;font-weight:600;font-size:0.86rem;">' + esc(tr('subWarnFmt', { n: unanswered })) + '</p>'
          : '<p style="margin:0;color:#334155;font-size:0.88rem;">' + esc(tr('subAllDone')) + '</p>');

      openCmaDialog({
        title: tr('subTitle'),
        html: summaryHtml,
        cancelText: tr('subCancel'),
        confirmText: tr('subConfirm'),
        confirmClass: 'btn-primary',
        keepOpenOnConfirm: true,
        confirmBusyText: st.lang === 'th' ? 'กำลังส่งและตรวจคำตอบ...' : 'Submitting & Grading...',
        onConfirm: function () {
          return st.autosaveEngine.flushPendingSaves(false).catch(function () {}).then(function () {
            var attemptId = snap.attempt.attemptId;
            var isAdmPrev = Boolean(snap.attempt._isAdminPreview);
            if (typeof st.onSubmitExam === 'function') {
              return Promise.resolve(st.onSubmitExam(attemptId, isAdmPrev, snap))
                .catch(function () {})
                .then(function () { close(); });
            }
            close();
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
            title: tr('exitLockedTitle'),
            desc: tr('exitLockedDesc')
          });
        }
        return;
      }
      openCmaDialog({
        title: tr('exitTitle'),
        message: tr('exitDesc'),
        cancelText: tr('dialogCancel'),
        confirmText: tr('exitConfirm'),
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
    var examObj = (o.workspaceBundle && o.workspaceBundle.exam) || {};
    var examPdfCfg = examObj.pdfConfig || {};
    st.lang = normalizeLang((o.launchPrefs && o.launchPrefs.cmaLanguage) || examPdfCfg.cmaLanguage || 'en');
    st.paperTemplate = (o.launchPrefs && o.launchPrefs.paperTemplate) || examPdfCfg.template || 'cma';
    st.paperPdfFileId = (o.launchPrefs && o.launchPrefs.paperPdfFileId) || extractPaperPdfFileIdFromExam(examObj) || '';
    var rawSrcMode = (o.launchPrefs && o.launchPrefs.paperSourceMode) || examPdfCfg.paperSourceMode || '';
    st.paperSourceMode = (rawSrcMode === 'pdf' && st.paperPdfFileId) ? 'pdf' : 'questions';
    st.includeLabTable = o.launchPrefs
      ? (o.launchPrefs.includeLabTable !== false)
      : (examPdfCfg.cmaIncludeLab !== false);
    st.enableSetCodeQ0 = Boolean(
      (o.launchPrefs && o.launchPrefs.enableSetCodeQ0 !== undefined)
        ? o.launchPrefs.enableSetCodeQ0
        : examPdfCfg.enableSetCodeQ0
    );
    st.setCodeChoices = Array.isArray(examPdfCfg.setCodeChoices) && examPdfCfg.setCodeChoices.length >= 2
      ? examPdfCfg.setCodeChoices.map(String)
      : ['1', '2'];
    st.expectedSetCode = String(examPdfCfg.expectedSetCode || '').trim();
    st.setCodeQ0 = '';
    st.pdfQuestionPageMap = {};
    var rawPdfStart = Number(
      (o.launchPrefs && o.launchPrefs.pdfQuestionStartPage) ||
      examPdfCfg.pdfQuestionStartPage ||
      1
    );
    st.pdfQuestionStartPage = rawPdfStart >= 1 && rawPdfStart <= 99 ? Math.round(rawPdfStart) : 1;
    st.pdfTotalPages = 0;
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

    // Restore Question 0 (Exam Set Code) from server attempt or localStorage
    var restoredQ0 = String(snap.attempt.setCodeQ0 || '').trim();
    if (!restoredQ0 && snap.attempt.attemptId && global.localStorage) {
      try {
        restoredQ0 = String(global.localStorage.getItem('pb_cma_setcode_q0_' + snap.attempt.attemptId) || '').trim();
      } catch (_eGetQ0) {}
    }
    st.setCodeQ0 = restoredQ0;

    try {
      if (global.localStorage && snap.attempt.attemptId) {
        global.localStorage.setItem('pb_cma_mode_attempt_' + snap.attempt.attemptId, JSON.stringify({
          uiMode: 'cma',
          cmaLanguage: st.lang,
          paperTemplate: st.paperTemplate,
          paperSourceMode: st.paperSourceMode,
          paperPdfFileId: st.paperPdfFileId,
          includeLabTable: st.includeLabTable
        }));
      }
    } catch (_ePersist) {}

    var root = ensureRootDom();
    root.setAttribute('data-proctoring-active', 'true');
    applyStaticLanguageToChrome();

    // Inject Admin-Preview-Only Bug Screenshot button strictly when Admin Preview is active (never for Students)
    var existingBugBtn = document.getElementById('cma-btn-admin-capture-bug');
    if (existingBugBtn && existingBugBtn.parentNode) {
      existingBugBtn.parentNode.removeChild(existingBugBtn);
    }
    var isStrictAdminPreview = Boolean(
      snap.attempt &&
      snap.attempt._isAdminPreview === true &&
      String((st.sessionUser && st.sessionUser.role) || '').toUpperCase() === 'ADMIN'
    );
    if (isStrictAdminPreview) {
      if (global.PBAdminPreviewBugCapture && typeof global.PBAdminPreviewBugCapture.preloadForAdminPreview === 'function') {
        global.PBAdminPreviewBugCapture.preloadForAdminPreview();
      }
      var tbRight = root.querySelector('.cma-toolbar-right');
      if (tbRight) {
        var bugBtn = document.createElement('button');
        bugBtn.type = 'button';
        bugBtn.id = 'cma-btn-admin-capture-bug';
        bugBtn.className = 'cma-tool-btn pb-bugshot-trigger-btn pb-vbtn';
        bugBtn.title = 'Capture & Annotate Bug Screenshot (Admin Preview Only)';
        bugBtn.innerHTML = iconSvg('bug-capture') + '<span>Capture Bug</span>';
        bugBtn.addEventListener('click', function () {
          if (global.PBAdminPreviewBugCapture && typeof global.PBAdminPreviewBugCapture.capture === 'function') {
            global.PBAdminPreviewBugCapture.capture({
              targetEl: root,
              triggerBtn: bugBtn,
              examCode: (snap.exam && snap.exam.examCode) || 'EXAM',
              modeLabel: 'CMA CBT'
            });
          }
        });
        tbRight.insertBefore(bugBtn, tbRight.firstChild);
      }
    }

    // Populate Row 1 Examinee & Subject Metadata
    var subjEl = document.getElementById('cma-hdr-subject');
    var idEl = document.getElementById('cma-hdr-exam-id');
    var nameEl = document.getElementById('cma-hdr-student-name');
    var seatEl = document.getElementById('cma-hdr-seat-no');
    var codePrefix = (snap.exam && snap.exam.examCode) ? '[' + snap.exam.examCode + '] ' : '';
    if (subjEl) subjEl.textContent = codePrefix + cleanExamSubjectTitle(snap.exam && snap.exam.title, Boolean(snap.attempt._isAdminPreview));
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
    root.classList.remove('hidden', 'is-offscreen-blurred');
    document.body.style.overflow = 'hidden';
    st.isOpen = true;

    // Refresh anti-fraud watermark & security pills now that CMA CBT is visible
    if (global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.refreshActiveUi === 'function') {
      global.PBExamIntegrityGuard.refreshActiveUi();
    }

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

  function close(opts) {
    var skipDetach = Boolean(opts && opts.skipIntegrityDetach);
    st.isOpen = false;
    if (st.clockTimer) {
      clearInterval(st.clockTimer);
      st.clockTimer = null;
    }
    var bugBtnCleanup = document.getElementById('cma-btn-admin-capture-bug');
    if (bugBtnCleanup && bugBtnCleanup.parentNode) {
      bugBtnCleanup.parentNode.removeChild(bugBtnCleanup);
    }
    var bd = document.getElementById('cma-dialog-backdrop');
    if (bd) bd.classList.add('hidden');
    if (st.rootEl) {
      st.rootEl.classList.add('hidden');
      st.rootEl.classList.remove('is-offscreen-blurred');
      st.rootEl.removeAttribute('data-proctoring-active');
      st.rootEl.removeAttribute('data-integrity-blocked');
    }
    document.body.style.overflow = '';
    setGlobalChromeLockdown(false);
    if (!skipDetach && global.PBExamIntegrityGuard && typeof global.PBExamIntegrityGuard.detachFromWorkspace === 'function') {
      global.PBExamIntegrityGuard.detachFromWorkspace();
    }
  }

  global.CMAExamModule = {
    open: open,
    close: close,
    isOpen: function () { return st.isOpen; },
    getLanguage: function () { return st.lang; },
    setLanguage: function (nextLang) {
      st.lang = normalizeLang(nextLang);
      if (st.isOpen && st.rootEl) {
        applyStaticLanguageToChrome();
        var snap = st.autosaveEngine ? st.autosaveEngine.getSnapshot() : null;
        if (snap && snap.attempt) {
          var subjEl = document.getElementById('cma-hdr-subject');
          var codePrefix = (snap.exam && snap.exam.examCode) ? '[' + snap.exam.examCode + '] ' : '';
          if (subjEl) subjEl.textContent = codePrefix + cleanExamSubjectTitle(snap.exam && snap.exam.title, Boolean(snap.attempt._isAdminPreview));
        }
        renderPaperQuestions();
        renderOmrSheet();
        syncHeaderAndClocks();
      }
    },
    syncSecurityPills: syncSecurityPills,
    setControlsBlocked: function (blocked) {
      if (!st.rootEl) return;
      st.rootEl.setAttribute('data-integrity-blocked', blocked ? 'true' : 'false');
      var subBtn = document.getElementById('cma-btn-submit');
      if (subBtn) subBtn.disabled = Boolean(blocked);
      var inps = st.rootEl.querySelectorAll('.cma-inline-text-ans');
      for (var i = 0; i < inps.length; i++) inps[i].disabled = Boolean(blocked);
      if (st.isOpen) renderOmrSheet();
    },
    getSelectedSetCodeQ0: function (attemptId) {
      if (st.setCodeQ0) return st.setCodeQ0;
      if (attemptId && global.localStorage) {
        try {
          return String(global.localStorage.getItem('pb_cma_setcode_q0_' + attemptId) || '').trim();
        } catch (_eQ) {}
      }
      return '';
    },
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
  global.PBCmaExamModule = global.CMAExamModule;
})(typeof window !== 'undefined' ? window : this);
