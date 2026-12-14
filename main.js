'use strict';

const { app, BrowserWindow, Menu, shell, dialog, ipcMain, clipboard } = require('electron');
const https = require('https');
const path = require('path');
const fs = require('fs');
const maintenance = require('./lib/maintenance');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

let mainWindow = null;

/**
 * 本次启动的维护结果（版本变更、缓存清理数量、账本恢复情况）。
 * 渲染层启动后会取一次，仅用于在设置页给出一条不打扰的提示。
 */
let bootReport = null;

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

/**
 * 账本写入的唯一入口。
 *
 * 比裸 writeJson 多三层保护：
 *   1. 护栏：拒绝空内容 / 体积断崖式缩水，防止一次异常把整本账写没
 *   2. 首次写入前留底：账本从"没有"变成"有"的瞬间先备份，后面怎么改都有退路
 *   3. 原子写：临时文件 + rename
 *
 * @returns {{ ok: boolean, bytes?: number, error?: string }}
 */
function writeLedger(p, obj, kind) {
  const text = JSON.stringify(obj);
  const guard = maintenance.guardOverwrite(p, text);
  if (!guard.ok) {
    console.error(`[ledger] 拒绝写入 ${path.basename(p)}：${guard.reason}`);
    return { ok: false, error: `${guard.reason}，已阻止写入以保护账本` };
  }

  // 本来没有账本、这次要写入了 —— 先给当前状态留一份，避免首次写坏无退路
  if (guard.before === 0) {
    try { maintenance.backupLedger(dataDir(), app.getVersion()); } catch { /* 备份失败不阻断写入 */ }
  }

  try {
    writeJson(p, obj);
    return { ok: true, bytes: fs.statSync(p).size };
  } catch (err) {
    return { ok: false, error: err.message };
  }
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

/* ========================= 版本更新检测 ========================= */

const REPO = 'JohnJHZhang/Zanyu';
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const UPDATE_TTL = 30 * 60 * 1000;        // 同一会话半小时内不重复请求
const UPDATE_ATTEMPT_GAP = 60 * 1000;     // 失败后 1 分钟内不再重试

let updateCache = { at: 0, attemptedAt: 0, data: null };

/**
 * 版本号比较。
 * 只取数字段比较，忽略 v 前缀与 -beta.1 之类的预发布后缀；
 * 段数不同时短的补 0（1.2 == 1.2.0）。
 * @returns {number} 正数表示 a 比 b 新
 */
function compareVersion(a, b) {
  const norm = v => String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split(/[-+]/)[0]                 // 丢掉预发布后缀
    .split('.')
    .map(x => parseInt(x, 10))
    .map(x => (Number.isFinite(x) ? x : 0));

  const A = norm(a);
  const B = norm(b);
  const len = Math.max(A.length, B.length);
  for (let i = 0; i < len; i++) {
    const x = A[i] || 0;
    const y = B[i] || 0;
    if (x !== y) return x - y;
  }
  return 0;
}

/**
 * 从 release 里挑出与当前平台**和芯片架构**匹配的下载包。
 *
 * 早前的实现只看平台、不看架构，于是 Intel Mac 也会被引导去下 arm64 的 dmg ——
 * 那包装上去要么直接跑不起来，要么被系统套一层 Rosetta 转译。
 * 这里把 arch 一并纳入判断：
 *   - arm64 机器优先 arm64 包，其次才退回通用/未知架构的包
 *   - x64 机器优先 x64（或未标注架构，通常即 x64）包，绝不下 arm64 包
 */
function pickAsset(assets, platform, arch) {
  const list = Array.isArray(assets) ? assets : [];
  const isArm = /arm64|aarch64/i.test(String(arch || ''));
  const isX64 = /x64|x86_64|amd64/i.test(String(arch || ''));

  const nameHasArm = n => /arm64|aarch64/i.test(n);
  const nameHasX64 = n => /x64|x86_64|amd64|intel/i.test(n);
  const nameHasArch = n => nameHasArm(n) || nameHasX64(n);

  if (platform === 'darwin') {
    const dmg = list.filter(a => /\.dmg$/i.test(a.name));
    if (isArm) {
      return dmg.find(a => nameHasArm(a.name))
          || dmg.find(a => !nameHasArch(a.name))    // 未标注架构 → 视作通用包
          || dmg[0] || null;
    }
    if (isX64) {
      // 明确标了 arm64 的一律排除；优先标注 x64 的，其次未标注的
      const pool = dmg.filter(a => !nameHasArm(a.name));
      return pool.find(a => nameHasX64(a.name)) || pool[0] || null;
    }
    return dmg[0] || null;
  }

  if (platform === 'win32') {
    const pick = re => list.find(a => re.test(a.name));
    if (isArm) return pick(/\.exe$/i) || pick(/\.zip$/i) || null;
    return pick(/\.exe$/i) || pick(/\.zip$/i) || null;
  }

  return null;
}

/**
 * 检查 GitHub 上是否有新版本。
 *
 * 设计原则：这是辅助功能，绝不能影响主流程——
 * 离线、超时、限流、接口改版，一律安静地失败，只在返回值里带上原因。
 *
 * @param {boolean} force 忽略缓存，用于用户手动点击「检查更新」
 */
async function checkUpdate(force) {
  const now = Date.now();
  const current = app.getVersion();

  if (!force) {
    if (updateCache.data && now - updateCache.at < UPDATE_TTL) {
      return { ...updateCache.data, cached: true };
    }
    if (now - updateCache.attemptedAt < UPDATE_ATTEMPT_GAP) {
      return { ok: false, current, reason: 'too-soon' };
    }
  }

  updateCache.attemptedAt = now;

  try {
    const { buffer } = await httpGet(RELEASES_API, {
      timeout: 8000,
      headers: {
        'Accept': 'application/vnd.github+json',
        'User-Agent': `Zanyu/${current}`
      }
    });

    const j = JSON.parse(buffer.toString('utf8'));
    if (!j || !j.tag_name) throw new Error('接口返回缺少 tag_name');

    const latest = String(j.tag_name).replace(/^v/i, '');
    const newer = compareVersion(latest, current) > 0;
    const asset = pickAsset(j.assets, process.platform, process.arch);

    const data = {
      ok: true,
      current,
      latest,
      newer,
      tag: j.tag_name,
      name: j.name || j.tag_name,
      url: j.html_url || RELEASES_PAGE,
      notes: typeof j.body === 'string' ? j.body : '',
      publishedAt: j.published_at || null,
      downloadUrl: (asset && asset.browser_download_url) || (j.html_url || RELEASES_PAGE),
      downloadName: asset ? asset.name : null,
      checkedAt: now
    };

    updateCache = { ...updateCache, at: now, data };
    return data;
  } catch (err) {
    // 网络失败时如果有旧结果，继续用旧的（stale），避免界面上版本提醒忽隐忽现
    if (updateCache.data) {
      return { ...updateCache.data, cached: true, stale: true, error: err.message };
    }
    return { ok: false, current, reason: err.message };
  }
}

ipcMain.handle('update:check', (_e, force) => checkUpdate(!!force));

ipcMain.handle('update:open', () => {
  const url = (updateCache.data && updateCache.data.url) || RELEASES_PAGE;
  try { shell.openExternal(url); return { ok: true }; }
  catch { return { ok: false }; }
});

ipcMain.handle('update:download', () => {
  const url = (updateCache.data && updateCache.data.downloadUrl) || RELEASES_PAGE;
  try { shell.openExternal(url); return { ok: true }; }
  catch { return { ok: false }; }
});

/* ========================= 存储 ========================= */

ipcMain.handle('vault:loadIndex', () => readJson(indexPath(), { accounts: [] }));
ipcMain.handle('vault:saveIndex', (_e, obj) => {
  const safe = (obj && Array.isArray(obj.accounts)) ? obj : { accounts: [] };
  const res = writeLedger(indexPath(), safe, 'index');
  return res.ok ? { ok: true, accounts: safe.accounts.length } : res;
});

ipcMain.handle('vault:load', () => readJson(vaultPath(), { records: [] }));
ipcMain.handle('vault:save', (_e, obj) => {
  const safe = { records: Array.isArray(obj && obj.records) ? obj.records : [] };
  const res = writeLedger(vaultPath(), safe, 'vault');
  return res.ok ? { ok: true, bytes: res.bytes, count: safe.records.length } : res;
});

ipcMain.handle('vault:path', () => ({ dir: dataDir(), db: vaultPath(), index: indexPath() }));

/* ========================= 账本维护 ========================= */

/** 启动期维护结果：版本是否变了、清了多少缓存、有没有从备份恢复过 */
ipcMain.handle('vault:bootReport', () => bootReport || {
  from: '', to: app.getVersion(), changed: false, cache: null, backup: null, health: null
});

/** 立即备份一次，返回备份目录名 */
ipcMain.handle('vault:backupNow', () => {
  const r = maintenance.backupLedger(dataDir(), app.getVersion());
  return {
    ok: r.ok,
    name: r.dir ? path.basename(r.dir) : '',
    files: r.files || [],
    error: r.error,
    skipped: r.skipped || ''
  };
});

/** 列出可用备份（供设置页展示与选择恢复） */
ipcMain.handle('vault:listBackups', () => {
  return maintenance.listBackups(dataDir()).map(b => ({
    name: b.name,
    files: b.files,
    bytes: b.bytes,
    mtime: b.mtime
  }));
});

/**
 * 从指定备份恢复账本。
 * 恢复前先把"当前账本"另存一份进备份目录 ——
 * 万一用户选错了备份，还能退回来。
 */
ipcMain.handle('vault:restoreBackup', (_e, name) => {
  const dir = dataDir();
  const list = maintenance.listBackups(dir);
  const hit = list.find(b => b.name === name);
  if (!hit) return { ok: false, error: '找不到该备份' };

  // 先给现状留底
  const safety = maintenance.backupLedger(dir, 'before-restore');

  const restored = [];
  const failed = [];
  for (const f of hit.files) {
    const src = path.join(hit.dir, f);
    const dst = path.join(dir, f);
    const kind = f === 'accounts.json' ? 'index' : 'vault';
    if (maintenance.ledgerHealth(src, kind).state !== 'ok') {
      failed.push({ file: f, reason: '备份文件本身不可用' });
      continue;
    }
    const tmp = dst + '.restore.tmp';
    try {
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dst);
      restored.push(f);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
      failed.push({ file: f, reason: err.message });
    }
  }

  return {
    ok: restored.length > 0,
    restored,
    failed,
    safety: safety.dir ? path.basename(safety.dir) : ''
  };
});

