// EZbot - processo principal do Electron.
// Fica na bandeja do Windows: fechar a janela não desliga os bots.

const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage, Notification, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { BotManager } = require('./bots');
const { Runtimes } = require('./runtimes');

let win;
let tray;
let bots;
let runtimes;
let settings;
let settingsFile;
let quitting = false;
const startHidden = process.argv.includes('--hidden');

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => showWindow());

function send(ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
}

// cofre: usa a criptografia do Windows (DPAPI) quando disponível
function makeCipher() {
  if (safeStorage.isEncryptionAvailable()) {
    return {
      encrypted: true,
      encrypt: (s) => 'v1:' + safeStorage.encryptString(s).toString('base64'),
      decrypt: (s) => (s.startsWith('v1:') ? safeStorage.decryptString(Buffer.from(s.slice(3), 'base64')) : Buffer.from(s, 'base64').toString('utf8'))
    };
  }
  return { encrypted: false, encrypt: (s) => Buffer.from(s, 'utf8').toString('base64'), decrypt: (s) => Buffer.from(s, 'base64').toString('utf8') };
}

function loadSettings() {
  try { return { closeToTray: true, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) }; } catch { return { closeToTray: true }; }
}
function saveSettings() {
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  win.show();
  win.focus();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: !startHidden,
    backgroundColor: '#100d1c',
    title: 'EZbot',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (quitting || !settings.closeToTray) return;
    e.preventDefault();
    win.hide();
    if (!settings.toldAboutTray && Notification.isSupported()) {
      new Notification({ title: 'O EZbot continua rodando', body: 'Teus bots seguem ligados. O EZbot fica no ícone perto do relógio.' }).show();
      settings.toldAboutTray = true;
      saveSettings();
    }
  });
}

function updateTray() {
  if (!tray) return;
  const running = bots.list().filter((b) => ['running', 'starting', 'restarting'].includes(b.status)).length;
  tray.setToolTip(`EZbot · ${running} ${running === 1 ? 'bot ligado' : 'bots ligados'}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir EZbot', click: showWindow },
    { label: `${running} ${running === 1 ? 'bot ligado' : 'bots ligados'}`, enabled: false },
    { type: 'separator' },
    { label: 'Sair (desliga os bots)', click: () => { quitting = true; app.quit(); } }
  ]));
}

const api = {
  getState: async () => ({
    bots: bots.list(),
    runtimes: await runtimes.state(),
    vaultEncrypted: bots.secrets.cipher.encrypted,
    settings: { ...settings, openAtLogin: app.getLoginItemSettings().openAtLogin },
    platform: process.platform
  }),
  pickAndAdd: async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Escolhe a pasta do bot', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return bots.add(r.filePaths[0]);
  },
  update: (id, ch) => bots.update(id, ch),
  remove: (id) => bots.remove(id),
  start: (id) => bots.start(id),
  stop: (id) => bots.stop(id),
  restart: (id) => bots.restart(id),
  installDeps: (id) => bots.installDeps(id),
  logs: (id) => bots.logs(id),
  setSecret: (id, k, v) => bots.setSecret(id, k, v),
  removeSecret: (id, k) => bots.removeSecret(id, k),
  revealSecret: (id, k) => bots.secrets.get(id)[k] ?? '',
  importEnv: (id) => bots.importEnv(id),
  ignoreEnv: (id) => bots.ignoreEnv(id),
  installNode: () => runtimes.installNode((p) => send('progress', p)),
  installPython: () => runtimes.installPython((p) => send('progress', p)),
  setSettings: (ch) => {
    if (ch.openAtLogin !== undefined) app.setLoginItemSettings({ openAtLogin: !!ch.openAtLogin, args: ['--hidden'] });
    if (ch.closeToTray !== undefined) settings.closeToTray = !!ch.closeToTray;
    saveSettings();
    return { ...settings, openAtLogin: app.getLoginItemSettings().openAtLogin };
  },
  openFolder: (id) => shell.openPath(bots.get(id).folder)
};

ipcMain.handle('ez', async (_e, method, args) => {
  const fn = api[method];
  if (!fn) return { ok: false, error: `Método desconhecido: ${method}` };
  try {
    return { ok: true, data: await fn(...(args || [])) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

app.whenReady().then(() => {
  const base = process.env.EZ_DATA_DIR || path.join(app.getPath('userData'), 'ezbot');
  fs.mkdirSync(base, { recursive: true });
  settingsFile = path.join(base, 'settings.json');
  settings = loadSettings();
  runtimes = new Runtimes(path.join(base, 'bin'));
  bots = new BotManager({ dataDir: base, runtimes, cipher: makeCipher() });

  let lastStatus = {};
  bots.on('bot', (b) => {
    send('bot', b);
    updateTray();
    // avisa no Windows quando um bot desiste de religar
    if (b.status === 'error' && lastStatus[b.id] !== 'error' && Notification.isSupported() && (!win || !win.isVisible())) {
      new Notification({ title: `${b.name} caiu`, body: b.error || 'Abre o EZbot pra ver os logs.' }).show();
    }
    lastStatus[b.id] = b.status;
  });
  bots.on('log', (l) => send('log', l));

  createWindow();
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray.png')));
  tray.on('click', showWindow);
  updateTray();

  for (const b of bots.bots) if (b.autoStart) bots.start(b.id).catch(() => {});
});

// desliga os bots direitinho antes de sair de verdade
app.on('before-quit', async (e) => {
  quitting = true;
  if (!bots || bots.__stopped) return;
  e.preventDefault();
  try { await bots.stopAll(); } finally {
    bots.__stopped = true;
    app.quit();
  }
});

app.on('window-all-closed', () => {
  if (!settings || !settings.closeToTray || quitting) app.quit();
});
