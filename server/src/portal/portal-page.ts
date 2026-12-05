import type { PortalSettings } from '../lib/portal-settings.js';

// The public portal page (/portal). Server-rendered from the portal settings
// and the brand models; every operator-supplied string is HTML-escaped. The
// "Mi cuenta" area is driven by portal.js, served same-origin because the CSP
// (script-src 'self') blocks inline scripts.

export interface PortalModel {
  id: string;
  description: string;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain text → paragraphs: a blank line splits paragraphs, a newline is a line break. */
export function textToParagraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br />')}</p>`)
    .join('\n');
}

const STYLE = `
:root {
  --bg: #ffffff; --fg: #15181d; --muted: #5b6472; --border: #e3e7ee; --card: #f6f8fb;
  --accent: #5b3df5; --accent-fg: #ffffff; --ok: #1f883d; --warn: #b26b00; --bad: #cf222e; --code: #f0f2f7;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0c0e13; --fg: #e8ebf1; --muted: #949db0; --border: #232833; --card: #141821;
    --accent: #8b74ff; --accent-fg: #0c0e13; --ok: #3fb950; --warn: #d29922; --bad: #f85149; --code: #161a23;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
code, pre, input.key { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
a { color: var(--accent); }
.wrap { max-width: 980px; margin: 0 auto; padding: 0 24px; }
header.top { border-bottom: 1px solid var(--border); }
header.top .wrap { display: flex; align-items: center; gap: 16px; height: 60px; }
.brand { font-weight: 800; font-size: 19px; letter-spacing: -.01em; }
nav { margin-left: auto; display: flex; gap: 18px; font-size: 14px; }
nav a { color: var(--muted); text-decoration: none; }
nav a:hover { color: var(--fg); }
.hero { padding: 72px 0 48px; }
.hero h1 { font-size: clamp(32px, 6vw, 52px); line-height: 1.1; margin: 0 0 16px; letter-spacing: -.02em; }
.hero p { font-size: 19px; color: var(--muted); max-width: 640px; margin: 0 0 28px; }
.btn { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--border); background: var(--card);
  color: var(--fg); border-radius: 10px; padding: 10px 16px; font: inherit; font-size: 15px; cursor: pointer; text-decoration: none; }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); font-weight: 600; }
.btn.danger { color: var(--bad); }
.btn:disabled { opacity: .5; cursor: default; }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
section { padding: 36px 0; border-top: 1px solid var(--border); }
section h2 { font-size: 24px; margin: 0 0 6px; letter-spacing: -.01em; }
section > .wrap > p.lead { color: var(--muted); margin: 0 0 20px; }
.grid { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 16px 18px; }
.card h3 { margin: 0 0 4px; font-size: 16px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.card p { margin: 0; color: var(--muted); font-size: 14px; }
pre { background: var(--code); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; overflow-x: auto;
  font-size: 13px; line-height: 1.5; margin: 8px 0 0; }
.tabs { display: flex; gap: 6px; flex-wrap: wrap; }
.tabs button { border: 1px solid var(--border); background: transparent; color: var(--muted); border-radius: 999px;
  padding: 5px 12px; font: inherit; font-size: 13px; cursor: pointer; }
.tabs button[aria-selected="true"] { background: var(--fg); color: var(--bg); border-color: var(--fg); }
.prose p { margin: 0 0 12px; max-width: 720px; }
input.key { flex: 1 1 320px; min-width: 0; border: 1px solid var(--border); background: var(--bg); color: var(--fg);
  border-radius: 10px; padding: 10px 12px; font-size: 14px; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.error { color: var(--bad); margin-top: 10px; }
.hidden { display: none !important; }
.acct-head { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: baseline; margin-bottom: 16px; }
.acct-head h3 { margin: 0; font-size: 20px; }
.pill { border-radius: 999px; padding: 2px 10px; font-size: 12px; font-weight: 600; border: 1px solid currentColor; }
.pill.ok { color: var(--ok); } .pill.bad { color: var(--bad); }
.meters { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); margin-bottom: 18px; }
.meter .label { font-size: 13px; color: var(--muted); }
.meter .value { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.bar { height: 6px; border-radius: 999px; background: var(--border); overflow: hidden; margin-top: 6px; }
.bar > span { display: block; height: 100%; background: var(--accent); }
.bar.warn > span { background: var(--warn); } .bar.full > span { background: var(--bad); }
.chart { display: flex; align-items: flex-end; gap: 3px; height: 120px; padding: 8px 0 0; border-bottom: 1px solid var(--border); }
.chart span { flex: 1 1 0; background: var(--accent); border-radius: 3px 3px 0 0; min-height: 1px; opacity: .85; }
.chart span:hover { opacity: 1; }
.chart-axis { display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); margin-top: 4px; }
.newkey { background: var(--card); border: 1px solid var(--accent); border-radius: 12px; padding: 14px 16px; margin-top: 14px; }
.newkey code { word-break: break-all; font-size: 14px; }
footer { border-top: 1px solid var(--border); padding: 28px 0 48px; color: var(--muted); font-size: 14px; }
`;

