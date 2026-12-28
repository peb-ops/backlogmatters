// Builds the web client into dist/client and the server and the MCP server into
// one file each, dist/server.cjs and dist/mcp.cjs.
import { build as bundle } from 'esbuild';
import { build as buildClient } from 'vite';

// The same id goes into both halves; see shared/build.ts.
const define = { __BUILD_ID__: JSON.stringify(String(Date.now())) };

await buildClient({ define });

await bundle({
  define,
  entryPoints: { server: 'server/src/index.ts', mcp: 'server/src/mcp.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  // Native module: loaded from node_modules at run time.
  external: ['better-sqlite3'],
  logLevel: 'info',
});
