#!/usr/bin/env node
/**
 * tools/ci-smoke-check.mjs
 *
 * Self-contained CI Quality Gate & Smoke Check for docs/.
 *
 * Usage:
 *   node tools/ci-smoke-check.mjs                 # Part A (static) + Part B (headless browser)
 *   node tools/ci-smoke-check.mjs --static-only   # Part A (static safety invariants only)
 *
 * Part A — Static Safety Invariants:
 *   1. Zero .map files anywhere inside docs/.
 *   2. Zero inline <script> tags (without src=) and zero inline on[a-z]+= attributes in docs/index.html.
 *   3. `node --check` passes on every docs/js/*.js and docs/sw.js.
 *   4. Balanced { and } across every docs/css/*.css, and zero `not (prefers-reduced-transparency: reduce)` guards.
 *
 * Part B — Headless Browser Smoke & Responsive Matrix:
 *   - Serves docs/ via a local Node HTTP server on 127.0.0.1.
 *   - Uses Playwright (`import('playwright')`) if available, otherwise falls back cleanly to local
 *     system Chrome/Chromium over Chrome DevTools Protocol (CDP).
 *   - Mocks external Supabase/font requests cleanly so live network noise never causes false failures.
 *   - Tests 7 viewports: 1024x768, 1280x800, 390x844, 768x1024, 744x600, 951x600, 1440x900.
 *   - Asserts 0 uncaught pageerror, 0 severe console errors, 0 horizontal overflow
 *     (document.documentElement.scrollWidth <= window.innerWidth + 1).
 *   - Verifies #pb-footer-theme-switch is visible and clicking Dark, Light, and System updates
 *     document.documentElement.dataset.theme and localStorage['pb_theme_preference_v1'].
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const docsDir = path.join(repoRoot, 'docs');
const cssDir = path.join(docsDir, 'css');
const jsDir = path.join(docsDir, 'js');
const indexHtmlPath = path.join(docsDir, 'index.html');
const swJsPath = path.join(docsDir, 'sw.js');

// Exercise the production search manager with isolated caches and no portal credentials.
const app = readFileSync(path.join(jsDir, 'app.js'), 'utf8');
const fixture = {
  document: { getElementById: () => null },
  currentSessionMeta: null, currentActiveViewName: 'admin', inMemorySessionToken: 'fixture',
  currentAdminUsersCache: [{userId:'sample', fullName:'Café Test', school:'Science'}],
  currentAdminAssessmentsList: [], adminCachedInvoicesAllStep10: [], adminCachedPaymentsAllStep11: [],
  currentAdminCoursesList: [], currentStudentAssignedCoursesCache: [{courseId:'bio',title:'Cell Biology'}],
  currentStudentCourseDetailBundle: null, studentCourseDetailCacheById: {},
  currentStudentCourseExamsCatalogPhase3: [], currentAdminExamsListPhase3: []
};
vm.runInNewContext(app.slice(app.indexOf('var PBQuickSearchManager ='), app.indexOf('var PBPortalEnhancements =')), fixture);
const { search } = fixture.PBQuickSearchManager;
assert.equal(search('biology').length, 0);
fixture.currentSessionMeta = {user:{userId:'fixture',role:'ADMIN'}};
assert.equal(search('cafe   science')[0].id, 'user:sample');
assert.ok(search('นักเรียน').some(item => item.id === 'admin-nav:users'));
fixture.currentSessionMeta.user.role = 'STUDENT';
assert.equal(search('cafe').length, 0);
assert.equal(search('คอร์ส biology')[0].id, 'course:bio');
fixture.currentActiveViewName = 'examWorkspace';
assert.equal(search('biology').length, 0);

const staticOnly = process.argv.includes('--static-only');

const VIEWPORTS = [
  { name: 'mobile-390x844', width: 390, height: 844 },
  { name: 'tablet-768x1024', width: 768, height: 1024 },
  { name: 'compact-744x600', width: 744, height: 600 },
  { name: 'desktop-951x600', width: 951, height: 600 },
  { name: 'desktop-1024x768', width: 1024, height: 768 },
  { name: 'desktop-1280x800', width: 1280, height: 800 },
  { name: 'desktop-1440x900', width: 1440, height: 900 }
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf'
};

const MOCK_BOOTSTRAP_BODY = JSON.stringify({
  settings: {
    SCHOOL_NAME: 'Pattanabhumi Biology',
    DEK_DISPLAY_MODE: 'AUTO_YEAR',
    DEK_MANUAL_BASE_NUMBER: '70',
    CURRENT_PRIVACY_NOTICE_VERSION: '2026-10-v1',
    REQUIRE_PWA_FOR_MOBILE_EXAMS: 'true'
  },
  hasAnyUserAccount: true,
  sessionRestoreStatus: 'NO_TOKEN',
  session: null,
  activeSession: null
});

// ============================================================================
// PART A — STATIC SAFETY INVARIANTS
// ============================================================================

function findFilesRecursive(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findFilesRecursive(fullPath, predicate, results);
    } else if (predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function scanHtmlCspViolations(html) {
  const inlineScripts = [];
  const inlineHandlers = [];
  const len = html.length;
  let i = 0;

  while (i < len) {
    // Skip HTML comments
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (html[i] !== '<') {
      i++;
      continue;
    }

    // Only inspect opening element tags (<tagName ...>)
    const nextChar = html[i + 1] || '';
    if (!/[a-zA-Z]/.test(nextChar)) {
      i++;
      continue;
    }

    let j = i + 1;
    while (j < len && /[a-zA-Z0-9:-]/.test(html[j])) {
      j++;
    }
    const tagName = html.slice(i + 1, j).toLowerCase();

    let hasSrc = false;
    const foundHandlers = [];
    const tagStart = i;

    while (j < len) {
      while (j < len && /\s/.test(html[j])) j++;
      if (j >= len) break;
      if (html[j] === '>') {
        j++;
        break;
      }
      if (html[j] === '/' && html[j + 1] === '>') {
        j += 2;
        break;
      }

      const attrStart = j;
      while (j < len && !/[\s=/>]/.test(html[j])) j++;
      const attrName = html.slice(attrStart, j).toLowerCase();

      while (j < len && /\s/.test(html[j])) j++;
      let hasValue = false;
      let attrValue = '';

      if (html[j] === '=') {
        hasValue = true;
        j++;
        while (j < len && /\s/.test(html[j])) j++;
        if (html[j] === '"' || html[j] === "'") {
          const quote = html[j++];
          const valStart = j;
          while (j < len && html[j] !== quote) j++;
          attrValue = html.slice(valStart, j);
          if (j < len && html[j] === quote) j++;
        } else {
          const valStart = j;
          while (j < len && !/[\s>]/.test(html[j])) j++;
          attrValue = html.slice(valStart, j);
        }
      }

      if (attrName === 'src' && hasValue && attrValue.trim().length > 0) {
        hasSrc = true;
      }
      if (hasValue && /^on[a-z]+$/.test(attrName)) {
        foundHandlers.push(attrName);
      }
    }

    const snippet = html.slice(tagStart, Math.min(j, tagStart + 140)).replace(/\s+/g, ' ');
    if (tagName === 'script' && !hasSrc) {
      inlineScripts.push(snippet);
    }
    if (foundHandlers.length > 0) {
      inlineHandlers.push(`${foundHandlers.join(', ')} in ${snippet}`);
    }

    i = j;
  }

  return { inlineScripts, inlineHandlers };
}

function checkCssFileSafety(cssText) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inComment = false;
  let negativeAt = -1;
  let strippedForGuardCheck = '';

  for (let i = 0; i < cssText.length; i++) {
    const ch = cssText[i];
    const next = cssText[i + 1];

    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }

    if (inSingle) {
      strippedForGuardCheck += ch;
      if (ch === '\\') {
        if (i + 1 < cssText.length) strippedForGuardCheck += cssText[++i];
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }

    if (inDouble) {
      strippedForGuardCheck += ch;
      if (ch === '\\') {
        if (i + 1 < cssText.length) strippedForGuardCheck += cssText[++i];
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }

    strippedForGuardCheck += ch;

    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth < 0 && negativeAt === -1) {
        negativeAt = i;
      }
    }
  }

  const forbiddenGuard = /not\s*\(\s*prefers-reduced-transparency\s*:\s*reduce\s*\)/i.test(strippedForGuardCheck);
  return {
    balanced: depth === 0 && negativeAt === -1 && !inComment,
    depth,
    negativeAt,
    unclosedComment: inComment,
    forbiddenGuard
  };
}

function runStaticChecks() {
  const failures = [];
  console.log('=== Part A: Static Safety Invariants ===');

  // 1. Zero .map files anywhere in docs/
  const mapFiles = findFilesRecursive(docsDir, (_full, name) => name.endsWith('.map'));
  if (mapFiles.length > 0) {
    for (const f of mapFiles) {
      failures.push(`Forbidden .map file in docs/: ${path.relative(repoRoot, f)}`);
    }
  } else {
    console.log('[OK] 0 .map files inside docs/');
  }

  // 2. Zero inline <script> tags and zero inline on*= attributes in docs/index.html
  if (!fs.existsSync(indexHtmlPath)) {
    failures.push('Missing docs/index.html');
  } else {
    const html = fs.readFileSync(indexHtmlPath, 'utf8');
    const { inlineScripts, inlineHandlers } = scanHtmlCspViolations(html);
    for (const s of inlineScripts) {
      failures.push(`Inline <script> without src= in docs/index.html: ${s}`);
    }
    for (const h of inlineHandlers) {
      failures.push(`Inline on*= attribute in docs/index.html: ${h}`);
    }
    if (inlineScripts.length === 0 && inlineHandlers.length === 0) {
      console.log('[OK] 0 inline <script> tags and 0 inline on*= attributes in docs/index.html');
    }
  }

  // 3. node --check on every docs/js/*.js and docs/sw.js
  const jsFilesToCheck = [];
  if (fs.existsSync(jsDir)) {
    for (const entry of fs.readdirSync(jsDir).sort()) {
      if (entry.endsWith('.js')) {
        jsFilesToCheck.push(path.join(jsDir, entry));
      }
    }
  }
  if (fs.existsSync(swJsPath)) {
    jsFilesToCheck.push(swJsPath);
  } else {
    failures.push('Missing docs/sw.js');
  }

  let jsPassed = 0;
  for (const filePath of jsFilesToCheck) {
    const res = spawnSync(process.execPath, ['--check', filePath], {
      encoding: 'utf8',
      windowsHide: true
    });
    if (res.status !== 0) {
      failures.push(
        `node --check failed for ${path.relative(repoRoot, filePath)}: ${(res.stderr || res.stdout || '').trim()}`
      );
    } else {
      jsPassed++;
    }
  }
  if (jsPassed === jsFilesToCheck.length && jsFilesToCheck.length > 0) {
    console.log(`[OK] node --check passed on all ${jsPassed} JS files (docs/js/*.js + docs/sw.js)`);
  }

  // 4. Balanced { and } across every docs/css/*.css + zero not (prefers-reduced-transparency: reduce)
  const cssFilesToCheck = fs.existsSync(cssDir)
    ? fs
        .readdirSync(cssDir)
        .filter((f) => f.endsWith('.css'))
        .sort()
        .map((f) => path.join(cssDir, f))
    : [];

  let cssPassed = 0;
  for (const filePath of cssFilesToCheck) {
    const cssText = fs.readFileSync(filePath, 'utf8');
    const result = checkCssFileSafety(cssText);
    const rel = path.relative(repoRoot, filePath);
    let ok = true;
    if (!result.balanced) {
      ok = false;
      failures.push(
        `Unbalanced CSS braces/comments in ${rel} (finalDepth=${result.depth}, negativeAt=${result.negativeAt}, unclosedComment=${result.unclosedComment})`
      );
    }
    if (result.forbiddenGuard) {
      ok = false;
      failures.push(`Forbidden "not (prefers-reduced-transparency: reduce)" guard found in ${rel}`);
    }
    if (ok) cssPassed++;
  }
  if (cssPassed === cssFilesToCheck.length && cssFilesToCheck.length > 0) {
    console.log(
      `[OK] All ${cssPassed} CSS files have balanced braces and 0 forbidden prefers-reduced-transparency guards`
    );
  }

  return failures;
}

// ============================================================================
// PART B — LOCAL STATIC SERVER & EXTERNAL MOCKING HELPERS
// ============================================================================

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }
      let pathname = '/';
      try {
        pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      } catch (_eUrl) {
        pathname = '/';
      }
      if (pathname === '/' || pathname === '') {
        pathname = '/index.html';
      }
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathname);
      } catch (_eDec) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Bad Request');
        return;
      }

      const resolved = path.resolve(docsDir, '.' + decodedPath);
      if (resolved !== docsDir && !resolved.startsWith(docsDir + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let filePath = resolved;
      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, 'index.html');
      }
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const body = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': body.length,
        'Cache-Control': 'no-cache'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}/`
      });
    });
  });
}

function buildMockResponseForExternalUrl(rawUrl, method, headersObj) {
  const lowerUrl = String(rawUrl || '').toLowerCase();
  const upperMethod = String(method || 'GET').toUpperCase();
  const corsHeaders = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers':
      'apikey, authorization, content-type, x-client-info, x-pb-session, prefer, accept, accept-profile, content-profile'
  };

  if (lowerUrl.includes('supabase.co')) {
    if (upperMethod === 'OPTIONS') {
      return { status: 204, headers: corsHeaders, body: '' };
    }
    if (lowerUrl.includes('/rest/v1/rpc/pb_public_get_bootstrap')) {
      return {
        status: 200,
        headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8' },
        body: MOCK_BOOTSTRAP_BODY
      };
    }
    if (lowerUrl.includes('/rest/v1/settings')) {
      const acceptHeader = Object.entries(headersObj || {})
        .filter(([k]) => k.toLowerCase() === 'accept')
        .map(([, v]) => String(v || '').toLowerCase())
        .join(',');
      const body = acceptHeader.includes('vnd.pgrst.object')
        ? JSON.stringify({ setting_value: 'true' })
        : JSON.stringify([{ setting_value: 'true' }]);
      return {
        status: 200,
        headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8' },
        body
      };
    }
    return {
      status: 200,
      headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8' },
      body: '{}'
    };
  }

  if (lowerUrl.includes('fonts.googleapis.com') || lowerUrl.includes('fonts.gstatic.com')) {
    return {
      status: 200,
      headers: { 'content-type': 'text/css; charset=utf-8', 'access-control-allow-origin': '*' },
      body: ''
    };
  }

  return null;
}

// ============================================================================
// PART B — SHARED PAGE VERIFICATION SCRIPTS (RUN INSIDE BROWSER)
// ============================================================================

const WAIT_READY_EXPR = `(async () => {
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const landing = document.getElementById('view-landing');
    const themeSwitch = document.getElementById('pb-footer-theme-switch');
    const ready = document.readyState === 'complete';
    const hasCore = Boolean(window.PBClientCore && window.PBClientCore.theme);
    if (ready && landing && !landing.classList.contains('hidden') && themeSwitch && hasCore) {
      break;
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 250));
  return {
    readyState: document.readyState,
    hasCoreTheme: Boolean(window.PBClientCore && window.PBClientCore.theme),
    hasThemeSwitch: Boolean(document.getElementById('pb-footer-theme-switch')),
    landingVisible: Boolean(
      document.getElementById('view-landing') &&
      !document.getElementById('view-landing').classList.contains('hidden')
    )
  };
})()`;

const CHECK_OVERFLOW_AND_SWITCH_EXPR = `(() => {
  const docEl = document.documentElement;
  const scrollWidth = docEl.scrollWidth;
  const innerWidth = window.innerWidth;
  const overflow = scrollWidth > innerWidth + 1;
  const offenders = [];
  if (overflow) {
    for (const el of document.querySelectorAll('body *')) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.right > innerWidth + 2) {
        offenders.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: String(el.className || '').slice(0, 60),
          right: Math.round(rect.right)
        });
        if (offenders.length >= 5) break;
      }
    }
  }
  const sw = document.getElementById('pb-footer-theme-switch');
  const heading = document.querySelector('#admin-panel-courses .data-table th:last-child');
  const style = getComputedStyle(heading);
  if (style.paddingRight !== '16px' || style.textAlign !== 'right') {
    throw new Error('Courses Actions alignment failed');
  }
  const root = document.documentElement.dataset;
  if (!localStorage.getItem('pb_theme_preference_v1') &&
      (root.theme !== 'light' || root.themePreference !== 'light')) {
    throw new Error('Fresh sessions must start in light mode');
  }
  let switchVisible = false;
  let switchRect = null;
  if (sw) {
    sw.scrollIntoView({ block: 'center', inline: 'nearest' });
    const cs = window.getComputedStyle(sw);
    const rect = sw.getBoundingClientRect();
    switchRect = {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      display: cs.display,
      visibility: cs.visibility
    };
    switchVisible =
      !sw.classList.contains('hidden') &&
      cs.display !== 'none' &&
      cs.visibility !== 'hidden' &&
      parseFloat(cs.opacity || '1') > 0 &&
      rect.width > 0 &&
      rect.height > 0;
  }
  return {
    scrollWidth,
    innerWidth,
    overflow,
    offenders,
    switchExists: Boolean(sw),
    switchVisible,
    switchRect
  };
})()`;

function buildThemeClickCheckExpr(targetPref) {
  return `(async () => {
    const sw = document.getElementById('pb-footer-theme-switch');
    if (!sw) return { ok: false, reason: 'Missing #pb-footer-theme-switch' };
    sw.scrollIntoView({ block: 'center', inline: 'nearest' });
    let btn = sw.querySelector('[data-theme-value="${targetPref}"]');
    if (!btn) {
      const want = '${targetPref}'.toLowerCase();
      for (const candidate of sw.querySelectorAll('button')) {
        if ((candidate.textContent || '').trim().toLowerCase().includes(want)) {
          btn = candidate;
          break;
        }
      }
    }
    if (!btn) return { ok: false, reason: 'Missing button for theme "${targetPref}" inside #pb-footer-theme-switch' };
    btn.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const actualTheme = document.documentElement.dataset.theme || '';
    const storedPref = localStorage.getItem('pb_theme_preference_v1');
    const ariaChecked = btn.getAttribute('aria-checked');
    const sysDark = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const expectedTheme = '${targetPref}' === 'system' ? (sysDark ? 'dark' : 'light') : '${targetPref}';
    const scrollWidth = document.documentElement.scrollWidth;
    const innerWidth = window.innerWidth;
    return {
      ok: actualTheme === expectedTheme && storedPref === '${targetPref}' && ariaChecked === 'true',
      targetPref: '${targetPref}',
      expectedTheme,
      actualTheme,
      storedPref,
      ariaChecked,
      scrollWidth,
      innerWidth,
      overflow: scrollWidth > innerWidth + 1
    };
  })()`;
}

// ============================================================================
// PART B — DRIVER 1: PLAYWRIGHT
// ============================================================================

async function runWithPlaywright(playwright, baseUrl) {
  console.log('Browser driver: Playwright Chromium');
  const failures = [];
  const browser = await playwright.chromium.launch({ headless: true });

  try {
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1
      });
      await context.route(/supabase\.co|fonts\.googleapis\.com|fonts\.gstatic\.com/i, async (route) => {
        const req = route.request();
        const mock = buildMockResponseForExternalUrl(req.url(), req.method(), req.headers());
        if (mock) {
          await route.fulfill({
            status: mock.status,
            headers: mock.headers,
            body: mock.body
          });
        } else {
          await route.continue();
        }
      });

      const page = await context.newPage();
      const failuresBefore = failures.length;
      const pageErrors = [];
      const consoleErrors = [];

      page.on('pageerror', (err) => {
        pageErrors.push(err && err.message ? err.message : String(err));
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });

      try {
        await page.goto(baseUrl, { waitUntil: 'load', timeout: 30000 });
        await page.evaluate(WAIT_READY_EXPR);

        const layoutInfo = await page.evaluate(CHECK_OVERFLOW_AND_SWITCH_EXPR);
        if (layoutInfo.overflow) {
          failures.push(
            `[${vp.name}] Horizontal overflow: scrollWidth=${layoutInfo.scrollWidth} > innerWidth+1 (${layoutInfo.innerWidth + 1}) | offenders=${JSON.stringify(layoutInfo.offenders)}`
          );
        }
        if (!layoutInfo.switchVisible) {
          failures.push(
            `[${vp.name}] #pb-footer-theme-switch is not visible (exists=${layoutInfo.switchExists}, rect=${JSON.stringify(layoutInfo.switchRect)})`
          );
        } else {
          for (const pref of ['dark', 'light', 'system']) {
            const btn = page.locator(`#pb-footer-theme-switch [data-theme-value="${pref}"]`);
            if ((await btn.count()) > 0) {
              await btn.first().scrollIntoViewIfNeeded();
              await btn.first().click();
              await page.waitForTimeout(60);
              const verify = await page.evaluate((targetPref) => {
                const sw = document.getElementById('pb-footer-theme-switch');
                const activeBtn = sw ? sw.querySelector('[data-theme-value="' + targetPref + '"]') : null;
                const actualTheme = document.documentElement.dataset.theme || '';
                const storedPref = localStorage.getItem('pb_theme_preference_v1');
                const ariaChecked = activeBtn ? activeBtn.getAttribute('aria-checked') : null;
                const sysDark = Boolean(
                  window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
                );
                const expectedTheme = targetPref === 'system' ? (sysDark ? 'dark' : 'light') : targetPref;
                const scrollWidth = document.documentElement.scrollWidth;
                const innerWidth = window.innerWidth;
                return {
                  ok: actualTheme === expectedTheme && storedPref === targetPref && ariaChecked === 'true',
                  expectedTheme,
                  actualTheme,
                  storedPref,
                  ariaChecked,
                  overflow: scrollWidth > innerWidth + 1,
                  scrollWidth,
                  innerWidth
                };
              }, pref);
              if (!verify.ok) {
                failures.push(
                  `[${vp.name}] Theme switch "${pref}" failed: dataset.theme="${verify.actualTheme}" (expected "${verify.expectedTheme}"), localStorage="${verify.storedPref}", aria-checked="${verify.ariaChecked}"`
                );
              }
              if (verify.overflow) {
                failures.push(
                  `[${vp.name}] Horizontal overflow in "${pref}" theme: scrollWidth=${verify.scrollWidth} > innerWidth+1 (${verify.innerWidth + 1})`
                );
              }
            } else {
              failures.push(`[${vp.name}] Missing button [data-theme-value="${pref}"] in #pb-footer-theme-switch`);
            }
          }
        }

        for (const err of pageErrors) {
          failures.push(`[${vp.name}] Uncaught pageerror: ${err}`);
        }
        for (const err of consoleErrors) {
          failures.push(`[${vp.name}] Console error: ${err}`);
        }

        if (failures.length === failuresBefore) {
          console.log(
            `[OK] Viewport ${vp.width}x${vp.height}: scrollWidth=${layoutInfo.scrollWidth}/${layoutInfo.innerWidth}, 0 errors, theme switch Dark/Light/System OK`
          );
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  return failures;
}

// ============================================================================
// PART B — DRIVER 2: LOCAL SYSTEM CHROME / CHROMIUM VIA CDP (ZERO NPM DEPS)
// ============================================================================

function findSystemChrome() {
  const envCandidates = [process.env.CHROME_PATH, process.env.CHROMIUM_PATH].filter(Boolean);
  const platformCandidates =
    process.platform === 'win32'
      ? [
          'C:/Program Files/Google/Chrome/Application/chrome.exe',
          'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
          'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
          'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'
          ]
        : [
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser'
          ];

  for (const candidate of [...envCandidates, ...platformCandidates]) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }

  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser', 'chrome']) {
    const res = spawnSync(whichCmd, [bin], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const firstLine = res.stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
      if (firstLine && fs.existsSync(firstLine.trim())) {
        return firstLine.trim();
      }
    }
  }
  return null;
}

/**
 * Minimal RFC 6455 text-frame WebSocket client over raw TCP (for Node versions without global WebSocket).
 */
function createMinimalWsClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(wsUrl);
    const port = Number(parsed.port || 80);
    const host = parsed.hostname || '127.0.0.1';
    const pathAndQuery = (parsed.pathname || '/') + (parsed.search || '');
    const wsKey = crypto.randomBytes(16).toString('base64');

    const socket = net.createConnection({ host, port });
    let handshakeDone = false;
    let buffer = Buffer.alloc(0);
    const listeners = { message: [], close: [], error: [] };

    const client = {
      on(evt, fn) {
        if (listeners[evt]) listeners[evt].push(fn);
      },
      send(text) {
        const payload = Buffer.from(text, 'utf8');
        const mask = crypto.randomBytes(4);
        let header;
        if (payload.length < 126) {
          header = Buffer.alloc(2);
          header[0] = 0x81;
          header[1] = 0x80 | payload.length;
        } else if (payload.length < 65536) {
          header = Buffer.alloc(4);
          header[0] = 0x81;
          header[1] = 0x80 | 126;
          header.writeUInt16BE(payload.length, 2);
        } else {
          header = Buffer.alloc(10);
          header[0] = 0x81;
          header[1] = 0x80 | 127;
          header.writeBigUInt64BE(BigInt(payload.length), 2);
        }
        const masked = Buffer.alloc(payload.length);
        for (let i = 0; i < payload.length; i++) {
          masked[i] = payload[i] ^ mask[i & 3];
        }
        socket.write(Buffer.concat([header, mask, masked]));
      },
      close() {
        try {
          socket.end();
        } catch (_eEnd) {}
      }
    };

    const parseFrames = () => {
      while (buffer.length >= 2) {
        const b0 = buffer[0];
        const b1 = buffer[1];
        const opcode = b0 & 0x0f;
        const isMasked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buffer.length < 10) return;
          payloadLen = Number(buffer.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = isMasked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;

        let payload = buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
        if (isMasked) {
          const maskKey = buffer.subarray(offset, offset + 4);
          const out = Buffer.alloc(payloadLen);
          for (let i = 0; i < payloadLen; i++) out[i] = payload[i] ^ maskKey[i & 3];
          payload = out;
        }
        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          // Ping -> Pong
          const pong = Buffer.concat([Buffer.from([0x8a, 0x80]), Buffer.alloc(4)]);
          socket.write(pong);
          continue;
        }
        if (opcode === 0x1 || opcode === 0x0) {
          const msg = payload.toString('utf8');
          for (const fn of listeners.message) fn(msg);
        }
      }
    };

    socket.on('connect', () => {
      const reqLines = [
        `GET ${pathAndQuery} HTTP/1.1`,
        `Host: ${host}:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        '',
        ''
      ];
      socket.write(reqLines.join('\r\n'));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshakeDone) {
        const sep = buffer.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = buffer.subarray(0, sep).toString('utf8');
        if (!head.startsWith('HTTP/1.1 101')) {
          socket.destroy();
          reject(new Error(`CDP WebSocket upgrade failed: ${head.split('\r\n')[0]}`));
          return;
        }
        handshakeDone = true;
        buffer = buffer.subarray(sep + 4);
        resolve(client);
      }
      parseFrames();
    });

    socket.on('error', (err) => {
      if (!handshakeDone) {
        reject(err);
      } else {
        for (const fn of listeners.error) fn(err);
      }
    });

    socket.on('close', () => {
      for (const fn of listeners.close) fn();
    });
  });
}

async function connectCdpWebSocket(wsUrl) {
  if (typeof globalThis.WebSocket === 'function') {
    return new Promise((resolve, reject) => {
      const ws = new globalThis.WebSocket(wsUrl);
      const listeners = { message: [], close: [], error: [] };
      const wrapper = {
        on(evt, fn) {
          if (listeners[evt]) listeners[evt].push(fn);
        },
        send(text) {
          ws.send(text);
        },
        close() {
          try {
            ws.close();
          } catch (_eClose) {}
        }
      };
      ws.addEventListener('open', () => resolve(wrapper), { once: true });
      ws.addEventListener('error', (ev) => {
        const err = new Error('CDP WebSocket error');
        if (ws.readyState === 0) reject(err);
        for (const fn of listeners.error) fn(ev);
      });
      ws.addEventListener('message', (ev) => {
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
        for (const fn of listeners.message) fn(text);
      });
      ws.addEventListener('close', () => {
        for (const fn of listeners.close) fn();
      });
    });
  }
  return createMinimalWsClient(wsUrl);
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = [];

    this.ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_eJson) {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result || {});
        }
        return;
      }
      if (msg.method) {
        for (const fn of this.eventHandlers) {
          fn(msg);
        }
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP command timed out: ${method}`));
        }
      }, 30000);
      if (typeof timer.unref === 'function') timer.unref();
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(fn) {
    this.eventHandlers.push(fn);
    return () => {
      const idx = this.eventHandlers.indexOf(fn);
      if (idx !== -1) this.eventHandlers.splice(idx, 1);
    };
  }

  close() {
    for (const [id, entry] of this.pending.entries()) {
      this.pending.delete(id);
      entry.reject(new Error('CDP connection closed'));
    }
    this.ws.close();
  }
}

