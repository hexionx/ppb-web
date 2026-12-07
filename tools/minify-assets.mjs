#!/usr/bin/env node
/**
 * tools/minify-assets.mjs
 *
 * Parallel esbuild minifier for docs/css/*.css and docs/js/*.js.
 * Emits *.min.css (+ .map) and *.min.js (+ .map) alongside readable sources.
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
  'pb_cma_cbt.css'
];

const JS_FILES = [
  'icons.js',
  'pb_notifications.js',
  'config.js',
  'drive-storage.js',
  'supabase-backend.js',
  'supabase-exams.js',
  'tuition-invoice.js',
  'exam-pdf-export.js',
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

async function minifyBatch(dir, files, kind) {
  const outExt = kind === 'css' ? '.min.css' : '.min.js';
  const inExt = kind === 'css' ? '.css' : '.js';
  const commonArgs = [
    '--minify',
    '--sourcemap=external',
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

  let totalRaw = 0;
  let totalMin = 0;
  for (const f of files) {
    const rawPath = path.join(dir, f);
    const minName = f.slice(0, -inExt.length) + outExt;
    const minPath = path.join(dir, minName);
    const mapPath = minPath + '.map';
    if (!fs.existsSync(minPath) || !fs.existsSync(mapPath)) {
      throw new Error(`Missing minified output or source map for ${f}`);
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

async function main() {
  await Promise.all([
    minifyBatch(cssDir, CSS_FILES, 'css'),
    minifyBatch(jsDir, JS_FILES, 'js')
  ]);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
