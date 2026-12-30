// A webhook receiver: node receiver.mjs <port> <ok|fail|silent> <secret>. GET answers with the requests so far.
// It checks signatures on its own, not with the code of the app.
import crypto from 'node:crypto';
import http from 'node:http';

const [port, kind, secret] = process.argv.slice(2);
const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
const got = [];
http
  .createServer((req, res) => {
    if (req.method === 'GET') return res.setHeader('Content-Type', 'application/json').end(JSON.stringify({ got }));
    let body = '';
    req.on('data', (c) => (body += c)).on('end', () => {
      const h = req.headers;
      const expected = crypto.createHmac('sha256', key).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${body}`).digest('base64');
      got.push({ id: h['webhook-id'], type: JSON.parse(body).type, signed: h['webhook-signature'] === `v1,${expected}` });
      if (kind !== 'silent') res.writeHead(kind === 'ok' ? 204 : 500).end();
    });
  })
  .listen(Number(port), '127.0.0.1');
