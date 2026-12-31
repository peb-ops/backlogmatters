// Browser tests: drives the built app in Edge (or Chrome) against throwaway databases.
// Run with `npm run test:ui`. Screenshots of every step go to test-results/ui/.
// `node test/ui/run.mjs ticket "<step>"` runs one step of the ticket suite, whose steps do not depend on each other.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { accounts } from './accounts.mjs';
import { design } from './design.mjs';
import { findBrowser, runner, startServer } from './harness.mjs';
import { singleUser } from './single-user.mjs';
import { ticket } from './ticket.mjs';

if (!fs.existsSync('dist/server.cjs')) {
  console.error('No build found. Run `npm run build` first.');
  process.exit(1);
}

const [onlySuite, onlyStep] = process.argv.slice(2);
// A run of one suite or step has its own folder, so it can run next to a full one.
const only = onlyStep ?? onlySuite;
const outDir = path.resolve('test-results', only ? `ui-${only.replace(/\W+/g, '_')}` : 'ui');
fs.rmSync(outDir, { recursive: true, force: true });
const browser = await chromium.launch({ executablePath: findBrowser(), headless: !process.env.BM_HEADED });
const results = [];

// Each suite has its own server, database and page, so they can run side by side.
async function runSuite(suite, flag, run, part = 0, parts = 1) {
  if (onlySuite && suite !== onlySuite) return;
  const server = await startServer({ accounts: flag });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const { step, results: suiteResults } = runner(page, outDir, suite);
  let count = 0;
  try {
    await run({ page, base: server.base, step: (name, ...rest) => count++ % parts === part && (!onlyStep || name === onlyStep) && step(name, ...rest), outDir });
  } finally {
    results.push(...suiteResults);
    await context.close();
    server.stop();
  }
}
await Promise.all([
  runSuite('single-user', false, singleUser),
  runSuite('accounts', true, accounts),
  // Independent steps, so shared out over two pages; a single step needs only its own part.
  runSuite('ticket', false, ticket, 0, 2),
  runSuite('ticket', false, ticket, 1, 2),
  runSuite('design', false, design, 0, 2),
  runSuite('design', false, design, 1, 2),
]);
await browser.close();

const failed = results.filter((r) => r.failure);
console.log(`\n${results.length - failed.length} of ${results.length} steps passed. Screenshots: ${path.relative(process.cwd(), outDir)}`);
process.exit(failed.length || !results.length ? 1 : 0);
