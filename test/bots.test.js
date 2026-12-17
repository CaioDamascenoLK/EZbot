// Testes do EZbot com bots de verdade (npm e pip de verdade).
// Uso: npm test

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { BotManager, detect, parseEnv } = require('../src/bots');
const { Runtimes } = require('../src/runtimes');

const base = path.join(__dirname, '..', '.test-data');
fs.rmSync(base, { recursive: true, force: true });
const w = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (s) => console.log('✔', s);
async function waitFor(fn, ms = 20000, what = 'condição') {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return; await sleep(150); }
  throw new Error('Esperei demais por: ' + what);
}

// cifra de teste (no app é o safeStorage do Windows)
const cipher = {
  encrypt: (s) => Buffer.from(s).map((c) => c ^ 77).toString('base64'),
  decrypt: (s) => Buffer.from(s, 'base64').map((c) => c ^ 77).toString()
};

(async () => {
  // ---------- bots de exemplo ----------
  const nodeBot = path.join(base, 'bots', 'bot-da-leunasp');
  w(path.join(nodeBot, 'package.json'), JSON.stringify({ name: 'bot', main: 'index.js', dependencies: { ms: '2.1.3' } }));
  w(path.join(nodeBot, 'index.js'), `const ms = require('ms');
console.log('Bot ligado! token começa com', (process.env.DISCORD_TOKEN || '').slice(0, 4), 'e 2 dias =', ms('2d'));
setInterval(() => {}, 1000);`);
  w(path.join(nodeBot, '.env'), 'DISCORD_TOKEN="abc-super-secreto"\n# comentario\nPREFIXO=!\n');
  fs.mkdirSync(path.join(nodeBot, '.git'));

  const pyBot = path.join(base, 'bots', 'bot-python');
  w(path.join(pyBot, 'requirements.txt'), 'six==1.17.0\n');
  w(path.join(pyBot, 'main.py'), `import os, time, six
import helper
print("Python ligado! six", six.__version__, "token:", os.environ.get("TOKEN", "")[:3], helper.oi())
while True: time.sleep(1)`);
  w(path.join(pyBot, 'helper.py'), 'def oi(): return "helper ok"\n');

  const crashBot = path.join(base, 'bots', 'bot-quebrado');
  w(path.join(crashBot, 'bot.js'), `console.error('Erro: token inválido'); process.exit(1);`);

  const empty = path.join(base, 'bots', 'vazio');
  w(path.join(empty, 'leia.txt'), 'nada');

  // ---------- detecção ----------
  assert.deepEqual(detect(nodeBot), { lang: 'node', entry: 'index.js' });
  assert.deepEqual(detect(pyBot), { lang: 'python', entry: 'main.py' });
  assert.deepEqual(detect(crashBot), { lang: 'node', entry: 'bot.js' });
  assert.deepEqual(parseEnv('A=1\nB="x y"\nexport C=3 # oi\n#D=4'), { A: '1', B: 'x y', C: '3' });
  step('detecta bot Node e Python e lê .env');

  const runtimes = new Runtimes(path.join(base, 'bin'));
  const bots = new BotManager({ dataDir: path.join(base, 'ezbot'), runtimes, cipher });
  try {
    assert.throws(() => bots.add(empty), /Não achei um bot/);

    // ---------- Node ----------
    const n = bots.add(nodeBot, 'Bot da LEUNASP');
    assert.equal(n.deps, 'missing');
    assert.ok(n.warnings.includes('env-not-ignored'));
    assert.ok(n.warnings.includes('env-importable'));
    let v = bots.importEnv(n.id);
    assert.deepEqual(v.secretKeys.sort(), ['DISCORD_TOKEN', 'PREFIXO']);
    v = bots.ignoreEnv(n.id);
    assert.ok(!v.warnings.includes('env-not-ignored'));
    const raw = fs.readFileSync(path.join(base, 'ezbot', 'secrets.json'), 'utf8');
    assert.ok(!raw.includes('super-secreto'));
    step('segredos: importa o .env, guarda criptografado e põe o .env no .gitignore');

    await bots.start(n.id); // instala sozinho (npm install de verdade) e liga
    await waitFor(() => bots.logs(n.id).some((l) => /Bot ligado!/.test(l.line)), 120000, 'bot node ligar');
    const line = bots.logs(n.id).find((l) => /Bot ligado!/.test(l.line)).line;
    assert.match(line, /token começa com abc- e 2 dias = 172800000/);
    await waitFor(() => bots.view(n.id).status === 'running', 8000, 'status running');
    assert.equal(bots.view(n.id).deps, 'ok');
    step('Node: npm install sozinho, liga, recebe o token do cofre e fica "online"');

    // ---------- Python ----------
    const p = bots.add(pyBot);
    assert.equal(p.lang, 'python');
    bots.setSecret(p.id, 'TOKEN', 'xyz123');
    await bots.start(p.id);
    await waitFor(() => bots.logs(p.id).some((l) => /Python ligado!/.test(l.line)), 120000, 'bot python ligar');
    assert.match(bots.logs(p.id).find((l) => /Python ligado/.test(l.line)).line, /six 1\.17\.0 token: xyz helper ok/);
    assert.ok(fs.existsSync(path.join(base, 'ezbot', 'py-packages', p.id, 'six.py')));
    assert.ok(!fs.existsSync(path.join(pyBot, 'six.py')));
    step('Python: pip install numa pasta só do bot, liga, importa arquivos do próprio bot e recebe o segredo');

    // requirements mudou = dependências desatualizadas
    await bots.stop(p.id);
    await sleep(1100);
    fs.appendFileSync(path.join(pyBot, 'requirements.txt'), '\n');
    assert.equal(bots.view(p.id).deps, 'outdated');
    step('percebe quando o requirements.txt muda');

    // ---------- parar não religa ----------
    await bots.stop(n.id);
    assert.equal(bots.view(n.id).status, 'stopped');
    await sleep(1500);
    assert.equal(bots.view(n.id).status, 'stopped');
    step('desligar de propósito não religa');

    // ---------- bot que cai ----------
    const c = bots.add(crashBot);
    await bots.start(c.id);
    await waitFor(() => bots.view(c.id).status === 'restarting', 5000, 'religando');
    await waitFor(() => bots.view(c.id).status === 'error', 30000, 'desistir');
    v = bots.view(c.id);
    assert.equal(v.restarts, 4);
    assert.match(v.error, /caiu 5 vezes/);
    assert.ok(bots.logs(c.id).some((l) => l.kind === 'err' && /token inválido/.test(l.line)));
    step('bot que cai: religa com espera crescente (1s, 2s, 4s, 8s) e desiste depois de 5 quedas');

    // ---------- salvo ----------
    const again = new BotManager({ dataDir: path.join(base, 'ezbot'), runtimes, cipher });
    assert.equal(again.list().length, 3);
    assert.equal(again.secrets.get(n.id).DISCORD_TOKEN, 'abc-super-secreto');
    await bots.remove(c.id);
    assert.equal(bots.list().length, 2);
    step('bots e segredos ficam salvos; remover limpa tudo');

    await bots.stopAll();
    console.log('\nTudo certo 🎉');
  } catch (e) {
    console.error('\n✘ FALHOU:', e);
    for (const b of bots.bots) console.error(`--- ${b.name}\n` + bots.logs(b.id).slice(-10).map((l) => l.line).join('\n'));
    await bots.stopAll();
    process.exitCode = 1;
  }
})();
