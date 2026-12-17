// EZbot - gerencia os bots: detectar, instalar dependências, rodar, religar sozinho e guardar segredos.
// Não depende do Electron, então dá pra testar com Node puro.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const EventEmitter = require('events');
const { IS_WIN } = require('./runtimes');

const CRASH_WINDOW = 60_000; // se cair 5 vezes em 1 minuto, para de tentar
const CRASH_LIMIT = 5;
const STABLE_AFTER = 3_000; // ligado por 3s sem cair = online

// ---------- detectar ----------
function detect(folder) {
  const has = (f) => fs.existsSync(path.join(folder, f));
  const files = fs.readdirSync(folder);
  if (has('package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')); } catch {}
    const m = pkg.scripts && pkg.scripts.start && pkg.scripts.start.match(/^\s*node\s+([^\s&|;]+)/);
    let entry = m ? m[1] : pkg.main;
    if (!entry || !has(entry)) entry = ['index.js', 'bot.js', 'main.js', 'app.js', 'src/index.js', 'src/bot.js', 'index.mjs', 'bot.mjs'].find(has);
    if (entry) return { lang: 'node', entry };
  }
  const py = ['main.py', 'bot.py', 'app.py', 'run.py', '__main__.py'].find(has) || (files.filter((f) => f.endsWith('.py')).length === 1 ? files.find((f) => f.endsWith('.py')) : null);
  if (py || has('requirements.txt')) return { lang: 'python', entry: py || null };
  const js = ['index.js', 'bot.js', 'main.js'].find(has);
  if (js) return { lang: 'node', entry: js };
  return { lang: null, entry: null };
}

// lê um .env simples (CHAVE=valor)
function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

// ---------- segredos ----------
// Os valores ficam fora da pasta do bot. No app, são criptografados com a chave do Windows (safeStorage).
class SecretStore {
  constructor(file, cipher) {
    this.file = file;
    this.cipher = cipher || { encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString('utf8') };
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { this.data = {}; }
  }
  _save() { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 }); }
  get(botId) {
    const enc = this.data[botId] || {};
    const out = {};
    for (const [k, v] of Object.entries(enc)) {
      try { out[k] = this.cipher.decrypt(v); } catch { out[k] = ''; }
    }
    return out;
  }
  keys(botId) { return Object.keys(this.data[botId] || {}); }
  set(botId, key, value) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('Nome de variável inválido. Usa letras, números e _ (tipo DISCORD_TOKEN).');
    this.data[botId] = this.data[botId] || {};
    this.data[botId][key] = this.cipher.encrypt(String(value));
    this._save();
  }
  remove(botId, key) {
    if (this.data[botId]) delete this.data[botId][key];
    this._save();
  }
  drop(botId) { delete this.data[botId]; this._save(); }
}

// ---------- gerenciador ----------
class BotManager extends EventEmitter {
  constructor({ dataDir, runtimes, cipher }) {
    super();
    this.dataDir = dataDir;
    this.runtimes = runtimes;
    fs.mkdirSync(dataDir, { recursive: true });
    this.cfg = path.join(dataDir, 'bots.json');
    this.bots = (() => { try { return JSON.parse(fs.readFileSync(this.cfg, 'utf8')); } catch { return []; } })();
    this.secrets = new SecretStore(path.join(dataDir, 'secrets.json'), cipher);
    this.live = {};
  }
  _save() { fs.writeFileSync(this.cfg, JSON.stringify(this.bots, null, 2)); }
  get(id) {
    const b = this.bots.find((x) => x.id === id);
    if (!b) throw new Error('Bot não encontrado.');
    return b;
  }
  _live(id) {
    if (!this.live[id]) this.live[id] = { status: 'stopped', logs: [], crashes: [], restarts: 0 };
    return this.live[id];
  }
  log(id, line, kind = 'out') {
    const l = this._live(id);
    const entry = { t: Date.now(), kind, line };
    l.logs.push(entry);
    if (l.logs.length > 1000) l.logs.shift();
    this.emit('log', { id, ...entry });
  }
  _emit(id) { this.emit('bot', this.view(id)); }

  pkgDir(b) { return path.join(this.dataDir, 'py-packages', b.id); }

