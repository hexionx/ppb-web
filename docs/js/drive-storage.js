/**
 * drive-storage.js — Client-side HTML5 Canvas Compression, Google Drive Direct
 * Upload via Apps Script OAuth Token Provider, and Legacy/New Drive Media URLs.
 */
(function (global) {
  'use strict';

  var cachedOAuthToken = '';
  var cachedTokenExpiresAtMs = 0;
  var inFlightTokenPromise = null;
  var pendingUploadBlobs = Object.create(null);
  var pendingBlobSeq = 0;
  var DIRECT_BLOB_PREFIX = '__PB_DIRECT_BLOB__:';

  async function fetchWithTimeout(url, options, timeoutMs) {
    var ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 30000;
    if (typeof AbortController !== 'function') {
      return fetch(url, options);
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () {
      try { ctrl.abort(); } catch (e) {}
    }, ms);
    try {
      var opts = Object.assign({}, options || {}, { signal: ctrl.signal });
      return await fetch(url, opts);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Request timed out after ' + Math.round(ms / 1000) + 's.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function registerPendingBlob(blob) {
    if (!(blob instanceof Blob)) return '';
    var now = Date.now();
    Object.keys(pendingUploadBlobs).forEach(function (k) {
      if (pendingUploadBlobs[k] && now - pendingUploadBlobs[k].createdAtMs > 600000) {
        delete pendingUploadBlobs[k];
      }
    });
    pendingBlobSeq += 1;
    var token = DIRECT_BLOB_PREFIX + now + '_' + pendingBlobSeq;
    pendingUploadBlobs[token] = { blob: blob, createdAtMs: now };
    return token;
  }

  function peekPendingBlob(tokenOrData) {
    var key = String(tokenOrData || '');
    if (key.indexOf(DIRECT_BLOB_PREFIX) !== 0) return null;
    var rec = pendingUploadBlobs[key];
    return rec && rec.blob instanceof Blob ? rec.blob : null;
  }

  function consumePendingBlob(tokenOrData) {
    var key = String(tokenOrData || '');
    if (key.indexOf(DIRECT_BLOB_PREFIX) !== 0) return null;
    var rec = pendingUploadBlobs[key];
    delete pendingUploadBlobs[key];
    return rec && rec.blob instanceof Blob ? rec.blob : null;
  }

  function getCfg() {
    return global.PB_CONFIG && typeof global.PB_CONFIG === 'object' ? global.PB_CONFIG : {};
  }

  function isConfiguredValue(val) {
    var s = String(val || '').trim();
    return Boolean(s && s.indexOf('PASTE_') !== 0 && s.indexOf('REPLACE_') !== 0);
  }

  /**
   * Extracts a clean Google Drive file ID from a raw ID, webViewLink, or drive URL.
   */
  function extractGoogleDriveFileId(input) {
    var raw = String(input || '').trim();
    if (!raw) return '';
    if (/^[A-Za-z0-9_-]{12,120}$/.test(raw)) {
      return raw;
    }
    var mPath = raw.match(/\/file\/d\/([A-Za-z0-9_-]{10,120})/i);
    if (mPath && mPath[1]) return mPath[1];
    var mLh3 = raw.match(/googleusercontent\.com\/d\/([A-Za-z0-9_-]{10,120})/i);
    if (mLh3 && mLh3[1]) return mLh3[1];
    var mQuery = raw.match(/[?&]id=([A-Za-z0-9_-]{10,120})/i);
    if (mQuery && mQuery[1]) return mQuery[1];
    return raw;
  }

  /**
   * Converts any Google Drive file ID or `webViewLink` into a direct image URL
   * (`https://lh3.googleusercontent.com/d/<drive_file_id>`) so both legacy imported
   * files and newly uploaded files render smoothly on GitHub Pages.
   */
  function getGoogleDriveImageUrl(driveFileIdOrUrl, opt_widthPx) {
    var driveId = extractGoogleDriveFileId(driveFileIdOrUrl);
    if (!driveId) return '';
    var w = Number(opt_widthPx || 0);
    if (isFinite(w) && w > 0) {
      return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(driveId) + '=w' + Math.round(w);
    }
    return 'https://lh3.googleusercontent.com/d/' + encodeURIComponent(driveId);
  }

  function getGoogleDriveThumbnailUrl(driveFileIdOrUrl, opt_widthPx) {
    var driveId = extractGoogleDriveFileId(driveFileIdOrUrl);
    if (!driveId) return '';
    var w = isFinite(Number(opt_widthPx)) && Number(opt_widthPx) > 0 ? Math.round(Number(opt_widthPx)) : 1600;
    return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(driveId) + '&sz=w' + w;
  }

  function getGoogleDrivePreviewUrl(driveFileIdOrUrl) {
    var driveId = extractGoogleDriveFileId(driveFileIdOrUrl);
    if (!driveId) return '';
    return 'https://drive.google.com/file/d/' + encodeURIComponent(driveId) + '/preview';
  }

  async function computeSha256HexFromBlob(blob) {
    try {
      if (global.crypto && global.crypto.subtle && typeof global.crypto.subtle.digest === 'function') {
        var buf = await blob.arrayBuffer();
        var hashBuf = await global.crypto.subtle.digest('SHA-256', buf);
        var bytes = new Uint8Array(hashBuf);
        var hex = [];
        for (var i = 0; i < bytes.length; i++) {
          hex.push((bytes[i] < 16 ? '0' : '') + bytes[i].toString(16));
        }
        return hex.join('');
      }
      // Low #30: Return empty string rather than synthetic/zero hash so server falls back to unique trans_ref
      return '';
    } catch (e) {
      return '';
    }
  }

  function loadImageFromBlobFallback(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function (err) {
        URL.revokeObjectURL(url);
        reject(err || new Error('Failed to decode image for Canvas compression.'));
      };
      img.src = url;
    });
  }

  /**
   * Compresses JPG/PNG images in-browser via HTML5 Canvas (max width 1280px, quality 0.8)
   * prior to direct Google Drive upload.
   */
  async function compressImageWithCanvas(fileObj, opt_opts) {
    if (!fileObj) throw new Error('File is required for compression.');
    var opts = opt_opts && typeof opt_opts === 'object' ? opt_opts : {};
    var cfg = getCfg();
    var maxWidth = Number(opts.maxWidth || cfg.IMAGE_MAX_WIDTH || 1280);
    var quality = Number(opts.quality || cfg.IMAGE_QUALITY || 0.8);

    var rawMime = String(fileObj.type || '').toLowerCase();
    if (rawMime === 'image/jpg') rawMime = 'image/jpeg';
    if (!rawMime && /\.jpe?g$/i.test(fileObj.name || '')) rawMime = 'image/jpeg';
    if (!rawMime && /\.png$/i.test(fileObj.name || '')) rawMime = 'image/png';
    if (!rawMime && /\.webp$/i.test(fileObj.name || '')) rawMime = 'image/webp';
    if (!rawMime && /\.gif$/i.test(fileObj.name || '')) rawMime = 'image/gif';
    if (!rawMime && /\.pdf$/i.test(fileObj.name || '')) rawMime = 'application/pdf';

    var originalName = String(fileObj.name || 'upload.bin').trim();
    var isCompressibleRaster =
      rawMime === 'image/jpeg' || rawMime === 'image/png' || rawMime === 'image/webp';

    if (!isCompressibleRaster || typeof document === 'undefined') {
      var passthroughHash = await computeSha256HexFromBlob(fileObj);
      return {
        blob: fileObj,
        mimeType: rawMime || 'application/octet-stream',
        originalFilename: originalName,
        sizeBytes: fileObj.size || 0,
        sha256Hex: passthroughHash,
        wasCompressed: false
      };
    }

    try {
      var source = null;
      var srcW = 0;
      var srcH = 0;
      if (typeof global.createImageBitmap === 'function') {
        source = await global.createImageBitmap(fileObj);
        srcW = source.width || 0;
        srcH = source.height || 0;
      } else {
        source = await loadImageFromBlobFallback(fileObj);
        srcW = source.naturalWidth || source.width || 0;
        srcH = source.naturalHeight || source.height || 0;
      }

      if (!srcW || !srcH) {
        if (source && typeof source.close === 'function') source.close();
        var fallbackHash = await computeSha256HexFromBlob(fileObj);
        return {
          blob: fileObj,
          mimeType: rawMime,
          originalFilename: originalName,
          sizeBytes: fileObj.size || 0,
          sha256Hex: fallbackHash,
          wasCompressed: false
        };
      }

      var scale = srcW > maxWidth ? maxWidth / srcW : 1;
      var targetW = Math.max(1, Math.round(srcW * scale));
      var targetH = Math.max(1, Math.round(srcH * scale));

      var canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      var ctx = canvas.getContext('2d');
      if (!ctx || typeof canvas.toBlob !== 'function') {
        if (source && typeof source.close === 'function') source.close();
        var noCtxHash = await computeSha256HexFromBlob(fileObj);
        return {
          blob: fileObj,
          mimeType: rawMime,
          originalFilename: originalName,
          sizeBytes: fileObj.size || 0,
          sha256Hex: noCtxHash,
          wasCompressed: false
        };
      }

      ctx.drawImage(source, 0, 0, targetW, targetH);
      if (source && typeof source.close === 'function') source.close();

      var outBlob = await new Promise(function (resolve) {
        canvas.toBlob(resolve, rawMime, quality);
      });

      var finalBlob =
        outBlob && outBlob.size > 0 && (outBlob.size < fileObj.size || srcW > maxWidth)
          ? outBlob
          : fileObj;

      var finalHash = await computeSha256HexFromBlob(finalBlob);
      return {
        blob: finalBlob,
        mimeType: finalBlob.type || rawMime,
        originalFilename: originalName,
        sizeBytes: finalBlob.size,
        sha256Hex: finalHash,
        wasCompressed: finalBlob !== fileObj
      };
    } catch (compressErr) {
      var errHash = await computeSha256HexFromBlob(fileObj);
      return {
        blob: fileObj,
        mimeType: rawMime,
        originalFilename: originalName,
        sizeBytes: fileObj.size || 0,
        sha256Hex: errHash,
        wasCompressed: false
      };
    }
  }

  function resolveActiveSessionToken() {
    if (global.PBSupabaseBackend && typeof global.PBSupabaseBackend.getActiveSessionToken === 'function') {
      var bTok = String(global.PBSupabaseBackend.getActiveSessionToken() || '').trim();
      if (bTok) return bTok;
    }
    if (global.PBUtils && typeof global.PBUtils.readStoredSessionToken === 'function') {
      var uTok = global.PBUtils.readStoredSessionToken();
      if (uTok) return uTok;
    }
    if (global.__PB_SESSION_TOKEN__) {
      return String(global.__PB_SESSION_TOKEN__).trim();
    }
    var keys = ['pb_lms_session_token_v1', 'pb_portal_session_token_v1', 'pb_session_token_v1'];
    try {
      if (global.sessionStorage) {
        for (var i = 0; i < keys.length; i++) {
          var sTok = global.sessionStorage.getItem(keys[i]);
          if (sTok && String(sTok).trim()) return String(sTok).trim();
        }
      }
    } catch (_eSs) {}
    try {
      if (global.localStorage) {
        for (var j = 0; j < keys.length; j++) {
          var lTok = global.localStorage.getItem(keys[j]);
          if (lTok && String(lTok).trim()) return String(lTok).trim();
        }
      }
    } catch (_eLs) {}
    return '';
  }

  function clearTokenCache() {
    cachedOAuthToken = '';
    cachedTokenExpiresAtMs = 0;
    inFlightTokenPromise = null;
  }

  function resolveDriveProxyEndpoint() {
    var cfg = getCfg();
    var sbBase = String(cfg.SUPABASE_URL || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, '');
    var anonKey = String(cfg.SUPABASE_ANON_KEY || '').trim();
    var fnSlug = String(cfg.DRIVE_TOKEN_EDGE_FUNCTION || 'mint-drive-token').trim();
    if (!isConfiguredValue(sbBase) || !isConfiguredValue(anonKey)) {
      throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY must be configured in docs/js/config.js.');
    }
    var sessionToken = resolveActiveSessionToken();
    if (!sessionToken) {
      throw new Error('An active portal session is required to access Google Drive storage.');
    }
    return {
      endpointUrl: sbBase + '/functions/v1/' + encodeURIComponent(fnSlug),
      anonKey: anonKey,
      sessionToken: sessionToken
    };
  }

  /**
   * Fetches a short-lived Google OAuth access token via the session-verified
   * Supabase Edge Function (`mint-drive-token`, strictly ADMIN-only) so no GAS
   * secret is exposed in frontend code and students never receive an OAuth token.
   */
  async function fetchDriveOAuthToken(opt_forceRefresh) {
    if (!opt_forceRefresh && cachedOAuthToken && Date.now() < cachedTokenExpiresAtMs) {
      return cachedOAuthToken;
    }
    if (!opt_forceRefresh && inFlightTokenPromise) {
      return inFlightTokenPromise;
    }

    var ep = resolveDriveProxyEndpoint();
    var endpointUrl = ep.endpointUrl;
    var anonKey = ep.anonKey;
    var sessionToken = ep.sessionToken;

    inFlightTokenPromise = fetchWithTimeout(
      endpointUrl,
      {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          'x-pb-session': sessionToken
        },
        body: JSON.stringify({
          action: 'mint',
          sessionToken: sessionToken,
          forceRefresh: Boolean(opt_forceRefresh)
        })
      },
      25000
    )
      .then(function (res) {
        return res.json().catch(function () { return null; }).then(function (json) {
          if (!res.ok || !json || json.ok === false) {
            var errMsg = (json && json.error && json.error.message) || ('Drive token proxy responded with HTTP ' + res.status + '.');
            throw new Error(errMsg);
          }
          return json.data || json;
        });
      })
      .then(function (data) {
        inFlightTokenPromise = null;
        if (!data || !data.token) {
          throw new Error(
            (data && data.error) || 'Drive token proxy did not return an OAuth token.'
          );
        }
        cachedOAuthToken = String(data.token).trim();
        var ttlSec = Math.max(120, Math.min(3300, Number(data.expiresInSeconds || 2400)));
        cachedTokenExpiresAtMs = Date.now() + ttlSec * 1000;
        return cachedOAuthToken;
      })
      .catch(function (err) {
        inFlightTokenPromise = null;
        throw err;
      });

    return inFlightTokenPromise;
  }

  var cachedSubfolderIds = Object.create(null);
  var inFlightSubfolderPromises = Object.create(null);

  function sanitizeDriveFolderSegment(name) {
    return String(name || '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim()
      .slice(0, 100);
  }

  var inFlightReadOnlySubfolderPromises = Object.create(null);

  async function getOrCreateSingleDriveSubfolder(_token, parentFolderId, folderName) {
    var cleanName = sanitizeDriveFolderSegment(folderName);
    if (!cleanName) return parentFolderId;
    var cacheKey = parentFolderId + '::' + cleanName.toLowerCase();
    if (cachedSubfolderIds[cacheKey]) {
      return cachedSubfolderIds[cacheKey];
    }
    if (inFlightSubfolderPromises[cacheKey]) {
      return inFlightSubfolderPromises[cacheKey];
    }

    inFlightSubfolderPromises[cacheKey] = (async function () {
      try {
        var escapedName = cleanName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        var escapedParent = String(parentFolderId).replace(/'/g, "\\'");
        var q =
          "mimeType='application/vnd.google-apps.folder' and trashed=false and '" +
          escapedParent +
          "' in parents and name='" +
          escapedName +
          "'";
        var searchUrl =
          'https://www.googleapis.com/drive/v3/files?q=' +
          encodeURIComponent(q) +
          '&fields=files(id,name)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true';
        var searchRes = await driveApiRequestWithRetry(
          searchUrl,
          function (activeToken) {
            return {
              method: 'GET',
              mode: 'cors',
              headers: { Authorization: 'Bearer ' + activeToken }
            };
          },
          20000
        );
        if (!searchRes.ok) {
          throw new Error('Drive subfolder search failed (HTTP ' + searchRes.status + ') for "' + cleanName + '".');
        }
        var searchJson = await searchRes.json().catch(function () { return null; });
        if (searchJson && Array.isArray(searchJson.files) && searchJson.files.length > 0 && searchJson.files[0].id) {
          cachedSubfolderIds[cacheKey] = searchJson.files[0].id;
          return searchJson.files[0].id;
        }

        var createRes = await driveApiRequestWithRetry(
          'https://www.googleapis.com/drive/v3/files?fields=id,name&supportsAllDrives=true',
          function (activeToken) {
            return {
              method: 'POST',
              mode: 'cors',
              headers: {
                Authorization: 'Bearer ' + activeToken,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                name: cleanName,
                mimeType: 'application/vnd.google-apps.folder',
                parents: [parentFolderId]
              })
            };
          },
          20000
        );
        if (!createRes.ok) {
          throw new Error('Drive subfolder creation failed (HTTP ' + createRes.status + ') for "' + cleanName + '".');
        }
        var created = await createRes.json().catch(function () { return null; });
        if (created && created.id) {
          cachedSubfolderIds[cacheKey] = created.id;
          return created.id;
        }
        throw new Error('Drive subfolder creation failed (missing folder ID) for "' + cleanName + '".');
      } finally {
        delete inFlightSubfolderPromises[cacheKey];
      }
    })();

    return inFlightSubfolderPromises[cacheKey];
  }

  async function findSingleDriveSubfolderReadOnly(_token, parentFolderId, folderName) {
    var cleanName = sanitizeDriveFolderSegment(folderName);
    if (!cleanName || !parentFolderId) return '';
    var cacheKey = parentFolderId + '::' + cleanName.toLowerCase();
    if (cachedSubfolderIds[cacheKey]) {
      return cachedSubfolderIds[cacheKey];
    }
    if (inFlightReadOnlySubfolderPromises[cacheKey]) {
      return inFlightReadOnlySubfolderPromises[cacheKey];
    }

    inFlightReadOnlySubfolderPromises[cacheKey] = (async function () {
      try {
        var escapedName = cleanName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        var escapedParent = String(parentFolderId).replace(/'/g, "\\'");
        var q =
          "mimeType='application/vnd.google-apps.folder' and trashed=false and '" +
          escapedParent +
          "' in parents and name='" +
          escapedName +
          "'";
        var searchUrl =
          'https://www.googleapis.com/drive/v3/files?q=' +
          encodeURIComponent(q) +
          '&fields=files(id,name)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true';
        var searchRes = await driveApiRequestWithRetry(
          searchUrl,
          function (activeToken) {
            return {
              method: 'GET',
              mode: 'cors',
              headers: { Authorization: 'Bearer ' + activeToken }
            };
          },
          20000
        );
        if (!searchRes.ok) {
          throw new Error('Drive subfolder lookup failed (HTTP ' + searchRes.status + ') for "' + cleanName + '".');
        }
        var searchJson = await searchRes.json().catch(function () { return null; });
        if (searchJson && Array.isArray(searchJson.files) && searchJson.files.length > 0 && searchJson.files[0].id) {
          cachedSubfolderIds[cacheKey] = searchJson.files[0].id;
          return searchJson.files[0].id;
        }
        return '';
      } finally {
        delete inFlightReadOnlySubfolderPromises[cacheKey];
      }
    })();

    return inFlightReadOnlySubfolderPromises[cacheKey];
  }

  async function findDriveSubfolderPathReadOnly(token, rootFolderId, pathSegments) {
    var currentParent = rootFolderId;
    var cleanSegments = [];
    var segs = Array.isArray(pathSegments) ? pathSegments : [];
    for (var i = 0; i < segs.length; i++) {
      var clean = sanitizeDriveFolderSegment(segs[i]);
      if (!clean) continue;
      cleanSegments.push(clean);
      var foundId = await findSingleDriveSubfolderReadOnly(token, currentParent, clean);
      if (!foundId) {
        return { exists: false, folderId: '', folderName: cleanSegments.join('/') };
      }
      currentParent = foundId;
    }
    return { exists: true, folderId: currentParent, folderName: cleanSegments.join('/') };
  }

  async function ensureDriveSubfolderPath(token, rootFolderId, pathSegments) {
    var currentParent = rootFolderId;
    var cleanSegments = [];
    var segs = Array.isArray(pathSegments) ? pathSegments : [];
    for (var i = 0; i < segs.length; i++) {
      var clean = sanitizeDriveFolderSegment(segs[i]);
      if (!clean) continue;
      currentParent = await getOrCreateSingleDriveSubfolder(token, currentParent, clean);
      cleanSegments.push(clean);
    }
    return {
      folderId: currentParent,
      folderName: cleanSegments.join('/')
    };
  }

  function buildDriveMultipartBlob(metadataObj, fileBlob) {
    var boundary = 'pb_drive_boundary_' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
    var preamble =
      '--' + boundary + '\r\n' +
      'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadataObj) + '\r\n' +
      '--' + boundary + '\r\n' +
      'Content-Type: ' + (metadataObj.mimeType || 'application/octet-stream') + '\r\n\r\n';
    var epilogue = '\r\n--' + boundary + '--\r\n';
    return {
      contentType: 'multipart/related; boundary=' + boundary,
      body: new Blob([preamble, fileBlob, epilogue], { type: 'multipart/related; boundary=' + boundary })
    };
  }

  var MAX_DIRECT_UPLOAD_BYTES = 50 * 1024 * 1024;
  var RESUMABLE_THRESHOLD_BYTES = 4 * 1024 * 1024;
  var MULTIPART_MAX_BYTES = 5 * 1024 * 1024;

  function isTransientNetworkUploadError(err) {
    if (!err) return false;
    var msg = String(err.message || err || '').toLowerCase();
    return (
      err.name === 'TypeError' ||
      msg.indexOf('xhr network error') !== -1 ||
      msg.indexOf('load failed') !== -1 ||
      msg.indexOf('failed to fetch') !== -1 ||
      msg.indexOf('networkerror') !== -1 ||
      msg.indexOf('network request failed') !== -1 ||
      msg.indexOf('connection') !== -1
    );
  }

  function tagUploadStageError(stageLabel, err) {
    var msg = err && err.message ? String(err.message) : String(err || 'Unexpected error');
    if (msg.indexOf('[Step ') !== -1) {
      return err instanceof Error ? err : new Error(msg);
    }
    var tagged = new Error('[' + stageLabel + '] ' + msg);
    if (err && err.name) {
      tagged.name = err.name;
    }
    return tagged;
  }

  /**
   * Reliable binary upload transport using XMLHttpRequest (sends a Blob body rather than
   * raw ArrayBuffer, avoiding iPadOS/WebKit fetch() "TypeError: Load failed" interruptions).
   */
  function xhrUploadRequest(method, url, headers, bodyBlob, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : 120000;
      xhr.open(method, url, true);
      xhr.timeout = ms;
      if (headers && typeof headers === 'object') {
        Object.keys(headers).forEach(function (k) {
          if (headers[k] !== undefined && headers[k] !== null && headers[k] !== '') {
            xhr.setRequestHeader(k, String(headers[k]));
          }
        });
      }
      xhr.onload = function () {
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          status: xhr.status,
          responseText: xhr.responseText || '',
          getHeader: function (n) {
            try {
              return xhr.getResponseHeader(n);
            } catch (_eHdr) {
              return null;
            }
          }
        });
      };
      xhr.onerror = function () {
        reject(new Error('XHR network error (status ' + xhr.status + ')'));
      };
      xhr.ontimeout = function () {
        reject(new Error('XHR upload timed out after ' + Math.round(ms / 1000) + 's.'));
      };
      xhr.onabort = function () {
        reject(new Error('XHR upload was aborted.'));
      };
      try {
        xhr.send(bodyBlob);
      } catch (sendErr) {
        reject(sendErr instanceof Error ? sendErr : new Error(String(sendErr || 'XHR send failed')));
      }
    });
  }

  /**
   * Uploads a raw (or Canvas-compressed) File/Blob directly from the browser to
   * Google Drive REST API v3 using the OAuth token from `mint-drive-token`.
   * Materializes file bytes in memory first (preventing iOS/iPadOS Files & iCloud Drive
   * handle drops mid-upload) and uses XHR with `uploadType=resumable` for PDFs or files > 4 MB.
   */
  async function uploadFileDirectToDrive(fileOrBlob, opt_meta) {
    var cfg = getCfg();
    var folderId = String(cfg.GOOGLE_DRIVE_FOLDER_ID || '').trim();
    if (!isConfiguredValue(folderId)) {
      throw new Error('GOOGLE_DRIVE_FOLDER_ID is not configured in docs/js/config.js.');
    }

    if (fileOrBlob && Number(fileOrBlob.size || 0) > MAX_DIRECT_UPLOAD_BYTES) {
      var rawMb = (Number(fileOrBlob.size) / (1024 * 1024)).toFixed(1);
      throw new Error('File is too large (' + rawMb + ' MB). Maximum supported upload size is 50 MB.');
    }

    var meta = opt_meta && typeof opt_meta === 'object' ? opt_meta : {};
    var prepared = fileOrBlob instanceof Blob && meta.skipCompression
      ? {
          blob: fileOrBlob,
          mimeType: meta.mimeType || fileOrBlob.type || 'application/octet-stream',
          originalFilename: meta.originalFilename || fileOrBlob.name || 'upload.bin',
          sizeBytes: fileOrBlob.size || 0,
          sha256Hex: meta.sha256Hex || (await computeSha256HexFromBlob(fileOrBlob))
        }
      : await compressImageWithCanvas(fileOrBlob, {
          maxWidth: meta.maxWidth,
          quality: meta.quality
        });

    var finalName = meta.storageFilename || meta.originalFilename || prepared.originalFilename;
    var finalMime = String(meta.mimeType || prepared.mimeType || 'application/octet-stream').trim() || 'application/octet-stream';

    // Materialize file bytes in memory so iOS/iPadOS Files & iCloud Drive file handles never drop mid-upload
    var fileBytes;
    try {
      fileBytes = await prepared.blob.arrayBuffer();
    } catch (_readErr) {
      throw new Error('Could not read the selected file from device storage. Please re-select the file and try again.');
    }
    if (!fileBytes || fileBytes.byteLength === 0) {
      throw new Error('Selected file is empty (0 bytes). Please choose a valid file.');
    }
    if (fileBytes.byteLength > MAX_DIRECT_UPLOAD_BYTES) {
      var finalMb = (fileBytes.byteLength / (1024 * 1024)).toFixed(1);
      throw new Error('File is too large (' + finalMb + ' MB). Maximum supported upload size is 50 MB.');
    }
    var materializedBlob = new Blob([fileBytes], { type: finalMime });
    prepared.blob = materializedBlob;
    prepared.sizeBytes = fileBytes.byteLength;

    var pathSegments = [];
    if (Array.isArray(meta.pathSegments) && meta.pathSegments.length > 0) {
      for (var psi = 0; psi < meta.pathSegments.length; psi++) {
        var cleanSeg = sanitizeDriveFolderSegment(meta.pathSegments[psi]);
        if (cleanSeg) pathSegments.push(cleanSeg);
      }
    } else {
      if (meta.category) {
        String(meta.category).split('/').forEach(function (part) {
          var cleanPart = sanitizeDriveFolderSegment(part);
          if (cleanPart) pathSegments.push(cleanPart);
        });
      }
      if (meta.subFolder) {
        String(meta.subFolder).split('/').forEach(function (part) {
          var cleanPart = sanitizeDriveFolderSegment(part);
          if (cleanPart) pathSegments.push(cleanPart);
        });
      }
    }
    var resolvedFolderInfo = { folderId: folderId, folderName: '' };
    var useResumable =
      finalMime.toLowerCase() === 'application/pdf' ||
      fileBytes.byteLength > RESUMABLE_THRESHOLD_BYTES;

    async function doMultipartUpload(token, driveMeta) {
      var multipart = buildDriveMultipartBlob(driveMeta, materializedBlob);
      var uploadEndpoint =
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart' +
        '&fields=id,name,mimeType,size,webViewLink,webContentLink&supportsAllDrives=true';

      try {
        var mpRes = await xhrUploadRequest(
          'POST',
          uploadEndpoint,
          {
            Authorization: 'Bearer ' + token,
            'Content-Type': multipart.contentType
          },
          multipart.body,
          120000
        );
        mpRes._stage = 'Step 4b: drive-multipart';
        return mpRes;
      } catch (mpErr) {
        throw tagUploadStageError('Step 4b: drive-multipart', mpErr);
      }
    }

    async function doResumableUpload(token, driveMeta) {
      var initEndpoint =
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable' +
        '&fields=id,name,mimeType,size,webViewLink,webContentLink&supportsAllDrives=true';

      var sessionUrl = '';
      try {
        var initRes = await fetchWithTimeout(
          initEndpoint,
          {
            method: 'POST',
            mode: 'cors',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json; charset=UTF-8',
              'X-Upload-Content-Type': finalMime,
              'X-Upload-Content-Length': String(fileBytes.byteLength)
            },
            body: JSON.stringify(driveMeta)
          },
          30000
        );
        if (initRes.status === 401) {
          return {
            ok: false,
            status: 401,
            responseText: '',
            _stage: 'Step 3: drive-resumable-init'
          };
        }
        if (!initRes.ok) {
          var initErrTxt = '';
          try { initErrTxt = await initRes.text(); } catch (_eInitTxt) {}
          if (fileBytes.byteLength <= MULTIPART_MAX_BYTES) {
            return doMultipartUpload(token, driveMeta);
          }
          return {
            ok: false,
            status: initRes.status,
            responseText: initErrTxt,
            _stage: 'Step 3: drive-resumable-init'
          };
        }
        sessionUrl = initRes.headers.get('Location') || initRes.headers.get('location') || '';
        if (!sessionUrl) {
          if (fileBytes.byteLength <= MULTIPART_MAX_BYTES) {
            return doMultipartUpload(token, driveMeta);
          }
          throw new Error('Google Drive did not return a resumable upload session URL (Location header missing).');
        }
      } catch (initErr) {
        if (fileBytes.byteLength <= MULTIPART_MAX_BYTES) {
          return doMultipartUpload(token, driveMeta);
        }
        throw tagUploadStageError('Step 3: drive-resumable-init', initErr);
      }

      try {
        var putRes = await xhrUploadRequest(
          'PUT',
          sessionUrl,
          {
            'Content-Type': finalMime
          },
          materializedBlob,
          180000
        );
        putRes._stage = 'Step 4: drive-resumable-put';
        if (putRes.status === 401) {
          return putRes;
        }
        if (!putRes.ok && fileBytes.byteLength <= MULTIPART_MAX_BYTES) {
          return doMultipartUpload(token, driveMeta);
        }
        return putRes;
      } catch (putErr) {
        if (fileBytes.byteLength <= MULTIPART_MAX_BYTES) {
          return doMultipartUpload(token, driveMeta);
        }
        throw tagUploadStageError('Step 4: drive-resumable-put', putErr);
      }
    }

    async function doUploadWithToken(token) {
      if (pathSegments.length > 0) {
        try {
          resolvedFolderInfo = await ensureDriveSubfolderPath(token, folderId, pathSegments);
        } catch (subErr) {
          throw tagUploadStageError('Step 2: drive-subfolder', subErr);
        }
      }
      var driveMeta = {
        name: finalName,
        mimeType: finalMime,
        parents: [resolvedFolderInfo.folderId || folderId]
      };
      if (useResumable) {
        return doResumableUpload(token, driveMeta);
      }
      return doMultipartUpload(token, driveMeta);
    }

    async function executeUploadWithTransientRetry(token) {
      try {
        return await doUploadWithToken(token);
      } catch (firstErr) {
        if (!isTransientNetworkUploadError(firstErr)) {
          throw firstErr;
        }
        await new Promise(function (r) { setTimeout(r, 600); });
        return await doUploadWithToken(token);
      }
    }

    var token;
    try {
      token = await fetchDriveOAuthToken(false);
    } catch (tokErr1) {
      throw tagUploadStageError('Step 1: mint-drive-token', tokErr1);
    }
    var res = await executeUploadWithTransientRetry(token);
    if (res.status === 401) {
      try {
        token = await fetchDriveOAuthToken(true);
      } catch (tokErr2) {
        throw tagUploadStageError('Step 1: mint-drive-token', tokErr2);
      }
      res = await executeUploadWithTransientRetry(token);
    }

    if (!res.ok) {
      var errTxt = String(res.responseText || '');
      var failStage = res._stage || (useResumable ? 'Step 4: drive-resumable-put' : 'Step 4b: drive-multipart');
      throw new Error('[' + failStage + '] Google Drive direct upload failed (HTTP ' + res.status + '): ' + errTxt.slice(0, 300));
    }

    var driveFile = null;
    try {
      driveFile = JSON.parse(res.responseText || '{}');
    } catch (_parseErr) {
      driveFile = null;
    }
    if (!driveFile || !driveFile.id) {
      throw new Error('Google Drive upload succeeded but returned no file ID.');
    }

    // Grant viewer-by-link permission ONLY for explicitly allowlisted public branding assets.
    // Private student/exam/payment files remain private and stream through session-verified Edge Functions.
    if (meta.allowPublicReader === true) {
      try {
        await fetchWithTimeout(
          'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(driveFile.id) + '/permissions?supportsAllDrives=true',
          {
            method: 'POST',
            mode: 'cors',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ role: 'reader', type: 'anyone' })
          },
          12000
        );
      } catch (ignorePermErr) {}
    }

    var fileViewUrl = driveFile.webViewLink || ('https://drive.google.com/file/d/' + encodeURIComponent(driveFile.id) + '/view');
    return {
      driveFileId: driveFile.id,
      fileId: driveFile.id,
      fileUrl: fileViewUrl,
      folderName: resolvedFolderInfo.folderName || '',
      name: driveFile.name || finalName,
      originalFilename: prepared.originalFilename,
      mimeType: driveFile.mimeType || finalMime,
      sizeBytes: Number(driveFile.size || prepared.sizeBytes || 0),
      sha256Hex: prepared.sha256Hex,
      webViewLink: fileViewUrl,
      webContentLink: driveFile.webContentLink || '',
      directImageUrl: getGoogleDriveImageUrl(driveFile.id),
      blob: prepared.blob
    };
  }

  /**
   * Uploads a student/admin payment slip via the server-side Supabase Edge Function
   * proxy (`mint-drive-token` action: `uploadPaymentSlip`) so no Google OAuth token
   * is ever minted or exposed to a STUDENT browser session.
   */
  async function uploadPaymentSlipProxied(fileOrBlob, opt_meta) {
    var ep = resolveDriveProxyEndpoint();
    var meta = opt_meta && typeof opt_meta === 'object' ? opt_meta : {};
    var prepared = fileOrBlob instanceof Blob && meta.skipCompression
      ? {
          blob: fileOrBlob,
          mimeType: meta.mimeType || fileOrBlob.type || 'application/octet-stream',
          originalFilename: meta.originalFilename || fileOrBlob.name || 'payment_slip.jpg',
          sizeBytes: fileOrBlob.size || 0,
          sha256Hex: meta.sha256Hex || (await computeSha256HexFromBlob(fileOrBlob))
        }
      : await compressImageWithCanvas(fileOrBlob, {
          maxWidth: meta.maxWidth,
          quality: meta.quality
        });

    var finalName = meta.storageFilename || meta.originalFilename || prepared.originalFilename || 'payment_slip.jpg';
    var finalMime = meta.mimeType || prepared.mimeType || 'image/jpeg';
    var form = new FormData();
    form.append('action', 'uploadPaymentSlip');
    form.append('sessionToken', ep.sessionToken);
    form.append('storageFilename', finalName);
    form.append('mimeType', finalMime);
    if (meta.subFolder) {
      form.append('subFolder', String(meta.subFolder));
    }
    form.append('file', prepared.blob, finalName);

    var res = await fetchWithTimeout(
      ep.endpointUrl,
      {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          apikey: ep.anonKey,
          'x-pb-session': ep.sessionToken
        },
        body: form
      },
      120000
    );

    var json = await res.json().catch(function () { return null; });
    if (!res.ok || !json || json.ok === false) {
      var errMsg = (json && json.error && json.error.message) || ('Payment slip upload proxy failed (HTTP ' + res.status + ').');
      throw new Error(errMsg);
    }
    var data = json.data || json;
    if (!data || !data.driveFileId) {
      throw new Error('Payment slip upload succeeded but returned no Google Drive file ID.');
    }

    var fileViewUrl = data.fileUrl || data.webViewLink || ('https://drive.google.com/file/d/' + encodeURIComponent(data.driveFileId) + '/view');
    return {
      driveFileId: data.driveFileId,
      fileId: data.driveFileId,
      fileUrl: fileViewUrl,
      folderName: data.folderName || '',
      name: data.name || finalName,
      originalFilename: prepared.originalFilename,
      mimeType: data.mimeType || finalMime,
      sizeBytes: Number(data.sizeBytes || prepared.sizeBytes || 0),
      sha256Hex: prepared.sha256Hex,
      webViewLink: fileViewUrl,
      webContentLink: data.webContentLink || '',
      directImageUrl: data.directImageUrl || getGoogleDriveImageUrl(data.driveFileId),
      blob: prepared.blob
    };
  }

  /**
   * Fetches binary file bytes via the session-verified server-side Drive proxy
   * (`mint-drive-token` action: `downloadFile`) so PDFs and private files stream
   * directly without ever exposing a Google OAuth token to student browsers.
   */
  async function downloadDriveFileBlobAuthorized(driveFileId) {
    var cleanId = extractGoogleDriveFileId(driveFileId);
    if (!cleanId) {
      throw new Error('Missing Google Drive file ID.');
    }
    var ep = resolveDriveProxyEndpoint();
    var res = await fetchWithTimeout(
      ep.endpointUrl,
      {
        method: 'POST',
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          apikey: ep.anonKey,
          'x-pb-session': ep.sessionToken
        },
        body: JSON.stringify({
          action: 'downloadFile',
          sessionToken: ep.sessionToken,
          driveFileId: cleanId
        })
      },
      60000
    );
    if (!res.ok) {
      var errJson = await res.json().catch(function () { return null; });
      var msg = (errJson && errJson.error && errJson.error.message) || ('Failed to fetch file from Google Drive (HTTP ' + res.status + ').');
      throw new Error(msg);
    }
    var blob = await res.blob();
    return {
      blob: blob,
      mimeType: blob.type || res.headers.get('Content-Type') || 'application/octet-stream',
      sizeBytes: blob.size || 0
    };
  }

  function delayMs(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  async function driveApiRequestWithRetry(url, initBuilder, timeoutMs) {
    var backoffSchedule = [500, 1500];
    var token = await fetchDriveOAuthToken(false);
    var retried401 = false;
    var retryIdx = 0;
    while (true) {
      var res = await fetchWithTimeout(url, initBuilder(token), timeoutMs || 25000);
      if (res.status === 401 && !retried401) {
        retried401 = true;
        token = await fetchDriveOAuthToken(true);
        continue;
      }
      if ((res.status === 429 || (res.status >= 500 && res.status <= 504)) && retryIdx < backoffSchedule.length) {
        await delayMs(backoffSchedule[retryIdx]);
        retryIdx += 1;
        continue;
      }
      return res;
    }
  }

  async function getDriveFileMetadataSafe(driveFileId) {
    var fid = String(driveFileId || '').trim();
    if (!fid) {
      return { exists: false, trashed: false, name: '', parents: [] };
    }
    var url =
      'https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(fid) +
      '?fields=id,name,parents,trashed&supportsAllDrives=true';
    var res = await driveApiRequestWithRetry(
      url,
      function (token) {
        return {
          method: 'GET',
          mode: 'cors',
          headers: { Authorization: 'Bearer ' + token }
        };
      },
      20000
    );
    if (res.status === 404) {
      return { exists: false, trashed: false, name: '', parents: [] };
    }
    if (!res.ok) {
      var errJson = await res.json().catch(function () { return null; });
      var msg = (errJson && errJson.error && errJson.error.message) || ('Drive metadata lookup failed (HTTP ' + res.status + ').');
      throw new Error(msg);
    }
    var data = (await res.json().catch(function () { return null; })) || {};
    return {
      exists: true,
      id: data.id || fid,
      name: data.name || '',
      parents: Array.isArray(data.parents) ? data.parents.slice() : [],
      trashed: Boolean(data.trashed)
    };
  }

  async function renameAndMoveDriveFileSafe(driveFileId, opts) {
    var fid = String(driveFileId || '').trim();
    if (!fid) {
      return { ok: true, skippedMissing: true };
    }
    var o = opts && typeof opts === 'object' ? opts : {};
    var targetName = String(o.targetName || '').trim();
    var targetFolderId = String(o.targetFolderId || '').trim();
    var meta;
    if (typeof o.currentName === 'string' && Array.isArray(o.currentParents)) {
      meta = {
        exists: true,
        trashed: false,
        name: o.currentName,
        parents: o.currentParents.slice()
      };
    } else {
      meta = await getDriveFileMetadataSafe(fid);
    }
    if (!meta.exists || meta.trashed) {
      return { ok: true, skippedMissing: true };
    }

    var needsRename = Boolean(targetName && meta.name !== targetName);
    var hasTargetParent = Boolean(targetFolderId && meta.parents.indexOf(targetFolderId) !== -1);
    var extraParents = targetFolderId
      ? meta.parents.filter(function (p) { return p && p !== targetFolderId; })
      : [];
    var needsMove = Boolean(targetFolderId && (!hasTargetParent || extraParents.length > 0));

    if (!needsRename && !needsMove) {
      return {
        ok: true,
        alreadyOrganized: true,
        name: meta.name,
        parents: meta.parents
      };
    }

    var patchUrl =
      'https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(fid) +
      '?supportsAllDrives=true&fields=id,name,parents';
    if (targetFolderId && !hasTargetParent) {
      patchUrl += '&addParents=' + encodeURIComponent(targetFolderId);
    }
    if (targetFolderId && extraParents.length > 0) {
      patchUrl += '&removeParents=' + encodeURIComponent(extraParents.join(','));
    }

    var bodyObj = {};
    if (targetName) bodyObj.name = targetName;
    if (o.appProperties && typeof o.appProperties === 'object') {
      bodyObj.appProperties = o.appProperties;
    }

    var res = await driveApiRequestWithRetry(
      patchUrl,
      function (token) {
        return {
          method: 'PATCH',
          mode: 'cors',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(bodyObj)
        };
      },
      25000
    );
    if (res.status === 404) {
      return { ok: true, skippedMissing: true };
    }
    if (!res.ok) {
      var errJson = await res.json().catch(function () { return null; });
      var msg = (errJson && errJson.error && errJson.error.message) || ('Drive rename/move failed (HTTP ' + res.status + ').');
      throw new Error(msg);
    }
    var updated = (await res.json().catch(function () { return null; })) || {};
    return {
      ok: true,
      renamed: needsRename,
      moved: needsMove,
      name: updated.name || targetName || meta.name,
      parents: Array.isArray(updated.parents) ? updated.parents : (targetFolderId ? [targetFolderId] : meta.parents)
    };
  }

  global.getGoogleDriveImageUrl = getGoogleDriveImageUrl;
  global.PB_DRIVE = Object.freeze({
    DIRECT_BLOB_PREFIX: DIRECT_BLOB_PREFIX,
    extractGoogleDriveFileId: extractGoogleDriveFileId,
    getGoogleDriveImageUrl: getGoogleDriveImageUrl,
    getGoogleDriveThumbnailUrl: getGoogleDriveThumbnailUrl,
    getGoogleDrivePreviewUrl: getGoogleDrivePreviewUrl,
    compressImageWithCanvas: compressImageWithCanvas,
    registerPendingBlob: registerPendingBlob,
    peekPendingBlob: peekPendingBlob,
    consumePendingBlob: consumePendingBlob,
    fetchDriveOAuthToken: fetchDriveOAuthToken,
    clearTokenCache: clearTokenCache,
    ensureDriveSubfolderPath: ensureDriveSubfolderPath,
    findDriveSubfolderPathReadOnly: findDriveSubfolderPathReadOnly,
    getDriveFileMetadataSafe: getDriveFileMetadataSafe,
    renameAndMoveDriveFileSafe: renameAndMoveDriveFileSafe,
    getRootFolderId: function () {
      return String(getCfg().GOOGLE_DRIVE_FOLDER_ID || '').trim();
    },
    uploadFileDirectToDrive: uploadFileDirectToDrive,
    uploadPaymentSlipProxied: uploadPaymentSlipProxied,
    downloadDriveFileBlobAuthorized: downloadDriveFileBlobAuthorized,
    isConfigured: function () {
      var c = getCfg();
      return (
        isConfiguredValue(c.SUPABASE_URL) &&
        isConfiguredValue(c.SUPABASE_ANON_KEY) &&
        isConfiguredValue(c.GOOGLE_DRIVE_FOLDER_ID)
      );
    }
  });
})(window);
