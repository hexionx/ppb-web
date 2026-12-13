/**
 * pb_notifications.js — Adaptive 3-Tier Notification System for Pattanabhumi Biology LMS (ppb-web)
 * Exposes window.PBNotify:
 *   - PBNotify.toast(optsOrVariant, optTitle, optMessage)
 *   - PBNotify.promise(promiseOrFn, { loading, loadingDesc, success, error })
 *   - PBNotify.showTopBanner(containerElOrId, { id, variant, badge, text, ctaLabel, onCta })
 *   - PBNotify.renderInlineBanner(containerElOrId, { type, title, desc, ctaLabel, onCta, dismissible, clearFirst })
 *   - PBNotify.dismiss(id), PBNotify.clearAllToasts(), PBNotify.getActiveCount()
 */
(function (global) {
  'use strict';

  var META = {
    success: {
      bar: '#10b981', iconBg: '#d1fae5', iconColor: '#047857', ctaBg: '#059669', ctaColor: '#ffffff',
      icon: '<svg class="pb-check-draw" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
    },
    loading: {
      bar: '#0d9488', iconBg: '#ccfbf1', iconColor: '#0f766e', ctaBg: '#0d9488', ctaColor: '#ffffff',
      icon: '<svg class="pb-spin" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>'
    },
    info: {
      bar: '#0284c7', iconBg: '#e0f2fe', iconColor: '#0369a1', ctaBg: '#ffffff', ctaColor: '#075985',
      icon: '<svg class="pb-bell-anim" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>'
    },
    warning: {
      bar: '#f59e0b', iconBg: '#fef3c7', iconColor: '#b45309', ctaBg: '#d97706', ctaColor: '#ffffff',
      icon: '<svg class="pb-warn-anim" aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>'
    },
    error: {
      bar: '#e11d48', iconBg: '#ffe4e6', iconColor: '#be123c', ctaBg: '#e11d48', ctaColor: '#ffffff',
      icon: '<svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>'
    }
  };

  var CLOSE_SVG = '<svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  var toasts = [];
  var isExpanded = false;
  var stackEl = null;
  var resizeBound = false;

  function isMobile() {
    return (global.innerWidth || 1024) < 640;
  }

  function resolveElement(elOrId) {
    if (!elOrId) return null;
    if (typeof elOrId === 'string') return document.getElementById(elOrId);
    return elOrId.nodeType === 1 ? elOrId : null;
  }

  function normalizeType(rawType) {
    var t = String(rawType || 'info').trim().toLowerCase();
    if (t === 'danger' || t === 'err' || t === 'fatal') return 'error';
    if (t === 'warn') return 'warning';
    if (t === 'ok') return 'success';
    return META[t] ? t : 'info';
  }

  function ensureStack() {
    if (!document.body) return null;
    if (stackEl && document.body.contains(stackEl)) return stackEl;
    stackEl = document.getElementById('pbToastStack');
    if (!stackEl) {
      stackEl = document.createElement('div');
      stackEl.id = 'pbToastStack';
      stackEl.setAttribute('aria-live', 'polite');
      stackEl.setAttribute('aria-atomic', 'false');
      stackEl.setAttribute('role', 'region');
      stackEl.setAttribute('aria-label', 'Notifications');
      document.body.appendChild(stackEl);
    }
    if (!stackEl.getAttribute('data-pb-bound')) {
      stackEl.setAttribute('data-pb-bound', '1');
      stackEl.addEventListener('mouseenter', function () {
        if (isMobile()) return;
        isExpanded = true;
        pauseAll();
        layout();
      });
      stackEl.addEventListener('mouseleave', function () {
        if (isMobile()) return;
        isExpanded = false;
        resumeAll();
        layout();
      });
      stackEl.addEventListener('focusin', function () {
        if (isMobile()) return;
        isExpanded = true;
        pauseAll();
        layout();
      });
      stackEl.addEventListener('focusout', function (e) {
        if (isMobile()) return;
        if (stackEl && e.relatedTarget && stackEl.contains(e.relatedTarget)) return;
        isExpanded = false;
        resumeAll();
        layout();
      });
      stackEl.addEventListener('click', function (e) {
        if (!isMobile() || (e.target && e.target.closest && e.target.closest('button'))) return;
        if (toasts.length > 1) {
          isExpanded = !isExpanded;
          if (isExpanded) pauseAll(); else resumeAll();
          layout();
        }
      });
    }
    if (!resizeBound) {
      resizeBound = true;
      global.addEventListener('resize', layout);
    }
    return stackEl;
  }

  function layout() {
    var mobile = isMobile();
    var dir = mobile ? 1 : -1;
    var maxVisible = mobile ? 3 : 4;
    var offset = 0;
    toasts.forEach(function (t, idx) {
      if (!t.el) return;
      if (idx >= maxVisible) {
        t.el.style.opacity = '0';
        t.el.style.pointerEvents = 'none';
        return;
      }
      t.el.style.pointerEvents = 'auto';
      t.el.style.zIndex = String(60 - idx);
      if (isExpanded) {
        t.el.style.opacity = '1';
        t.el.style.transform = 'translateY(' + (dir * offset) + 'px) scale(1)';
        offset += (t.el.offsetHeight || 68) + 10;
      } else {
        var scale = 1 - idx * 0.055;
        var shift = idx * (mobile ? 11 : 13);
        t.el.style.opacity = String(Math.max(0.25, 1 - idx * 0.18));
        t.el.style.transform = 'translateY(' + (dir * shift) + 'px) scale(' + scale + ')';
      }
    });
  }

  function pauseAll() {
    if (stackEl) stackEl.classList.add('is-paused');
    toasts.forEach(function (t) {
      if (t.timer) {
        clearTimeout(t.timer);
        t.timer = null;
        t.remaining = Math.max(900, t.remaining - (Date.now() - t.startedAt));
      }
    });
  }

  function resumeAll() {
    if (stackEl) stackEl.classList.remove('is-paused');
    toasts.forEach(function (t) {
      if (t.remaining > 0 && !t.timer) {
        t.startedAt = Date.now();
        t.timer = setTimeout(function () { dismissToast(t.id); }, t.remaining);
      }
    });
  }

  function dismissToast(idOrRec, swipeDir) {
    var targetId = typeof idOrRec === 'object' && idOrRec ? idOrRec.id : idOrRec;
    var dir = typeof swipeDir === 'number' ? swipeDir : 1;
    var idx = -1;
    for (var i = 0; i < toasts.length; i++) {
      if (toasts[i].id === targetId) { idx = i; break; }
    }
    if (idx === -1) return;
    var t = toasts.splice(idx, 1)[0];
    if (t.timer) clearTimeout(t.timer);
    if (t.el) {
      t.el.style.opacity = '0';
      t.el.style.pointerEvents = 'none';
      t.el.style.transform = isMobile()
        ? 'translate(' + (dir * 40) + 'px, -14px) scale(0.94)'
        : 'translateX(' + (dir * 28) + 'px) scale(0.95)';
      setTimeout(function () {
        if (t.el && t.el.parentNode) t.el.parentNode.removeChild(t.el);
      }, 240);
    }
    if (toasts.length === 0) {
      isExpanded = false;
      if (stackEl) stackEl.classList.remove('is-paused');
    }
    layout();
  }

  function bindSwipe(el, id) {
    var sx = 0, sy = 0, active = false;
    el.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      sx = e.clientX; sy = e.clientY; active = true;
    });
    el.addEventListener('pointermove', function (e) {
      if (!active) return;
      var dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) > 48) { active = false; dismissToast(id, dx > 0 ? 1 : -1); }
      else if (isMobile() && dy < -32) { active = false; dismissToast(id, 0); }
    });
    el.addEventListener('pointerup', function () { active = false; });
    el.addEventListener('pointercancel', function () { active = false; });
  }

  function escapeHtml(s) {
    if (global.PBUtils && typeof global.PBUtils.escapeHtml === 'function') {
      return global.PBUtils.escapeHtml(s);
    }
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  function normalizeToastArgs(optsOrVariant, optTitle, optMessage) {
    if (typeof optsOrVariant === 'string' && (optTitle !== undefined || optMessage !== undefined)) {
      return {
        type: normalizeType(optsOrVariant),
        title: String(optTitle || ''),
        desc: String(optMessage || '')
      };
    }
    if (typeof optsOrVariant === 'string') {
      return {
        type: 'info',
        title: optsOrVariant,
        desc: ''
      };
    }
    var raw = optsOrVariant || {};
    return {
      type: normalizeType(raw.type || raw.variant || 'info'),
      title: String(raw.title || ''),
      desc: String(raw.desc != null ? raw.desc : (raw.message || '')),
      actionLabel: raw.actionLabel ? String(raw.actionLabel) : '',
      onAction: typeof raw.onAction === 'function' ? raw.onAction : null,
      duration: typeof raw.duration === 'number'
        ? raw.duration
        : (typeof raw.durationMs === 'number' ? raw.durationMs : undefined)
    };
  }

  function toast(optsOrVariant, optTitle, optMessage) {
    var o = normalizeToastArgs(optsOrVariant, optTitle, optMessage);
    var type = o.type;
    var defaultDur = (type === 'error' || type === 'loading') ? 0 : 4800;
    var duration = typeof o.duration === 'number' ? o.duration : defaultDur;
    var m = META[type] || META.info;
    var host = ensureStack();
    if (!host) return null;

    var dedupKey = type + '|' + o.title.trim().toLowerCase() + '|' + o.desc.trim().toLowerCase();
    if (type !== 'loading' && !o.actionLabel) {
      for (var d = 0; d < toasts.length; d++) {
        var ex = toasts[d];
        if (ex && ex.dedupKey === dedupKey && ex.el && document.body.contains(ex.el)) {
          if (ex.timer) { clearTimeout(ex.timer); ex.timer = null; }
          ex.remaining = duration;
          ex.startedAt = Date.now();
          var oldBar = ex.el.querySelector('.pb-toast-bar');
          if (oldBar && duration > 0) {
            var freshBar = document.createElement('span');
            freshBar.className = 'pb-toast-bar';
            freshBar.style.background = m.bar;
            freshBar.style.setProperty('--toast-dur', duration + 'ms');
            oldBar.parentNode.replaceChild(freshBar, oldBar);
          }
          if (duration > 0 && !isExpanded) {
            ex.timer = setTimeout(function () { dismissToast(ex.id); }, duration);
          }
          return ex;
        }
      }
    }

    while (toasts.length >= 6) {
      dismissToast(toasts[toasts.length - 1].id);
    }

    var id = 'pbt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    var el = document.createElement('div');
    el.className = 'pb-toast pb-toast-enter pb-toast--' + type;
    el.setAttribute('role', type === 'error' || type === 'warning' ? 'alert' : 'status');
    el.innerHTML =
      '<div class="pb-toast-icon" style="background:' + m.iconBg + ';color:' + m.iconColor + ';">' + m.icon + '</div>' +
      '<div class="pb-toast-content">' +
        '<div class="pb-toast-title">' + escapeHtml(o.title) + '</div>' +
        (o.desc ? '<div class="pb-toast-desc">' + escapeHtml(o.desc) + '</div>' : '') +
      '</div>' +
      '<div class="pb-toast-right">' +
        (o.actionLabel ? '<button type="button" class="pb-toast-action">' + escapeHtml(o.actionLabel) + '</button>' : '') +
        '<button type="button" class="pb-toast-close" aria-label="Close notification" title="Close">' + CLOSE_SVG + '</button>' +
      '</div>' +
      (duration > 0 ? '<span class="pb-toast-bar" style="background:' + m.bar + ';--toast-dur:' + duration + 'ms;"></span>' : '');

    el.querySelector('.pb-toast-close').addEventListener('click', function () { dismissToast(id); });
    var actBtn = el.querySelector('.pb-toast-action');
    if (actBtn) {
      actBtn.addEventListener('click', function () {
        dismissToast(id);
        if (o.onAction) o.onAction();
      });
    }

    bindSwipe(el, id);
    host.appendChild(el);
    var rec = { id: id, el: el, dedupKey: dedupKey, remaining: duration, startedAt: Date.now(), timer: null };
    if (duration > 0 && !isExpanded) {
      rec.timer = setTimeout(function () { dismissToast(id); }, duration);
    }
    toasts.unshift(rec);
    if (typeof global.requestAnimationFrame === 'function') {
      global.requestAnimationFrame(layout);
    } else {
      layout();
    }
    return rec;
  }

  function promise(p, msgs) {
    var cfg = msgs || {};
    var rec = toast({
      type: 'loading',
      title: cfg.loading || 'Processing...',
      desc: cfg.loadingDesc || '',
      duration: 0
    });
    return Promise.resolve().then(function () {
      return typeof p === 'function' ? p() : p;
    }).then(function (res) {
      var m = META.success;
      if (rec && rec.el && document.body.contains(rec.el)) {
        var icon = rec.el.querySelector('.pb-toast-icon');
        if (icon) { icon.style.background = m.iconBg; icon.style.color = m.iconColor; icon.innerHTML = m.icon; }
        var ttl = rec.el.querySelector('.pb-toast-title');
        if (ttl) {
          ttl.textContent = typeof cfg.success === 'function' ? cfg.success(res) : (cfg.success || 'Completed');
        }
        var dsc = rec.el.querySelector('.pb-toast-desc');
        if (cfg.successDesc !== undefined) {
          if (dsc) dsc.textContent = cfg.successDesc || '';
          else if (cfg.successDesc) {
            var nd = document.createElement('div');
            nd.className = 'pb-toast-desc';
            nd.textContent = cfg.successDesc;
            rec.el.querySelector('.pb-toast-content').appendChild(nd);
          }
        }
        var bar = document.createElement('span');
        bar.className = 'pb-toast-bar';
        bar.style.background = m.bar;
        bar.style.setProperty('--toast-dur', '3200ms');
        rec.el.appendChild(bar);
        rec.remaining = 3200;
        rec.startedAt = Date.now();
        if (!isExpanded) rec.timer = setTimeout(function () { dismissToast(rec.id); }, 3200);
        layout();
      }
      return res;
    }).catch(function (err) {
      var m = META.error;
      if (rec && rec.el && document.body.contains(rec.el)) {
        rec.el.setAttribute('role', 'alert');
        var icon = rec.el.querySelector('.pb-toast-icon');
        if (icon) { icon.style.background = m.iconBg; icon.style.color = m.iconColor; icon.innerHTML = m.icon; }
        var ttl = rec.el.querySelector('.pb-toast-title');
        if (ttl) {
          ttl.textContent = typeof cfg.error === 'function' ? cfg.error(err) : (cfg.error || 'Operation failed');
        }
        if (err && err.message) {
          var dsc = rec.el.querySelector('.pb-toast-desc');
          if (dsc) dsc.textContent = err.message;
        }
        layout();
      }
      throw err;
    });
  }

  function showTopBanner(containerElOrId, opts) {
    var container = resolveElement(containerElOrId);
    if (!container) return null;
    var o = opts || {};
    var storageKey = o.id ? 'pb_top_banner_dismissed_' + o.id : null;
    try {
      if (storageKey && global.localStorage && global.localStorage.getItem(storageKey) === '1') {
        return null;
      }
    } catch (e) {}

    // Enforce AT MOST 1 top global announcement bar visible at a time across the app
    var existingBars = document.querySelectorAll('.pb-top-banner-wrap');
    for (var i = 0; i < existingBars.length; i++) {
      if (existingBars[i].parentNode) existingBars[i].parentNode.removeChild(existingBars[i]);
    }

    var varCls = o.variant === 'exam'
      ? ' pb-top-bar--exam'
      : (o.variant === 'warning' ? ' pb-top-bar--warning' : '');
    var wrap = document.createElement('div');
    wrap.className = 'pb-top-banner-wrap';
    if (o.id) wrap.setAttribute('data-banner-id', String(o.id));
    wrap.innerHTML =
      '<div class="pb-top-banner-inner">' +
        '<div role="status" aria-live="polite" class="pb-top-bar' + varCls + '">' +
          '<div class="pb-top-main">' +
            '<div class="pb-top-meta">' +
              '<span class="pb-pulse-dot" aria-hidden="true"></span>' +
              (o.badge ? '<span class="pb-top-badge">' + escapeHtml(o.badge) + '</span>' : '') +
            '</div>' +
            '<p class="pb-top-text">' + escapeHtml(o.text || '') + '</p>' +
          '</div>' +
          '<div class="pb-top-actions">' +
            (o.ctaLabel ? '<button type="button" class="pb-top-cta">' + escapeHtml(o.ctaLabel) + '</button>' : '') +
            '<button type="button" class="pb-top-close" aria-label="Dismiss announcement" title="Dismiss">' + CLOSE_SVG + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    wrap.querySelector('.pb-top-close').addEventListener('click', function () {
      wrap.classList.add('is-dismissed');
      try {
        if (storageKey && global.localStorage) global.localStorage.setItem(storageKey, '1');
      } catch (e) {}
      if (typeof o.onDismiss === 'function') o.onDismiss();
      setTimeout(function () {
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      }, 380);
    });
    var cta = wrap.querySelector('.pb-top-cta');
    if (cta && typeof o.onCta === 'function') cta.addEventListener('click', o.onCta);

    container.innerHTML = '';
    container.appendChild(wrap);
    return wrap;
  }

  function renderInlineBanner(containerElOrId, opts) {
    var container = resolveElement(containerElOrId);
    if (!container) return null;
    var o = opts || {};
    var type = normalizeType(o.type || o.variant || 'info');
    if (type === 'loading') type = 'info';
    var m = META[type] || META.info;
    var descText = o.desc != null ? o.desc : (o.message || '');

    if (o.clearFirst) {
      container.innerHTML = '';
    }
    container.classList.remove('hidden');

    var el = document.createElement('div');
    el.className = 'pb-inline-banner pb-inline-banner--' + type;
    el.setAttribute('role', type === 'warning' || type === 'error' ? 'alert' : 'status');
    el.innerHTML =
      '<span class="pb-banner-accent" style="background:' + m.bar + ';" aria-hidden="true"></span>' +
      '<div class="pb-inline-body">' +
        '<div class="pb-inline-icon" style="background:' + m.iconBg + ';color:' + m.iconColor + ';">' + m.icon + '</div>' +
        '<div style="min-width:0;">' +
          '<h3 class="pb-inline-title">' + escapeHtml(o.title || '') + '</h3>' +
          (descText ? '<p class="pb-inline-desc">' + escapeHtml(descText) + '</p>' : '') +
        '</div>' +
      '</div>' +
      '<div class="pb-inline-actions">' +
        (o.ctaLabel ? '<button type="button" class="pb-inline-cta" style="background:' + m.ctaBg + ';color:' + m.ctaColor + ';">' + escapeHtml(o.ctaLabel) + '</button>' : '') +
        (o.dismissible !== false ? '<button type="button" class="pb-inline-close" aria-label="Dismiss" title="Dismiss">' + CLOSE_SVG + '</button>' : '') +
      '</div>';

    var closeBtn = el.querySelector('.pb-inline-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        el.classList.add('is-closing');
        if (typeof o.onDismiss === 'function') o.onDismiss();
        setTimeout(function () {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 260);
      });
    }
    var ctaBtn = el.querySelector('.pb-inline-cta');
    if (ctaBtn && typeof o.onCta === 'function') ctaBtn.addEventListener('click', o.onCta);

    container.appendChild(el);
    return el;
  }

  function clearAllToasts() {
    while (toasts.length > 0) {
      dismissToast(toasts[0].id);
    }
  }

  function getActiveCount() {
    return toasts.length;
  }

  var api = global.PBNotify || {};
  api.toast = toast;
  api.dismiss = dismissToast;
  api.promise = promise;
  api.showTopBanner = showTopBanner;
  api.renderInlineBanner = renderInlineBanner;
  api.clearAllToasts = clearAllToasts;
  api.getActiveCount = getActiveCount;
  global.PBNotify = api;
})(typeof window !== 'undefined' ? window : this);
