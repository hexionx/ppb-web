/**
 * admin-media-croppers.js
 * On-demand lazy bundle for Admin media cropping modals and widgets:
 *   - PBImageCropperModal (generic aspect-ratio canvas cropper for staged Admin image uploads)
 *   - PBCourseBannerCropper (1600x400 4:1 interactive course cover banner cropper)
 *
 * Loaded via window.PBModuleLoader.ensureAdminMediaCroppers().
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
   * CLIENT-SIDE IMAGE CROPPER MODAL (PBImageCropperModal)
   * Zero-dependency HTML5 Canvas + Pointer Events (Desktop mouse + iPad touch/Pencil)
   * ====================================================================== */
  var PBImageCropperModal = (function () {
    var bound = false;
    var active = null;
    var dragging = false;
    var dragStartX = 0;
    var dragStartY = 0;
    var dragOriginOffsetX = 0;
    var dragOriginOffsetY = 0;
    var activePointerId = null;

    function getEls() {
      return {
        modal: document.getElementById('modal-pb-image-cropper'),
        title: document.getElementById('pb-cropper-title'),
        subtitle: document.getElementById('pb-cropper-subtitle'),
        badge: document.getElementById('pb-cropper-frame-badge'),
        ratioBar: document.getElementById('pb-cropper-ratio-bar'),
        stageWrap: document.getElementById('pb-cropper-stage-wrap'),
        canvas: document.getElementById('canvas-pb-image-cropper'),
        zoomSlider: document.getElementById('input-pb-cropper-zoom'),
        zoomVal: document.getElementById('pb-cropper-zoom-val'),
        zoomOut: document.getElementById('btn-pb-cropper-zoom-out'),
        zoomIn: document.getElementById('btn-pb-cropper-zoom-in'),
        dimsBadge: document.getElementById('pb-cropper-dims-badge'),
        resetBtn: document.getElementById('btn-pb-cropper-reset'),
        cancelBtn: document.getElementById('btn-pb-cropper-cancel'),
        applyBtn: document.getElementById('btn-pb-cropper-apply')
      };
    }

    function computeOutputSize(aspectRatio, cfg) {
      var r = Math.max(0.25, Math.min(4, Number(aspectRatio) || 1));
      var baseW = Number(cfg && cfg.targetWidth) || 1200;
      var outW = Math.round(baseW);
      var outH = Math.max(64, Math.round(outW / r));
      if (outH > 1400) {
        outH = 1400;
        outW = Math.max(64, Math.round(outH * r));
      }
      return { width: outW, height: outH };
    }

    function resizeCanvasToAspect() {
      if (!active) return;
      var els = getEls();
      if (!els.canvas || !els.stageWrap) return;
      var r = Math.max(0.25, Math.min(4, Number(active.aspectRatio) || 1));
      var wrapRect = els.stageWrap.getBoundingClientRect();
      var maxW = Math.max(220, Math.min(620, (wrapRect.width || 560) - 24));
      var maxH = Math.max(180, Math.min(380, Math.floor(window.innerHeight * 0.44)));
      var cssW = maxW;
      var cssH = cssW / r;
      if (cssH > maxH) {
        cssH = maxH;
        cssW = cssH * r;
      }
      cssW = Math.max(160, Math.round(cssW));
      cssH = Math.max(120, Math.round(cssH));
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      active.cssW = cssW;
      active.cssH = cssH;
      els.canvas.style.width = cssW + 'px';
      els.canvas.style.height = cssH + 'px';
      els.canvas.width = Math.round(cssW * dpr);
      els.canvas.height = Math.round(cssH * dpr);
      active.dpr = dpr;
    }

    function computeDrawMetrics() {
      if (!active || !active.img) return null;
      var nw = active.img.naturalWidth || 1;
      var nh = active.img.naturalHeight || 1;
      var cw = active.cssW || 400;
      var ch = active.cssH || 300;
      var baseScale = Math.max(cw / nw, ch / nh);
      var scale = baseScale * (active.zoom || 1);
      var drawW = nw * scale;
      var drawH = nh * scale;
      var maxOffX = Math.max(0, (drawW - cw) / 2);
      var maxOffY = Math.max(0, (drawH - ch) / 2);
      active.offsetX = Math.max(-maxOffX, Math.min(maxOffX, active.offsetX || 0));
      active.offsetY = Math.max(-maxOffY, Math.min(maxOffY, active.offsetY || 0));
      return {
        nw: nw,
        nh: nh,
        cw: cw,
        ch: ch,
        scale: scale,
        drawW: drawW,
        drawH: drawH,
        drawX: (cw - drawW) / 2 + active.offsetX,
        drawY: (ch - drawH) / 2 + active.offsetY
      };
    }

    function paint() {
      if (!active || !active.img) return;
      var els = getEls();
      if (!els.canvas) return;
      var ctx = els.canvas.getContext('2d');
      if (!ctx) return;
      var m = computeDrawMetrics();
      if (!m) return;
      var dpr = active.dpr || 1;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, m.cw, m.ch);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, m.cw, m.ch);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(active.img, m.drawX, m.drawY, m.drawW, m.drawH);

      // Subtle rule-of-thirds guides
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(m.cw / 3, 0);
      ctx.lineTo(m.cw / 3, m.ch);
      ctx.moveTo((m.cw * 2) / 3, 0);
      ctx.lineTo((m.cw * 2) / 3, m.ch);
      ctx.moveTo(0, m.ch / 3);
      ctx.lineTo(m.cw, m.ch / 3);
      ctx.moveTo(0, (m.ch * 2) / 3);
      ctx.lineTo(m.cw, (m.ch * 2) / 3);
      ctx.stroke();

      // Crisp outer frame border
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, m.cw - 2, m.ch - 2);
      ctx.restore();

      var outSz = computeOutputSize(active.aspectRatio, active.cfg);
      if (els.dimsBadge) {
        els.dimsBadge.textContent =
          'Source: ' + m.nw + ' \u00D7 ' + m.nh + ' px \u2192 Output: ' + outSz.width + ' \u00D7 ' + outSz.height + ' px';
      }
      if (els.zoomSlider) {
        els.zoomSlider.value = String(Math.round((active.zoom || 1) * 100));
      }
      if (els.zoomVal) {
        els.zoomVal.textContent = String(Math.round((active.zoom || 1) * 100)) + '%';
      }
    }

    function setZoomPct(pct) {
      if (!active) return;
      var clamped = Math.max(100, Math.min(300, Math.round(Number(pct) || 100)));
      active.zoom = clamped / 100;
      paint();
    }

    function resetView() {
      if (!active) return;
      active.zoom = 1;
      active.offsetX = 0;
      active.offsetY = 0;
      paint();
    }

    function renderRatioBar() {
      var els = getEls();
      if (!els.ratioBar || !active) return;
      while (els.ratioBar.firstChild) els.ratioBar.removeChild(els.ratioBar.firstChild);
      var presets = active.cfg && Array.isArray(active.cfg.presets) ? active.cfg.presets : [];
      if (!active.cfg || !active.cfg.allowRatioToggle || presets.length === 0) {
        els.ratioBar.classList.add('hidden');
        return;
      }
      els.ratioBar.classList.remove('hidden');
      for (var i = 0; i < presets.length; i++) {
        (function (preset, idx) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'pb-cropper-ratio-pill' + (active.activePresetIdx === idx ? ' is-active' : '');
          btn.textContent = preset.label;
          btn.addEventListener('click', function () {
            if (!active) return;
            active.activePresetIdx = idx;
            active.aspectRatio = preset.ratio;
            active.offsetX = 0;
            active.offsetY = 0;
            active.zoom = 1;
            resizeCanvasToAspect();
            renderRatioBar();
            paint();
          });
          els.ratioBar.appendChild(btn);
        })(presets[i], i);
      }
    }

    function close() {
      if (active && active.tempUrl) {
        try { URL.revokeObjectURL(active.tempUrl); } catch (_cRevErr) {}
      }
      active = null;
      dragging = false;
      activePointerId = null;
      var els = getEls();
      if (els.canvas) els.canvas.classList.remove('is-dragging');
      var b = bridge();
      if (typeof b.closeModalDialog === 'function') {
        b.closeModalDialog('modal-pb-image-cropper');
      } else if (els.modal) {
        els.modal.classList.add('hidden');
      }
    }

    function applyCrop() {
      if (!active || !active.img) return;
      var els = getEls();
      var m = computeDrawMetrics();
      if (!m) return;
      var outSz = computeOutputSize(active.aspectRatio, active.cfg);
      var srcX = Math.max(0, (-m.drawX) / m.scale);
      var srcY = Math.max(0, (-m.drawY) / m.scale);
      var srcW = Math.min(m.nw - srcX, m.cw / m.scale);
      var srcH = Math.min(m.nh - srcY, m.ch / m.scale);

      var off = document.createElement('canvas');
      off.width = outSz.width;
      off.height = outSz.height;
      var octx = off.getContext('2d');
      if (!octx) return;
      var origMime = String((active.file && active.file.type) || 'image/jpeg').toLowerCase();
      var outMime = origMime === 'image/png' ? 'image/png' : (origMime === 'image/webp' ? 'image/webp' : 'image/jpeg');
      if (outMime === 'image/jpeg') {
        octx.fillStyle = '#ffffff';
        octx.fillRect(0, 0, off.width, off.height);
      }
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(active.img, srcX, srcY, srcW, srcH, 0, 0, off.width, off.height);

      var origName = String((active.file && active.file.name) || 'cropped.jpg');
      var ext = outMime === 'image/png' ? '.png' : (outMime === 'image/webp' ? '.webp' : '.jpg');
      var cleanBase = origName.replace(/\.[^.]+$/, '');
      var outName = cleanBase + (cleanBase.indexOf('_cropped') === -1 ? '_cropped' : '') + ext;
      var onApplyCb = active.onApply;

      if (els.applyBtn) {
        els.applyBtn.disabled = true;
        els.applyBtn.textContent = 'Applying...';
      }
      off.toBlob(
        function (blob) {
          if (els.applyBtn) {
            els.applyBtn.disabled = false;
            els.applyBtn.textContent = 'Apply Crop';
          }
          if (!blob) {
            toast('danger', 'Crop Failed', 'Could not export cropped image blob.');
            return;
          }
          var croppedFile;
          try {
            croppedFile = new File([blob], outName, { type: outMime, lastModified: Date.now() });
          } catch (_fileCtorErr) {
            blob.name = outName;
            croppedFile = blob;
          }
          close();
          if (typeof onApplyCb === 'function') {
            onApplyCb(croppedFile);
          }
          toast('success', 'Crop Applied Locally', 'Preview updated (' + outSz.width + ' \u00D7 ' + outSz.height + ' px). Click Upload to save to Drive.');
        },
        outMime,
        0.92
      );
    }

    function bindOnce() {
      if (bound) return;
      bound = true;
      var els = getEls();
      if (els.cancelBtn) els.cancelBtn.addEventListener('click', close);
      if (els.resetBtn) els.resetBtn.addEventListener('click', resetView);
      if (els.applyBtn) els.applyBtn.addEventListener('click', applyCrop);
      if (els.zoomSlider) {
        els.zoomSlider.addEventListener('input', function () {
          setZoomPct(els.zoomSlider.value);
        });
      }
      if (els.zoomOut) {
        els.zoomOut.addEventListener('click', function () {
          if (active) setZoomPct(Math.round(active.zoom * 100) - 15);
        });
      }
      if (els.zoomIn) {
        els.zoomIn.addEventListener('click', function () {
          if (active) setZoomPct(Math.round(active.zoom * 100) + 15);
        });
      }
      if (els.modal) {
        els.modal.addEventListener('click', function (ev) {
          if (ev && ev.target === els.modal) close();
        });
      }
      if (els.canvas) {
        els.canvas.addEventListener('pointerdown', function (ev) {
          if (!active) return;
          dragging = true;
          activePointerId = ev.pointerId;
          dragStartX = ev.clientX;
          dragStartY = ev.clientY;
          dragOriginOffsetX = active.offsetX || 0;
          dragOriginOffsetY = active.offsetY || 0;
          els.canvas.classList.add('is-dragging');
          try { els.canvas.setPointerCapture(ev.pointerId); } catch (_pcErr) {}
        });
        els.canvas.addEventListener('pointermove', function (ev) {
          if (!dragging || !active || (activePointerId !== null && ev.pointerId !== activePointerId)) return;
          active.offsetX = dragOriginOffsetX + (ev.clientX - dragStartX);
          active.offsetY = dragOriginOffsetY + (ev.clientY - dragStartY);
          paint();
        });
        var endDrag = function () {
          if (!dragging) return;
          dragging = false;
          els.canvas.classList.remove('is-dragging');
          if (activePointerId !== null) {
            try { els.canvas.releasePointerCapture(activePointerId); } catch (_prErr) {}
            activePointerId = null;
          }
        };
        els.canvas.addEventListener('pointerup', endDrag);
        els.canvas.addEventListener('pointercancel', endDrag);
        els.canvas.addEventListener('wheel', function (ev) {
          if (!active) return;
          ev.preventDefault();
          var delta = ev.deltaY < 0 ? 10 : -10;
          setZoomPct(Math.round(active.zoom * 100) + delta);
        }, { passive: false });
      }
      window.addEventListener('resize', function () {
        if (!active) return;
        resizeCanvasToAspect();
        paint();
      });
    }

    function open(fileObj, cropCfg, onApply) {
      if (!fileObj) return;
      var mime = String(fileObj.type || '').toLowerCase();
      if (mime === 'image/gif' || /\.gif$/i.test(fileObj.name || '')) {
        toast('info', 'Animated GIF', 'Animated GIFs are uploaded directly to preserve animation.');
        return;
      }
      bindOnce();
      var els = getEls();
      if (!els.modal || !els.canvas) return;
      if (active && active.tempUrl) {
        try { URL.revokeObjectURL(active.tempUrl); } catch (_oldErr) {}
      }
      var cfg = cropCfg && typeof cropCfg === 'object' ? cropCfg : {};
      var aspectRatio = Number(cfg.aspectRatio) || (16 / 9);
      var tempUrl = URL.createObjectURL(fileObj);
      var img = new Image();
      img.onload = function () {
        active = {
          file: fileObj,
          cfg: cfg,
          img: img,
          tempUrl: tempUrl,
          aspectRatio: aspectRatio,
          activePresetIdx: 0,
          zoom: 1,
          offsetX: 0,
          offsetY: 0,
          cssW: 400,
          cssH: 300,
          dpr: 1,
          onApply: onApply
        };
        if (els.badge) els.badge.textContent = cfg.label || 'Frame Cropper';
        if (els.title) els.title.textContent = 'Crop & Fit Image';
        if (els.subtitle) {
          els.subtitle.textContent =
            (cfg.label ? cfg.label + ' \u2022 ' : '') +
            'Drag to reposition or use Zoom (100%\u2013300%). Applying crop updates local preview only.';
        }
        var b = bridge();
        if (typeof b.preserveReturnModal === 'function') {
          b.preserveReturnModal('modal-pb-image-cropper');
        }
        if (typeof b.openModalDialog === 'function') {
          b.openModalDialog('modal-pb-image-cropper', 'btn-pb-cropper-apply');
        } else if (els.modal) {
          els.modal.classList.remove('hidden');
        }
        requestAnimationFrame(function () {
          resizeCanvasToAspect();
          renderRatioBar();
          paint();
        });
      };
      img.onerror = function () {
        try { URL.revokeObjectURL(tempUrl); } catch (_errUrl) {}
        toast('danger', 'Cannot Crop Image', 'Could not decode selected image file.');
      };
      img.src = tempUrl;
    }

    return Object.freeze({
      open: open,
      close: close
    });
  })();

  /* ======================================================================
   * COURSE BANNER 4:1 CROPPER (PBCourseBannerCropper)
   * Interactive 1600x400 cover banner composer for Course Manager
   * ====================================================================== */
  var PBCourseBannerCropper = (function () {
    var OUTPUT_W = 1600;
    var OUTPUT_H = 400;
    var active = false;
    var natW = 0;
    var natH = 0;
    var zoom = 1;
    var offsetX = 0;
    var offsetY = 0;
    var baseScale = 1;
    var sourceFilename = 'course_banner.jpg';
    var ownedObjectUrl = '';
    var dragging = false;
    var dragStartClientX = 0;
    var dragStartClientY = 0;
    var dragStartOffsetX = 0;
    var dragStartOffsetY = 0;
    var bound = false;

    function getEls() {
      return {
        panel: document.getElementById('course-cover-cropper-panel'),
        stage: document.getElementById('course-cover-cropper-stage'),
        img: document.getElementById('course-cover-cropper-img'),
        zoomInp: document.getElementById('input-course-cropper-zoom'),
        zoomVal: document.getElementById('course-cropper-zoom-value'),
        meta: document.getElementById('course-cover-cropper-source-meta')
      };
    }

    function getTotalScale() {
      return baseScale * zoom;
    }

    function clampOffsets() {
      if (!natW || !natH) return;
      var totalScale = getTotalScale();
      var drawnW = natW * totalScale;
      var drawnH = natH * totalScale;
      var minX = OUTPUT_W - drawnW;
      var minY = OUTPUT_H - drawnH;
      if (offsetX > 0) offsetX = 0;
      if (offsetX < minX) offsetX = minX;
      if (offsetY > 0) offsetY = 0;
      if (offsetY < minY) offsetY = minY;
    }

    function renderStage() {
      var els = getEls();
      if (!active || !els.img || !els.stage || !natW || !natH) return;
      var stageW = els.stage.clientWidth || 640;
      var displayRatio = stageW / OUTPUT_W;
      var totalScale = getTotalScale();
      var cssW = natW * totalScale * displayRatio;
      var cssH = natH * totalScale * displayRatio;
      var cssX = offsetX * displayRatio;
      var cssY = offsetY * displayRatio;
      els.img.style.width = cssW.toFixed(2) + 'px';
      els.img.style.height = cssH.toFixed(2) + 'px';
      els.img.style.transform =
        'translate3d(' + cssX.toFixed(2) + 'px, ' + cssY.toFixed(2) + 'px, 0)';
      if (els.zoomInp) {
        els.zoomInp.value = String(zoom.toFixed(2));
      }
      if (els.zoomVal) {
        els.zoomVal.textContent = zoom.toFixed(2) + '\u00D7';
      }
    }

    function centerAndReset() {
      if (!natW || !natH) return;
      baseScale = Math.max(OUTPUT_W / natW, OUTPUT_H / natH);
      zoom = 1;
      offsetX = (OUTPUT_W - natW * baseScale) / 2;
      offsetY = (OUTPUT_H - natH * baseScale) / 2;
      clampOffsets();
      renderStage();
    }

    function setZoom(nextZoomVal) {
      if (!active || !natW || !natH) return;
      var clampedZoom = Math.max(1, Math.min(3.5, Number(nextZoomVal) || 1));
      var oldScale = getTotalScale();
      var centerImgX = (OUTPUT_W / 2 - offsetX) / oldScale;
      var centerImgY = (OUTPUT_H / 2 - offsetY) / oldScale;
      zoom = clampedZoom;
      var newScale = getTotalScale();
      offsetX = OUTPUT_W / 2 - centerImgX * newScale;
      offsetY = OUTPUT_H / 2 - centerImgY * newScale;
      clampOffsets();
      renderStage();
    }

    function revokeOwnedUrl() {
      if (ownedObjectUrl) {
        try {
          URL.revokeObjectURL(ownedObjectUrl);
        } catch (_e) {}
        ownedObjectUrl = '';
      }
    }

    function close(clearFileInput) {
      var els = getEls();
      active = false;
      natW = 0;
      natH = 0;
      dragging = false;
      revokeOwnedUrl();
      if (els.img) {
        els.img.classList.add('hidden');
        els.img.removeAttribute('src');
      }
      if (els.panel) {
        els.panel.classList.add('hidden');
      }
      if (clearFileInput) {
        var inp = document.getElementById('input-course-editor-cover-file');
        if (inp) {
          try {
            inp.value = '';
          } catch (_e) {}
        }
      }
    }

    function bindEvents() {
      if (bound) return;
      bound = true;
      var els = getEls();
      if (els.stage) {
        els.stage.addEventListener('pointerdown', function (evt) {
          if (!active) return;
          dragging = true;
          dragStartClientX = evt.clientX;
          dragStartClientY = evt.clientY;
          dragStartOffsetX = offsetX;
          dragStartOffsetY = offsetY;
          els.stage.classList.add('is-dragging');
          if (els.stage.setPointerCapture) {
            try {
              els.stage.setPointerCapture(evt.pointerId);
            } catch (_e) {}
          }
          evt.preventDefault();
        });

        window.addEventListener('pointermove', function (evt) {
          if (!dragging || !active || !els.stage) return;
          var stageW = els.stage.clientWidth || 640;
          var displayRatio = stageW / OUTPUT_W;
          offsetX = dragStartOffsetX + (evt.clientX - dragStartClientX) / displayRatio;
          offsetY = dragStartOffsetY + (evt.clientY - dragStartClientY) / displayRatio;
          clampOffsets();
          renderStage();
        });

        var endDrag = function () {
          if (!dragging) return;
          dragging = false;
          if (els.stage) els.stage.classList.remove('is-dragging');
        };
        window.addEventListener('pointerup', endDrag);
        window.addEventListener('pointercancel', endDrag);
      }

      if (els.zoomInp) {
        els.zoomInp.addEventListener('input', function () {
          setZoom(els.zoomInp.value);
        });
      }
      var btnZoomIn = document.getElementById('btn-course-cropper-zoom-in');
      if (btnZoomIn) {
        btnZoomIn.addEventListener('click', function () {
          setZoom(zoom + 0.15);
        });
      }
      var btnZoomOut = document.getElementById('btn-course-cropper-zoom-out');
      if (btnZoomOut) {
        btnZoomOut.addEventListener('click', function () {
          setZoom(zoom - 0.15);
        });
      }
      var btnReset = document.getElementById('btn-course-cropper-reset');
      if (btnReset) {
        btnReset.addEventListener('click', function () {
          centerAndReset();
        });
      }
      var btnClose = document.getElementById('btn-course-cropper-close');
      if (btnClose) {
        btnClose.addEventListener('click', function () {
          close(false);
        });
      }
      window.addEventListener('resize', function () {
        if (active) renderStage();
      });
    }

    function openWithImageUrl(urlStr, filenameStr, isOwnedLocalUrl) {
      bindEvents();
      var els = getEls();
      if (!els.panel || !els.img || !urlStr) return Promise.reject(new Error('Missing image source.'));
      revokeOwnedUrl();
      if (isOwnedLocalUrl) {
        ownedObjectUrl = urlStr;
      }
      sourceFilename = String(filenameStr || 'course_banner.jpg');
      return new Promise(function (resolve, reject) {
        els.img.onload = function () {
          natW = els.img.naturalWidth || 0;
          natH = els.img.naturalHeight || 0;
          if (!natW || !natH) {
            reject(new Error('Image dimensions could not be read.'));
            return;
          }
          active = true;
          els.img.classList.remove('hidden');
          els.panel.classList.remove('hidden');
          if (els.meta) {
            els.meta.textContent =
              'Source: ' +
              String(natW) +
              ' \u00D7 ' +
              String(natH) +
              ' px \u2022 Drag to compose 1600 \u00D7 400 (4:1)';
          }
          requestAnimationFrame(function () {
            centerAndReset();
            resolve();
          });
        };
        els.img.onerror = function () {
          reject({ code: 'ERR_FILE_INVALID', message: 'Selected image could not be decoded for cropping.' });
        };
        els.img.src = urlStr;
      });
    }

    function loadFromFile(fileObj) {
      if (!fileObj) return Promise.reject({ code: 'ERR_FILE_INVALID', message: 'Please choose an image file first.' });
      var blobUrl = URL.createObjectURL(fileObj);
      return openWithImageUrl(blobUrl, fileObj.name || 'course_banner.jpg', true);
    }

    function exportCroppedData() {
      var els = getEls();
      return new Promise(function (resolve, reject) {
        if (!active || !els.img || !natW || !natH) {
          reject({ code: 'ERR_FILE_INVALID', message: 'Cropper has no active image loaded.' });
          return;
        }
        try {
          var canvas = document.createElement('canvas');
          canvas.width = OUTPUT_W;
          canvas.height = OUTPUT_H;
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, OUTPUT_W, OUTPUT_H);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          var totalScale = getTotalScale();
          ctx.drawImage(
            els.img,
            0,
            0,
            natW,
            natH,
            offsetX,
            offsetY,
            natW * totalScale,
            natH * totalScale
          );
          var dataUrl = canvas.toDataURL('image/jpeg', 0.92);
          var commaIdx = dataUrl.indexOf(',');
          var b64 = commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : '';
          var baseName = sourceFilename.replace(/\.[^.]+$/, '') || 'course_banner';
          baseName = baseName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
          resolve({
            originalFilename: baseName + '_1600x400.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: Math.floor((b64.length * 3) / 4),
            dataBase64: b64
          });
        } catch (err) {
          reject({
            code: 'ERR_CROP_FAILED',
            message: 'Failed to export 1600\u00D7400 cropped banner: ' + (err && err.message ? err.message : '')
          });
        }
      });
    }

    bindEvents();

    return Object.freeze({
      isActive: function () {
        return active;
      },
      loadFromFile: loadFromFile,
      openWithImageUrl: openWithImageUrl,
      exportCroppedData: exportCroppedData,
      renderStage: renderStage,
      centerAndReset: centerAndReset,
      setZoom: setZoom,
      close: close
    });
  })();

  var bundle = Object.freeze({
    PBImageCropperModal: PBImageCropperModal,
    PBCourseBannerCropper: PBCourseBannerCropper
  });
  global.PBAdminMediaCroppers = bundle;
  global.PBAdminLazyModules = global.PBAdminLazyModules || {};
  global.PBAdminLazyModules.PBImageCropperModal = PBImageCropperModal;
  global.PBAdminLazyModules.PBCourseBannerCropper = PBCourseBannerCropper;
  if (!global.PBImageCropperModal) {
    global.PBImageCropperModal = PBImageCropperModal;
  }
  if (!global.PBCourseBannerCropper) {
    global.PBCourseBannerCropper = PBCourseBannerCropper;
  }
})(typeof window !== 'undefined' ? window : this);
