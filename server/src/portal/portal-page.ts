import type { PortalSettings } from '../lib/portal-settings.js';
import { PORTAL_STYLE } from './portal-style.js';

import { PORTAL_JS_VERSION } from './portal-script.js';

export { PORTAL_JS, PORTAL_JS_VERSION } from './portal-script.js';

// The public portal page (/portal). Server-rendered from the portal settings
// and the brand models; every operator-supplied string is HTML-escaped. Two
// views share the page: the landing (models, quick start, plans, sign-in) and
// the client's own area (usage, request history, playground, integration),
// both driven by portal.js, served same-origin because the CSP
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

interface Snippet {
  id: string;
  label: string;
  /** {ORIGIN}, {KEY} and {MODEL} are filled in by portal.js. */
  template: string;
}

export const SNIPPETS: readonly Snippet[] = [
  {
    id: 'curl',
    label: 'curl',
    template: `curl {ORIGIN}/v1/chat/completions \\
  -H "Authorization: Bearer {KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "{MODEL}", "messages": [{"role": "user", "content": "Hola"}]}'`,
  },
  {
    id: 'python',
    label: 'Python',
    template: `from openai import OpenAI

client = OpenAI(base_url="{ORIGIN}/v1", api_key="{KEY}")
reply = client.chat.completions.create(
    model="{MODEL}",
    messages=[{"role": "user", "content": "Hola"}],
)
print(reply.choices[0].message.content)`,
  },
  {
    id: 'node',
    label: 'Node.js',
    template: `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "{ORIGIN}/v1", apiKey: "{KEY}" });
const reply = await client.chat.completions.create({
  model: "{MODEL}",
  messages: [{ role: "user", content: "Hola" }],
});
console.log(reply.choices[0].message.content);`,
  },
  {
    id: 'env',
    label: 'Variables de entorno',
    template: `export OPENAI_BASE_URL="{ORIGIN}/v1"
export OPENAI_API_KEY="{KEY}"`,
  },
  {
    id: 'agents',
    label: 'Agentes de código',
    template: `# Claude Code
npx -y {ORIGIN}/cli/victalejo.tgz setup-claude --url {ORIGIN} --context-window 200k

# Codex, OpenCode, Cline, Aider… (lista completa)
npx -y {ORIGIN}/cli/victalejo.tgz list`,
  },
];

/** A tabbed set of code samples; `group` scopes its tabs in portal.js. */
function renderSnippets(group: string): string {
  const tabs = SNIPPETS.map((s, i) =>
    `<button type="button" role="tab" aria-selected="${i === 0}" data-tab="${s.id}">${escapeHtml(s.label)}</button>`).join('');
  const panels = SNIPPETS.map((s, i) => `
      <div class="code-wrap${i === 0 ? '' : ' hidden'}" data-panel="${s.id}">
        <pre><code data-template="${escapeHtml(s.template)}"></code></pre>
        <button type="button" class="btn sm copy" data-copy-snippet>Copiar</button>
      </div>`).join('');
  return `<div class="snippets" data-group="${group}"><div class="tabs" role="tablist">${tabs}</div>${panels}</div>`;
}

function renderModelCards(models: PortalModel[]): string {
  const list = models.length ? models : [{ id: 'auto', description: 'El servicio elige el mejor modelo disponible para cada petición.' }];
  return list.map(m => `
      <div class="card model-card">
        <div class="head"><code>${escapeHtml(m.id)}</code><button type="button" class="btn sm ghost" data-copy="${escapeHtml(m.id)}">Copiar</button></div>
        <p>${escapeHtml(m.description || '')}</p>
      </div>`).join('');
}

