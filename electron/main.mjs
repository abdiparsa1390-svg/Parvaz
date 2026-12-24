import { app, BrowserWindow, dialog, Menu, screen, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const PORT = Number(process.env.PARVAZ_DESKTOP_PORT) || 18787;
const BASE = `http://127.0.0.1:${PORT}`;

app.setName('Parvaz');
process.env.PORT = String(PORT);
process.env.PARVAZ_DESKTOP = '1';

let win = null;
let pill = null;
let overlays = [];
let overlayShown = false;
let controlTimer = null;

function copyDir(src, dst) {
  try {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dst, { recursive: true });
    for (const it of fs.readdirSync(src, { withFileTypes: true })) {
      if (it.name.startsWith('.')) continue;
      const s = path.join(src, it.name);
      const d = path.join(dst, it.name);
      if (it.isDirectory()) copyDir(s, d);
      else if (!fs.existsSync(d)) fs.copyFileSync(s, d);
    }
  } catch {}
}

// Packaged desktop app keeps keys, stats and workspace files in the user's AppData folder,
// so a portable .exe can update without losing data. On first run the existing keys are copied.
function prepareUserData() {
  if (!app.isPackaged) return;
  const base = path.join(app.getPath('userData'), 'parvaz-data');
  const dataDir = path.join(base, 'data');
  const wsDir = path.join(base, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });
  const srcStore = path.join(root, 'server', 'data', 'store.json');
  const dstStore = path.join(dataDir, 'store.json');
  if (!fs.existsSync(dstStore) && fs.existsSync(srcStore)) {
    try {
      fs.copyFileSync(srcStore, dstStore);
    } catch {}
  }
  copyDir(path.join(root, 'server', 'workspace'), wsDir);
  process.env.PARVAZ_DATA_DIR = dataDir;
  process.env.PARVAZ_WORKSPACE_DIR = wsDir;
}

