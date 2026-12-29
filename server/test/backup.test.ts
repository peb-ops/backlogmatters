import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { openDb } from '../src/db';
import { Store } from '../src/store';

let root: string;
let temp: string;
let db: ReturnType<typeof openDb>;
let store: Store;
let server: http.Server;
let url: string;
let itemId: number;
const data = Buffer.alloc(8 * 1024 * 1024, 'file');

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-test-'));
  // A folder of its own, so other tests cannot put a backup there. The dot is what some systems have in theirs.
  temp = path.join(root, '.temp');
  fs.mkdirSync(temp);
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
  db = openDb(path.join(root, 'live.db'));
  store = new Store(db);
  const user = store.localUser();
  const projectId = store.createProject({ name: 'Backup', key: 'BAK', ownerId: user.id });
  itemId = store.createItem(projectId, { title: 'With files' }, user.id);
  for (const n of [1, 2, 3, 4]) store.createAttachment(itemId, user.id, `${n}.bin`, data);
  server = createApp(store, { accounts: false }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/backup`;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const emptied = () => vi.waitFor(() => expect(fs.readdirSync(temp)).toEqual([]), { timeout: 5000 });

it('sends a complete database with the files in it, and cleans up', async () => {
  const res = await fetch(url);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/octet-stream');
  expect(res.headers.get('cache-control')).toBe('no-store');
  const file = path.join(root, 'copy.db');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const copyDb = openDb(file);
  const copy = new Store(copyDb);
  const files = copy.listAttachments(itemId);
  expect(files.map((f) => f.name)).toEqual(['1.bin', '2.bin', '3.bin', '4.bin']);
  expect(copy.attachmentData(files[3].id).equals(data)).toBe(true);
  copyDb.close();
  await emptied();
});

it('removes the temporary file when the download is cancelled', async () => {
  await new Promise<void>((resolve, reject) => {
    const req = http.get(url, (res) =>
      res.once('data', () => {
        expect(fs.readdirSync(temp)).toHaveLength(1);
        req.destroy();
        resolve();
      }),
    );
    req.once('error', reject);
  });
  await emptied();
});

it('removes it when the client leaves before the backup is ready', async () => {
  const real = store.backup.bind(store);
  let left!: () => void;
  const clientLeft = new Promise<void>((resolve) => (left = resolve));
  const backup = vi.spyOn(store, 'backup').mockImplementation(async (file) => {
    await real(file);
    await clientLeft;
  });
  const req = http.get(url);
  req.on('error', () => {});
  await vi.waitFor(() => expect(backup).toHaveBeenCalled());
  req.destroy();
  const connections = () => new Promise((resolve) => server.getConnections((_err, n) => resolve(n)));
  await vi.waitFor(async () => expect(await connections()).toBe(0));
  left();
  await emptied();
});

it('reports a failed backup and cleans up', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(store, 'backup').mockRejectedValue(new Error('disk full'));
  const res = await fetch(url);
  expect([res.status, await res.json()]).toEqual([500, { error: 'Something went wrong on the server' }]);
  await emptied();
});
