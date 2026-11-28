/**
 * tuition-invoice.js — Official Thai Tuition Invoice ("ใบแจ้งเก็บค่าเรียน")
 * Document Renderer, Pure-JS Thai BAHTTEXT, Dynamic EMVCo PromptPay QR (ECC H + พ.ภ.ช. Logo),
 * A4 Print Isolation, and PAID Stamp Support.
 */
(function (global) {
  'use strict';

  var THAI_MONTHS_FULL = [
    'มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'
  ];

  var THAI_MONTHS_SHORT = [
    'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
    'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'
  ];

  var THAI_DIGITS = ['ศูนย์', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
  var THAI_POSITIONS = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];

  /**
   * Converts a non-negative number to official Thai BAHTTEXT (identical to Excel `BAHTTEXT`).
   * Examples:
   *   1650    -> "หนึ่งพันหกร้อยห้าสิบบาทถ้วน"
   *   121.25  -> "หนึ่งร้อยยี่สิบเอ็ดบาทียี่สิบห้าสตางค์" -> "หนึ่งร้อยยี่สิบเอ็ดบาทยี่สิบห้าสตางค์"
   */
  function convertMillionChunkToThaiWords(numInt) {
    var n = Math.floor(Math.abs(Number(numInt) || 0));
    if (n === 0) return '';
    var s = String(n);
    var len = s.length;
    var out = '';

    if (len > 6) {
      var head = Math.floor(n / 1000000);
      var tail = n % 1000000;
      return convertMillionChunkToThaiWords(head) + 'ล้าน' + convertMillionChunkToThaiWords(tail);
    }

    for (var i = 0; i < len; i++) {
      var digit = parseInt(s.charAt(i), 10);
      var pos = len - i - 1;
      if (digit === 0) continue;
      if (pos === 0 && digit === 1 && len > 1) {
        out += 'เอ็ด';
      } else if (pos === 1 && digit === 2) {
        out += 'ยี่สิบ';
      } else if (pos === 1 && digit === 1) {
        out += 'สิบ';
      } else {
        out += THAI_DIGITS[digit] + THAI_POSITIONS[pos];
      }
    }
    return out;
  }

  function bahtText(amountInput) {
    var num = Number(amountInput);
    if (!isFinite(num) || num < 0) num = 0;
    var totalSatang = Math.round(num * 100);
    var baht = Math.floor(totalSatang / 100);
    var satang = totalSatang % 100;

    if (baht === 0 && satang === 0) {
      return 'ศูนย์บาทถ้วน';
    }
    var result = '';
    if (baht > 0) {
      result += convertMillionChunkToThaiWords(baht) + 'บาท';
    }
    if (satang === 0) {
      result += 'ถ้วน';
    } else {
      result += convertMillionChunkToThaiWords(satang) + 'สตางค์';
    }
    return result;
  }

  function formatThaiDateBE(dateStrOrIso, useShortMonth) {
    var raw = String(dateStrOrIso || '').trim();
    if (!raw) return '-';
    // Already formatted with Thai month
    if (/[ก-๙]/.test(raw)) return raw;
    var mYmd = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    var y, m, d;
    if (mYmd) {
      y = parseInt(mYmd[1], 10);
      m = parseInt(mYmd[2], 10);
      d = parseInt(mYmd[3], 10);
    } else {
      var parsedMs = Date.parse(raw);
      if (isNaN(parsedMs)) return raw;
      var bkk = new Date(parsedMs + 7 * 3600 * 1000);
      y = bkk.getUTCFullYear();
      m = bkk.getUTCMonth() + 1;
      d = bkk.getUTCDate();
    }
    if (m < 1 || m > 12) return raw;
    var beYear = y < 2400 ? y + 543 : y;
    var monthName = useShortMonth ? THAI_MONTHS_SHORT[m - 1] : THAI_MONTHS_FULL[m - 1];
    return String(d) + ' ' + monthName + ' ' + String(beYear);
  }

  function formatHoursClean(hoursVal) {
    var n = Number(hoursVal);
    if (!isFinite(n) || n <= 0) return '-';
    return parseFloat(n.toFixed(2)).toString();
  }

  function splitBahtAndSatangStrings(amountThb, useThousandsComma) {
    var num = Math.max(0, Number(amountThb) || 0);
    var totalSatang = Math.round(num * 100);
    var whole = Math.floor(totalSatang / 100);
    var sat = totalSatang % 100;
    var wholeStr = useThousandsComma
      ? whole.toLocaleString('en-US')
      : String(whole);
    var satStr = '.' + (sat < 10 ? '0' + String(sat) : String(sat));
    return {
      whole: wholeStr,
      satang: satStr,
      formattedFull: whole.toLocaleString('en-US') + satStr
    };
  }

  function computeCrc16CcittFalse(str) {
    var crc = 0xffff;
    for (var i = 0; i < str.length; i++) {
      crc ^= (str.charCodeAt(i) & 0xff) << 8;
      for (var b = 0; b < 8; b++) {
        crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      }
    }
    return (crc & 0xffff).toString(16).toUpperCase().padStart(4, '0');
  }

  function tlv(tag, val) {
    var s = String(val === undefined || val === null ? '' : val);
    return String(tag) + String(s.length).padStart(2, '0') + s;
  }

  /**
   * Builds an official EMVCo Dynamic Thai PromptPay QR payload:
   *   Tag 00 = "01", Tag 01 = "12" (Dynamic), Tag 29 = PromptPay Merchant ID,
   *   Tag 53 = "764" (THB), Tag 54 = Exact Amount (2 decimals), Tag 58 = "TH", Tag 63 = CRC16.
   */
  function buildDynamicPromptPayEmvPayload(promptPayId, amountThb) {
    var digits = String(promptPayId || '').replace(/[^0-9]/g, '');
    if (!digits) return '';
    var subTag = '01';
    var formattedTarget = digits;
    if (digits.length === 10 && digits.charAt(0) === '0') {
      subTag = '01';
      formattedTarget = '0066' + digits.slice(1);
    } else if (digits.length === 13) {
      subTag = '02';
    } else if (digits.length >= 15) {
      subTag = '03';
    }
    var amtFixed = Math.max(0, Number(amountThb) || 0).toFixed(2);
    var isDynamic = Number(amtFixed) > 0;
    var tag29 = tlv('00', 'A000000677010111') + tlv(subTag, formattedTarget);
    var parts = [
      tlv('00', '01'),
      tlv('01', isDynamic ? '12' : '11'),
      tlv('29', tag29),
      tlv('53', '764')
    ];
    if (isDynamic) {
      parts.push(tlv('54', amtFixed));
    }
    parts.push(tlv('58', 'TH'));
    var withoutCrc = parts.join('') + '6304';
    var crcHex = computeCrc16CcittFalse(withoutCrc);
    return withoutCrc + crcHex;
  }

  /**
   * Creates the monochrome black-and-white `พ.ภ.ช.` cloud pill SVG emblem matching New.xlsx.
   */
  function createPpbCloudEmblemSvg(widthPx, heightPx) {
    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 180 68');
    svg.setAttribute('width', String(widthPx || 118));
    svg.setAttribute('height', String(heightPx || 45));
    svg.setAttribute('aria-label', 'พ.ภ.ช.');
    svg.style.display = 'block';
    svg.style.flexShrink = '0';

    var pathOuter = document.createElementNS(svgNs, 'path');
    pathOuter.setAttribute(
      'd',
      'M34,58 C17,58 6,47 6,34 C6,21 17,10 33,11 C41,5 55,5 64,11 C76,4 98,4 110,11 C120,5 135,5 144,11 C161,10 174,21 174,34 C174,47 161,58 144,58 C135,63 121,63 111,57 C99,63 79,63 67,57 C56,63 43,63 34,58 Z'
    );
    pathOuter.setAttribute('fill', '#FFFFFF');
    pathOuter.setAttribute('stroke', '#000000');
    pathOuter.setAttribute('stroke-width', '3.2');
    pathOuter.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(pathOuter);

    var pathInner = document.createElementNS(svgNs, 'path');
    pathInner.setAttribute(
      'd',
      'M36,53 C22,53 12,44 12,34 C12,24 22,15 35,16 C42,11 54,11 63,16 C75,10 97,10 109,16 C118,11 132,11 141,16 C156,15 168,24 168,34 C168,44 156,53 141,53'
    );
    pathInner.setAttribute('fill', 'none');
    pathInner.setAttribute('stroke', '#000000');
    pathInner.setAttribute('stroke-width', '1.2');
    pathInner.setAttribute('stroke-opacity', '0.75');
    svg.appendChild(pathInner);

    var txt = document.createElementNS(svgNs, 'text');
    txt.setAttribute('x', '90');
    txt.setAttribute('y', '42');
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('fill', '#000000');
    txt.setAttribute('font-family', "'THSarabunPSK', 'Sarabun', serif");
    txt.setAttribute('font-size', '31');
    txt.setAttribute('font-weight', '700');
    txt.setAttribute('letter-spacing', '0.5');
    txt.textContent = 'พ.ภ.ช.';
    svg.appendChild(txt);

    return svg;
  }

  /**
   * Creates the sky-blue circular Krungthai Bank emblem SVG shown beside the account number.
   */
  function createKrungthaiBadgeSvg() {
    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('aria-label', 'Krungthai Bank');
    svg.style.display = 'inline-block';
    svg.style.verticalAlign = 'middle';

    var circle = document.createElementNS(svgNs, 'circle');
    circle.setAttribute('cx', '18');
    circle.setAttribute('cy', '18');
    circle.setAttribute('r', '17');
    circle.setAttribute('fill', '#00A9E0');
    svg.appendChild(circle);

    var wing = document.createElementNS(svgNs, 'path');
    wing.setAttribute(
      'd',
      'M8,22 C10,14 15,10 18,12 C21,10 26,14 28,22 C24,19 21,19 18,24 C15,19 12,19 8,22 Z M15,11 C16.5,8.5 19.5,8.5 21,11 C19.5,11.5 16.5,11.5 15,11 Z'
    );
    wing.setAttribute('fill', '#FFFFFF');
    svg.appendChild(wing);
    return svg;
  }

  /**
   * Renders a Dynamic PromptPay QR SVG with Error Correction Level 'H' (30% recovery)
   * and overlays the crisp `พ.ภ.ช.` emblem cleanly in the center (~21% width).
   */
  function renderPromptPayQrWithLogoSvg(containerEl, emvPayload) {
    if (!containerEl) return;
    while (containerEl.firstChild) containerEl.removeChild(containerEl.firstChild);

    if (!emvPayload || typeof global.qrcode !== 'function') {
      var fallback = document.createElement('div');
      fallback.style.cssText = 'padding:18px;border:1px dashed #64748B;font-size:15px;text-align:center;color:#475569;';
      fallback.textContent = 'QR พร้อมเพย์จะแสดงเมื่อเข้าสู่ระบบ';
      containerEl.appendChild(fallback);
      return;
    }

    var qr = global.qrcode(0, 'H');
    qr.addData(String(emvPayload));
    qr.make();

    var moduleCount = qr.getModuleCount();
    var cell = 4;
    var margin = 8;
    var size = moduleCount * cell + margin * 2;
    var svgNs = 'http://www.w3.org/2000/svg';

    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + size + ' ' + size);
    svg.setAttribute('width', '172');
    svg.setAttribute('height', '172');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Thai PromptPay Dynamic QR Code');
    svg.style.display = 'block';

    var bg = document.createElementNS(svgNs, 'rect');
    bg.setAttribute('width', String(size));
    bg.setAttribute('height', String(size));
    bg.setAttribute('fill', '#FFFFFF');
    svg.appendChild(bg);

    var dCmd = '';
    var step = 'l' + cell + ',0 0,' + cell + ' -' + cell + ',0 0,-' + cell + 'z ';
    for (var r = 0; r < moduleCount; r++) {
      var y = r * cell + margin;
      for (var c = 0; c < moduleCount; c++) {
        if (qr.isDark(r, c)) {
          var x = c * cell + margin;
          dCmd += 'M' + x + ',' + y + step;
        }
      }
    }

    var qrPath = document.createElementNS(svgNs, 'path');
    qrPath.setAttribute('d', dCmd);
    qrPath.setAttribute('fill', '#000000');
    svg.appendChild(qrPath);

    // Center white cloud pill overlay (~22% width, well inside ECC Level H 30% recovery budget)
    var logoW = Math.round(size * 0.25);
    var logoH = Math.round(size * 0.115);
    var lx = Math.round((size - logoW) / 2);
    var ly = Math.round((size - logoH) / 2);

    var pillPad = document.createElementNS(svgNs, 'rect');
    pillPad.setAttribute('x', String(lx - 2));
    pillPad.setAttribute('y', String(ly - 2));
    pillPad.setAttribute('width', String(logoW + 4));
    pillPad.setAttribute('height', String(logoH + 4));
    pillPad.setAttribute('rx', String(Math.round((logoH + 4) / 2)));
    pillPad.setAttribute('fill', '#FFFFFF');
    svg.appendChild(pillPad);

    var pill = document.createElementNS(svgNs, 'rect');
    pill.setAttribute('x', String(lx));
    pill.setAttribute('y', String(ly));
    pill.setAttribute('width', String(logoW));
    pill.setAttribute('height', String(logoH));
    pill.setAttribute('rx', String(Math.round(logoH / 2)));
    pill.setAttribute('fill', '#FFFFFF');
    pill.setAttribute('stroke', '#000000');
    pill.setAttribute('stroke-width', '2.1');
    svg.appendChild(pill);

    var lTxt = document.createElementNS(svgNs, 'text');
    lTxt.setAttribute('x', String(Math.round(size / 2)));
    lTxt.setAttribute('y', String(Math.round(size / 2 + logoH * 0.27)));
    lTxt.setAttribute('text-anchor', 'middle');
    lTxt.setAttribute('fill', '#000000');
    lTxt.setAttribute('font-family', "'THSarabunPSK', 'Sarabun', sans-serif");
    lTxt.setAttribute('font-size', String(Math.max(11, Math.round(logoH * 0.72))));
    lTxt.setAttribute('font-weight', '700');
    lTxt.textContent = 'พ.ภ.ช.';
    svg.appendChild(lTxt);

    containerEl.appendChild(svg);
  }

  /**
   * Normalizes one or multiple selected invoice DTOs into a unified Thai Invoice Document Model.
   */
  function normalizeInvoicesToDocumentModel(invoicesInput, billingSettings, opt_overridePaidInfo) {
    var list = Array.isArray(invoicesInput) ? invoicesInput.filter(Boolean) : (invoicesInput ? [invoicesInput] : []);
    var bill = billingSettings || {};
    var first = list[0] || {};

    var invoiceNos = [];
    var totalSatang = 0;
    var allItems = [];
    var dueDateChosen = first.dueDateBkk || first.dueDate || '';
    var allPaid = list.length > 0;
    var latestPaidAt = (opt_overridePaidInfo && opt_overridePaidInfo.paidAt) || '';

    list.forEach(function (inv, idx) {
      var noVal = inv.invoiceNo || (idx + 1);
      if (invoiceNos.indexOf(noVal) === -1) invoiceNos.push(noVal);
      var sat = inv.amountSatang !== undefined
        ? Math.round(Number(inv.amountSatang) || 0)
        : Math.round(Number(inv.totalAmount || inv.amountThb || 0) * 100);
      totalSatang += sat;
      if (inv.dueDateBkk && (!dueDateChosen || inv.dueDateBkk < dueDateChosen)) {
        dueDateChosen = inv.dueDateBkk;
      }
      var stUp = String(inv.status || '').toUpperCase();
      if (stUp !== 'PAID' && stUp !== 'APPROVED') {
        allPaid = false;
      }
      if (inv.paidAtUtc || inv.paidAtBangkok) {
        latestPaidAt = inv.paidAtUtc || inv.paidAtBangkok;
      }

      var items = Array.isArray(inv.items) ? inv.items : [];
      if (items.length > 0) {
        items.forEach(function (it) { allItems.push(it); });
      } else {
        allItems.push({
          sessionNo: idx + 1,
          sessionDate: formatThaiDateBE(inv.dueDateBkk || inv.dueDate, true),
          timeRange: '-',
          note: inv.installmentLabel || '',
          hours: 0,
          hourlyRate: 200,
          amount: sat / 100
        });
      }
    });

    if (opt_overridePaidInfo && opt_overridePaidInfo.forcePaid) {
      allPaid = true;
    }

    var totalAmountThb = totalSatang / 100;
    var invYear = Number(first.invoiceYear) || (new Date(Date.now() + 7 * 3600 * 1000).getUTCFullYear() + 543);
    var studentDisp = first.studentDisplayName || first.studentFullName || first.studentUsername || '-';
    var courseNames = [];
    list.forEach(function (inv) {
      var cn = inv.courseName || inv.courseTitle || inv.installmentLabel || '';
      if (cn && courseNames.indexOf(cn) === -1) courseNames.push(cn);
    });

    var rawBankName = String(bill.bankName || 'ธนาคารกรุงไทย').replace(/\s*\([A-Za-z]+\)\s*$/, '').trim();
    var accountName = String(bill.bankAccountName || bill.accountName || 'นายภูวเดช เขื่อนแก้ว').trim();
    var rawAcct = String(bill.bankAccountNumber || bill.accountNo || '521-0-82821-2').trim();
    var acctDigits = rawAcct.replace(/[^0-9]/g, '');
    var formattedAcct = acctDigits.length === 10
      ? (acctDigits.slice(0, 3) + '-' + acctDigits.slice(3, 4) + '-' + acctDigits.slice(4, 9) + '-' + acctDigits.slice(9, 10))
      : rawAcct;
    var promptPayId = String(bill.promptPayTarget || bill.promptPayId || bill.promptpay_id || '').trim();

    return {
      invoiceNoDisplay: invoiceNos.length > 0 ? invoiceNos.join(', ') : '1',
      invoiceYearDisplay: String(invYear),
      studentDisplayName: studentDisp,
      courseName: courseNames.join(' / ') || 'คอร์สเรียนชีววิทยา',
      items: allItems,
      totalSatang: totalSatang,
      totalAmountThb: totalAmountThb,
      dueDateThaiFull: formatThaiDateBE(dueDateChosen, false),
      bahtText: bahtText(totalAmountThb),
      bankName: rawBankName,
      accountName: accountName,
      accountNoFormatted: formattedAcct,
      accountNoDigits: acctDigits || rawAcct,
      promptPayId: promptPayId,
      emvPayload: promptPayId ? buildDynamicPromptPayEmvPayload(promptPayId, totalAmountThb) : '',
      isPaid: allPaid,
      paidDateThai: latestPaidAt ? formatThaiDateBE(latestPaidAt, true) : formatThaiDateBE(new Date().toISOString(), true)
    };
  }

  /**
   * Renders the complete Thai Tuition Invoice DOM (`THSarabunPSK`) into `hostEl`.
   */
  function renderThaiInvoiceInto(hostEl, invoicesInput, billingSettings, opt_options) {
    if (!hostEl) return null;
    while (hostEl.firstChild) hostEl.removeChild(hostEl.firstChild);
    var opts = opt_options && typeof opt_options === 'object' ? opt_options : {};
    var model = normalizeInvoicesToDocumentModel(invoicesInput, billingSettings, opts);

    var sheet = document.createElement('article');
    sheet.className = 'pb-thai-invoice-sheet' + (model.isPaid ? ' is-paid' : '');
    sheet.setAttribute('lang', 'th');

    // PAID Stamp Overlay when verified paid
    if (model.isPaid) {
      var stamp = document.createElement('div');
      stamp.className = 'pb-thai-invoice-paid-stamp';
      var stampMain = document.createElement('div');
      stampMain.className = 'pb-thai-invoice-paid-stamp-title';
      stampMain.textContent = 'ชำระเงินแล้ว / PAID';
      var stampSub = document.createElement('div');
      stampSub.className = 'pb-thai-invoice-paid-stamp-sub';
      stampSub.textContent = 'ยืนยันแล้ว ' + model.paidDateThai;
      stamp.appendChild(stampMain);
      stamp.appendChild(stampSub);
      sheet.appendChild(stamp);
    }

    // 1. Header Row
    var header = document.createElement('div');
    header.className = 'pb-thai-inv-header';

    var headerLeft = document.createElement('div');
    headerLeft.className = 'pb-thai-inv-brand';
    headerLeft.appendChild(createPpbCloudEmblemSvg(118, 45));
    var docTitle = document.createElement('h3');
    docTitle.className = 'pb-thai-inv-doc-title';
    docTitle.textContent = 'ใบแจ้งเก็บค่าเรียน';
    headerLeft.appendChild(docTitle);

    var headerRight = document.createElement('div');
    headerRight.className = 'pb-thai-inv-doc-no';
    headerRight.textContent = 'เลขที่ ' + model.invoiceNoDisplay + ' / ' + model.invoiceYearDisplay;

    header.appendChild(headerLeft);
    header.appendChild(headerRight);
    sheet.appendChild(header);

    // 2. Metadata Rows (ชื่อ-โรงเรียน & คอร์สเรียน)
    var metaGrid = document.createElement('div');
    metaGrid.className = 'pb-thai-inv-meta-grid';

    var lblStu = document.createElement('div');
    lblStu.className = 'pb-thai-inv-meta-label';
    lblStu.textContent = 'ชื่อ-โรงเรียน';
    var valStu = document.createElement('div');
    valStu.className = 'pb-thai-inv-meta-value';
    valStu.textContent = model.studentDisplayName;

    var lblCrs = document.createElement('div');
    lblCrs.className = 'pb-thai-inv-meta-label';
    lblCrs.textContent = 'คอร์สเรียน';
    var valCrs = document.createElement('div');
    valCrs.className = 'pb-thai-inv-meta-value';
    valCrs.textContent = model.courseName;

    metaGrid.appendChild(lblStu);
    metaGrid.appendChild(valStu);
    metaGrid.appendChild(lblCrs);
    metaGrid.appendChild(valCrs);
    sheet.appendChild(metaGrid);

    // 3. Session Table (Exact 7-subcolumn bordered structure from New.xlsx)
    var tableWrap = document.createElement('div');
    tableWrap.className = 'pb-thai-inv-table-wrap';

    var tbl = document.createElement('table');
    tbl.className = 'pb-thai-inv-table';

    var thead = document.createElement('thead');
    var trHead = document.createElement('tr');
    var headers = [
      { text: 'คาบที่', colSpan: 1, cls: 'col-session' },
      { text: 'วัน-เวลาเรียน', colSpan: 2, cls: 'col-datetime' },
      { text: 'หมายเหตุ', colSpan: 1, cls: 'col-note' },
      { text: 'ชั่วโมง', colSpan: 1, cls: 'col-hours' },
      { text: 'ค่าเรียน (บาท)', colSpan: 2, cls: 'col-amount' }
    ];
    headers.forEach(function (h) {
      var th = document.createElement('th');
      th.className = h.cls;
      if (h.colSpan > 1) th.colSpan = h.colSpan;
      th.textContent = h.text;
      trHead.appendChild(th);
    });
    thead.appendChild(trHead);
    tbl.appendChild(thead);

    var tbody = document.createElement('tbody');
    model.items.forEach(function (it) {
      var tr = document.createElement('tr');
      var splitAmt = splitBahtAndSatangStrings(it.amount, false);

      var tdNo = document.createElement('td');
      tdNo.className = 'cell-center';
      tdNo.textContent = String(it.sessionNo !== undefined ? it.sessionNo : '');

      var tdDate = document.createElement('td');
      tdDate.className = 'cell-center col-date-part';
      tdDate.textContent = formatThaiDateBE(it.sessionDate, true);

      var tdTime = document.createElement('td');
      tdTime.className = 'cell-center col-time-part';
      tdTime.textContent = it.timeRange || '';

      var tdNote = document.createElement('td');
      tdNote.className = 'cell-center';
      tdNote.textContent = it.note || '';

      var tdHrs = document.createElement('td');
      tdHrs.className = 'cell-center';
      tdHrs.textContent = formatHoursClean(it.hours);

      var tdBaht = document.createElement('td');
      tdBaht.className = 'cell-baht-whole';
      tdBaht.textContent = splitAmt.whole;

      var tdSat = document.createElement('td');
      tdSat.className = 'cell-baht-satang';
      tdSat.textContent = splitAmt.satang;

      tr.appendChild(tdNo);
      tr.appendChild(tdDate);
      tr.appendChild(tdTime);
      tr.appendChild(tdNote);
      tr.appendChild(tdHrs);
      tr.appendChild(tdBaht);
      tr.appendChild(tdSat);
      tbody.appendChild(tr);
    });

    // Summary Footer Row (Left 4 columns open, Right 3 columns bordered with รวม | #,##0 | .00)
    var trSum = document.createElement('tr');
    trSum.className = 'pb-thai-inv-summary-row';
    var splitTotal = splitBahtAndSatangStrings(model.totalAmountThb, true);

    var tdBlankLeft = document.createElement('td');
    tdBlankLeft.colSpan = 4;
    tdBlankLeft.className = 'cell-summary-spacer';
    var formTitleInline = document.createElement('div');
    formTitleInline.className = 'pb-thai-inv-form-heading';
    formTitleInline.textContent = 'แบบฟอร์มการชำระเงิน';
    tdBlankLeft.appendChild(formTitleInline);

    var tdSumLbl = document.createElement('td');
    tdSumLbl.className = 'cell-summary-label';
    tdSumLbl.textContent = 'รวม';

    var tdSumWhole = document.createElement('td');
    tdSumWhole.className = 'cell-baht-whole cell-summary-val';
    tdSumWhole.textContent = splitTotal.whole;

    var tdSumSat = document.createElement('td');
    tdSumSat.className = 'cell-baht-satang cell-summary-val';
    tdSumSat.textContent = splitTotal.satang;

    trSum.appendChild(tdBlankLeft);
    trSum.appendChild(tdSumLbl);
    trSum.appendChild(tdSumWhole);
    trSum.appendChild(tdSumSat);
    tbody.appendChild(trSum);

    tbl.appendChild(tbody);
    tableWrap.appendChild(tbl);
    sheet.appendChild(tableWrap);

    // 4. Payment Form Footer (Left details + Right Dynamic PromptPay QR)
    var footer = document.createElement('div');
    footer.className = 'pb-thai-inv-footer-grid';

    var leftCol = document.createElement('div');
    leftCol.className = 'pb-thai-inv-footer-left';

    var dueRow = document.createElement('div');
    dueRow.className = 'pb-thai-inv-kv-row';
    var dueLbl = document.createElement('span');
    dueLbl.className = 'pb-thai-inv-kv-label';
    dueLbl.textContent = ': วันที่ครบกำหนดชำระ';
    var dueVal = document.createElement('strong');
    dueVal.className = 'pb-thai-inv-kv-val';
    dueVal.textContent = model.dueDateThaiFull;
    dueRow.appendChild(dueLbl);
    dueRow.appendChild(dueVal);
    leftCol.appendChild(dueRow);

    var bahtRow = document.createElement('div');
    bahtRow.className = 'pb-thai-inv-kv-row';
    var bahtLbl = document.createElement('span');
    bahtLbl.className = 'pb-thai-inv-kv-label';
    bahtLbl.textContent = ': ยอดที่ต้องชำระทั้งสิ้น';
    var bahtVal = document.createElement('strong');
    bahtVal.className = 'pb-thai-inv-kv-val';
    bahtVal.textContent = model.bahtText;
    bahtRow.appendChild(bahtLbl);
    bahtRow.appendChild(bahtVal);
    leftCol.appendChild(bahtRow);

    var chHeading = document.createElement('div');
    chHeading.className = 'pb-thai-inv-channel-heading';
    chHeading.textContent = 'ช่องทางการชำระเงิน';
    leftCol.appendChild(chHeading);

    var ch1 = document.createElement('div');
    ch1.className = 'pb-thai-inv-channel-line';
    ch1.textContent =
      '1. บัญชี' +
      (model.bankName.indexOf('ธนาคาร') === 0 ? model.bankName : 'ธนาคาร' + model.bankName) +
      ' ชื่อบัญชี ' +
      model.accountName;
    leftCol.appendChild(ch1);

    var acctRow = document.createElement('div');
    acctRow.className = 'pb-thai-inv-acct-row';
    var acctLbl = document.createElement('span');
    acctLbl.textContent = 'เลขที่บัญชี';
    var acctNum = document.createElement('strong');
    acctNum.className = 'pb-thai-inv-acct-num';
    acctNum.textContent = model.accountNoFormatted;
    acctRow.appendChild(acctLbl);
    acctRow.appendChild(acctNum);
    acctRow.appendChild(createKrungthaiBadgeSvg());

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-outline btn-sm pb-inv-no-print pb-thai-inv-copy-btn';
    copyBtn.textContent = 'Copy';
    copyBtn.title = 'คัดลอกเลขที่บัญชี ' + model.accountNoDigits;
    copyBtn.addEventListener('click', function () {
      var valToCopy = model.accountNoDigits || model.accountNoFormatted;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(valToCopy).then(function () {
          copyBtn.textContent = 'Copied!';
          setTimeout(function () { copyBtn.textContent = 'Copy'; }, 1800);
          if (global.PBNotify && typeof global.PBNotify.toast === 'function') {
            global.PBNotify.toast('success', 'Account Number Copied', 'Copied ' + valToCopy + ' to clipboard.');
          }
        }).catch(function () {});
      }
    });
    acctRow.appendChild(copyBtn);
    leftCol.appendChild(acctRow);

    var ch2 = document.createElement('div');
    ch2.className = 'pb-thai-inv-channel-line';
    ch2.textContent = '2. สแกน QR code เพื่อชำระผ่านแอปพลิเคชันของธนาคาร';
    leftCol.appendChild(ch2);

    var rightCol = document.createElement('div');
    rightCol.className = 'pb-thai-inv-footer-right';
    var qrCap = document.createElement('div');
    qrCap.className = 'pb-thai-inv-qr-caption';
    qrCap.innerHTML = 'สแกน QR code เพื่อชำระ<br />ผ่านแอปพลิเคชันของธนาคาร (Cross bank)';
    rightCol.appendChild(qrCap);

    var qrBox = document.createElement('div');
    qrBox.className = 'pb-thai-inv-qr-box';
    renderPromptPayQrWithLogoSvg(qrBox, model.emvPayload);
    rightCol.appendChild(qrBox);

    footer.appendChild(leftCol);
    footer.appendChild(rightCol);
    sheet.appendChild(footer);

    hostEl.appendChild(sheet);
    return model;
  }

  /**
   * Cleanly prints only the rendered Thai invoice document (`@media print` isolated).
   */
  function printInvoiceModel(invoicesInput, billingSettings, opt_options) {
    var printHost = document.getElementById('pb-printable-invoice-stage');
    if (!printHost) {
      printHost = document.createElement('div');
      printHost.id = 'pb-printable-invoice-stage';
      document.body.appendChild(printHost);
    }
    renderThaiInvoiceInto(printHost, invoicesInput, billingSettings, opt_options);
    document.body.classList.add('pb-printing-tuition-invoice');
    var cleanup = function () {
      document.body.classList.remove('pb-printing-tuition-invoice');
      global.removeEventListener('afterprint', cleanup);
    };
    global.addEventListener('afterprint', cleanup);
    setTimeout(function () {
      global.print();
      setTimeout(cleanup, 1200);
    }, 80);
  }

  global.PBTuitionInvoice = Object.freeze({
    bahtText: bahtText,
    formatThaiDateBE: formatThaiDateBE,
    buildDynamicPromptPayEmvPayload: buildDynamicPromptPayEmvPayload,
    computeCrc16CcittFalse: computeCrc16CcittFalse,
    normalizeInvoicesToDocumentModel: normalizeInvoicesToDocumentModel,
    renderThaiInvoiceInto: renderThaiInvoiceInto,
    printInvoiceModel: printInvoiceModel
  });
})(typeof window !== 'undefined' ? window : globalThis);