  depsState(b) {
    const f = (x) => path.join(b.folder, x);
    if (b.lang === 'node') {
      if (!fs.existsSync(f('package.json'))) return 'none';
      let pkg = {};
      try { pkg = JSON.parse(fs.readFileSync(f('package.json'), 'utf8')); } catch {}
      if (!Object.keys(pkg.dependencies || {}).length) return 'none';
      if (!fs.existsSync(f('node_modules'))) return 'missing';
      return fs.statSync(f('package.json')).mtimeMs > fs.statSync(f('node_modules')).mtimeMs + 1000 ? 'outdated' : 'ok';
    }
    if (b.lang === 'python') {
      if (!fs.existsSync(f('requirements.txt'))) return 'none';
      const stamp = path.join(this.pkgDir(b), '.ezbot-stamp');
      if (!fs.existsSync(stamp)) return 'missing';
      return fs.statSync(f('requirements.txt')).mtimeMs > fs.statSync(stamp).mtimeMs ? 'outdated' : 'ok';
    }
    return 'none';
  }

  // avisos de segurança sobre a pasta do bot
  warnings(b) {
    const w = [];
    const envFile = path.join(b.folder, '.env');
    if (fs.existsSync(envFile)) {
      const gi = path.join(b.folder, '.gitignore');
      const ignored = fs.existsSync(gi) && /^\s*\/?\.env\s*$/m.test(fs.readFileSync(gi, 'utf8'));
      if (fs.existsSync(path.join(b.folder, '.git')) && !ignored) w.push('env-not-ignored');
      const keys = Object.keys(parseEnv(fs.readFileSync(envFile, 'utf8')));
      if (keys.some((k) => !this.secrets.keys(b.id).includes(k))) w.push('env-importable');
    }
    return w;
  }

  view(id) {
    const b = this.get(id);
    const l = this._live(id);
    const exists = fs.existsSync(b.folder);
    return {
      ...b,
      status: l.status,
      error: l.error || null,
      startedAt: l.startedAt || null,
      restarts: l.restarts,
      nextRetryAt: l.nextRetryAt || null,
      exists,
      deps: exists ? this.depsState(b) : 'none',
      secretKeys: this.secrets.keys(b.id),
      warnings: exists ? this.warnings(b) : []
    };
  }
  list() { return this.bots.map((b) => this.view(b.id)); }
  logs(id) { return this._live(id).logs; }

