// Stylesheet of the public portal (/portal). Inline in the page: the CSP allows
// inline styles ('unsafe-inline' in style-src) but not inline scripts.

export const PORTAL_STYLE = `
:root {
  --bg: #fbfbfd; --bg-2: #ffffff; --fg: #12141a; --muted: #5d6576; --faint: #8a92a3;
  --border: #e4e7ee; --border-2: #d6dae3; --card: #ffffff; --card-2: #f4f6fa;
  --accent: #5b3df5; --accent-2: #a13df5; --accent-soft: rgba(91, 61, 245, .1); --accent-fg: #ffffff;
  --ok: #1a7f37; --ok-soft: rgba(26, 127, 55, .1); --warn: #a35f00; --warn-soft: rgba(163, 95, 0, .1);
  --bad: #c9252d; --bad-soft: rgba(201, 37, 45, .1); --code: #0f1117; --code-fg: #e6e8ef;
  --shadow: 0 1px 2px rgba(16, 20, 30, .04), 0 8px 24px rgba(16, 20, 30, .06);
  --radius: 14px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0a0b10; --bg-2: #0f1117; --fg: #eceef4; --muted: #9aa2b4; --faint: #6c7486;
    --border: #1f2330; --border-2: #2a2f3e; --card: #12141c; --card-2: #171a24;
    --accent: #8b74ff; --accent-2: #d07bff; --accent-soft: rgba(139, 116, 255, .14); --accent-fg: #0a0b10;
    --ok: #3fb950; --ok-soft: rgba(63, 185, 80, .14); --warn: #d29922; --warn-soft: rgba(210, 153, 34, .14);
    --bad: #f85149; --bad-soft: rgba(248, 81, 73, .14); --code: #07080c; --code-fg: #e6e8ef;
    --shadow: 0 1px 2px rgba(0, 0, 0, .3), 0 8px 24px rgba(0, 0, 0, .3);
  }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 15px/1.6 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  -webkit-font-smoothing: antialiased; }
code, pre, .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }
a { color: var(--accent); }
.wrap { max-width: 1080px; margin: 0 auto; padding: 0 24px; }
.hidden { display: none !important; }
.muted { color: var(--muted); } .faint { color: var(--faint); } .small { font-size: 13px; }

/* Top bar */
header.top { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: saturate(160%) blur(12px); -webkit-backdrop-filter: saturate(160%) blur(12px);
  border-bottom: 1px solid var(--border); }
header.top .wrap { display: flex; align-items: center; gap: 18px; height: 62px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 750; font-size: 17px; letter-spacing: -.01em;
  color: var(--fg); text-decoration: none; }
.logo { width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; color: #fff; font-weight: 800;
  background: linear-gradient(135deg, var(--accent), var(--accent-2)); box-shadow: 0 4px 14px var(--accent-soft); }
nav.links { margin-left: auto; display: flex; gap: 4px; align-items: center; }
nav.links a { color: var(--muted); text-decoration: none; font-size: 14px; padding: 6px 10px; border-radius: 8px; }
nav.links a:hover { color: var(--fg); background: var(--card-2); }
@media (max-width: 720px) { nav.links a.opt { display: none; } }

/* Buttons and inputs */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; border: 1px solid var(--border-2);
  background: var(--card); color: var(--fg); border-radius: 10px; padding: 9px 15px; font: inherit; font-size: 14px;
  font-weight: 550; cursor: pointer; text-decoration: none; transition: background .15s, border-color .15s, transform .05s; }
.btn:hover { background: var(--card-2); }
.btn:active { transform: translateY(1px); }
.btn.primary { background: var(--accent); border-color: transparent; color: var(--accent-fg); }
.btn.primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--fg)); }
.btn.ghost { background: transparent; border-color: transparent; color: var(--muted); }
.btn.ghost:hover { color: var(--fg); background: var(--card-2); }
.btn.danger { color: var(--bad); }
.btn.sm { padding: 5px 10px; font-size: 13px; border-radius: 8px; }
.btn:disabled { opacity: .5; cursor: default; }
.input, select.input, textarea.input { width: 100%; border: 1px solid var(--border-2); background: var(--bg-2); color: var(--fg);
  border-radius: 10px; padding: 10px 12px; font: inherit; font-size: 14px; outline: none; }
.input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
textarea.input { resize: vertical; min-height: 84px; }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.error { color: var(--bad); font-size: 14px; margin-top: 10px; }

/* Landing */
.hero { position: relative; padding: 84px 0 64px; overflow: hidden; }
.hero::before { content: ""; position: absolute; inset: -40% -10% auto; height: 520px; z-index: -1;
  background: radial-gradient(closest-side, var(--accent-soft), transparent 70%),
              radial-gradient(closest-side at 70% 40%, color-mix(in srgb, var(--accent-2) 14%, transparent), transparent 70%); }
.hero-grid { display: grid; gap: 40px; grid-template-columns: 1.1fr .9fr; align-items: center; }
@media (max-width: 880px) { .hero-grid { grid-template-columns: 1fr; } }
.eyebrow { display: inline-flex; gap: 8px; align-items: center; font-size: 13px; color: var(--muted);
  border: 1px solid var(--border); background: var(--card); border-radius: 999px; padding: 4px 12px 4px 6px; margin-bottom: 18px; }
.eyebrow .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 0 4px var(--ok-soft); margin-left: 4px; }
.hero h1 { font-size: clamp(34px, 5.6vw, 56px); line-height: 1.05; margin: 0 0 18px; letter-spacing: -.03em; }
.hero h1 .grad { background: linear-gradient(90deg, var(--accent), var(--accent-2)); -webkit-background-clip: text;
  background-clip: text; color: transparent; }
.hero p.lead { font-size: 18px; color: var(--muted); max-width: 560px; margin: 0 0 28px; }
.terminal { background: var(--code); color: var(--code-fg); border-radius: var(--radius); box-shadow: var(--shadow);
  border: 1px solid var(--border); overflow: hidden; }
.terminal .term-bar { display: flex; gap: 6px; padding: 12px 14px; border-bottom: 1px solid rgba(255, 255, 255, .06); }
.terminal .term-bar i { width: 10px; height: 10px; border-radius: 50%; background: #3a3f4d; display: block; }
.terminal pre { margin: 0; padding: 16px 18px; background: transparent; border: 0; color: inherit; font-size: 12.5px; }
.features { display: grid; gap: 14px; grid-template-columns: repeat(3, 1fr); margin-top: 56px; }
@media (max-width: 880px) { .features { grid-template-columns: 1fr; } }
.feature { padding: 18px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--card); }
.feature b { display: block; margin-bottom: 4px; }
.feature span { color: var(--muted); font-size: 14px; }
section.block { padding: 56px 0; border-top: 1px solid var(--border); }
section.block h2 { font-size: 26px; margin: 0 0 6px; letter-spacing: -.02em; }
section.block p.lead { color: var(--muted); margin: 0 0 24px; }
.grid { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
.card { background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); padding: 18px; }
.model-card { display: flex; flex-direction: column; gap: 8px; transition: border-color .15s, box-shadow .15s; }
.model-card:hover { border-color: var(--border-2); box-shadow: var(--shadow); }
.model-card .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.model-card code { font-size: 14px; font-weight: 650; }
.model-card p { margin: 0; color: var(--muted); font-size: 14px; }
.prose p { margin: 0 0 12px; max-width: 720px; }
footer { border-top: 1px solid var(--border); padding: 28px 0 48px; color: var(--muted); font-size: 14px; }
footer .wrap { display: flex; gap: 16px; flex-wrap: wrap; justify-content: space-between; }

/* Code and tabs */
pre { background: var(--code); color: var(--code-fg); border: 1px solid var(--border); border-radius: 12px;
  padding: 14px 16px; overflow-x: auto; font-size: 13px; line-height: 1.55; margin: 0; }
.code-wrap { position: relative; margin-top: 10px; }
.code-wrap .copy { position: absolute; top: 8px; right: 8px; background: rgba(255, 255, 255, .08); color: var(--code-fg);
  border: 1px solid rgba(255, 255, 255, .12); }
.code-wrap .copy:hover { background: rgba(255, 255, 255, .16); }
.tabs { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 10px; background: var(--card-2); flex-wrap: wrap; }
.tabs button { border: 0; background: transparent; color: var(--muted); border-radius: 8px; padding: 6px 12px;
  font: inherit; font-size: 13px; font-weight: 550; cursor: pointer; }
.tabs button[aria-selected="true"] { background: var(--card); color: var(--fg); box-shadow: 0 1px 2px rgba(0, 0, 0, .08); }

/* Login */
.login-card { max-width: 460px; margin: 0 auto; padding: 28px; box-shadow: var(--shadow); }
.login-card h2 { margin: 0 0 6px; font-size: 22px; }

/* App */
.app { padding: 28px 0 64px; }
.app-head { display: flex; flex-wrap: wrap; gap: 12px 16px; align-items: center; margin-bottom: 22px; }
.app-head h1 { margin: 0; font-size: 24px; letter-spacing: -.02em; }
.app-head .meta { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.app-head .spacer { flex: 1; }
.pill { display: inline-flex; align-items: center; gap: 6px; border-radius: 999px; padding: 2px 10px; font-size: 12px; font-weight: 600; }
.pill.ok { color: var(--ok); background: var(--ok-soft); } .pill.bad { color: var(--bad); background: var(--bad-soft); }
.pill.warn { color: var(--warn); background: var(--warn-soft); } .pill.neutral { color: var(--muted); background: var(--card-2); }
.chip { display: inline-flex; border: 1px solid var(--border); background: var(--card-2); border-radius: 8px; padding: 3px 9px; font-size: 13px; }
.app-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border); margin-bottom: 24px; overflow-x: auto; }
.app-tabs button { border: 0; background: transparent; color: var(--muted); padding: 10px 14px; font: inherit; font-size: 14px;
  font-weight: 550; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
.app-tabs button:hover { color: var(--fg); }
.app-tabs button[aria-selected="true"] { color: var(--fg); border-bottom-color: var(--accent); }
.panel-title { font-size: 15px; font-weight: 650; margin: 0 0 12px; }
.stack > * + * { margin-top: 18px; }
.meters { display: grid; gap: 14px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.meter .label { font-size: 13px; color: var(--muted); }
.meter .value { font-size: 24px; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; margin-top: 2px; }
.meter .value small { font-size: 14px; color: var(--faint); font-weight: 500; }
.bar { height: 6px; border-radius: 999px; background: var(--card-2); overflow: hidden; margin-top: 10px; }
.bar > span { display: block; height: 100%; background: linear-gradient(90deg, var(--accent), var(--accent-2)); }
.bar.warn > span { background: var(--warn); } .bar.full > span { background: var(--bad); }
.chart-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.chart { display: flex; align-items: flex-end; gap: 4px; height: 160px; margin-top: 12px; border-bottom: 1px solid var(--border); }
.chart span { position: relative; flex: 1 1 0; background: linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 55%, transparent));
  border-radius: 4px 4px 0 0; min-height: 2px; opacity: .85; transition: opacity .1s; }
.chart span.zero { background: var(--border); }
.chart span:hover { opacity: 1; }
.chart-axis { display: flex; justify-content: space-between; font-size: 12px; color: var(--faint); margin-top: 6px; }
.tip { position: fixed; z-index: 30; pointer-events: none; background: var(--fg); color: var(--bg); font-size: 12px;
  padding: 6px 9px; border-radius: 8px; white-space: nowrap; }

/* History */
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius); background: var(--card); }
table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
th, td { text-align: left; padding: 10px 14px; border-bottom: 1px solid var(--border); white-space: nowrap; }
th { font-size: 12px; font-weight: 600; color: var(--muted); background: var(--card-2); text-transform: uppercase; letter-spacing: .03em; }
tr:last-child td { border-bottom: 0; }
td.num { text-align: right; font-variant-numeric: tabular-nums; }
th.num { text-align: right; }
td .why { display: block; color: var(--faint); font-size: 12px; white-space: normal; max-width: 280px; }
.empty { text-align: center; padding: 40px 16px; color: var(--muted); }

/* Playground */
.pg { display: grid; gap: 18px; grid-template-columns: 260px 1fr; }
@media (max-width: 880px) { .pg { grid-template-columns: 1fr; } }
.pg label { display: block; font-size: 13px; color: var(--muted); margin: 0 0 6px; font-weight: 550; }
.pg .side > * + * { margin-top: 14px; }
.chat { display: flex; flex-direction: column; min-height: 420px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--card); }
.messages { flex: 1; padding: 18px; overflow-y: auto; max-height: 60vh; display: flex; flex-direction: column; gap: 12px; }
.msg { max-width: 85%; padding: 10px 14px; border-radius: 14px; white-space: pre-wrap; word-wrap: break-word; font-size: 14.5px; }
.msg.user { align-self: flex-end; background: var(--accent); color: var(--accent-fg); border-bottom-right-radius: 4px; }
.msg.assistant { align-self: flex-start; background: var(--card-2); border-bottom-left-radius: 4px; }
.msg.error { align-self: stretch; max-width: none; background: var(--bad-soft); color: var(--bad); }
.msg-meta { align-self: flex-start; font-size: 12px; color: var(--faint); margin-top: -6px; }
.composer { display: flex; gap: 10px; padding: 12px; border-top: 1px solid var(--border); align-items: flex-end; }
.composer textarea { min-height: 46px; max-height: 200px; }
.notice { font-size: 13px; color: var(--muted); background: var(--card-2); border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }

/* Integration */
.kv { display: grid; gap: 10px; grid-template-columns: 140px 1fr; align-items: center; }
@media (max-width: 600px) { .kv { grid-template-columns: 1fr; } }
.kv .k { font-size: 13px; color: var(--muted); }
.field { display: flex; gap: 8px; align-items: center; border: 1px solid var(--border-2); border-radius: 10px;
  padding: 6px 6px 6px 12px; background: var(--bg-2); min-width: 0; }
.field code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; }
.newkey { border: 1px solid var(--accent); background: var(--accent-soft); border-radius: 12px; padding: 14px 16px; margin-top: 14px; }
.newkey code { word-break: break-all; }
.danger-zone { border: 1px solid color-mix(in srgb, var(--bad) 35%, var(--border)); }
`;
