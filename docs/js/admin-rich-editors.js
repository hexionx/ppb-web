/**
 * admin-rich-editors.js
 * On-demand lazy bundle for heavy Admin rich-text and spreadsheet editing tools:
 *   - PBSpreadsheetTableImporter (.xlsx / .csv / .tsv / Google Sheets parser)
 *   - PBQuestionTableEditor (interactive question data-table editor modal)
 *   - PBWordRichEditor (Word-style inline contentEditable rich editor + Greek/Bio toolbar)
 *   - createRichTextEditorWidget (structured pb-richtext-v1 block editor for Course/Card/Assessment)
 *
 * Loaded via window.PBModuleLoader.ensureAdminRichEditors().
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

  function toArabicNumerals(val) {
    var b = bridge();
    if (typeof b.convertThaiToArabicNumerals === 'function') {
      return b.convertThaiToArabicNumerals(val);
    }
    return String(val === null || val === undefined ? '' : val);
  }

  function createEmptyRichDoc() {
    var b = bridge();
    if (typeof b.createDefaultEmptyRichTextDoc === 'function') {
      return b.createDefaultEmptyRichTextDoc();
    }
    return { schemaVersion: 'pb-richtext-v1', blocks: [{ type: 'paragraph', spans: [{ text: '' }] }] };
  }

  function cloneRichDoc(doc) {
    var b = bridge();
    if (typeof b.cloneRichTextDocSafe === 'function') {
      return b.cloneRichTextDocSafe(doc);
    }
    return createEmptyRichDoc();
  }

  function extractPlainText(doc) {
    var b = bridge();
    if (typeof b.extractPlainTextFromRichTextDoc === 'function') {
      return b.extractPlainTextFromRichTextDoc(doc);
    }
    return '';
  }

  function getMathParser() {
    var b = bridge();
    return (typeof b.getMathEquationParser === 'function' ? b.getMathEquationParser() : null) || global.PBMathEquationParser || null;
  }

  /* ======================================================================
   * SPREADSHEET TABLE IMPORTER (PBSpreadsheetTableImporter)
   * Zero-dependency .xlsx ZIP/XML + CSV/TSV + Google Sheets parser
   * ====================================================================== */
  var PBSpreadsheetTableImporter = (function () {
    var MAX_TABLE_ROWS = 40;
    var MAX_TABLE_COLS = 12;

    function readU16LE(view, off) {
      return view.getUint16(off, true);
    }
    function readU32LE(view, off) {
      return view.getUint32(off, true);
    }

    function decodeUtf8Bytes(uint8Arr) {
      if (typeof TextDecoder === 'function') {
        return new TextDecoder('utf-8', { fatal: false }).decode(uint8Arr);
      }
      var out = '';
      for (var i = 0; i < uint8Arr.length; i++) {
        out += String.fromCharCode(uint8Arr[i]);
      }
      try {
        return decodeURIComponent(escape(out));
      } catch (_e) {
        return out;
      }
    }

    function unzipEntriesFromBuffer(arrayBuffer) {
      var bytes = new Uint8Array(arrayBuffer);
      var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var eocdOffset = -1;
      var minOffset = Math.max(0, bytes.length - 65558);
      for (var p = bytes.length - 22; p >= minOffset; p--) {
        if (readU32LE(view, p) === 0x06054b50) {
          eocdOffset = p;
          break;
        }
      }
      if (eocdOffset === -1) {
        return Promise.reject(new Error('Invalid .xlsx archive: ZIP End-of-Central-Directory not found.'));
      }
      var cdOffset = readU32LE(view, eocdOffset + 16);
      var cdEntries = readU16LE(view, eocdOffset + 10);
      var entries = {};
      var cursor = cdOffset;
      var tasks = [];

      for (var idx = 0; idx < cdEntries && cursor + 46 <= bytes.length; idx++) {
        if (readU32LE(view, cursor) !== 0x02014b50) break;
        var compMethod = readU16LE(view, cursor + 10);
        var compSize = readU32LE(view, cursor + 20);
        var fnameLen = readU16LE(view, cursor + 28);
        var extraLen = readU16LE(view, cursor + 30);
        var commentLen = readU16LE(view, cursor + 32);
        var localHdrOffset = readU32LE(view, cursor + 42);
        var fname = decodeUtf8Bytes(bytes.subarray(cursor + 46, cursor + 46 + fnameLen)).replace(/^\/+/, '');
        cursor += 46 + fnameLen + extraLen + commentLen;

        if (!fname || /\/$/.test(fname)) continue;
        if (localHdrOffset + 30 > bytes.length || readU32LE(view, localHdrOffset) !== 0x04034b50) {
          continue;
        }
        var lNameLen = readU16LE(view, localHdrOffset + 26);
        var lExtraLen = readU16LE(view, localHdrOffset + 28);
        var dataStart = localHdrOffset + 30 + lNameLen + lExtraLen;
        var sliceEnd = Math.min(bytes.length, dataStart + compSize);
        var rawSlice = bytes.subarray(dataStart, sliceEnd);

        (function (entryName, method, compressedBytes) {
          if (method === 0) {
            entries[entryName] = compressedBytes;
          } else if (method === 8) {
            if (typeof DecompressionStream !== 'function') {
              tasks.push(Promise.reject(new Error('This browser does not support DecompressionStream for compressed .xlsx files. Try .csv or Google Sheets import.')));
              return;
            }
            var stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            tasks.push(
              new Response(stream).arrayBuffer().then(function (decBuf) {
                entries[entryName] = new Uint8Array(decBuf);
              })
            );
          }
        })(fname, compMethod, rawSlice);
      }

      return Promise.all(tasks).then(function () {
        return entries;
      });
    }

    function colLettersToZeroIndex(refStr) {
      var m = String(refStr || '').match(/^([A-Z]+)/i);
      if (!m) return -1;
      var letters = m[1].toUpperCase();
      var col = 0;
      for (var i = 0; i < letters.length; i++) {
        col = col * 26 + (letters.charCodeAt(i) - 64);
      }
      return col - 1;
    }

    function normalizeGridResult(rawGrid, meta) {
      var useHeader = !(meta && meta.useFirstRowAsHeader === false);
      var caption = String((meta && meta.caption) || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 240);
      var cleanGrid = [];
      var maxUsedCols = 0;
      var origRowCount = Array.isArray(rawGrid) ? rawGrid.length : 0;
      var origColCount = 0;

      for (var r = 0; r < rawGrid.length; r++) {
        var rowSrc = Array.isArray(rawGrid[r]) ? rawGrid[r] : [];
        if (rowSrc.length > origColCount) origColCount = rowSrc.length;
        var cleanRow = [];
        var hasVal = false;
        for (var c = 0; c < Math.min(MAX_TABLE_COLS, rowSrc.length); c++) {
          var val = String(rowSrc[c] === null || rowSrc[c] === undefined ? '' : rowSrc[c])
            .replace(/[\r\n\t]+/g, ' ')
            .trim()
            .slice(0, 300);
          cleanRow.push(val);
          if (val) {
            hasVal = true;
            if (c + 1 > maxUsedCols) maxUsedCols = c + 1;
          }
        }
        if (hasVal || r === 0) {
          cleanGrid.push(cleanRow);
        }
      }

      while (cleanGrid.length > 1) {
        var tail = cleanGrid[cleanGrid.length - 1];
        var tailHas = tail.some(function (x) { return Boolean(x); });
        if (!tailHas) cleanGrid.pop();
        else break;
      }
      if (maxUsedCols < 1) maxUsedCols = Math.max(1, Math.min(MAX_TABLE_COLS, origColCount || 1));
      for (var pr = 0; pr < cleanGrid.length; pr++) {
        while (cleanGrid[pr].length < maxUsedCols) cleanGrid[pr].push('');
        if (cleanGrid[pr].length > maxUsedCols) cleanGrid[pr] = cleanGrid[pr].slice(0, maxUsedCols);
      }

      var rowCap = useHeader ? MAX_TABLE_ROWS + 1 : MAX_TABLE_ROWS;
      var truncated = origRowCount > rowCap || origColCount > MAX_TABLE_COLS;
      cleanGrid = cleanGrid.slice(0, rowCap);

      var headers = [];
      var rows = [];
      if (useHeader && cleanGrid.length >= 2) {
        headers = cleanGrid[0].map(function (h) { return String(h || '').slice(0, 200); });
        rows = cleanGrid.slice(1, MAX_TABLE_ROWS + 1);
      } else {
        rows = cleanGrid.slice(0, MAX_TABLE_ROWS);
      }
      if (rows.length === 0) {
        rows = [new Array(maxUsedCols + 1).join(',').split(',').map(function () { return ''; })];
      }

      return {
        caption: caption,
        headers: headers,
        rows: rows,
        sheetNames: (meta && meta.sheetNames) || [],
        activeSheetName: (meta && meta.activeSheetName) || '',
        totalRows: origRowCount,
        totalCols: origColCount,
        truncated: truncated
      };
    }

    function parseDelimitedText(rawText, meta) {
      var str = String(rawText || '').replace(/^\uFEFF/, '');
      var lines = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      var tabCount = (lines.slice(0, 2000).match(/\t/g) || []).length;
      var commaCount = (lines.slice(0, 2000).match(/,/g) || []).length;
      var semiCount = (lines.slice(0, 2000).match(/;/g) || []).length;
      var delim = tabCount > 0 ? '\t' : (commaCount >= semiCount ? ',' : ';');

      var grid = [];
      var row = [];
      var field = '';
      var inQuotes = false;

      for (var i = 0; i < lines.length; i++) {
        var ch = lines.charAt(i);
        if (inQuotes) {
          if (ch === '"') {
            if (lines.charAt(i + 1) === '"') {
              field += '"';
              i++;
            } else {
              inQuotes = false;
            }
          } else {
            field += ch;
          }
        } else {
          if (ch === '"' && field.length === 0) {
            inQuotes = true;
          } else if (ch === delim) {
            row.push(field);
            field = '';
          } else if (ch === '\n') {
            row.push(field);
            grid.push(row);
            row = [];
            field = '';
          } else {
            field += ch;
          }
        }
      }
      if (field.length > 0 || row.length > 0) {
        row.push(field);
        grid.push(row);
      }
      return normalizeGridResult(grid, meta);
    }

    function parseXmlText(bytes) {
      var parser = new DOMParser();
      return parser.parseFromString(decodeUtf8Bytes(bytes), 'text/xml');
    }

    function getSharedStringsFromZip(entries) {
      var key = Object.keys(entries).find(function (k) { return /^xl\/sharedStrings\.xml$/i.test(k); });
      if (!key) return [];
      var xmlDoc = parseXmlText(entries[key]);
      var siNodes = xmlDoc.getElementsByTagName('si');
      var out = [];
      for (var i = 0; i < siNodes.length; i++) {
        var tNodes = siNodes[i].getElementsByTagName('t');
        var parts = [];
        for (var j = 0; j < tNodes.length; j++) {
          parts.push(tNodes[j].textContent || '');
        }
        out.push(parts.join(''));
      }
      return out;
    }

    function getWorkbookSheetsFromZip(entries) {
      var wbKey = Object.keys(entries).find(function (k) { return /^xl\/workbook\.xml$/i.test(k); });
      var relsKey = Object.keys(entries).find(function (k) { return /^xl\/_rels\/workbook\.xml\.rels$/i.test(k); });
      var relMap = {};
      if (relsKey) {
        var relDoc = parseXmlText(entries[relsKey]);
        var rels = relDoc.getElementsByTagName('Relationship');
        for (var i = 0; i < rels.length; i++) {
          var rid = rels[i].getAttribute('Id') || '';
          var target = rels[i].getAttribute('Target') || '';
          if (rid && target) {
            target = target.replace(/^\/+/, '');
            if (target.indexOf('xl/') !== 0) target = 'xl/' + target.replace(/^\.\//, '');
            relMap[rid] = target;
          }
        }
      }
      var sheets = [];
      if (wbKey) {
        var wbDoc = parseXmlText(entries[wbKey]);
        var shNodes = wbDoc.getElementsByTagName('sheet');
        for (var s = 0; s < shNodes.length; s++) {
          var name = shNodes[s].getAttribute('name') || ('Sheet ' + (s + 1));
          var rId = shNodes[s].getAttribute('r:id') || shNodes[s].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || '';
          var path = relMap[rId] || ('xl/worksheets/sheet' + (s + 1) + '.xml');
          if (entries[path]) {
            sheets.push({ name: name, path: path });
          }
        }
      }
      if (sheets.length === 0) {
        var fallbackPaths = Object.keys(entries).filter(function (k) {
          return /^xl\/worksheets\/sheet\d+\.xml$/i.test(k);
        }).sort();
        for (var f = 0; f < fallbackPaths.length; f++) {
          sheets.push({ name: 'Sheet ' + (f + 1), path: fallbackPaths[f] });
        }
      }
      return sheets;
    }

    function parseXlsxWorksheetGrid(entries, sheetPath, sharedStrings) {
      var wsBytes = entries[sheetPath];
      if (!wsBytes) throw new Error('Worksheet XML not found: ' + sheetPath);
      var wsDoc = parseXmlText(wsBytes);
      var rowNodes = wsDoc.getElementsByTagName('row');
      var grid = [];
      var expectedRowIdx = 0;

      for (var r = 0; r < rowNodes.length && grid.length < MAX_TABLE_ROWS + 5; r++) {
        var rowNumAttr = Number(rowNodes[r].getAttribute('r') || (expectedRowIdx + 1));
        while (expectedRowIdx + 1 < rowNumAttr && grid.length < MAX_TABLE_ROWS + 5) {
          grid.push([]);
          expectedRowIdx++;
        }
        var rowArr = [];
        var cells = rowNodes[r].getElementsByTagName('c');
        for (var c = 0; c < cells.length; c++) {
          var cell = cells[c];
          var ref = cell.getAttribute('r') || '';
          var colIdx = colLettersToZeroIndex(ref);
          if (colIdx < 0) colIdx = rowArr.length;
          if (colIdx >= MAX_TABLE_COLS + 4) continue;
          while (rowArr.length <= colIdx) rowArr.push('');

          var cType = cell.getAttribute('t') || '';
          var valText = '';
          if (cType === 'inlineStr') {
            var isT = cell.getElementsByTagName('t');
            var isParts = [];
            for (var k = 0; k < isT.length; k++) isParts.push(isT[k].textContent || '');
            valText = isParts.join('');
          } else {
            var vNode = cell.getElementsByTagName('v')[0];
            var rawVal = vNode ? (vNode.textContent || '') : '';
            if (cType === 's') {
              var sIdx = Number(rawVal);
              valText = isFinite(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : rawVal;
            } else if (cType === 'b') {
              valText = rawVal === '1' ? 'TRUE' : 'FALSE';
            } else {
              valText = rawVal;
            }
          }
          rowArr[colIdx] = valText;
        }
        grid.push(rowArr);
        expectedRowIdx++;
      }
      return grid;
    }

    function parseXlsxFile(fileOrBuffer, opts) {
      var o = opts || {};
      var fname = (fileOrBuffer && fileOrBuffer.name) || o.filename || 'Spreadsheet.xlsx';
      var bufPromise = fileOrBuffer && typeof fileOrBuffer.arrayBuffer === 'function'
        ? fileOrBuffer.arrayBuffer()
        : Promise.resolve(fileOrBuffer);
      return bufPromise.then(unzipEntriesFromBuffer).then(function (entries) {
        var sheets = getWorkbookSheetsFromZip(entries);
        if (sheets.length === 0) {
          throw new Error('No readable worksheets were found inside "' + fname + '".');
        }
        var sharedStrings = getSharedStringsFromZip(entries);
        var sheetNames = sheets.map(function (s) { return s.name; });
        var targetSheet = sheets[0];
        if (o.sheetName) {
          var found = sheets.find(function (s) { return s.name === o.sheetName; });
          if (found) targetSheet = found;
        }
        var grid = parseXlsxWorksheetGrid(entries, targetSheet.path, sharedStrings);
        var baseCap = String(fname).replace(/\.xlsx$/i, '');
        var res = normalizeGridResult(grid, {
          useFirstRowAsHeader: o.useFirstRowAsHeader !== false,
          caption: baseCap + (sheets.length > 1 ? ' (' + targetSheet.name + ')' : ''),
          sheetNames: sheetNames,
          activeSheetName: targetSheet.name
        });
        res._cachedXlsx = { entries: entries, sheets: sheets, sharedStrings: sharedStrings, filename: fname };
        return res;
      });
    }

    function parseGsheetSource(urlOrIdOrFileText, opts) {
      var o = opts || {};
      var raw = String(urlOrIdOrFileText || '').trim();
      var docId = '';
      var docUrl = '';
      var parsedJsonName = '';

      if (raw.charAt(0) === '{') {
        try {
          var gObj = JSON.parse(raw);
          docId = String(gObj.doc_id || gObj.spreadsheetId || gObj.id || '').trim();
          docUrl = String(gObj.url || '').trim();
          parsedJsonName = String(gObj.title || '').trim();
        } catch (_e) {}
      }
      if (!docId) {
        var m =
          raw.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,120})/) ||
          raw.match(/[?&]id=([A-Za-z0-9_-]{10,120})/) ||
          (/^[A-Za-z0-9_-]{16,120}$/.test(raw) ? [raw, raw] : null);
        if (m && m[1]) {
          docId = m[1];
        }
      }
      if (!docId && !docUrl) {
        return Promise.reject(new Error('Could not find a valid Google Sheet ID or URL inside the .gsheet file or input.'));
      }

      var b = bridge();
      var rpcPromise = typeof b.rpcCallEnvelope === 'function'
        ? b.rpcCallEnvelope('admin.spreadsheet.parseGsheet', {
            spreadsheetId: docId,
            url: docUrl || raw,
            sheetName: o.sheetName || '',
            useFirstRowAsHeader: o.useFirstRowAsHeader !== false
          })
        : Promise.reject({ code: 'ERR_UNKNOWN_ACTION', message: 'parseGsheet unavailable' });

      return rpcPromise
        .then(function (env) {
          var d = env.data || {};
          return {
            caption: d.caption || parsedJsonName || d.title || 'Google Sheet Table',
            headers: Array.isArray(d.headers) ? d.headers : [],
            rows: Array.isArray(d.rows) ? d.rows : [['']],
            sheetNames: Array.isArray(d.sheetNames) ? d.sheetNames : [],
            activeSheetName: d.activeSheetName || '',
            totalRows: d.totalRows || (d.rows ? d.rows.length : 0),
            totalCols: d.totalCols || (d.headers ? d.headers.length : 0),
            truncated: Boolean(d.truncated),
            _gsheetSource: { spreadsheetId: docId, url: docUrl || raw }
          };
        })
        .catch(function (rpcErr) {
          var msg = String((rpcErr && rpcErr.message) || '');
          var isUnregistered =
            (rpcErr && rpcErr.code === 'ERR_UNKNOWN_ACTION') ||
            msg.indexOf('Unknown') !== -1 ||
            msg.indexOf('parseGsheet') !== -1;
          if (!isUnregistered || !docId) {
            throw rpcErr;
          }
          var csvUrl = 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(docId) + '/export?format=csv';
          return fetch(csvUrl)
            .then(function (resp) {
              if (!resp.ok) {
                throw new Error('HTTP ' + resp.status);
              }
              return resp.text();
            })
            .then(function (csvText) {
              var parsed = parseDelimitedText(csvText, {
                useFirstRowAsHeader: o.useFirstRowAsHeader !== false,
                caption: parsedJsonName || 'Google Sheet Table'
              });
              parsed._gsheetSource = { spreadsheetId: docId, url: docUrl || raw };
              return parsed;
            })
            .catch(function () {
              throw new Error(
                'To import private .gsheet files directly, redeploy Google Apps Script with the updated Code.gs and CourseService.gs \u2014 OR download the Google Sheet as .xlsx / .csv and import it here.'
              );
            });
        });
    }

    return Object.freeze({
      MAX_ROWS: MAX_TABLE_ROWS,
      MAX_COLS: MAX_TABLE_COLS,
      parseXlsxFile: parseXlsxFile,
      parseDelimitedText: parseDelimitedText,
      parseGsheetSource: parseGsheetSource,
      normalizeGridResult: normalizeGridResult,
      switchCachedXlsxSheet: function (cachedXlsx, sheetName, useHeader) {
        var target = cachedXlsx.sheets.find(function (s) { return s.name === sheetName; }) || cachedXlsx.sheets[0];
        var grid = parseXlsxWorksheetGrid(cachedXlsx.entries, target.path, cachedXlsx.sharedStrings);
        var baseCap = String(cachedXlsx.filename || 'Spreadsheet').replace(/\.xlsx$/i, '');
        var res = normalizeGridResult(grid, {
          useFirstRowAsHeader: useHeader !== false,
          caption: baseCap + (cachedXlsx.sheets.length > 1 ? ' (' + target.name + ')' : ''),
          sheetNames: cachedXlsx.sheets.map(function (s) { return s.name; }),
          activeSheetName: target.name
        });
        res._cachedXlsx = cachedXlsx;
        return res;
      }
    });
  })();

  /* ======================================================================
   * QUESTION DATA TABLE EDITOR MODAL (PBQuestionTableEditor)
   * ====================================================================== */
  var PBQuestionTableEditor = (function () {
    var pbTableEditorSession = {
      onSaveCallback: null,
      useFirstRowAsHeader: true,
      headers: ['Parameter', 'Control', 'Treatment'],
      rows: [
        ['Rate (umol/min)', '0.42', '1.18'],
        ['pH', '7.0', '7.2']
      ],
      caption: '',
      cachedXlsx: null,
      gsheetSource: null
    };

    function renderTableEditorGridDom() {
      var host = document.getElementById('pb-table-grid-editor-host');
      var dimBadge = document.getElementById('pb-table-dim-badge');
      if (!host) return;
      while (host.firstChild) host.removeChild(host.firstChild);

      var rows = pbTableEditorSession.rows;
      var headers = pbTableEditorSession.headers;
      var colCount = Math.max(
        1,
        pbTableEditorSession.useFirstRowAsHeader && headers.length > 0
          ? headers.length
          : (rows[0] ? rows[0].length : 1)
      );

      for (var r = 0; r < rows.length; r++) {
        while (rows[r].length < colCount) rows[r].push('');
        if (rows[r].length > colCount) rows[r] = rows[r].slice(0, colCount);
      }
      if (pbTableEditorSession.useFirstRowAsHeader) {
        while (headers.length < colCount) headers.push('Header ' + (headers.length + 1));
        if (headers.length > colCount) headers = pbTableEditorSession.headers = headers.slice(0, colCount);
      }

      if (dimBadge) {
        dimBadge.textContent =
          colCount + ' cols \u00D7 ' + rows.length + ' data rows' +
          (pbTableEditorSession.useFirstRowAsHeader ? ' (+ header)' : '');
      }

      var tbl = document.createElement('table');
      tbl.className = 'pb-table-grid-editor';

      if (pbTableEditorSession.useFirstRowAsHeader) {
        var thead = document.createElement('thead');
        var hTr = document.createElement('tr');
        var corner = document.createElement('th');
        corner.className = 'pb-table-row-idx-col';
        corner.textContent = 'Hdr';
        hTr.appendChild(corner);

        for (var hc = 0; hc < colCount; hc++) {
          (function (colIdx) {
            var th = document.createElement('th');
            var inp = document.createElement('input');
            inp.type = 'text';
            inp.maxLength = 200;
            inp.className = 'pb-table-grid-input is-header-cell';
            inp.value = headers[colIdx] || '';
            inp.placeholder = 'Col ' + (colIdx + 1);
            inp.setAttribute('aria-label', 'Header column ' + (colIdx + 1));
            inp.addEventListener('input', function () {
              headers[colIdx] = inp.value;
            });
            th.appendChild(inp);
            hTr.appendChild(th);
          })(hc);
        }
        thead.appendChild(hTr);
        tbl.appendChild(thead);
      }

      var tbody = document.createElement('tbody');
      for (var ri = 0; ri < rows.length; ri++) {
        (function (rowIdx) {
          var tr = document.createElement('tr');
          var idxTd = document.createElement('td');
          idxTd.className = 'pb-table-row-idx-col';
          idxTd.textContent = String(rowIdx + 1);
          tr.appendChild(idxTd);

          for (var ci = 0; ci < colCount; ci++) {
            (function (cIdx) {
              var td = document.createElement('td');
              var cInp = document.createElement('input');
              cInp.type = 'text';
              cInp.maxLength = 300;
              cInp.className = 'pb-table-grid-input';
              cInp.value = rows[rowIdx][cIdx] || '';
              cInp.setAttribute('aria-label', 'Row ' + (rowIdx + 1) + ' Column ' + (cIdx + 1));
              cInp.addEventListener('input', function () {
                rows[rowIdx][cIdx] = cInp.value;
              });
              td.appendChild(cInp);
              tr.appendChild(td);
            })(ci);
          }
          tbody.appendChild(tr);
        })(ri);
      }
      tbl.appendChild(tbody);
      host.appendChild(tbl);
    }

    function syncTableEditorModalControls() {
      var capInp = document.getElementById('input-pb-table-caption');
      var hdrChk = document.getElementById('chk-pb-table-first-row-header');
      if (capInp) capInp.value = pbTableEditorSession.caption || '';
      if (hdrChk) hdrChk.checked = Boolean(pbTableEditorSession.useFirstRowAsHeader);
      renderTableEditorGridDom();
    }

    function applyImportedTablePayloadToModal(parsedTable, sourceLabel) {
      if (!parsedTable) return;
      var hasHdr = Array.isArray(parsedTable.headers) && parsedTable.headers.length > 0;
      pbTableEditorSession.useFirstRowAsHeader = hasHdr;
      pbTableEditorSession.headers = hasHdr ? parsedTable.headers.slice() : [];
      pbTableEditorSession.rows =
        Array.isArray(parsedTable.rows) && parsedTable.rows.length > 0
          ? parsedTable.rows.map(function (r) { return Array.isArray(r) ? r.slice() : []; })
          : [['']];
      pbTableEditorSession.caption = parsedTable.caption || pbTableEditorSession.caption || '';
      pbTableEditorSession.cachedXlsx = parsedTable._cachedXlsx || null;
      pbTableEditorSession.gsheetSource = parsedTable._gsheetSource || null;

      var pickerWrap = document.getElementById('pb-table-sheet-picker-wrap');
      var pickerSel = document.getElementById('select-pb-table-sheet-name');
      var names = Array.isArray(parsedTable.sheetNames) ? parsedTable.sheetNames : [];
      if (pickerWrap && pickerSel) {
        while (pickerSel.firstChild) pickerSel.removeChild(pickerSel.firstChild);
        if (names.length > 1) {
          names.forEach(function (nm) {
            var opt = document.createElement('option');
            opt.value = nm;
            opt.textContent = nm;
            if (nm === parsedTable.activeSheetName) opt.selected = true;
            pickerSel.appendChild(opt);
          });
          pickerWrap.classList.remove('hidden');
        } else {
          pickerWrap.classList.add('hidden');
        }
      }

      var st = document.getElementById('pb-table-import-status');
      if (st) {
        var note =
          (sourceLabel ? sourceLabel + ': ' : '') +
          'Loaded ' +
          pbTableEditorSession.rows.length +
          ' data row(s)' +
          (hasHdr ? ' + header row' : '') +
          (parsedTable.activeSheetName ? ' from "' + parsedTable.activeSheetName + '"' : '') +
          '.';
        if (parsedTable.truncated) {
          note += ' Note: Large spreadsheets are capped at 40 data rows \u00D7 12 columns to fit exam cards.';
        }
        st.textContent = note;
        st.style.color = '#0F766E';
      }
      syncTableEditorModalControls();
    }

    function bindOnce() {
      var cancelBtn = document.getElementById('btn-pb-table-editor-cancel');
      var saveBtn = document.getElementById('btn-pb-table-save');
      var backdrop = document.getElementById('modal-pb-table-editor');
      if (backdrop && backdrop.dataset && backdrop.dataset.boundModal === '1') return;
      if (backdrop && backdrop.dataset) backdrop.dataset.boundModal = '1';

      function closeTbl() {
        var b = bridge();
        if (typeof b.closeModalDialog === 'function') {
          b.closeModalDialog('modal-pb-table-editor');
        } else if (backdrop) {
          backdrop.classList.add('hidden');
        }
      }
      if (cancelBtn) cancelBtn.addEventListener('click', closeTbl);
      if (backdrop) {
        backdrop.addEventListener('click', function (evt) {
          if (evt && evt.target === backdrop) closeTbl();
        });
      }

      var capInp = document.getElementById('input-pb-table-caption');
      if (capInp) {
        capInp.addEventListener('input', function () {
          pbTableEditorSession.caption = capInp.value;
        });
      }
      var hdrChk = document.getElementById('chk-pb-table-first-row-header');
      if (hdrChk) {
        hdrChk.addEventListener('change', function () {
          var nextUse = Boolean(hdrChk.checked);
          if (nextUse === pbTableEditorSession.useFirstRowAsHeader) return;
          if (nextUse) {
            if (pbTableEditorSession.rows.length >= 2) {
              pbTableEditorSession.headers = pbTableEditorSession.rows.shift().slice();
            } else {
              var cLen = pbTableEditorSession.rows[0] ? pbTableEditorSession.rows[0].length : 3;
              pbTableEditorSession.headers = [];
              for (var i = 0; i < cLen; i++) pbTableEditorSession.headers.push('Column ' + (i + 1));
            }
          } else if (pbTableEditorSession.headers.length > 0) {
            pbTableEditorSession.rows.unshift(pbTableEditorSession.headers.slice());
            pbTableEditorSession.headers = [];
          }
          pbTableEditorSession.useFirstRowAsHeader = nextUse;
          renderTableEditorGridDom();
        });
      }

      var addRowBtn = document.getElementById('btn-pb-table-add-row');
      var delRowBtn = document.getElementById('btn-pb-table-del-row');
      var addColBtn = document.getElementById('btn-pb-table-add-col');
      var delColBtn = document.getElementById('btn-pb-table-del-col');
      if (addRowBtn) {
        addRowBtn.addEventListener('click', function () {
          if (pbTableEditorSession.rows.length >= 40) {
            toast('info', 'Row Limit', 'Tables support up to 40 data rows.');
            return;
          }
          var cols = pbTableEditorSession.useFirstRowAsHeader && pbTableEditorSession.headers.length > 0
            ? pbTableEditorSession.headers.length
            : (pbTableEditorSession.rows[0] ? pbTableEditorSession.rows[0].length : 3);
          pbTableEditorSession.rows.push(new Array(cols + 1).join(',').split(',').map(function () { return ''; }));
          renderTableEditorGridDom();
        });
      }
      if (delRowBtn) {
        delRowBtn.addEventListener('click', function () {
          if (pbTableEditorSession.rows.length <= 1) return;
          pbTableEditorSession.rows.pop();
          renderTableEditorGridDom();
        });
      }
      if (addColBtn) {
        addColBtn.addEventListener('click', function () {
          var curCols = pbTableEditorSession.useFirstRowAsHeader && pbTableEditorSession.headers.length > 0
            ? pbTableEditorSession.headers.length
            : (pbTableEditorSession.rows[0] ? pbTableEditorSession.rows[0].length : 1);
          if (curCols >= 12) {
            toast('info', 'Column Limit', 'Tables support up to 12 columns.');
            return;
          }
          if (pbTableEditorSession.useFirstRowAsHeader) {
            pbTableEditorSession.headers.push('Col ' + (curCols + 1));
          }
          for (var r = 0; r < pbTableEditorSession.rows.length; r++) {
            pbTableEditorSession.rows[r].push('');
          }
          renderTableEditorGridDom();
        });
      }
      if (delColBtn) {
        delColBtn.addEventListener('click', function () {
          var curCols = pbTableEditorSession.useFirstRowAsHeader && pbTableEditorSession.headers.length > 0
            ? pbTableEditorSession.headers.length
            : (pbTableEditorSession.rows[0] ? pbTableEditorSession.rows[0].length : 1);
          if (curCols <= 1) return;
          if (pbTableEditorSession.useFirstRowAsHeader && pbTableEditorSession.headers.length > 1) {
            pbTableEditorSession.headers.pop();
          }
          for (var r = 0; r < pbTableEditorSession.rows.length; r++) {
            pbTableEditorSession.rows[r].pop();
          }
          renderTableEditorGridDom();
        });
      }

      var fileInp = document.getElementById('input-pb-table-import-file');
      var impFileBtn = document.getElementById('btn-pb-table-import-file');
      function handleTableFileChosen(fileObj) {
        if (!fileObj) return;
        var st = document.getElementById('pb-table-import-status');
        if (st) {
          st.textContent = 'Reading "' + fileObj.name + '"...';
          st.style.color = '#0F766E';
        }
        var lowerName = String(fileObj.name || '').toLowerCase();
        var hdrChkEl = document.getElementById('chk-pb-table-first-row-header');
        var useHeader = hdrChkEl ? Boolean(hdrChkEl.checked) : true;
        var workPromise;
        if (/\.xlsx$/.test(lowerName)) {
          workPromise = PBSpreadsheetTableImporter.parseXlsxFile(fileObj, {
            useFirstRowAsHeader: useHeader,
            filename: fileObj.name
          });
        } else if (/\.gsheet$/.test(lowerName)) {
          workPromise = fileObj.text().then(function (txt) {
            return PBSpreadsheetTableImporter.parseGsheetSource(txt, {
              useFirstRowAsHeader: useHeader
            });
          });
        } else if (/\.(csv|tsv|txt)$/.test(lowerName)) {
          workPromise = fileObj.text().then(function (txt) {
            return PBSpreadsheetTableImporter.parseDelimitedText(txt, {
              useFirstRowAsHeader: useHeader,
              caption: String(fileObj.name || '').replace(/\.(csv|tsv|txt)$/i, '')
            });
          });
        } else if (/\.xls$/.test(lowerName)) {
          workPromise = Promise.reject(new Error('Legacy binary .xls format is not supported in browser. Save as .xlsx or .csv and re-import.'));
        } else {
          workPromise = Promise.reject(new Error('Unsupported file extension. Upload .xlsx, .gsheet, .csv, or .tsv.'));
        }
        workPromise
          .then(function (parsed) {
            applyImportedTablePayloadToModal(parsed, fileObj.name);
          })
          .catch(function (err) {
            if (st) {
              st.textContent = (err && err.message) || 'Failed to parse spreadsheet file.';
              st.style.color = '#B91C1C';
            }
          });
      }
      if (fileInp) {
        fileInp.addEventListener('change', function () {
          if (fileInp.files && fileInp.files[0]) handleTableFileChosen(fileInp.files[0]);
        });
      }
      if (impFileBtn) {
        impFileBtn.addEventListener('click', function () {
          if (fileInp && fileInp.files && fileInp.files[0]) {
            handleTableFileChosen(fileInp.files[0]);
          } else if (fileInp) {
            fileInp.click();
          }
        });
      }

      var fetchSheetBtn = document.getElementById('btn-pb-table-gsheet-fetch');
      if (fetchSheetBtn) {
        fetchSheetBtn.addEventListener('click', function () {
          var urlVal = ((document.getElementById('input-pb-table-gsheet-url') || {}).value || '').trim();
          var hdrChkEl = document.getElementById('chk-pb-table-first-row-header');
          var useHeader = hdrChkEl ? Boolean(hdrChkEl.checked) : true;
          var st = document.getElementById('pb-table-import-status');
          if (!urlVal) {
            if (st) {
              st.textContent = 'Enter a Google Sheets URL or Spreadsheet ID first.';
              st.style.color = '#B91C1C';
            }
            return;
          }
          var b = bridge();
          var runTask = function () {
            return PBSpreadsheetTableImporter.parseGsheetSource(urlVal, {
              useFirstRowAsHeader: useHeader
            })
              .then(function (parsed) {
                applyImportedTablePayloadToModal(parsed, 'Google Sheets');
              })
              .catch(function (err) {
                if (st) {
                  st.textContent = (err && err.message) || 'Unable to import Google Sheet.';
                  st.style.color = '#B91C1C';
                }
              });
          };
          if (typeof b.runButtonWithLoadingState === 'function') {
            b.runButtonWithLoadingState(fetchSheetBtn, 'Importing...', runTask);
          } else {
            runTask();
          }
        });
      }

      var sheetSel = document.getElementById('select-pb-table-sheet-name');
      if (sheetSel) {
        sheetSel.addEventListener('change', function () {
          var hdrChkEl = document.getElementById('chk-pb-table-first-row-header');
          var useHeader = hdrChkEl ? Boolean(hdrChkEl.checked) : true;
          var chosen = sheetSel.value;
          if (pbTableEditorSession.cachedXlsx) {
            var sw = PBSpreadsheetTableImporter.switchCachedXlsxSheet(
              pbTableEditorSession.cachedXlsx,
              chosen,
              useHeader
            );
            applyImportedTablePayloadToModal(sw, pbTableEditorSession.cachedXlsx.filename);
          } else if (pbTableEditorSession.gsheetSource) {
            PBSpreadsheetTableImporter.parseGsheetSource(
              pbTableEditorSession.gsheetSource.url || pbTableEditorSession.gsheetSource.spreadsheetId,
              { sheetName: chosen, useFirstRowAsHeader: useHeader }
            )
              .then(function (parsed) {
                applyImportedTablePayloadToModal(parsed, 'Google Sheets');
              })
              .catch(function (err) {
                var st = document.getElementById('pb-table-import-status');
                if (st) {
                  st.textContent = (err && err.message) || 'Failed to switch worksheet.';
                  st.style.color = '#B91C1C';
                }
              });
          }
        });
      }

      var togglePasteBtn = document.getElementById('btn-pb-table-toggle-paste');
      var pasteDrawer = document.getElementById('pb-table-paste-drawer');
      if (togglePasteBtn && pasteDrawer) {
        togglePasteBtn.addEventListener('click', function () {
          pasteDrawer.classList.toggle('hidden');
        });
      }
      var applyPasteBtn = document.getElementById('btn-pb-table-apply-paste');
      if (applyPasteBtn) {
        applyPasteBtn.addEventListener('click', function () {
          var rawPaste = ((document.getElementById('textarea-pb-table-paste') || {}).value || '');
          var hdrChkEl = document.getElementById('chk-pb-table-first-row-header');
          var useHeader = hdrChkEl ? Boolean(hdrChkEl.checked) : true;
          if (!rawPaste.trim()) return;
          var parsed = PBSpreadsheetTableImporter.parseDelimitedText(rawPaste, {
            useFirstRowAsHeader: useHeader,
            caption: pbTableEditorSession.caption || ''
          });
          applyImportedTablePayloadToModal(parsed, 'Pasted Grid');
          if (pasteDrawer) pasteDrawer.classList.add('hidden');
        });
      }

      if (saveBtn) {
        saveBtn.addEventListener('click', function () {
          var captionTxt = ((document.getElementById('input-pb-table-caption') || {}).value || '').trim().slice(0, 240);
          var outBlock = {
            type: 'table',
            caption: captionTxt,
            headers: pbTableEditorSession.useFirstRowAsHeader
              ? pbTableEditorSession.headers.map(function (h) { return String(h || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200); })
              : [],
            rows: pbTableEditorSession.rows.map(function (r) {
              return r.map(function (c) { return String(c || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300); });
            })
          };
          var cb = pbTableEditorSession.onSaveCallback;
          closeTbl();
          if (typeof cb === 'function') cb(outBlock);
        });
      }
    }

    function open(initialTableBlock, onApplyFn) {
      bindOnce();
      var b = bridge();
      if (typeof b.preserveReturnModal === 'function') {
        b.preserveReturnModal('modal-pb-table-editor');
      }
      pbTableEditorSession.onSaveCallback = typeof onApplyFn === 'function' ? onApplyFn : null;
      pbTableEditorSession.cachedXlsx = null;
      pbTableEditorSession.gsheetSource = null;

      if (initialTableBlock && initialTableBlock.type === 'table') {
        var hasH = Array.isArray(initialTableBlock.headers) && initialTableBlock.headers.length > 0;
        pbTableEditorSession.useFirstRowAsHeader = hasH;
        pbTableEditorSession.headers = hasH ? initialTableBlock.headers.slice() : [];
        pbTableEditorSession.rows =
          Array.isArray(initialTableBlock.rows) && initialTableBlock.rows.length > 0
            ? initialTableBlock.rows.map(function (r) { return Array.isArray(r) ? r.slice() : []; })
            : [['', '', ''], ['', '', '']];
        pbTableEditorSession.caption = initialTableBlock.caption || '';
      } else {
        pbTableEditorSession.useFirstRowAsHeader = true;
        pbTableEditorSession.headers = ['Column 1', 'Column 2', 'Column 3'];
        pbTableEditorSession.rows = [
          ['', '', ''],
          ['', '', ''],
          ['', '', '']
        ];
        pbTableEditorSession.caption = '';
      }

      var fileInp = document.getElementById('input-pb-table-import-file');
      var urlInp = document.getElementById('input-pb-table-gsheet-url');
      var pasteDrawer = document.getElementById('pb-table-paste-drawer');
      var pasteTxt = document.getElementById('textarea-pb-table-paste');
      var pickerWrap = document.getElementById('pb-table-sheet-picker-wrap');
      var st = document.getElementById('pb-table-import-status');
      if (fileInp) fileInp.value = '';
      if (urlInp) urlInp.value = '';
      if (pasteDrawer) pasteDrawer.classList.add('hidden');
      if (pasteTxt) pasteTxt.value = '';
      if (pickerWrap) pickerWrap.classList.add('hidden');
      if (st) {
        st.textContent = 'Ready: edit cells below or upload .xlsx, .gsheet, or .csv to auto-convert into a table.';
        st.style.color = 'var(--color-text-muted)';
      }

      syncTableEditorModalControls();
      if (typeof b.openModalDialog === 'function') {
        b.openModalDialog('modal-pb-table-editor', 'input-pb-table-caption');
      } else {
        var modal = document.getElementById('modal-pb-table-editor');
        if (modal) modal.classList.remove('hidden');
      }
    }

    return Object.freeze({
      open: open,
      bindOnce: bindOnce
    });
  })();

  /* ======================================================================
   * WORD-STYLE INLINE RICH EDITOR (PBWordRichEditor)
   * ContentEditable rich editor + sticky Biology/Greek/Equation toolbar
   * ====================================================================== */
  var PBWordRichEditor = (function () {
    var GREEK_AND_BIO_SYMBOLS = [
      { ch: '\u03B1', label: 'alpha (\u03B1) \u2014 type \\alpha + Space' },
      { ch: '\u03B2', label: 'beta (\u03B2) e.g. \u03B2-glycosidic \u2014 type \\beta- or \\beta + Space' },
      { ch: '\u03B3', label: 'gamma (\u03B3) \u2014 type \\gamma + Space' },
      { ch: '\u03B4', label: 'delta (\u03B4) \u2014 type \\delta + Space' },
      { ch: '\u03B5', label: 'epsilon (\u03B5) \u2014 type \\epsilon + Space' },
      { ch: '\u03B8', label: 'theta (\u03B8) \u2014 type \\theta + Space' },
      { ch: '\u03BB', label: 'lambda (\u03BB) \u2014 type \\lambda + Space' },
      { ch: '\u03BC', label: 'micro / mu (\u03BC) \u2014 type \\mu + Space' },
      { ch: '\u03C0', label: 'pi (\u03C0) \u2014 type \\pi + Space' },
      { ch: '\u03C1', label: 'rho (\u03C1) \u2014 type \\rho + Space' },
      { ch: '\u03C3', label: 'sigma (\u03C3) \u2014 type \\sigma + Space' },
      { ch: '\u03C6', label: 'phi (\u03C6) \u2014 type \\phi + Space' },
      { ch: '\u03C9', label: 'omega (\u03C9) \u2014 type \\omega + Space' },
      { ch: '\u0394', label: 'Delta (\u0394) \u2014 type \\Delta + Space' },
      { ch: '\u03A3', label: 'Sigma (\u03A3) \u2014 type \\Sigma + Space' },
      { ch: '\u03A9', label: 'Omega (\u03A9) \u2014 type \\Omega + Space' },
      { ch: '\u2192', label: 'Reaction Arrow (\u2192) \u2014 type \\-> + Space' },
      { ch: '\u21CC', label: 'Reversible Arrow (\u21CC) \u2014 type \\<=> + Space' },
      { ch: '\u00B1', label: 'Plus-Minus (\u00B1) \u2014 type \\+- + Space' },
      { ch: '\u00B0', label: 'Degree (\u00B0)' },
      { ch: '\u00D7', label: 'Multiply (\u00D7)' },
      { ch: '\u00F7', label: 'Divide (\u00F7)' },
      { ch: '\u2264', label: 'Less than or equal (\u2264)' },
      { ch: '\u2265', label: 'Greater than or equal (\u2265)' },
      { ch: '\u2260', label: 'Not equal (\u2260)' },
      { ch: '\u2248', label: 'Approximately equal (\u2248)' },
      { ch: '\u221A', label: 'Square root (\u221A)' },
      { ch: '\u221E', label: 'Infinity (\u221E)' }
    ];

    var BACKSLASH_MACRO_MAP = {
      '\\alpha': '\u03B1',
      '\\beta': '\u03B2',
      '\\gamma': '\u03B3',
      '\\delta': '\u03B4',
      '\\epsilon': '\u03B5',
      '\\theta': '\u03B8',
      '\\lambda': '\u03BB',
      '\\mu': '\u03BC',
      '\\pi': '\u03C0',
      '\\rho': '\u03C1',
      '\\sigma': '\u03C3',
      '\\phi': '\u03C6',
      '\\omega': '\u03C9',
      '\\Delta': '\u0394',
      '\\Sigma': '\u03A3',
      '\\Omega': '\u03A9',
      '\\times': '\u00D7',
      '\\div': '\u00F7',
      '\\pm': '\u00B1',
      '\\le': '\u2264',
      '\\leq': '\u2264',
      '\\ge': '\u2265',
      '\\geq': '\u2265',
      '\\neq': '\u2260',
      '\\approx': '\u2248',
      '\\infty': '\u221E',
      '\\->': '\u2192',
      '\\<=>': '\u21CC',
      '\\+-': '\u00B1'
    };

    var registeredToolbars = [];
    var activeEditorInstance = null;
    var selectionListenerAttached = false;

    function sameSpanStyle(a, b) {
      return (
        Boolean(a.bold) === Boolean(b.bold) &&
        Boolean(a.italic) === Boolean(b.italic) &&
        Boolean(a.underline) === Boolean(b.underline) &&
        Boolean(a.sup) === Boolean(b.sup) &&
        Boolean(a.sub) === Boolean(b.sub)
      );
    }

    function normalizeSpansList(rawSpans) {
      var out = [];
      for (var i = 0; i < rawSpans.length; i++) {
        var s = rawSpans[i];
        if (!s || s.text === undefined || s.text === null) continue;
        var txt = toArabicNumerals(String(s.text)).replace(/\u00A0/g, ' ');
        if (!txt) continue;
        var clean = { text: txt };
        if (s.bold) clean.bold = true;
        if (s.italic) clean.italic = true;
        if (s.underline) clean.underline = true;
        if (s.sup) clean.sup = true;
        else if (s.sub) clean.sub = true;
        if (out.length > 0 && sameSpanStyle(out[out.length - 1], clean)) {
          out[out.length - 1].text += clean.text;
        } else {
          out.push(clean);
        }
      }
      return out.length > 0 ? out : [{ text: '' }];
    }

    function editableDomToRichTextDoc(rootEl, opt_extraBlocks) {
      if (!rootEl) return createEmptyRichDoc();
      var paragraphs = [[]];

      function walkNode(node, fmt) {
        if (!node) return;
        if (node.nodeType === 3) {
          var val = node.nodeValue || '';
          if (val) {
            var sp = { text: val };
            if (fmt.bold) sp.bold = true;
            if (fmt.italic) sp.italic = true;
            if (fmt.underline) sp.underline = true;
            if (fmt.sup) sp.sup = true;
            else if (fmt.sub) sp.sub = true;
            paragraphs[paragraphs.length - 1].push(sp);
          }
          return;
        }
        if (node.nodeType !== 1) return;
        var tag = String(node.tagName || '').toUpperCase();
        if (tag === 'BR') {
          if (node.parentNode !== rootEl || node.nextSibling) {
            paragraphs.push([]);
          }
          return;
        }
        var isBlock = tag === 'DIV' || tag === 'P' || tag === 'LI';
        if (isBlock && paragraphs[paragraphs.length - 1].length > 0) {
          paragraphs.push([]);
        }
        var nextFmt = {
          bold: fmt.bold || tag === 'B' || tag === 'STRONG',
          italic: fmt.italic || tag === 'I' || tag === 'EM',
          underline: fmt.underline || tag === 'U',
          sup: tag === 'SUP' ? true : tag === 'SUB' ? false : fmt.sup,
          sub: tag === 'SUB' ? true : tag === 'SUP' ? false : fmt.sub
        };
        var st = node.style;
        if (st) {
          if (st.fontWeight === 'bold' || st.fontWeight === '700' || st.fontWeight === '600') nextFmt.bold = true;
          if (st.fontStyle === 'italic') nextFmt.italic = true;
          if (st.textDecoration && st.textDecoration.indexOf('underline') !== -1) nextFmt.underline = true;
          if (st.verticalAlign === 'super') { nextFmt.sup = true; nextFmt.sub = false; }
          else if (st.verticalAlign === 'sub') { nextFmt.sub = true; nextFmt.sup = false; }
        }
        for (var c = 0; c < node.childNodes.length; c++) {
          walkNode(node.childNodes[c], nextFmt);
        }
        if (isBlock && node.nextSibling) {
          paragraphs.push([]);
        }
      }

      walkNode(rootEl, {});
      while (paragraphs.length > 1 && paragraphs[paragraphs.length - 1].length === 0) {
        paragraphs.pop();
      }
      var blocks = [];
      for (var p = 0; p < paragraphs.length; p++) {
        var normSpans = normalizeSpansList(paragraphs[p]);
        var hasParaTxt = normSpans.some(function (sp) { return Boolean(sp && sp.text); });
        if (hasParaTxt || !(Array.isArray(opt_extraBlocks) && opt_extraBlocks.length > 0) || p > 0) {
          blocks.push({
            type: 'paragraph',
            spans: normSpans
          });
        }
      }
      if (Array.isArray(opt_extraBlocks)) {
        for (var eb = 0; eb < opt_extraBlocks.length; eb++) {
          if (opt_extraBlocks[eb] && typeof opt_extraBlocks[eb] === 'object') {
            blocks.push(opt_extraBlocks[eb]);
          }
        }
      }
      if (blocks.length === 0) return createEmptyRichDoc();
      return {
        schemaVersion: 'pb-richtext-v1',
        blocks: blocks
      };
    }

    function richTextDocToEditableDom(rootEl, richDoc, opt_outExtraBlocks) {
      if (!rootEl) return;
      while (rootEl.firstChild) rootEl.removeChild(rootEl.firstChild);
      var doc = cloneRichDoc(richDoc);
      var blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
      var hasText = false;
      var paraIdx = 0;
      for (var b = 0; b < blocks.length; b++) {
        var blk = blocks[b];
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type !== 'paragraph' || !Array.isArray(blk.spans)) {
          if (Array.isArray(opt_outExtraBlocks)) {
            opt_outExtraBlocks.push(blk);
          }
          continue;
        }
        if (paraIdx > 0) {
          rootEl.appendChild(document.createElement('br'));
        }
        paraIdx++;
        for (var s = 0; s < blk.spans.length; s++) {
          var sp = blk.spans[s];
          if (!sp || !sp.text) continue;
          hasText = true;
          var node = document.createTextNode(toArabicNumerals(String(sp.text)));
          if (sp.underline) {
            var u = document.createElement('u');
            u.appendChild(node);
            node = u;
          }
          if (sp.italic) {
            var iEl = document.createElement('i');
            iEl.appendChild(node);
            node = iEl;
          }
          if (sp.bold) {
            var bEl = document.createElement('b');
            bEl.appendChild(node);
            node = bEl;
          }
          if (sp.sup) {
            var supEl = document.createElement('sup');
            supEl.appendChild(node);
            node = supEl;
          } else if (sp.sub) {
            var subEl = document.createElement('sub');
            subEl.appendChild(node);
            node = subEl;
          }
          rootEl.appendChild(node);
        }
      }
      if (!hasText) {
        while (rootEl.firstChild) rootEl.removeChild(rootEl.firstChild);
      }
      if (rootEl.classList) {
        rootEl.classList.toggle('is-empty', !hasText);
      }
    }

    function saveSelectionRange(el) {
      var sel = window.getSelection && window.getSelection();
      if (!sel || sel.rangeCount === 0) return null;
      var range = sel.getRangeAt(0);
      if (el.contains(range.commonAncestorContainer)) {
        return range.cloneRange();
      }
      return null;
    }

    function restoreOrFocusEditor(inst) {
      if (!inst || !inst.el) return;
      if (document.activeElement !== inst.el) {
        inst.el.focus();
      }
      if (inst.savedRange && window.getSelection) {
        try {
          if (inst.el.contains(inst.savedRange.commonAncestorContainer)) {
            var sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(inst.savedRange);
            return;
          }
        } catch (_ignoreRangeErr) {}
      }
      var sel2 = window.getSelection && window.getSelection();
      if (sel2 && (!sel2.rangeCount || !inst.el.contains(sel2.anchorNode))) {
        var endRange = document.createRange();
        endRange.selectNodeContents(inst.el);
        endRange.collapse(false);
        sel2.removeAllRanges();
        sel2.addRange(endRange);
      }
    }

    function applyFormatCommand(inst, cmd) {
      if (!inst || !inst.el) return;
      restoreOrFocusEditor(inst);
      try {
        if (cmd === 'subscript') {
          if (document.queryCommandState('superscript')) {
            document.execCommand('superscript', false, null);
          }
          document.execCommand('subscript', false, null);
        } else if (cmd === 'superscript') {
          if (document.queryCommandState('subscript')) {
            document.execCommand('subscript', false, null);
          }
          document.execCommand('superscript', false, null);
        } else if (cmd === 'removeFormat') {
          if (document.queryCommandState('subscript')) document.execCommand('subscript', false, null);
          if (document.queryCommandState('superscript')) document.execCommand('superscript', false, null);
          document.execCommand('removeFormat', false, null);
        } else {
          document.execCommand(cmd, false, null);
        }
      } catch (_ignoreCmdErr) {}
      inst.savedRange = saveSelectionRange(inst.el);
      inst.notifyChange();
      refreshAllToolbarStates();
    }

    function insertSymbolIntoEditor(inst, ch) {
      if (!inst || !inst.el) return;
      restoreOrFocusEditor(inst);
      try {
        document.execCommand('insertText', false, ch);
      } catch (_ignoreInsErr) {
        inst.el.appendChild(document.createTextNode(ch));
      }
      inst.savedRange = saveSelectionRange(inst.el);
      inst.notifyChange();
      refreshAllToolbarStates();
    }

    function replaceMacroRange(inst, rangeStartContainer, startOff, endOff, replacementText) {
      var sel = window.getSelection && window.getSelection();
      if (!sel) return false;
      var replaceRange = document.createRange();
      replaceRange.setStart(rangeStartContainer, startOff);
      replaceRange.setEnd(rangeStartContainer, endOff);
      sel.removeAllRanges();
      sel.addRange(replaceRange);
      document.execCommand('insertText', false, replacementText);
      inst.savedRange = saveSelectionRange(inst.el);
      inst.notifyChange();
      return true;
    }

    function tryExpandBackslashMacroAtCaret(inst, triggerChar) {
      if (!inst || !inst.el || !window.getSelection) return false;
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
      var range = sel.getRangeAt(0);
      if (range.startContainer.nodeType !== 3) return false;
      var nodeVal = range.startContainer.nodeValue || '';
      var offset = range.startOffset;
      var beforeCaret = nodeVal.slice(0, offset);
      var match = beforeCaret.match(/(\\[A-Za-z>+<=+\-]+)$/);
      if (!match) return false;
      var token = match[1];
      if (triggerChar === '-' && !/^\\[A-Za-z]+$/.test(token)) return false;
      var symbol = BACKSLASH_MACRO_MAP[token];
      if (!symbol) return false;
      var insertedText = triggerChar === '-' ? symbol + '-' : triggerChar === ' ' ? symbol + ' ' : symbol;
      return replaceMacroRange(inst, range.startContainer, offset - token.length, offset, insertedText);
    }

    function tryExpandBackslashMacroAfterInput(inst) {
      if (!inst || !inst.el || !window.getSelection) return false;
      var sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
      var range = sel.getRangeAt(0);
      if (range.startContainer.nodeType !== 3) return false;
      var nodeVal = range.startContainer.nodeValue || '';
      var offset = range.startOffset;
      var beforeCaret = nodeVal.slice(0, offset);
      var m = beforeCaret.match(/(\\[A-Za-z>+<=+\-]+)([\u00A0 \-])$/);
      if (m) {
        var tok = m[1];
        var sep = m[2] === '\u00A0' ? ' ' : m[2];
        if (!(sep === '-' && !/^\\[A-Za-z]+$/.test(tok)) && BACKSLASH_MACRO_MAP[tok]) {
          return replaceMacroRange(
            inst,
            range.startContainer,
            offset - (tok.length + 1),
            offset,
            BACKSLASH_MACRO_MAP[tok] + sep
          );
        }
      }
      var inlineMatch = beforeCaret.match(/(\\(?:alpha|beta|gamma|delta|epsilon|theta|lambda|mu|pi|rho|sigma|phi|omega|Delta|Sigma|Omega))([\- ])/);
      if (inlineMatch && BACKSLASH_MACRO_MAP[inlineMatch[1]]) {
        var startIdx = inlineMatch.index;
        return replaceMacroRange(
          inst,
          range.startContainer,
          startIdx,
          startIdx + inlineMatch[0].length,
          BACKSLASH_MACRO_MAP[inlineMatch[1]] + inlineMatch[2]
        );
      }
      return false;
    }

    function refreshAllToolbarStates() {
      var states = { bold: false, italic: false, underline: false, subscript: false, superscript: false };
      if (activeEditorInstance && document.activeElement === activeEditorInstance.el) {
        try {
          states.bold = document.queryCommandState('bold');
          states.italic = document.queryCommandState('italic');
          states.underline = document.queryCommandState('underline');
          states.subscript = document.queryCommandState('subscript');
          states.superscript = document.queryCommandState('superscript');
        } catch (_ignoreQryErr) {}
      }
      for (var i = 0; i < registeredToolbars.length; i++) {
        var tb = registeredToolbars[i];
        if (!tb || !tb.buttons) continue;
        var cmdKeys = Object.keys(tb.buttons);
        for (var k = 0; k < cmdKeys.length; k++) {
          var ck = cmdKeys[k];
          if (tb.buttons[ck]) {
            tb.buttons[ck].classList.toggle('is-active', Boolean(states[ck]));
          }
        }
      }
    }

    function ensureGlobalSelectionWatcher() {
      if (selectionListenerAttached || typeof document === 'undefined') return;
      selectionListenerAttached = true;
      document.addEventListener('selectionchange', function () {
        if (activeEditorInstance && document.activeElement === activeEditorInstance.el) {
          activeEditorInstance.savedRange = saveSelectionRange(activeEditorInstance.el);
          refreshAllToolbarStates();
        }
      });
    }

    function resolveTargetEditorForScope(scopeEl) {
      if (activeEditorInstance && activeEditorInstance.el && (!scopeEl || scopeEl.contains(activeEditorInstance.el))) {
        return activeEditorInstance;
      }
      if (scopeEl) {
        var firstEditable = scopeEl.querySelector('.pb-word-inline-editor');
        if (firstEditable && firstEditable.__pbWordInst) {
          activeEditorInstance = firstEditable.__pbWordInst;
          return activeEditorInstance;
        }
      }
      return activeEditorInstance;
    }

    function renderToolbarInto(dockEl, opt_scopeContainerEl) {
      if (!dockEl) return null;
      ensureGlobalSelectionWatcher();
      while (dockEl.firstChild) dockEl.removeChild(dockEl.firstChild);

      var row1 = document.createElement('div');
      row1.className = 'pb-word-toolbar-row';

      var tbButtons = {};
      var fmtSpecs = [
        { cmd: 'bold', label: 'B', style: 'font-weight:900;', title: 'Bold (Ctrl+B)' },
        { cmd: 'italic', label: 'I', style: 'font-style:italic;', title: 'Italic (Ctrl+I)' },
        { cmd: 'underline', label: 'U', style: 'text-decoration:underline;', title: 'Underline (Ctrl+U)' },
        { cmd: 'subscript', label: 'X\u2082', style: '', title: 'Subscript e.g. H\u2082O, CO\u2082 (Ctrl+=)' },
        { cmd: 'superscript', label: 'X\u00B2', style: '', title: 'Superscript e.g. 10\u2076, Ca\u00B2\u207A (Ctrl+Shift+=)' },
        { cmd: 'removeFormat', label: 'T\u2093', style: 'color:#64748B;', title: 'Clear Formatting' }
      ];

      for (var f = 0; f < fmtSpecs.length; f++) {
        (function (spec) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pb-word-fmt-btn';
          btn.setAttribute('data-word-cmd', spec.cmd);
          if (spec.style) btn.setAttribute('style', spec.style);
          btn.textContent = spec.label;
          btn.title = spec.title;
          btn.addEventListener('mousedown', function (e) {
            e.preventDefault();
            var inst = resolveTargetEditorForScope(opt_scopeContainerEl);
            if (!inst) {
              toast('info', 'Select a Question or Option Box', 'Click inside any question stem, answer option, or explanation field first to apply formatting.');
              return;
            }
            applyFormatCommand(inst, spec.cmd);
          });
          tbButtons[spec.cmd] = btn;
          row1.appendChild(btn);
        })(fmtSpecs[f]);
      }

      var sep = document.createElement('span');
      sep.className = 'pb-word-toolbar-sep';
      row1.appendChild(sep);

      var mathBtn = document.createElement('button');
      mathBtn.type = 'button';
      mathBtn.className = 'pb-word-fmt-btn is-math-btn';
      mathBtn.setAttribute('data-word-cmd', 'insertMath');
      mathBtn.textContent = '\u2211 Equation';
      mathBtn.title = 'Paste or insert LaTeX / chemical / math equation (or press Ctrl+V directly inside any box)';
      mathBtn.addEventListener('mousedown', function (e) {
        e.preventDefault();
        var inst = resolveTargetEditorForScope(opt_scopeContainerEl);
        if (inst && inst.el) {
          activeEditorInstance = inst;
          if (typeof window !== 'undefined') window.__PB_ACTIVE_WORD_EDITOR__ = inst;
        }
        var b = bridge();
        if (typeof b.openMathEquationInsertModal === 'function') {
          b.openMathEquationInsertModal(inst);
        }
      });
      row1.appendChild(mathBtn);

      var isCompactFormsDock = Boolean(dockEl && dockEl.id === 'pb-forms-word-toolbar-dock');
      var symToggleBtn = null;
      if (isCompactFormsDock) {
        symToggleBtn = document.createElement('button');
        symToggleBtn.type = 'button';
        symToggleBtn.className = 'pb-word-symbols-toggle';
        symToggleBtn.setAttribute('aria-expanded', 'false');
        symToggleBtn.title = 'Toggle Greek & Biology symbols drawer';
        symToggleBtn.textContent = '\u03B1 \u03B2 \u21CC Symbols';
        row1.appendChild(symToggleBtn);
      }

      var targetPill = document.createElement('span');
      targetPill.className = 'pb-word-active-target-pill';
      targetPill.setAttribute('data-word-target-badge', '1');
      targetPill.textContent = 'Target: Click any stem or choice';
      row1.appendChild(targetPill);

      var hint = document.createElement('span');
      hint.className = 'pb-word-shortcut-hint';
      hint.textContent = 'Direct Math Paste (Ctrl+V LaTeX/MathML) \u2022 Sub: Ctrl+= \u2022 Sup: Ctrl+Shift+=';
      row1.appendChild(hint);

      var row2 = document.createElement('div');
      row2.className = 'pb-word-toolbar-row';
      row2.setAttribute('role', 'group');
      row2.setAttribute('aria-label', 'Greek & Biology Symbols');

      var firstGreekBtn = null;
      for (var g = 0; g < GREEK_AND_BIO_SYMBOLS.length; g++) {
        (function (sym, idx) {
          var gBtn = document.createElement('button');
          gBtn.type = 'button';
          gBtn.className = 'pb-word-greek-btn';
          gBtn.textContent = sym.ch;
          gBtn.title = sym.label;
          if (idx === 0) firstGreekBtn = gBtn;
          gBtn.addEventListener('mousedown', function (e) {
            e.preventDefault();
            var inst = resolveTargetEditorForScope(opt_scopeContainerEl);
            if (!inst) {
              toast('info', 'Select a Question or Option Box', 'Click inside any question stem or answer field first to insert "' + sym.ch + '".');
              return;
            }
            insertSymbolIntoEditor(inst, sym.ch);
          });
          row2.appendChild(gBtn);
        })(GREEK_AND_BIO_SYMBOLS[g], g);
      }

      dockEl.appendChild(row1);
      if (isCompactFormsDock && symToggleBtn) {
        var symDrawer = document.createElement('div');
        symDrawer.className = 'pb-word-symbols-drawer';
        var symInner = document.createElement('div');
        symInner.className = 'pb-word-symbols-drawer-inner';
        symInner.appendChild(row2);
        symDrawer.appendChild(symInner);
        dockEl.appendChild(symDrawer);

        symToggleBtn.addEventListener('mousedown', function (e) {
          e.preventDefault();
          var isOpen = symDrawer.classList.toggle('is-open');
          symToggleBtn.classList.toggle('is-open', isOpen);
          symToggleBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
        });
      } else {
        dockEl.appendChild(row2);
      }

      var entry = { dockEl: dockEl, buttons: tbButtons, firstGreekBtn: firstGreekBtn, scopeEl: opt_scopeContainerEl || null };
      registeredToolbars.push(entry);
      return entry;
    }

    function createInput(options) {
      ensureGlobalSelectionWatcher();
      var opts = options || {};
      var el = document.createElement('div');
      el.contentEditable = 'true';
      el.spellcheck = true;
      el.className =
        'pb-word-inline-editor' +
        (opts.isStem ? ' is-stem' : '') +
        (opts.isSingleLine ? ' is-single-line' : '');
      if (opts.id) el.id = opts.id;
      if (opts.placeholder) el.setAttribute('data-placeholder', opts.placeholder);
      if (opts.ariaLabel) el.setAttribute('aria-label', opts.ariaLabel);

      var mediaBlocks = [];
      richTextDocToEditableDom(el, opts.initialValue || '', mediaBlocks);

      var inst = {
        el: el,
        savedRange: null,
        getValueDoc: function () {
          return editableDomToRichTextDoc(el, mediaBlocks);
        },
        getPlainText: function () {
          return extractPlainText(editableDomToRichTextDoc(el, mediaBlocks));
        },
        setValue: function (val) {
          mediaBlocks = [];
          richTextDocToEditableDom(el, val, mediaBlocks);
          if (typeof opts.onMediaChange === 'function') {
            opts.onMediaChange(mediaBlocks.slice());
          }
        },
        getMediaBlocks: function () {
          return mediaBlocks.slice();
        },
        setMediaBlocks: function (nextList) {
          mediaBlocks = Array.isArray(nextList) ? nextList.slice() : [];
          inst.notifyChange();
          if (typeof opts.onMediaChange === 'function') {
            opts.onMediaChange(mediaBlocks.slice());
          }
        },
        addMediaBlock: function (blk) {
          if (!blk || typeof blk !== 'object') return;
          mediaBlocks.push(blk);
          inst.notifyChange();
          if (typeof opts.onMediaChange === 'function') {
            opts.onMediaChange(mediaBlocks.slice());
          }
        },
        notifyChange: function () {
          if (typeof opts.onChange === 'function') {
            var docVal = editableDomToRichTextDoc(el, mediaBlocks);
            opts.onChange(docVal, extractPlainText(docVal));
          }
        }
      };
      el.__pbWordInst = inst;

      el.addEventListener('focus', function () {
        activeEditorInstance = inst;
        if (typeof window !== 'undefined') window.__PB_ACTIVE_WORD_EDITOR__ = inst;
        inst.savedRange = saveSelectionRange(el);
        var lbl = el.getAttribute('aria-label') || (opts.isStem ? 'Question Stem' : 'Answer Choice');
        var badges = document.querySelectorAll('[data-word-target-badge="1"]');
        for (var bi = 0; bi < badges.length; bi++) {
          badges[bi].textContent = 'Editing: ' + lbl;
        }
        refreshAllToolbarStates();
      });

      el.addEventListener('mouseup', function () {
        activeEditorInstance = inst;
        inst.savedRange = saveSelectionRange(el);
        refreshAllToolbarStates();
      });

      el.addEventListener('keyup', function () {
        inst.savedRange = saveSelectionRange(el);
        refreshAllToolbarStates();
      });

      el.addEventListener('input', function () {
        if (tryExpandBackslashMacroAfterInput(inst)) return;
        if (/[\u0E50-\u0E59]/.test(el.textContent || '')) {
          var walkTxt = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
          var tNode;
          while ((tNode = walkTxt.nextNode())) {
            if (/[\u0E50-\u0E59]/.test(tNode.nodeValue || '')) {
              var selCur = window.getSelection && window.getSelection();
              var curOff = selCur && selCur.rangeCount > 0 && selCur.anchorNode === tNode ? selCur.anchorOffset : null;
              tNode.nodeValue = toArabicNumerals(tNode.nodeValue);
              if (curOff !== null) {
                try {
                  var rKeep = document.createRange();
                  rKeep.setStart(tNode, Math.min(curOff, tNode.nodeValue.length));
                  rKeep.collapse(true);
                  selCur.removeAllRanges();
                  selCur.addRange(rKeep);
                } catch (_eKeep) {}
              }
            }
          }
        }
        el.classList.toggle('is-empty', !inst.getPlainText().trim());
        inst.savedRange = saveSelectionRange(el);
        inst.notifyChange();
      });

      el.addEventListener('paste', function (e) {
        e.preventDefault();
        var cb = e.clipboardData || window.clipboardData;
        var htmlClip = cb ? (cb.getData('text/html') || '') : '';
        var plainClip = cb ? (cb.getData('text/plain') || '') : '';
        var mathParser = getMathParser();
        var parsedSpans = mathParser && typeof mathParser.parseClipboardToSpans === 'function'
          ? mathParser.parseClipboardToSpans(htmlClip, plainClip, Boolean(opts.isSingleLine))
          : null;
        if (parsedSpans && parsedSpans.length > 0 && mathParser && typeof mathParser.insertSpansIntoEditable === 'function') {
          mathParser.insertSpansIntoEditable(el, parsedSpans, Boolean(opts.isSingleLine));
        } else if (plainClip) {
          var fallbackPlain = toArabicNumerals(plainClip);
          if (opts.isSingleLine) fallbackPlain = fallbackPlain.replace(/[\r\n]+/g, ' ');
          try {
            document.execCommand('insertText', false, fallbackPlain);
          } catch (_ignorePasteErr) {}
        }
        inst.savedRange = saveSelectionRange(el);
        inst.notifyChange();
        refreshAllToolbarStates();
      });

      el.addEventListener('keydown', function (e) {
        var isCtrlOrCmd = Boolean(e.ctrlKey || e.metaKey) && !e.altKey;
        var keyLower = String(e.key || '').toLowerCase();

        if (isCtrlOrCmd && !e.shiftKey && keyLower === 'b') {
          e.preventDefault();
          applyFormatCommand(inst, 'bold');
          return;
        }
        if (isCtrlOrCmd && !e.shiftKey && keyLower === 'i') {
          e.preventDefault();
          applyFormatCommand(inst, 'italic');
          return;
        }
        if (isCtrlOrCmd && !e.shiftKey && keyLower === 'u') {
          e.preventDefault();
          applyFormatCommand(inst, 'underline');
          return;
        }
        var isEqKey = e.key === '=' || e.key === '+' || e.code === 'Equal' || e.code === 'NumpadAdd';
        if (isCtrlOrCmd && isEqKey) {
          e.preventDefault();
          applyFormatCommand(inst, e.shiftKey ? 'superscript' : 'subscript');
          return;
        }
        if (e.altKey && !e.ctrlKey && !e.metaKey) {
          var altSym = { a: '\u03B1', b: '\u03B2', g: '', d: '\u0394', m: '\u03BC' }[keyLower];
          if (keyLower === 'g') {
            e.preventDefault();
            activeEditorInstance = inst;
            inst.savedRange = saveSelectionRange(el);
            for (var t = registeredToolbars.length - 1; t >= 0; t--) {
              var tb = registeredToolbars[t];
              if (tb && tb.firstGreekBtn && tb.dockEl.offsetParent !== null) {
                tb.firstGreekBtn.focus();
                break;
              }
            }
            return;
          }
          if (altSym) {
            e.preventDefault();
            insertSymbolIntoEditor(inst, altSym);
            return;
          }
        }
        if (!e.ctrlKey && !e.metaKey && !e.altKey) {
          if (e.key === ' ' || e.key === '-' || e.key === 'Tab') {
            if (tryExpandBackslashMacroAtCaret(inst, e.key === 'Tab' ? '' : e.key)) {
              e.preventDefault();
              return;
            }
          }
          if (opts.isSingleLine && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            return;
          }
        }
      });

      return {
        element: el,
        getValueDoc: inst.getValueDoc,
        getPlainText: inst.getPlainText,
        setValue: inst.setValue,
        getMediaBlocks: inst.getMediaBlocks,
        setMediaBlocks: inst.setMediaBlocks,
        addMediaBlock: inst.addMediaBlock
      };
    }

    return Object.freeze({
      GREEK_AND_BIO_SYMBOLS: GREEK_AND_BIO_SYMBOLS,
      editableDomToRichTextDoc: editableDomToRichTextDoc,
      richTextDocToEditableDom: richTextDocToEditableDom,
      renderToolbarInto: renderToolbarInto,
      createInput: createInput
    });
  })();

  /* ======================================================================
   * STRUCTURED BLOCK RICH TEXT EDITOR WIDGET (createRichTextEditorWidget)
   * Used for Admin Course Objectives, Outcomes, Card Content & Assessments
   * ====================================================================== */
  function createRichTextEditorWidget(hostId, editorLabel) {
    var hostEl = document.getElementById(hostId);
    var state = {
      doc: createEmptyRichDoc(),
      activeBlockIdx: 0,
      activeItemIdx: 0,
      activeSpanIdx: 0
    };

    function markDirty() {
      var b = bridge();
      if (typeof b.setCourseEditorDirtyState === 'function') {
        b.setCourseEditorDirtyState(true, editorLabel);
      }
    }

    function getActiveSpansArray() {
      var blocks = state.doc.blocks;
      if (!blocks || blocks.length === 0) {
        state.doc = createEmptyRichDoc();
        blocks = state.doc.blocks;
      }
      if (state.activeBlockIdx < 0 || state.activeBlockIdx >= blocks.length) {
        state.activeBlockIdx = 0;
      }
      var blk = blocks[state.activeBlockIdx];
      if (blk.type === 'bullet_list' || blk.type === 'ordered_list') {
        if (!Array.isArray(blk.items) || blk.items.length === 0) {
          blk.items = [{ type: 'list_item', spans: [{ text: '' }] }];
        }
        if (state.activeItemIdx < 0 || state.activeItemIdx >= blk.items.length) {
          state.activeItemIdx = 0;
        }
        var item = blk.items[state.activeItemIdx];
        if (!Array.isArray(item.spans) || item.spans.length === 0) {
          item.spans = [{ text: '' }];
        }
        if (state.activeSpanIdx < 0 || state.activeSpanIdx >= item.spans.length) {
          state.activeSpanIdx = 0;
        }
        return item.spans;
      } else {
        if (!Array.isArray(blk.spans) || blk.spans.length === 0) {
          blk.spans = [{ text: '' }];
        }
        if (state.activeSpanIdx < 0 || state.activeSpanIdx >= blk.spans.length) {
          state.activeSpanIdx = 0;
        }
        return blk.spans;
      }
    }

    function getActiveSpanObj() {
      var arr = getActiveSpansArray();
      return arr[state.activeSpanIdx];
    }

    var previewContainer = null;
    var charCounterEl = null;
    var blocksListEl = null;
    var boldBtn = null;
    var italicBtn = null;
    var underlineBtn = null;
    var subBtn = null;
    var supBtn = null;
    var sizeSelect = null;
    var linkInp = null;

    function updatePreviewAndToolbarState() {
      var activeSpan = getActiveSpanObj();
      if (boldBtn) {
        boldBtn.classList.toggle('is-active', Boolean(activeSpan.bold));
      }
      if (italicBtn) {
        italicBtn.classList.toggle('is-active', Boolean(activeSpan.italic));
      }
      if (underlineBtn) {
        underlineBtn.classList.toggle('is-active', Boolean(activeSpan.underline));
      }
      if (subBtn) {
        subBtn.classList.toggle('is-active', Boolean(activeSpan.sub));
      }
      if (supBtn) {
        supBtn.classList.toggle('is-active', Boolean(activeSpan.sup));
      }
      if (sizeSelect) {
        sizeSelect.value = activeSpan.size || 'base';
      }
      if (linkInp && document.activeElement !== linkInp) {
        linkInp.value = activeSpan.link || '';
      }
      if (previewContainer) {
        var b = bridge();
        if (typeof b.renderRichTextDocumentToDom === 'function') {
          b.renderRichTextDocumentToDom(previewContainer, state.doc);
        }
      }
      if (charCounterEl) {
        var jsonLen = JSON.stringify(state.doc).length;
        charCounterEl.textContent =
          'Content size: ' + String(jsonLen) + ' / 30,000 chars';
      }
    }

    function renderEditorBlocksDom() {
      if (!blocksListEl) {
        return;
      }
      while (blocksListEl.firstChild) {
        blocksListEl.removeChild(blocksListEl.firstChild);
      }

      var blocks = state.doc.blocks;
      for (var bIdx = 0; bIdx < blocks.length; bIdx++) {
        (function (blockIndex) {
          var blk = blocks[blockIndex];
          var blockRow = document.createElement('div');
          blockRow.className =
            'pb-rt-block-row' + (blockIndex === state.activeBlockIdx ? ' is-selected' : '');

          var headerLine = document.createElement('div');
          headerLine.style.display = 'flex';
          headerLine.style.alignItems = 'center';
          headerLine.style.justifyContent = 'space-between';
          headerLine.style.gap = '8px';
          headerLine.style.marginBottom = '6px';

          var typeLabel = document.createElement('span');
          typeLabel.className = 'badge badge-ok';
          typeLabel.textContent =
            'Block #' + (blockIndex + 1) + ': ' + String(blk.type || 'paragraph').toUpperCase();
          headerLine.appendChild(typeLabel);

          var blockActions = document.createElement('div');
          blockActions.style.display = 'flex';
          blockActions.style.gap = '4px';

          if (blk.type === 'bullet_list' || blk.type === 'ordered_list') {
            var addItemBtn = document.createElement('button');
            addItemBtn.type = 'button';
            addItemBtn.className = 'pb-rt-btn';
            addItemBtn.textContent = '+ List Item';
            addItemBtn.addEventListener('click', function () {
              blk.items.push({ type: 'list_item', spans: [{ text: '' }] });
              state.activeBlockIdx = blockIndex;
              state.activeItemIdx = blk.items.length - 1;
              state.activeSpanIdx = 0;
              markDirty();
              renderEditorBlocksDom();
              updatePreviewAndToolbarState();
            });
            blockActions.appendChild(addItemBtn);
          }

          if (blocks.length > 1) {
            var delBlockBtn = document.createElement('button');
            delBlockBtn.type = 'button';
            delBlockBtn.className = 'pb-rt-btn';
            delBlockBtn.textContent = 'Remove Block';
            delBlockBtn.addEventListener('click', function () {
              blocks.splice(blockIndex, 1);
              state.activeBlockIdx = Math.max(0, blockIndex - 1);
              state.activeItemIdx = 0;
              state.activeSpanIdx = 0;
              markDirty();
              renderEditorBlocksDom();
              updatePreviewAndToolbarState();
            });
            blockActions.appendChild(delBlockBtn);
          }

          headerLine.appendChild(blockActions);
          blockRow.appendChild(headerLine);

          function renderSpansInputs(spansArr, itemIdxForList) {
            for (var sIdx = 0; sIdx < spansArr.length; sIdx++) {
              (function (spanIndex) {
                var sp = spansArr[spanIndex];
                var spanRow = document.createElement('div');
                spanRow.style.display = 'flex';
                spanRow.className = 'pb-rt-span-row';
                spanRow.style.gap = '6px';
                spanRow.style.alignItems = 'center';
                spanRow.style.marginTop = '4px';

                var spanTag = document.createElement('span');
                spanTag.style.fontSize = '0.75rem';
                spanTag.style.fontWeight = '700';
                spanTag.style.color = 'var(--color-text-muted)';
                spanTag.style.minWidth = '64px';
                spanTag.textContent =
                  itemIdxForList !== null
                    ? 'Item ' + (itemIdxForList + 1) + '.' + (spanIndex + 1)
                    : 'Span ' + (spanIndex + 1);
                spanRow.appendChild(spanTag);

                var inp = document.createElement('input');
                inp.type = 'text';
                inp.className = 'form-input';
                inp.style.padding = '6px 9px';
                inp.style.fontSize = '0.9rem';
                inp.value = sp.text || '';
                inp.placeholder = 'Enter text';
                inp.setAttribute('aria-label', editorLabel + ', block ' + (blockIndex + 1) + ', ' + spanTag.textContent);

                inp.addEventListener('focus', function () {
                  state.activeBlockIdx = blockIndex;
                  state.activeItemIdx = itemIdxForList !== null ? itemIdxForList : 0;
                  state.activeSpanIdx = spanIndex;
                  updatePreviewAndToolbarState();
                });

                inp.addEventListener('input', function () {
                  sp.text = inp.value;
                  state.activeBlockIdx = blockIndex;
                  state.activeItemIdx = itemIdxForList !== null ? itemIdxForList : 0;
                  state.activeSpanIdx = spanIndex;
                  markDirty();
                  updatePreviewAndToolbarState();
                });

                spanRow.appendChild(inp);

                var addSpanBtn = document.createElement('button');
                addSpanBtn.type = 'button';
                addSpanBtn.className = 'pb-rt-btn';
                addSpanBtn.title = 'Add another inline text span after this one';
                addSpanBtn.textContent = '+ Span';
                addSpanBtn.addEventListener('click', function () {
                  spansArr.splice(spanIndex + 1, 0, { text: '' });
                  state.activeBlockIdx = blockIndex;
                  state.activeItemIdx = itemIdxForList !== null ? itemIdxForList : 0;
                  state.activeSpanIdx = spanIndex + 1;
                  markDirty();
                  renderEditorBlocksDom();
                  updatePreviewAndToolbarState();
                });
                spanRow.appendChild(addSpanBtn);

                if (spansArr.length > 1) {
                  var rmSpanBtn = document.createElement('button');
                  rmSpanBtn.type = 'button';
                  rmSpanBtn.className = 'pb-rt-btn';
                  rmSpanBtn.textContent = 'x';
                  rmSpanBtn.setAttribute('aria-label', 'Remove ' + spanTag.textContent);
                  rmSpanBtn.addEventListener('click', function () {
                    spansArr.splice(spanIndex, 1);
                    state.activeSpanIdx = Math.max(0, spanIndex - 1);
                    markDirty();
                    renderEditorBlocksDom();
                    updatePreviewAndToolbarState();
                  });
                  spanRow.appendChild(rmSpanBtn);
                }

                blockRow.appendChild(spanRow);
              })(sIdx);
            }
          }

          if (blk.type === 'bullet_list' || blk.type === 'ordered_list') {
            var items = Array.isArray(blk.items) ? blk.items : [];
            for (var iIdx = 0; iIdx < items.length; iIdx++) {
              renderSpansInputs(items[iIdx].spans, iIdx);
            }
          } else if (blk.type === 'image_attachment') {
            var imgMetaRow = document.createElement('div');
            imgMetaRow.style.display = 'flex';
            imgMetaRow.style.flexWrap = 'wrap';
            imgMetaRow.style.gap = '6px';
            imgMetaRow.style.marginTop = '4px';

            var fidBadge = document.createElement('span');
            fidBadge.className = 'badge badge-ok';
            fidBadge.textContent = 'Image Attached';
            fidBadge.title = 'File ID: ' + (blk.fileId || '');
            imgMetaRow.appendChild(fidBadge);

            var capInp = document.createElement('input');
            capInp.type = 'text';
            capInp.className = 'form-input';
            capInp.style.flex = '1';
            capInp.style.minWidth = '180px';
            capInp.placeholder = 'Image caption (optional)...';
            capInp.value = blk.caption || '';
            capInp.addEventListener('input', function () {
              blk.caption = capInp.value;
              markDirty();
              updatePreviewAndToolbarState();
            });
            imgMetaRow.appendChild(capInp);
            blockRow.appendChild(imgMetaRow);
          } else if (blk.type === 'pdf_attachment') {
            var pdfMetaRow = document.createElement('div');
            pdfMetaRow.style.display = 'flex';
            pdfMetaRow.style.flexWrap = 'wrap';
            pdfMetaRow.style.alignItems = 'center';
            pdfMetaRow.style.gap = '6px';
            pdfMetaRow.style.marginTop = '4px';

            var pfidBadge = document.createElement('span');
            pfidBadge.className = 'badge badge-ok';
            pfidBadge.textContent = 'PDF Attached';
            pfidBadge.title = 'PDF ID: ' + (blk.fileId || '');
            pdfMetaRow.appendChild(pfidBadge);

            var ttlInp = document.createElement('input');
            ttlInp.type = 'text';
            ttlInp.className = 'form-input';
            ttlInp.style.flex = '1';
            ttlInp.style.minWidth = '180px';
            ttlInp.placeholder = 'PDF display title...';
            ttlInp.value = blk.title || blk.filename || '';
            ttlInp.addEventListener('input', function () {
              blk.title = ttlInp.value;
              markDirty();
              updatePreviewAndToolbarState();
            });
            pdfMetaRow.appendChild(ttlInp);

            var bPdf = bridge();
            if (typeof bPdf.createPdfDownloadTogglePill === 'function') {
              var rtPdfDlPill = bPdf.createPdfDownloadTogglePill(blk.allowDownload !== false, function (allowed) {
                blk.allowDownload = allowed;
                markDirty();
                updatePreviewAndToolbarState();
              });
              pdfMetaRow.appendChild(rtPdfDlPill.element);
            }
            blockRow.appendChild(pdfMetaRow);
          } else {
            renderSpansInputs(blk.spans, null);
          }

          blocksListEl.appendChild(blockRow);
        })(bIdx);
      }
    }

    if (hostEl) {
      while (hostEl.firstChild) {
        hostEl.removeChild(hostEl.firstChild);
      }

      var box = document.createElement('div');
      box.className = 'pb-rt-editor-box';

      var toolbar = document.createElement('div');
      toolbar.className = 'pb-rt-toolbar';

      /* Group 1: Inline formatting marks (Bold, Italic, Underline, Font Size) */
      var grpMarks = document.createElement('div');
      grpMarks.className = 'pb-rt-toolbar-group';

      boldBtn = document.createElement('button');
      boldBtn.type = 'button';
      boldBtn.className = 'pb-rt-btn';
      boldBtn.textContent = 'B';
      boldBtn.title = 'Toggle Bold on active span';
      boldBtn.addEventListener('click', function () {
        var sp = getActiveSpanObj();
        sp.bold = !sp.bold;
        if (!sp.bold) {
          delete sp.bold;
        }
        markDirty();
        updatePreviewAndToolbarState();
      });

      italicBtn = document.createElement('button');
      italicBtn.type = 'button';
      italicBtn.className = 'pb-rt-btn';
      italicBtn.style.fontStyle = 'italic';
      italicBtn.textContent = 'I';
      italicBtn.title = 'Toggle Italic on active span';
      italicBtn.addEventListener('click', function () {
        var sp = getActiveSpanObj();
        sp.italic = !sp.italic;
        if (!sp.italic) {
          delete sp.italic;
        }
        markDirty();
        updatePreviewAndToolbarState();
      });

      underlineBtn = document.createElement('button');
      underlineBtn.type = 'button';
      underlineBtn.className = 'pb-rt-btn';
      underlineBtn.style.textDecoration = 'underline';
      underlineBtn.textContent = 'U';
      underlineBtn.title = 'Toggle Underline on active span';
      underlineBtn.addEventListener('click', function () {
        var sp = getActiveSpanObj();
        sp.underline = !sp.underline;
        if (!sp.underline) {
          delete sp.underline;
        }
        markDirty();
        updatePreviewAndToolbarState();
      });

      sizeSelect = document.createElement('select');
      sizeSelect.className = 'pb-rt-select';
      sizeSelect.setAttribute('aria-label', 'Font size for active span');
      var sizes = [
        { val: 'sm', label: 'Size: Small (sm)' },
        { val: 'base', label: 'Size: Normal (base)' },
        { val: 'lg', label: 'Size: Large (lg)' },
        { val: 'xl', label: 'Size: Heading (xl)' }
      ];
      for (var szIdx = 0; szIdx < sizes.length; szIdx++) {
        var opt = document.createElement('option');
        opt.value = sizes[szIdx].val;
        opt.textContent = sizes[szIdx].label;
        sizeSelect.appendChild(opt);
      }
      sizeSelect.addEventListener('change', function () {
        var sp = getActiveSpanObj();
        if (sizeSelect.value === 'base') {
          delete sp.size;
        } else {
          sp.size = sizeSelect.value;
        }
        markDirty();
        updatePreviewAndToolbarState();
      });

      grpMarks.appendChild(boldBtn);
      grpMarks.appendChild(italicBtn);
      grpMarks.appendChild(underlineBtn);

      subBtn = document.createElement('button');
      subBtn.type = 'button';
      subBtn.className = 'pb-rt-btn';
      subBtn.textContent = 'X\u2082';
      subBtn.title = 'Toggle Subscript on active span';
      subBtn.addEventListener('click', function () {
        var sp = getActiveSpanObj();
        sp.sub = !sp.sub;
        if (!sp.sub) delete sp.sub;
        else delete sp.sup;
        markDirty();
        updatePreviewAndToolbarState();
      });
      grpMarks.appendChild(subBtn);

      supBtn = document.createElement('button');
      supBtn.type = 'button';
      supBtn.className = 'pb-rt-btn';
      supBtn.textContent = 'X\u00B2';
      supBtn.title = 'Toggle Superscript on active span';
      supBtn.addEventListener('click', function () {
        var sp = getActiveSpanObj();
        sp.sup = !sp.sup;
        if (!sp.sup) delete sp.sup;
        else delete sp.sub;
        markDirty();
        updatePreviewAndToolbarState();
      });
      grpMarks.appendChild(supBtn);

      var quickGreek = ['\u03B1', '\u03B2', '\u0394', '\u03BC', '\u2192', '\u21CC'];
      for (var qg = 0; qg < quickGreek.length; qg++) {
        (function (ch) {
          var qb = document.createElement('button');
          qb.type = 'button';
          qb.className = 'pb-rt-btn';
          qb.textContent = ch;
          qb.title = 'Append ' + ch + ' to active span';
          qb.addEventListener('click', function () {
            var sp = getActiveSpanObj();
            sp.text = String(sp.text || '') + ch;
            markDirty();
            renderEditorBlocksDom();
            updatePreviewAndToolbarState();
          });
          grpMarks.appendChild(qb);
        })(quickGreek[qg]);
      }

      grpMarks.appendChild(sizeSelect);
      toolbar.appendChild(grpMarks);

      /* Group 2: Add Block Buttons (+ Paragraph, + Bullet List, + Numbered List) */
      var grpBlocks = document.createElement('div');
      grpBlocks.className = 'pb-rt-toolbar-group';

      function addBlockOfType(bType) {
        if (bType === 'paragraph') {
          state.doc.blocks.push({ type: 'paragraph', spans: [{ text: '' }] });
        } else {
          state.doc.blocks.push({
            type: bType,
            items: [{ type: 'list_item', spans: [{ text: '' }] }]
          });
        }
        state.activeBlockIdx = state.doc.blocks.length - 1;
        state.activeItemIdx = 0;
        state.activeSpanIdx = 0;
        markDirty();
        renderEditorBlocksDom();
        updatePreviewAndToolbarState();
      }

      var addParaBtn = document.createElement('button');
      addParaBtn.type = 'button';
      addParaBtn.className = 'pb-rt-btn';
      addParaBtn.textContent = '+ Paragraph';
      addParaBtn.addEventListener('click', function () {
        addBlockOfType('paragraph');
      });

      var addUlBtn = document.createElement('button');
      addUlBtn.type = 'button';
      addUlBtn.className = 'pb-rt-btn';
      addUlBtn.textContent = '+ Bullet List';
      addUlBtn.addEventListener('click', function () {
        addBlockOfType('bullet_list');
      });

      var addOlBtn = document.createElement('button');
      addOlBtn.type = 'button';
      addOlBtn.className = 'pb-rt-btn';
      addOlBtn.textContent = '+ Numbered List';
      addOlBtn.addEventListener('click', function () {
        addBlockOfType('ordered_list');
      });

      grpBlocks.appendChild(addParaBtn);
      grpBlocks.appendChild(addUlBtn);
      grpBlocks.appendChild(addOlBtn);
      toolbar.appendChild(grpBlocks);

      /* Group 3: Link URL Input (https:// or mailto:) */
      var grpLink = document.createElement('div');
      grpLink.className = 'pb-rt-toolbar-group';

      linkInp = document.createElement('input');
      linkInp.type = 'url';
      linkInp.className = 'pb-rt-select';
      linkInp.style.minWidth = '185px';
      linkInp.placeholder = 'Link: https://... or mailto:...';
      linkInp.addEventListener('change', function () {
        var sp = getActiveSpanObj();
        var val = linkInp.value.trim();
        if (!val) {
          delete sp.link;
        } else {
          sp.link = val;
        }
        markDirty();
        updatePreviewAndToolbarState();
      });

      grpLink.appendChild(linkInp);
      toolbar.appendChild(grpLink);

      /* Group 4: Live Private Drive Image & PDF Attachment Upload Controls */
      var grpFiles = document.createElement('div');
      grpFiles.className = 'pb-rt-toolbar-group';

      var hiddenImgInput = document.createElement('input');
      hiddenImgInput.type = 'file';
      hiddenImgInput.accept = 'image/png,image/jpeg,image/webp,image/gif';
      hiddenImgInput.style.display = 'none';

      var rtImgStageTray = document.createElement('div');
      rtImgStageTray.className = 'pb-staged-upload-tray hidden';
      var rtPdfStageTray = document.createElement('div');
      rtPdfStageTray.className = 'pb-staged-upload-tray hidden';

      var insertImgBtn = document.createElement('button');
      insertImgBtn.type = 'button';
      insertImgBtn.className = 'pb-rt-btn';
      insertImgBtn.title = 'Stage PNG, JPEG, or WebP (<= 200 MB), preview locally, then upload to Private Drive';
      insertImgBtn.textContent = '+ Insert Image (<= 200 MB)';
      insertImgBtn.addEventListener('click', function () {
        hiddenImgInput.value = '';
        hiddenImgInput.click();
      });

      var uploadStagedRtImage = function (fileObj) {
        if (!fileObj) return Promise.resolve(false);
        var b = bridge();
        var selectedCrs = typeof b.getCurrentSelectedCourseDetail === 'function' ? b.getCurrentSelectedCourseDetail() : null;
        var crsIdInp = document.getElementById('input-course-editor-id');
        var activeCourseId =
          (selectedCrs && selectedCrs.course && selectedCrs.course.courseId) ||
          (crsIdInp ? crsIdInp.value.trim() : '') ||
          '';
        insertImgBtn.disabled = true;
        insertImgBtn.textContent = 'Uploading Image...';
        return b.readBrowserFileAsBase64Step8(fileObj)
          .then(function (fileData) {
            return b.rpcCallEnvelope('admin.uploadFile', {
              purpose: 'RICHTEXT_IMAGE',
              courseId: activeCourseId,
              originalFilename: fileData.originalFilename,
              mimeType: fileData.mimeType,
              dataBase64: fileData.dataBase64
            });
          })
          .then(function (env) {
            insertImgBtn.disabled = false;
            insertImgBtn.textContent = '+ Insert Image (<= 200 MB)';
            var uploaded = env.data && env.data.file ? env.data.file : null;
            if (uploaded && uploaded.fileId) {
              state.doc.blocks.push({
                type: 'image_attachment',
                fileId: uploaded.fileId,
                caption: '',
                altText: 'Course illustration'
              });
              state.activeBlockIdx = state.doc.blocks.length - 1;
              markDirty();
              renderEditorBlocksDom();
              updatePreviewAndToolbarState();
              return true;
            }
            return false;
          })
          .catch(function (err) {
            insertImgBtn.disabled = false;
            insertImgBtn.textContent = '+ Insert Image (<= 200 MB)';
            if (typeof b.showUiErrorBanner === 'function') b.showUiErrorBanner(err);
            return false;
          });
      };

      var staging = (bridge().getFileUploadStaging && bridge().getFileUploadStaging()) || global.PBFileUploadStaging;
      if (staging && typeof staging.attach === 'function') {
        staging.attach({
          inputEl: hiddenImgInput,
          trayHostEl: rtImgStageTray,
          showInlineUploadBtn: true,
          uploadLabel: 'Upload & Insert',
          onUpload: function (files) {
            return uploadStagedRtImage(files && files[0]);
          }
        });
      }

      var hiddenPdfInput = document.createElement('input');
      hiddenPdfInput.type = 'file';
      hiddenPdfInput.accept = 'application/pdf';
      hiddenPdfInput.style.display = 'none';

      var insertPdfBtn = document.createElement('button');
      insertPdfBtn.type = 'button';
      insertPdfBtn.className = 'pb-rt-btn';
      insertPdfBtn.title = 'Stage PDF (<= 200 MB), preview locally, then upload to Private Drive';
      insertPdfBtn.textContent = '+ Attach PDF (<= 200 MB)';
      insertPdfBtn.addEventListener('click', function () {
        hiddenPdfInput.value = '';
        hiddenPdfInput.click();
      });

      var uploadStagedRtPdf = function (fileObj) {
        if (!fileObj) return Promise.resolve(false);
        var b = bridge();
        var selectedCrs = typeof b.getCurrentSelectedCourseDetail === 'function' ? b.getCurrentSelectedCourseDetail() : null;
        var crsIdInp = document.getElementById('input-course-editor-id');
        var activeCourseId =
          (selectedCrs && selectedCrs.course && selectedCrs.course.courseId) ||
          (crsIdInp ? crsIdInp.value.trim() : '') ||
          '';
        insertPdfBtn.disabled = true;
        insertPdfBtn.textContent = 'Uploading PDF...';
        return b.readBrowserFileAsBase64Step8(fileObj)
          .then(function (fileData) {
            return b.rpcCallEnvelope('admin.uploadFile', {
              purpose: 'PDF_ATTACHMENT',
              courseId: activeCourseId,
              originalFilename: fileData.originalFilename,
              mimeType: fileData.mimeType,
              dataBase64: fileData.dataBase64
            });
          })
          .then(function (env) {
            insertPdfBtn.disabled = false;
            insertPdfBtn.textContent = '+ Attach PDF (<= 200 MB)';
            var uploaded = env.data && env.data.file ? env.data.file : null;
            if (uploaded && uploaded.fileId) {
              state.doc.blocks.push({
                type: 'pdf_attachment',
                fileId: uploaded.fileId,
                title: uploaded.originalFilename || 'PDF Handout',
                filename: uploaded.originalFilename || 'handout.pdf',
                allowDownload: true
              });
              state.activeBlockIdx = state.doc.blocks.length - 1;
              markDirty();
              renderEditorBlocksDom();
              updatePreviewAndToolbarState();
              return true;
            }
            return false;
          })
          .catch(function (err) {
            insertPdfBtn.disabled = false;
            insertPdfBtn.textContent = '+ Attach PDF (<= 200 MB)';
            if (typeof b.showUiErrorBanner === 'function') b.showUiErrorBanner(err);
            return false;
          });
      };

      if (staging && typeof staging.attach === 'function') {
        staging.attach({
          inputEl: hiddenPdfInput,
          trayHostEl: rtPdfStageTray,
          showInlineUploadBtn: true,
          uploadLabel: 'Upload & Attach',
          onUpload: function (files) {
            return uploadStagedRtPdf(files && files[0]);
          }
        });
      }

      grpFiles.appendChild(hiddenImgInput);
      grpFiles.appendChild(insertImgBtn);
      grpFiles.appendChild(hiddenPdfInput);
      grpFiles.appendChild(insertPdfBtn);
      toolbar.appendChild(grpFiles);

      box.appendChild(toolbar);
      box.appendChild(rtImgStageTray);
      box.appendChild(rtPdfStageTray);

      blocksListEl = document.createElement('div');
      blocksListEl.className = 'pb-rt-blocks-list';
      box.appendChild(blocksListEl);

      var previewWrap = document.createElement('div');
      previewWrap.className = 'pb-rt-preview-surface';

      var previewHeader = document.createElement('div');
      previewHeader.style.display = 'flex';
      previewHeader.style.justifyContent = 'space-between';
      previewHeader.style.flexWrap = 'wrap';
      previewHeader.style.gap = '6px';
      previewHeader.style.alignItems = 'center';
      previewHeader.style.marginBottom = '6px';

      var previewTitle = document.createElement('span');
      previewTitle.className = 'status-label';
      previewTitle.style.margin = '0';
      previewTitle.textContent = 'Live preview';

      charCounterEl = document.createElement('span');
      charCounterEl.style.fontSize = '0.76rem';
      charCounterEl.style.color = 'var(--color-text-muted)';
      charCounterEl.textContent = 'Content size: 0 / 30,000 chars';

      previewHeader.appendChild(previewTitle);
      previewHeader.appendChild(charCounterEl);
      previewWrap.appendChild(previewHeader);

      previewContainer = document.createElement('div');
      previewContainer.className = 'pb-rt-rendered';
      previewWrap.appendChild(previewContainer);

      box.appendChild(previewWrap);
      hostEl.appendChild(box);
    }

    var api = {
      getValue: function () {
        return cloneRichDoc(state.doc);
      },
      setValue: function (newDoc) {
        state.doc = cloneRichDoc(newDoc);
        state.activeBlockIdx = 0;
        state.activeItemIdx = 0;
        state.activeSpanIdx = 0;
        renderEditorBlocksDom();
        updatePreviewAndToolbarState();
      }
    };

    renderEditorBlocksDom();
    updatePreviewAndToolbarState();
    var reg = bridge().getRichTextEditorsRegistry && bridge().getRichTextEditorsRegistry();
    if (reg && (!reg[hostId] || !reg[hostId]._isLazyProxy)) {
      reg[hostId] = api;
    }
    return api;
  }

  var bundle = Object.freeze({
    PBSpreadsheetTableImporter: PBSpreadsheetTableImporter,
    PBQuestionTableEditor: PBQuestionTableEditor,
    PBWordRichEditor: PBWordRichEditor,
    createRichTextEditorWidget: createRichTextEditorWidget
  });
  global.PBAdminRichEditors = bundle;
  global.PBAdminLazyModules = global.PBAdminLazyModules || {};
  global.PBAdminLazyModules.PBSpreadsheetTableImporter = PBSpreadsheetTableImporter;
  global.PBAdminLazyModules.PBQuestionTableEditor = PBQuestionTableEditor;
  global.PBAdminLazyModules.PBWordRichEditor = PBWordRichEditor;
  global.PBAdminLazyModules.createRichTextEditorWidget = createRichTextEditorWidget;
})(typeof window !== 'undefined' ? window : this);
