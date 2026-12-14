'use strict';

const { app, BrowserWindow, Menu, shell, dialog, ipcMain, clipboard } = require('electron');
const https = require('https');
const path = require('path');
const fs = require('fs');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

let mainWindow = null;

/* ========================= 文件路径 ========================= */

/**
 * 旧版（VaultLedger）的数据目录名。
 * Electron 的 userData 默认取 package.json 的 name 字段，
 * 产品更名后 name 变为 zanyu，目录也跟着变。
 * 如果不做迁移，老用户升级后会看到一个空账本 —— 数据其实还在旧目录里。
 */
const LEGACY_DIR_NAMES = ['vaultledger', 'VaultLedger'];

/** 把旧目录里的数据搬到新目录，只搬一次，且绝不覆盖已有文件 */
function migrateLegacyData(targetDir) {
  try {
    const base = app.getPath('appData');           // macOS: ~/Library/Application Support
    for (const legacy of LEGACY_DIR_NAMES) {
      const oldDir = path.join(base, legacy);
      if (!fs.existsSync(oldDir)) continue;
      if (path.resolve(oldDir) === path.resolve(targetDir)) continue;

      // 迁移标记：搬过就不再重复，避免用户删掉书签后又"复活"旧数据
      const stamp = path.join(targetDir, '.migrated-from-' + legacy.toLowerCase());
      if (fs.existsSync(stamp)) continue;

      const files = ['accounts.json', 'vault.json'];
      let moved = 0;

      for (const f of files) {
        const src = path.join(oldDir, f);
        const dst = path.join(targetDir, f);
        if (!fs.existsSync(src)) continue;
        // 目标已存在则不覆盖：以新目录的数据为准
        if (fs.existsSync(dst)) continue;
        try {
          fs.copyFileSync(src, dst);
          moved++;
        } catch { /* 单个文件失败不影响其它 */ }
      }

      // 备份目录一并搬过来
      const oldBackups = path.join(oldDir, 'backups');
      const newBackups = path.join(targetDir, 'backups');
      if (fs.existsSync(oldBackups) && !fs.existsSync(newBackups)) {
        try {
          fs.cpSync(oldBackups, newBackups, { recursive: true });
          moved++;
        } catch { /* 忽略 */ }
      }

      if (moved > 0) {
        try { fs.writeFileSync(stamp, new Date().toISOString(), 'utf8'); } catch { /* 忽略 */ }
        console.log(`[migrate] 已从 ${legacy} 迁移 ${moved} 项数据到 ${path.basename(targetDir)}`);
      }
    }
  } catch (err) {
    console.error('[migrate] 旧数据迁移失败：', err.message);
  }
}

function dataDir() {
  const dir = app.getPath('userData');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  migrateLegacyData(dir);
  return dir;
}
const indexPath = () => path.join(dataDir(), 'accounts.json');
const vaultPath = () => path.join(dataDir(), 'vault.json');
const backupDir = () => {
  const d = path.join(dataDir(), 'backups');
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  return d;
};

function readJson(p, fallback) {
  try {
    if (!fs.existsSync(p)) return fallback;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

/** 原子写入：先写临时文件再 rename，避免断电/崩溃造成半截文件 */
function writeJson(p, obj) {
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, p);
}

/* ========================= 窗口 ========================= */

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1260,
    height: 840,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#f2f6fc',
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'default',
    ...(IS_MAC ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    icon: IS_WIN ? path.join(__dirname, 'assets', 'icon.ico')
                 : path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // 导航守卫：应用窗口只允许停留在本地页面。
  // 任何外部链接（作者主页、行情源等）一律交给系统浏览器，
  // 防止渲染进程被导航到远程页面后失去 preload 与本地状态。
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow.webContents.getURL();
    if (url !== current) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  // 同步拦截窗口级别的 location 赋值（will-navigate 偶尔漏掉 hash 变更）
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame && /^https?:/i.test(event.url)) {
      event.preventDefault();
      shell.openExternal(event.url);
    }
  });
}

