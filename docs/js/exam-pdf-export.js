/**
 * exam-pdf-export.js — Template-Based Exam PDF Export Engine (A-Level & POSN)
 *
 * Features:
 * - Private Thai web font loader via Supabase Storage (`private-fonts`) + FontFace API
 *   (Angsana New for A-Level, TH SarabunPSK for POSN) with graceful fallback stack.
 * - Authentic paginated A4 sheets for Template 1 (`alevel`) & Template 2 (`posn`),
 *   measuring real question heights so Slot 4 auto-calculates exact rendered page counts
 *   and per-section page ranges.
 * - Full pb-richtext-v1 renderer (bold, italic, underline, sub, sup, lists, data tables,
 *   Google Drive images, stimuli, and all 7 question types including Complex MCQ).
 * - Inline Code 39 vector barcode + scannable QR Code SVG generator.
 * - Per-exam Slot 1-5 persistence to Supabase `exam_sets.pdf_config` JSONB.
 * - Isolated `@media print` A4 output awaiting `document.fonts.ready` + all images.
 */
(function (global) {
  'use strict';

  var FONT_BUCKET = 'private-fonts';
  var ASSET_BUCKET = 'exam-pdf-assets';
  var DEFAULT_LOGO_PATH = 'assets/logo.webp';
  var LEGACY_CMA_LOGO_RE = /(?:^|\/)cma-logo\.(?:png|webp)(?:\?.*)?$/i;

  function sanitizeLegacyLogoUrl(rawUrl) {
    var s = String(rawUrl || '').trim();
    if (!s || LEGACY_CMA_LOGO_RE.test(s)) return DEFAULT_LOGO_PATH;
    return s;
  }

  var PRIVATE_FONT_MANIFEST = {
    alevel: {
      family: 'Angsana New',
      displayLabel: 'Angsana New',
      fallbackStack: "'Angsana New', 'Cordia New', 'Sarabun', 'PB TH SarabunPSK', Tahoma, serif",
      files: [
        { path: 'AngsanaNew-Regular.woff2', weight: '400', style: 'normal' },
        { path: 'AngsanaNew-Bold.woff2', weight: '700', style: 'normal' },
        { path: 'AngsanaNew-Italic.woff2', weight: '400', style: 'italic' },
        { path: 'AngsanaNew-BoldItalic.woff2', weight: '700', style: 'italic' }
      ],
      bundledFiles: []
    },
    posn: {
      family: 'PB TH SarabunPSK',
      displayLabel: 'TH SarabunPSK',
      fallbackStack: "'PB TH SarabunPSK', 'THSarabunPSK', 'TH Sarabun New', 'Sarabun', 'Angsana New', Tahoma, sans-serif",
      files: [
        { path: 'THSarabunPSK-Regular.woff2', weight: '400', style: 'normal' },
        { path: 'THSarabunPSK-Bold.woff2', weight: '700', style: 'normal' },
        { path: 'THSarabunPSK-Italic.woff2', weight: '400', style: 'italic' },
        { path: 'THSarabunPSK-BoldItalic.woff2', weight: '700', style: 'italic' }
      ],
      bundledFiles: [
        { path: 'fonts/THSarabunPSK-Regular.ttf', weight: '400', style: 'normal', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-Bold.ttf', weight: '700', style: 'normal', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-Italic.ttf', weight: '400', style: 'italic', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-BoldItalic.ttf', weight: '700', style: 'italic', format: 'truetype' }
      ]
    },
    cma: {
      family: 'PB TH SarabunPSK',
      displayLabel: 'TH SarabunPSK (CMA Standard)',
      fallbackStack: "'PB TH SarabunPSK', 'THSarabunPSK', 'TH Sarabun New', 'Sarabun', sans-serif",
      files: [
        { path: 'THSarabunPSK-Regular.woff2', weight: '400', style: 'normal' },
        { path: 'THSarabunPSK-Bold.woff2', weight: '700', style: 'normal' },
        { path: 'THSarabunPSK-Italic.woff2', weight: '400', style: 'italic' },
        { path: 'THSarabunPSK-BoldItalic.woff2', weight: '700', style: 'italic' }
      ],
      bundledFiles: [
        { path: 'fonts/THSarabunPSK-Regular.ttf', weight: '400', style: 'normal', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-Bold.ttf', weight: '700', style: 'normal', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-Italic.ttf', weight: '400', style: 'italic', format: 'truetype' },
        { path: 'fonts/THSarabunPSK-BoldItalic.ttf', weight: '700', style: 'italic', format: 'truetype' }
      ]
    }
  };

  var fontLoadCache = Object.create(null);
  var availableFontFilesPromise = null;
  var signedAssetCache = Object.create(null);
  var driveImageUrlCache = Object.create(null);

  var state = {
    exam: null,
    config: null,
    schoolMeta: {},
    zoom: 'fit',
    lastPageCount: 0,
    lastContentPageCount: 0,
    lastPagesHtml: [],
    previewTimer: null,
    isPrinting: false,
    modalBound: false,
    onConfigSaved: null,
    studentReview: null
  };

  // ==================== UTILITIES ====================

  function getSb() {
    if (global.PBSupabaseBackend && typeof global.PBSupabaseBackend.getSupabase === 'function') {
      return global.PBSupabaseBackend.getSupabase();
    }
    return null;
  }

  var UNICODE_SUP_TO_ASCII = {
    '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4',
    '\u2075': '5', '\u2076': '6', '\u2077': '7', '\u2078': '8', '\u2079': '9',
    '\u207A': '+', '\u207B': '-', '\u207C': '=', '\u207D': '(', '\u207E': ')',
    '\u207F': 'n', '\u2071': 'i'
  };

  var UNICODE_SUB_TO_ASCII = {
    '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4',
    '\u2085': '5', '\u2086': '6', '\u2087': '7', '\u2088': '8', '\u2089': '9',
    '\u208A': '+', '\u208B': '-', '\u208C': '=', '\u208D': '(', '\u208E': ')',
    '\u2090': 'a', '\u2091': 'e', '\u2092': 'o', '\u2093': 'x', '\u2095': 'h',
    '\u2096': 'k', '\u2097': 'l', '\u2098': 'm', '\u2099': 'n', '\u209A': 'p',
    '\u209B': 's', '\u209C': 't'
  };

  var toArabicNumerals = global.PBUtils.toArabicNumerals;

  function flattenUnicodeSubSupToArabic(val) {
    var str = toArabicNumerals(val);
    if (!str) return '';
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (UNICODE_SUP_TO_ASCII[ch] !== undefined) out += UNICODE_SUP_TO_ASCII[ch];
      else if (UNICODE_SUB_TO_ASCII[ch] !== undefined) out += UNICODE_SUB_TO_ASCII[ch];
      else out += ch;
    }
    return out;
  }

  function escHtml(val) {
    var normalized = toArabicNumerals(val === undefined || val === null ? '' : val);
    if (global.PBUtils && typeof global.PBUtils.escapeHtml === 'function') {
      return global.PBUtils.escapeHtml(normalized);
    }
    return normalized
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escHtmlWithArabicSubSup(val) {
    var str = toArabicNumerals(val === undefined || val === null ? '' : val);
    if (!str) return '';
    var out = '';
    var mode = 'normal'; // 'normal' | 'sup' | 'sub'
    var buf = '';

    function flush() {
      if (!buf) return;
      var escaped = escHtml(buf);
      if (mode === 'sup') out += '<sup class="pb-pdf-sup">' + escaped + '</sup>';
      else if (mode === 'sub') out += '<sub class="pb-pdf-sub">' + escaped + '</sub>';
      else out += escaped;
      buf = '';
    }

    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      if (UNICODE_SUP_TO_ASCII[ch] !== undefined) {
        if (mode !== 'sup') { flush(); mode = 'sup'; }
        buf += UNICODE_SUP_TO_ASCII[ch];
      } else if (UNICODE_SUB_TO_ASCII[ch] !== undefined) {
        if (mode !== 'sub') { flush(); mode = 'sub'; }
        buf += UNICODE_SUB_TO_ASCII[ch];
      } else {
        if (mode !== 'normal') { flush(); mode = 'normal'; }
        buf += ch;
      }
    }
    flush();
    return out;
  }

  function fmtNum(n) {
    return global.PBUtils.fmtNum(n, { decimals: 2, trimZeros: true, fallback: '0' });
  }

  function computeExactTotalPointsBp(examDto) {
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    var sumBp = 0;
    var countedItems = 0;
    sections.forEach(function (sec) {
      var items = Array.isArray(sec && sec.items) ? sec.items : [];
      items.forEach(function (it) {
        if (!it) return;
        countedItems += 1;
        var bp = Number(it.pointsBp);
        if (isFinite(bp) && bp >= 0) sumBp += Math.round(bp);
      });
    });
    if (countedItems > 0 && sumBp > 0) return sumBp;
    var fallbackBp = Number(examDto && examDto.maxPointsBp);
    return isFinite(fallbackBp) && fallbackBp >= 0 ? Math.round(fallbackBp) : 0;
  }

  function formatExactBp(bp) {
    var intBp = Math.round(Number(bp) || 0);
    if (intBp % 100 === 0) return String(intBp / 100);
    return (intBp / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function getThaiBuddhistDateDefaults() {
    var months = [
      'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
      'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
    ];
    var shortMonths = [
      'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
      'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
    ];
    var days = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
    var d = new Date(Date.now() + 7 * 3600 * 1000);
    var beYear = d.getUTCFullYear() + 543;
    var shortYear = String(beYear).slice(-2);
    var dayName = days[d.getUTCDay()];
    var mIdx = d.getUTCMonth();
    var monthName = months[mIdx];
    var monthAbbr = shortMonths[mIdx] || 'พ.ย.';
    return {
      beYear: String(beYear),
      shortYear: shortYear,
      fullDateTh: 'วัน' + dayName + 'ที่ ' + d.getUTCDate() + ' ' + monthName + ' พ.ศ. ' + beYear,
      shortMonthYearTh: monthAbbr + ' ' + shortYear
    };
  }

  function buildCleanPdfFilename(examDto, cfg) {
    var tplPrefix = cfg && cfg.template === 'cma'
      ? 'CMA'
      : (cfg && cfg.template === 'posn' ? 'POSN' : 'A-Level');
    var codePart = String((cfg && cfg.subjectCode) || (examDto && examDto.examCode) || 'Exam').trim();
    var titlePart = String((examDto && examDto.title) || (cfg && cfg.subjectName) || 'Biology').trim();
    var modeSuffix = cfg && cfg.exportMode === 'answer_key'
      ? 'AnswerKey'
      : (cfg && cfg.exportMode === 'student_review' ? 'StudentReview' : '');
    var raw = [tplPrefix, codePart, titlePart, modeSuffix].filter(Boolean).join('_');
    var cleaned = raw
      .replace(/[\\/:*?"<>|\x00-\x1F]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 110);
    return cleaned || (tplPrefix + '_Exam');
  }

  function getDefaultAlevelCoverRules() {
    return [
      'ห้ามเปิดข้อสอบก่อนได้รับอนุญาตจากกรรมการคุมสอบ',
      'ให้เขียนชื่อ–สกุล เลขที่นั่งสอบ สถานที่สอบ และห้องสอบที่ปกข้อสอบ',
      'ใช้ดินสอดำ 2B ฝนวงกลมตัวเลือกในกระดาษคำตอบ ถ้าต้องการเปลี่ยนตัวเลือกใหม่ ต้องลบให้สะอาดจนหมดรอยดำ แล้วจึงฝนวงกลมตัวเลือกใหม่',
      'ห้ามใช้โทรศัพท์มือถือและอุปกรณ์อิเล็กทรอนิกส์ทุกชนิดระหว่างอยู่ในห้องสอบ',
      'ห้ามนำกระดาษคำตอบออกจากห้องสอบ',
      'ห้ามผู้เข้าสอบออกจากห้องสอบก่อนหมดเวลาสอบ หรือก่อนได้รับอนุญาตจากกรรมการคุมสอบ'
    ].join('\n');
  }

  function getDefaultAlevelInstructions() {
    return [
      'เขียนชื่อ – นามสกุล เลขที่นั่งสอบ สถานที่สอบและห้องสอบด้วยปากกา บนหน้าปกแบบทดสอบ',
      'ตรวจสอบ ชื่อ – นามสกุล เลขที่นั่งสอบ รหัสวิชาสอบ เลขประจำตัวประชาชน 13 หลัก บนกระดาษคำตอบว่าตรงกับตัวผู้เข้าสอบหรือไม่ กรณีที่ไม่ตรง ให้แจ้งผู้คุมสอบเพื่อขอแก้ไขบนกระดาษคำตอบ และใบลงนามเข้าสอบ',
      'ตรวจสอบ รหัสวิชาสอบ และเลขที่นั่งสอบบนกระดาษคำตอบว่าถูกต้องหรือไม่ กรณีที่ไม่ถูกต้อง ให้แจ้งผู้คุมสอบเพื่อขอกระดาษคำตอบสำรอง แล้วกรอกข้อมูลด้วยปากกา และระบายด้วยดินสอดำเบอร์ 2B ให้ตรงกับตัวเลขที่เขียน',
      'ใช้ดินสอดำเบอร์ 2B ระบายวงกลมตัวเลือกในกระดาษคำตอบให้เต็มวง (ห้ามระบายนอกวง) ถ้าต้องการเปลี่ยนตัวเลือกใหม่ ต้องลบให้สะอาดจนหมดรอยดำแล้วจึงระบายวงกลมตัวเลือกใหม่',
      'อ่านคำแนะนำวิธีการตอบแบบทดสอบให้เข้าใจ แล้วตอบแบบทดสอบด้วยตนเองโดยไม่เอื้อให้ผู้อื่นคัดลอกคำตอบได้',
      'สามารถใช้พื้นที่ว่างในแบบทดสอบเป็นกระดาษทดได้',
      'ห้าม ฉีก / ตัด / พับ แบบทดสอบในขณะอยู่ในห้องสอบ โดยเด็ดขาด',
      'รูปประกอบในข้อสอบ อาจไม่เป็นไปตามสัดส่วนจริง',
      'ไม่อนุญาตให้ผู้เข้าสอบออกจากห้องสอบ ก่อนหมดเวลาสอบ',
      'ผู้เข้าสอบต้องส่งกระดาษคำตอบให้กับผู้คุมสอบก่อนออกจากห้องสอบ และกระดาษคำตอบจะไม่ถูกตรวจ หากถูกนำออกจากห้องสอบโดยผู้ที่มิใช่ผู้คุมสอบ ทุกกรณี',
      'ไม่อนุญาตให้ผู้คุมสอบเปิดอ่านแบบทดสอบ หรือเก็บแบบทดสอบที่ถูกทิ้งไว้ไปเป็นของตนเองโดยเด็ดขาด'
    ].join('\n');
  }

  function getDefaultPosnRules() {
    return [
      'ใช้ปากกาเขียนชื่อ นามสกุล เลขประจำตัวสอบ สถานที่สอบ และใช้ดินสอ 2B ขึ้นไป ระบายลงในวงกลมให้ตรงกับเลขประจำตัวสอบ และรหัสชุดวิชาที่กรอกในกระดาษคำตอบ',
      'ข้อสอบส่วนที่เป็นแบบปรนัยชนิดเลือกตอบ 4 ตัวเลือก กรณีที่ตัวเลือกในข้อสอบกระดาษคำตอบไม่ตรงกันให้ถือตามข้อกำหนดข้างล่างนี้\n  ข้อ ก. = a = A = i = 1\n  ข้อ ข. = b = B = ii = 2\n  ข้อ ค. = c = C = iii = 3\n  ข้อ ง. = d = D = iv = 4',
      'วิธีตอบ ทำการระบายคำตอบข้อที่ถูกต้องที่สุด ลงในกระดาษคำตอบด้วยดินสอ 2B ขึ้นไป ให้นักเรียนพิจารณาเลือกคำตอบที่ถูกต้องที่สุดเพียงคำตอบเดียว ถ้าข้อใดตอบมากกว่า 1 ตัวเลือก ข้อนั้นถือเป็นโมฆะ',
      'ห้ามนำข้อสอบและกระดาษคำตอบออกจากห้องสอบ',
      'ห้ามเผยแพร่ก่อนได้รับอนุญาตจากผู้จัดทำข้อสอบ',
      'ห้ามใช้เครื่องคำนวณ',
      'ห้ามนักเรียนออกจากห้องสอบก่อนหมดเวลาสอบ หรือก่อนได้รับอนุญาตจากกรรมการคุมสอบ'
    ].join('\n');
  }

  function buildDefaultConfig(examDto, schoolMeta) {
    var ex = examDto || {};
    var sm = schoolMeta || {};
    var dt = getThaiBuddhistDateDefaults();
    var titleLower = String(ex.title || '').toLowerCase();
    var combinedHint = String(ex.title || '') + ' ' + String(ex.examCode || '');
    var isCmaHint = /ศรว|cma\b|nle\b|easyexam|medical\s*licens/i.test(combinedHint);
    var isPosnHint = !isCmaHint && /สอวน|posn|ค่าย\s*1|olympiad/i.test(combinedHint);
    var schoolName = sm.schoolName || 'Pattanabhumi Biology';
    var saved = ex.pdfConfig && typeof ex.pdfConfig === 'object' ? ex.pdfConfig : {};
    var baseUrl = '';
    try {
      baseUrl = global.location ? (global.location.origin + global.location.pathname) : 'https://hexionx.github.io/ppb-web/';
    } catch (_e) {
      baseUrl = 'https://hexionx.github.io/ppb-web/';
    }
    var defaultAuthor = 'พี่ภูมิ ภูวเดช เขื่อนแก้ว';
    var durationMin = Number(ex.durationMinutes) > 0 ? Number(ex.durationMinutes) : 90;

    var defaults = {
      template: isCmaHint ? 'cma' : (isPosnHint ? 'posn' : 'alevel'),
      exportMode: 'clean',
      cmaIncludeLab: true,
      cmaCoverHeader: isCmaHint,
      cmaOmrSheet: true,
      omrLayout: 'alevel',
      // Slot 1: Brand / Logo / Watermark
      logoUrl: DEFAULT_LOGO_PATH,
      bannerOrgName: isCmaHint ? 'ศูนย์ประเมินและรับรองความรู้ความสามารถตามมาตรฐานวิชาชีพเวชกรรมของแพทยสภา (ศรว.)' : schoolName,
      bannerMainTitle: isPosnHint ? 'ข้อสอบวิชาชีววิทยา' : 'Pre-Admission Biology',
      bannerBadgeTop: 'TCAS',
      bannerBadgeNum: dt.shortYear,
      bannerRoundText: 'A-Level  |  รอบสอบ ' + dt.shortMonthYearTh,
      posnEmblemShape: 'auto',
      watermarkEnabled: true,
      watermarkUrl: '',
      watermarkText: schoolName,
      watermarkOpacity: 10,
      // Slot 2: Subject & Code
      subjectName: 'ชีววิทยา',
      subjectCode: isPosnHint ? (ex.examCode || '0000005') : '66',
      examDateText: dt.fullDateTh,
      examTimeText: durationMin === 90 ? 'เวลา\u00A008.30\u00A0–\u00A010.00\u00A0น.' : ('เวลาสอบ\u00A0' + durationMin + '\u00A0นาที'),
      choiceStyle: 'AUTO',
      includeQuestionZero: !isPosnHint,
      // Slot 3: Author / Program Subtitle
      authorText: defaultAuthor,
      posnObjectiveBox: 'แบบทดสอบจำลองเตรียมความพร้อมค่าย 1 (Pre-POSN) ปีการศึกษา ' + dt.beYear,
      // Slot 4: Structure & Rules
      setNumber: '1',
      durationMinutesOverride: '',
      alevelCoverRules: getDefaultAlevelCoverRules(),
      alevelInstructions: getDefaultAlevelInstructions(),
      posnRules: getDefaultPosnRules(),
      copyrightNotice: 'ข้อสอบชุดนี้ ผู้เข้าสอบสามารถนำกลับบ้านไปทบทวนได้ หลังหมดเวลาสอบ\nห้ามทำสำเนา, ถ่ายเอกสาร, ถ่ายภาพ เพื่อแจกจ่ายหรือจำหน่าย',
      // Slot 5: A-Level Footer Bar
      barcodeValue: String(ex.examCode || '66').replace(/[^A-Z0-9\-]/gi, '').slice(0, 14) || '66',
      releaseScheduleText: 'ตรวจสอบคะแนนและเฉลยละเอียด\nได้ที่ระบบ Pattanabhumi Biology Portal\nหรือสแกน QR Code ด้านข้าง',
      qrUrl: baseUrl,
      socialHandle: baseUrl,
      socialCaption: 'สอบถาม / อัปเดตข้อมูลได้ที่',
      // Extras
      includeAnswerKey: false,
      fontSizePt: 16
    };

    var merged = Object.assign({}, defaults, saved);
    if (merged.template !== 'alevel' && merged.template !== 'posn' && merged.template !== 'cma') {
      merged.template = defaults.template;
    }
    if (merged.exportMode !== 'clean' && merged.exportMode !== 'answer_key' && merged.exportMode !== 'student_review') {
      merged.exportMode = 'clean';
    }
    merged.cmaIncludeLab = merged.cmaIncludeLab !== false;
    merged.cmaCoverHeader = Boolean(merged.cmaCoverHeader);
    merged.cmaOmrSheet = saved.cmaOmrSheet !== undefined ? Boolean(saved.cmaOmrSheet) : true;
    merged.omrLayout = saved.omrLayout === 'standard' ? 'standard' : 'alevel';
    merged.logoUrl = sanitizeLegacyLogoUrl(merged.logoUrl);
    if (merged.watermarkUrl && LEGACY_CMA_LOGO_RE.test(String(merged.watermarkUrl).trim())) {
      merged.watermarkUrl = DEFAULT_LOGO_PATH;
    }
    // Normalize any legacy malformed "พฤศ." month abbreviation saved in old pdf_config
    if (merged.bannerRoundText && merged.bannerRoundText.indexOf('พฤศ.') !== -1) {
      merged.bannerRoundText = merged.bannerRoundText.replace(/พฤศ\./g, 'พ.ย.');
    }
    var op = Number(merged.watermarkOpacity);
    merged.watermarkOpacity = isFinite(op) ? Math.max(4, Math.min(25, Math.round(op))) : 10;
    return merged;
  }

  // ==================== PRIVATE FONT LOADER (SUPABASE STORAGE) ====================

  function withTimeout(promise, ms, fallbackVal) {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) {
          settled = true;
          resolve(fallbackVal);
        }
      }, ms);
      Promise.resolve(promise).then(
        function (val) {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(val);
          }
        },
        function () {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(fallbackVal);
          }
        }
      );
    });
  }

  async function loadPrivateFonts(templateKey) {
    var key = (templateKey === 'posn' || templateKey === 'cma') ? templateKey : 'alevel';
    var spec = PRIVATE_FONT_MANIFEST[key];
    if (!spec) return { loadedCount: 0, totalCount: 0, family: 'Sarabun', usedFallback: true, errors: [] };
    if (fontLoadCache[key] && fontLoadCache[key].done) {
      return fontLoadCache[key];
    }

    var result = {
      key: key,
      family: spec.family,
      displayLabel: spec.displayLabel || spec.family,
      fallbackStack: spec.fallbackStack,
      loadedCount: 0,
      totalCount: spec.files.length,
      usedBundled: false,
      usedFallback: true,
      errors: [],
      done: false
    };

    async function tryLoadBundledFonts() {
      var bundled = Array.isArray(spec.bundledFiles) ? spec.bundledFiles : [];
      if (bundled.length === 0 || typeof FontFace !== 'function') return 0;
      var loaded = 0;
      await Promise.all(bundled.map(async function (bf) {
        try {
          var fmt = bf.format || 'truetype';
          var face = new FontFace(spec.family, 'url("' + bf.path + '") format("' + fmt + '")', {
            weight: bf.weight,
            style: bf.style,
            display: 'swap'
          });
          var loadedFace = await withTimeout(face.load(), 3000, null);
          if (loadedFace) {
            document.fonts.add(loadedFace);
            loaded += 1;
          } else {
            result.errors.push(bf.path + ': font load timed out');
          }
        } catch (eB) {
          result.errors.push(bf.path + ': ' + ((eB && eB.message) || 'failed to load bundled font'));
        }
      }));
      return loaded;
    }

    var sb = getSb();
    if (!sb || !sb.storage || typeof FontFace !== 'function') {
      var bundledCnt = await tryLoadBundledFonts();
      if (bundledCnt > 0) {
        result.loadedCount = bundledCnt;
        result.usedBundled = true;
        result.usedFallback = false;
      } else {
        result.errors.push('Supabase Storage client or FontFace API unavailable.');
      }
      result.done = true;
      fontLoadCache[key] = result;
      return result;
    }

    // List available objects in `private-fonts` via authenticated Edge Function proxy
    // (private-fonts SELECT is locked to server-side proxy only; zero anonymous bucket listing).
    if (!availableFontFilesPromise) {
      availableFontFilesPromise = withTimeout(
        callSignStorageAssets(FONT_BUCKET, [], true)
          .then(function (data) {
            var set = Object.create(null);
            var files = data && Array.isArray(data.files) ? data.files : [];
            files.forEach(function (name) {
              if (name) set[String(name)] = true;
            });
            return set;
          })
          .catch(function () {
            return Object.create(null);
          }),
        3500,
        Object.create(null)
      );
    }
    var existingFontsMap = await availableFontFilesPromise;

    var neededPaths = spec.files
      .filter(function (f) { return Boolean(existingFontsMap[f.path]); })
      .map(function (f) { return f.path; });
    var signedFontMap = {};
    if (neededPaths.length > 0) {
      try {
        var signData = await withTimeout(callSignStorageAssets(FONT_BUCKET, neededPaths, false), 4000, null);
        if (signData && signData.signedUrls && typeof signData.signedUrls === 'object') {
          signedFontMap = signData.signedUrls;
        }
      } catch (_eSignFonts) {}
    }

    var tasks = spec.files.map(async function (f) {
      if (!existingFontsMap[f.path]) {
        return false;
      }
      try {
        var signedUrl = signedFontMap[f.path] || '';
        if (!signedUrl) {
          result.errors.push(f.path + ': signed URL unavailable');
          return false;
        }
        var face = new FontFace(spec.family, 'url("' + signedUrl + '") format("woff2")', {
          weight: f.weight,
          style: f.style,
          display: 'swap'
        });
        var loadedFace = await withTimeout(face.load(), 3500, null);
        if (!loadedFace) {
          result.errors.push(f.path + ': font load timed out');
          return false;
        }
        document.fonts.add(loadedFace);
        result.loadedCount += 1;
        return true;
      } catch (e) {
        result.errors.push(f.path + ': ' + ((e && e.message) || 'failed to load'));
        return false;
      }
    });

    await Promise.all(tasks);
    if (result.loadedCount === 0) {
      var fallbackBundled = await tryLoadBundledFonts();
      if (fallbackBundled > 0) {
        result.loadedCount = fallbackBundled;
        result.usedBundled = true;
      }
    }
    try {
      if (document.fonts && document.fonts.ready) {
        await withTimeout(document.fonts.ready, 1500, null);
      }
    } catch (_eReady) {}

    result.usedFallback = result.loadedCount === 0;
    result.done = true;
    fontLoadCache[key] = result;
    return result;
  }

  // ==================== ASSET & IMAGE URL RESOLUTION ====================

  async function callSignStorageAssets(bucket, paths, listOnly) {
    var cfg = global.PB_CONFIG && typeof global.PB_CONFIG === 'object' ? global.PB_CONFIG : {};
    var sbUrl = String(cfg.SUPABASE_URL || '').trim().replace(/\/+$/, '');
    var anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    var token = resolveActiveAdminToken();
    if (!sbUrl || !anonKey || !token) return null;
    var resp = await fetch(sbUrl + '/functions/v1/mint-drive-token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': anonKey,
        'Authorization': 'Bearer ' + anonKey,
        'x-pb-session': token
      },
      body: JSON.stringify({
        action: 'signStorageAssets',
        sessionToken: token,
        bucket: bucket,
        paths: Array.isArray(paths) ? paths : [],
        listOnly: Boolean(listOnly)
      })
    });
    if (!resp.ok) return null;
    var json = await resp.json().catch(function () { return null; });
    return (json && json.ok && json.data) ? json.data : null;
  }

  async function resolveAssetUrl(rawUrl) {
    var s = String(rawUrl || '').trim();
    if (!s) return '';
    if (s.indexOf('storage://') === 0) {
      if (signedAssetCache[s] && signedAssetCache[s].expiresAt > Date.now()) {
        return signedAssetCache[s].url;
      }
      var rest = s.slice('storage://'.length);
      var slash = rest.indexOf('/');
      if (slash <= 0) return '';
      var bucket = rest.slice(0, slash);
      var objPath = rest.slice(slash + 1);
      // High #10: Sign private `exam-pdf-assets` / `private-fonts` through authenticated Edge Function
      try {
        var signData = await withTimeout(callSignStorageAssets(bucket, [objPath], false), 4000, null);
        var url = signData && signData.signedUrls && signData.signedUrls[objPath];
        if (url) {
          signedAssetCache[s] = { url: url, expiresAt: Date.now() + 3000 * 1000 };
          return url;
        }
      } catch (_e) {}
      return '';
    }
    if (/^fil_[a-z0-9_-]{4,64}$/i.test(s)) {
      return await resolvePortalFileIdToUrl(s);
    }
    return s;
  }

  async function resolvePortalFileIdToUrl(fileId) {
    var fid = String(fileId || '').trim();
    if (!fid) return '';
    if (driveImageUrlCache[fid]) return driveImageUrlCache[fid];
    try {
      if (global.PBObjectUrlManager && typeof global.PBObjectUrlManager.fetchAndCreateObjectUrl === 'function') {
        var courseId = state.exam && state.exam.courseId ? state.exam.courseId : '';
        var entry = await global.PBObjectUrlManager.fetchAndCreateObjectUrl(fid, courseId);
        if (entry && entry.objectUrl) {
          driveImageUrlCache[fid] = entry.objectUrl;
          return entry.objectUrl;
        }
      }
    } catch (_eObj) {}
    try {
      var sb = getSb();
      if (sb) {
        var fRes = await sb.from('files').select('drive_file_id,web_view_link').eq('file_id', fid).maybeSingle();
        if (fRes && fRes.data && fRes.data.drive_file_id && global.PB_DRIVE) {
          var url = global.PB_DRIVE.getGoogleDriveImageUrl(fRes.data.drive_file_id, 1400);
          driveImageUrlCache[fid] = url;
          return url;
        }
      }
    } catch (_eDb) {}
    return '';
  }

  async function preloadAllExamImageUrls(examDto, cfg) {
    var fileIds = new Set();
    function collectFromRichDoc(doc) {
      if (!doc || !Array.isArray(doc.blocks)) return;
      doc.blocks.forEach(function (b) {
        if (b && b.type === 'image_attachment' && b.fileId) fileIds.add(b.fileId);
      });
    }
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    sections.forEach(function (sec) {
      collectFromRichDoc(sec && sec.instructionsRichText);
      var items = Array.isArray(sec && sec.items) ? sec.items : [];
      items.forEach(function (it) {
        var qp = it && it.questionPreview;
        if (!qp) return;
        collectFromRichDoc(qp.stemRichText);
        collectFromRichDoc(qp.explanationRichText);
        if (qp.privateGradingData) collectFromRichDoc(qp.privateGradingData.explanationRichText);
        if (qp.imageFileId) fileIds.add(qp.imageFileId);
        if (Array.isArray(qp.imageFileIds)) {
          qp.imageFileIds.forEach(function (id) { if (id) fileIds.add(id); });
        }
        if (qp.stimulus) {
          collectFromRichDoc(qp.stimulus.contentRichText);
          if (qp.stimulus.imageFileId) fileIds.add(qp.stimulus.imageFileId);
        }
        if (Array.isArray(qp.options)) {
          qp.options.forEach(function (opt) {
            collectFromRichDoc(opt && opt.contentRichText);
            if (opt && opt.imageFileId) fileIds.add(opt.imageFileId);
          });
        }
      });
    });

    var urlMap = {};
    var promises = Array.from(fileIds).map(async function (fid) {
      urlMap[fid] = await resolvePortalFileIdToUrl(fid);
    });
    var safeLogoUrl = sanitizeLegacyLogoUrl(cfg && cfg.logoUrl);
    var safeWatermarkUrl = (cfg && cfg.watermarkUrl && LEGACY_CMA_LOGO_RE.test(String(cfg.watermarkUrl).trim()))
      ? DEFAULT_LOGO_PATH
      : ((cfg && cfg.watermarkUrl) || safeLogoUrl);
    var logoPromise = resolveAssetUrl(safeLogoUrl);
    var wmPromise = resolveAssetUrl(safeWatermarkUrl);
    await Promise.all(promises);
    return {
      fileUrlMap: urlMap,
      logoSrc: await logoPromise,
      watermarkSrc: await wmPromise
    };
  }

  function resolveActiveAdminToken() {
    if (global.PBSupabaseBackend && typeof global.PBSupabaseBackend.getActiveSessionToken === 'function') {
      var bTok = String(global.PBSupabaseBackend.getActiveSessionToken() || '').trim();
      if (bTok) return bTok;
    }
    if (global.__PB_SESSION_TOKEN__) {
      return String(global.__PB_SESSION_TOKEN__).trim();
    }
    var keys = ['pb_lms_session_token_v1', 'pb_portal_session_token_v1', 'pb_session_token_v1'];
    try {
      if (window.sessionStorage) {
        for (var i = 0; i < keys.length; i++) {
          var sTok = window.sessionStorage.getItem(keys[i]);
          if (sTok && String(sTok).trim()) return String(sTok).trim();
        }
      }
    } catch (_eS) {}
    try {
      if (window.localStorage) {
        for (var j = 0; j < keys.length; j++) {
          var lTok = window.localStorage.getItem(keys[j]);
          if (lTok && String(lTok).trim()) return String(lTok).trim();
        }
      }
    } catch (_eL) {}
    return '';
  }

  async function uploadAssetToSupabase(fileObj, kind) {
    if (!fileObj) throw new Error('Image file is required.');
    var extMatch = String(fileObj.name || '').match(/\.([a-z0-9]{2,5})$/i);
    var ext = extMatch ? extMatch[1].toLowerCase() : 'png';
    if (!/^(png|jpe?g|webp|svg)$/.test(ext)) ext = 'png';
    var examId = (state.exam && state.exam.examSetId) ? state.exam.examSetId.replace(/[^a-zA-Z0-9_-]/g, '') : 'shared';
    var courseId = (state.exam && state.exam.courseId) ? String(state.exam.courseId).trim() : '';
    var safeKind = String(kind || 'asset').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'asset';
    var mimeType = fileObj.type || ('image/' + (ext === 'jpg' ? 'jpeg' : (ext === 'svg' ? 'svg+xml' : ext)));
    var uploadPayload = {
      _directFileBlob: fileObj,
      originalFilename: safeKind + '_' + Date.now() + '.' + ext,
      mimeType: mimeType,
      purpose: 'EXAM_PDF_ASSET',
      category: 'Exam_PDF_Assets',
      subFolder: examId,
      courseId: courseId
    };

    var res = null;
    if (typeof global.__pbRpcCallEnvelope === 'function') {
      res = await global.__pbRpcCallEnvelope('admin.uploadFile', uploadPayload);
    } else if (global.PB_API && typeof global.PB_API.dispatchDirect === 'function') {
      var token = resolveActiveAdminToken();
      if (!token) throw new Error('Administrator sign-in is required to upload exam PDF assets.');
      res = await global.PB_API.dispatchDirect({
        action: 'admin.uploadFile',
        payload: uploadPayload,
        sessionToken: token
      });
      if (res && res.ok === false) {
        throw new Error((res.error && res.error.message) || 'Exam asset upload failed.');
      }
    } else {
      throw new Error('Authenticated admin upload service is unavailable.');
    }

    var data = (res && res.data) || res || {};
    var fileDto = data.file && typeof data.file === 'object' ? data.file : null;
    var portalFileId = String((fileDto && fileDto.fileId) || data.receiptFileId || '').trim();
    if (/^fil_[a-z0-9_-]{4,64}$/i.test(portalFileId)) {
      if (fileDto && fileDto.directImageUrl) {
        driveImageUrlCache[portalFileId] = fileDto.directImageUrl;
      }
      return portalFileId;
    }
    if (fileDto && fileDto.directImageUrl) {
      return fileDto.directImageUrl;
    }
    throw new Error('Exam asset upload succeeded but returned no portal file ID.');
  }

  // ==================== VECTOR BARCODE (CODE 39) & QR CODE SVG ====================

  var CODE39_MAP = {
    '0': 'nnnwwnwnn', '1': 'wnnwnnnnw', '2': 'nnwwnnnnw', '3': 'wnwwnnnnn',
    '4': 'nnnwwnnnw', '5': 'wnnwwnnnn', '6': 'nnwwwnnnn', '7': 'nnnwnnwnw',
    '8': 'wnnwnnwnn', '9': 'nnwwnnwnn', 'A': 'wnnnnwnnw', 'B': 'nnwnnwnnw',
    'C': 'wnwnnwnnn', 'D': 'nnnnwwnnw', 'E': 'wnnnwwnnn', 'F': 'nnwnwwnnn',
    'G': 'nnnnnwwnw', 'H': 'wnnnnwwnn', 'I': 'nnwnnwwnn', 'J': 'nnnnwwwnn',
    'K': 'wnnnnnnww', 'L': 'nnwnnnnww', 'M': 'wnwnnnnwn', 'N': 'nnnnwnnww',
    'O': 'wnnnwnnwn', 'P': 'nnwnwnnwn', 'Q': 'nnnnnnwww', 'R': 'wnnnnnwwn',
    'S': 'nnwnnnwwn', 'T': 'nnnnwnwwn', 'U': 'wwnnnnnnw', 'V': 'nwwnnnnnw',
    'W': 'wwwnnnnnn', 'X': 'nwnnwnnnw', 'Y': 'wwnnwnnnn', 'Z': 'nwwnwnnnn',
    '-': 'nwnnnnwnw', '.': 'wwnnnnwnn', ' ': 'nwwnnnwnn', '*': 'nwnnwnwnn'
  };

  function buildCode39Svg(rawText) {
    var clean = String(rawText || '66').toUpperCase().replace(/[^0-9A-Z\-\. ]/g, '').slice(0, 14) || '66';
    var encoded = '*' + clean + '*';
    var x = 2;
    var narrow = 1.5;
    var wide = 3.6;
    var h = 34;
    var rects = [];
    for (var i = 0; i < encoded.length; i++) {
      var pat = CODE39_MAP[encoded.charAt(i)] || CODE39_MAP['0'];
      for (var j = 0; j < pat.length; j++) {
        var w = pat.charAt(j) === 'w' ? wide : narrow;
        if (j % 2 === 0) {
          rects.push('<rect x="' + x.toFixed(1) + '" y="0" width="' + w.toFixed(1) + '" height="' + h + '" fill="#111111"/>');
        }
        x += w;
      }
      x += narrow;
    }
    var totalW = Math.ceil(x + 2);
    return (
      '<svg class="pb-pdf-barcode-svg" viewBox="0 0 ' + totalW + ' ' + h + '" width="110" height="32" role="img" aria-label="Barcode ' + escHtml(clean) + '">' +
      rects.join('') +
      '</svg>'
    );
  }

  function buildQrCodeSvg(urlText) {
    var val = String(urlText || '').trim();
    if (!val) return '';
    try {
      if (typeof global.qrcode === 'function') {
        var qr = global.qrcode(0, 'M');
        qr.addData(val, 'Byte');
        qr.make();
        var count = qr.getModuleCount();
        var quietModules = 4; // ISO/IEC 18004 standard 4-module pure white quiet zone

        // Prefer high-DPI crisp PNG via Canvas (>400 DPI at 22mm print size, zero SVG seam artifacts in Chrome PDF)
        if (typeof document !== 'undefined') {
          try {
            var pxCell = 10;
            var pxQuiet = pxCell * quietModules;
            var pxSize = count * pxCell + pxQuiet * 2;
            var canvas = document.createElement('canvas');
            canvas.width = pxSize;
            canvas.height = pxSize;
            var ctx = canvas.getContext && canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#FFFFFF';
              ctx.fillRect(0, 0, pxSize, pxSize);
              ctx.fillStyle = '#000000';
              for (var r = 0; r < count; r++) {
                for (var c = 0; c < count; c++) {
                  if (qr.isDark(r, c)) {
                    ctx.fillRect(pxQuiet + c * pxCell, pxQuiet + r * pxCell, pxCell, pxCell);
                  }
                }
              }
              var pngUrl = canvas.toDataURL('image/png');
              if (pngUrl && pngUrl.indexOf('data:image/png') === 0) {
                return (
                  '<img class="pb-pdf-qr-svg" src="' + pngUrl + '" width="84" height="84" alt="QR Code for ' + escHtml(val) + '" />'
                );
              }
            }
          } catch (_eCanvas) {}
        }

        // Vector SVG fallback with 4-module white quiet zone
        var cell = 4;
        var quiet = cell * quietModules;
        var size = count * cell + quiet * 2;
        var rects = [];
        for (var sr = 0; sr < count; sr++) {
          for (var sc = 0; sc < count; sc++) {
            if (qr.isDark(sr, sc)) {
              rects.push(
                '<rect x="' + (quiet + sc * cell) + '" y="' + (quiet + sr * cell) + '" width="' + cell + '" height="' + cell + '" fill="#000000"/>'
              );
            }
          }
        }
        return (
          '<svg class="pb-pdf-qr-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size + '" width="84" height="84" shape-rendering="crispEdges" role="img" aria-label="QR Code for ' + escHtml(val) + '">' +
          '<rect x="0" y="0" width="' + size + '" height="' + size + '" fill="#FFFFFF"/>' +
          rects.join('') +
          '</svg>'
        );
      }
    } catch (_eQr) {}
    return '<div class="pb-pdf-qr-fallback">QR</div>';
  }

  function buildHexMarkerSvg() {
    return '<svg class="pb-pdf-hex-marker" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><polygon points="12,2 21,7 21,17 12,22 3,17 3,7" fill="#111111"/></svg>';
  }

  // ==================== RICH TEXT & QUESTION RENDERING ====================

  function renderSpansToHtml(spans) {
    if (!Array.isArray(spans) || spans.length === 0) return '';
    return spans.map(function (s) {
      if (!s || s.text === undefined || s.text === null) return '';
      var rawStr = String(s.text);
      var out = (s.sup || s.sub)
        ? escHtml(flattenUnicodeSubSupToArabic(rawStr))
        : escHtmlWithArabicSubSup(rawStr);
      if (!out) return '';
      if (s.bold) out = '<strong>' + out + '</strong>';
      if (s.italic) out = '<em>' + out + '</em>';
      if (s.underline) out = '<u>' + out + '</u>';
      if (s.sup) out = '<sup class="pb-pdf-sup">' + out + '</sup>';
      else if (s.sub) out = '<sub class="pb-pdf-sub">' + out + '</sub>';
      return out;
    }).join('');
  }

  function renderRichDocToHtml(doc, fileUrlMap, inlineSinglePara) {
    if (!doc || !Array.isArray(doc.blocks) || doc.blocks.length === 0) return '';
    var blocks = doc.blocks;
    if (inlineSinglePara && blocks.length === 1 && blocks[0] && blocks[0].type === 'paragraph') {
      return renderSpansToHtml(blocks[0].spans);
    }
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'paragraph') {
        var html = renderSpansToHtml(b.spans);
        if (html.trim()) {
          out.push('<p class="pb-pdf-p">' + html + '</p>');
        }
      } else if (b.type === 'bullet_list' || b.type === 'ordered_list') {
        var tag = b.type === 'ordered_list' ? 'ol' : 'ul';
        var items = Array.isArray(b.items) ? b.items : [];
        var lis = items.map(function (item) {
          var spans = Array.isArray(item) ? item : (item && Array.isArray(item.spans) ? item.spans : []);
          return '<li>' + renderSpansToHtml(spans) + '</li>';
        }).join('');
        if (lis) out.push('<' + tag + ' class="pb-pdf-list">' + lis + '</' + tag + '>');
      } else if (b.type === 'table' && Array.isArray(b.rows)) {
        var capHtml = b.caption ? '<caption class="pb-pdf-tbl-cap">' + escHtmlWithArabicSubSup(b.caption) + '</caption>' : '';
        var headHtml = '';
        if (Array.isArray(b.headers) && b.headers.length > 0) {
          headHtml = '<thead><tr>' + b.headers.map(function (h) { return '<th>' + escHtmlWithArabicSubSup(h) + '</th>'; }).join('') + '</tr></thead>';
        }
        var bodyHtml = '<tbody>' + b.rows.map(function (row) {
          var cells = Array.isArray(row) ? row : [];
          return '<tr>' + cells.map(function (c) { return '<td>' + escHtmlWithArabicSubSup(c) + '</td>'; }).join('') + '</tr>';
        }).join('') + '</tbody>';
        out.push('<table class="pb-pdf-data-table">' + capHtml + headHtml + bodyHtml + '</table>');
      } else if (b.type === 'image_attachment' && b.fileId) {
        var src = (fileUrlMap && fileUrlMap[b.fileId]) || '';
        if (src) {
          var wStyle = (b.widthPct && Number(b.widthPct) > 0)
            ? ' style="width:' + Math.min(100, Math.max(20, Math.round(Number(b.widthPct)))) + '%;"'
            : '';
          var cap = b.caption && !/\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(String(b.caption).trim())
            ? '<figcaption class="pb-pdf-fig-cap">' + escHtmlWithArabicSubSup(b.caption) + '</figcaption>'
            : '';
          out.push(
            '<figure class="pb-pdf-figure"' + wStyle + '>' +
            '<img class="pb-pdf-q-img" src="' + escHtml(src) + '" alt="' + escHtml(b.altText || b.caption || 'Diagram') + '" referrerpolicy="no-referrer" />' +
            cap +
            '</figure>'
          );
        }
      }
    }
    return out.join('');
  }

  function getChoiceLabel(idx, cfg, optKey) {
    var mode = cfg.choiceStyle || 'AUTO';
    if (mode === 'AUTO') {
      mode = cfg.template === 'posn' ? 'THAI' : 'NUMBER';
    }
    if (mode === 'THAI') {
      var thai = ['ก.', 'ข.', 'ค.', 'ง.', 'จ.', 'ฉ.', 'ช.', 'ซ.'];
      return thai[idx] || (String(idx + 1) + '.');
    }
    if (mode === 'ALPHA') {
      var alpha = ['A.', 'B.', 'C.', 'D.', 'E.', 'F.', 'G.', 'H.'];
      return alpha[idx] || (String(idx + 1) + '.');
    }
    if (mode === 'KEY' && optKey) {
      return String(optKey).replace(/\.$/, '') + '.';
    }
    return String(idx + 1) + '.';
  }

  function buildQuestionBlockHtml(item, qNumber, cfg, fileUrlMap, seenStimulusIds) {
    var qp = item && item.questionPreview ? item.questionPreview : null;
    if (!qp) return '';
    var parts = [];

    // Shared stimulus (only once before first question using it)
    if (qp.stimulus && qp.stimulus.stimulusId && !seenStimulusIds[qp.stimulus.stimulusId]) {
      seenStimulusIds[qp.stimulus.stimulusId] = true;
      var stimHtml = renderRichDocToHtml(qp.stimulus.contentRichText, fileUrlMap, false);
      var stimImg = qp.stimulus.imageFileId && fileUrlMap[qp.stimulus.imageFileId]
        ? '<figure class="pb-pdf-figure"><img class="pb-pdf-q-img" src="' + escHtml(fileUrlMap[qp.stimulus.imageFileId]) + '" alt="Stimulus" referrerpolicy="no-referrer"/></figure>'
        : '';
      if (stimHtml || stimImg) {
        parts.push(
          '<div class="pb-pdf-stimulus-box">' +
          (qp.stimulus.title ? '<div class="pb-pdf-stimulus-title">' + escHtmlWithArabicSubSup(qp.stimulus.title) + '</div>' : '') +
          stimHtml + stimImg +
          '</div>'
        );
      }
    }

    var stemHtml = renderRichDocToHtml(qp.stemRichText, fileUrlMap, false);
    if (!stemHtml) {
      stemHtml = '<p class="pb-pdf-p">' + escHtmlWithArabicSubSup(qp.title || item.title || '') + '</p>';
    }

    // Attach standalone question image(s) if not already embedded via image_attachment
    var extraImgIds = [];
    if (qp.imageFileId) extraImgIds.push(qp.imageFileId);
    if (Array.isArray(qp.imageFileIds)) {
      qp.imageFileIds.forEach(function (id) {
        if (id && extraImgIds.indexOf(id) === -1) extraImgIds.push(id);
      });
    }
    var stemImgHtml = extraImgIds.map(function (fid) {
      var src = fileUrlMap[fid];
      if (!src) return '';
      var cap = qp.imageCaption ? '<figcaption class="pb-pdf-fig-cap">' + escHtmlWithArabicSubSup(qp.imageCaption) + '</figcaption>' : '';
      return '<figure class="pb-pdf-figure"><img class="pb-pdf-q-img" src="' + escHtml(src) + '" alt="' + escHtml(qp.imageAltText || 'Question diagram') + '" referrerpolicy="no-referrer"/>' + cap + '</figure>';
    }).join('');

    var qType = String(qp.questionType || item.questionType || 'SINGLE_CHOICE').toUpperCase();
    var options = Array.isArray(qp.options) ? qp.options : [];
    var bodyHtml = '';

    if (qType === 'COMPLEX_MULTIPLE_CHOICE') {
      // Official A-Level Complex MCQ statement table (ข้อความ | ใช่ | ไม่ใช่)
      var gSpecCmc = (qp.privateGradingData && qp.privateGradingData.gradingSpec) || qp.gradingSpecPrivate || {};
      var cmcRule = String(qp.complexScoringRule || gSpecCmc.scoringRule || '').trim().toUpperCase();
      var cmcRawPass = (qp.complexMinCorrectToPass !== undefined && qp.complexMinCorrectToPass !== null && String(qp.complexMinCorrectToPass).trim() !== '')
        ? qp.complexMinCorrectToPass
        : gSpecCmc.minCorrectToPass;
      var cmcRawPart = (qp.complexMinCorrectForPartial !== undefined && qp.complexMinCorrectForPartial !== null && String(qp.complexMinCorrectForPartial).trim() !== '')
        ? qp.complexMinCorrectForPartial
        : gSpecCmc.minCorrectForPartial;
      var cmcThresholdNoteHtml = '';
      if (cmcRule === 'MIN_CORRECT_THRESHOLD' && options.length > 0) {
        var parsedCmcPass = parseInt(cmcRawPass, 10);
        if (isFinite(parsedCmcPass) && parsedCmcPass >= 1) {
          var clampedPass = Math.max(1, Math.min(options.length, parsedCmcPass));
          var parsedCmcPart = parseInt(cmcRawPart, 10);
          var clampedPart = (isFinite(parsedCmcPart) && parsedCmcPart >= 1 && parsedCmcPart < clampedPass) ? parsedCmcPart : null;
          cmcThresholdNoteHtml =
            '<div class="pb-pdf-cmc-threshold-note">เกณฑ์คะแนน: ตอบถูกอย่างน้อย ' +
            clampedPass + ' จาก ' + options.length + ' ข้อย่อย (ได้เต็ม)' +
            (clampedPart !== null ? (' | ถูกอย่างน้อย ' + clampedPart + ' ข้อย่อย (ได้ครึ่งคะแนน)') : '') +
            '</div>';
        }
      }
      var rowsHtml = options.map(function (opt, idx) {
        var cHtml = renderRichDocToHtml(opt.contentRichText, fileUrlMap, true) || escHtmlWithArabicSubSup(opt.plainText || '');
        var oImg = opt.imageFileId && fileUrlMap[opt.imageFileId]
          ? '<div><img class="pb-pdf-opt-img" src="' + escHtml(fileUrlMap[opt.imageFileId]) + '" alt="" referrerpolicy="no-referrer"/></div>'
          : '';
        return (
          '<tr>' +
          '<td class="pb-pdf-cmc-num">' + qNumber + '.' + (idx + 1) + '</td>' +
          '<td class="pb-pdf-cmc-stmt">' + cHtml + oImg + '</td>' +
          '<td class="pb-pdf-cmc-box">☐</td>' +
          '<td class="pb-pdf-cmc-box">☐</td>' +
          '</tr>'
        );
      }).join('');
      bodyHtml =
        cmcThresholdNoteHtml +
        '<table class="pb-pdf-cmc-table' + (options.length >= 6 ? ' is-many-stmts' : '') + '">' +
        '<thead><tr><th style="width:48px;">ข้อ</th><th>ข้อความ</th><th style="width:48px;">ใช่</th><th style="width:52px;">ไม่ใช่</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
        '</table>';
    } else if (qType === 'SINGLE_CHOICE' || qType === 'MULTIPLE_SELECT' || qType === 'TRUE_FALSE') {
      var isMulti = qType === 'MULTIPLE_SELECT';
      var gSpecOpt = (qp.privateGradingData && qp.privateGradingData.gradingSpec) || qp.gradingSpecPrivate || {};
      var corrIds = Array.isArray(gSpecOpt.correctOptionIds) ? gSpecOpt.correctOptionIds : [];
      var corrKeys = Array.isArray(gSpecOpt.correctOptionKeys) ? gSpecOpt.correctOptionKeys : [];
      var showGrading = cfg.exportMode === 'answer_key' || cfg.exportMode === 'student_review';
      var stuItemMap = (state.studentReview && state.studentReview.itemMap) || {};
      var stuRec = stuItemMap[item.questionId || qp.questionId || String(qNumber)] || null;
      var stuSelectedIds = (stuRec && Array.isArray(stuRec.selectedOptionIds)) ? stuRec.selectedOptionIds : [];

      var optItems = options.map(function (opt, idx) {
        var lbl = getChoiceLabel(idx, cfg, opt.optionKey);
        var cHtml = renderRichDocToHtml(opt.contentRichText, fileUrlMap, true) || escHtmlWithArabicSubSup(opt.plainText || '');
        var oImg = opt.imageFileId && fileUrlMap[opt.imageFileId]
          ? '<div class="pb-pdf-opt-img-wrap"><img class="pb-pdf-opt-img" src="' + escHtml(fileUrlMap[opt.imageFileId]) + '" alt="' + escHtml(opt.imageAltText || '') + '" referrerpolicy="no-referrer"/></div>'
          : '';
        var isOptCorrect = Boolean(opt.isCorrect || opt.isCorrectPrivate || opt.is_correct_private ||
          (opt.optionId && corrIds.indexOf(opt.optionId) !== -1) ||
          (opt.optionKey && corrKeys.indexOf(opt.optionKey) !== -1));
        var isStudentPicked = Boolean(opt.optionId && stuSelectedIds.indexOf(opt.optionId) !== -1) ||
          Boolean(stuRec && stuRec.selectedChoiceIndex === idx);
        var optCls = 'pb-pdf-option-item';
        var markPrefix = '';
        if (showGrading) {
          if (isOptCorrect) {
            optCls += ' is-correct-opt';
            markPrefix = '✓ ';
          } else if (cfg.exportMode === 'student_review' && isStudentPicked) {
            optCls += ' is-wrong-student-opt';
            markPrefix = '✗ ';
          }
        }
        return (
          '<li class="' + optCls + '">' +
          '<span class="pb-pdf-option-key">' + markPrefix + (isMulti ? '☐ ' : '') + escHtml(lbl) + '</span>' +
          '<div class="pb-pdf-option-content">' + cHtml + oImg + '</div>' +
          '</li>'
        );
      }).join('');
      bodyHtml =
        (isMulti && qp.selectionInstruction ? '<div class="pb-pdf-q-hint">' + escHtmlWithArabicSubSup(qp.selectionInstruction) + '</div>' : '') +
        '<ol class="pb-pdf-options-list">' + optItems + '</ol>';
    } else if (qType === 'NUMERIC_RESPONSE' || qType === 'SHORT_ANSWER') {
      var unit = qp.unitLabel ? ' <span class="pb-pdf-unit-label">' + escHtmlWithArabicSubSup(qp.unitLabel) + '</span>' : '';
      bodyHtml =
        '<div class="pb-pdf-short-answer-line">' +
        '<span>คำตอบ : </span><span class="pb-pdf-dotted-fill"></span>' + unit +
        '</div>';
    } else if (qType === 'WRITTEN_RESPONSE') {
      bodyHtml =
        '<div class="pb-pdf-written-lines">' +
        '<div class="pb-pdf-ruled-line"></div>' +
        '<div class="pb-pdf-ruled-line"></div>' +
        '<div class="pb-pdf-ruled-line"></div>' +
        '<div class="pb-pdf-ruled-line"></div>' +
        '</div>';
    }

    var reviewMetaHtml = '';
    if (cfg.exportMode === 'answer_key' || cfg.exportMode === 'student_review') {
      var ansTxt = resolveCorrectAnswerDisplay(item, cfg);
      var expDoc = qp.explanationRichText || (qp.privateGradingData && qp.privateGradingData.explanationRichText) || null;
      var expHtml = renderRichDocToHtml(expDoc, fileUrlMap, false);
      var stuLine = '';
      if (cfg.exportMode === 'student_review') {
        var sMap = (state.studentReview && state.studentReview.itemMap) || {};
        var sRec = sMap[item.questionId || qp.questionId || String(qNumber)] || null;
        if (sRec) {
          stuLine = '<div><strong>คำตอบของผู้เข้าสอบ:</strong> ' + escHtml(sRec.studentAnswerDisplay || 'ไม่ได้ตอบ') +
            (sRec.isFlagged ? ' &nbsp;[★ Flagged]' : '') +
            (sRec.scoreDisplay ? ' &nbsp;|&nbsp; คะแนนที่ได้: ' + escHtml(sRec.scoreDisplay) : '') + '</div>';
        }
      }
      reviewMetaHtml =
        '<div class="pb-pdf-item-review-box">' +
        stuLine +
        '<div><strong>เฉลยคำตอบ:</strong> ' + escHtmlWithArabicSubSup(ansTxt) + '</div>' +
        (expHtml ? '<div style="margin-top:3px;"><strong>คำอธิบาย:</strong> ' + expHtml + '</div>' : '') +
        '</div>';
    }

    var longCmcCls = (qType === 'COMPLEX_MULTIPLE_CHOICE' && options.length >= 6) ? ' is-long-cmc' : '';
    if (cfg.template === 'cma') {
      var paddedItemNo = String(qNumber).padStart(3, '0');
      parts.push(
        '<div class="pb-pdf-question-item pb-cma-question-item' + longCmcCls + '" id="cma-q-' + qNumber + '">' +
        '<div class="pb-cma-question-row">' +
        '<div class="pb-cma-item-label">Item: ' + paddedItemNo + '</div>' +
        '<div class="pb-cma-item-body">' + stemHtml + stemImgHtml + bodyHtml + reviewMetaHtml + '</div>' +
        '</div>' +
        '</div>'
      );
    } else {
      parts.push(
        '<div class="pb-pdf-question-item' + longCmcCls + '">' +
        '<div class="pb-pdf-question-row">' +
        '<span class="pb-pdf-q-num">' + qNumber + '.</span>' +
        '<div class="pb-pdf-q-body">' + stemHtml + stemImgHtml + bodyHtml + reviewMetaHtml + '</div>' +
        '</div>' +
        '</div>'
      );
    }
    return parts.join('');
  }

  function buildQuestionTypeSummaryTh(examDto) {
    var bd = (examDto && examDto.questionTypeBreakdown) || {};
    var segments = [];
    var sc = Number(bd.SINGLE_CHOICE || 0);
    var cmc = Number(bd.COMPLEX_MULTIPLE_CHOICE || 0);
    var ms = Number(bd.MULTIPLE_SELECT || 0);
    var tf = Number(bd.TRUE_FALSE || 0);
    var num = Number(bd.NUMERIC_RESPONSE || 0);
    var sa = Number(bd.SHORT_ANSWER || 0);
    var wr = Number(bd.WRITTEN_RESPONSE || 0);
    if (sc > 0) segments.push('แบบปรนัยเลือกตอบ ' + sc + ' ข้อ');
    if (cmc > 0) segments.push('เลือกตอบเชิงซ้อน ' + cmc + ' ข้อ');
    if (ms > 0) segments.push('เลือกตอบหลายคำตอบ ' + ms + ' ข้อ');
    if (tf > 0) segments.push('ถูก/ผิด ' + tf + ' ข้อ');
    if (num > 0) segments.push('เติมคำตอบตัวเลข ' + num + ' ข้อ');
    if (sa > 0) segments.push('ตอบสั้น ' + sa + ' ข้อ');
    if (wr > 0) segments.push('อัตนัย ' + wr + ' ข้อ');
    return segments.join(' และ');
  }

  // ==================== PAGINATION & TEMPLATE RENDERERS ====================

  function createMeasurementHost(cfg) {
    var existing = document.getElementById('pb-pdf-measure-host');
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    var host = document.createElement('div');
    host.id = 'pb-pdf-measure-host';
    host.className = 'pb-pdf-doc pb-pdf-tpl-' + cfg.template;
    var measureWidthMm = cfg.template === 'cma' ? 174 : 180;
    var measureFontPt = cfg.template === 'cma' ? 12 : (Number(cfg.fontSizePt) || 16);
    host.style.cssText = [
      'position:fixed',
      'left:-99999px',
      'top:0',
      'width:' + measureWidthMm + 'mm',
      'visibility:hidden',
      'pointer-events:none',
      'z-index:-1',
      'font-size:' + measureFontPt + 'pt'
    ].join(';');
    document.body.appendChild(host);
    return host;
  }

  function mmToPx(mm) {
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:-9999px;top:0;height:' + mm + 'mm;width:1px;visibility:hidden;';
    document.body.appendChild(probe);
    var h = probe.getBoundingClientRect().height || (mm * 3.7795275591);
    document.body.removeChild(probe);
    return h;
  }

  function paginateQuestionBlocks(examDto, cfg, fileUrlMap) {
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    var blocks = [];
    var qCounter = 0;
    var seenStim = {};

    if (cfg.template === 'alevel' && cfg.includeQuestionZero) {
      blocks.push({
        kind: 'q0',
        sectionIdx: 0,
        html:
          '<div class="pb-pdf-question-item pb-pdf-q0">' +
          '<div class="pb-pdf-question-row">' +
          '<span class="pb-pdf-q-num"><strong>0.</strong></span>' +
          '<div class="pb-pdf-q-body">' +
          '<p class="pb-pdf-p"><strong>แบบทดสอบที่ท่านกำลังทำอยู่นี้ เป็นแบบทดสอบชุดที่เท่าไร</strong> (ฝนในกระดาษคำตอบ ข้อที่ 0)</p>' +
          '<ol class="pb-pdf-options-list pb-pdf-q0-opts">' +
          '<li class="pb-pdf-option-item"><span class="pb-pdf-option-key">1.</span><div class="pb-pdf-option-content">ชุดที่ 1</div></li>' +
          '<li class="pb-pdf-option-item"><span class="pb-pdf-option-key">2.</span><div class="pb-pdf-option-content">ชุดที่ 2</div></li>' +
          '</ol>' +
          '</div></div></div>'
      });
    }

    sections.forEach(function (sec, sIdx) {
      var items = Array.isArray(sec.items) ? sec.items : [];
      var secInstHtml = renderRichDocToHtml(sec.instructionsRichText, fileUrlMap, false);
      var secTitle = sec.title || ('ตอนที่ ' + (sIdx + 1));
      var secSummary = 'จำนวนรวม ' + items.length + ' ข้อ' +
        (Number(sec.sectionMaxPointsBp) > 0 ? ' (คะแนนเต็ม ' + fmtNum(Number(sec.sectionMaxPointsBp) / 100) + ' คะแนน)' : '');
      var skipCmaSingleSectionBanner = cfg.template === 'cma' && sections.length <= 1 && !secInstHtml;
      if (!skipCmaSingleSectionBanner) {
        blocks.push({
          kind: 'section_header',
          sectionIdx: sIdx,
          html:
            '<div class="pb-pdf-section-banner">' +
            '<div class="pb-pdf-section-banner-title">' + escHtml(secTitle) + ' — ' + escHtml(secSummary) + '</div>' +
            (secInstHtml ? '<div class="pb-pdf-section-banner-inst">' + secInstHtml + '</div>' : '') +
            '</div>'
        });
      }
      items.forEach(function (it) {
        qCounter += 1;
        var qHtml = buildQuestionBlockHtml(it, qCounter, cfg, fileUrlMap, seenStim);
        if (qHtml) {
          blocks.push({
            kind: 'question',
            sectionIdx: sIdx,
            qNum: qCounter,
            html: qHtml
          });
        }
      });
    });

    if (blocks.length === 0) {
      blocks.push({
        kind: 'empty',
        sectionIdx: 0,
        html: '<div class="pb-pdf-empty-note">ยังไม่มีข้อสอบในชุดแบบทดสอบนี้ (เพิ่มข้อสอบใน Exam Builder ก่อนส่งออก PDF)</div>'
      });
    }

    // Measure exact rendered heights in active template typography.
    // Reserve a safe ~24mm+ vertical buffer (plus extra cushion when explanations/review blocks are enabled)
    // so iPadOS/iOS Safari print headers/footers and US Letter fallback never spill stray lines onto blank pages.
    var host = createMeasurementHost(cfg);
    var baseUsableMm = cfg.template === 'alevel' ? 220 : (cfg.template === 'cma' ? 224 : 226);
    var hasExplanationsOrReview = Boolean(cfg.includeAnswerKey || cfg.exportMode === 'student_review');
    var usableHeightMm = hasExplanationsOrReview ? (baseUsableMm - 18) : baseUsableMm;
    var maxPagePx = mmToPx(usableHeightMm);

    var measured = blocks.map(function (blk) {
      var wrap = document.createElement('div');
      wrap.innerHTML = blk.html;
      host.appendChild(wrap);
      var h = wrap.getBoundingClientRect().height;
      host.removeChild(wrap);
      return Object.assign({}, blk, { heightPx: Math.max(18, h + 4) });
    });
    if (host.parentNode) host.parentNode.removeChild(host);

    var pages = [];
    var current = [];
    var curH = 0;

    for (var i = 0; i < measured.length; i++) {
      var item = measured[i];
      var nextItem = measured[i + 1];
      // Prevent orphaned section header at bottom of page
      var neededH = item.kind === 'section_header' && nextItem
        ? item.heightPx + Math.min(nextItem.heightPx, maxPagePx * 0.5)
        : item.heightPx;

      if (current.length > 0 && curH + neededH > maxPagePx) {
        pages.push(current);
        current = [];
        curH = 0;
      }
      current.push(item);
      curH += item.heightPx;
    }
    if (current.length > 0) {
      pages.push(current);
    }

    // Track per-section page ranges
    var startOffset = cfg.template === 'alevel' ? 3 : (cfg.template === 'cma' ? 1 : 2);
    var sectionPageRanges = {};
    pages.forEach(function (pgItems, pIdx) {
      var pgNo = startOffset + pIdx;
      pgItems.forEach(function (b) {
        if (b.sectionIdx === undefined) return;
        if (!sectionPageRanges[b.sectionIdx]) {
          sectionPageRanges[b.sectionIdx] = { start: pgNo, end: pgNo };
        } else {
          sectionPageRanges[b.sectionIdx].end = pgNo;
        }
      });
    });

    return {
      questionPages: pages,
      totalQuestions: qCounter,
      sectionPageRanges: sectionPageRanges
    };
  }

  function resolveCorrectAnswerDisplay(item, cfg) {
    var qp = item && item.questionPreview ? item.questionPreview : null;
    if (!qp) return '-';
    var gSpec = (qp.privateGradingData && qp.privateGradingData.gradingSpec) || qp.gradingSpecPrivate || {};
    var isFree = Boolean(item.isFreeQuestion || qp.isFreeQuestion || gSpec.isFreeQuestion);
    if (isFree) return 'ฟรี (ทุกข้อถูก)';

    var qType = String(qp.questionType || item.questionType || 'SINGLE_CHOICE').toUpperCase();
    var opts = Array.isArray(qp.options) ? qp.options : [];

    if (qType === 'COMPLEX_MULTIPLE_CHOICE') {
      var map = gSpec.statementTruthMap || {};
      if (opts.length === 0) return '-';
      return opts.map(function (o, idx) {
        var isTrue = map[o.optionId] !== undefined ? Boolean(map[o.optionId]) : Boolean(o.isCorrect || o.isCorrectPrivate);
        return (idx + 1) + ':' + (isTrue ? 'ใช่' : 'ไม่ใช่');
      }).join(', ');
    }

    if (opts.length > 0 && (qType === 'SINGLE_CHOICE' || qType === 'MULTIPLE_SELECT' || qType === 'TRUE_FALSE')) {
      var correctIds = Array.isArray(gSpec.correctOptionIds) ? gSpec.correctOptionIds : [];
      var correctKeys = Array.isArray(gSpec.correctOptionKeys) ? gSpec.correctOptionKeys : [];
      var hits = [];
      opts.forEach(function (o, idx) {
        var matched =
          Boolean(o.isCorrect) ||
          Boolean(o.isCorrectPrivate) ||
          Boolean(o.is_correct_private) ||
          (o.optionId && correctIds.indexOf(o.optionId) !== -1) ||
          (o.optionKey && correctKeys.indexOf(o.optionKey) !== -1);
        if (matched) {
          hits.push(getChoiceLabel(idx, cfg, o.optionKey).replace(/\.$/, ''));
        }
      });
      if (hits.length > 0) return hits.join(', ');
    }

    if (qType === 'NUMERIC_RESPONSE') {
      var numVal = gSpec.expectedNumericValue !== undefined ? gSpec.expectedNumericValue
        : (gSpec.numericValue !== undefined ? gSpec.numericValue : gSpec.correctNumber);
      if (numVal !== undefined && numVal !== null && numVal !== '') {
        var tol = Number(gSpec.toleranceAbs || gSpec.tolerance || 0);
        var uLbl = qp.unitLabel ? (' ' + qp.unitLabel) : '';
        return String(numVal) + (tol > 0 ? (' ± ' + tol) : '') + uLbl;
      }
    }

    if (qType === 'SHORT_ANSWER') {
      var acc = Array.isArray(gSpec.acceptedAnswers) ? gSpec.acceptedAnswers
        : (Array.isArray(gSpec.acceptedTexts) ? gSpec.acceptedTexts : []);
      var texts = acc.map(function (a) {
        return typeof a === 'string' ? a.trim() : (a && a.text ? String(a.text).trim() : '');
      }).filter(Boolean);
      if (texts.length > 0) return texts.join(' / ');
    }

    if (qType === 'WRITTEN_RESPONSE') {
      return 'อัตนัย (ตรวจโดยผู้สอน)';
    }

    return '-';
  }

  function buildAnswerKeyPagesHtml(examDto, cfg, startPageNum) {
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    var entries = [];
    var qNo = 0;
    sections.forEach(function (sec) {
      (sec.items || []).forEach(function (it) {
        qNo += 1;
        var ptsStr = it.isFreeQuestion ? 'ฟรี' : formatExactBp(it.pointsBp !== undefined ? it.pointsBp : 100);
        entries.push({
          num: qNo,
          ans: resolveCorrectAnswerDisplay(it, cfg),
          pts: ptsStr
        });
      });
    });

    if (entries.length === 0) return [];

    // Compact 2-column side-by-side grid: up to 50 questions (25 per column) cleanly per A4 page
    var PER_PAGE = 50;
    var pageChunks = [];
    for (var i = 0; i < entries.length; i += PER_PAGE) {
      pageChunks.push(entries.slice(i, i + PER_PAGE));
    }

    function renderSubTable(subEntries) {
      if (!subEntries || subEntries.length === 0) return '';
      var rowsHtml = subEntries.map(function (e) {
        return (
          '<tr>' +
          '<td class="pb-pdf-ak-col-num">' + e.num + '</td>' +
          '<td class="pb-pdf-ak-col-ans">' + escHtmlWithArabicSubSup(e.ans) + '</td>' +
          '<td class="pb-pdf-ak-col-pts">' + escHtml(e.pts) + '</td>' +
          '</tr>'
        );
      }).join('');
      return (
        '<table class="pb-pdf-ak-table">' +
        '<thead><tr><th class="pb-pdf-ak-col-num">ข้อที่</th><th class="pb-pdf-ak-col-ans">คำตอบที่ถูกต้อง</th><th class="pb-pdf-ak-col-pts">คะแนน</th></tr></thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
        '</table>'
      );
    }

    var totalAkPages = pageChunks.length;
    var totalScoreStr = formatExactBp(computeExactTotalPointsBp(examDto));

    return pageChunks.map(function (chunk, cIdx) {
      var splitAt = Math.ceil(chunk.length / 2);
      var leftEntries = chunk.slice(0, splitAt);
      var rightEntries = chunk.slice(splitAt);
      var pgLabel = totalAkPages > 1
        ? ('หน้าเฉลย ' + (cIdx + 1) + ' / ' + totalAkPages + ' (หน้า ' + (startPageNum + cIdx) + ')')
        : ('หน้า ' + (startPageNum + cIdx));
      return (
        '<section class="pb-pdf-page pb-pdf-tpl-' + cfg.template + ' pb-pdf-answer-key-page">' +
        '<div class="pb-pdf-ak-header">' +
        '<div><strong>เฉลยคำตอบ (สำหรับผู้สอน)</strong> — ' + escHtml(examDto.title || cfg.subjectName) + '</div>' +
        '<div>' + escHtml(pgLabel) + '</div>' +
        '</div>' +
        '<div class="pb-pdf-ak-submeta">จำนวนทั้งหมด ' + entries.length + ' ข้อ &nbsp;|&nbsp; คะแนนเต็ม ' + escHtml(totalScoreStr) + ' คะแนน</div>' +
        '<div class="pb-pdf-ak-grid' + (rightEntries.length === 0 ? ' is-single' : '') + '">' +
        '<div class="pb-pdf-ak-col">' + renderSubTable(leftEntries) + '</div>' +
        (rightEntries.length > 0 ? '<div class="pb-pdf-ak-col">' + renderSubTable(rightEntries) + '</div>' : '') +
        '</div>' +
        '</section>'
      );
    });
  }

  function buildWatermarkHtml(cfg, watermarkSrc) {
    if (!cfg.watermarkEnabled) return '';
    var opacity = (Math.max(4, Math.min(25, Number(cfg.watermarkOpacity) || 10)) / 100).toFixed(2);
    // When a watermark logo image is present, show ONLY the faint translucent logo (no duplicate text underneath)
    if (watermarkSrc) {
      return (
        '<div class="pb-pdf-watermark" style="opacity:' + opacity + ';" aria-hidden="true">' +
        '<img class="pb-pdf-wm-img" src="' + escHtml(watermarkSrc) + '" alt="" referrerpolicy="no-referrer"/>' +
        '</div>'
      );
    }
    var txt = cfg.watermarkText
      ? '<div class="pb-pdf-wm-text">' + escHtml(cfg.watermarkText) + '</div>'
      : '';
    return txt ? '<div class="pb-pdf-watermark" style="opacity:' + opacity + ';" aria-hidden="true">' + txt + '</div>' : '';
  }

  // ---- TEMPLATE 1: A-LEVEL (TCAS / ทปอ.) ----

  function buildAlevelDocumentHtml(examDto, cfg, assets, paged) {
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    var baseContentPages = paged.questionPages.length;
    var totalExamPages = 2 + baseContentPages; // Page 1 Cover + Page 2 Instructions + Page 3+ Questions
    var totalQuestions = paged.totalQuestions || Number(examDto.totalQuestionsCount) || 0;
    var exactTotalBp = computeExactTotalPointsBp(examDto);
    var fullScoreStr = formatExactBp(exactTotalBp);
    var durationMin = Number(cfg.durationMinutesOverride) > 0
      ? Number(cfg.durationMinutesOverride)
      : (Number(examDto.durationMinutes) || 90);
    var typeSummaryTh = buildQuestionTypeSummaryTh(examDto) || ('แบบปรนัย ' + totalQuestions + ' ข้อ');

    var sectionLinesHtml = sections.map(function (sec, idx) {
      var rng = paged.sectionPageRanges[idx];
      var pgRangeTxt = rng ? (' (หน้า ' + rng.start + (rng.end > rng.start ? '–' + rng.end : '') + ')') : '';
      var items = Array.isArray(sec.items) ? sec.items : [];
      var qCnt = items.length > 0 ? items.length : (Number(sec.sectionQuestionsCount) || 0);
      var secBp = 0;
      items.forEach(function (it) {
        var b = Number(it && it.pointsBp);
        if (isFinite(b) && b >= 0) secBp += Math.round(b);
      });
      if (secBp === 0 && Number(sec.sectionMaxPointsBp) > 0) secBp = Math.round(Number(sec.sectionMaxPointsBp));
      var ptsStr = formatExactBp(secBp);
      return (
        '<div class="pb-al-struct-line">' +
        '<strong>' + escHtml(sec.title || ('ตอนที่ ' + (idx + 1))) + '</strong>' +
        escHtml(pgRangeTxt) + ' &nbsp; จำนวน ' + qCnt + ' ข้อ &nbsp; คะแนนเต็ม ' + ptsStr + ' คะแนน' +
        '</div>'
      );
    }).join('');

    var coverRules = String(cfg.alevelCoverRules || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var coverRulesHtml = coverRules.map(function (r, idx) {
      return '<li><span class="pb-al-rule-num">' + (idx + 1) + '.</span><span>' + escHtml(r) + '</span></li>';
    }).join('');

    var copyrightHtml = String(cfg.copyrightNotice || '').split(/\r?\n/).map(function (l) {
      return '<div>' + escHtml(l.trim()) + '</div>';
    }).join('');

    var releaseHtml = String(cfg.releaseScheduleText || '').split(/\r?\n/).map(function (l) {
      return '<div>' + escHtml(l.trim()) + '</div>';
    }).join('');

    var logoImgTag = assets.logoSrc
      ? '<img class="pb-al-slot1-logo" src="' + escHtml(assets.logoSrc) + '" alt="Logo" referrerpolicy="no-referrer"/>'
      : '';
    var smallLogoTag = assets.logoSrc
      ? '<img class="pb-al-header-logo" src="' + escHtml(assets.logoSrc) + '" alt="Logo" referrerpolicy="no-referrer"/>'
      : '';

    // PAGE 1: COVER PAGE
    var page1 =
      '<section class="pb-pdf-page pb-pdf-tpl-alevel pb-al-cover-page">' +
      // Slot 1: Top Banner
      '<div class="pb-al-slot1-banner">' +
      '<div class="pb-al-slot1-left">' +
      (logoImgTag ? '<div class="pb-al-slot1-logo-wrap">' + logoImgTag + '</div>' : '') +
      '<div class="pb-al-slot1-titles">' +
      '<div class="pb-al-slot1-org">' + escHtml(cfg.bannerOrgName) + '</div>' +
      '<div class="pb-al-slot1-main">' + escHtml(cfg.bannerMainTitle) + '</div>' +
      '<div class="pb-al-slot1-round-pill">' + escHtml(cfg.bannerRoundText) + '</div>' +
      '</div>' +
      '</div>' +
      '<div class="pb-al-slot1-badge">' +
      '<div class="pb-al-slot1-badge-top">' + escHtml(cfg.bannerBadgeTop || 'TCAS') + '</div>' +
      '<div class="pb-al-slot1-badge-num">' + escHtml(cfg.bannerBadgeNum || '69') + '</div>' +
      '</div>' +
      '</div>' +

      // Student Information Fill Lines
      '<div class="pb-al-student-fields">' +
      '<div class="pb-al-field-row">' +
      '<span class="pb-al-field-lbl">ชื่อ–นามสกุล</span><span class="pb-al-dotline is-wide"></span>' +
      '<span class="pb-al-field-lbl">เลขที่นั่งสอบ</span><span class="pb-al-dotline"></span>' +
      '</div>' +
      '<div class="pb-al-field-row">' +
      '<span class="pb-al-field-lbl">สถานที่สอบ</span><span class="pb-al-dotline is-wide"></span>' +
      '<span class="pb-al-field-lbl">ห้องสอบ</span><span class="pb-al-dotline"></span>' +
      '</div>' +
      '</div>' +

      // Slot 2: Subject & Code Box
      '<div class="pb-al-slot2-row">' +
      '<span class="pb-al-badge-dark">A-Level</span>' +
      '<span class="pb-al-subject-prefix">วิชา</span>' +
      '<div class="pb-al-slot2-subject-box">' +
      '<span class="pb-al-subject-name">' + escHtml(cfg.subjectName) + '</span>' +
      '<span class="pb-al-subject-code">รหัสวิชา ' + escHtml(cfg.subjectCode) + '</span>' +
      '</div>' +
      '</div>' +

      // Slot 3: Author Box
      '<div class="pb-al-slot3-row">' +
      '<span class="pb-al-author-lbl">ข้อสอบโดย :</span>' +
      '<span class="pb-al-author-name">' + escHtml(cfg.authorText) + '</span>' +
      '</div>' +

      // Slot 4: Exam Structure Box
      '<div class="pb-al-slot4-box">' +
      '<div class="pb-al-set-pill">ชุดแบบทดสอบที่ ' + escHtml(cfg.setNumber || '1') + '</div>' +
      '<div class="pb-al-struct-headline">ข้อสอบมี ' + totalExamPages + ' หน้า &nbsp; จำนวน ' + totalQuestions + ' ข้อ &nbsp; คะแนนเต็ม ' + fullScoreStr + ' คะแนน &nbsp; <span style="white-space:nowrap;">เวลาสอบ ' + durationMin + ' นาที</span></div>' +
      (sectionLinesHtml || '') +
      '</div>' +

      // Exam Date & Time
      '<div class="pb-al-datetime-block">' +
      '<div>' + escHtml(cfg.examDateText) + '</div>' +
      '<div>' + escHtml(cfg.examTimeText) + '</div>' +
      '</div>' +

      // Rules Box + Side Tear Label
      '<div class="pb-al-rules-stage">' +
      '<div class="pb-al-rules-box">' +
      '<ol class="pb-al-rules-list">' + coverRulesHtml + '</ol>' +
      '</div>' +
      '<div class="pb-al-tear-note" aria-hidden="true">อย่าใช้มือแกะ • แกะปรุ เปิดกระดาษตามรอยปรุ</div>' +
      '</div>' +

      // Copyright Notice
      '<div class="pb-al-copyright">' + copyrightHtml + '</div>' +

      // Slot 5: Footer Bar (Balanced Barcode | Schedule + QR | Divider | Social)
      '<div class="pb-al-slot5-footer">' +
      '<div class="pb-al-f-barcode">' +
      buildCode39Svg(cfg.barcodeValue || cfg.subjectCode) +
      '<div class="pb-al-f-barcode-lbl">' + escHtml(cfg.barcodeValue || cfg.subjectCode) + '</div>' +
      '</div>' +
      '<div class="pb-al-f-center-group">' +
      '<div class="pb-al-f-schedule">' + releaseHtml + '</div>' +
      (cfg.qrUrl ? '<div class="pb-al-f-qr">' + buildQrCodeSvg(cfg.qrUrl) + '</div>' : '') +
      '</div>' +
      '<div class="pb-al-f-social">' +
      '<div class="pb-al-f-social-cap">' + escHtml(cfg.socialCaption || 'สอบถาม / อัปเดตข้อมูลได้ที่') + '</div>' +
      '<div class="pb-al-f-social-handle">' + buildFooterWebsiteLinkHtml(cfg.socialHandle) + '</div>' +
      '</div>' +
      '</div>' +
      '</section>';

    // PAGE 2: INSTRUCTIONS PAGE (คำอธิบายวิธีทำแบบทดสอบ)
    var instItems = String(cfg.alevelInstructions || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
    var instItem1 =
      'แบบทดสอบ รหัสวิชา ' + escHtml(cfg.subjectCode) + ' A-Level ' + escHtml(cfg.subjectName) +
      ' มี <strong>' + totalExamPages + ' หน้า</strong> มีทั้งหมด ' + Math.max(1, sections.length) + ' ตอน จำนวน <strong>' + totalQuestions + ' ข้อ</strong> ' +
      '(' + escHtml(typeSummaryTh) + ')' +
      '<br/>(คะแนนรวม <strong>' + fullScoreStr + ' คะแนน</strong> ให้<u>ทำข้อสอบทุกข้อ</u> ภายในเวลา <strong><u>' + durationMin + ' นาที</u></strong>)';

    var instListHtml =
      '<li><span class="pb-al-inst-num">1.</span><div>' + instItem1 + '</div></li>' +
      instItems.map(function (line, idx) {
        return '<li><span class="pb-al-inst-num">' + (idx + 2) + '.</span><div>' + escHtml(line) + '</div></li>';
      }).join('');

    var page2 =
      '<section class="pb-pdf-page pb-pdf-tpl-alevel pb-al-inst-page">' +
      '<div class="pb-al-inst-topbar">' +
      '<div class="pb-al-inst-logo">' + smallLogoTag + '</div>' +
      '<div class="pb-al-page-num">หน้าที่ &nbsp; 2</div>' +
      '</div>' +
      '<div class="pb-al-inst-frame">' +
      '<h2 class="pb-al-inst-title">คำอธิบายวิธีทำแบบทดสอบ</h2>' +
      '<ol class="pb-al-inst-list">' + instListHtml + '</ol>' +
      '</div>' +
      '<div class="pb-pdf-page-footer-marker">' + buildHexMarkerSvg() + '</div>' +
      '</section>';

    // PAGE 3+: QUESTION PAGES
    var wmHtml = buildWatermarkHtml(cfg, assets.watermarkSrc);
    var qPagesHtml = paged.questionPages.map(function (pgBlocks, pIdx) {
      var pgNum = 3 + pIdx;
      var innerHtml = pgBlocks.map(function (b) { return b.html; }).join('');
      return (
        '<section class="pb-pdf-page pb-pdf-tpl-alevel pb-al-q-page">' +
        wmHtml +
        '<header class="pb-al-running-header">' +
        '<div class="pb-al-rh-left">' +
        '<div class="pb-al-rh-subj">รหัสวิชา ' + escHtml(cfg.subjectCode) + ' ' + escHtml(cfg.subjectName) + '</div>' +
        '<div class="pb-al-rh-meta">' + escHtml(cfg.examDateText) + '</div>' +
        '</div>' +
        '<div class="pb-al-rh-center">' + smallLogoTag + '</div>' +
        '<div class="pb-al-rh-right">' +
        '<div class="pb-al-rh-pg">หน้าที่ ' + pgNum + '</div>' +
        '<div class="pb-al-rh-meta">' + escHtml(cfg.examTimeText) + '</div>' +
        '</div>' +
        '</header>' +
        '<div class="pb-pdf-q-flow">' + innerHtml + '</div>' +
        '<div class="pb-pdf-page-footer-marker">' + buildHexMarkerSvg() + '</div>' +
        '</section>'
      );
    });

    var allPages = [page1, page2].concat(qPagesHtml);
    if (cfg.cmaOmrSheet) {
      allPages = allPages.concat(
        buildConfiguredOmrSheetPagesHtml(
          examDto,
          totalQuestions,
          cfg,
          assets,
          wmHtml,
          allPages.length + 1,
          String(examDto.title || cfg.subjectName || 'A-Level')
        )
      );
    }
    if (cfg.includeAnswerKey || cfg.exportMode === 'answer_key') {
      allPages = allPages.concat(buildAnswerKeyPagesHtml(examDto, cfg, allPages.length + 1));
    }
    return {
      pagesHtml: allPages,
      totalPages: totalExamPages,
      contentPages: baseContentPages
    };
  }

  function buildFooterWebsiteLinkHtml(rawContact) {
    var txt = String(rawContact || '').trim();
    if (!txt) return '';
    var href = '';
    if (/^https?:\/\//i.test(txt)) {
      href = txt;
    } else if (/^[a-z0-9.-]+\.[a-z]{2,}(\/[^\s]*)?$/i.test(txt)) {
      href = 'https://' + txt;
    }
    if (href) {
      var display = txt.replace(/^https?:\/\//i, '').replace(/\/$/, '');
      return '<a class="pb-al-f-social-link" href="' + escHtml(href) + '" target="_blank" rel="noopener noreferrer">' + escHtml(display) + '</a>';
    }
    return escHtml(txt);
  }

  // ---- TEMPLATE 2: POSN (สอวน.) ----

  function buildPosnDocumentHtml(examDto, cfg, assets, paged) {
    var contentPages = paged.questionPages.length; // Excluding cover page!
    var totalQuestions = paged.totalQuestions || Number(examDto.totalQuestionsCount) || 0;
    var shapeClass = cfg.posnEmblemShape === 'circle'
      ? ' is-circle'
      : cfg.posnEmblemShape === 'square'
      ? ' is-square'
      : '';
    var logoImgTag = assets.logoSrc
      ? '<img class="pb-posn-emblem' + shapeClass + '" src="' + escHtml(assets.logoSrc) + '" alt="Emblem" referrerpolicy="no-referrer"/>'
      : '';

    var rawRuleBlocks = String(cfg.posnRules || '').split(/\n(?=\S)/).map(function (b) { return b.trim(); }).filter(Boolean);
    var rulesListHtml =
      '<li><span class="pb-posn-rnum">1.</span><div>ข้อสอบมี ' + contentPages + ' หน้า (ไม่รวมปก) จำนวน ' + totalQuestions + ' ข้อ</div></li>' +
      rawRuleBlocks.map(function (trimmed, idx) {
        var itemNum = idx + 2;
        var lines = trimmed.split(/\r?\n/);
        var first = escHtml(lines[0]).replace(/^วิธีตอบ(\s*)/, '<strong>วิธีตอบ</strong>$1');
        var isLastExitRule = (itemNum === rawRuleBlocks.length + 1) && /ห้ามนักเรียนออกจากห้องสอบ/.test(lines[0]);
        if (isLastExitRule || itemNum === 8) {
          first = '<span class="pb-posn-rule-underline">' + first + '</span>';
        }
        var subLines = lines.slice(1).map(function (sl) {
          return '<div class="pb-posn-rule-indent">' + escHtml(sl.trim()) + '</div>';
        }).join('');
        return '<li><span class="pb-posn-rnum">' + itemNum + '.</span><div>' + first + subLines + '</div></li>';
      }).join('');

    // PAGE 1: POSN COVER PAGE
    var page1 =
      '<section class="pb-pdf-page pb-pdf-tpl-posn pb-posn-cover-page">' +
      // Slot 1: Centered Emblem
      '<div class="pb-posn-slot1-emblem">' + logoImgTag + '</div>' +
      // Exam Title + Slot 3 Objective Box
      '<div class="pb-posn-main-title">' + escHtml(cfg.bannerMainTitle || ('ข้อสอบวิชา' + cfg.subjectName)) + '</div>' +
      '<div class="pb-posn-slot3-box">' + escHtml(cfg.posnObjectiveBox) + '</div>' +

      // Two-Column Metadata Block (Left: Student Info, Right: Slot 2 Subject/Code + Date/Time)
      '<div class="pb-posn-meta-grid">' +
      '<div class="pb-posn-meta-left">' +
      '<div class="pb-posn-m-row"><span class="pb-posn-m-lbl">ชื่อ–สกุล</span><span class="pb-posn-dotline"></span></div>' +
      '<div class="pb-posn-m-row"><span class="pb-posn-m-lbl">เลขประจำตัวสอบ</span><span class="pb-posn-dotline"></span></div>' +
      '<div class="pb-posn-m-row"><span class="pb-posn-m-lbl">สถานที่สอบ</span><span class="pb-posn-dotline"></span></div>' +
      '<div class="pb-posn-m-row"><span class="pb-posn-m-lbl">ห้องสอบ</span><span class="pb-posn-dotline"></span></div>' +
      '</div>' +
      '<div class="pb-posn-meta-right">' +
      '<div class="pb-posn-slot2-subject">ข้อสอบวิชา' + escHtml(cfg.subjectName) + '</div>' +
      '<div class="pb-posn-slot2-code">รหัสชุดวิชา ' + escHtml(cfg.subjectCode) + '</div>' +
      '<div class="pb-posn-slot2-date">สอบ' + escHtml(cfg.examDateText) + '</div>' +
      '<div class="pb-posn-slot2-time">' + escHtml(cfg.examTimeText) + '</div>' +
      '</div>' +
      '</div>' +

      // Slot 4: Instructions (คำชี้แจง)
      '<div class="pb-posn-slot4-instructions">' +
      '<div class="pb-posn-inst-heading">คำชี้แจง</div>' +
      '<ol class="pb-posn-rules-list">' + rulesListHtml + '</ol>' +
      '</div>' +
      '</section>';

    // PAGE 2+: QUESTION PAGES
    var wmHtml = buildWatermarkHtml(cfg, assets.watermarkSrc);
    var qPagesHtml = paged.questionPages.map(function (pgBlocks, pIdx) {
      var contentPgNo = pIdx + 1;
      var innerHtml = pgBlocks.map(function (b) { return b.html; }).join('');
      return (
        '<section class="pb-pdf-page pb-pdf-tpl-posn pb-posn-q-page">' +
        wmHtml +
        '<header class="pb-posn-running-header">' +
        '<div class="pb-posn-rh-left">ข้อสอบวิชา' + escHtml(cfg.subjectName) + ' &nbsp;|&nbsp; รหัสชุดวิชา ' + escHtml(cfg.subjectCode) + '</div>' +
        '<div class="pb-posn-rh-right">หน้า ' + contentPgNo + ' / ' + contentPages + '</div>' +
        '</header>' +
        '<div class="pb-pdf-q-flow">' + innerHtml + '</div>' +
        '</section>'
      );
    });

    var allPages = [page1].concat(qPagesHtml);
    if (cfg.cmaOmrSheet) {
      allPages = allPages.concat(
        buildConfiguredOmrSheetPagesHtml(
          examDto,
          totalQuestions,
          cfg,
          assets,
          wmHtml,
          allPages.length + 1,
          String(examDto.title || cfg.subjectName || 'POSN')
        )
      );
    }
    if (cfg.includeAnswerKey || cfg.exportMode === 'answer_key') {
      allPages = allPages.concat(buildAnswerKeyPagesHtml(examDto, cfg, contentPages + 1));
    }
    return {
      pagesHtml: allPages,
      totalPages: 1 + contentPages,
      contentPages: contentPages
    };
  }

  // ---- TEMPLATE 3: CMA / ศรว. (MEDICAL LICENSING & CLINICAL VIGNETTES) ----

  function renderCmaLabSubTable(rows) {
    return (
      '<table class="pb-cma-lab-table"><tbody>' +
      rows.map(function (r) {
        return (
          '<tr>' +
          '<td>' + r[0] + '</td>' +
          '<td class="pb-cma-lab-val">' + r[1] + '</td>' +
          '<td class="pb-cma-lab-unit">' + (r[2] || '') + '</td>' +
          '</tr>'
        );
      }).join('') +
      '</tbody></table>'
    );
  }

  function buildCmaLabChemInnerHtml(lang) {
    var isEn = String(lang || '').toLowerCase() === 'en';
    var col1 =
      '<div class="pb-cma-lab-col">' +
        '<div class="pb-cma-lab-sec-title">Renal Profile</div>' +
        renderCmaLabSubTable([
          ['BUN', '7 - 20', 'mg/dL'],
          ['Creatinine', '0.5 - 1.5', 'mg/dL']
        ]) +
        '<div class="pb-cma-lab-sec-title">Electrolytes</div>' +
        renderCmaLabSubTable([
          ['Sodium', '135 - 145', 'mEq/L'],
          ['Potassium', '3.5 - 5.0', 'mEq/L'],
          ['Chloride', '98 - 107', 'mEq/L'],
          ['Bicarbonate', '21 - 34', 'mEq/L']
        ]) +
        '<div class="pb-cma-lab-sec-title">Lipid Profile</div>' +
        renderCmaLabSubTable([
          ['Cholesterol', '100 - 200', 'mg/dL'],
          ['Triglyceride', '50 - 200', 'mg/dL'],
          ['HDL-Cholesterol', '35 - 100', 'mg/dL'],
          ['LDL-Cholesterol', '70 - 160', 'mg/dL']
        ]) +
      '</div>';

    var col2 =
      '<div class="pb-cma-lab-col">' +
        '<div class="pb-cma-lab-sec-title">Liver Function</div>' +
        renderCmaLabSubTable([
          ['Total bilirubin', '0.3 - 1.2', 'mg/dL'],
          ['Direct bilirubin', '0.0 - 0.5', 'mg/dL'],
          ['AST (SGOT)', '0 - 37', 'U/L'],
          ['ALT (SGLT)', '0 - 40', 'U/L'],
          ['ALP (Alkaline phosphatase)', '39 - 117', 'U/L'],
          ['Gamma GT (GGT)', '7 - 50', 'U/L'],
          ['Albumin', '3.5 - 5.5', 'g/dL'],
          ['Total protein', '6.6 - 8.7', 'g/dL']
        ]) +
        '<div class="pb-cma-lab-sec-title">Thyroid Function</div>' +
        renderCmaLabSubTable([
          ['T3', '80 - 180', 'ng/dL'],
          ['T4', '4.5 - 11.7', '&micro;g/dL'],
          ['TSH (Thyroid stimulating hormone)', '0.3 - 3.04', 'mIU/L'],
          ['Free T3', '2.3 - 4.2', 'pg/mL'],
          ['Free T4', '0.9 - 1.9', 'ng/dL']
        ]) +
      '</div>';

    var col3 =
      '<div class="pb-cma-lab-col">' +
        '<div class="pb-cma-lab-sec-title">Others</div>' +
        renderCmaLabSubTable([
          ['Glucose', '76 - 110', 'mg/dL'],
          ['HbA1C', '4.8 - 6.0', '%'],
          ['Calcium (total)', '8.1 - 10.4', 'mg/dL'],
          ['Phosphorus', '2.2 - 5.0', 'mg/dL'],
          ['Magnesium', '1.9 - 2.6', 'mg/dL'],
          ['Uric acid', '2.4 - 7.0', 'mg/dL'],
          ['CPK', '20 - 195', 'U/L'],
          ['Amylase', '0 - 220', 'U/L'],
          ['Lipase', '30 - 190', 'U/L'],
          ['Haptoglobin', '30 - 200', 'mg/dL'],
          ['LDH', '225 - 450', 'U/L']
        ]) +
        '<div class="pb-cma-lab-sec-title">Arterial blood gases</div>' +
        renderCmaLabSubTable([
          ['pH', '7.35 - 7.45', ''],
          ['pCO<sub>2</sub>', '35 - 45', 'mmHg'],
          ['pO<sub>2</sub>', '80 - 100', 'mmHg'],
          ['HCO<sub>3</sub>', '21 - 34', 'mEq/L']
        ]) +
      '</div>';

    return (
      '<div class="pb-cma-lab-wrap">' +
        '<div class="pb-cma-lab-main-header">' + (isEn ? 'Normal Reference Ranges for Laboratory Investigations' : 'ตารางแสดงชื่อและค่าปกติของการตรวจวิเคราะห์ทางห้องปฏิบัติการ') + '</div>' +
        '<div class="pb-cma-lab-sub-header">' + (isEn ? 'Clinical Chemistry' : 'การตรวจเคมีคลินิก') + '</div>' +
        '<div class="pb-cma-lab-grid-3col">' + col1 + col2 + col3 + '</div>' +
      '</div>'
    );
  }

  function buildCmaLabHemeInnerHtml(lang) {
    var isEn = String(lang || '').toLowerCase() === 'en';
    var leftCol =
      '<div class="pb-cma-lab-col">' +
        '<div class="pb-cma-lab-sec-title">Hematology &mdash; CBC</div>' +
        renderCmaLabSubTable([
          ['Hemoglobin', '12.0 - 18.0', 'g/dL'],
          ['Hematocrit', '36 - 52', '%'],
          ['Red blood cell count', '4.2 - 5.4 &times; 10<sup>6</sup>', '/cu.mm'],
          ['MCV', '80 - 99', 'fL'],
          ['MCH', '27 - 31', 'pg'],
          ['MCHC', '31 - 35', 'g/dL'],
          ['RDW', '11.6 - 14.5', '%'],
          ['Reticulocyte Count', '0.5 - 2', '%']
        ]) +
        '<div class="pb-cma-lab-sec-title">ESR &amp; CD4</div>' +
        renderCmaLabSubTable([
          ['ESR (female)', '0 - 20', 'mm/hr'],
          ['ESR (male)', '0 - 15', 'mm/hr'],
          ['CD4 T-lymphocyte', '24.10 - 50.70', '%'],
          ['CD4 T-lymphocyte (absolute)', '470 - 1404', '/cu.mm']
        ]) +
        '<div class="pb-cma-lab-sec-title">Cerebrospinal fluid</div>' +
        renderCmaLabSubTable([
          ['Sugar', '45 - 80', 'mg/dL'],
          ['Protein', '15 - 45', 'mg/dL'],
          ['Cell (mostly lymphocyte)', '0 - 5', '/cu.mm']
        ]) +
      '</div>';

    var rightCol =
      '<div class="pb-cma-lab-col">' +
        '<div class="pb-cma-lab-sec-title">Hematology &mdash; Differential &amp; Platelets</div>' +
        renderCmaLabSubTable([
          ['White blood cell count', '4,500 - 11,000', '/cu.mm'],
          ['Neutrophil', '40 - 74', '%'],
          ['Lymphocyte', '19 - 48', '%'],
          ['Monocyte', '3 - 9', '%'],
          ['Eosinophil', '0 - 7', '%'],
          ['Basophil', '0 - 1', '%'],
          ['Platelet count', '150,000 - 440,000', '/cu.mm']
        ]) +
        '<div class="pb-cma-lab-sec-title">Coagulation</div>' +
        renderCmaLabSubTable([
          ['Bleeding time', '2.5 - 7', 'min.'],
          ['Venous (whole blood) clotting time', '5 - 15', 'min.'],
          ['aPTT', '22 - 30', 'sec.'],
          ['PT', '10 - 13', 'sec.']
        ]) +
        '<div class="pb-cma-lab-sec-title">Serology</div>' +
        renderCmaLabSubTable([
          ['Anti-microsomal antibody', '&lt; 1:100', ''],
          ['PSA', '0 - 4', 'ng/ml']
        ]) +
        '<div class="pb-cma-lab-sec-title">Osmolality</div>' +
        renderCmaLabSubTable([
          ['Serum osmolality', '275 - 295', 'mOsm/kg'],
          ['Urine osmolality', '50 - 1,200', 'mOsm/kg']
        ]) +
      '</div>';

    return (
      '<div class="pb-cma-lab-wrap">' +
        '<div class="pb-cma-lab-main-header">' + (isEn ? 'Normal Reference Ranges for Laboratory Investigations (Continued)' : 'ตารางแสดงชื่อและค่าปกติของการตรวจวิเคราะห์ทางห้องปฏิบัติการ (ต่อ)') + '</div>' +
        '<div class="pb-cma-lab-grid-2col">' + leftCol + rightCol + '</div>' +
      '</div>'
    );
  }

  function buildCmaLabReferenceInnerHtml(lang) {
    return (
      '<section id="cma-lab-reference" class="pb-cma-lab-appendix-block">' +
      buildCmaLabChemInnerHtml(lang) +
      '<div style="height:14px;"></div>' +
      buildCmaLabHemeInnerHtml(lang) +
      '</section>'
    );
  }

  function buildCmaLabReferencePagesHtml(cfg, wmHtml, startPageNo, examTitleLabel) {
    var p1No = startPageNo;
    var p2No = startPageNo + 1;
    var pageChem =
      '<section class="pb-pdf-page pb-pdf-tpl-cma pb-cma-lab-page" id="cma-pdf-lab-reference">' +
      wmHtml +
      '<div class="pb-pdf-q-flow">' + buildCmaLabChemInnerHtml() + '</div>' +
      '<footer class="pb-cma-page-footer">' +
        '<span>' + escHtml(examTitleLabel) + ' &mdash; Laboratory Reference Values (1/2)</span>' +
        '<span>Page ' + p1No + '</span>' +
      '</footer>' +
      '</section>';

    var pageHeme =
      '<section class="pb-pdf-page pb-pdf-tpl-cma pb-cma-lab-page">' +
      wmHtml +
      '<div class="pb-pdf-q-flow">' + buildCmaLabHemeInnerHtml() + '</div>' +
      '<footer class="pb-cma-page-footer">' +
        '<span>' + escHtml(examTitleLabel) + ' &mdash; Laboratory Reference Values (2/2)</span>' +
        '<span>Page ' + p2No + '</span>' +
      '</footer>' +
      '</section>';

    return [pageChem, pageHeme];
  }

  function extractOrderedExamItemsForOmr(examDto) {
    var out = [null]; // 1-indexed
    var sections = Array.isArray(examDto && examDto.sections) ? examDto.sections : [];
    sections.forEach(function (sec) {
      var items = Array.isArray(sec && sec.items) ? sec.items : [];
      items.forEach(function (it) {
        if (it) out.push(it);
      });
    });
    return out;
  }

  function resolveItemMcqShadedIndexSet(item) {
    var shaded = Object.create(null);
    var qp = item && item.questionPreview ? item.questionPreview : null;
    if (!qp) return shaded;
    var gSpec = (qp.privateGradingData && qp.privateGradingData.gradingSpec) || qp.gradingSpecPrivate || {};
    var opts = Array.isArray(qp.options) ? qp.options : [];
    var correctIds = Array.isArray(gSpec.correctOptionIds) ? gSpec.correctOptionIds : [];
    var correctKeys = Array.isArray(gSpec.correctOptionKeys) ? gSpec.correctOptionKeys : [];
    opts.forEach(function (o, idx) {
      var matched =
        Boolean(o && o.isCorrect) ||
        Boolean(o && o.isCorrectPrivate) ||
        Boolean(o && o.is_correct_private) ||
        Boolean(o && o.optionId && correctIds.indexOf(o.optionId) !== -1) ||
        Boolean(o && o.optionKey && correctKeys.indexOf(o.optionKey) !== -1);
      if (matched) shaded[idx + 1] = true;
    });
    return shaded;
  }

  function resolveItemComplexSubTruths(item, minCount) {
    var fallbackCount = Math.max(2, Number(minCount) || 3);
    var qp = item && item.questionPreview ? item.questionPreview : null;
    var qType = qp ? String(qp.questionType || item.questionType || '').toUpperCase() : '';
    if (!qp || qType !== 'COMPLEX_MULTIPLE_CHOICE' || !Array.isArray(qp.options) || qp.options.length === 0) {
      var blanks = [];
      for (var b = 0; b < fallbackCount; b++) blanks.push(null);
      return blanks;
    }
    var gSpec = (qp.privateGradingData && qp.privateGradingData.gradingSpec) || qp.gradingSpecPrivate || {};
    var map = gSpec.statementTruthMap || {};
    return qp.options.map(function (o) {
      if (!o) return false;
      return map[o.optionId] !== undefined
        ? Boolean(map[o.optionId])
        : Boolean(o.isCorrect || o.isCorrectPrivate || o.is_correct_private);
    });
  }

  function buildOmrBubbleSvg(content, opts) {
    var o = opts || {};
    var shaded = Boolean(o.shaded);
    var mark = o.mark || ''; // 'cross' | 'check' | ''
    var sizeClass = o.sizeClass ? (' ' + o.sizeClass) : '';
    var fill = shaded ? '#0F172A' : '#FFFFFF';
    var stroke = '#0F172A';
    var textColor = shaded ? '#FFFFFF' : '#0F172A';
    var inner = '';

    if (mark === 'cross') {
      inner =
        '<path d="M8.2 8.2 L15.8 15.8 M15.8 8.2 L8.2 15.8" ' +
        'stroke="#0F172A" stroke-width="1.9" stroke-linecap="round" fill="none"/>';
    } else if (mark === 'check') {
      inner =
        '<path d="M7.2 12.6 L10.6 16.0 L17.0 8.6" ' +
        'stroke="#0F172A" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>';
    } else if (content !== undefined && content !== null && String(content) !== '') {
      inner =
        '<text x="12" y="12.2" text-anchor="middle" dominant-baseline="central" ' +
        'font-family="Arial, Helvetica, \'Liberation Sans\', sans-serif" ' +
        'font-size="12.2" font-weight="700" fill="' + textColor + '">' +
        escHtml(String(content)) +
        '</text>';
    }

    return (
      '<svg class="pb-omr-bubble-svg' + sizeClass + (shaded ? ' is-shaded' : '') + '" ' +
        'viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">' +
        '<circle cx="12" cy="12" r="10.4" fill="' + fill + '" stroke="' + stroke + '" stroke-width="1.6"/>' +
        inner +
      '</svg>'
    );
  }

  function buildOmrComplexCardHtml(cq, truths, shadeKey, itemObj) {
    var list = Array.isArray(truths) ? truths : [];
    var isMany = list.length >= 6;
    var qp = itemObj && itemObj.questionPreview ? itemObj.questionPreview : null;
    var gSpec = (qp && qp.privateGradingData && qp.privateGradingData.gradingSpec) || (qp && qp.gradingSpecPrivate) || {};
    var cmcRule = String((qp && qp.complexScoringRule) || gSpec.scoringRule || '').trim().toUpperCase();
    var rawPass = (qp && qp.complexMinCorrectToPass !== undefined && qp.complexMinCorrectToPass !== null && String(qp.complexMinCorrectToPass).trim() !== '')
      ? qp.complexMinCorrectToPass
      : gSpec.minCorrectToPass;
    var passBadge = '';
    if (cmcRule === 'MIN_CORRECT_THRESHOLD' && list.length > 0) {
      var pVal = parseInt(rawPass, 10);
      if (isFinite(pVal) && pVal >= 1) {
        passBadge = ' &bull; ผ่าน &ge;' + Math.max(1, Math.min(list.length, pVal)) + '/' + list.length;
      }
    }

    if (isMany) {
      var subCells = [];
      for (var mi = 0; mi < list.length; mi++) {
        var mTruth = list[mi];
        var mYes = shadeKey && mTruth === true;
        var mNo = shadeKey && mTruth === false;
        subCells.push(
          '<div class="pb-al-omr-complex-subcell">' +
            '<span class="pb-al-omr-complex-subno">' + cq + '.' + (mi + 1) + '</span>' +
            '<span class="pb-al-omr-yn-cell is-compact">' +
              buildOmrBubbleSvg('1', { shaded: mYes }) +
              '<span>ใช่</span>' +
            '</span>' +
            '<span class="pb-al-omr-yn-cell is-compact">' +
              buildOmrBubbleSvg('2', { shaded: mNo }) +
              '<span>ไม่ใช่</span>' +
            '</span>' +
          '</div>'
        );
      }
      return (
        '<div class="pb-al-omr-complex-card is-many-stmts">' +
          '<div class="pb-al-omr-complex-head">' +
            '<span>ข้อที่ ' + cq + ' (' + list.length + ' ข้อย่อย)</span>' +
            '<span style="font-size:8pt;color:#334155;">1 = ใช่ &bull; 2 = ไม่ใช่' + passBadge + '</span>' +
          '</div>' +
          '<div class="pb-al-omr-complex-2col">' + subCells.join('') + '</div>' +
        '</div>'
      );
    }

    var subRows = [];
    for (var si = 0; si < list.length; si++) {
      var truthVal = list[si];
      var shadeYes = shadeKey && truthVal === true;
      var shadeNo = shadeKey && truthVal === false;
      subRows.push(
        '<tr>' +
          '<td style="font-weight:700;width:11mm;font-variant-numeric:tabular-nums;">' + cq + '.' + (si + 1) + '</td>' +
          '<td style="text-align:center;">' +
            '<span class="pb-al-omr-yn-cell">' +
              buildOmrBubbleSvg('1', { shaded: shadeYes }) +
              '<span>ใช่ (Yes)</span>' +
            '</span>' +
          '</td>' +
          '<td style="text-align:center;">' +
            '<span class="pb-al-omr-yn-cell">' +
              buildOmrBubbleSvg('2', { shaded: shadeNo }) +
              '<span>ไม่ใช่ (No)</span>' +
            '</span>' +
          '</td>' +
        '</tr>'
      );
    }
    return (
      '<div class="pb-al-omr-complex-card">' +
        '<div class="pb-al-omr-complex-head">' +
          '<span>ข้อที่ ' + cq + '</span>' +
          '<span style="font-size:8.2pt;color:#334155;">1 = ใช่ &bull; 2 = ไม่ใช่' + passBadge + '</span>' +
        '</div>' +
        '<table class="pb-al-omr-complex-table"><tbody>' + subRows.join('') + '</tbody></table>' +
      '</div>'
    );
  }

  function buildOmrComplexLegendLine(entries) {
    var list = Array.isArray(entries) ? entries : [];
    if (list.length === 0) return 'ต้องระบายให้ครบทุกข้อย่อยของแต่ละข้อ';
    var firstLen = list[0].truths.length;
    var allSame = list.every(function (e) { return e.truths.length === firstLen; });
    if (allSame && firstLen >= 2) {
      return 'ต้องระบายให้ครบทั้ง ' + firstLen + ' ข้อย่อย (.1–.' + firstLen + ')';
    }
    return 'ต้องระบายให้ครบทุกข้อย่อยของแต่ละข้อ';
  }

  function formatOmrComplexRangeLabel(entries) {
    var list = Array.isArray(entries) ? entries : [];
    if (list.length === 0) return 'ข้อที่ 36 – 40';
    var nums = list.map(function (e) { return e.qNum; });
    if (nums.length === 1) return 'ข้อที่ ' + nums[0];
    var isContiguous = true;
    for (var i = 1; i < nums.length; i++) {
      if (nums[i] !== nums[i - 1] + 1) { isContiguous = false; break; }
    }
    if (isContiguous) return 'ข้อที่ ' + nums[0] + ' – ' + nums[nums.length - 1];
    return 'ข้อที่ ' + nums.join(', ');
  }

  function buildOmrTimingTrackHtml(extraClass) {
    var marks = ['<span class="pb-al-omr-tmark is-corner"></span>'];
    for (var i = 0; i < 18; i++) {
      marks.push('<span class="pb-al-omr-tmark"></span>');
    }
    marks.push('<span class="pb-al-omr-tmark is-corner"></span>');
    return '<div class="pb-al-omr-timing-track' + (extraClass ? ' ' + extraClass : '') + '" aria-hidden="true">' + marks.join('') + '</div>';
  }

  function buildAlevelOmrSheetPagesHtml(examDto, cfg, assets, wmHtml, startPageNo, examTitleLabel) {
    var shadeKey = Boolean(cfg.exportMode === 'answer_key' || cfg.includeAnswerKey);
    var itemByNum = extractOrderedExamItemsForOmr(examDto);
    var logoImgHtml = (assets && assets.logoSrc)
      ? '<img class="pb-al-omr-logo" src="' + escHtml(assets.logoSrc) + '" alt="Logo" referrerpolicy="no-referrer"/>'
      : '';
    var subjLabel = escHtml(cfg.subjectName || examTitleLabel || 'ชีววิทยา');
    var codeLabel = escHtml(cfg.subjectCode || (examDto && examDto.examCode) || '66');

    // Detect actual MCQ / Complex structure so POSN & 4-choice exams render exact counts & choices
    var actualComplexEntries = [];
    var actualMcqNums = [];
    var detectedMaxChoices = 0;
    for (var ciScan = 1; ciScan < itemByNum.length; ciScan++) {
      var candItem = itemByNum[ciScan];
      var candQp = candItem && candItem.questionPreview ? candItem.questionPreview : null;
      var candType = candQp ? String(candQp.questionType || candItem.questionType || '').toUpperCase() : '';
      if (candType === 'COMPLEX_MULTIPLE_CHOICE') {
        actualComplexEntries.push({
          qNum: ciScan,
          item: candItem,
          truths: resolveItemComplexSubTruths(candItem, 3)
        });
      } else {
        actualMcqNums.push(ciScan);
        var optLen = candQp && Array.isArray(candQp.options) ? candQp.options.length : 0;
        if (optLen > detectedMaxChoices) detectedMaxChoices = optLen;
      }
    }

    var isPosnTpl = Boolean(cfg && cfg.template === 'posn');
    var hasRealItems = itemByNum.length > 1;
    var useDynamicLayout = isPosnTpl || (hasRealItems && actualComplexEntries.length === 0 && detectedMaxChoices > 0 && detectedMaxChoices <= 4);

    var mcqChoiceCount = useDynamicLayout
      ? (detectedMaxChoices > 0 && detectedMaxChoices <= 4 ? 4 : 5)
      : 5;

    var mcqNumList = [];
    if (useDynamicLayout && actualMcqNums.length > 0) {
      mcqNumList = actualMcqNums.slice();
    } else {
      for (var dmq = 1; dmq <= 35; dmq++) mcqNumList.push(dmq);
    }

    var complexEntries = actualComplexEntries.slice();
    if (!useDynamicLayout && complexEntries.length === 0) {
      for (var cqDef = 36; cqDef <= 40; cqDef++) {
        complexEntries.push({
          qNum: cqDef,
          item: itemByNum[cqDef] || null,
          truths: resolveItemComplexSubTruths(itemByNum[cqDef], 3)
        });
      }
    }

    var mcqStartNum = mcqNumList.length > 0 ? mcqNumList[0] : 1;
    var mcqEndNum = mcqNumList.length > 0 ? mcqNumList[mcqNumList.length - 1] : 35;
    var hasComplexPart = complexEntries.length > 0;
    var complexRangeLbl = formatOmrComplexRangeLabel(complexEntries);
    var complexLegendLine = buildOmrComplexLegendLine(complexEntries);

    // Left Side: 8-digit Seat Number OMR Grid (0-9)
    var seatWriteCells = [];
    for (var sw = 0; sw < 8; sw++) {
      seatWriteCells.push('<th class="pb-al-omr-seat-write"></th>');
    }
    var seatDigitRows = [];
    for (var dg = 0; dg <= 9; dg++) {
      var dCells = [];
      for (var sc = 0; sc < 8; sc++) {
        dCells.push('<td>' + buildOmrBubbleSvg(dg, { shaded: false }) + '</td>');
      }
      seatDigitRows.push('<tr>' + dCells.join('') + '</tr>');
    }

    var leftColHtml =
      '<div class="pb-al-omr-left-col">' +
        '<div class="pb-al-omr-box">' +
          '<div class="pb-al-omr-brand-head">' +
            logoImgHtml +
            '<div>' +
              '<div class="pb-al-omr-sheet-title">กระดาษคำตอบ (Answer Sheet)</div>' +
              '<div class="pb-al-omr-sheet-sub">วิชา <strong>' + subjLabel + '</strong> &bull; รหัส <strong>' + codeLabel + '</strong></div>' +
              (shadeKey ? '<div class="pb-al-omr-answerkey-badge">[เฉลยกระดาษคำตอบ / Answer Key]</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="pb-al-omr-fill-line"><strong>ชื่อ–สกุล</strong><span class="pb-al-omr-dots"></span></div>' +
          '<div class="pb-al-omr-fill-line"><strong>เลขประจำตัวประชาชน</strong><span class="pb-al-omr-dots"></span></div>' +
          '<div class="pb-al-omr-fill-line"><strong>สถานที่สอบ</strong><span class="pb-al-omr-dots"></span></div>' +
          '<div class="pb-al-omr-fill-line"><strong>ห้องสอบ</strong><span class="pb-al-omr-dots"></span><strong>ที่นั่ง</strong><span class="pb-al-omr-dots"></span></div>' +
          '<div class="pb-al-omr-fill-line"><strong>ลายมือชื่อผู้เข้าสอบ</strong><span class="pb-al-omr-dots"></span></div>' +
        '</div>' +

        '<div class="pb-al-omr-box">' +
          '<div class="pb-al-omr-sec-bar"><span>เลขที่นั่งสอบ (Seat No.)</span><span>8 หลัก</span></div>' +
          '<table class="pb-al-omr-seat-table">' +
            '<thead><tr>' + seatWriteCells.join('') + '</tr></thead>' +
            '<tbody>' + seatDigitRows.join('') + '</tbody>' +
          '</table>' +
        '</div>' +

        '<div class="pb-al-omr-box" style="flex:1 1 auto;display:flex;flex-direction:column;justify-content:space-between;gap:2mm;">' +
          '<div>' +
            '<div class="pb-al-omr-sec-bar"><span>คำแนะนำการระบายคำตอบ</span><span>ดินสอ 2B</span></div>' +
            '<div style="font-size:9.2pt;line-height:1.34;margin-top:1.6mm;">' +
              '<div>1. ระบาย <strong>ข้อที่ 0</strong> เพื่อระบุชุดแบบทดสอบก่อนเริ่มทำข้อสอบ</div>' +
              '<div>2. ใช้ดินสอดำ <strong>2B</strong> ระบายวงกลมให้ดำเข้มเต็มวง ห้ามระบายนอกวง</div>' +
              '<div>3. ตอนที่ 1 (ข้อ ' + mcqStartNum + '–' + mcqEndNum + '): เลือกคำตอบข้อละ 1 ตัวเลือก (1–' + mcqChoiceCount + ')</div>' +
              (hasComplexPart
                ? '<div>4. ตอนที่ 2 (' + escHtml(complexRangeLbl) + '): ระบาย <strong>1 = ใช่ (Yes)</strong> หรือ <strong>2 = ไม่ใช่ (No)</strong> ให้ครบทุกข้อย่อย</div>'
                : '') +
              '<div class="pb-al-omr-legend-row">' +
                '<span class="pb-al-omr-legend-item"><span>ถูกต้อง:</span>' + buildOmrBubbleSvg('', { shaded: true }) + '</span>' +
                '<span class="pb-al-omr-legend-item"><span>ไม่ถูกต้อง:</span>' + buildOmrBubbleSvg('', { mark: 'cross' }) + buildOmrBubbleSvg('', { mark: 'check' }) + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div style="display:flex;align-items:center;justify-content:space-between;gap:2mm;padding-top:1.5mm;border-top:0.8px dashed #CBD5E1;">' +
            buildCode39Svg(cfg.barcodeValue || codeLabel || '66') +
            '<span style="font-size:8.5pt;color:#475569;font-weight:700;">Page ' + startPageNo + '</span>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Right Side Section 1: Question 0 (Test Version / รหัสชุดข้อสอบ)
    var q0ChoiceList = (cfg && cfg.enableSetCodeQ0)
      ? (Array.isArray(cfg.setCodeChoices) && cfg.setCodeChoices.length >= 2 ? cfg.setCodeChoices.map(String) : ['1', '2'])
      : ['1', '2', '3', '4'];
    var activeSetStr = String((cfg && (cfg.expectedSetCode || cfg.setNumber)) || '1').trim();
    var q0OptsHtml = q0ChoiceList.map(function (verVal) {
      var q0Shaded = shadeKey && String(verVal) === activeSetStr;
      return (
        '<div class="pb-al-omr-q0-opt">' +
          buildOmrBubbleSvg(verVal, { shaded: q0Shaded }) +
          '<span>ชุดที่ ' + escHtml(verVal) + ' (Set ' + escHtml(verVal) + ')</span>' +
        '</div>'
      );
    });

    // Right Side Section 2: Multiple-Choice Questions split across 3 balanced columns
    var mcqSlices = [];
    if (!useDynamicLayout) {
      mcqSlices = [mcqNumList.slice(0, 12), mcqNumList.slice(12, 24), mcqNumList.slice(24, 35)];
    } else {
      var perColMcq = Math.max(1, Math.ceil(mcqNumList.length / 3));
      for (var mc = 0; mc < 3; mc++) {
        var sl = mcqNumList.slice(mc * perColMcq, (mc + 1) * perColMcq);
        if (sl.length > 0) mcqSlices.push(sl);
      }
    }
    var choiceHeadCells = ['<th>ข้อ</th>'];
    for (var chH = 1; chH <= mcqChoiceCount; chH++) {
      choiceHeadCells.push('<th>' + chH + '</th>');
    }
    var mcqColsHtml = mcqSlices.map(function (qNumsSlice) {
      var trs = [];
      for (var qi = 0; qi < qNumsSlice.length; qi++) {
        var q = qNumsSlice[qi];
        var shadedMap = shadeKey ? resolveItemMcqShadedIndexSet(itemByNum[q]) : {};
        var cells = ['<td class="pb-al-omr-mcq-qno">' + q + '</td>'];
        for (var ch = 1; ch <= mcqChoiceCount; ch++) {
          cells.push('<td>' + buildOmrBubbleSvg(ch, { shaded: Boolean(shadedMap[ch]) }) + '</td>');
        }
        trs.push('<tr>' + cells.join('') + '</tr>');
      }
      return (
        '<table class="pb-al-omr-mcq-table">' +
          '<thead><tr>' + choiceHeadCells.join('') + '</tr></thead>' +
          '<tbody>' + trs.join('') + '</tbody>' +
        '</table>'
      );
    }).join('');

    // Right Side Section 3: Complex-Type Questions (only rendered when complexEntries.length > 0)
    var totalComplexSubRows = 0;
    var maxComplexSubRows = 0;
    complexEntries.forEach(function (ce) {
      var ln = ce.truths.length;
      totalComplexSubRows += ln;
      if (ln > maxComplexSubRows) maxComplexSubRows = ln;
    });
    var needsContinuationPage = hasComplexPart && (maxComplexSubRows > 5 || totalComplexSubRows > 18 || complexEntries.length > 5);

    var legendCardHtml =
      '<div class="pb-al-omr-complex-card pb-al-omr-complex-legend" style="display:flex;flex-direction:column;justify-content:center;padding:2mm 2.5mm;background:transparent;">' +
        '<div style="font-size:9.2pt;font-weight:700;color:#065F46;margin-bottom:1mm;">เกณฑ์การระบายตอนที่ 2 (' + escHtml(complexRangeLbl) + ')</div>' +
        '<div style="font-size:8.6pt;line-height:1.32;color:#1E293B;">' +
          '<div>&bull; ระบาย <strong>วงกลม 1</strong> เมื่อข้อความย่อย <strong>"ใช่" (Yes)</strong></div>' +
          '<div>&bull; ระบาย <strong>วงกลม 2</strong> เมื่อข้อความย่อย <strong>"ไม่ใช่" (No)</strong></div>' +
          '<div>&bull; ' + escHtml(complexLegendLine) + '</div>' +
        '</div>' +
      '</div>';

    var rightColComplexSectionHtml = '';
    var continuationPagesHtml = [];

    if (!hasComplexPart) {
      rightColComplexSectionHtml = '';
    } else if (!needsContinuationPage) {
      var inlineCardsHtml = complexEntries.map(function (ce) {
        return buildOmrComplexCardHtml(ce.qNum, ce.truths, shadeKey, ce.item);
      });
      inlineCardsHtml.push(legendCardHtml);
      rightColComplexSectionHtml =
        '<div class="pb-al-omr-box" style="flex:1 1 auto;">' +
          '<div class="pb-al-omr-sec-bar is-accent">' +
            '<span>ตอนที่ 2 : แบบเชิงซ้อน (' + escHtml(complexRangeLbl) + ' | Complex Yes/No)</span>' +
            '<span>1 = ใช่ (Yes) &nbsp;|&nbsp; 2 = ไม่ใช่ (No)</span>' +
          '</div>' +
          '<div class="pb-al-omr-complex-grid">' + inlineCardsHtml.join('') + '</div>' +
        '</div>';
    } else {
      var contStartNo = startPageNo + 1;
      rightColComplexSectionHtml =
        '<div class="pb-al-omr-box" style="flex:1 1 auto;display:flex;flex-direction:column;justify-content:center;gap:2mm;background:transparent;">' +
          '<div class="pb-al-omr-sec-bar is-accent">' +
            '<span>ตอนที่ 2 : แบบเชิงซ้อน (' + escHtml(complexRangeLbl) + ' | Complex Yes/No)</span>' +
            '<span>ต่อหน้าถัดไป (Page ' + contStartNo + ')</span>' +
          '</div>' +
          '<div style="font-size:9.2pt;line-height:1.4;color:#1E293B;padding:1.5mm 1mm;">' +
            '<div>ข้อสอบตอนที่ 2 มีจำนวนข้อย่อยมากเพื่อความคมชัดในการระบาย โปรดระบายคำตอบตอนที่ 2 (' + escHtml(complexRangeLbl) + ') ในกระดาษคำตอบหน้าถัดไป (<strong>Page ' + contStartNo + '</strong>)</div>' +
            '<div style="margin-top:1mm;color:#065F46;font-weight:700;">&bull; ' + escHtml(complexLegendLine) + '</div>' +
          '</div>' +
        '</div>';

      // Chunk Complex MCQ cards cleanly across A4 continuation pages so no bubbles ever clip
      var MAX_ROW_UNITS_PER_CONT_PAGE = 30;
      var contChunks = [];
      var curChunk = [];
      var curUnits = 0;
      for (var ck = 0; ck < complexEntries.length; ck++) {
        var entry = complexEntries[ck];
        var lenE = entry.truths.length;
        // Full-width 2-col card for >= 6 stmts uses ceil(len/2) + 2.4 row units; standard 1-col card (2 per row) uses (len + 2) * 0.55
        var estUnits = lenE >= 6 ? (Math.ceil(lenE / 2) + 2.6) : ((lenE + 2.2) * 0.55);
        if (curChunk.length > 0 && (curUnits + estUnits) > MAX_ROW_UNITS_PER_CONT_PAGE) {
          contChunks.push(curChunk);
          curChunk = [];
          curUnits = 0;
        }
        curChunk.push(entry);
        curUnits += estUnits;
      }
      if (curChunk.length > 0) contChunks.push(curChunk);

      contChunks.forEach(function (chunkEntries, chunkIdx) {
        var pageNumCont = contStartNo + chunkIdx;
        var chunkRangeLbl = formatOmrComplexRangeLabel(chunkEntries);
        var chunkCardsHtml = chunkEntries.map(function (ce) {
          return buildOmrComplexCardHtml(ce.qNum, ce.truths, shadeKey, ce.item);
        });
        if (chunkIdx === contChunks.length - 1) {
          chunkCardsHtml.push(legendCardHtml);
        }
        continuationPagesHtml.push(
          '<section class="pb-pdf-page pb-pdf-tpl-' + escHtml(cfg.template || 'alevel') + ' pb-al-omr-page pb-al-omr-page-cont">' +
            wmHtml +
            buildOmrTimingTrackHtml('') +
            '<div class="pb-al-omr-cont-body">' +
              '<div class="pb-al-omr-box pb-al-omr-cont-header">' +
                '<div class="pb-al-omr-brand-head" style="margin-bottom:1.2mm;padding-bottom:1.2mm;">' +
                  logoImgHtml +
                  '<div style="flex:1 1 auto;">' +
                    '<div class="pb-al-omr-sheet-title">กระดาษคำตอบ ตอนที่ 2 (Answer Sheet &mdash; Complex Yes/No)</div>' +
                    '<div class="pb-al-omr-sheet-sub">วิชา <strong>' + subjLabel + '</strong> &bull; รหัส <strong>' + codeLabel + '</strong>' +
                      (shadeKey ? ' &bull; <strong style="color:#065F46;">[เฉลย / Answer Key]</strong>' : '') +
                    '</div>' +
                  '</div>' +
                  '<span style="font-size:8.8pt;font-weight:700;color:#475569;">Page ' + pageNumCont + '</span>' +
                '</div>' +
                '<div class="pb-al-omr-cont-id-row">' +
                  '<div class="pb-al-omr-fill-line"><strong>ชื่อ–สกุล</strong><span class="pb-al-omr-dots"></span></div>' +
                  '<div class="pb-al-omr-fill-line" style="flex:0 0 42%;"><strong>เลขที่นั่งสอบ</strong><span class="pb-al-omr-dots"></span><strong>ชุดที่</strong><span class="pb-al-omr-dots" style="max-width:14mm;"></span></div>' +
                '</div>' +
              '</div>' +
              '<div class="pb-al-omr-box" style="flex:1 1 auto;">' +
                '<div class="pb-al-omr-sec-bar is-accent">' +
                  '<span>ตอนที่ 2 : แบบเชิงซ้อน (' + escHtml(chunkRangeLbl) + ' | Complex Yes/No)</span>' +
                  '<span>1 = ใช่ (Yes) &nbsp;|&nbsp; 2 = ไม่ใช่ (No)</span>' +
                '</div>' +
                '<div class="pb-al-omr-complex-grid is-cont-grid">' + chunkCardsHtml.join('') + '</div>' +
              '</div>' +
            '</div>' +
            buildOmrTimingTrackHtml('is-bottom') +
          '</section>'
        );
      });
    }

    var rightColHtml =
      '<div class="pb-al-omr-right-col">' +
        '<div class="pb-al-omr-box">' +
          '<div class="pb-al-omr-sec-bar">' +
            '<span>ข้อที่ 0 : ระบายชุดแบบทดสอบ (Question 0 &mdash; Test Version)</span>' +
            '<span>ต้องระบายทุกครั้ง</span>' +
          '</div>' +
          '<div class="pb-al-omr-q0-row">' + q0OptsHtml.join('') + '</div>' +
        '</div>' +

        '<div class="pb-al-omr-box"' + (!hasComplexPart ? ' style="flex:1 1 auto;"' : '') + '>' +
          '<div class="pb-al-omr-sec-bar">' +
            '<span>ตอนที่ 1 : แบบปรนัย ' + mcqChoiceCount + ' ตัวเลือก (ข้อที่ ' + mcqStartNum + ' – ' + mcqEndNum + ' | Multiple-Choice ' + mcqStartNum + '–' + mcqEndNum + ')</span>' +
            '<span>เลือก 1 คำตอบ</span>' +
          '</div>' +
          '<div class="pb-al-omr-mcq-3col">' + mcqColsHtml + '</div>' +
        '</div>' +

        rightColComplexSectionHtml +
      '</div>';

    var pageHtml =
      '<section class="pb-pdf-page pb-pdf-tpl-' + escHtml(cfg.template || 'alevel') + ' pb-al-omr-page">' +
        wmHtml +
        buildOmrTimingTrackHtml('') +
        '<div class="pb-al-omr-body-split">' +
          leftColHtml +
          rightColHtml +
        '</div>' +
        buildOmrTimingTrackHtml('is-bottom') +
      '</section>';

    return [pageHtml].concat(continuationPagesHtml);
  }

  function buildConfiguredOmrSheetPagesHtml(examDto, totalQuestions, cfg, assets, wmHtml, startPageNo, examTitleLabel) {
    if (cfg && cfg.omrLayout === 'standard') {
      return buildCmaOmrSheetPagesHtml(examDto, totalQuestions, cfg, wmHtml, startPageNo, examTitleLabel);
    }
    return buildAlevelOmrSheetPagesHtml(examDto, cfg, assets, wmHtml, startPageNo, examTitleLabel);
  }

  function buildCmaOmrSheetPagesHtml(examDto, totalQuestions, cfg, wmHtml, startPageNo, examTitleLabel) {
    var shadeKey = Boolean(cfg && (cfg.exportMode === 'answer_key' || cfg.includeAnswerKey));
    var itemByNum = extractOrderedExamItemsForOmr(examDto);
    var actualItemCount = Math.max(0, itemByNum.length - 1);
    var count = actualItemCount > 0 ? actualItemCount : Math.max(10, Number(totalQuestions) || 50);

    var mcqNums = [];
    var complexEntriesCma = [];
    for (var qScan = 1; qScan <= count; qScan++) {
      var itC = itemByNum[qScan];
      var qpC = itC && itC.questionPreview ? itC.questionPreview : null;
      var qTypeC = qpC ? String(qpC.questionType || itC.questionType || '').toUpperCase() : '';
      if (qTypeC === 'COMPLEX_MULTIPLE_CHOICE') {
        complexEntriesCma.push({
          qNum: qScan,
          item: itC,
          truths: resolveItemComplexSubTruths(itC, 3)
        });
      } else {
        mcqNums.push(qScan);
      }
    }

    var cols = [];
    if (mcqNums.length > 0) {
      var mcqShown = mcqNums.slice(0, 100);
      var perCol = Math.max(1, Math.ceil(mcqShown.length / 4));
      for (var c = 0; c < 4; c++) {
        var sliceQ = mcqShown.slice(c * perCol, (c + 1) * perCol);
        if (sliceQ.length === 0) break;
        var trs = [];
        for (var si = 0; si < sliceQ.length; si++) {
          var q = sliceQ[si];
          var shaded = shadeKey ? resolveItemMcqShadedIndexSet(itemByNum[q]) : {};
          trs.push(
            '<tr>' +
            '<td style="font-weight:700;">' + q + '</td>' +
            '<td>' + buildOmrBubbleSvg('1', { shaded: Boolean(shaded[1]) }) + '</td>' +
            '<td>' + buildOmrBubbleSvg('2', { shaded: Boolean(shaded[2]) }) + '</td>' +
            '<td>' + buildOmrBubbleSvg('3', { shaded: Boolean(shaded[3]) }) + '</td>' +
            '<td>' + buildOmrBubbleSvg('4', { shaded: Boolean(shaded[4]) }) + '</td>' +
            '<td>' + buildOmrBubbleSvg('5', { shaded: Boolean(shaded[5]) }) + '</td>' +
            '</tr>'
          );
        }
        cols.push(
          '<table class="pb-cma-omr-print-table">' +
          '<thead><tr><th>ข้อ</th><th>1</th><th>2</th><th>3</th><th>4</th><th>5</th></tr></thead>' +
          '<tbody>' + trs.join('') + '</tbody>' +
          '</table>'
        );
      }
    }
    var cmaQ0BannerHtml = '';
    if (cfg && cfg.enableSetCodeQ0) {
      var cmaQ0Choices = Array.isArray(cfg.setCodeChoices) && cfg.setCodeChoices.length >= 2 ? cfg.setCodeChoices.map(String) : ['1', '2'];
      var cmaActiveSet = String((cfg.expectedSetCode || cfg.setNumber) || '1').trim();
      var cmaQ0Bubbles = cmaQ0Choices.map(function (cv) {
        var isSh = shadeKey && cv === cmaActiveSet;
        return '<span style="display:inline-flex;align-items:center;gap:1.5mm;margin-right:14px;font-weight:700;line-height:1.1;">' + buildOmrBubbleSvg(cv, { shaded: isSh }) + '<span>ชุดที่ ' + escHtml(cv) + ' (Set ' + escHtml(cv) + ')</span></span>';
      }).join('');
      cmaQ0BannerHtml =
        '<div class="pb-cma-cover-banner" style="margin-bottom:8px;background:#FEFCE8;border-color:#D97706;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">' +
            '<strong>ข้อที่ 0 : รหัสชุดข้อสอบ (Question 0 &mdash; Exam Set Code):</strong>' +
            '<div>' + cmaQ0Bubbles + '</div>' +
          '</div>' +
        '</div>';
    }

    var pagesOut = [];
    var cmaComplexInlineHtml = '';
    var cmaComplexContPages = [];
    if (complexEntriesCma.length > 0) {
      var cmaRangeLbl = formatOmrComplexRangeLabel(complexEntriesCma);
      var cmaLegendLine = buildOmrComplexLegendLine(complexEntriesCma);
      var cmaTotSub = complexEntriesCma.reduce(function (acc, e) { return acc + e.truths.length; }, 0);
      var cmaMaxSub = complexEntriesCma.reduce(function (acc, e) { return Math.max(acc, e.truths.length); }, 0);

      var MAX_CMA_UNITS = 28;
      var cmaChunks = [];
      var cmaCur = [];
      var cmaUnits = 0;
      for (var cmi = 0; cmi < complexEntriesCma.length; cmi++) {
        var ceC = complexEntriesCma[cmi];
        var uC = ceC.truths.length >= 6 ? (Math.ceil(ceC.truths.length / 2) + 2.6) : ((ceC.truths.length + 2.2) * 0.55);
        if (cmaCur.length > 0 && (cmaUnits + uC) > MAX_CMA_UNITS) {
          cmaChunks.push(cmaCur);
          cmaCur = [];
          cmaUnits = 0;
        }
        cmaCur.push(ceC);
        cmaUnits += uC;
      }
      if (cmaCur.length > 0) cmaChunks.push(cmaCur);

      function buildCmaComplexContPageHtml(chEntries, pNoC) {
        var chRange = formatOmrComplexRangeLabel(chEntries);
        var chCards = chEntries.map(function (ce) {
          return buildOmrComplexCardHtml(ce.qNum, ce.truths, shadeKey, ce.item);
        });
        return (
          '<section class="pb-pdf-page pb-pdf-tpl-cma pb-cma-omr-page pb-al-omr-page-cont">' +
            wmHtml +
            '<div class="pb-pdf-q-flow">' +
              '<div class="pb-cma-doc-title">กระดาษคำตอบ แบบเชิงซ้อน (Complex Yes/No OMR) &mdash; ' + escHtml(examTitleLabel) + '</div>' +
              '<div class="pb-cma-cover-banner" style="margin-bottom:8px;">' +
                '<div class="pb-cma-cover-examinee-grid">' +
                  '<div><strong>ชื่อ–นามสกุล:</strong> ......................................................</div>' +
                  '<div><strong>เลขประจำตัวสอบ:</strong> ....................................</div>' +
                  '<div><strong>เลขที่นั่งสอบ:</strong> ........................</div>' +
                '</div>' +
              '</div>' +
              '<div class="pb-al-omr-box">' +
                '<div class="pb-al-omr-sec-bar is-accent">' +
                  '<span>แบบเชิงซ้อน (' + escHtml(chRange) + ' | Complex Yes/No)</span>' +
                  '<span>' + escHtml(cmaLegendLine) + '</span>' +
                '</div>' +
                '<div class="pb-al-omr-complex-grid is-cont-grid">' + chCards.join('') + '</div>' +
              '</div>' +
            '</div>' +
            '<footer class="pb-cma-page-footer">' +
              '<span>' + escHtml(examTitleLabel) + ' &mdash; OMR Answer Sheet (Complex Yes/No)</span>' +
              '<span>Page ' + pNoC + '</span>' +
            '</footer>' +
          '</section>'
        );
      }

      if (mcqNums.length === 0) {
        // 100% Complex MCQ exam: put chunk 0 on Page 1 and chunk 1..n on sequential continuation pages
        var firstChunk = cmaChunks[0] || [];
        var firstRangeLbl = formatOmrComplexRangeLabel(firstChunk);
        var firstCards = firstChunk.map(function (ce) {
          return buildOmrComplexCardHtml(ce.qNum, ce.truths, shadeKey, ce.item);
        });
        cmaComplexInlineHtml =
          '<div class="pb-al-omr-box" style="margin-top:8px;">' +
            '<div class="pb-al-omr-sec-bar is-accent">' +
              '<span>แบบเชิงซ้อน (' + escHtml(firstRangeLbl) + ' | Complex Yes/No)</span>' +
              '<span>' + escHtml(cmaLegendLine) + '</span>' +
            '</div>' +
            '<div class="pb-al-omr-complex-grid is-cont-grid">' + firstCards.join('') + '</div>' +
          '</div>';
        for (var ciCont = 1; ciCont < cmaChunks.length; ciCont++) {
          cmaComplexContPages.push(buildCmaComplexContPageHtml(cmaChunks[ciCont], startPageNo + ciCont));
        }
      } else {
        var cmaNeedsSeparate = mcqNums.length > 24 || cmaTotSub > 12 || cmaMaxSub >= 6;
        if (!cmaNeedsSeparate) {
          var cmaInlineCards = complexEntriesCma.map(function (ce) {
            return buildOmrComplexCardHtml(ce.qNum, ce.truths, shadeKey, ce.item);
          });
          cmaComplexInlineHtml =
            '<div class="pb-al-omr-box" style="margin-top:8px;">' +
              '<div class="pb-al-omr-sec-bar is-accent">' +
                '<span>แบบเชิงซ้อน (' + escHtml(cmaRangeLbl) + ' | Complex Yes/No)</span>' +
                '<span>' + escHtml(cmaLegendLine) + '</span>' +
              '</div>' +
              '<div class="pb-al-omr-complex-grid is-cont-grid">' + cmaInlineCards.join('') + '</div>' +
            '</div>';
        } else {
          cmaChunks.forEach(function (chEntries, chIdx) {
            cmaComplexContPages.push(buildCmaComplexContPageHtml(chEntries, startPageNo + 1 + chIdx));
          });
        }
      }
    }

    var pageOmr =
      '<section class="pb-pdf-page pb-pdf-tpl-cma pb-cma-omr-page">' +
      wmHtml +
      '<div class="pb-pdf-q-flow">' +
        '<div class="pb-cma-doc-title">กระดาษคำตอบ (OMR Answer Sheet) &mdash; ' + escHtml(examTitleLabel) + '</div>' +
        '<div class="pb-cma-cover-banner" style="margin-bottom:8px;">' +
          '<div class="pb-cma-cover-examinee-grid">' +
            '<div><strong>ชื่อ–นามสกุล:</strong> ......................................................</div>' +
            '<div><strong>เลขประจำตัวสอบ:</strong> ....................................</div>' +
            '<div><strong>เลขที่นั่งสอบ:</strong> ........................</div>' +
          '</div>' +
        '</div>' +
        cmaQ0BannerHtml +
        (cols.length > 0 ? '<div class="pb-cma-omr-print-grid">' + cols.join('') + '</div>' : '') +
        cmaComplexInlineHtml +
      '</div>' +
      '<footer class="pb-cma-page-footer">' +
        '<span>' + escHtml(examTitleLabel) + ' &mdash; OMR Answer Sheet</span>' +
        '<span>Page ' + startPageNo + '</span>' +
      '</footer>' +
      '</section>';
    pagesOut.push(pageOmr);
    return pagesOut.concat(cmaComplexContPages);
  }

  function buildCmaDocumentHtml(examDto, cfg, assets, paged) {
    var totalQuestions = paged.totalQuestions || Number(examDto && examDto.totalQuestionsCount) || 0;
    var examTitle = String((examDto && examDto.title) || cfg.bannerMainTitle || cfg.subjectName || 'Medical Examination').trim();
    var durationMin = Number(cfg.durationMinutesOverride) > 0
      ? Number(cfg.durationMinutesOverride)
      : (Number(examDto && examDto.durationMinutes) || 90);
    var wmHtml = buildWatermarkHtml(cfg, assets.watermarkSrc);
    var includeLab = cfg.cmaIncludeLab !== false;

    var labJumpLineHtml = includeLab
      ? '<div class="pb-cma-lab-link-line">The normal range of laboratory investigations (<a href="#cma-pdf-lab-reference" class="pb-cma-lab-jump-link">click here</a>).</div>'
      : '';

    var optionalCoverBoxHtml = '';
    if (cfg.cmaCoverHeader) {
      var logoImg = assets.logoSrc
        ? '<img class="pb-cma-cover-logo" src="' + escHtml(assets.logoSrc) + '" alt="Logo" referrerpolicy="no-referrer"/>'
        : '';
      optionalCoverBoxHtml =
        '<div class="pb-cma-cover-banner">' +
          '<div class="pb-cma-cover-top">' +
            '<div class="pb-cma-cover-brand">' +
              logoImg +
              '<div>' +
                '<div style="font-weight:700;font-size:11.5pt;">' + escHtml(cfg.bannerOrgName || 'ศูนย์ประเมินและรับรองความรู้ความสามารถในการประกอบวิชาชีพเวชกรรม (ศรว.)') + '</div>' +
                '<div>รหัสชุดข้อสอบ: <strong>' + escHtml(cfg.subjectCode || examDto.examCode || 'CMA-01') + '</strong> &nbsp;|&nbsp; <span style="white-space:nowrap;">เวลาสอบ ' + durationMin + ' นาที</span> &nbsp;|&nbsp; ' + escHtml(cfg.examDateText) + '</div>' +
              '</div>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:8px;">' +
              buildCode39Svg(cfg.barcodeValue || cfg.subjectCode || 'CMA01') +
              (cfg.qrUrl ? buildQrCodeSvg(cfg.qrUrl) : '') +
            '</div>' +
          '</div>' +
          '<div class="pb-cma-cover-examinee-grid">' +
            '<div><strong>ชื่อ–นามสกุล:</strong> .....................................................</div>' +
            '<div><strong>เลขประจำตัวสอบ:</strong> ...................................</div>' +
            '<div><strong>เลขที่นั่งสอบ:</strong> .......................</div>' +
          '</div>' +
        '</div>';
    }

    var studentReviewHeaderHtml = '';
    if (cfg.exportMode === 'student_review' && state.studentReview) {
      var sr = state.studentReview;
      studentReviewHeaderHtml =
        '<div class="pb-cma-cover-banner" style="background:#ECFDF5;border-color:#059669;">' +
          '<div style="font-weight:700;color:#065F46;margin-bottom:3px;">Student Examination Review Summary</div>' +
          '<div class="pb-cma-cover-examinee-grid">' +
            '<div><strong>Examinee:</strong> ' + escHtml(sr.studentName || '-') + '</div>' +
            '<div><strong>Score:</strong> ' + escHtml(sr.scoreLabel || '-') + (sr.percentageLabel ? ' (' + escHtml(sr.percentageLabel) + ')' : '') + '</div>' +
            '<div><strong>Status:</strong> ' + escHtml(sr.passedLabel || 'Submitted') + '</div>' +
          '</div>' +
        '</div>';
    }

    var qPagesHtml = paged.questionPages.map(function (pgBlocks, pIdx) {
      var pgNum = pIdx + 1;
      var innerHtml = pgBlocks.map(function (b) { return b.html; }).join('');
      var topHeadHtml = pIdx === 0
        ? (
            optionalCoverBoxHtml +
            studentReviewHeaderHtml +
            '<div class="pb-cma-doc-title">' + escHtml(examTitle) + ' (' + totalQuestions + ' items)</div>' +
            labJumpLineHtml
          )
        : labJumpLineHtml;

      return (
        '<section class="pb-pdf-page pb-pdf-tpl-cma pb-cma-q-page">' +
        wmHtml +
        '<div class="pb-pdf-q-flow">' + topHeadHtml + innerHtml + '</div>' +
        '<footer class="pb-cma-page-footer">' +
          '<span>' + escHtml(examTitle) + ' (' + totalQuestions + ' items)</span>' +
          '<span>Page ' + pgNum + '</span>' +
        '</footer>' +
        '</section>'
      );
    });

    var allPages = qPagesHtml.slice();
    if (includeLab) {
      allPages = allPages.concat(buildCmaLabReferencePagesHtml(cfg, wmHtml, allPages.length + 1, examTitle));
    }
    if (cfg.cmaOmrSheet) {
      allPages = allPages.concat(buildConfiguredOmrSheetPagesHtml(examDto, totalQuestions, cfg, assets, wmHtml, allPages.length + 1, examTitle));
    }
    var baseExamPages = allPages.length;
    if (cfg.includeAnswerKey || cfg.exportMode === 'answer_key') {
      allPages = allPages.concat(buildAnswerKeyPagesHtml(examDto, cfg, allPages.length + 1));
    }
    return {
      pagesHtml: allPages,
      totalPages: baseExamPages,
      contentPages: qPagesHtml.length
    };
  }

  // ==================== MODAL UI, LIVE PREVIEW & PRINT ====================

  function setFontStatusPill(fontRes) {
    var pill = document.getElementById('pdf-export-font-status');
    if (!pill) return;
    if (!fontRes) {
      pill.className = 'badge';
      pill.textContent = 'Checking private fonts...';
      return;
    }
    var dispName = fontRes.displayLabel || fontRes.family;
    if (!fontRes.usedFallback) {
      pill.className = 'badge badge-ok';
      pill.textContent = dispName + ' loaded (' + fontRes.loadedCount + '/' + fontRes.totalCount + ' weights — Arabic numerals)';
      pill.title = fontRes.usedBundled
        ? 'Loaded bundled Arabic-numeral ' + dispName + ' web fonts (immune to THSarabunIT9 Thai-digit substitution).'
        : 'Custom .woff2 web fonts loaded via Supabase signed URLs.';
    } else {
      pill.className = 'badge badge-incomplete';
      pill.textContent = 'Fallback font active — upload ' + dispName + ' .woff2 to private-fonts';
      pill.title = (fontRes.errors || []).join('\n');
    }
  }

  function syncTemplateFieldVisibility(tpl) {
    var activeTpl = (tpl === 'posn' || tpl === 'cma') ? tpl : 'alevel';
    var scopedEls = document.querySelectorAll('[data-pdf-tpl-only]');
    for (var i = 0; i < scopedEls.length; i++) {
      var allowed = String(scopedEls[i].getAttribute('data-pdf-tpl-only') || '').split(/\s+/);
      scopedEls[i].classList.toggle('hidden', allowed.indexOf(activeTpl) === -1);
    }

    var btnAl = document.getElementById('btn-pdf-tpl-alevel');
    var btnPosn = document.getElementById('btn-pdf-tpl-posn');
    var btnCma = document.getElementById('btn-pdf-tpl-cma');
    if (btnAl) {
      btnAl.classList.toggle('is-active', activeTpl === 'alevel');
      btnAl.setAttribute('aria-pressed', activeTpl === 'alevel' ? 'true' : 'false');
    }
    if (btnPosn) {
      btnPosn.classList.toggle('is-active', activeTpl === 'posn');
      btnPosn.setAttribute('aria-pressed', activeTpl === 'posn' ? 'true' : 'false');
    }
    if (btnCma) {
      btnCma.classList.toggle('is-active', activeTpl === 'cma');
      btnCma.setAttribute('aria-pressed', activeTpl === 'cma' ? 'true' : 'false');
    }
  }

  function populateFormFromConfig(cfg) {
    function setVal(id, v) {
      var el = document.getElementById(id);
      if (el) el.value = v === undefined || v === null ? '' : toArabicNumerals(String(v));
    }
    function setChk(id, b) {
      var el = document.getElementById(id);
      if (el) el.checked = Boolean(b);
    }
    syncTemplateFieldVisibility(cfg.template);
    setVal('select-pdf-export-mode', cfg.exportMode || 'clean');
    setChk('chk-pdf-cma-include-lab', cfg.cmaIncludeLab !== false);
    setChk('chk-pdf-cma-cover-header', Boolean(cfg.cmaCoverHeader));
    setChk('chk-pdf-cma-omr-sheet', cfg.cmaOmrSheet !== false);
    setVal('select-pdf-omr-layout', cfg.omrLayout || 'alevel');
    setVal('input-pdf-logo-url', cfg.logoUrl);
    setVal('input-pdf-banner-org', cfg.bannerOrgName);
    setVal('input-pdf-banner-title', cfg.bannerMainTitle);
    setVal('input-pdf-banner-round', cfg.bannerRoundText);
    setVal('input-pdf-badge-top', cfg.bannerBadgeTop);
    setVal('input-pdf-badge-num', cfg.bannerBadgeNum);
    setVal('select-pdf-posn-emblem-shape', cfg.posnEmblemShape || 'auto');
    setChk('chk-pdf-watermark-enabled', cfg.watermarkEnabled);
    setVal('input-pdf-watermark-url', cfg.watermarkUrl);
    setVal('input-pdf-watermark-text', cfg.watermarkText);
    setVal('input-pdf-watermark-opacity', cfg.watermarkOpacity);
    var opLbl = document.getElementById('label-pdf-watermark-opacity');
    if (opLbl) opLbl.textContent = String(cfg.watermarkOpacity) + '%';

    setVal('input-pdf-subject-name', cfg.subjectName);
    setVal('input-pdf-subject-code', cfg.subjectCode);
    setVal('input-pdf-exam-date', cfg.examDateText);
    setVal('input-pdf-exam-time', cfg.examTimeText);
    setVal('select-pdf-choice-style', cfg.choiceStyle || 'AUTO');
    setChk('chk-pdf-include-q0', cfg.includeQuestionZero);

    setVal('input-pdf-author', cfg.authorText);
    setVal('input-pdf-posn-objective', cfg.posnObjectiveBox);

    setVal('input-pdf-set-number', cfg.setNumber);
    setVal('input-pdf-duration-override', cfg.durationMinutesOverride);
    setVal('textarea-pdf-alevel-cover-rules', cfg.alevelCoverRules);
    setVal('textarea-pdf-alevel-instructions', cfg.alevelInstructions);
    setVal('textarea-pdf-posn-rules', cfg.posnRules);
    setVal('textarea-pdf-copyright', cfg.copyrightNotice);

    setVal('input-pdf-barcode', cfg.barcodeValue);
    setVal('textarea-pdf-release-schedule', cfg.releaseScheduleText);
    setVal('input-pdf-qr-url', cfg.qrUrl);
    setVal('input-pdf-social-handle', cfg.socialHandle);
    setChk('chk-pdf-include-answer-key', cfg.includeAnswerKey);
  }

  function readConfigFromForm() {
    var prev = state.config || {};
    function getVal(id, fb) {
      var el = document.getElementById(id);
      return toArabicNumerals(el ? String(el.value || '') : (fb || ''));
    }
    function getChk(id, fb) {
      var el = document.getElementById(id);
      return el ? Boolean(el.checked) : Boolean(fb);
    }
    var op = Number(getVal('input-pdf-watermark-opacity', '10'));
    var activeTpl = (prev.template === 'posn' || prev.template === 'cma') ? prev.template : 'alevel';
    return {
      template: activeTpl,
      exportMode: getVal('select-pdf-export-mode', prev.exportMode || 'clean') || 'clean',
      cmaIncludeLab: getChk('chk-pdf-cma-include-lab', prev.cmaIncludeLab !== false),
      cmaCoverHeader: getChk('chk-pdf-cma-cover-header', Boolean(prev.cmaCoverHeader)),
      cmaOmrSheet: getChk('chk-pdf-cma-omr-sheet', prev.cmaOmrSheet !== false),
      omrLayout: getVal('select-pdf-omr-layout', prev.omrLayout || 'alevel') || 'alevel',
      enableSetCodeQ0: Boolean(prev.enableSetCodeQ0),
      setCodeChoices: Array.isArray(prev.setCodeChoices) && prev.setCodeChoices.length >= 2 ? prev.setCodeChoices : ['1', '2'],
      expectedSetCode: String(prev.expectedSetCode || ''),
      logoUrl: sanitizeLegacyLogoUrl(getVal('input-pdf-logo-url').trim()),
      bannerOrgName: getVal('input-pdf-banner-org').trim(),
      bannerMainTitle: getVal('input-pdf-banner-title').trim(),
      bannerRoundText: getVal('input-pdf-banner-round').trim(),
      bannerBadgeTop: getVal('input-pdf-badge-top').trim(),
      bannerBadgeNum: getVal('input-pdf-badge-num').trim(),
      posnEmblemShape: getVal('select-pdf-posn-emblem-shape', 'auto'),
      watermarkEnabled: getChk('chk-pdf-watermark-enabled', true),
      watermarkUrl: getVal('input-pdf-watermark-url').trim(),
      watermarkText: getVal('input-pdf-watermark-text').trim(),
      watermarkOpacity: isFinite(op) ? Math.max(4, Math.min(25, Math.round(op))) : 10,
      subjectName: getVal('input-pdf-subject-name').trim(),
      subjectCode: getVal('input-pdf-subject-code').trim(),
      examDateText: getVal('input-pdf-exam-date').trim(),
      examTimeText: getVal('input-pdf-exam-time').trim(),
      choiceStyle: getVal('select-pdf-choice-style', 'AUTO'),
      includeQuestionZero: getChk('chk-pdf-include-q0', true),
      authorText: getVal('input-pdf-author').trim(),
      posnObjectiveBox: getVal('input-pdf-posn-objective').trim(),
      setNumber: getVal('input-pdf-set-number').trim() || '1',
      durationMinutesOverride: getVal('input-pdf-duration-override').trim(),
      alevelCoverRules: getVal('textarea-pdf-alevel-cover-rules'),
      alevelInstructions: getVal('textarea-pdf-alevel-instructions'),
      posnRules: getVal('textarea-pdf-posn-rules'),
      copyrightNotice: getVal('textarea-pdf-copyright'),
      barcodeValue: getVal('input-pdf-barcode').trim(),
      releaseScheduleText: getVal('textarea-pdf-release-schedule'),
      qrUrl: getVal('input-pdf-qr-url').trim(),
      socialHandle: getVal('input-pdf-social-handle').trim(),
      socialCaption: prev.socialCaption || 'สอบถาม / อัปเดตข้อมูลได้ที่',
      includeAnswerKey: getChk('chk-pdf-include-answer-key', false),
      fontSizePt: 16
    };
  }

  function applyPreviewZoom() {
    var stage = document.getElementById('pdf-export-preview-stage');
    var viewport = document.getElementById('pdf-export-preview-viewport');
    if (!stage || !viewport) return;
    var a4Px = mmToPx(210);
    var availW = Math.max(280, viewport.clientWidth - 40);
    var scale = 0.65;
    if (state.zoom === 'fit') {
      scale = Math.min(0.92, Math.max(0.32, availW / a4Px));
    } else {
      scale = Number(state.zoom) || 0.65;
    }
    stage.style.transform = 'scale(' + scale.toFixed(3) + ')';
    stage.style.transformOrigin = 'top center';
    // Adjust wrapper height so scrolling matches scaled height cleanly
    var unscaledH = stage.scrollHeight || 0;
    var scalerWrap = document.getElementById('pdf-export-preview-scaler');
    if (scalerWrap && unscaledH > 0) {
      scalerWrap.style.height = Math.ceil(unscaledH * scale + 36) + 'px';
    }
  }

  async function renderLivePreview(opt_reloadFonts) {
    if (!state.exam) return;
    state.config = readConfigFromForm();
    var cfg = state.config;
    var stage = document.getElementById('pdf-export-preview-stage');
    var countBadge = document.getElementById('pdf-export-page-count-badge');
    var slot4Meta = document.getElementById('pdf-export-slot4-auto-meta');

    try {
      if (opt_reloadFonts) {
        setFontStatusPill(null);
        var fontRes = await withTimeout(
          loadPrivateFonts(cfg.template),
          5000,
          { loadedCount: 0, totalCount: 0, family: 'Sarabun', displayLabel: 'Sarabun', usedFallback: true, errors: ['Font check timed out'] }
        );
        setFontStatusPill(fontRes);
      }

      var fallbackAssets = { logoUrl: sanitizeLegacyLogoUrl(cfg && cfg.logoUrl), watermarkUrl: '', fileUrlMap: {} };
      var assets = await withTimeout(preloadAllExamImageUrls(state.exam, cfg), 5000, fallbackAssets);
      var paged = paginateQuestionBlocks(state.exam, cfg, (assets && assets.fileUrlMap) || {});
      var built = cfg.template === 'cma'
        ? buildCmaDocumentHtml(state.exam, cfg, assets, paged)
        : (cfg.template === 'posn'
            ? buildPosnDocumentHtml(state.exam, cfg, assets, paged)
            : buildAlevelDocumentHtml(state.exam, cfg, assets, paged));

      state.lastPageCount = built.pagesHtml.length;
      state.lastContentPageCount = built.contentPages;
      state.lastPagesHtml = built.pagesHtml;

      if (stage) {
        if (built.pagesHtml.length > 0) {
          stage.innerHTML = built.pagesHtml.join('');
        } else {
          stage.innerHTML = '<div class="pb-pdf-empty-preview-card pb-inline-surface-box" style="border-radius:14px;padding:28px;max-width:520px;margin:32px auto;text-align:center;color:var(--pb-text-secondary, #334155);"><strong style="display:block;font-size:1rem;color:var(--pb-text-primary, #0F172A);margin-bottom:6px;">No Printable Pages Generated</strong><p style="margin:0;font-size:0.86rem;line-height:1.5;">Add at least one typed question or enable the OMR Answer Sheet option to preview printable A4 pages.</p></div>';
        }
      }
      if (countBadge) {
        countBadge.textContent = built.pagesHtml.length + ' A4 ' + (built.pagesHtml.length === 1 ? 'Page' : 'Pages');
      }
      if (slot4Meta) {
        var fullPts = formatExactBp(computeExactTotalPointsBp(state.exam));
        var dur = Number(cfg.durationMinutesOverride) > 0 ? Number(cfg.durationMinutesOverride) : (Number(state.exam.durationMinutes) || 90);
        slot4Meta.textContent =
          (cfg.template === 'posn'
            ? ('Auto: ' + built.contentPages + ' pages (excl. cover) • ')
            : ('Auto: ' + built.totalPages + ' pages total • ')) +
          paged.totalQuestions + ' questions • ' + fullPts + ' pts • ' + dur + ' min';
      }

      setTimeout(applyPreviewZoom, 30);
      return built;
    } catch (err) {
      setFontStatusPill({ loadedCount: 0, totalCount: 0, family: 'Sarabun', displayLabel: 'Fallback font', usedFallback: true, errors: [String((err && err.message) || err || 'Preview error')] });
      if (stage) {
        stage.innerHTML = '<div class="pb-pdf-empty-preview-card pb-inline-callout-danger" style="border-radius:14px;padding:24px;max-width:520px;margin:32px auto;text-align:center;"><strong style="display:block;font-size:0.98rem;margin-bottom:6px;color:inherit;">Unable to Render Live A4 Preview</strong><p style="margin:0;font-size:0.84rem;line-height:1.5;">' + escHtml((err && err.message) || 'Click Refresh Preview to try again.') + '</p></div>';
      }
      if (countBadge) countBadge.textContent = '0 A4 Pages';
      return { pagesHtml: [], totalPages: 0, contentPages: 0 };
    }
  }

  function schedulePreviewRefresh() {
    if (state.previewTimer) clearTimeout(state.previewTimer);
    state.previewTimer = setTimeout(function () {
      renderLivePreview(false).catch(function (e) {
        console.error('PDF preview refresh error:', e);
      });
    }, 180);
  }

  async function savePdfConfigToSupabase(silent) {
    if (!state.exam || !state.exam.examSetId) return;
    state.config = readConfigFromForm();
    var saveBtn = document.getElementById('btn-pdf-export-save-config');
    var statusEl = document.getElementById('pdf-export-save-status');
    if (saveBtn) saveBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Saving...';
    try {
      var token = resolveActiveAdminToken();
      if (global.PB_API && typeof global.PB_API.dispatchDirect === 'function') {
        // Prefer in-app RPC helper if exposed
        var res;
        if (typeof global.__pbRpcCallEnvelope === 'function') {
          res = await global.__pbRpcCallEnvelope('admin.exams.savePdfConfig', {
            examSetId: state.exam.examSetId,
            pdfConfig: state.config
          });
        } else {
          res = await global.PB_API.dispatchDirect({
            action: 'admin.exams.savePdfConfig',
            payload: { examSetId: state.exam.examSetId, pdfConfig: state.config },
            sessionToken: token
          });
          if (res && res.ok === false) throw new Error((res.error && res.error.message) || 'Save failed');
        }
        state.exam.pdfConfig = Object.assign({}, state.config);
        if (typeof state.onConfigSaved === 'function') {
          state.onConfigSaved(state.exam.examSetId, state.exam.pdfConfig);
        }
        if (statusEl) statusEl.textContent = 'Saved to Supabase';
        if (!silent && global.PBNotify && typeof global.PBNotify.toast === 'function') {
          global.PBNotify.toast('success', 'PDF Settings Saved', 'Template and Slots 1–5 saved for this exam.');
        }
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Save failed';
      if (!silent && global.PBNotify && typeof global.PBNotify.toast === 'function') {
        global.PBNotify.toast('danger', 'Failed to Save PDF Config', (err && err.message) || 'Unknown error.');
      }
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  }

  function waitForAllImages(rootEl) {
    var imgs = rootEl ? Array.prototype.slice.call(rootEl.querySelectorAll('img')) : [];
    if (imgs.length === 0) return Promise.resolve();
    return Promise.all(imgs.map(function (img) {
      return new Promise(function (resolve) {
        if (img.complete && img.naturalWidth > 0) return resolve();
        var done = false;
        var finish = function () { if (!done) { done = true; resolve(); } };
        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', finish, { once: true });
        setTimeout(finish, 4500);
      });
    }));
  }

  // ==================== NATIVE VECTOR PRINT WITH SAFE CLEANUP ====================

  function invokeDesktopNativePrintWithSafeCleanup(pdfTitle) {
    var originalTitle = document.title;
    document.title = pdfTitle;
    document.body.classList.add('pb-pdf-printing-active');
    var restored = false;
    var fallbackTimer = null;
    var onFocusCleanup = function () {
      setTimeout(cleanup, 350);
    };
    var cleanup = function () {
      if (restored) return;
      restored = true;
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      document.body.classList.remove('pb-pdf-printing-active');
      document.title = originalTitle;
      window.removeEventListener('afterprint', cleanup);
      window.removeEventListener('focus', onFocusCleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.addEventListener('focus', onFocusCleanup);
    fallbackTimer = setTimeout(cleanup, 60000);
    window.print();
  }

  async function triggerPrintExport() {
    if (!state.exam || state.isPrinting) return;
    state.isPrinting = true;
    var printBtn = document.getElementById('btn-pdf-export-print');
    var origHtml = printBtn ? printBtn.innerHTML : '';
    var exportOk = false;
    if (printBtn) {
      printBtn.disabled = true;
      if (global.PBUiUpgradeEngine && typeof global.PBUiUpgradeEngine.beginAsyncProgress === 'function') {
        global.PBUiUpgradeEngine.beginAsyncProgress(printBtn, 'Preparing PDF...');
      } else {
        printBtn.textContent = 'Preparing PDF...';
      }
    }

    try {
      // 1. Persist latest config quietly
      await savePdfConfigToSupabase(true);

      // 2. Ensure private web fonts are loaded & ready
      var fontRes = await loadPrivateFonts(state.config.template);
      setFontStatusPill(fontRes);
      if (document.fonts && document.fonts.ready) {
        await withTimeout(document.fonts.ready, 1500, null);
      }

      // 3. Re-measure & re-paginate with final loaded fonts for 100% accurate Slot 4 page counts
      var built = await renderLivePreview(false);

      // 4. Populate isolated #pb-pdf-print-root
      var printRoot = document.getElementById('pb-pdf-print-root');
      if (!printRoot) {
        printRoot = document.createElement('div');
        printRoot.id = 'pb-pdf-print-root';
        printRoot.setAttribute('aria-hidden', 'true');
        document.body.appendChild(printRoot);
      }
      printRoot.className = 'pb-pdf-doc pb-pdf-tpl-' + state.config.template;
      printRoot.innerHTML = built.pagesHtml.join('');

      // 5. Wait for every logo, watermark, QR, and question image to decode before export
      await waitForAllImages(printRoot);
      await new Promise(function (r) { setTimeout(r, 80); });

      // 6. Auto-name exported PDF via document.title & trigger fast native vector window.print()
      var autoPdfTitle = buildCleanPdfFilename(state.exam, state.config);
      exportOk = true;
      invokeDesktopNativePrintWithSafeCleanup(autoPdfTitle);
    } catch (err) {
      if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
        global.PBNotify.toast('danger', 'PDF Export Error', (err && err.message) || 'Could not prepare printable PDF.');
      }
    } finally {
      state.isPrinting = false;
      if (printBtn) {
        printBtn.disabled = false;
        if (exportOk && global.PBUiUpgradeEngine && typeof global.PBUiUpgradeEngine.completeAsyncSuccess === 'function') {
          global.PBUiUpgradeEngine.completeAsyncSuccess(printBtn, 'PDF Ready!');
        } else if (global.PBUiUpgradeEngine && typeof global.PBUiUpgradeEngine.abortAsyncError === 'function') {
          global.PBUiUpgradeEngine.abortAsyncError(printBtn);
        } else {
          printBtn.innerHTML = origHtml;
        }
      }
    }
  }

  function bindModalEventsOnce() {
    if (state.modalBound) return;
    state.modalBound = true;

    function onClick(id, fn) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('click', fn);
    }

    onClick('btn-pdf-export-cancel', closeModal);

    onClick('btn-pdf-tpl-alevel', function () {
      if (!state.config) return;
      state.config.template = 'alevel';
      var logoInp = document.getElementById('input-pdf-logo-url');
      if (logoInp && LEGACY_CMA_LOGO_RE.test(logoInp.value.trim())) {
        logoInp.value = DEFAULT_LOGO_PATH;
      }
      syncTemplateFieldVisibility('alevel');
      renderLivePreview(true);
    });
    onClick('btn-pdf-tpl-posn', function () {
      if (!state.config) return;
      state.config.template = 'posn';
      var logoInp = document.getElementById('input-pdf-logo-url');
      if (logoInp && LEGACY_CMA_LOGO_RE.test(logoInp.value.trim())) {
        logoInp.value = DEFAULT_LOGO_PATH;
      }
      syncTemplateFieldVisibility('posn');
      renderLivePreview(true);
    });
    onClick('btn-pdf-tpl-cma', function () {
      if (!state.config) return;
      state.config.template = 'cma';
      var logoInp = document.getElementById('input-pdf-logo-url');
      if (logoInp && (!logoInp.value.trim() || LEGACY_CMA_LOGO_RE.test(logoInp.value.trim()))) {
        logoInp.value = DEFAULT_LOGO_PATH;
      }
      var covChk = document.getElementById('chk-pdf-cma-cover-header');
      if (covChk && !covChk.dataset.userTouched) covChk.checked = true;
      syncTemplateFieldVisibility('cma');
      renderLivePreview(true);
    });

    var previewStageEl = document.getElementById('pdf-export-preview-stage');
    if (previewStageEl) {
      previewStageEl.addEventListener('click', function (e) {
        var link = e.target && e.target.closest ? e.target.closest('a.pb-cma-lab-jump-link') : null;
        if (!link) return;
        e.preventDefault();
        var viewport = document.getElementById('pdf-export-preview-viewport');
        var labSec = previewStageEl.querySelector('#cma-pdf-lab-reference, .pb-cma-lab-page, #cma-lab-reference');
        if (viewport && labSec) {
          var vpRect = viewport.getBoundingClientRect();
          var labRect = labSec.getBoundingClientRect();
          viewport.scrollTo({
            top: Math.max(0, viewport.scrollTop + (labRect.top - vpRect.top) - 16),
            behavior: 'smooth'
          });
        } else if (labSec && typeof labSec.scrollIntoView === 'function') {
          labSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }

    onClick('btn-pdf-use-school-logo', function () {
      var inp = document.getElementById('input-pdf-logo-url');
      if (inp) inp.value = DEFAULT_LOGO_PATH;
      schedulePreviewRefresh();
    });
    onClick('btn-pdf-use-cma-logo', function () {
      var inp = document.getElementById('input-pdf-logo-url');
      if (inp) inp.value = DEFAULT_LOGO_PATH;
      schedulePreviewRefresh();
    });

    var logoFileInp = document.getElementById('file-pdf-logo-upload');
    if (logoFileInp && global.PBFileUploadStaging && typeof global.PBFileUploadStaging.attach === 'function') {
      var logoLabelWrap = logoFileInp.parentElement && logoFileInp.parentElement.parentElement;
      global.PBFileUploadStaging.attach({
        slotKey: 'file-pdf-logo-upload',
        inputEl: logoFileInp,
        mountAfterEl: logoLabelWrap || logoFileInp.parentElement || logoFileInp,
        showInlineUploadBtn: true,
        uploadLabel: 'Upload',
        onUpload: async function (files) {
          var f = files && files[0];
          if (!f) return false;
          try {
            var upPromise = uploadAssetToSupabase(f, 'logo');
            var uri = (global.PBNotify && typeof global.PBNotify.promise === 'function')
              ? await global.PBNotify.promise(upPromise, {
                  loading: 'Uploading exam logo...',
                  success: 'Exam logo uploaded',
                  error: 'Logo upload failed'
                })
              : await upPromise;
            var inp = document.getElementById('input-pdf-logo-url');
            if (inp) inp.value = uri;
            renderLivePreview(false);
            return true;
          } catch (_err) {
            return false;
          }
        }
      });
    }

    var wmFileInp = document.getElementById('file-pdf-watermark-upload');
    if (wmFileInp && global.PBFileUploadStaging && typeof global.PBFileUploadStaging.attach === 'function') {
      var wmLabelWrap = wmFileInp.parentElement && wmFileInp.parentElement.parentElement;
      global.PBFileUploadStaging.attach({
        slotKey: 'file-pdf-watermark-upload',
        inputEl: wmFileInp,
        mountAfterEl: wmLabelWrap || wmFileInp.parentElement || wmFileInp,
        showInlineUploadBtn: true,
        uploadLabel: 'Upload',
        onUpload: async function (files) {
          var f = files && files[0];
          if (!f) return false;
          try {
            var wmPromise = uploadAssetToSupabase(f, 'watermark');
            var uri = (global.PBNotify && typeof global.PBNotify.promise === 'function')
              ? await global.PBNotify.promise(wmPromise, {
                  loading: 'Uploading watermark image...',
                  success: 'Watermark uploaded',
                  error: 'Watermark upload failed'
                })
              : await wmPromise;
            var inp = document.getElementById('input-pdf-watermark-url');
            if (inp) inp.value = uri;
            renderLivePreview(false);
            return true;
          } catch (_err) {
            return false;
          }
        }
      });
    }

    var opSlider = document.getElementById('input-pdf-watermark-opacity');
    if (opSlider) {
      opSlider.addEventListener('input', function () {
        var lbl = document.getElementById('label-pdf-watermark-opacity');
        if (lbl) lbl.textContent = String(opSlider.value) + '%';
        schedulePreviewRefresh();
      });
    }

    var form = document.getElementById('form-exam-pdf-export');
    if (form) {
      form.addEventListener('input', schedulePreviewRefresh);
      form.addEventListener('change', schedulePreviewRefresh);
      form.addEventListener('submit', function (evt) {
        evt.preventDefault();
        triggerPrintExport();
      });
    }

    onClick('btn-pdf-export-save-config', function () {
      savePdfConfigToSupabase(false);
    });
    onClick('btn-pdf-export-print', function () {
      triggerPrintExport();
    });
    onClick('btn-pdf-export-refresh-preview', function () {
      renderLivePreview(false);
    });
    onClick('btn-pdf-export-reset-defaults', function () {
      if (!state.exam) return;
      var curTpl = state.config ? state.config.template : 'alevel';
      var cloneEx = Object.assign({}, state.exam, { pdfConfig: {} });
      state.config = buildDefaultConfig(cloneEx, state.schoolMeta);
      state.config.template = curTpl;
      populateFormFromConfig(state.config);
      renderLivePreview(true);
    });

    var zoomBtns = document.querySelectorAll('[data-pdf-zoom]');
    for (var z = 0; z < zoomBtns.length; z++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          state.zoom = btn.getAttribute('data-pdf-zoom') || 'fit';
          for (var k = 0; k < zoomBtns.length; k++) {
            zoomBtns[k].classList.toggle('is-active', zoomBtns[k] === btn);
          }
          applyPreviewZoom();
        });
      })(zoomBtns[z]);
    }

    window.addEventListener('resize', function () {
      var modal = document.getElementById('modal-exam-pdf-export');
      if (modal && !modal.classList.contains('hidden')) {
        applyPreviewZoom();
      }
    });
  }

  function closeModal() {
    var modal = document.getElementById('modal-exam-pdf-export');
    if (modal) {
      modal.classList.add('hidden');
      modal.setAttribute('aria-hidden', 'true');
    }
    if (document.body) {
      document.body.classList.remove('pb-modal-open');
    }
  }

  /**
   * Direct one-click locked PDF export for Students — strictly uses the Admin's saved
   * `examDto.pdfConfig` preset without ever exposing editable configuration controls.
   */
  async function directStudentExport(examDto, opts) {
    if (!examDto || state.isPrinting) return;
    state.isPrinting = true;
    var o = opts && typeof opts === 'object' ? opts : {};
    var prevExam = state.exam;
    var prevConfig = state.config;
    var prevReview = state.studentReview;
    var triggerBtn = o.triggerBtn || null;
    var origBtnText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Preparing PDF...';
    }
    try {
      // Phase 5C Security Guard: Enforce student solution/review PDF download restriction even on direct calls
      var exportCallerRole = '';
      try {
        if (global.PBClientCore && typeof global.PBClientCore.getCurrentUserRole === 'function') {
          exportCallerRole = String(global.PBClientCore.getCurrentUserRole() || '').toUpperCase();
        } else if (global.PB_PORTAL_APP && typeof global.PB_PORTAL_APP.getCurrentUserRole === 'function') {
          exportCallerRole = String(global.PB_PORTAL_APP.getCurrentUserRole() || '').toUpperCase();
        }
      } catch (_eExpRole) {}
      var solPol = examDto && examDto.pdfConfig && examDto.pdfConfig.solutionAccessPolicy;
      var requestedModeCheck = o.exportMode === 'answer_key' || o.exportMode === 'student_review' || o.exportMode === 'clean'
        ? o.exportMode
        : 'student_review';
      if (exportCallerRole !== 'ADMIN') {
        if (o.canDownloadSolutionPdf === false || (solPol && (solPol.allowSolutionPdfDownload === false || (solPol.enableSolutions === false && requestedModeCheck !== 'clean')))) {
          if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
            global.PBNotify.toast('warning', 'PDF Download Restricted', 'Solution / Review PDF download is disabled by the instructor for this exam.');
          }
          return;
        }
        if (requestedModeCheck === 'clean' && solPol && solPol.allowExamPaperDownload === false) {
          if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
            global.PBNotify.toast('warning', 'PDF Download Restricted', 'Raw Exam Paper PDF download is disabled by the instructor for this exam.');
          }
          return;
        }
      }

      state.exam = examDto;
      state.schoolMeta = o.schoolMeta || {};
      state.studentReview = o.studentReview || null;

      // Start strictly from the Admin's saved exam_sets.pdf_config preset
      var lockedCfg = buildDefaultConfig(examDto, state.schoolMeta);
      var requestedMode = o.exportMode === 'answer_key' || o.exportMode === 'student_review' || o.exportMode === 'clean'
        ? o.exportMode
        : 'student_review';
      lockedCfg.exportMode = requestedMode;
      lockedCfg.includeAnswerKey = Boolean(o.includeAnswerKey);
      state.config = lockedCfg;

      // 1. Ensure private Thai web fonts are loaded
      await loadPrivateFonts(lockedCfg.template);
      if (document.fonts && document.fonts.ready) {
        await withTimeout(document.fonts.ready, 1500, null);
      }

      // 2. Preload images & paginate using the locked preset
      var assets = await preloadAllExamImageUrls(examDto, lockedCfg);
      var paged = paginateQuestionBlocks(examDto, lockedCfg, assets.fileUrlMap);
      var built = lockedCfg.template === 'cma'
        ? buildCmaDocumentHtml(examDto, lockedCfg, assets, paged)
        : (lockedCfg.template === 'posn'
            ? buildPosnDocumentHtml(examDto, lockedCfg, assets, paged)
            : buildAlevelDocumentHtml(examDto, lockedCfg, assets, paged));

      // 3. Populate isolated #pb-pdf-print-root without opening any editable modal
      var printRoot = document.getElementById('pb-pdf-print-root');
      if (!printRoot) {
        printRoot = document.createElement('div');
        printRoot.id = 'pb-pdf-print-root';
        printRoot.setAttribute('aria-hidden', 'true');
        document.body.appendChild(printRoot);
      }
      printRoot.className = 'pb-pdf-doc pb-pdf-tpl-' + lockedCfg.template;
      printRoot.innerHTML = built.pagesHtml.join('');

      await waitForAllImages(printRoot);
      await new Promise(function (r) { setTimeout(r, 80); });

      var autoStudentPdfTitle = buildCleanPdfFilename(examDto, lockedCfg);
      invokeDesktopNativePrintWithSafeCleanup(autoStudentPdfTitle);
    } catch (err) {
      if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
        global.PBNotify.toast('danger', 'PDF Download Error', (err && err.message) || 'Could not generate printable PDF.');
      }
    } finally {
      state.exam = prevExam;
      state.config = prevConfig;
      state.studentReview = prevReview;
      state.isPrinting = false;
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origBtnText;
      }
    }
  }

  async function openModal(examDto, opts) {
    if (!examDto) return;
    var o = opts && typeof opts === 'object' ? opts : {};
    // Guard: non-Admin student callers must NEVER see the editable PDF configuration modal
    var curRole = '';
    try {
      if (global.PBClientCore && typeof global.PBClientCore.getCurrentUserRole === 'function') {
        curRole = String(global.PBClientCore.getCurrentUserRole() || '').toUpperCase();
      } else if (global.PB_PORTAL_APP && typeof global.PB_PORTAL_APP.getCurrentUserRole === 'function') {
        curRole = String(global.PB_PORTAL_APP.getCurrentUserRole() || '').toUpperCase();
      }
    } catch (_eRole) {}
    if (o.forceLockedStudentMode || (curRole && curRole !== 'ADMIN')) {
      return directStudentExport(examDto, {
        schoolMeta: o.schoolMeta,
        studentReview: o.studentReview,
        exportMode: (o.configOverrides && o.configOverrides.exportMode) || 'student_review',
        includeAnswerKey: Boolean(o.configOverrides && o.configOverrides.includeAnswerKey)
      });
    }
    bindModalEventsOnce();
    state.exam = examDto;
    state.schoolMeta = o.schoolMeta || {};
    state.onConfigSaved = typeof o.onConfigSaved === 'function' ? o.onConfigSaved : null;
    state.studentReview = o.studentReview || null;
    state.config = buildDefaultConfig(examDto, state.schoolMeta);
    if (o.configOverrides && typeof o.configOverrides === 'object') {
      Object.assign(state.config, o.configOverrides);
    }

    var titleEl = document.getElementById('pdf-export-modal-exam-title');
    if (titleEl) {
      titleEl.textContent = (examDto.examCode ? '[' + examDto.examCode + '] ' : '') + (examDto.title || 'Exam PDF Export');
    }
    var statusEl = document.getElementById('pdf-export-save-status');
    if (statusEl) statusEl.textContent = '';

    populateFormFromConfig(state.config);

    var modal = document.getElementById('modal-exam-pdf-export');
    if (modal) {
      modal.classList.remove('hidden');
      modal.setAttribute('aria-hidden', 'false');
    }
    if (document.body) {
      document.body.classList.add('pb-modal-open');
    }

    await renderLivePreview(true);
  }

  global.PBExamPdfExport = {
    openModal: openModal,
    directStudentExport: directStudentExport,
    closeModal: closeModal,
    syncPreviewScale: applyPreviewZoom,
    loadPrivateFonts: loadPrivateFonts,
    renderLivePreview: renderLivePreview,
    triggerPrintExport: triggerPrintExport,
    buildCleanPdfFilename: buildCleanPdfFilename,
    buildCmaLabReferenceInnerHtml: buildCmaLabReferenceInnerHtml,
    renderRichDocToHtml: renderRichDocToHtml,
    preloadAllExamImageUrls: preloadAllExamImageUrls,
    PRIVATE_FONT_MANIFEST: PRIVATE_FONT_MANIFEST
  };
})(window);