  // ---------- criar / editar / apagar ----------
  add(folder, name) {
    if (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new Error('Essa pasta não existe.');
    folder = path.resolve(folder);
    if (this.bots.some((b) => b.folder === folder)) throw new Error('Essa pasta já é um bot no EZbot.');
    const d = detect(folder);
    if (!d.lang) throw new Error('Não achei um bot nessa pasta. Precisa ter um arquivo .js (com package.json) ou .py.');
    const b = { id: crypto.randomBytes(6).toString('hex'), name: (name || path.basename(folder)).trim(), folder, lang: d.lang, entry: d.entry, autoStart: false, autoRestart: true };
    this.bots.push(b);
    this._save();
    return this.view(b.id);
  }
  async update(id, ch) {
    const b = this.get(id);
    if (ch.lang && !['node', 'python'].includes(ch.lang)) throw new Error('Linguagem inválida.');
    if (ch.entry && !fs.existsSync(path.join(b.folder, ch.entry))) throw new Error(`Não achei "${ch.entry}" na pasta.`);
    for (const k of ['name', 'lang', 'entry', 'autoStart', 'autoRestart']) if (ch[k] !== undefined) b[k] = ch[k];
    this._save();
    return this.view(id);
  }
  async remove(id) {
    await this.stop(id);
    const b = this.get(id);
    fs.rmSync(this.pkgDir(b), { recursive: true, force: true });
    this.secrets.drop(id);
    this.bots = this.bots.filter((x) => x.id !== id);
    delete this.live[id];
    this._save();
  }

  // ---------- segredos ----------
  setSecret(id, key, value) { this.get(id); this.secrets.set(id, key.trim(), value); return this.view(id); }
  removeSecret(id, key) { this.secrets.remove(id, key); return this.view(id); }
  importEnv(id) {
    const b = this.get(id);
    const vars = parseEnv(fs.readFileSync(path.join(b.folder, '.env'), 'utf8'));
    for (const [k, v] of Object.entries(vars)) this.secrets.set(id, k, v);
    this.log(id, `Importei ${Object.keys(vars).length} variável(is) do .env pro cofre do EZbot.`, 'ez');
    return this.view(id);
  }
  ignoreEnv(id) {
    const b = this.get(id);
    const gi = path.join(b.folder, '.gitignore');
    const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    fs.writeFileSync(gi, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + '.env\n');
    this.log(id, 'Coloquei o .env no .gitignore (ele não vai mais pro GitHub).', 'ez');
    return this.view(id);
  }

  // ---------- dependências ----------
  _run(id, file, args, opts) {
    return new Promise((resolve, reject) => {
      const p = spawn(file, args, { windowsHide: true, ...opts });
      const out = (kind) => (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => this.log(id, l, kind));
      p.stdout.on('data', out('out'));
      p.stderr.on('data', out('err'));
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`terminou com código ${code}`))));
    });
  }
  async installDeps(id) {
    const b = this.get(id);
    const l = this._live(id);
    if (['running', 'starting', 'restarting'].includes(l.status)) throw new Error('Desliga o bot antes de instalar as dependências.');
    l.status = 'installing';
    l.error = null;
    this._emit(id);
    try {
      if (b.lang === 'node') {
        const npm = this.runtimes.npm();
        if (!npm) throw new Error('NEEDS_NODE');
        this.log(id, '$ npm install', 'ez');
        await this._run(id, npm.file, [...npm.args, 'install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: b.folder, env: { ...process.env, npm_config_update_notifier: 'false' } });
        const nm = path.join(b.folder, 'node_modules');
        if (fs.existsSync(nm)) { const now = new Date(); fs.utimesSync(nm, now, now); }
      } else {
        const py = this.runtimes.python();
        if (!py || !(await this.runtimes.hasPip())) throw new Error('NEEDS_PYTHON');
        const dir = this.pkgDir(b);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        this.log(id, '$ pip install -r requirements.txt', 'ez');
        const args = ['-m', 'pip', 'install', '-r', 'requirements.txt', '--target', dir, '--disable-pip-version-check', '--no-warn-script-location'];
        try {
          await this._run(id, py, args, { cwd: b.folder, env: { ...process.env, PIP_ROOT_USER_ACTION: 'ignore' } });
        } catch (e) {
          // Python do sistema "protegido" (Debian/Ubuntu): como instala numa pasta própria, é seguro forçar
          if (!this._live(id).logs.slice(-15).some((x) => /externally-managed/i.test(x.line))) throw e;
          await this._run(id, py, [...args, '--break-system-packages'], { cwd: b.folder, env: { ...process.env, PIP_ROOT_USER_ACTION: 'ignore' } });
        }
        fs.writeFileSync(path.join(dir, '.ezbot-stamp'), new Date().toISOString());
      }
      this.log(id, 'Dependências instaladas ✔', 'ez');
      l.status = 'stopped';
    } catch (e) {
      l.status = 'error';
      l.error = e.message === 'NEEDS_NODE' ? 'Falta o Node.js com npm pra instalar as dependências.'
        : e.message === 'NEEDS_PYTHON' ? 'Falta o Python com pip pra instalar as dependências.'
        : 'Não consegui instalar as dependências (' + e.message + '). Olha os logs.';
      l.needs = e.message === 'NEEDS_NODE' ? 'node' : e.message === 'NEEDS_PYTHON' ? 'python' : null;
      this.log(id, l.error, 'ez');
      this._emit(id);
      throw new Error(l.error);
    }
    this._emit(id);
    return this.view(id);
  }

  // ---------- ligar / desligar ----------
  _command(b) {
    if (b.lang === 'node') {
      const node = this.runtimes.node();
      if (!node) throw new Error('O Node.js não tá instalado.');
      if (!b.entry) throw new Error('Escolhe o arquivo principal do bot nas configurações.');
      return { file: node, args: [b.entry], env: {} };
    }
    const py = this.runtimes.python();
    if (!py) throw new Error('O Python não tá instalado.');
    if (!b.entry) throw new Error('Escolhe o arquivo principal do bot nas configurações.');
    // roda o script com as dependências do bot na frente (cada bot tem as suas, sem bagunçar o Python)
    const launcher = 'import sys,runpy;sys.path.insert(0,sys.argv[1]);sys.path.insert(0,".");f=sys.argv[2];sys.argv=sys.argv[2:];runpy.run_path(f,run_name="__main__")';
    return { file: py, args: ['-u', '-c', launcher, this.pkgDir(b), b.entry], env: { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' } };
  }

  async start(id, { fromRestart = false } = {}) {
    const b = this.get(id);
    const l = this._live(id);
    if (!fromRestart && ['running', 'starting', 'installing'].includes(l.status)) return this.view(id);
    if (!fs.existsSync(b.folder)) throw new Error('A pasta desse bot sumiu. Ela foi movida ou apagada?');
    clearTimeout(l.retryTimer);
    l.nextRetryAt = null;
    if (!fromRestart) { l.crashes = []; l.restarts = 0; }
    l.wantRunning = true;
    const deps = this.depsState(b);
    if (deps === 'missing' || deps === 'outdated') {
      this.log(id, deps === 'missing' ? 'Instalando as dependências antes de ligar...' : 'As dependências mudaram, atualizando...', 'ez');
      await this.installDeps(id);
    }
    let cmd;
    try { cmd = this._command(b); } catch (e) {
      l.status = 'error'; l.error = e.message; this._emit(id); throw e;
    }
    l.status = 'starting';
    l.error = null;
    this._emit(id);
    const env = { ...process.env, ...cmd.env, ...this.secrets.get(id), EZBOT: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const proc = spawn(cmd.file, cmd.args, { cwd: b.folder, env, windowsHide: true });
    l.proc = proc;
    l.startedAt = Date.now();
    this.log(id, fromRestart ? `Religando (tentativa ${l.restarts})...` : 'Ligando o bot...', 'ez');
    const out = (kind) => (d) => d.toString().split(/\r?\n/).filter(Boolean).forEach((line) => this.log(id, line, kind));
    proc.stdout.on('data', out('out'));
    proc.stderr.on('data', out('err'));
    proc.on('error', (e) => this.log(id, 'Erro ao ligar: ' + e.message, 'ez'));
    l.stableTimer = setTimeout(() => {
      if (l.proc === proc && l.status === 'starting') { l.status = 'running'; this._emit(id); }
    }, STABLE_AFTER);
    proc.on('exit', (code, signal) => this._onExit(id, proc, code, signal));
    return this.view(id);
  }

  _onExit(id, proc, code, signal) {
    const l = this._live(id);
    if (l.proc !== proc) return;
    clearTimeout(l.stableTimer);
    l.proc = null;
    const b = this.bots.find((x) => x.id === id);
    if (!l.wantRunning || !b) {
      l.status = 'stopped';
      this.log(id, 'Bot desligado.', 'ez');
      this._emit(id);
      l.onStopped && l.onStopped();
      return;
    }
    this.log(id, `O bot parou ${signal ? `(sinal ${signal})` : `(código ${code})`}.`, 'ez');
    if (code === 0 && !b.autoRestart) { l.status = 'stopped'; this._emit(id); return; }
    if (!b.autoRestart) {
      l.status = 'error';
      l.error = `O bot caiu (código ${code}). Olha os logs.`;
      l.wantRunning = false;
      this._emit(id);
      return;
    }
    const now = Date.now();
    l.crashes = l.crashes.filter((t) => now - t < CRASH_WINDOW).concat(now);
    if (l.crashes.length >= CRASH_LIMIT) {
      l.status = 'error';
      l.error = `O bot caiu ${CRASH_LIMIT} vezes em menos de 1 minuto, então parei de religar. Olha os logs pra ver o erro.`;
      l.wantRunning = false;
      this.log(id, l.error, 'ez');
      this._emit(id);
      return;
    }
    const delay = Math.min(30_000, 1000 * 2 ** (l.crashes.length - 1));
    l.restarts++;
    l.status = 'restarting';
    l.nextRetryAt = now + delay;
    this.log(id, `Religando em ${Math.round(delay / 1000)}s...`, 'ez');
    this._emit(id);
    l.retryTimer = setTimeout(() => {
      if (l.wantRunning) this.start(id, { fromRestart: true }).catch(() => {});
    }, delay);
  }

  _killTree(proc) {
    if (IS_WIN) {
      // no Windows o kill normal não pega os processos filhos
      execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
    } else {
      try { proc.kill('SIGTERM'); } catch {}
    }
  }

  async stop(id) {
    const l = this._live(id);
    l.wantRunning = false;
    clearTimeout(l.retryTimer);
    clearTimeout(l.stableTimer);
    l.nextRetryAt = null;
    if (!l.proc) {
      if (l.status !== 'installing') l.status = 'stopped';
      l.error = null;
      this._emit(id);
      return this.view(id);
    }
    l.status = 'stopping';
    this._emit(id);
    const proc = l.proc;
    await new Promise((resolve) => {
      l.onStopped = resolve;
      this._killTree(proc);
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} }, 5000);
      setTimeout(resolve, 7000);
    });
    l.onStopped = null;
    l.error = null;
    return this.view(id);
  }

  async restart(id) {
    await this.stop(id);
    return this.start(id);
  }
  async stopAll() {
    await Promise.all(this.bots.map((b) => this.stop(b.id).catch(() => {})));
  }
}

module.exports = { BotManager, SecretStore, detect, parseEnv };
