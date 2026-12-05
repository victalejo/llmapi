import { createHash } from 'node:crypto';

// Browser script of the public portal, served as /portal/portal.js (the CSP
// allows same-origin scripts only). Plain ES2017, no build step. Every value
// from the API is written with textContent, never as HTML.
//
// This is a TypeScript template literal: the script itself must not contain
// backticks or dollar-brace sequences.

export const PORTAL_JS = `(() => {
  'use strict';
  const STORAGE = 'portal_key';
  const origin = location.origin;
  const $ = (id) => document.getElementById(id);
  const fmt = new Intl.NumberFormat('es');
  const compact = new Intl.NumberFormat('es', { notation: 'compact', maximumFractionDigits: 1 });
  const defaultModel = document.body.dataset.defaultModel || 'auto';
  const TYPE_LABELS = { chat: 'Chat', embedding: 'Embeddings', moderation: 'Moderación', rerank: 'Rerank', search: 'Búsqueda',
    image: 'Imagen', audio: 'Audio', speech: 'Voz', transcription: 'Transcripción', video: 'Video' };
  const STATUS_LABELS = { success: ['Correcta', 'ok'], error: ['Error', 'bad'], canceled: ['Cancelada', 'warn'] };

  let me = null;
  let revealKey = false;
  let histBefore = null;
  let pgMessages = [];
  let pgAbort = null;
  // Bumped on sign-in, sign-out and "new conversation": a response that
  // arrives for an older generation is dropped instead of mixing sessions.
  let generation = 0;

  function storedKey() { return sessionStorage.getItem(STORAGE) || ''; }
  function masked(key) { return key.length > 12 ? key.slice(0, 8) + '…' + key.slice(-4) : '••••'; }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function copyText(text, button) {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(text).then(() => {
      if (!button) return;
      const before = button.textContent;
      button.textContent = 'Copiado';
      setTimeout(() => { button.textContent = before; }, 1400);
    });
  }

  // ---- Code samples -------------------------------------------------------
  function fill(template, key) {
    return template.split('{ORIGIN}').join(origin).split('{KEY}').join(key).split('{MODEL}').join(currentModel());
  }
  function currentModel() {
    return (me && me.models && me.models.length) ? me.models[0].id : defaultModel;
  }
  function renderSnippets() {
    const key = storedKey();
    document.querySelectorAll('[data-template]').forEach((code) => {
      const inApp = !!code.closest('#app');
      const shown = inApp && key ? (revealKey ? key : masked(key)) : 'TU_CLAVE';
      code.textContent = fill(code.dataset.template, shown);
    });
  }
  document.querySelectorAll('[data-origin-text]').forEach((node) => { node.textContent = origin + '/v1'; });
  document.querySelectorAll('.snippets').forEach((group) => {
    group.querySelectorAll('[data-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        group.querySelectorAll('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
        group.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.tab));
      });
    });
  });
  document.querySelectorAll('[data-copy-snippet]').forEach((button) => {
    button.addEventListener('click', () => {
      const code = button.parentElement.querySelector('[data-template]');
      const inApp = !!button.closest('#app');
      const key = inApp && storedKey() ? storedKey() : 'TU_CLAVE';
      copyText(fill(code.dataset.template, key), button);
    });
  });
  document.querySelectorAll('[data-copy]').forEach((button) => {
    button.addEventListener('click', () => copyText(button.dataset.copy, button));
  });

  // ---- API ----------------------------------------------------------------
  async function call(path, method) {
    const res = await fetch(path, { method: method || 'GET', headers: { Authorization: 'Bearer ' + storedKey() } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error((body.error && body.error.message) || ('HTTP ' + res.status));
      err.status = res.status;
      throw err;
    }
    return body;
  }
  function showError(id, text) {
    const box = $(id);
    box.textContent = text || '';
    box.classList.toggle('hidden', !text);
  }

  // ---- Views ----------------------------------------------------------------
  function showApp(on) {
    $('app').classList.toggle('hidden', !on);
    $('landing').classList.toggle('hidden', on);
    const nav = $('nav-account');
    nav.textContent = me ? 'Mi cuenta' : 'Entrar';
    nav.setAttribute('href', me ? '#app' : '#cuenta');
  }
  // Signed in, the landing links leave the account area without signing out.
  document.querySelectorAll('nav.links a.opt, .brand').forEach((link) => {
    link.addEventListener('click', () => { if (me) showApp(false); });
  });
  function selectView(name) {
    document.querySelectorAll('[data-view]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.view === name)));
    document.querySelectorAll('[data-view-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.viewPanel !== name));
    if (name === 'peticiones' && histBefore === null && !$('hist-body').children.length) loadHistory(true);
    if (name === 'playground') $('pg-input').focus();
  }
  document.querySelectorAll('[data-view]').forEach((tab) => {
    tab.addEventListener('click', () => selectView(tab.dataset.view));
  });

  // ---- Summary --------------------------------------------------------------
  function meter(label, used, cap) {
    const wrap = el('div', 'card meter');
    wrap.append(el('div', 'label', label));
    const value = el('div', 'value', fmt.format(used));
    if (cap > 0) value.append(el('small', null, ' / ' + fmt.format(cap)));
    wrap.append(value);
    if (cap > 0) {
      const ratio = Math.min(1, used / cap);
      const bar = el('div', 'bar' + (ratio >= 1 ? ' full' : ratio >= 0.8 ? ' warn' : ''));
      const fillBar = el('span');
      fillBar.style.width = (ratio * 100).toFixed(1) + '%';
      bar.append(fillBar);
      wrap.append(bar);
    } else {
      wrap.append(el('div', 'small faint', 'Sin límite'));
    }
    return wrap;
  }

  const tip = el('div', 'tip hidden');
  document.body.append(tip);
  function renderChart(series) {
    const chart = $('chart');
    const max = Math.max(1, ...series.map((d) => d.tokens));
    const total = series.reduce((sum, d) => sum + d.tokens, 0);
    chart.replaceChildren(...series.map((d) => {
      const bar = el('span', d.tokens ? '' : 'zero');
      bar.style.height = Math.max(2, (d.tokens / max) * 100) + '%';
      bar.addEventListener('mousemove', (event) => {
        tip.textContent = d.day + ' · ' + fmt.format(d.tokens) + ' tokens · ' + fmt.format(d.requests) + ' peticiones';
        tip.style.left = (event.clientX + 12) + 'px';
        tip.style.top = (event.clientY - 34) + 'px';
        tip.classList.remove('hidden');
      });
      bar.addEventListener('mouseleave', () => tip.classList.add('hidden'));
      return bar;
    }));
    $('chart-total').textContent = compact.format(total) + ' tokens en ' + series.length + ' días';
    $('chart-from').textContent = series.length ? series[0].day : '';
    $('chart-to').textContent = series.length ? series[series.length - 1].day : '';
  }

  function render() {
    $('acct-name').textContent = me.name;
    const status = $('acct-status');
    status.textContent = me.expired ? 'Caducada' : 'Activa';
    status.className = 'pill ' + (me.expired ? 'bad' : 'ok');
    $('acct-expiry').textContent = me.limits.expiresAt
      ? (me.expired ? 'Caducó el ' : 'Caduca el ') + new Date(me.limits.expiresAt).toLocaleString('es')
      : 'No caduca';
    $('meters').replaceChildren(
      meter('Peticiones hoy', me.usage.today.requests, me.limits.dailyRequestCap),
      meter('Tokens hoy', me.usage.today.tokens, me.limits.dailyTokenCap),
      meter('Peticiones este mes', me.usage.month.requests, me.limits.monthlyRequestCap),
      meter('Tokens este mes', me.usage.month.tokens, me.limits.monthlyTokenCap),
    );
    renderChart(me.series);
    const models = me.models.length ? me.models : [{ id: 'auto', description: '' }];
    $('acct-models').replaceChildren(...models.map((m) => {
      const chip = el('code', 'chip', m.id);
      if (m.description) chip.title = m.description;
      return chip;
    }));
    const select = $('pg-model');
    const previous = select.value;
    select.replaceChildren(...models.map((m) => {
      const option = el('option', null, m.id);
      option.value = m.id;
      return option;
    }));
    if (models.some((m) => m.id === previous)) select.value = previous;
    $('rotate-box').classList.toggle('hidden', !me.canRotate);
    $('int-base').textContent = origin + '/v1';
    renderKey();
    renderSnippets();
  }

  function renderKey() {
    const key = storedKey();
    $('int-key').textContent = revealKey ? key : masked(key);
    $('int-key-reveal').textContent = revealKey ? 'Ocultar' : 'Mostrar';
  }

  async function load() {
    try {
      showError('login-error', '');
      showError('app-error', '');
      me = await call('/portal/api/me');
      render();
      showApp(true);
    } catch (err) {
      if (err.status === 401) sessionStorage.removeItem(STORAGE);
      me = null;
      showApp(false);
      showError('login-error', err.status === 401 ? 'Clave no válida o desactivada.' : 'No se pudo cargar tu cuenta: ' + err.message);
    }
  }

  // ---- History --------------------------------------------------------------
  function historyRow(entry) {
    const tr = el('tr');
    const when = new Date(entry.createdAt.replace(' ', 'T') + 'Z');
    tr.append(el('td', null, isNaN(when) ? entry.createdAt : when.toLocaleString('es')));
    tr.append(el('td', 'mono', entry.model));
    tr.append(el('td', null, TYPE_LABELS[entry.type] || entry.type));
    const statusCell = el('td');
    const label = STATUS_LABELS[entry.status] || [entry.status, 'neutral'];
    statusCell.append(el('span', 'pill ' + label[1], label[0]));
    if (entry.message) statusCell.append(el('span', 'why', entry.message));
    tr.append(statusCell);
    tr.append(el('td', 'num', fmt.format(entry.inputTokens)));
    tr.append(el('td', 'num', fmt.format(entry.outputTokens)));
    tr.append(el('td', 'num', entry.latencyMs ? (entry.latencyMs / 1000).toFixed(2) + ' s' : '—'));
    return tr;
  }
  async function loadHistory(reset) {
    const body = $('hist-body');
    const more = $('hist-more');
    more.disabled = true;
    const gen = generation;
    try {
      const query = '?limit=25' + (!reset && histBefore ? '&before=' + histBefore : '');
      const page = await call('/portal/api/requests' + query);
      if (gen !== generation) return;
      if (reset) body.replaceChildren();
      body.append(...page.entries.map(historyRow));
      if (!body.children.length) {
        const td = el('td', 'empty', 'Aún no hay peticiones con esta clave.');
        td.colSpan = 7;
        const tr = el('tr');
        tr.append(td);
        body.append(tr);
      }
      histBefore = page.nextBefore;
      more.classList.toggle('hidden', !page.nextBefore);
    } catch (err) {
      showError('app-error', 'No se pudo cargar el historial: ' + err.message);
    } finally {
      more.disabled = false;
    }
  }
  $('hist-refresh').addEventListener('click', () => { histBefore = null; loadHistory(true); });
  $('hist-more').addEventListener('click', () => loadHistory(false));

  // ---- Playground -----------------------------------------------------------
  function pgAppend(role, text) {
    $('pg-empty').classList.add('hidden');
    const bubble = el('div', 'msg ' + role, text);
    $('pg-messages').append(bubble);
    $('pg-messages').scrollTop = $('pg-messages').scrollHeight;
    return bubble;
  }
  function pgBusy(on) {
    $('pg-send').classList.toggle('hidden', on);
    $('pg-stop').classList.toggle('hidden', !on);
    $('pg-input').disabled = on;
  }
  async function readError(res) {
    const body = await res.json().catch(() => ({}));
    return (body.error && body.error.message) || ('HTTP ' + res.status);
  }
  async function pgSend(text) {
    pgMessages = pgMessages.concat([{ role: 'user', content: text }]);
    pgAppend('user', text);
    const bubble = pgAppend('assistant', '…');
    const system = $('pg-system').value.trim();
    const messages = (system ? [{ role: 'system', content: system }] : []).concat(pgMessages);
    const started = performance.now();
    const gen = generation;
    pgAbort = new AbortController();
    pgBusy(true);
    let answer = '';
    let usage = null;
    try {
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        signal: pgAbort.signal,
        headers: { Authorization: 'Bearer ' + storedKey(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: $('pg-model').value, messages: messages, stream: true, stream_options: { include_usage: true } }),
      });
      if (!res.ok || !res.body) throw new Error(await readError(res));
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const handleLine = (line) => {
        const data = line.startsWith('data:') ? line.slice(5).trim() : '';
        if (!data || data === '[DONE]') return;
        let event;
        try { event = JSON.parse(data); } catch (_) { return; }
        if (event.error) throw new Error(event.error.message || 'Error del servicio');
        const delta = event.choices && event.choices[0] && event.choices[0].delta;
        if (delta && typeof delta.content === 'string' && gen === generation) {
          answer += delta.content;
          bubble.textContent = answer;
          $('pg-messages').scrollTop = $('pg-messages').scrollHeight;
        }
        if (event.usage) usage = event.usage;
      };
      let buffer = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split('\\n');
        buffer = lines.pop() || '';
        lines.forEach(handleLine);
      }
      // A stream that ends without a final newline still has its last event.
      (buffer + decoder.decode()).split('\\n').forEach(handleLine);
      if (gen !== generation) return;
      if (!answer) bubble.textContent = '(respuesta vacía)';
      pgMessages = pgMessages.concat([{ role: 'assistant', content: answer }]);
      const seconds = ((performance.now() - started) / 1000).toFixed(1) + ' s';
      const tokens = usage ? ' · ' + fmt.format(usage.prompt_tokens || 0) + ' + ' + fmt.format(usage.completion_tokens || 0) + ' tokens' : '';
      $('pg-messages').append(el('div', 'msg-meta', $('pg-model').value + ' · ' + seconds + tokens));
    } catch (err) {
      if (gen !== generation) return;
      if (err.name === 'AbortError') {
        bubble.textContent = answer || '(detenido)';
        // Keep turns alternating: a reply stopped before any text drops its question.
        pgMessages = answer
          ? pgMessages.concat([{ role: 'assistant', content: answer }])
          : pgMessages.slice(0, -1);
      } else {
        bubble.remove();
        pgMessages = pgMessages.slice(0, -1);
        pgAppend('error', 'No se pudo completar: ' + err.message);
      }
    } finally {
      if (gen === generation) {
        pgAbort = null;
        pgBusy(false);
        $('pg-input').focus();
      }
    }
  }
  $('pg-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = $('pg-input').value.trim();
    if (!text || pgAbort) return;
    $('pg-input').value = '';
    pgSend(text);
  });
  $('pg-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('pg-form').requestSubmit();
    }
  });
  $('pg-stop').addEventListener('click', () => { if (pgAbort) pgAbort.abort(); });
  function resetPlayground() {
    generation += 1;
    if (pgAbort) pgAbort.abort();
    pgAbort = null;
    pgBusy(false);
    pgMessages = [];
    $('pg-messages').replaceChildren($('pg-empty'));
    $('pg-empty').classList.remove('hidden');
  }
  $('pg-clear').addEventListener('click', resetPlayground);

  // ---- Integration and key --------------------------------------------------
  $('int-base-copy').addEventListener('click', (event) => copyText(origin + '/v1', event.currentTarget));
  $('int-key-copy').addEventListener('click', (event) => copyText(storedKey(), event.currentTarget));
  $('int-key-reveal').addEventListener('click', () => { revealKey = !revealKey; renderKey(); renderSnippets(); });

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
      showError('app-error', 'No se pudo regenerar la clave: ' + err.message);
    } finally {
      $('rotate-confirm').disabled = false;
    }
  });
  $('newkey-copy').addEventListener('click', (event) => copyText($('newkey-value').textContent || '', event.currentTarget));

  // ---- Session --------------------------------------------------------------
  $('login').addEventListener('submit', (event) => {
    event.preventDefault();
    const key = $('key').value.trim();
    if (!key) return;
    sessionStorage.setItem(STORAGE, key);
    $('key').value = '';
    resetPlayground();
    histBefore = null;
    $('hist-body').replaceChildren();
    load().then(() => { if (me) { selectView('resumen'); window.scrollTo(0, 0); } });
  });
  $('logout').addEventListener('click', () => {
    resetPlayground();
    sessionStorage.removeItem(STORAGE);
    me = null;
    revealKey = false;
    histBefore = null;
    $('hist-body').replaceChildren();
    $('newkey').classList.add('hidden');
    showApp(false);
    renderSnippets();
  });
  $('nav-account').addEventListener('click', (event) => {
    if (!me) return;
    event.preventDefault();
    showApp(true);
    window.scrollTo(0, 0);
  });

  renderSnippets();
  if (storedKey()) load();
})();
`;

/** Content hash of PORTAL_JS. The page loads /portal/portal.js?v=<this>, so a
 *  deploy that changes the script changes its URL and no browser keeps running
 *  a cached older script against the new page. */
export const PORTAL_JS_VERSION = createHash('sha256').update(PORTAL_JS).digest('hex').slice(0, 12);
