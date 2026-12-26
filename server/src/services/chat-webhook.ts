import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { classifyIp } from '../lib/url-guard.js';
import { NotPublicError, pinnedLookup, resolvePublic, UrlReadError, type ReadUrlOptions } from './url-reader.js';
import type { RunStatus } from './chat-tasks.js';

// Webhook deliveries of /chat scheduled tasks: the run's answer POSTed as
// JSON to the URL the user gave, signed with the task's secret.
//
// Signature (verify it before trusting a delivery):
//   x-chat-timestamp: <unix seconds>
//   x-chat-signature: sha256=<hex HMAC-SHA256(secret, `${timestamp}.${body}`)>
// Reject a delivery whose timestamp is more than a few minutes old.
//
// The URL comes from a user, so it is a way into the server's network: like
// read_url, only public addresses are contacted, the connection is pinned to
// the checked address, and redirects are not followed.

export const WEBHOOK_USER_AGENT = 'victalejo-chat-webhook/1';
const ATTEMPT_TIMEOUT_MS = 10_000;
/** Waits before each retry; a delivery makes at most RETRY_DELAYS_MS.length + 1 attempts. */
const RETRY_DELAYS_MS = [5_000, 30_000];
/** Longest answer sent; longer ones are cut and flagged. */
export const MAX_WEBHOOK_ANSWER = 100_000;

export interface WebhookPayload {
  type: 'task.run' | 'task.test';
  deliveryId: string;
  task: { id: number; name: string };
  run: {
    status: RunStatus;
    startedAt: string;
    finishedAt: string;
    conversationId: number | null;
    model: string | null;
  } | null;
  answer: string | null;
  answerTruncated: boolean;
  error: string | null;
  sources: Array<{ title: string; url: string }>;
}

export type DeliveryResult = { ok: true; status: number } | { ok: false; error: string };

export interface DeliveryOptions extends ReadUrlOptions {
  /** Retries after a network error, a 429 or a 5xx; 0 for a single attempt. */
  retries?: number;
  /** Waits between attempts (tests shorten them). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Why a webhook URL cannot be saved, or null when it can. Addresses are checked again on delivery. */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'La URL del webhook no es válida.';
  }
  if (url.protocol !== 'https:') return 'El webhook debe usar https.';
  if (url.username || url.password) return 'La URL del webhook no puede llevar usuario ni contraseña.';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return 'El webhook debe ser una dirección pública.';
  if (net.isIP(host) && classifyIp(host) !== 'public') return 'El webhook debe ser una dirección pública.';
  return null;
}

export function signatureOf(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function buildPayload(input: Omit<WebhookPayload, 'deliveryId' | 'answerTruncated'>): WebhookPayload {
  const long = (input.answer?.length ?? 0) > MAX_WEBHOOK_ANSWER;
  return {
    ...input,
    deliveryId: randomUUID(),
    answer: long ? input.answer!.slice(0, MAX_WEBHOOK_ANSWER) : input.answer,
    answerTruncated: long,
  };
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function postPinned(url: URL, opts: DeliveryOptions, headers: Record<string, string>, body: string, signal: AbortSignal): Promise<number> {
  return resolvePublic(url, opts, signal).then(pinned => new Promise<number>((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(url, {
      method: 'POST',
      headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) },
      signal,
      lookup: pinnedLookup(pinned),
    }, res => {
      // Only the status matters; the body is not read.
      resolve(res.statusCode ?? 0);
      res.destroy();
    });
    req.on('error', reject);
    req.end(body);
  }));
}

const retryable = (status: number): boolean => status === 429 || status >= 500;

/** POSTs the payload, signed; retries a failed attempt that may succeed later. */
export async function deliverWebhook(
  rawUrl: string,
  secret: string,
  payload: WebhookPayload,
  opts: DeliveryOptions = {},
): Promise<DeliveryResult> {
  // Saved URLs are https and public-looking (webhookUrlProblem, checked when
  // saved); the address it resolves to is checked here on every attempt.
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'La URL del webhook no es válida.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'El webhook debe usar https.' };
  const body = JSON.stringify(payload);
  const retries = opts.retries ?? RETRY_DELAYS_MS.length;
  const sleep = opts.sleep ?? defaultSleep;
  let error = '';
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
    const timestamp = Math.floor((opts.now ?? Date.now)() / 1000);
    const headers = {
      'content-type': 'application/json',
      'user-agent': WEBHOOK_USER_AGENT,
      'x-chat-event': payload.type,
      'x-chat-delivery': payload.deliveryId,
      'x-chat-timestamp': String(timestamp),
      'x-chat-signature': signatureOf(secret, timestamp, body),
    };
    const signal = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    try {
      const status = await postPinned(url, opts, headers, body, signal);
      if (status >= 200 && status < 300) return { ok: true, status };
      error = `El webhook respondió HTTP ${status}.`;
      if (!retryable(status)) break;
    } catch (err) {
      // An address that is not public will not become public: no retry.
      if (err instanceof NotPublicError) return { ok: false, error: 'El webhook debe ser una dirección pública.' };
      // A DNS failure may pass: retried like a refused connection.
      if (signal.aborted) error = 'El webhook no respondió a tiempo.';
      else if (err instanceof UrlReadError) error = err.message.replace('el sitio', 'el servidor del webhook');
      else error = 'No se pudo conectar con el webhook.';
    }
  }
  return { ok: false, error };
}