function launchSystemChromeCdp(chromeExe) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ppb-cdp-profile-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];

  const child = spawn(chromeExe, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  const wsUrlPromise = new Promise((resolve, reject) => {
    let stderrBuf = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chrome DevTools WebSocket URL. stderr:\n${stderrBuf}`));
    }, 20000);

    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1].trim());
      }
    };

    child.stderr.on('data', onData);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited prematurely with code ${code}. stderr:\n${stderrBuf}`));
    });
  });

  const cleanup = async () => {
    try {
      if (!child.killed) child.kill('SIGKILL');
    } catch (_eKill) {}
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (_eRm) {}
  };

  return { child, wsUrlPromise, cleanup };
}

async function runWithSystemChromeCdp(chromeExe, baseUrl) {
  console.log(`Browser driver: System Chrome/Chromium CDP (${chromeExe})`);
  const failures = [];
  const { wsUrlPromise, cleanup } = launchSystemChromeCdp(chromeExe);
  let cdp = null;

  try {
    const wsUrl = await wsUrlPromise;
    const ws = await connectCdpWebSocket(wsUrl);
    cdp = new CdpConnection(ws);

    for (const vp of VIEWPORTS) {
      const { browserContextId } = await cdp.send('Target.createBrowserContext', {
        disposeOnDetach: true
      });
      const { targetId } = await cdp.send('Target.createTarget', {
        url: 'about:blank',
        browserContextId
      });
      const { sessionId } = await cdp.send('Target.attachToTarget', {
        targetId,
        flatten: true
      });

      const failuresBefore = failures.length;
      const pageErrors = [];
      const consoleErrors = [];
      let resolveLoad = null;
      const loadPromise = new Promise((r) => {
        resolveLoad = r;
      });

      const unsub = cdp.onEvent((evt) => {
        if (evt.sessionId !== sessionId) return;

        if (evt.method === 'Page.loadEventFired') {
          if (resolveLoad) resolveLoad();
          return;
        }

        if (evt.method === 'Fetch.requestPaused') {
          const p = evt.params || {};
          const req = p.request || {};
          const mock = buildMockResponseForExternalUrl(req.url, req.method, req.headers);
          if (mock) {
            const responseHeaders = Object.entries(mock.headers || {}).map(([name, value]) => ({
              name,
              value: String(value)
            }));
            cdp
              .send(
                'Fetch.fulfillRequest',
                {
                  requestId: p.requestId,
                  responseCode: mock.status,
                  responseHeaders,
                  body: Buffer.from(mock.body, 'utf8').toString('base64')
                },
                sessionId
              )
              .catch(() => {});
          } else {
            cdp.send('Fetch.continueRequest', { requestId: p.requestId }, sessionId).catch(() => {});
          }
          return;
        }

        if (evt.method === 'Runtime.exceptionThrown') {
          const details = evt.params && evt.params.exceptionDetails;
          const desc =
            (details && details.exception && details.exception.description) ||
            (details && details.text) ||
            'Uncaught exception';
          pageErrors.push(desc);
          return;
        }

        if (evt.method === 'Runtime.consoleAPICalled') {
          const p = evt.params || {};
          if (p.type === 'error') {
            const text = (p.args || [])
              .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type || ''))
              .join(' ');
            consoleErrors.push(text);
          }
          return;
        }

        if (evt.method === 'Log.entryAdded') {
          const entry = evt.params && evt.params.entry;
          if (entry && entry.level === 'error') {
            consoleErrors.push(`${entry.source || 'log'}: ${entry.text || ''}`);
          }
        }
      });

      const evalJson = async (expression) => {
        const res = await cdp.send(
          'Runtime.evaluate',
          {
            expression,
            awaitPromise: true,
            returnByValue: true
          },
          sessionId
        );
        if (res.exceptionDetails) {
          throw new Error(
            res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation failed'
          );
        }
        return res.result ? res.result.value : undefined;
      };

      try {
        await cdp.send('Page.enable', {}, sessionId);
        await cdp.send('Runtime.enable', {}, sessionId);
        await cdp.send('Log.enable', {}, sessionId);
        await cdp.send(
          'Emulation.setDeviceMetricsOverride',
          {
            width: vp.width,
            height: vp.height,
            deviceScaleFactor: 1,
            mobile: vp.width <= 480
          },
          sessionId
        );
        await cdp.send(
          'Fetch.enable',
          {
            patterns: [
              { urlPattern: '*supabase.co*' },
              { urlPattern: '*fonts.googleapis.com*' },
              { urlPattern: '*fonts.gstatic.com*' }
            ]
          },
          sessionId
        );

        await cdp.send('Page.navigate', { url: baseUrl }, sessionId);
        let navTimer;
        try {
          await Promise.race([
            loadPromise,
            new Promise((_, rej) => {
              navTimer = setTimeout(() => rej(new Error(`Navigation timeout at ${vp.name}`)), 30000);
              if (typeof navTimer.unref === 'function') navTimer.unref();
            })
          ]);
        } finally {
          clearTimeout(navTimer);
        }
        await evalJson(WAIT_READY_EXPR);

        const layoutInfo = await evalJson(CHECK_OVERFLOW_AND_SWITCH_EXPR);
        if (layoutInfo.overflow) {
          failures.push(
            `[${vp.name}] Horizontal overflow: scrollWidth=${layoutInfo.scrollWidth} > innerWidth+1 (${layoutInfo.innerWidth + 1}) | offenders=${JSON.stringify(layoutInfo.offenders)}`
          );
        }
        if (!layoutInfo.switchVisible) {
          failures.push(
            `[${vp.name}] #pb-footer-theme-switch is not visible (exists=${layoutInfo.switchExists}, rect=${JSON.stringify(layoutInfo.switchRect)})`
          );
        } else {
          for (const pref of ['dark', 'light', 'system']) {
            const verify = await evalJson(buildThemeClickCheckExpr(pref));
            if (!verify || !verify.ok) {
              failures.push(
                `[${vp.name}] Theme switch "${pref}" failed: ${JSON.stringify(verify)}`
              );
            }
            if (verify && verify.overflow) {
              failures.push(
                `[${vp.name}] Horizontal overflow in "${pref}" theme: scrollWidth=${verify.scrollWidth} > innerWidth+1 (${verify.innerWidth + 1})`
              );
            }
          }
        }

        for (const err of pageErrors) {
          failures.push(`[${vp.name}] Uncaught pageerror: ${err}`);
        }
        for (const err of consoleErrors) {
          failures.push(`[${vp.name}] Console error: ${err}`);
        }

        if (failures.length === failuresBefore) {
          console.log(
            `[OK] Viewport ${vp.width}x${vp.height}: scrollWidth=${layoutInfo.scrollWidth}/${layoutInfo.innerWidth}, 0 errors, theme switch Dark/Light/System OK`
          );
        }
      } finally {
        unsub();
        await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
        await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
      }
    }
  } finally {
    if (cdp) cdp.close();
    await cleanup();
  }

  return failures;
}