/* ========================= HTTP 工具 ========================= */

function httpGet(url, { timeout = 9000, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept': 'application/json,text/plain,*/*',
        ...headers
      }
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return httpGet(new URL(res.headers.location, url).toString(), { timeout, headers })
          .then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ buffer: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.setTimeout(timeout);
  });
}

function decodeText(buffer, contentType = '') {
  // A 股接口返回 GBK；先按 UTF-8 严格解码，失败再回退 GBK
  const head = buffer.slice(0, 3);
  const hasBom = head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return hasBom ? text.slice(1) : text;
  } catch {
    try { return new TextDecoder('gbk').decode(buffer); }
    catch { return buffer.toString('utf8'); }
  }
}

/* ========================= 行情 ========================= */

/** 市场代码 → Yahoo 符号 */
function toYahoo(market, code) {
  const c = String(code || '').trim().toUpperCase().replace(/\s/g, '');
  switch (market) {
    case 'A':  // 沪 / 深 / 北
      if (/^6/.test(c)) return c + '.SS';
      if (/^[03]/.test(c)) return c + '.SZ';
      if (/^[48]/.test(c)) return c + '.BJ';
      return c + '.SS';
    case 'HK': {
      const digits = c.replace(/^HK/, '').replace(/^0*/, '') || c;
      return String(digits).padStart(1, '0').padStart(4, '0') + '.HK';
    }
    case 'US': return c.replace(/^US/, '');
    case 'JP': return c.replace(/\.T$/, '') + '.T';
    case 'TW': return c.replace(/\.TW$/, '') + '.TW';
    default: return c;
  }
}

/** 市场代码 → 腾讯符号（仅 A / HK / US 覆盖） */
function toTencent(market, code) {
  const c = String(code || '').trim().toUpperCase().replace(/\s/g, '');
  switch (market) {
    case 'A':
      if (/^6/.test(c)) return 'sh' + c;
      if (/^[03]/.test(c)) return 'sz' + c;
      if (/^[48]/.test(c)) return 'bj' + c;
      return 'sh' + c;
    case 'HK': {
      const d = c.replace(/^HK/, '');
      return 'hk' + d.padStart(5, '0');
    }
    case 'US': return 'us' + c.replace(/^US/, '');
    default: return null;
  }
}

async function fetchYahooOne(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
  const { buffer } = await httpGet(url, { timeout: 8000 });
  const json = JSON.parse(buffer.toString('utf8'));
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.meta) throw new Error('无行情数据');
  const m = r.meta;
  const price = m.regularMarketPrice;
  if (typeof price !== 'number' || !isFinite(price)) throw new Error('无有效价格');
  return {
    price,
    prevClose: typeof m.chartPreviousClose === 'number' ? m.chartPreviousClose
             : (typeof m.previousClose === 'number' ? m.previousClose : price),
    currency: m.currency || '',
    name: m.shortName || m.symbol || '',
    time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
    source: 'Yahoo'
  };
}

function parseTencentLine(line) {
  // v_sh600519="1~贵州茅台~600519~1525.52~1523.00~..."
  const m = line.match(/^v_([a-z]{2}[A-Za-z0-9.]+)="([^"]*)"/);
  if (!m) return null;
  const f = m[2].split('~');
  if (f.length < 33) return null;
  const price = parseFloat(f[3]);
  const prev = parseFloat(f[4]);
  if (!isFinite(price) || price <= 0) return null;
  return {
    key: m[1],
    price,
    prevClose: isFinite(prev) && prev > 0 ? prev : price,
    name: f[1] || '',
    time: Date.now(),
    source: '腾讯'
  };
}

