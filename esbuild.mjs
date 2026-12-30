import { build } from 'esbuild';

await build({
  entryPoints: { extension: 'src/extension.ts', hook: 'src/hook/hook.ts' },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['vscode'],
  sourcemap: true,
});