async function runBrowserChecks() {
  console.log('\n=== Part B: Headless Browser Smoke & Responsive Matrix ===');
  const { server, baseUrl } = await startStaticServer();
  console.log(`Local docs/ server listening at ${baseUrl}`);

  try {
    let playwrightMod = null;
    try {
      playwrightMod = await import('playwright');
    } catch (_eNoPw) {
      playwrightMod = null;
    }

    if (playwrightMod && playwrightMod.chromium) {
      return await runWithPlaywright(playwrightMod, baseUrl);
    }

    const chromeExe = findSystemChrome();
    if (!chromeExe) {
      return [
        'Neither Playwright nor a local Chrome/Chromium executable was found. Install Playwright or set CHROME_PATH.'
      ];
    }

    return await runWithSystemChromeCdp(chromeExe, baseUrl);
  } finally {
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
    await new Promise((resolve) => server.close(resolve));
  }
}

async function main() {
  const failures = [...runStaticChecks()];

  if (!staticOnly) {
    const browserFailures = await runBrowserChecks();
    failures.push(...browserFailures);
  } else {
    console.log('\n[SKIP] Part B skipped (--static-only)');
  }

  if (failures.length > 0) {
    console.error(`\n[FAIL] ci-smoke-check failed with ${failures.length} violation(s):`);
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }

  console.log('\n[PASS] All CI quality gate smoke checks succeeded.');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
