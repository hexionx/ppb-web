#!/usr/bin/env node
/**
 * tools/minify-assets.mjs
 *
 * Parallel esbuild minifier for docs/css/*.css and docs/js/*.js.
 * Emits *.min.css and *.min.js alongside readable sources (opt-in .map source maps via --sourcemap).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const cssDir = path.join(repoRoot, 'docs', 'css');
const jsDir = path.join(repoRoot, 'docs', 'js');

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
  'api.js',
  'app.js'
];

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

const emitSourceMaps = process.argv.includes('--sourcemap');

async function minifyBatch(dir, files, kind) {
  const outExt = kind === 'css' ? '.min.css' : '.min.js';
  const inExt = kind === 'css' ? '.css' : '.js';
  const commonArgs = [
    '--minify',
    ...(emitSourceMaps ? ['--sourcemap=external'] : []),
    '--charset=utf8',
    ...(kind === 'js' ? ['--target=es2018'] : []),
    `--out-extension:${inExt}=${outExt}`,
    `--outdir=${dir}`
  ];

  // Run one esbuild CLI invocation per batch with multiple entry points (single startup, parallel internal threads!)
  const entryPaths = files.map((f) => path.join(dir, f));
  for (const p of entryPaths) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing source asset for minification: ${p}`);
    }
  }

  await runEsbuild([...entryPaths, ...commonArgs]);

  if (!emitSourceMaps) {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith(outExt + '.map')) {
        fs.unlinkSync(path.join(dir, entry));
      }
    }
  }

  let totalRaw = 0;
  let totalMin = 0;
  for (const f of files) {
    const rawPath = path.join(dir, f);
    const minName = f.slice(0, -inExt.length) + outExt;
    const minPath = path.join(dir, minName);
    const mapPath = minPath + '.map';
    if (!fs.existsSync(minPath) || (emitSourceMaps && !fs.existsSync(mapPath))) {
      throw new Error(`Missing minified output${emitSourceMaps ? ' or source map' : ''} for ${f}`);
    }
    const rawBytes = fs.statSync(rawPath).size;
    const minBytes = fs.statSync(minPath).size;
    totalRaw += rawBytes;
    totalMin += minBytes;
    const pct = rawBytes ? (((rawBytes - minBytes) / rawBytes) * 100).toFixed(1) : '0.0';
    console.log(`Minify ${kind.toUpperCase().padEnd(3)} ${f.padEnd(30)} ${(rawBytes / 1024).toFixed(1)} KiB -> ${(minBytes / 1024).toFixed(1)} KiB (-${pct}%)`);
  }
  const totPct = totalRaw ? (((totalRaw - totalMin) / totalRaw) * 100).toFixed(1) : '0.0';
  console.log(`Total  ${kind.toUpperCase().padEnd(3)}: ${(totalRaw / 1024).toFixed(1)} KiB -> ${(totalMin / 1024).toFixed(1)} KiB (-${totPct}%)\n`);
}

function auditCssFiles() {
  const strictMode = process.argv.includes('--strict');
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
  console.log(`CSS Audit: styles.css !important count = ${stylesImportantCount} | unique @keyframes = ${keyframeMap.size} | duplicate @keyframes = ${duplicates.length}`);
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

async function main() {
  await Promise.all([
    minifyBatch(cssDir, CSS_FILES, 'css'),
    minifyBatch(jsDir, JS_FILES, 'js')
  ]);
  auditCssFiles();
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
