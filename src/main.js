const { app, BrowserWindow, ipcMain, nativeImage, Tray, Menu, shell, Notification } = require('electron');
const path = require('path');
const fs   = require('fs');
const bot  = require('./bot');

const appIconYolu = path.join(__dirname, '..', 'images', 'uygulama.png');
let appIcon = nativeImage.createEmpty();
try {
  appIcon = nativeImage.createFromBuffer(fs.readFileSync(appIconYolu));
} catch (_) {}
const dataFile = path.join(app.getPath('userData'), 'ayarlar.json');

let win;
let tray;
let kureselIptal = false;
const aktifIslemler = new Map();

function ayarOku() {
  try { return JSON.parse(fs.readFileSync(dataFile, 'utf8')); }
  catch { return { tokenler: [] }; }
}

function ayarYaz(data) {
  fs.writeFileSync(dataFile, JSON.stringify(data, null, 2), 'utf8');
}

function createWindow() {
  app.setAppUserModelId('Json Orbs');

  win = new BrowserWindow({
    width: 500,
    height: 740,
    resizable: false,
    frame: false,
    titleBarStyle: 'hidden',
    title: 'Json Orbs',
    icon: appIcon,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
    autoHideMenuBar: true,
    opacity: 0,
  });

  win.loadFile(path.join(__dirname, 'renderer.html'));

  win.once('ready-to-show', () => {
    win.show();
    let op = 0;
    const fade = setInterval(() => {
      op = Math.min(op + 0.07, 1);
      win.setOpacity(op);
      if (op >= 1) clearInterval(fade);
    }, 16);
  });

  win.on('close', (e) => {
    e.preventDefault();
    win.hide();
  });
}

function createTray() {
  tray = new Tray(appIcon.isEmpty() ? nativeImage.createEmpty() : appIcon);
  tray.setToolTip('Json Orbs');

  const menu = Menu.buildFromTemplate([
    { label: 'Aç',   click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    { label: 'Çıkış', click: () => { app.exit(0); } },
  ]);

  tray.setContextMenu(menu);
  tray.on('double-click', () => { win.show(); win.focus(); });
}

app.whenReady().then(() => {
  createWindow();
  createTray();
});

app.on('window-all-closed', () => {});
app.on('before-quit', () => { aktifIslemler.forEach((islem) => islem.iptalEt()); });

ipcMain.on('minimize',  () => win.minimize());
ipcMain.on('kapat',     () => win.hide());
ipcMain.on('openLink',  (_, url) => shell.openExternal(url));

ipcMain.handle('ayarOku',  () => ayarOku());
ipcMain.handle('ayarYaz',  (_, data) => { ayarYaz(data); return true; });

function bildirimGoster({ baslik, mesaj }) {
  if (!Notification.isSupported()) return;
  try {
    new Notification({ title: baslik, body: mesaj, icon: appIcon.isEmpty() ? undefined : appIcon }).show();
  } catch (_) {}
}

ipcMain.handle('baslat', async (_, { tokenler }) => {
  kureselIptal = false;

  const islemler = tokenler.map((token) => {
    const islem = bot.calistir(token, (mesaj, tip) => {
      win.webContents.send('log', { token, mesaj, tip });
    }, (durum) => {
      win.webContents.send('durum', { token, ...durum });
    }, (bildirim) => {
      bildirimGoster(bildirim);
    });
    aktifIslemler.set(token, islem);
    return islem.promise.finally(() => aktifIslemler.delete(token));
  });

  const sonuclar = await Promise.all(islemler);

  const toplamTamam = sonuclar.reduce((a, s) => a + (s.completed || 0), 0);
  const toplamHata = sonuclar.reduce((a, s) => a + (s.errors || 0), 0);
  const iptal = sonuclar.some((s) => s.fatal === 'iptal');

  bildirimGoster({
    baslik: iptal ? 'Json Orbs — Durduruldu' : 'Json Orbs — Tamamlandı',
    mesaj: iptal
      ? `İşlem durduruldu. ✅${toplamTamam} tamamlandı, ❌${toplamHata} hata.`
      : `Tüm hesaplar bitti. ✅${toplamTamam} quest tamamlandı, ❌${toplamHata} hata.`,
  });
  shell.beep();

  return sonuclar;
});

ipcMain.on('durdur', () => {
  kureselIptal = true;
  aktifIslemler.forEach((islem) => islem.iptalEt());
  aktifIslemler.clear();
  win.webContents.send('log', { mesaj: 'Durdurma isteği iletildi.', tip: 'uyari' });
});
