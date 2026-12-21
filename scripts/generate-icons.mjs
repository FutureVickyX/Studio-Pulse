// Regenerates every raster icon from the SVG sources in apps/desktop/src-tauri/icons/source, which
// copy the Figma "Icon" frame (design file hYoXpJlZnbPSFuXDmvn1D6, node 2356:7711):
//   - the desktop app icons the bundle lists in tauri.conf.json (taskbar, Start menu, installer);
//   - the four tray state icons the Rust tray embeds (32 × 32);
//   - the workspace favicons in apps/web/public.
// Uses the Tauri CLI's `icon` command (SVG rendering included). Run: node scripts/generate-icons.mjs

import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const icons = join(root, 'apps/desktop/src-tauri/icons');
const source = join(icons, 'source');
const web = join(root, 'apps/web/public');
const tauri = join(root, 'node_modules/@tauri-apps/cli/tauri.js');

/** Runs `tauri icon` into a fresh temporary directory and copies the listed outputs. */
function generate(svg, extraArgs, copies) {
  const out = mkdtempSync(join(tmpdir(), 'studio-pulse-icons-'));
  try {
    execFileSync(process.execPath, [tauri, 'icon', svg, '-o', out, ...extraArgs], {
      cwd: join(root, 'apps/desktop'),
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (const [from, to] of copies) copyFileSync(join(out, from), to);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

mkdirSync(web, { recursive: true });

// Only the files tauri.conf.json's bundle lists (plus 64x64 and icon.png, which Tauri also reads).
generate(join(source, 'app-icon.svg'), [], [
  ['32x32.png', join(icons, '32x32.png')],
  ['64x64.png', join(icons, '64x64.png')],
  ['128x128.png', join(icons, '128x128.png')],
  ['128x128@2x.png', join(icons, '128x128@2x.png')],
  ['icon.ico', join(icons, 'icon.ico')],
  ['icon.png', join(icons, 'icon.png')],
  ['icon.ico', join(web, 'favicon.ico')],
]);
copyFileSync(join(source, 'app-icon.svg'), join(web, 'favicon.svg'));

for (const state of ['tracking', 'idle', 'standby', 'paused']) {
  generate(join(source, 'tray', `${state}.svg`), ['--png', '32'], [['32x32.png', join(icons, 'tray', `${state}.png`)]]);
}

generate(join(source, 'apple-touch-icon.svg'), ['--png', '180'], [['180x180.png', join(web, 'apple-touch-icon.png')]]);

console.log('Icons regenerated.');