function buildMenu() {
  const template = [
    {
      label: 'ویرایش',
      submenu: [
        { role: 'undo', label: 'واگرد' },
        { role: 'redo', label: 'ازنو' },
        { type: 'separator' },
        { role: 'cut', label: 'برش' },
        { role: 'copy', label: 'کپی' },
        { role: 'paste', label: 'چسباندن' },
        { role: 'selectAll', label: 'انتخاب همه' },
      ],
    },
    {
      label: 'نمایش',
      submenu: [
        { role: 'reload', label: 'بارگذاری مجدد' },
        { role: 'toggleDevTools', label: 'ابزار توسعه' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'اندازه عادی' },
        { role: 'zoomIn', label: 'بزرگ‌نمایی' },
        { role: 'zoomOut', label: 'کوچک‌نمایی' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'تمام‌صفحه' },
        { role: 'quit', label: 'بستن برنامه' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --------------------- Control overlay (soft orange tint) ---------------------
function overlayHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none}
    .tint{position:fixed;inset:0;background:rgba(255,122,26,0.075);box-shadow:inset 0 0 0 2px rgba(255,122,26,0.35)}
  </style></head><body><div class="tint"></div></body></html>`;
}

function buildOverlays() {
  for (const o of overlays) {
    try {
      o.destroy();
    } catch {}
  }
  overlays = [];
  const html = overlayHtml();
  for (const disp of screen.getAllDisplays()) {
    const o = new BrowserWindow({
      x: disp.bounds.x,
      y: disp.bounds.y,
      width: disp.bounds.width,
      height: disp.bounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    try {
      o.setIgnoreMouseEvents(true);
      o.setAlwaysOnTop(true, 'screen-saver');
      o.setVisibleOnAllWorkspaces(true);
      o.setContentProtection(true);
      o.setFocusable(false);
    } catch {}
    o.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    overlays.push(o);
  }
}

function startControlWatch(dataDir) {
  const file = path.join(dataDir, 'control.json');
  controlTimer = setInterval(() => {
    let active = false;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      active = !!j.active && Date.now() < Number(j.until || 0);
    } catch {}
    if (active === overlayShown) return;
    overlayShown = active;
    for (const o of overlays) {
      try {
        if (active) o.showInactive();
        else o.hide();
      } catch {}
    }
  }, 120);
}

// Small always-on-top status pill at the bottom of the screen.
function createPill() {
  if (process.env.PARVAZ_CAPTURE) return;
  const disp = screen.getPrimaryDisplay();
  const w = 470;
  const h = 78;
  const x = Math.round(disp.workArea.x + (disp.workArea.width - w) / 2);
  const y = Math.round(disp.workArea.y + disp.workArea.height - h - 12);
  pill = new BrowserWindow({
    width: w,
    height: h,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  try {
    pill.setAlwaysOnTop(true, 'screen-saver');
    pill.setVisibleOnAllWorkspaces(true);
    pill.setContentProtection(true);
  } catch {}
  pill.loadURL(BASE + '/?pill=1');
  pill.once('ready-to-show', () => pill?.showInactive());
  pill.on('closed', () => {
    pill = null;
  });
}

function createWindow() {
  const iconPath = path.join(root, 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1360,
    height: 870,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: '#0c0806',
    title: 'پرواز — دستیار سریع کامپیوتر',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: !process.env.PARVAZ_CAPTURE,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win?.show());
  if (process.env.PARVAZ_CAPTURE) {
    win.webContents.once('did-finish-load', () => {
      const delay = Number(process.env.PARVAZ_CAPTURE_DELAY) || 1800;
      const sendText = process.env.PARVAZ_CAPTURE_SEND || '';
      setTimeout(async () => {
        if (sendText) {
          try {
            await win.webContents.executeJavaScript(`
              (() => {
                const ta = document.querySelector('.composer2 textarea') || document.querySelector('textarea');
                if (!ta) return false;
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
                setter.call(ta, ${JSON.stringify(sendText)});
                ta.dispatchEvent(new Event('input', { bubbles: true }));
                setTimeout(() => {
                  const btn = document.querySelector('.send2') || document.querySelector('.send-btn');
                  if (btn) btn.click();
                }, 250);
                return true;
              })()
            `);
          } catch (e) {
            console.error('[capture] send failed', e);
          }
          await new Promise((r) => setTimeout(r, Number(process.env.PARVAZ_CAPTURE_AFTER) || 9000));
        }
        try {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.PARVAZ_CAPTURE, img.toPNG());
          console.log('[capture] saved', process.env.PARVAZ_CAPTURE);
        } catch (e) {
          console.error('[capture] failed', e);
        }
        app.quit();
      }, delay);
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => {
    win = null;
    if (pill) {
      try {
        pill.destroy();
      } catch {}
      pill = null;
    }
    if (controlTimer) clearInterval(controlTimer);
    for (const o of overlays) {
      try {
        o.destroy();
      } catch {}
    }
    overlays = [];
  });
  win.loadURL(BASE);
}

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function boot() {
  prepareUserData();
  buildMenu();

  // Allow microphone, clipboard and media inside the app window.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(['media', 'clipboard-read', 'clipboard-sanitized-write', 'notifications'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => {
    return ['media', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission);
  });

  try {
    await import(pathToFileURL(path.join(root, 'server', 'index.mjs')).href);
  } catch (e) {
    dialog.showErrorBox('خطا در شروع پرواز', `سرور داخلی اجرا نشد:\n${String(e?.message || e)}`);
    app.quit();
    return;
  }

  const ok = await waitForServer();
  if (!ok) {
    dialog.showErrorBox('خطا در شروع پرواز', 'سرور داخلی در زمان مناسب پاسخ نداد.');
    app.quit();
    return;
  }
  const dataDir = process.env.PARVAZ_DATA_DIR || path.join(root, 'server', 'data');
  buildOverlays();
  startControlWatch(dataDir);
  screen.on('display-added', buildOverlays);
  screen.on('display-removed', buildOverlays);
  screen.on('display-metrics-changed', buildOverlays);
  createWindow();
  createPill();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(boot);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) boot();
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
}