async function fetchTencentBatch(items) {
  // items: [{tkey}]；一次请求多只，接口用逗号分隔
  const out = {};
  const groups = [];
  const CHUNK = 20;
  for (let i = 0; i < items.length; i += CHUNK) groups.push(items.slice(i, i + CHUNK));

  for (const group of groups) {
    const q = group.map(x => x.tkey).join(',');
    try {
      const { buffer } = await httpGet('https://qt.gtimg.cn/q=' + q, { timeout: 8000 });
      const text = decodeText(buffer);
      for (const line of text.split(';')) {
        const parsed = parseTencentLine(line.trim());
        if (parsed) out[parsed.key] = parsed;
      }
    } catch { /* 整批失败，交给上层标记 */ }
  }
  return out;
}

ipcMain.handle('quotes:fetch', async (_e, list) => {
  const items = Array.isArray(list) ? list : [];
  const result = {};
  if (!items.length) return { ok: true, quotes: result, at: Date.now() };

  // 1) 先用 Yahoo 逐只取（覆盖五市场）
  const needTencent = [];
  await Promise.all(items.map(async it => {
    const ysym = toYahoo(it.market, it.code);
    try {
      const q = await fetchYahooOne(ysym);
      result[it.id] = { ...q, symbol: ysym };
    } catch {
      const tkey = toTencent(it.market, it.code);
      if (tkey) needTencent.push({ ...it, tkey, ysym });
    }
  }));

  // 2) 失败的用腾讯兜底
  if (needTencent.length) {
    const tmap = await fetchTencentBatch(needTencent);
    for (const it of needTencent) {
      const t = tmap[it.tkey];
      if (t) {
        result[it.id] = {
          price: t.price,
          prevClose: t.prevClose,
          currency: '',
          name: t.name,
          time: t.time,
          source: '腾讯',
          symbol: it.ysym
        };
      }
    }
  }

  const failed = items.filter(it => !result[it.id]).map(it => it.id);
  return { ok: true, quotes: result, failed, at: Date.now() };
});

/* ========================= 汇率 ========================= */

let fxCache = { at: 0, data: null };

ipcMain.handle('fx:fetch', async (_e, force) => {
  const SIX_HOURS = 6 * 3600 * 1000;
  if (!force && fxCache.data && Date.now() - fxCache.at < SIX_HOURS) {
    return { ok: true, ...fxCache.data, cached: true };
  }
  try {
    const { buffer } = await httpGet('https://open.er-api.com/v6/latest/CNY', { timeout: 9000 });
    const j = JSON.parse(buffer.toString('utf8'));
    if (!j || j.result !== 'success' || !j.rates) throw new Error('汇率数据异常');
    const payload = {
      base: 'CNY',
      rates: j.rates,
      updatedAt: (j.time_last_update_unix || 0) * 1000 || Date.now(),
      provider: 'exchangerate-api.com'
    };
    fxCache = { at: Date.now(), data: payload };
    return { ok: true, ...payload, cached: false };
  } catch (err) {
    if (fxCache.data) return { ok: true, ...fxCache.data, cached: true, stale: true, error: err.message };
    return { ok: false, error: err.message };
  }
});

/* ========================= 存储 ========================= */

