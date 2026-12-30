import { createHmac } from 'node:crypto';
import type { Delivery, Store } from './store';

const MINUTE = 60_000;
const DEFAULTS = {
  everyMs: 1000,
  timeoutMs: 10_000,
  /** How long to wait after each failed attempt. After the last one the event is given up on. */
  retryMs: [1 * MINUTE, 5 * MINUTE, 30 * MINUTE, 120 * MINUTE],
};

/** The signature of the Standard Webhooks format (standardwebhooks.com), so receivers can check it with an existing library. */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

async function send(d: Delivery, timeoutMs: number): Promise<{ sent: boolean; result: string }> {
  // The id stays the same on a retry, so a receiver can skip an event it already has.
  const id = `evt_${d.id}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ type: d.type, timestamp: d.at, data: JSON.parse(d.payload) });
  try {
    const res = await fetch(d.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'BacklogMatters',
        'webhook-id': id,
        'webhook-timestamp': String(timestamp),
        'webhook-signature': sign(d.secret, id, timestamp, body),
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    // The answer is not used, and could be endless.
    res.body?.cancel().catch(() => {});
    return { sent: res.ok, result: `HTTP ${res.status}` };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    return { sent: false, result: e.name === 'TimeoutError' ? `No answer within ${timeoutMs / 1000} seconds` : (e.cause?.code ?? e.message) };
  }
}

/** Sends saved events in the background, one at a time per project, so a slow receiver only delays its own project. Returns how to stop. */
export function startWebhooks(store: Store, options: Partial<typeof DEFAULTS> = {}): () => void {
  const { everyMs, timeoutMs, retryMs } = { ...DEFAULTS, ...options };
  const busy = new Set<number>();
  let stopped = false;

  async function sendAll(projectId: number): Promise<void> {
    for (let d = store.nextDelivery(projectId); d && !stopped; d = store.nextDelivery(projectId)) {
      const { sent, result } = await send(d, timeoutMs);
      if (stopped) return;
      const wait = sent ? undefined : retryMs[d.attempts];
      store.recordDelivery(d.id, sent, result, wait == null ? null : new Date(Date.now() + wait).toISOString());
    }
  }

  const timer = setInterval(() => {
    try {
      for (const id of store.projectsToSend()) {
        if (busy.has(id)) continue;
        busy.add(id);
        sendAll(id)
          .catch((err) => console.error('Sending webhooks failed:', err))
          .finally(() => busy.delete(id));
      }
    } catch (err) {
      console.error('Sending webhooks failed:', err);
    }
  }, everyMs);

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