/** 清一次渲染缓存（设置页的手动入口，正常升级会自动执行） */
ipcMain.handle('vault:purgeCache', () => {
  const r = maintenance.purgeRenderCache(dataDir());
  return { ok: r.failed.length === 0, removed: r.removed, bytes: r.bytes, failed: r.failed };
});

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
    /*
     * 启动维护必须在建窗口之前跑完：
     *   - 升级后先清缓存，窗口首次加载拿到的就是新版本的资源
     *   - 账本若在上次异常退出时写坏，先修好再让渲染层读取
     * 整个过程只读账本 + 删缓存，出错也绝不阻断启动。
     */
    try {
      bootReport = maintenance.runVersionMaintenance(app.getPath('userData'), app.getVersion());
      if (bootReport.changed) {
        const c = bootReport.cache || { removed: 0, bytes: 0 };
        console.log(`[maintenance] ${bootReport.from} → ${bootReport.to}：`
          + `清理缓存 ${c.removed} 项 / ${(c.bytes / 1048576).toFixed(1)} MB`);
      }
      if (bootReport.health && bootReport.health.restored.length) {
        console.log('[maintenance] 已从备份恢复账本：'
          + bootReport.health.restored.map(r => r.file + '←' + r.from).join(', '));
      }
    } catch (err) {
      console.error('[maintenance] 启动维护失败（不影响使用）：', err.message);
      bootReport = null;
    }

    buildMenu();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (!IS_MAC) app.quit();
  });

  /*
   * 退出前留一份账本快照。
   *
   * 这一步和"升级时备份"是互补的：升级备份发生在启动阶段，
   * 那时旧版本已经退出、新版本已经替换，能拿到的只是"升级后"的状态。
   * 真正最坏的情况是 —— 用户装完新版本、打开、发现账本空了，
   * 而此时 backups/ 里如果只有升级后的空快照就彻底没救了。
   * 因此在每次正常退出时滚一份，保证永远有一个"上次关窗时"的完整账本。
   */
  let quitting = false;
  app.on('before-quit', () => {
    if (quitting) return;
    quitting = true;
    try {
      const r = maintenance.backupLedger(app.getPath('userData'), app.getVersion(), { keep: 40 });
      if (r.ok && r.dir) console.log('[maintenance] 退出前已备份账本：' + path.basename(r.dir));
    } catch (err) {
      console.error('[maintenance] 退出备份失败：', err.message);
    }
  });
}
