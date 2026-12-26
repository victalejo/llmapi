import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { buildPayload, deliverWebhook, MAX_WEBHOOK_ANSWER, signatureOf, webhookUrlProblem } from '../../services/chat-webhook.js';

// Webhook deliveries of /chat scheduled tasks: signed, public addresses only.

interface Received {
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server | null = null;

afterEach(() => {
  server?.close();
  server = null;
});

/** A local receiver answering each delivery with the next status. */
async function receiver(statuses: number[]): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.statusCode = statuses.shift() ?? 200;
      res.end('ok');
    });
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  return { url: `http://hooks.example.com:${(server.address() as AddressInfo).port}/in`, received };
}

// The receiver is local; the test widens "public" to reach it, like the url-reader tests.
const toLocal = {
  lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  isPublic: () => true,
  sleep: async () => {},
};

const payload = () => buildPayload({
  type: 'task.run',
  task: { id: 7, name: 'Noticias' },
  run: { status: 'ok', startedAt: '2026-12-26T13:00:00.000Z', finishedAt: '2026-12-26T13:00:05.000Z', conversationId: 42, model: null },
  answer: 'Resumen del día',
  error: null,
  sources: [{ title: 'Diario', url: 'https://diario.example.com/' }],
});

describe('chat webhook', () => {
  it('accepts only public https URLs without credentials', () => {
    expect(webhookUrlProblem('https://hooks.example.com/x')).toBeNull();
    expect(webhookUrlProblem('http://hooks.example.com/x')).toMatch(/https/);
    expect(webhookUrlProblem('https://user:pw@hooks.example.com/x')).toMatch(/usuario/);
    expect(webhookUrlProblem('https://localhost/x')).toMatch(/pública/);
    expect(webhookUrlProblem('https://10.0.0.5/x')).toMatch(/pública/);
    expect(webhookUrlProblem('https://169.254.169.254/latest')).toMatch(/pública/);
    expect(webhookUrlProblem('nope')).toMatch(/válida/);
  });

  it('signs the timestamp and the body with the secret', () => {
    const expected = createHmac('sha256', 'whsec_x').update('1767000000.{"a":1}').digest('hex');
    expect(signatureOf('whsec_x', 1767000000, '{"a":1}')).toBe(`sha256=${expected}`);
  });

  it('cuts a long answer and says so', () => {
    const long = buildPayload({ type: 'task.test', task: { id: 1, name: 'x' }, run: null, answer: 'a'.repeat(MAX_WEBHOOK_ANSWER + 5), error: null, sources: [] });
    expect(long.answer).toHaveLength(MAX_WEBHOOK_ANSWER);
    expect(long.answerTruncated).toBe(true);
    expect(payload().answerTruncated).toBe(false);
  });

  it('POSTs the payload with a signature the receiver can verify', async () => {
    const { url, received } = await receiver([204]);
    const sent = payload();
    const result = await deliverWebhook(url, 'whsec_test', sent, { ...toLocal, now: () => 1_767_000_000_000 });
    expect(result).toEqual({ ok: true, status: 204 });
    expect(received).toHaveLength(1);
    const { headers, body } = received[0];
    expect(JSON.parse(body)).toEqual(sent);
    expect(headers['x-chat-event']).toBe('task.run');
    expect(headers['x-chat-delivery']).toBe(sent.deliveryId);
    expect(headers['x-chat-timestamp']).toBe('1767000000');
    expect(headers['x-chat-signature']).toBe(signatureOf('whsec_test', 1767000000, body));
    expect(headers['content-type']).toBe('application/json');
  });

  it('retries a server error, but not a refusal', async () => {
    const flaky = await receiver([503, 200]);
    expect(await deliverWebhook(flaky.url, 's', payload(), toLocal)).toEqual({ ok: true, status: 200 });
    expect(flaky.received).toHaveLength(2);
    server!.close();

    const refusing = await receiver([404, 200]);
    const result = await deliverWebhook(refusing.url, 's', payload(), toLocal);
    expect(result).toEqual({ ok: false, error: 'El webhook respondió HTTP 404.' });
    expect(refusing.received).toHaveLength(1);
  });

  it('never contacts an address that is not public', async () => {
    const { url, received } = await receiver([200]);
    const result = await deliverWebhook(url, 's', payload(), {
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
      sleep: async () => {},
    });
    expect(result).toEqual({ ok: false, error: 'El webhook debe ser una dirección pública.' });
    expect(received).toHaveLength(0);
  });

  it('retries a DNS lookup that failed', async () => {
    const { url, received } = await receiver([200]);
    let lookups = 0;
    const result = await deliverWebhook(url, 's', payload(), {
      ...toLocal,
      lookup: async () => {
        if (lookups++ === 0) throw Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' });
        return [{ address: '127.0.0.1', family: 4 }];
      },
    });
    expect(result).toEqual({ ok: true, status: 200 });
    expect(received).toHaveLength(1);
  });
});