export function renderPortalPage(settings: PortalSettings, models: PortalModel[]): string {
  const title = escapeHtml(settings.title);
  const firstModel = escapeHtml(models[0]?.id ?? 'auto');
  const modelCards = models.length
    ? models.map(m => `<div class="card"><h3>${escapeHtml(m.id)}</h3><p>${escapeHtml(m.description || '')}</p></div>`).join('\n')
    : '<div class="card"><h3>auto</h3><p>El servicio elige el mejor modelo disponible para cada petición.</p></div>';
  const plans = settings.plans
    ? `<section id="planes"><div class="wrap"><h2>Planes</h2><div class="prose">${textToParagraphs(settings.plans)}</div></div></section>`
    : '';
  const contact = settings.contact
    ? `<section id="contacto"><div class="wrap"><h2>Contacto</h2><div class="prose">${textToParagraphs(settings.contact)}</div></div></section>`
    : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${escapeHtml(settings.tagline)}" />
  <style>${STYLE}</style>
</head>
<body>
  <header class="top"><div class="wrap">
    <span class="brand">${title}</span>
    <nav>
      <a href="#modelos">Modelos</a>
      <a href="#empezar">Empezar</a>
      ${settings.plans ? '<a href="#planes">Planes</a>' : ''}
      <a href="#cuenta">Mi cuenta</a>
      <a href="/v1/docs">Documentación</a>
    </nav>
  </div></header>

  <main>
    <div class="hero"><div class="wrap">
      <h1>${title}</h1>
      <p>${escapeHtml(settings.tagline)}</p>
      <div class="row">
        <a class="btn primary" href="#cuenta">Mi cuenta</a>
        <a class="btn" href="#empezar">Cómo conectarse</a>
        <a class="btn" href="/v1/docs">Referencia de la API</a>
      </div>
    </div></div>

    <section id="modelos"><div class="wrap">
      <h2>Modelos</h2>
      <p class="lead">Elige el modelo con el campo <code>model</code> de cada petición.</p>
      <div class="grid">${modelCards}</div>
    </div></section>

    <section id="empezar"><div class="wrap">
      <h2>Empezar</h2>
      <p class="lead">Compatible con los clientes de OpenAI, Anthropic, Gemini y Ollama. Usa tu clave de API y esta dirección base: <code data-origin-text>/v1</code></p>
      <div class="tabs" role="tablist">
        <button type="button" role="tab" aria-selected="true" data-tab="curl">curl</button>
        <button type="button" role="tab" aria-selected="false" data-tab="python">Python</button>
        <button type="button" role="tab" aria-selected="false" data-tab="node">Node.js</button>
        <button type="button" role="tab" aria-selected="false" data-tab="agents">Agentes de código</button>
      </div>
      <pre data-panel="curl"><code data-origin>curl {ORIGIN}/v1/chat/completions \\
  -H "Authorization: Bearer TU_CLAVE" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${firstModel}", "messages": [{"role": "user", "content": "Hola"}]}'</code></pre>
      <pre data-panel="python" class="hidden"><code data-origin>from openai import OpenAI

client = OpenAI(base_url="{ORIGIN}/v1", api_key="TU_CLAVE")
reply = client.chat.completions.create(
    model="${firstModel}",
    messages=[{"role": "user", "content": "Hola"}],
)
print(reply.choices[0].message.content)</code></pre>
      <pre data-panel="node" class="hidden"><code data-origin>import OpenAI from "openai";

const client = new OpenAI({ baseURL: "{ORIGIN}/v1", apiKey: "TU_CLAVE" });
const reply = await client.chat.completions.create({
  model: "${firstModel}",
  messages: [{ role: "user", content: "Hola" }],
});
console.log(reply.choices[0].message.content);</code></pre>
      <pre data-panel="agents" class="hidden"><code data-origin># Claude Code
npx -y {ORIGIN}/cli/victalejo.tgz setup-claude --url {ORIGIN}

# Codex, OpenCode, Cline, Aider… (lista completa)
npx -y {ORIGIN}/cli/victalejo.tgz list</code></pre>
    </div></section>

    ${plans}

    <section id="cuenta"><div class="wrap">
      <h2>Mi cuenta</h2>
      <p class="lead">Consulta tu consumo, tus límites y los modelos de tu clave. La clave se guarda solo en esta pestaña del navegador.</p>
      <form id="login" class="row" autocomplete="off">
        <input class="key" id="key" type="password" placeholder="Tu clave de API" aria-label="Tu clave de API" />
        <button class="btn primary" type="submit">Entrar</button>
      </form>
      <div id="login-error" class="error hidden" role="alert"></div>

      <div id="account" class="hidden">
        <div class="acct-head">
          <h3 id="acct-name"></h3>
          <code id="acct-key" class="muted small"></code>
          <span id="acct-status" class="pill"></span>
          <span id="acct-expiry" class="muted small"></span>
          <button id="logout" class="btn" type="button" style="margin-left:auto">Salir</button>
        </div>
        <div class="meters" id="meters"></div>
        <h3 class="small muted" style="margin:18px 0 0">Tokens por día (últimos 30 días)</h3>
        <div class="chart" id="chart"></div>
        <div class="chart-axis"><span id="chart-from"></span><span id="chart-to"></span></div>
        <h3 class="small muted" style="margin:22px 0 8px">Modelos de tu clave</h3>
        <div class="row" id="acct-models"></div>
        <div id="rotate-box" style="margin-top:26px">
          <h3 class="small muted" style="margin:0 0 8px">Regenerar la clave</h3>
          <p class="small muted" style="margin:0 0 10px">Crea una clave nueva. La actual deja de funcionar al instante, así que tendrás que cambiarla en tus aplicaciones.</p>
          <div class="row">
            <button id="rotate" class="btn danger" type="button">Regenerar clave</button>
            <button id="rotate-confirm" class="btn danger hidden" type="button">Sí, regenerar ahora</button>
            <button id="rotate-cancel" class="btn hidden" type="button">Cancelar</button>
          </div>
          <div id="newkey" class="newkey hidden">
            <div class="small muted">Tu clave nueva. Cópiala ahora: no se volverá a mostrar.</div>
            <div class="row" style="margin-top:6px"><code id="newkey-value"></code><button id="newkey-copy" class="btn" type="button">Copiar</button></div>
          </div>
        </div>
      </div>
    </div></section>

    ${contact}
  </main>

  <footer><div class="wrap">${title} · <a href="/v1/docs">API</a></div></footer>
  <script src="/portal/portal.js"></script>
</body>
</html>`;
}

export const PORTAL_JS = `(() => {
  'use strict';
  const STORAGE = 'portal_key';
  const origin = location.origin;
  const $ = (id) => document.getElementById(id);
  const fmt = new Intl.NumberFormat('es');

  document.querySelectorAll('[data-origin]').forEach((el) => {
    el.textContent = el.textContent.split('{ORIGIN}').join(origin);
  });
  document.querySelectorAll('[data-origin-text]').forEach((el) => { el.textContent = origin + '/v1'; });

  document.querySelectorAll('[data-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.tab));
    });
  });

  function showError(text) {
    const box = $('login-error');
    box.textContent = text;
    box.classList.toggle('hidden', !text);
  }

  async function call(path, method) {
    const key = sessionStorage.getItem(STORAGE);
    const res = await fetch(path, { method: method || 'GET', headers: { Authorization: 'Bearer ' + key } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error((body.error && body.error.message) || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return body;
  }

  function meter(label, used, cap) {
    const wrap = document.createElement('div');
    wrap.className = 'meter';
    const l = document.createElement('div');
    l.className = 'label';
    l.textContent = label;
    const v = document.createElement('div');
    v.className = 'value';
    v.textContent = cap > 0 ? fmt.format(used) + ' / ' + fmt.format(cap) : fmt.format(used);
    wrap.append(l, v);
    if (cap > 0) {
      const ratio = Math.min(1, used / cap);
      const bar = document.createElement('div');
      bar.className = 'bar' + (ratio >= 1 ? ' full' : ratio >= 0.8 ? ' warn' : '');
      const fill = document.createElement('span');
      fill.style.width = (ratio * 100).toFixed(1) + '%';
      bar.append(fill);
      wrap.append(bar);
    } else {
      const s = document.createElement('div');
      s.className = 'small muted';
      s.textContent = 'Sin límite';
      wrap.append(s);
    }
    return wrap;
  }

  function render(me) {
    $('acct-name').textContent = me.name;
    $('acct-key').textContent = me.maskedKey;
    const status = $('acct-status');
    status.textContent = me.expired ? 'Caducada' : 'Activa';
    status.className = 'pill ' + (me.expired ? 'bad' : 'ok');
    $('acct-expiry').textContent = me.limits.expiresAt
      ? (me.expired ? 'Caducó el ' : 'Caduca el ') + new Date(me.limits.expiresAt).toLocaleString('es')
      : 'No caduca';

    const meters = $('meters');
    meters.replaceChildren(
      meter('Peticiones hoy', me.usage.today.requests, me.limits.dailyRequestCap),
      meter('Tokens hoy', me.usage.today.tokens, me.limits.dailyTokenCap),
      meter('Peticiones este mes', me.usage.month.requests, me.limits.monthlyRequestCap),
      meter('Tokens este mes', me.usage.month.tokens, me.limits.monthlyTokenCap),
    );

    const chart = $('chart');
    const max = Math.max(1, ...me.series.map((d) => d.tokens));
    chart.replaceChildren(...me.series.map((d) => {
      const bar = document.createElement('span');
      bar.style.height = Math.max(1, (d.tokens / max) * 100) + '%';
      bar.title = d.day + ': ' + fmt.format(d.tokens) + ' tokens, ' + fmt.format(d.requests) + ' peticiones';
      return bar;
    }));
    $('chart-from').textContent = me.series.length ? me.series[0].day : '';
    $('chart-to').textContent = me.series.length ? me.series[me.series.length - 1].day : '';

    const models = $('acct-models');
    models.replaceChildren(...(me.models.length ? me.models : [{ id: 'auto' }]).map((m) => {
      const c = document.createElement('code');
      c.className = 'pill';
      c.textContent = m.id;
      return c;
    }));

    $('rotate-box').classList.toggle('hidden', !me.canRotate);
    $('login').classList.add('hidden');
    $('account').classList.remove('hidden');
  }

  async function load() {
    try {
      showError('');
      render(await call('/portal/api/me'));
    } catch (err) {
      sessionStorage.removeItem(STORAGE);
      $('account').classList.add('hidden');
      $('login').classList.remove('hidden');
      showError(err.status === 401 ? 'Clave no válida o desactivada.' : 'No se pudo cargar tu cuenta: ' + err.message);
    }
  }

  $('login').addEventListener('submit', (event) => {
    event.preventDefault();
    const key = $('key').value.trim();
    if (!key) return;
    sessionStorage.setItem(STORAGE, key);
    $('key').value = '';
    load();
  });

  $('logout').addEventListener('click', () => {
    sessionStorage.removeItem(STORAGE);
    $('newkey').classList.add('hidden');
    $('account').classList.add('hidden');
    $('login').classList.remove('hidden');
  });

  function confirming(on) {
    $('rotate').classList.toggle('hidden', on);
    $('rotate-confirm').classList.toggle('hidden', !on);
    $('rotate-cancel').classList.toggle('hidden', !on);
  }
  $('rotate').addEventListener('click', () => confirming(true));
  $('rotate-cancel').addEventListener('click', () => confirming(false));
  $('rotate-confirm').addEventListener('click', async () => {
    $('rotate-confirm').disabled = true;
    try {
      const result = await call('/portal/api/rotate', 'POST');
      sessionStorage.setItem(STORAGE, result.key);
      $('newkey-value').textContent = result.key;
      $('newkey').classList.remove('hidden');
      confirming(false);
      await load();
    } catch (err) {
      showError('No se pudo regenerar la clave: ' + err.message);
    } finally {
      $('rotate-confirm').disabled = false;
    }
  });
  $('newkey-copy').addEventListener('click', () => {
    navigator.clipboard.writeText($('newkey-value').textContent || '').then(() => {
      $('newkey-copy').textContent = 'Copiada';
    });
  });

  if (sessionStorage.getItem(STORAGE)) load();
})();
`;
