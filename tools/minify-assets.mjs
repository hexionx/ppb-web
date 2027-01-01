#!/usr/bin/env node
/**
 * tools/minify-assets.mjs
 *
 * esbuild minifier and build-integrity verifier for docs/css/*.css and docs/js/*.js.
 *
 * Modes:
 *   - Default build mode:
 *       Minifies CSS and JS into *.min.css / *.min.js (opt-in .map via --sourcemap),
 *       computes 8-char SHA-256 content hashes, updates ?v=<hash> across docs/index.html
 *       (<link>, <script>, and #pb-lazy-assets-manifest), and stamps pb-build-version
 *       and docs/version.json.
 *   - --check (non-destructive CI gate):
 *       Minifies into a temporary directory under os.tmpdir(), compares every generated
 *       .min.css / .min.js byte-for-byte against docs/, verifies every ?v=<hash> in
 *       docs/index.html (<link>, <script>, #pb-lazy-assets-manifest), verifies
 *       pb-build-version matches docs/version.json (ignoring builtAtUtc), and verifies
 *       zero .map files exist anywhere in docs/. Never mutates repo files.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const docsDir = path.join(repoRoot, 'docs');
const cssDir = path.join(docsDir, 'css');
const jsDir = path.join(docsDir, 'js');
const indexHtmlPath = path.join(docsDir, 'index.html');
const versionJsonPath = path.join(docsDir, 'version.json');

const CSS_FILES = [
  'styles.css',
  'pb_icons_and_animations.css',
  'pb_notifications.css',
  'pb_cma_cbt.css',
  'pb_exam_analytics.css'
];

const JS_FILES = [
  'boot-early.js',
  'pb-utils.js',
  'icons.js',
  'pb_notifications.js',
  'config.js',
  'drive-storage.js',
  'supabase-backend.js',
  'supabase-exams.js',
  'tuition-invoice.js',
  'exam-pdf-export.js',
  'exam-analytics-studio.js',
  'cma-exam-module.js',
  'admin-media-croppers.js',
  'admin-rich-editors.js',
  'admin-tools-extra.js',
  'api.js',
  'app.js'
];

const EXTRA_BUILD_VERSION_FILES = [
  'sw.js',
  'fonts/THSarabunPSK-Regular.ttf',
  'fonts/THSarabunPSK-Bold.ttf',
  'fonts/THSarabunPSK-Italic.ttf',
  'fonts/THSarabunPSK-BoldItalic.ttf',
  'assets/logo.webp',
  'assets/ppb-emblem-bw.png',
  'assets/krungthai-logo.png'
];

const checkMode = process.argv.includes('--check');
const emitSourceMaps = !checkMode && process.argv.includes('--sourcemap');
const strictMode = process.argv.includes('--strict');

function sha256Short(data) {
  return crypto.createHash('sha256').update(data).digest('hex').slice(0, 8);
}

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

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function encodeHtmlEntitiesForManifest(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function runEsbuild(args) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'cmd.exe' : 'npx';
    const fullArgs = isWin ? ['/c', 'npx', '--yes', 'esbuild', ...args] : ['--yes', 'esbuild', ...args];
    const child = spawn(cmd, fullArgs, {
      cwd: repoRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`esbuild exited with code ${code}: ${stderr || stdout}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

async function minifyBatchToDir(srcDir, outDir, files, kind, allowSourceMaps) {
  const outExt = kind === 'css' ? '.min.css' : '.min.js';
  const inExt = kind === 'css' ? '.css' : '.js';
  fs.mkdirSync(outDir, { recursive: true });

  const commonArgs = [
    '--minify',
    ...(allowSourceMaps ? ['--sourcemap=external'] : []),
    '--charset=utf8',
    ...(kind === 'js' ? ['--target=es2018'] : []),
    `--out-extension:${inExt}=${outExt}`,
    `--outdir=${outDir}`
  ];

  const entryPaths = files.map((f) => path.join(srcDir, f));
  for (const p of entryPaths) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing source asset for minification: ${p}`);
    }
  }

  await runEsbuild([...entryPaths, ...commonArgs]);

  if (!allowSourceMaps) {
    for (const entry of fs.readdirSync(outDir)) {
      if (entry.endsWith('.map')) {
        fs.unlinkSync(path.join(outDir, entry));
      }
    }
  }

  const outputs = [];
  for (const f of files) {
    const rawPath = path.join(srcDir, f);
    const minName = f.slice(0, -inExt.length) + outExt;
    const minPath = path.join(outDir, minName);
    const mapPath = minPath + '.map';
    if (!fs.existsSync(minPath) || (allowSourceMaps && !fs.existsSync(mapPath))) {
      throw new Error(`Missing minified output${allowSourceMaps ? ' or source map' : ''} for ${f}`);
    }
    outputs.push({
      sourceName: f,
      minName,
      relPath: `${kind}/${minName}`,
      rawPath,
      minPath
    });
  }
  return outputs;
}

function logMinifyStats(outputs, kind) {
  let totalRaw = 0;
  let totalMin = 0;
  for (const item of outputs) {
    const rawBytes = fs.statSync(item.rawPath).size;
    const minBytes = fs.statSync(item.minPath).size;
    totalRaw += rawBytes;
    totalMin += minBytes;
    const pct = rawBytes ? (((rawBytes - minBytes) / rawBytes) * 100).toFixed(1) : '0.0';
    console.log(
      `Minify ${kind.toUpperCase().padEnd(3)} ${item.sourceName.padEnd(30)} ${(rawBytes / 1024).toFixed(1)} KiB -> ${(minBytes / 1024).toFixed(1)} KiB (-${pct}%)`
    );
  }
  const totPct = totalRaw ? (((totalRaw - totalMin) / totalRaw) * 100).toFixed(1) : '0.0';
  console.log(
    `Total  ${kind.toUpperCase().padEnd(3)}: ${(totalRaw / 1024).toFixed(1)} KiB -> ${(totalMin / 1024).toFixed(1)} KiB (-${totPct}%)\n`
  );
}

function collectMinifiedHashes(baseDocsDir) {
  const hashMap = new Map();
  const scanDir = (subDir, ext) => {
    const fullDir = path.join(baseDocsDir, subDir);
    if (!fs.existsSync(fullDir)) return;
    for (const entry of fs.readdirSync(fullDir)) {
      if (!entry.endsWith(ext)) continue;
      const fullPath = path.join(fullDir, entry);
      if (!fs.statSync(fullPath).isFile()) continue;
      const relPath = `${subDir}/${entry}`;
      hashMap.set(relPath, sha256Short(fs.readFileSync(fullPath)));
    }
  };
  scanDir('css', '.min.css');
  scanDir('js', '.min.js');
  return hashMap;
}

const LOCAL_MIN_ASSET_RE = /^((?:css|js)\/[A-Za-z0-9_.-]+\.min\.(?:css|js))(?:\?v=([^&\s"'<>]*))?$/i;
const LAZY_MANIFEST_DIV_RE = /(<div\b[^>]*\bid=(["'])pb-lazy-assets-manifest\2[^>]*>)([\s\S]*?)(<\/div>)/i;
const BUILD_VERSION_META_RE = /(<meta\b[^>]*\bname=(["'])pb-build-version\2[^>]*\bcontent=(["']))([^"']*)(\3[^>]*>)/i;
const BUILD_VERSION_META_ALT_RE = /(<meta\b[^>]*\bcontent=(["']))([^"']*)(\2[^>]*\bname=(["'])pb-build-version\5[^>]*>)/i;

function extractBuildVersionMeta(html) {
  const m1 = html.match(BUILD_VERSION_META_RE);
  if (m1) return m1[4].trim();
  const m2 = html.match(BUILD_VERSION_META_ALT_RE);
  if (m2) return m2[3].trim();
  return null;
}

function replaceBuildVersionMeta(html, newVersion) {
  if (BUILD_VERSION_META_RE.test(html)) {
    return html.replace(BUILD_VERSION_META_RE, `$1${newVersion}$5`);
  }
  if (BUILD_VERSION_META_ALT_RE.test(html)) {
    return html.replace(BUILD_VERSION_META_ALT_RE, `$1${newVersion}$4`);
  }
  return html;
}

function updateIndexHtmlHashes(html, assetHashes) {
  const parts = html.split(/(<!--[\s\S]*?-->)/g);
  let tagUpdates = 0;

  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(/<(link|script)\b([^>]*)>/gi, (fullTag, tagName, attrs) => {
      const updatedAttrs = attrs.replace(
        /\b(href|src)\s*=\s*(["'])((?:css|js)\/[A-Za-z0-9_.-]+\.min\.(?:css|js))(?:\?v=[^"'&\s]*)?\2/gi,
        (match, attrName, quote, relPath) => {
          const hash = assetHashes.get(relPath);
          if (!hash) return match;
          tagUpdates++;
          return `${attrName}=${quote}${relPath}?v=${hash}${quote}`;
        }
      );
      return `<${tagName}${updatedAttrs}>`;
    });
  }

  let nextHtml = parts.join('');
  let manifestUpdates = 0;

  nextHtml = nextHtml.replace(LAZY_MANIFEST_DIV_RE, (full, openTag, _q, innerRaw, closeTag) => {
    const useHtmlEntities = innerRaw.includes('&quot;');
    const decoded = decodeHtmlEntities(innerRaw.trim());
    let parsed;
    try {
      parsed = JSON.parse(decoded);
    } catch (err) {
      throw new Error(`Failed to parse #pb-lazy-assets-manifest JSON in docs/index.html: ${err.message}`);
    }
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val !== 'string') continue;
      const m = val.match(LOCAL_MIN_ASSET_RE);
      if (!m) continue;
      const relPath = m[1];
      const hash = assetHashes.get(relPath);
      if (!hash) continue;
      parsed[key] = `${relPath}?v=${hash}`;
      manifestUpdates++;
    }
    const serialized = JSON.stringify(parsed);
    const encoded = useHtmlEntities ? encodeHtmlEntitiesForManifest(serialized) : serialized;
    return `${openTag}${encoded}${closeTag}`;
  });

  return { html: nextHtml, tagUpdates, manifestUpdates };
}

function computeSiteBuildVersion(assetHashes, updatedHtml) {
  const parts = [];
  for (const f of CSS_FILES) {
    const rel = `css/${f.slice(0, -'.css'.length)}.min.css`;
    parts.push(`${rel}:${assetHashes.get(rel) || 'missing'}`);
  }
  for (const f of JS_FILES) {
    const rel = `js/${f.slice(0, -'.js'.length)}.min.js`;
    parts.push(`${rel}:${assetHashes.get(rel) || 'missing'}`);
  }
  for (const rel of EXTRA_BUILD_VERSION_FILES) {
    const fullPath = path.join(docsDir, rel);
    if (fs.existsSync(fullPath)) {
      parts.push(`${rel}:${sha256Short(fs.readFileSync(fullPath))}`);
    }
  }
  const normalizedHtml = replaceBuildVersionMeta(updatedHtml, '');
  parts.push(`index.html:${sha256Short(Buffer.from(normalizedHtml, 'utf8'))}`);
  return sha256Short(Buffer.from(parts.join(':'), 'utf8'));
}

function auditCssFiles() {
  const keyframeMap = new Map();
  let stylesImportantCount = 0;

  for (const f of CSS_FILES) {
    const rawPath = path.join(cssDir, f);
    if (!fs.existsSync(rawPath)) continue;
    const text = fs.readFileSync(rawPath, 'utf8');
    if (f === 'styles.css') {
      stylesImportantCount = (text.match(/!important/gi) || []).length;
    }
    const lines = text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const rx = /@keyframes\s+([A-Za-z0-9_-]+)/g;
      let m;
      while ((m = rx.exec(line))) {
        const name = m[1];
        if (!keyframeMap.has(name)) keyframeMap.set(name, []);
        keyframeMap.get(name).push(`${f}:${idx + 1}`);
      }
    });
  }

  const duplicates = [...keyframeMap.entries()].filter(([, locs]) => locs.length > 1);
  console.log(
    `CSS Audit: styles.css !important count = ${stylesImportantCount} | unique @keyframes = ${keyframeMap.size} | duplicate @keyframes = ${duplicates.length}`
  );
  if (duplicates.length > 0) {
    console.warn('WARNING: Duplicate @keyframes detected across CSS_FILES:');
    for (const [name, locs] of duplicates) {
      console.warn(`  - @keyframes ${name}: ${locs.join(', ')}`);
    }
    if (strictMode) {
      process.exitCode = 1;
      throw new Error(`CSS Audit failed (--strict): ${duplicates.length} duplicate @keyframes found.`);
    }
  }
}

async function runBuildMode() {
  // Run CSS then JS sequentially to avoid concurrent npx cache races on fresh CI runners.
  const cssOutputs = await minifyBatchToDir(cssDir, cssDir, CSS_FILES, 'css', emitSourceMaps);
  logMinifyStats(cssOutputs, 'css');

  const jsOutputs = await minifyBatchToDir(jsDir, jsDir, JS_FILES, 'js', emitSourceMaps);
  logMinifyStats(jsOutputs, 'js');

  if (!emitSourceMaps) {
    const leftoverMaps = findFilesRecursive(docsDir, (_full, name) => name.endsWith('.map'));
    for (const mapFile of leftoverMaps) {
      fs.unlinkSync(mapFile);
    }
  }

  const assetHashes = collectMinifiedHashes(docsDir);

  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Missing docs/index.html at ${indexHtmlPath}`);
  }
  const originalHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  const { html: hashedHtml, tagUpdates, manifestUpdates } = updateIndexHtmlHashes(originalHtml, assetHashes);
  const siteBuildVersion = computeSiteBuildVersion(assetHashes, hashedHtml);
  const stampedHtml = replaceBuildVersionMeta(hashedHtml, siteBuildVersion);

  fs.writeFileSync(indexHtmlPath, stampedHtml, 'utf8');

  const versionPayload = JSON.stringify({
    version: siteBuildVersion,
    builtAtUtc: new Date().toISOString()
  });
  fs.writeFileSync(versionJsonPath, versionPayload, 'utf8');

  console.log(
    `Hashes : updated ${tagUpdates} <link>/<script> refs and ${manifestUpdates} lazy-manifest entries in docs/index.html`
  );
  console.log(`Build  : version ${siteBuildVersion} -> docs/index.html & docs/version.json`);

  auditCssFiles();
}

async function runCheckMode() {
  const failures = [];

  // 1. Verify zero .map files exist anywhere inside docs/
  const mapFiles = findFilesRecursive(docsDir, (_full, name) => name.endsWith('.map'));
  for (const mapFile of mapFiles) {
    failures.push(`Forbidden source map found in docs/: ${path.relative(repoRoot, mapFile)}`);
  }

  // 2. Minify CSS and JS into a temporary directory under os.tmpdir()
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ppb-minify-check-'));
  const tmpCssDir = path.join(tmpRoot, 'css');
  const tmpJsDir = path.join(tmpRoot, 'js');
  const expectedHashes = new Map();

  try {
    const cssOutputs = await minifyBatchToDir(cssDir, tmpCssDir, CSS_FILES, 'css', false);
    const jsOutputs = await minifyBatchToDir(jsDir, tmpJsDir, JS_FILES, 'js', false);

    const allOutputs = [
      ...cssOutputs.map((o) => ({ ...o, diskPath: path.join(cssDir, o.minName) })),
      ...jsOutputs.map((o) => ({ ...o, diskPath: path.join(jsDir, o.minName) }))
    ];

    // 3. Compare every generated .min.css / .min.js byte-for-byte against docs/
    for (const item of allOutputs) {
      const expectedBuf = fs.readFileSync(item.minPath);
      const expectedHash = sha256Short(expectedBuf);
      expectedHashes.set(item.relPath, expectedHash);

      if (!fs.existsSync(item.diskPath)) {
        failures.push(`Missing minified file on disk: docs/${item.relPath}`);
        continue;
      }
      const actualBuf = fs.readFileSync(item.diskPath);
      if (Buffer.compare(expectedBuf, actualBuf) !== 0) {
        failures.push(
          `Out-of-sync minified file: docs/${item.relPath} (disk: ${actualBuf.length} bytes [${sha256Short(actualBuf)}], expected: ${expectedBuf.length} bytes [${expectedHash}])`
        );
      }
    }

    // Also include any other .min.css/.min.js files on disk for hash lookups if referenced in HTML
    for (const [relPath, hash] of collectMinifiedHashes(docsDir).entries()) {
      if (!expectedHashes.has(relPath)) {
        expectedHashes.set(relPath, hash);
      }
    }

    // 4. Verify every ?v=<hash> in docs/index.html (<link>, <script>, and #pb-lazy-assets-manifest)
    if (!fs.existsSync(indexHtmlPath)) {
      failures.push('Missing docs/index.html');
    } else {
      const html = fs.readFileSync(indexHtmlPath, 'utf8');
      const noComments = html.replace(/<!--[\s\S]*?-->/g, '');

      // Check <link> and <script> references
      const tagRe = /<(link|script)\b([^>]*)>/gi;
      let tagMatch;
      let checkedTagRefs = 0;
      while ((tagMatch = tagRe.exec(noComments))) {
        const attrs = tagMatch[2];
        const attrRe = /\b(href|src)\s*=\s*(["'])([^"']+)\2/gi;
        let attrMatch;
        while ((attrMatch = attrRe.exec(attrs))) {
          const rawUrl = attrMatch[3].trim();
          const m = rawUrl.match(LOCAL_MIN_ASSET_RE);
          if (!m) continue;
          checkedTagRefs++;
          const relPath = m[1];
          const actualHash = m[2] || '';
          const expectedHash = expectedHashes.get(relPath);
          if (!expectedHash) {
            failures.push(`docs/index.html references missing local asset: ${relPath}`);
          } else if (actualHash !== expectedHash) {
            failures.push(
              `Hash mismatch in docs/index.html tag for ${relPath}: found ?v=${actualHash || '(none)'}, expected ?v=${expectedHash}`
            );
          }
        }
      }

      if (checkedTagRefs === 0) {
        failures.push('No local .min.css or .min.js <link>/<script> references found in docs/index.html');
      }

      // Check #pb-lazy-assets-manifest JSON
      const manifestMatch = noComments.match(LAZY_MANIFEST_DIV_RE);
      if (!manifestMatch) {
        failures.push('Missing <div hidden id="pb-lazy-assets-manifest"> in docs/index.html');
      } else {
        const decoded = decodeHtmlEntities(manifestMatch[3].trim());
        let manifestObj;
        try {
          manifestObj = JSON.parse(decoded);
        } catch (err) {
          failures.push(`Invalid JSON in #pb-lazy-assets-manifest: ${err.message}`);
        }
        if (manifestObj && typeof manifestObj === 'object') {
          for (const [key, val] of Object.entries(manifestObj)) {
            if (typeof val !== 'string') continue;
            const m = val.match(LOCAL_MIN_ASSET_RE);
            if (!m) continue;
            const relPath = m[1];
            const actualHash = m[2] || '';
            const expectedHash = expectedHashes.get(relPath);
            if (!expectedHash) {
              failures.push(`#pb-lazy-assets-manifest["${key}"] references missing local asset: ${relPath}`);
            } else if (actualHash !== expectedHash) {
              failures.push(
                `Hash mismatch in #pb-lazy-assets-manifest["${key}"] for ${relPath}: found ?v=${actualHash || '(none)'}, expected ?v=${expectedHash}`
              );
            }
          }
        }
      }

      // Check pb-build-version meta vs docs/version.json (ignoring builtAtUtc)
      const metaVersion = extractBuildVersionMeta(noComments);
      if (!metaVersion) {
        failures.push('Missing <meta name="pb-build-version" content="..."> in docs/index.html');
      }
      if (!fs.existsSync(versionJsonPath)) {
        failures.push('Missing docs/version.json');
      } else {
        try {
          const verObj = JSON.parse(fs.readFileSync(versionJsonPath, 'utf8'));
          const jsonVersion = verObj && typeof verObj.version === 'string' ? verObj.version.trim() : '';
          if (!jsonVersion) {
            failures.push('docs/version.json is missing a valid "version" string');
          } else if (metaVersion && jsonVersion !== metaVersion) {
            failures.push(
              `Build version mismatch: docs/index.html pb-build-version="${metaVersion}" !== docs/version.json version="${jsonVersion}"`
            );
          }
        } catch (err) {
          failures.push(`Invalid JSON in docs/version.json: ${err.message}`);
        }
      }
    }

    auditCssFiles();
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  if (failures.length > 0) {
    console.error(`\n[FAIL] minify-assets --check found ${failures.length} issue(s):`);
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    console.error('\nRun "node tools/minify-assets.mjs" to regenerate minified assets and sync hashes.');
    process.exit(1);
  }

  console.log(
    `[OK] minify-assets --check passed (${CSS_FILES.length} CSS + ${JS_FILES.length} JS byte-identical, all HTML & lazy-manifest hashes synced, 0 .map files).`
  );
}

async function main() {
  if (checkMode) {
    await runCheckMode();
  } else {
    await runBuildMode();
  }
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
