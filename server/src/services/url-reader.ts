import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { classifyIp } from '../lib/url-guard.js';
import { decodeEntities } from './search.js';

// Reads a web page for the chat's read_url tool. The URL comes from a model,
// so from whoever talks to it: only public addresses are ever contacted.
//
// - The hostname is resolved here and EVERY address must be public; the
//   connection is then pinned to the checked address (no second DNS lookup a
//   rebinding server could answer differently).
// - Redirects are followed by hand, up to MAX_REDIRECTS, each hop checked
//   the same way.
// - Bodies are capped (MAX_BYTES) and time-limited; only HTML, plain text and
//   JSON are read.

export const MAX_TEXT_CHARS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
/** Whole read, every hop and DNS lookup included. */
const TOTAL_TIMEOUT_MS = 20_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; victalejo-chat-reader/1)';

export class UrlReadError extends Error {}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface ReadUrlOptions {
  /** DNS resolution (tests inject one). */
  lookup?: (hostname: string) => Promise<ResolvedAddress[]>;
  /** Whether an address may be contacted (tests widen it). */
  isPublic?: (ip: string) => boolean;
  signal?: AbortSignal;
}

export interface ReadPage {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

const defaultLookup = async (hostname: string): Promise<ResolvedAddress[]> =>
  dns.lookup(hostname, { all: true, verbatim: true });

const defaultIsPublic = (ip: string): boolean => classifyIp(ip) === 'public';

function parseUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UrlReadError('La URL no es válida.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UrlReadError('Solo se pueden leer direcciones http o https.');
  }
  if (url.username || url.password) throw new UrlReadError('La URL no puede llevar usuario ni contraseña.');
  return url;
}

/** A promise that loses to the signal: DNS lookups take no AbortSignal. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      err => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

async function resolvePublic(url: URL, opts: ReadUrlOptions, signal: AbortSignal): Promise<ResolvedAddress> {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const isPublic = opts.isPublic ?? defaultIsPublic;
  if (host === 'localhost' || host.endsWith('.localhost')) throw new UrlReadError('Esa dirección no es pública.');
  let addresses: ResolvedAddress[];
  if (net.isIP(host)) {
    addresses = [{ address: host, family: net.isIP(host) }];
  } else {
    try {
      addresses = await abortable((opts.lookup ?? defaultLookup)(host), signal);
    } catch {
      throw new UrlReadError(`No se encontró el sitio ${host}.`);
    }
  }
  if (addresses.length === 0) throw new UrlReadError(`No se encontró el sitio ${host}.`);
  if (!addresses.every(a => isPublic(a.address))) throw new UrlReadError('Esa dirección no es pública.');
  return addresses[0];
}

interface RawResponse {
  status: number;
  location: string | null;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

function fetchPinned(url: URL, pinned: ResolvedAddress, signal: AbortSignal): Promise<RawResponse> {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      method: 'GET',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1' },
      signal,
      // Connect to the address that was checked, whatever DNS says now.
      lookup: (_hostname, options, callback) => {
        const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
        if (all) (callback as (err: null, addresses: ResolvedAddress[]) => void)(null, [pinned]);
        else (callback as (err: null, address: string, family: number) => void)(null, pinned.address, pinned.family);
      },
    }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      res.on('data', (chunk: Buffer) => {
        if (truncated) return;
        size += chunk.length;
        if (size > MAX_BYTES) {
          truncated = true;
          chunks.push(chunk.subarray(0, chunk.length - (size - MAX_BYTES)));
          res.destroy();
          finish();
          return;
        }
        chunks.push(chunk);
      });
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve({
          status: res.statusCode ?? 0,
          location: typeof res.headers.location === 'string' ? res.headers.location : null,
          contentType: String(res.headers['content-type'] ?? '').toLowerCase(),
          body: Buffer.concat(chunks),
          truncated,
        });
      };
      res.on('end', finish);
      res.on('error', err => { if (!done) reject(err); });
    });
    req.on('error', () => reject(new UrlReadError('No se pudo conectar con la página.')));
    req.end();
  });
}

const BLOCK_TAGS = /<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre)>|<br\s*\/?>/gi;

/** Readable text of an HTML document: title first, then the body text. */
export function htmlToText(html: string): string {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
  const body = html
    .replace(/<(script|style|noscript|svg|template|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(BLOCK_TAGS, '\n')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(body)
    .split('\n')
    .map(line => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  const cleanTitle = decodeEntities(title).replace(/\s+/g, ' ').trim();
  return cleanTitle && !text.startsWith(cleanTitle) ? `${cleanTitle}\n${text}` : text;
}

function decode(raw: RawResponse): { title: string; text: string } {
  const body = raw.body.toString('utf8');
  if (raw.contentType.includes('html') || raw.contentType === '') {
    const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '').replace(/\s+/g, ' ').trim();
    return { title, text: htmlToText(body) };
  }
  if (raw.contentType.startsWith('text/') || raw.contentType.includes('json')) return { title: '', text: body };
  throw new UrlReadError(`No puedo leer este tipo de contenido (${raw.contentType.split(';')[0]}).`);
}

export async function readUrl(rawUrl: string, opts: ReadUrlOptions = {}): Promise<ReadPage> {
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  try {
    return await readWithin(parseUrl(rawUrl), opts, signal);
  } catch (err) {
    if (deadline.aborted) throw new UrlReadError('La página tardó demasiado en responder.');
    throw err instanceof UrlReadError ? err : new UrlReadError('No se pudo leer la página.');
  }
}

async function readWithin(start: URL, opts: ReadUrlOptions, signal: AbortSignal): Promise<ReadPage> {
  let url = start;
  for (let hop = 0; ; hop++) {
    const pinned = await resolvePublic(url, opts, signal);
    const raw = await fetchPinned(url, pinned, signal);
    if (raw.status >= 300 && raw.status < 400 && raw.location) {
      if (hop >= MAX_REDIRECTS) throw new UrlReadError('La página redirige demasiadas veces.');
      url = parseUrl(new URL(raw.location, url).toString());
      continue;
    }
    if (raw.status >= 400) throw new UrlReadError(`La página respondió con un error ${raw.status}.`);
    const { title, text } = decode(raw);
    const truncated = raw.truncated || text.length > MAX_TEXT_CHARS;
    return { url: url.toString(), title, text: text.slice(0, MAX_TEXT_CHARS), truncated };
  }
}
