// EZbot - Node (com npm) e Python (com pip).
// No Windows ele baixa versões portáteis e guarda dentro da pasta do app. No Linux/Mac usa as do sistema.

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const exe = (n) => (IS_WIN ? n + '.exe' : n);
const PYTHON_VERSION = '3.12.10';

function which(names) {
  for (const name of names) {
    for (const d of (process.env.PATH || '').split(path.delimiter)) {
      if (!d) continue;
      const p = path.join(d, exe(name));
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
function run(file, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, maxBuffer: 20 * 1024 * 1024, ...opts }, (err, stdout, stderr) =>
      err ? reject(Object.assign(err, { message: err.message + '\n' + (stderr || '') })) : resolve(stdout));
  });
}
async function download(url, dest, onProgress = () => {}) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest + '.part');
  let done = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    done += value.length;
    if (!out.write(value)) await new Promise((r) => out.once('drain', r));
    onProgress({ done, total });
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  fs.renameSync(dest + '.part', dest);
}

class Runtimes {
  constructor(binDir) {
    this.binDir = binDir;
    fs.mkdirSync(binDir, { recursive: true });
  }

  // ---------- Node ----------
  _ownNodeDir() {
    const base = path.join(this.binDir, 'node');
    if (!fs.existsSync(base)) return null;
    const sub = fs.readdirSync(base).find((d) => fs.existsSync(path.join(base, d, exe('node'))));
    return sub ? path.join(base, sub) : null;
  }
  node() {
    const own = this._ownNodeDir();
    if (own) return path.join(own, exe('node'));
    return process.env.EZ_NODE || which(['node']);
  }
  // npm é rodado como "node npm-cli.js", assim funciona igual em todo sistema
  npm() {
    const node = this.node();
    if (!node) return null;
    const dir = path.dirname(node);
    const candidates = [
      path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Windows (zip)
      path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js') // Linux/Mac
    ];
    const cli = candidates.find((c) => fs.existsSync(c));
    return cli ? { file: node, args: [cli] } : null;
  }
  async installNode(onProgress) {
    if (!IS_WIN) throw new Error('No Linux/Mac instala o Node pelo sistema (ex: sudo apt install nodejs npm).');
    const idx = await (await fetch('https://nodejs.org/dist/index.json')).json();
    const lts = idx.find((v) => v.lts && v.files.includes('win-x64-zip'));
    if (!lts) throw new Error('Não achei uma versão LTS do Node pra baixar.');
    const name = `node-${lts.version}-win-x64`;
    const zip = path.join(this.binDir, 'node.zip');
    await download(`https://nodejs.org/dist/${lts.version}/${name}.zip`, zip, (p) => onProgress && onProgress({ what: 'node', ...p }));
    const dir = path.join(this.binDir, 'node');
    fs.mkdirSync(dir, { recursive: true });
    await run('tar', ['-xf', zip, '-C', dir]);
    fs.rmSync(zip, { force: true });
    if (!this.npm()) throw new Error('Baixei o Node mas não achei o npm dentro.');
  }

  // ---------- Python ----------
  _ownPythonDir() {
    const d = path.join(this.binDir, 'python');
    return fs.existsSync(path.join(d, exe('python'))) ? d : null;
  }
  python() {
    const own = this._ownPythonDir();
    if (own) return path.join(own, exe('python'));
    return process.env.EZ_PYTHON || which(IS_WIN ? ['python', 'py'] : ['python3', 'python']);
  }
  async hasPip() {
    const py = this.python();
    if (!py) return false;
    try {
      await run(py, ['-m', 'pip', '--version']);
      return true;
    } catch {
      return false;
    }
  }
  async installPython(onProgress) {
    if (!IS_WIN) throw new Error('No Linux/Mac instala o Python pelo sistema (ex: sudo apt install python3 python3-pip).');
    const dir = path.join(this.binDir, 'python');
    const zip = path.join(this.binDir, 'python.zip');
    await download(`https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-embed-amd64.zip`, zip, (p) => onProgress && onProgress({ what: 'python', ...p }));
    fs.mkdirSync(dir, { recursive: true });
    await run('tar', ['-xf', zip, '-C', dir]);
    fs.rmSync(zip, { force: true });
    // o Python "embutível" vem sem pip e sem site-packages: liga os dois
    const pth = fs.readdirSync(dir).find((f) => /^python\d+\._pth$/.test(f));
    if (pth) {
      const lines = fs.readFileSync(path.join(dir, pth), 'utf8').split(/\r?\n/).filter((l) => l && !/^#?\s*import site/.test(l));
      lines.push('Lib\\site-packages', 'import site');
      fs.writeFileSync(path.join(dir, pth), lines.join('\r\n') + '\r\n');
    }
    onProgress && onProgress({ what: 'pip', done: 0, total: 0 });
    const getPip = path.join(dir, 'get-pip.py');
    await download('https://bootstrap.pypa.io/get-pip.py', getPip);
    await run(path.join(dir, exe('python')), [getPip, '--no-warn-script-location'], { cwd: dir });
    fs.rmSync(getPip, { force: true });
    if (!(await this.hasPip())) throw new Error('Instalei o Python mas o pip não funcionou.');
  }

  async state() {
    return { node: this.node(), npm: !!this.npm(), python: this.python(), pip: await this.hasPip(), canDownload: IS_WIN };
  }
}

module.exports = { Runtimes, IS_WIN };
