#!/usr/bin/env node
/**
 * tools/sync-icons.mjs
 *
 * Synchronizes window.PB_ICONS from docs/js/icons.js into static SVG assets:
 *   - docs/assets/icons/colored/<name>.svg
 *   - docs/assets/icons/currentColor/<name>.svg
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const iconsJsPath = path.join(repoRoot, 'docs', 'js', 'icons.js');
const coloredDir = path.join(repoRoot, 'docs', 'assets', 'icons', 'colored');
const currentColorDir = path.join(repoRoot, 'docs', 'assets', 'icons', 'currentColor');

const SEMANTIC_ICON_COLORS = {
  // 14 new Phase 5 Analytics, Reporting & CBT icons
  'score-histogram': '#0d9488',
  'scatter-time-score': '#0369a1',
  'reliability-alpha': '#047857',
  'distractor-alert': '#be123c',
  'psychometric-split': '#4338ca',
  'topic-blueprint': '#0f766e',
  'matrix-heatmap': '#0d9488',
  'cross-exam-trend': '#047857',
  'classroom-project': '#4338ca',
  'teaching-brief': '#0f766e',
  'student-report': '#0369a1',
  'export-csv': '#b45309',
  'privacy-curtain': '#334155',
  'reduced-motion': '#0f766e',
  // 20 previously missing icons
  'auto-save-cloud': '#047857',
  'back-arrow': '#334155',
  'bug-capture': '#be123c',
  'class-benchmark': '#0d9488',
  'crop-frame': '#0f766e',
  'drag-drop-upload': '#0369a1',
  'drag-handle': '#475569',
  'drag-reposition': '#334155',
  'eye-toggle': '#0369a1',
  'keyboard-shortcut': '#4338ca',
  'leaderboard': '#b45309',
  'mode-lockdown': '#be123c',
  'omr-sheet': '#0f766e',
  'orphan-cleanup': '#b45309',
  'pdf-annotate': '#0369a1',
  'q0-set-code': '#4338ca',
  'retake': '#0f766e',
  'score-exclude': '#be123c',
  'slip-verify': '#047857',
  'split-grip': '#475569'
};

function buildSvg(innerPaths, strokeColor) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${strokeColor}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">\n` +
    `  ${innerPaths}\n` +
    `</svg>\n`
  );
}

function main() {
  const src = fs.readFileSync(iconsJsPath, 'utf8');
  const ctx = { window: {}, document: { addEventListener() {} } };
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx);
  const icons = ctx.window && ctx.window.PB_ICONS;
  if (!icons || typeof icons !== 'object') {
    throw new Error('Could not parse window.PB_ICONS from docs/js/icons.js');
  }

  fs.mkdirSync(coloredDir, { recursive: true });
  fs.mkdirSync(currentColorDir, { recursive: true });

  const names = Object.keys(icons).sort();
  let createdColored = 0;
  let createdCurrent = 0;

  for (const name of names) {
    const inner = String(icons[name] || '').trim();
    const coloredPath = path.join(coloredDir, `${name}.svg`);
    const currentPath = path.join(currentColorDir, `${name}.svg`);

    if (!fs.existsSync(coloredPath)) {
      const color = SEMANTIC_ICON_COLORS[name] || '#0f766e';
      // Replace fill="currentColor" inside colored SVGs with the semantic stroke color so filled dots/rects match
      const coloredInner = inner.replace(/fill="currentColor"/g, `fill="${color}"`);
      fs.writeFileSync(coloredPath, buildSvg(coloredInner, color), 'utf8');
      createdColored++;
    }
    if (!fs.existsSync(currentPath)) {
      fs.writeFileSync(currentPath, buildSvg(inner, 'currentColor'), 'utf8');
      createdCurrent++;
    }
  }

  const finalColored = fs.readdirSync(coloredDir).filter(f => f.endsWith('.svg')).length;
  const finalCurrent = fs.readdirSync(currentColorDir).filter(f => f.endsWith('.svg')).length;
  console.log(`Sync Icons: PB_ICONS=${names.length} | created colored=${createdColored}, currentColor=${createdCurrent} | totals: colored=${finalColored}, currentColor=${finalCurrent}`);
  if (finalColored !== names.length || finalCurrent !== names.length) {
    throw new Error(`SVG count mismatch: PB_ICONS=${names.length}, colored=${finalColored}, currentColor=${finalCurrent}`);
  }
}

main();