ipcMain.handle('vault:loadIndex', () => readJson(indexPath(), { accounts: [] }));
ipcMain.handle('vault:saveIndex', (_e, obj) => {
  try { writeJson(indexPath(), obj || { accounts: [] }); return { ok: true }; }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('vault:load', () => readJson(vaultPath(), { records: [] }));
ipcMain.handle('vault:save', (_e, obj) => {
  try {
    const safe = { records: Array.isArray(obj && obj.records) ? obj.records : [] };
    writeJson(vaultPath(), safe);
    return { ok: true, bytes: fs.statSync(vaultPath()).size, count: safe.records.length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('vault:path', () => ({ dir: dataDir(), db: vaultPath(), index: indexPath() }));

ipcMain.handle('vault:stats', () => {
  const v = readJson(vaultPath(), { records: [] });
  let bytes = 0;
  try { bytes = fs.statSync(vaultPath()).size; } catch { bytes = 0; }
  return { count: (v.records || []).length, bytes };
});

/* ========================= 文件 ========================= */

ipcMain.handle('file:pickCsv', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择要导入的 CSV 文件',
    properties: ['openFile'],
    filters: [{ name: 'CSV 表格', extensions: ['csv', 'txt'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  const p = res.filePaths[0];
  try {
    const buffer = fs.readFileSync(p);
    return { ok: true, name: path.basename(p), text: decodeText(buffer) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('file:saveText', async (_e, { defaultName, content, kind }) => {
  const filters = kind === 'csv'
    ? [{ name: 'CSV 表格', extensions: ['csv'] }]
    : [{ name: 'JSON 备份', extensions: ['json'] }];
  const res = await dialog.showSaveDialog(mainWindow, {
    title: '导出数据',
    defaultPath: path.join(app.getPath('documents'), defaultName || 'zanyu-export.csv'),
    filters,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(res.filePath, content, 'utf8');
    return { ok: true, path: res.filePath, bytes: Buffer.byteLength(content, 'utf8') };
  } catch (err) {
    const map = {
      EACCES: '没有写入权限，请换一个位置（如「下载」文件夹）',
      EPERM: '文件被占用，请关闭后重试',
      ENOSPC: '磁盘空间不足'
    };
    return { ok: false, error: map[err.code] || err.message };
  }
});

ipcMain.handle('shell:openExternal', async (_e, url) => {
  try {
    if (/^https?:\/\//i.test(url || '')) await shell.openExternal(url);
    return true;
  } catch { return false; }
});

ipcMain.handle('shell:showItemInFolder', (_e, p) => {
  try { if (p && fs.existsSync(p)) { shell.showItemInFolder(p); return true; } return false; }
  catch { return false; }
});

ipcMain.handle('clipboard:read', () => {
  try { return clipboard.readText() || ''; } catch { return ''; }
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform,
  arch: process.arch,
  electron: process.versions.electron,
  node: process.versions.node
}));

/* ========================= 菜单 ========================= */

function showAbout() {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: '关于 攒余 Zanyu',
    message: `攒余 · Zanyu ${app.getVersion()}`,
    detail: [
      '本地加密记账与投资资产管理',
      'AES-256-GCM 加密 · PBKDF2-HMAC-SHA512 210,000 次',
      '',
      '作者：©JohnJHZhang',
      'GitHub：https://github.com/JohnJHZhang',
      '网站：https://johnjhzhang.com',
      '',
      `运行平台：${process.platform} ${process.arch}`,
      '账本数据仅保存在本机，不上传任何服务器。'
    ].join('\n'),
    buttons: ['好']
  });
}

function buildMenu() {
  const appMenu = IS_MAC
    ? [{
        role: 'appMenu',
        label: '攒余 Zanyu',
        submenu: [
          { label: '关于 攒余 Zanyu', click: showAbout },
          { type: 'separator' },
          { role: 'hide', label: '隐藏 攒余 Zanyu' },
          { role: 'hideOthers', label: '隐藏其他' },
          { role: 'unhide', label: '显示全部' },
          { type: 'separator' },
          { role: 'quit', label: '退出 攒余 Zanyu' }
        ]
      }]
    : [{
        label: '文件',
        submenu: [
          { label: '关于 攒余 Zanyu', click: showAbout },
          { type: 'separator' },
          { role: 'quit', label: '退出' }
        ]
      }];

  const template = [
    ...appMenu,
    { label: '编辑', submenu: [
      { role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }
    ]},
    { label: '视图', submenu: [
      { role: 'reload', label: '重新加载' },
      { role: 'toggleDevTools', label: '开发者工具' },
      { type: 'separator' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: '全屏' }
    ]}
  ];
  if (IS_MAC) template.push({ role: 'windowMenu', label: '窗口' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ========================= 生命周期 ========================= */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (!IS_MAC) app.quit();
  });
}
