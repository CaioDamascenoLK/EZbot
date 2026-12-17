// EZbot - interface. JS puro, sem framework.

// ---------- utilidades ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  fillInto(el, kids, false);
  return el;
}
function fillInto(el, kids, replace = true) {
  const list = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== '')
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k))));
  if (replace) el.replaceChildren(...list);
  else el.append(...list);
}
const fill = (el, ...kids) => fillInto(el, kids);
const $ = (s) => document.querySelector(s);
const call = (m, ...a) => window.ez.call(m, ...a);

function toast(msg, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : '') }, msg);
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), err ? 7000 : 3000);
}
async function safe(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    throw e;
  }
}
const ago = (ms) => {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}min`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
};
const hhmm = (t) => new Date(t).toLocaleTimeString('pt-BR');

const LANGS = { node: { label: 'Node.js', ico: '🟢' }, python: { label: 'Python', ico: '🐍' } };
const STATUS = { running: 'Ligado', stopped: 'Desligado', starting: 'Ligando...', stopping: 'Desligando...', restarting: 'Religando...', installing: 'Instalando dependências...', error: 'Caiu' };
const isOn = (s) => ['running', 'starting', 'restarting', 'installing'].includes(s);

// ---------- estado ----------
const S = { bots: [], runtimes: {}, settings: {}, vaultEncrypted: false, platform: '', mode: localStorage.getItem('ez-mode') || 'simples', view: 'home', id: null, progress: null };
const dev = () => S.mode === 'dev';
const bot = () => S.bots.find((b) => b.id === S.id);
async function refresh() {
  const st = await call('getState');
  Object.assign(S, { bots: st.bots, runtimes: st.runtimes, settings: st.settings, vaultEncrypted: st.vaultEncrypted, platform: st.platform });
}
function go(view, extra = {}) {
  Object.assign(S, { view }, extra);
  render();
}
function needs(b) {
  const r = S.runtimes;
  if (b.lang === 'node' && (!r.node || (b.deps !== 'none' && !r.npm))) return 'node';
  if (b.lang === 'python' && (!r.python || (b.deps !== 'none' && !r.pip))) return 'python';
  return null;
}

// ---------- modais ----------
function modal({ title, body, actions }) {
  const close = () => back.remove();
  const btns = actions.map((a) => h('button', { class: 'btn ' + (a.class || ''), onclick: async () => {
    if (a.onClick && (await a.onClick()) === false) return;
    close();
  } }, a.label));
  const box = h('div', { class: 'modal' }, h('h2', {}, title), body, h('div', { class: 'actions' }, btns));
  const back = h('div', { class: 'backdrop', onmousedown: (e) => { if (e.target === back) close(); } }, box);
  $('#modal-root').append(back);
  const first = box.querySelector('input, select');
  if (first) first.focus();
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}
function confirmBox(title, text, label = 'Remover') {
  return new Promise((res) => modal({ title, body: h('p', { class: 'sub', style: 'margin:0' }, text),
    actions: [{ label: 'Cancelar', class: 'ghost', onClick: () => res(false) }, { label, class: 'danger solid', onClick: () => res(true) }] }));
}

// ---------- ações ----------
async function addBot() {
  const b = await safe(() => call('pickAndAdd'));
  if (!b) return;
  toast(`Bot "${b.name}" adicionado (${LANGS[b.lang].label})`);
  await refresh();
  go('bot', { id: b.id });
}
async function runtimeInstall(kind) {
  S.progress = { what: kind, done: 0, total: 0 };
  render();
  try {
    await safe(() => call(kind === 'node' ? 'installNode' : 'installPython'), kind === 'node' ? 'Node.js instalado!' : 'Python instalado!');
  } catch {}
  S.progress = null;
  await refresh();
  render();
}
async function act(method, id, okMsg) {
  try { await safe(() => call(method, id), okMsg); } catch {}
  await refresh();
  render();
}

// ---------- topo e menu ----------
function renderTop() {
  const on = S.bots.filter((b) => isOn(b.status)).length;
  const bad = S.bots.filter((b) => b.status === 'error').length;
  const st = $('#status');
  st.className = 'status' + (on ? ' running' : '');
  fill(st, h('span', { class: 'dot' + (on ? ' running' : bad ? ' error' : '') }),
    !S.bots.length ? 'Nenhum bot ainda' : `${on} ${on === 1 ? 'bot ligado' : 'bots ligados'}` + (bad ? ` · ${bad} caído${bad > 1 ? 's' : ''}` : ''));
  document.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
}
function navItem(ico, label, view, extra = {}, right) {
  const on = S.view === view && (extra.id === undefined || extra.id === S.id);
  return h('button', { class: 'nav-item' + (on ? ' on' : ''), onclick: () => go(view, extra) }, h('span', { class: 'ico' }, ico),
    h('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, label), right);
}
function renderSide() {
  fill($('#side'),
    navItem('🏠', 'Início', 'home'),
    h('h4', {}, 'Bots'),
    S.bots.map((b) => navItem(LANGS[b.lang].ico, b.name, 'bot', { id: b.id }, h('span', { class: 'dot ' + b.status }))),
    h('button', { class: 'nav-item add', onclick: addBot }, h('span', { class: 'ico' }, '+'), 'Novo bot'),
    h('h4', {}, 'EZbot'),
    navItem('⚙', 'Configurações', 'settings')
  );
}

// ---------- telas ----------
function viewHome() {
  if (!S.bots.length) {
    return h('div', { class: 'hero' },
      h('div', { style: 'font-size:64px' }, '🤖'),
      h('h1', {}, 'Bora ligar teu primeiro bot'),
      h('p', {}, 'Escolhe a pasta do bot (Node ou Python) e o EZbot instala as dependências, guarda o token com segurança e deixa ele rodando, religando sozinho se cair.'),
      h('button', { class: 'btn primary', onclick: addBot }, '📁 Escolher pasta do bot'));
  }
  return h('div', {},
    h('h1', {}, 'Teus bots'),
    h('p', { class: 'sub' }, 'Eles continuam ligados mesmo com a janela fechada. O EZbot fica no ícone perto do relógio.'),
    h('div', { class: 'cards' },
      S.bots.map((b) => h('div', { class: 'card click site-card', onclick: () => go('bot', { id: b.id }) },
        h('div', { class: 'row' }, h('span', { style: 'font-size:22px' }, LANGS[b.lang].ico), h('div', { class: 'title', style: 'flex:1' }, b.name), h('span', { class: 'dot ' + b.status })),
        h('div', { class: 'meta' }, `${LANGS[b.lang].label} · ${STATUS[b.status]}`),
        b.status === 'running' && b.startedAt ? h('div', { class: 'links' }, 'ligado há ', h('span', { 'data-since': b.startedAt }, ago(Date.now() - b.startedAt))) : '',
        b.status === 'error' ? h('div', { class: 'links', style: 'color:var(--red)' }, 'Abre pra ver o erro') : '')),
      h('div', { class: 'card click new', onclick: addBot }, '+ Novo bot')));
}

function switchEl(checked, disabled, onChange) {
  return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, disabled, onchange: (e) => onChange(e.target.checked) }), h('span'));
}
function progressBar(p) {
  const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
  const name = { node: 'o Node.js', python: 'o Python', pip: 'o pip' }[p.what] || '';
  return h('div', {}, h('div', { class: 'bar' }, h('div', { style: `width:${p.what === 'pip' ? 100 : pct}%` })),
    h('div', { class: 'sub', style: 'margin:0' }, p.what === 'pip' ? 'Instalando o pip...' : `Baixando ${name}... ${(p.done / 1048576).toFixed(0)} MB${p.total ? ` de ${(p.total / 1048576).toFixed(0)} MB` : ''}`));
}
function logLine(l) {
  return h('span', { class: 'l ' + (l.kind === 'err' ? 'err' : l.kind === 'ez' ? 'ez' : '') }, h('span', { class: 't' }, hhmm(l.t)), l.line);
}

async function viewBot() {
  const b = bot();
  if (!b) return viewHome();
  const need = needs(b);
  const busy = ['stopping', 'installing'].includes(b.status);

  // falta Node/Python
  const needPanel = need ? h('div', { class: 'panel' },
    h('h3', {}, need === 'node' ? '🟢 Falta o Node.js' : '🐍 Falta o Python'),
    h('p', { class: 'sub' }, S.runtimes.canDownload
      ? (need === 'node' ? 'O EZbot baixa o Node.js (com npm) e guarda dentro dele, sem instalar nada no Windows. Uns 30 MB.' : 'O EZbot baixa o Python 3.12 (com pip) e guarda dentro dele, sem mexer no Windows. Uns 15 MB.')
      : (need === 'node' ? 'Instala pelo sistema: sudo apt install nodejs npm' : 'Instala pelo sistema: sudo apt install python3 python3-pip')),
    S.progress ? progressBar(S.progress) : S.runtimes.canDownload ? h('button', { class: 'btn primary', style: 'margin-top:12px', onclick: () => runtimeInstall(need) }, `Baixar ${need === 'node' ? 'Node.js' : 'Python'}`) : ''
  ) : '';

  // avisos de segurança
  const alerts = [];
  if (b.warnings.includes('env-not-ignored')) alerts.push(h('div', { class: 'note err alert', style: 'margin-bottom:14px' },
    h('div', {}, h('b', {}, '⚠ Teu .env vai pro GitHub! '), 'Essa pasta é um repositório git e o .env (com teu token) não tá no .gitignore. Se tu der push, qualquer um pode pegar o token do teu bot.'),
    h('button', { class: 'btn sm', onclick: () => act('ignoreEnv', b.id, '.env protegido') }, 'Proteger')));
  if (b.warnings.includes('env-importable')) alerts.push(h('div', { class: 'note alert', style: 'margin-bottom:14px' },
    h('div', {}, 'Achei um arquivo .env na pasta. Quer importar as variáveis pro cofre do EZbot? Aí dá até pra apagar o .env.'),
    h('button', { class: 'btn sm', onclick: () => act('importEnv', b.id, 'Variáveis importadas pro cofre') }, 'Importar')));

  // status
  const statusPanel = h('div', { class: 'panel' },
    h('div', { class: 'panel-head' },
      h('div', {}, h('h3', {}, h('span', { class: 'dot ' + b.status }), STATUS[b.status]),
        h('p', { class: 'sub' }, b.status === 'restarting' && b.nextRetryAt ? h('span', {}, 'O bot caiu. Tentando de novo em ', h('span', { 'data-until': b.nextRetryAt }, ''), '...')
          : b.status === 'running' ? 'Rodando. Se ele cair, o EZbot religa sozinho.'
          : b.status === 'installing' ? 'Baixando as dependências, olha nos logs.'
          : 'Liga pra colocar o bot online.')),
      isOn(b.status) && b.status !== 'installing' ? h('button', { class: 'btn ghost sm', onclick: () => act('restart', b.id, 'Bot reiniciado') }, '↻ Reiniciar') : '',
      switchEl(isOn(b.status), busy || !!need || !b.exists, (on) => act(on ? 'start' : 'stop', b.id))),
    b.startedAt && isOn(b.status) ? h('div', { class: 'stats' },
      h('span', {}, 'Ligado há ', h('b', { 'data-since': b.startedAt }, ago(Date.now() - b.startedAt))),
      h('span', {}, 'Quedas: ', h('b', {}, b.restarts))) : '',
    b.error ? h('div', { class: 'note err', style: 'margin-top:12px' }, b.error) : '',
    !b.exists ? h('div', { class: 'note err', style: 'margin-top:12px' }, 'A pasta desse bot não existe mais.') : '');

  // dependências
  const depsLabel = { none: 'Esse bot não tem dependências.', ok: 'Tudo instalado ✔', missing: 'Ainda não instaladas. O EZbot instala sozinho quando tu ligar.', outdated: 'O arquivo de dependências mudou. Ele atualiza sozinho na próxima vez que ligar.' };
  const depsPanel = b.deps !== 'none' ? h('div', { class: 'panel' }, h('div', { class: 'panel-head' },
    h('div', {}, h('h3', {}, '📦 Dependências ', h('span', { class: 'chip' }, b.lang === 'node' ? 'package.json' : 'requirements.txt')), h('p', { class: 'sub' }, depsLabel[b.deps])),
    h('button', { class: 'btn sm', disabled: isOn(b.status) || !!need, title: isOn(b.status) ? 'Desliga o bot antes' : '', onclick: () => act('installDeps', b.id, 'Dependências instaladas') }, b.deps === 'ok' ? 'Reinstalar' : 'Instalar agora'))) : '';

  // segredos
  const key = h('input', { class: 'input', placeholder: 'DISCORD_TOKEN' });
  const val = h('input', { class: 'input', type: 'password', placeholder: 'valor' });
  const addSecret = async () => {
    if (!key.value.trim()) return;
    await safe(() => call('setSecret', b.id, key.value.trim(), val.value), `"${key.value.trim()}" guardado no cofre`);
    await refresh(); render();
  };
  val.addEventListener('keydown', (e) => { if (e.key === 'Enter') addSecret(); });
  const secretsPanel = h('div', { class: 'panel' },
    h('h3', {}, '🔐 Cofre de segredos ', S.vaultEncrypted ? h('span', { class: 'chip green' }, 'criptografado') : ''),
    h('p', { class: 'sub' }, 'Tokens e senhas ficam aqui, fora da pasta do bot, e chegam no código como variável de ambiente (',
      h('code', {}, b.lang === 'node' ? 'process.env.DISCORD_TOKEN' : 'os.environ["DISCORD_TOKEN"]'), ').',
      S.vaultEncrypted ? ' Ficam criptografados com a chave do teu usuário do Windows.' : ''),
    h('div', { style: 'margin-top:10px' }, b.secretKeys.map((k) => {
      const valEl = h('span', { class: 'val' }, '••••••••••••');
      return h('div', { class: 'secret' }, h('code', {}, k), valEl,
        dev() ? h('button', { class: 'btn ghost sm', title: 'Mostrar', onclick: async () => { valEl.textContent = valEl.textContent.startsWith('•') ? await call('revealSecret', b.id, k) : '••••••••••••'; } }, '👁') : '',
        h('button', { class: 'btn ghost sm', onclick: async () => { await safe(() => call('removeSecret', b.id, k), 'Removido'); await refresh(); render(); } }, '🗑'));
    })),
    h('div', { class: 'secret-form' }, key, val, h('button', { class: 'btn primary', onclick: addSecret }, 'Guardar')),
    isOn(b.status) ? h('div', { class: 'hint', style: 'margin-top:8px;color:var(--muted);font-size:12px' }, 'Reinicia o bot pra ele pegar mudanças no cofre.') : '');

  // logs
  const lines = await call('logs', b.id);
  const pre = h('pre', { class: 'botlogs', id: 'logbox' }, lines.length ? lines.map(logLine) : h('span', { class: 'l ez' }, 'Os logs do bot aparecem aqui.'));
  setTimeout(() => (pre.scrollTop = pre.scrollHeight));
  const logsPanel = h('div', { class: 'panel' }, h('div', { class: 'row', style: 'margin-bottom:10px' }, h('h3', { style: 'margin:0' }, '📜 Logs'), h('div', { class: 'spacer' }),
    h('button', { class: 'btn ghost sm', onclick: () => navigator.clipboard.writeText(lines.map((l) => `[${hhmm(l.t)}] ${l.line}`).join('\n')).then(() => toast('Logs copiados')) }, 'Copiar')), pre);

  // configurações
  const name = h('input', { class: 'input', value: b.name });
  const entry = h('input', { class: 'input', value: b.entry || '', placeholder: b.lang === 'node' ? 'index.js' : 'main.py' });
  const autoStart = h('input', { type: 'checkbox', checked: !!b.autoStart });
  const autoRestart = h('input', { type: 'checkbox', checked: b.autoRestart !== false });
  const settings = h('details', { class: 'panel' }, h('summary', {}, '⚙ Configurações do bot'),
    h('div', { class: 'settings' },
      h('div', { class: 'field' }, h('label', {}, 'Nome'), name),
      h('div', { class: 'field' }, h('label', {}, 'Arquivo principal'), entry),
      h('label', { class: 'check full' }, autoRestart, 'Religar sozinho se cair'),
      h('label', { class: 'check full' }, autoStart, 'Ligar quando o EZbot abrir'),
      !S.settings.openAtLogin ? h('div', { class: 'hint full', style: 'font-size:12px;color:var(--muted)' }, 'Dica: liga "Abrir com o Windows" nas Configurações do EZbot pra esse bot ligar sozinho quando o PC liga.') : '',
      h('div', { class: 'row full', style: 'margin-top:10px' },
        h('button', { class: 'btn primary', onclick: async () => {
          await safe(() => call('update', b.id, { name: name.value.trim() || b.name, entry: entry.value.trim() || null, autoStart: autoStart.checked, autoRestart: autoRestart.checked }), 'Salvo');
          await refresh(); render();
        } }, 'Salvar'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn danger', onclick: async () => {
          if (!(await confirmBox(`Remover "${b.name}" do EZbot?`, 'Os arquivos do bot NÃO são apagados. Os segredos dele no cofre e as dependências do Python são apagados.'))) return;
          await safe(() => call('remove', b.id), 'Bot removido'); await refresh(); go('home', { id: null });
        } }, 'Remover bot'))));

  return h('div', { style: 'max-width:900px' },
    h('div', { class: 'site-head' }, h('span', { style: 'font-size:30px' }, LANGS[b.lang].ico), h('h1', {}, b.name), h('span', { class: 'chip' }, LANGS[b.lang].label),
      h('div', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: () => call('openFolder', b.id) }, '📁 Abrir pasta')),
    h('div', { class: 'path', style: 'margin-bottom:22px' }, b.folder + (b.entry ? ` → ${b.entry}` : '')),
    alerts, needPanel, statusPanel, logsPanel, secretsPanel, depsPanel, settings);
}

function viewSettings() {
  const r = S.runtimes;
  const row = (title, desc, right) => h('div', { class: 'user' }, h('div', { style: 'flex:1;min-width:0' }, h('b', {}, title), h('div', { class: 'sub', style: 'margin:4px 0 0;word-break:break-all' }, desc)), right || '');
  const setting = (key, label, desc) => row(label, desc, switchEl(!!S.settings[key], false, async (on) => {
    S.settings = await safe(() => call('setSettings', { [key]: on }), 'Salvo');
    render();
  }));
  return h('div', { style: 'max-width:760px' },
    h('h1', {}, 'Configurações'),
    h('p', { class: 'sub' }, 'Pra deixar teus bots ligados 24h sem tu lembrar deles.'),
    h('div', { class: 'list' },
      setting('openAtLogin', 'Abrir com o Windows', 'O EZbot abre escondido na bandeja quando o PC liga, e liga os bots marcados com "Ligar quando o EZbot abrir".'),
      setting('closeToTray', 'Fechar = esconder na bandeja', 'Fechar a janela não desliga os bots. Pra sair de verdade, clica com o direito no ícone perto do relógio.')),
    h('h3', { style: 'margin:28px 0 12px' }, 'Ferramentas'),
    h('div', { class: 'list' },
      row(`Node.js ${r.node && r.npm ? '✔' : ''}`, r.node ? r.node : 'Baixa sozinho quando tu adicionar um bot em Node.',
        !(r.node && r.npm) && r.canDownload ? h('button', { class: 'btn sm', disabled: !!S.progress, onclick: () => runtimeInstall('node') }, 'Baixar') : ''),
      row(`Python ${r.python && r.pip ? '✔' : ''}`, r.python ? r.python + (r.pip ? '' : ' (sem pip)') : 'Baixa sozinho quando tu adicionar um bot em Python.',
        !(r.python && r.pip) && r.canDownload ? h('button', { class: 'btn sm', disabled: !!S.progress, onclick: () => runtimeInstall('python') }, 'Baixar') : ''),
      row('Cofre de segredos', S.vaultEncrypted ? 'Criptografado com a chave do teu usuário do Windows (DPAPI).' : 'Sem criptografia do sistema disponível aqui, os segredos ficam só codificados.')),
    S.progress ? h('div', { style: 'margin-top:14px' }, progressBar(S.progress)) : '');
}

// ---------- render ----------
let token = 0;
async function render() {
  const my = ++token;
  renderTop();
  renderSide();
  let content;
  try {
    content = await ({ home: viewHome, bot: viewBot, settings: viewSettings }[S.view] || viewHome)();
  } catch (e) {
    content = h('div', { class: 'note err' }, e.message);
  }
  if (my !== token) return;
  fill($('#main'), content);
}

// contadores ("ligado há", "religando em") andam sozinhos
setInterval(() => {
  document.querySelectorAll('[data-since]').forEach((el) => (el.textContent = ago(Date.now() - Number(el.dataset.since))));
  document.querySelectorAll('[data-until]').forEach((el) => (el.textContent = Math.max(0, Math.ceil((Number(el.dataset.until) - Date.now()) / 1000)) + 's'));
}, 1000);

document.querySelectorAll('#mode button').forEach((b) => b.addEventListener('click', () => {
  S.mode = b.dataset.mode;
  localStorage.setItem('ez-mode', S.mode);
  render();
}));

window.ez.on('bot', (b) => {
  const i = S.bots.findIndex((x) => x.id === b.id);
  if (i >= 0) S.bots[i] = b;
  const typing = document.activeElement && ['INPUT', 'SELECT'].includes(document.activeElement.tagName) && document.activeElement.type !== 'checkbox';
  if (!typing) render();
  else { renderTop(); renderSide(); }
});
window.ez.on('log', (l) => {
  const box = document.getElementById('logbox');
  if (!box || l.id !== S.id) return;
  if (box.querySelector('.l.ez') && box.children.length === 1 && !box.firstChild.querySelector('.t')) box.replaceChildren();
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  box.append(logLine(l));
  while (box.children.length > 1000) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
});
let lastDraw = 0;
window.ez.on('progress', (p) => {
  S.progress = p;
  if (Date.now() - lastDraw > 200) { lastDraw = Date.now(); render(); }
});

(async () => {
  await refresh();
  render();
})();
