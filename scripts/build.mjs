import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const bundle = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
};

mkdirSync('dist/main', { recursive: true });
mkdirSync('dist/preload', { recursive: true });
mkdirSync('dist/renderer', { recursive: true });

await build({
  ...bundle,
  entryPoints: ['src/main/main.ts'],
  outfile: 'dist/main/main.js',
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron'],
});

await build({
  ...bundle,
  entryPoints: ['src/preload/preload.ts'],
  outfile: 'dist/preload/preload.js',
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron'],
});

await build({
  ...bundle,
  entryPoints: ['src/renderer/renderer.ts'],
  outfile: 'dist/renderer/renderer.js',
  platform: 'browser',
  target: 'chrome120',
  format: 'iife',
});

for (const file of ['index.html', 'styles.css']) {
  const target = `dist/renderer/${file}`;
  mkdirSync(dirname(target), { recursive: true });
  cpSync(`src/renderer/${file}`, target);
}
