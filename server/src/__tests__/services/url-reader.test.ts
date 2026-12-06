import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { htmlToText, readUrl, UrlReadError, type ReadUrlOptions } from '../../services/url-reader.js';

// The chat's read_url tool fetches pages a model (and so, indirectly, a user)
// asks for. It must never reach this machine, the LAN or cloud metadata, even
// through DNS or a redirect.

let server: http.Server;
let port: number;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Arepas</title><style>p{}</style></head><body><h1>Receta</h1><p>Harina &amp; agua</p><script>alert(1)</script></body></html>');
    } else if (req.url === '/to-private') {
      res.writeHead(302, { location: 'http://10.0.0.5/secret' });
      res.end();
    } else if (req.url === '/hop') {
      res.writeHead(301, { location: '/page' });
      res.end();
    } else if (req.url === '/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end('%PDF');
    } else if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('x'.repeat(3 * 1024 * 1024));
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('nope');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => { server.close(); });

// Treat this test's loopback server as a public host named site.test; every
// other address keeps the real classification.
const asPublicSite: ReadUrlOptions = {
  lookup: async host => (host === 'site.test' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.0.0.5', family: 4 }]),
  isPublic: ip => ip === '127.0.0.1',
};

describe('htmlToText', () => {
  it('keeps the title and readable text, drops scripts and styles, decodes entities', () => {
    const text = htmlToText('<title>Hola</title><style>a{}</style><p>Uno &amp; dos</p><script>x()</script><ul><li>tres</li></ul>');
    expect(text).toContain('Hola');
    expect(text).toContain('Uno & dos');
    expect(text).toContain('tres');
    expect(text).not.toMatch(/x\(\)|a\{\}/);
  });
});

describe('htmlToText on hostile markup', () => {
  it('stays fast on thousands of unclosed openers', () => {
    const started = performance.now();
    htmlToText('<script'.repeat(100_000));
    htmlToText('<a'.repeat(200_000));
    htmlToText('<!--'.repeat(200_000));
    htmlToText('<head><title>x'.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keeps text before an unclosed tag and finds a title inside head', () => {
    expect(htmlToText('<head><meta x><title>Hola &amp; adiós</title></head><p>Antes</p><script>nunca')).toBe('Hola & adiós\nAntes');
  });
});

describe('readUrl', () => {
  it('reads a public page as text', async () => {
    const page = await readUrl(`http://site.test:${port}/page`, asPublicSite);
    expect(page.title).toBe('Arepas');
    expect(page.text).toContain('Harina & agua');
    expect(page.text).not.toContain('alert');
  });

  it('follows a redirect to a public address', async () => {
    const page = await readUrl(`http://site.test:${port}/hop`, asPublicSite);
    expect(page.text).toContain('Receta');
  });

  it('refuses a redirect into a private address', async () => {
    await expect(readUrl(`http://site.test:${port}/to-private`, asPublicSite)).rejects.toBeInstanceOf(UrlReadError);
  });

  it('refuses loopback, private and metadata addresses with the real checks', async () => {
    for (const url of [
      `http://127.0.0.1:${port}/page`,
      'http://localhost/',
      'http://10.1.2.3/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
    ]) {
      await expect(readUrl(url)).rejects.toBeInstanceOf(UrlReadError);
    }
  });

  it('refuses a hostname that resolves to a private address', async () => {
    await expect(readUrl('http://evil.test/', { lookup: async () => [{ address: '192.168.1.1', family: 4 }] }))
      .rejects.toThrow(/pública/);
  });

  it('refuses other schemes and malformed urls', async () => {
    await expect(readUrl('file:///etc/passwd')).rejects.toBeInstanceOf(UrlReadError);
    await expect(readUrl('ftp://example.com/')).rejects.toBeInstanceOf(UrlReadError);
    await expect(readUrl('no es url')).rejects.toBeInstanceOf(UrlReadError);
  });

  it('refuses unsupported content types and http errors', async () => {
    await expect(readUrl(`http://site.test:${port}/pdf`, asPublicSite)).rejects.toThrow(/tipo/);
    await expect(readUrl(`http://site.test:${port}/missing`, asPublicSite)).rejects.toThrow(/404/);
  });

  it('stops reading at the size limit', async () => {
    const page = await readUrl(`http://site.test:${port}/big`, asPublicSite);
    expect(page.text.length).toBeLessThanOrEqual(20_001);
    expect(page.truncated).toBe(true);
  });
});