function renderLanding(settings: PortalSettings, models: PortalModel[]): string {
  const title = escapeHtml(settings.title);
  const plans = settings.plans
    ? `<section class="block" id="planes"><div class="wrap"><h2>Planes</h2><div class="prose">${textToParagraphs(settings.plans)}</div></div></section>`
    : '';
  const contact = settings.contact
    ? `<section class="block" id="contacto"><div class="wrap"><h2>Contacto</h2><div class="prose">${textToParagraphs(settings.contact)}</div></div></section>`
    : '';
  const heroSample = `curl {ORIGIN}/v1/chat/completions \\
  -H "Authorization: Bearer TU_CLAVE" \\
  -d '{"model": "{MODEL}",
       "messages": [{"role": "user",
                     "content": "Hola"}]}'`;

  return `
  <main id="landing">
    <div class="hero"><div class="wrap">
      <div class="hero-grid">
        <div>
          <span class="eyebrow"><span class="dot"></span>API compatible con OpenAI</span>
          <h1><span class="grad">${title}</span></h1>
          <p class="lead">${escapeHtml(settings.tagline)}</p>
          <div class="row">
            <a class="btn primary" href="#cuenta">Entrar a mi cuenta</a>
            <a class="btn" href="/chat">Abrir el chat</a>
            <a class="btn" href="#empezar">Cómo conectarse</a>
            <a class="btn ghost" href="/v1/docs">Referencia de la API →</a>
          </div>
        </div>
        <div class="terminal" aria-hidden="true">
          <div class="term-bar"><i></i><i></i><i></i></div>
          <pre><code data-template="${escapeHtml(heroSample)}"></code></pre>
        </div>
      </div>
      <div class="features">
        <div class="feature"><b>Tus herramientas de siempre</b><span>Funciona con los SDK y clientes de OpenAI, Anthropic, Gemini y Ollama: solo cambia la URL base y la clave.</span></div>
        <div class="feature"><b>Un modelo para cada tarea</b><span>Elige entre equilibrio, velocidad o máxima capacidad con el campo <code>model</code>.</span></div>
        <div class="feature"><b>Tu consumo a la vista</b><span>Consulta tus límites, tu historial de peticiones y prueba los modelos desde tu cuenta.</span></div>
      </div>
    </div></div>

    <section class="block" id="modelos"><div class="wrap">
      <h2>Modelos</h2>
      <p class="lead">Elige el modelo con el campo <code>model</code> de cada petición.</p>
      <div class="grid">${renderModelCards(models)}</div>
    </div></section>

    <section class="block" id="empezar"><div class="wrap">
      <h2>Empezar</h2>
      <p class="lead">Usa tu clave de API y esta dirección base: <code data-origin-text>/v1</code></p>
      ${renderSnippets('landing')}
    </div></section>

    ${plans}

    <section class="block" id="cuenta"><div class="wrap">
      <div class="card login-card">
        <h2>Mi cuenta</h2>
        <p class="muted small" style="margin:0 0 16px">Entra con tu clave de API para ver tu consumo, tu historial y probar los modelos. La clave se guarda solo en esta pestaña del navegador.</p>
        <form id="login" autocomplete="off">
          <input class="input mono" id="key" type="password" placeholder="Tu clave de API" aria-label="Tu clave de API" />
          <button class="btn primary" type="submit" style="width:100%;margin-top:10px">Entrar</button>
        </form>
        <div id="login-error" class="error hidden" role="alert"></div>
      </div>
    </div></section>

    ${contact}
  </main>`;
}

