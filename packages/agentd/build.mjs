import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/agentd.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  // Runtime dependencies stay in node_modules; workspace shared types are erased.
  packages: 'external',
  logLevel: 'info',
});
