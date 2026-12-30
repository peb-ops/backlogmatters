import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDb } from '../src/db';
import { Store } from '../src/store';
import { sign, startWebhooks } from '../src/webhooks';

type Got = { path: string; headers: http.IncomingHttpHeaders; body: string };
let db: ReturnType<typeof openDb>;
let store: Store;
let userId: number;
let receiver: http.Server;
let base: string;
let got: Got[];
let answer: (path: string, res: http.ServerResponse) => void;
let stop: () => void;

const project = (key: string, path: string) => {
  const id = store.createProject({ key, name: key, ownerId: userId });
  store.setWebhook(id, base + path);
  return id;
};
const add = (projectId: number, title = 'Pay') => store.createItem(projectId, { title }, userId);
const events = () => db.prepare('SELECT attempts, result, next_at AS nextAt, sent_at AS sentAt FROM events ORDER BY id').all() as any[];
const start = (options = {}) => (stop = startWebhooks(store, { everyMs: 10, timeoutMs: 2000, retryMs: [10, 10], ...options }));

beforeEach(async () => {
  db = openDb(':memory:');
  store = new Store(db);
  userId = store.createUser({ username: 'mia', displayName: 'Mia', passwordHash: 'x', role: 'manager' }).id;
  got = [];
  answer = (_path, res) => res.end('ok');
  receiver = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      got.push({ path: req.url!, headers: req.headers, body });
      answer(req.url!, res);
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
});
afterEach(() => {
  stop?.();
  receiver.closeAllConnections();
  receiver.close();
});

it('signs as the Standard Webhooks example does', () => {
  // In two parts, because a complete one looks like a leaked Stripe secret to GitHub.
  const secret = 'whsec_' + 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  expect(sign(secret, 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}')).toBe(
    'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
  );
});

it('sends an event once, signed with the secret of the project', async () => {
  const id = project('ONE', '/hook');
  add(id);
  start();
  await vi.waitFor(() => expect(events()[0].sentAt).toBeTruthy());
  expect(got).toHaveLength(1);
  const { headers, body } = got[0];
  expect(JSON.parse(body)).toMatchObject({ type: 'item.created', data: { project: 'ONE', item: { title: 'Pay' } } });
  expect(headers['webhook-signature']).toBe(sign(store.getWebhook(id)!.secret, headers['webhook-id'] as string, Number(headers['webhook-timestamp']), body));
  expect(events()).toMatchObject([{ attempts: 1, result: 'HTTP 200', nextAt: null }]);
});

it('tries again with the same id, and stops after the last retry', async () => {
  answer = (_path, res) => res.writeHead(500).end();
  add(project('ONE', '/hook'));
  start();
  await vi.waitFor(() => expect(events()[0].nextAt).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(got).toHaveLength(3);
  expect(new Set(got.map((g) => g.headers['webhook-id'])).size).toBe(1);
  expect(events()).toMatchObject([{ attempts: 3, result: 'HTTP 500', sentAt: null }]);
});

it('does not follow a redirect', async () => {
  answer = (_path, res) => res.writeHead(307, { Location: `${base}/other` }).end();
  add(project('ONE', '/hook'));
  start({ retryMs: [] });
  await vi.waitFor(() => expect(events()[0].result).toBe('HTTP 307'));
  expect(got.map((g) => g.path)).toEqual(['/hook']);
  expect(events()[0].sentAt).toBeNull();
});

it('gives up on a silent receiver, which does not hold up another project', async () => {
  answer = (path, res) => path === '/fast' && res.end();
  add(project('SLOW', '/slow'));
  add(project('FAST', '/fast'));
  start({ timeoutMs: 1000, retryMs: [] });
  await vi.waitFor(() => expect(events()[1].sentAt).toBeTruthy(), 900);
  expect(events()[0].attempts).toBe(0);
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ result: 'No answer within 1 seconds', nextAt: null }), 3000);
});

it('records an address that cannot be reached or used', async () => {
  const id = project('ONE', '/hook');
  store.setWebhook(id, 'not an address');
  add(id);
  start({ retryMs: [] });
  await vi.waitFor(() => expect(events()[0]).toMatchObject({ attempts: 1, sentAt: null, nextAt: null }));
  expect(events()[0].result).toBeTruthy();
});

it('saves nothing without a webhook, and removing one drops what was waiting', () => {
  const id = store.createProject({ key: 'ONE', name: 'One', ownerId: userId });
  add(id);
  expect(events()).toEqual([]);
  store.setWebhook(id, base);
  const { secret } = store.getWebhook(id)!;
  store.setWebhook(id, `${base}/new`);
  expect(store.getWebhook(id)).toEqual({ url: `${base}/new`, secret });
  add(id);
  expect(events()).toHaveLength(1);
  store.setWebhook(id, null);
  expect(events()).toEqual([]);
});

it('drops finished deliveries after a week, but not ones still waiting', () => {
  const id = project('ONE', '/hook');
  for (const title of ['old', 'waiting', 'new']) add(id, title);
  const [old, waiting, fresh] = db.prepare('SELECT id FROM events ORDER BY id').pluck().all() as number[];
  db.prepare(`UPDATE events SET at = '2020-01-01T00:00:00.000Z' WHERE id IN (?, ?)`).run(old, waiting);
  store.recordDelivery(old, true, 'HTTP 200', null);
  store.recordDelivery(fresh, true, 'HTTP 200', null);
  expect(db.prepare('SELECT id FROM events ORDER BY id').pluck().all()).toEqual([waiting, fresh]);
});