function renderApp(): string {
  return `
  <main id="app" class="app hidden"><div class="wrap">
    <div class="app-head">
      <h1 id="acct-name"></h1>
      <div class="meta">
        <span id="acct-status" class="pill"></span>
        <span id="acct-expiry" class="muted small"></span>
      </div>
      <span class="spacer"></span>
      <button id="logout" class="btn sm" type="button">Salir</button>
    </div>
    <div id="app-error" class="error hidden" role="alert"></div>

    <div class="app-tabs" role="tablist">
      <button type="button" role="tab" data-view="resumen" aria-selected="true">Resumen</button>
      <button type="button" role="tab" data-view="peticiones" aria-selected="false">Peticiones</button>
      <button type="button" role="tab" data-view="playground" aria-selected="false">Playground</button>
      <button type="button" role="tab" data-view="integracion" aria-selected="false">Integración</button>
    </div>

    <div data-view-panel="resumen" class="stack">
      <div class="meters" id="meters"></div>
      <div class="card">
        <div class="chart-head">
          <h3 class="panel-title" style="margin:0">Tokens por día</h3>
          <span class="muted small" id="chart-total"></span>
        </div>
        <div class="chart" id="chart"></div>
        <div class="chart-axis"><span id="chart-from"></span><span id="chart-to"></span></div>
      </div>
      <div class="card">
        <h3 class="panel-title">Modelos de tu clave</h3>
        <div class="row" id="acct-models"></div>
      </div>
    </div>

    <div data-view-panel="peticiones" class="hidden">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <span class="muted small">Tus peticiones más recientes. Las fechas están en tu hora local.</span>
        <button id="hist-refresh" class="btn sm" type="button">Actualizar</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr>
            <th>Fecha</th><th>Modelo</th><th>Tipo</th><th>Estado</th>
            <th class="num">Entrada</th><th class="num">Salida</th><th class="num">Latencia</th>
          </tr></thead>
          <tbody id="hist-body"></tbody>
        </table>
      </div>
      <div class="row" style="justify-content:center;margin-top:14px">
        <button id="hist-more" class="btn sm hidden" type="button">Cargar más</button>
      </div>
    </div>

    <div data-view-panel="playground" class="hidden">
      <div class="pg">
        <div class="side">
          <div><label for="pg-model">Modelo</label><select id="pg-model" class="input"></select></div>
          <div><label for="pg-system">Instrucciones (opcional)</label>
            <textarea id="pg-system" class="input" placeholder="Eres un asistente que responde en español…"></textarea></div>
          <div class="notice">Las pruebas usan tu clave y cuentan para tu consumo.</div>
          <button id="pg-clear" class="btn sm" type="button">Nueva conversación</button>
        </div>
        <div class="chat">
          <div class="messages" id="pg-messages">
            <div class="empty" id="pg-empty">Escribe un mensaje para probar el modelo.</div>
          </div>
          <form class="composer" id="pg-form">
            <textarea id="pg-input" class="input" rows="1" placeholder="Escribe un mensaje… (Enter envía, Shift+Enter salta de línea)"></textarea>
            <button id="pg-send" class="btn primary" type="submit">Enviar</button>
            <button id="pg-stop" class="btn hidden" type="button">Detener</button>
          </form>
        </div>
      </div>
    </div>

    <div data-view-panel="integracion" class="hidden stack">
      <div class="card">
        <h3 class="panel-title">Conexión</h3>
        <div class="kv">
          <span class="k">URL base</span>
          <div class="field"><code id="int-base"></code><button type="button" class="btn sm" id="int-base-copy">Copiar</button></div>
          <span class="k">Tu clave</span>
          <div class="field"><code id="int-key"></code>
            <button type="button" class="btn sm ghost" id="int-key-reveal">Mostrar</button>
            <button type="button" class="btn sm" id="int-key-copy">Copiar</button></div>
        </div>
      </div>
      <div class="card">
        <div class="row" style="justify-content:space-between">
          <h3 class="panel-title" style="margin:0">Ejemplos con tu clave</h3>
          <a class="small" href="/v1/docs">Referencia completa de la API →</a>
        </div>
        <p class="muted small" style="margin:6px 0 12px">Al copiar un ejemplo se copia con tu clave real, aunque en pantalla aparezca oculta.</p>
        ${renderSnippets('app')}
      </div>
      <div class="card danger-zone" id="rotate-box">
        <h3 class="panel-title">Regenerar la clave</h3>
        <p class="small muted" style="margin:0 0 12px">Crea una clave nueva. La actual deja de funcionar al instante, así que tendrás que cambiarla en tus aplicaciones.</p>
        <div class="row">
          <button id="rotate" class="btn danger" type="button">Regenerar clave</button>
          <button id="rotate-confirm" class="btn danger hidden" type="button">Sí, regenerar ahora</button>
          <button id="rotate-cancel" class="btn hidden" type="button">Cancelar</button>
        </div>
        <div id="newkey" class="newkey hidden">
          <div class="small muted">Tu clave nueva. Cópiala ahora: no se volverá a mostrar.</div>
          <div class="row" style="margin-top:6px"><code id="newkey-value"></code><button id="newkey-copy" class="btn sm" type="button">Copiar</button></div>
        </div>
      </div>
    </div>
  </div></main>`;
}

export function renderPortalPage(settings: PortalSettings, models: PortalModel[]): string {
  const title = escapeHtml(settings.title);
  const firstModel = escapeHtml(models[0]?.id ?? 'auto');
  const initial = escapeHtml(Array.from(settings.title.trim())[0]?.toUpperCase() ?? 'A');

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${escapeHtml(settings.tagline)}" />
  <style>${PORTAL_STYLE}</style>
</head>
<body data-default-model="${firstModel}">
  <header class="top"><div class="wrap">
    <a class="brand" href="/portal#inicio"><span class="logo">${initial}</span>${title}</a>
    <nav class="links">
      <a class="opt" href="/chat">Chat</a>
      <a class="opt" href="/portal#modelos">Modelos</a>
      <a class="opt" href="/portal#empezar">Empezar</a>
      ${settings.plans ? '<a class="opt" href="/portal#planes">Planes</a>' : ''}
      <a class="opt" href="/v1/docs">Documentación</a>
      <a class="btn sm primary" id="nav-account" href="#cuenta">Entrar</a>
    </nav>
  </div></header>
${renderLanding(settings, models)}
${renderApp()}
  <footer><div class="wrap"><span>${title}</span><span><a href="/v1/docs">API</a> · <a href="/portal#modelos">Modelos</a></span></div></footer>
  <script src="/portal/portal.js?v=${PORTAL_JS_VERSION}"></script>
</body>
</html>`;
}
