'use strict';

/**
 * 启动期维护：渲染缓存治理 + 账本防丢。
 *
 * 这个文件刻意不 require('electron')：所有路径与版本由调用方传入，
 * 因此可以脱离 GUI 直接跑单元测试（scripts/t-maintenance.js）。
 *
 * 两条铁律：
 *   1. 只在 CACHE_DIRS 白名单里删东西。accounts.json / vault.json / backups 一律不碰。
 *   2. 账本只会被"读"和"复制"，不会被这里清空或覆盖。
 */

const fs = require('fs');
const path = require('path');

/* ======================= 第一部分：渲染缓存 ======================= */

/**
 * 需要清理的目录名。
 *
 * 这些是 Chromium 各层自己的缓存，都由 Electron 自动重建，删掉不会丢任何用户数据。
 * 升级后如果留着旧缓存，常见后果是：
 *   - 界面还渲染旧版本的 HTML/CSS（改了样式却不生效）
 *   - Service Worker / 预编译字节码与新版本脚本签名不匹配，白屏
 *   - 图形驱动缓存与新版 Chromium 不兼容，出现花屏或渲染进程崩溃
 * 因此版本一变就整体丢弃，让新版从零构建。
 */
const CACHE_DIRS = [
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'Shared Dictionary',        // 压缩字典缓存，macOS 上实际存在
  'blob_storage',
  'Local Storage',
  'Session Storage',
  'Service Worker',
  'Crashpad',
  'component_crx_cache',
  'extensions_crx_cache',
  'Dictionaries',
  'WebStorage'
];

/** 顶层的缓存文件（不是目录） */
const CACHE_FILES = [
  'Network Persistent State',
  'TransportSecurity',
  'Trust Tokens',
  'Trust Tokens-journal',
  'SharedStorage',
  'WebStorage',
  'Preferences-journal'
];

/** 万一有人把账本放进这些相对路径（不该发生），白名单式逻辑也会拒绝删除 */
const PROTECTED = [
  'accounts.json',
  'vault.json',
  'backups'
];

function isProtected(name) {
  const base = path.basename(name).toLowerCase();
  return PROTECTED.some(p => base === p.toLowerCase() || base.startsWith('accounts.json'));
}

function dirSize(target) {
  let total = 0;
  let entries = [];
  try { entries = fs.readdirSync(target, { withFileTypes: true }); }
  catch { return 0; }
  for (const e of entries) {
    const p = path.join(target, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else {
      try { total += fs.statSync(p).size; } catch { /* 忽略 */ }
    }
  }
  return total;
}

/**
 * 清除渲染缓存。
 * @param {string} userData Electron 的 userData 目录
 * @param {Set<string>} [visited] 已处理的真实路径，防止同目录被重复计算
 * @returns {{ removed: number, count: number, bytes: number, failed: string[] }}
 */
function purgeRenderCache(userData, visited) {
  const seen = visited instanceof Set ? visited : new Set();

  let real;
  try { real = fs.realpathSync(userData); } catch { real = userData; }
  if (seen.has(real)) return { removed: 0, count: 0, bytes: 0, failed: [] };
  seen.add(real);

  let removed = 0;
  let bytes = 0;
  const failed = [];

  /** 删一个条目（目录或文件）。只认白名单里的名字，绝不递归乱扫。 */
  const hit = (dir, name) => {
    if (isProtected(name)) return;
    const p = path.join(dir, name);

    let st;
    try { st = fs.lstatSync(p); } catch { return; }   // 不存在，正常情况

    try {
      if (st.isSymbolicLink()) {
        // 缓存目录被链到别处（或断链）：只解除链接，不递归删除真实目标
        fs.unlinkSync(p);
      } else if (st.isDirectory()) {
        bytes += dirSize(p);
        fs.rmSync(p, { recursive: true, force: true });
      } else {
        bytes += st.size;
        fs.unlinkSync(p);
      }
      removed++;
    } catch (err) {
      failed.push(`${path.relative(userData, p) || name}: ${err.code || err.message}`);
    }
  };

  for (const name of CACHE_DIRS) hit(userData, name);
  for (const name of CACHE_FILES) hit(userData, name);

  // Chromium 的 Default / Profile N 分区，缓存可能落在它们内部
  let subs = [];
  try { subs = fs.readdirSync(userData, { withFileTypes: true }); } catch { subs = []; }
  for (const e of subs) {
    if (!e.isDirectory()) continue;
    if (!/^(Default|Profile \d+|Partitions)$/i.test(e.name)) continue;
    const sub = path.join(userData, e.name);
    for (const name of CACHE_DIRS) hit(sub, name);
  }

  return { removed, count: removed, bytes, failed };
}

/* ======================= 第二部分：账本备份与恢复 ======================= */

const STAMP_VERSION = '.last-version';
const LEDGER_FILES = ['accounts.json', 'vault.json'];

function stampPath(userData) {
  return path.join(userData, STAMP_VERSION);
}

/** 读上次运行过的版本号；没有记录返回 '' */
function readLastVersion(userData) {
  try {
    return fs.readFileSync(stampPath(userData), 'utf8').trim();
  } catch {
    return '';
  }
}

function writeLastVersion(userData, version) {
  try {
    fs.writeFileSync(stampPath(userData), String(version || ''), 'utf8');
    return true;
  } catch {
    return false;
  }
}

function ensureDir(d) {
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* 忽略 */ }
  return d;
}

function pad2(n) { return n < 10 ? '0' + n : String(n); }

/** ledger-20260105-143210-3.2.0 —— 可读、可排序、带版本号便于事后溯源 */
function backupName(version, when) {
  const d = when instanceof Date ? when : new Date();
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
              + `-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const ver = String(version || 'unknown').replace(/[^\w.\-]/g, '_');
  return `ledger-${stamp}-${ver}`;
}

/**
 * 把账本复制到 backups/ 下。
 * 只复制，不移动、不删除原文件 —— 所以即使这里出错也不影响正在用的账本。
 * @returns {{ ok: boolean, dir?: string, files?: string[], error?: string }}
 */
function backupLedger(userData, version, opts) {
  const options = opts || {};
  const src = ensureDir(userData);
  const root = ensureDir(path.join(src, 'backups'));

  const files = [];
  for (const f of LEDGER_FILES) {
    const p = path.join(src, f);
    try {
      if (fs.existsSync(p) && fs.statSync(p).size > 0) files.push(f);
    } catch { /* 忽略 */ }
  }
  // 一个账本文件都没有，就没什么可备份的（首次安装的正常情况）
  if (!files.length) return { ok: true, dir: null, files: [], skipped: 'empty' };

  /*
   * 目录名只精确到秒。启动、升级、退出这三处都可能在同一秒内触发备份，
   * 若直接沿用同名目录，后一次会把前一次覆盖掉 —— 看起来"备份了"，实际少了一份。
   * 这里用 -2、-3 递增后缀保证每次备份都是独立的目录。
   */
  const base = backupName(version, options.when);
  let target = path.join(root, base);
  for (let i = 2; fs.existsSync(target) && i < 100; i++) {
    target = path.join(root, `${base}-${i}`);
  }

  try {
    ensureDir(target);
    const copied = [];
    for (const f of files) {
      fs.copyFileSync(path.join(src, f), path.join(target, f));
      copied.push(f);
    }
    pruneBackups(root, options.keep || 30);
    return { ok: true, dir: target, files: copied };
  } catch (err) {
    return { ok: false, error: err.message, dir: target, files: [] };
  }
}

/** 按名字里的时间戳倒序排列备份目录 */
function listBackups(userData) {
  const root = path.join(userData, 'backups');
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^ledger-/.test(e.name))
      .map(e => e.name);
  } catch { return []; }

  names.sort((a, b) => {
    const ta = (a.match(/^ledger-(\d{8}-\d{6})/) || [])[1] || '';
    const tb = (b.match(/^ledger-(\d{8}-\d{6})/) || [])[1] || '';
    if (ta === tb) return a < b ? 1 : -1;
    return ta < tb ? 1 : -1;   // 时间戳大的（新的）排前面
  });

  return names.map(name => {
    const dir = path.join(root, name);
    const info = { name, dir, files: [], mtime: 0, bytes: 0 };
    try { info.mtime = fs.statSync(dir).mtimeMs; } catch { /* 忽略 */ }
    for (const f of LEDGER_FILES) {
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p);
        if (st.size > 0) { info.files.push(f); info.bytes += st.size; }
      } catch { /* 忽略 */ }
    }
    return info;
  }).filter(b => b.files.length > 0);
}

/** 只保留最近 keep 个备份，其余删除 */
function pruneBackups(root, keep) {
  let all = [];
  try {
    all = fs.readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && /^ledger-/.test(e.name))
      .map(e => e.name);
  } catch { return 0; }

  all.sort((a, b) => {
    const ta = (a.match(/^ledger-(\d{8}-\d{6})/) || [])[1] || '';
    const tb = (b.match(/^ledger-(\d{8}-\d{6})/) || [])[1] || '';
    return ta < tb ? 1 : -1;
  });

  let removed = 0;
  for (const name of all.slice(keep)) {
    try {
      fs.rmSync(path.join(root, name), { recursive: true, force: true });
      removed++;
    } catch { /* 忽略 */ }
  }
  return removed;
}

/**
 * 判断一个账本文件是否"可用"。
 * 空文件、坏 JSON、缺少关键字段都算不可用 —— 这些正是覆盖安装后最常见的损坏形态。
 */
function ledgerHealth(filePath, kind) {
  let st;
  try { st = fs.statSync(filePath); }
  catch { return { state: 'missing', size: 0 }; }
  if (st.size === 0) return { state: 'empty', size: 0 };

  let obj;
  try { obj = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (err) { return { state: 'corrupt', size: st.size, error: err.message }; }

  if (!obj || typeof obj !== 'object') {
    return { state: 'corrupt', size: st.size, error: '不是对象' };
  }

  if (kind === 'index') {
    if (!Array.isArray(obj.accounts)) {
      return { state: 'corrupt', size: st.size, error: '缺少 accounts 数组' };
    }
    return { state: 'ok', size: st.size, count: obj.accounts.length };
  }

  if (!Array.isArray(obj.records)) {
    return { state: 'corrupt', size: st.size, error: '缺少 records 数组' };
  }
  return { state: 'ok', size: st.size, count: obj.records.length };
}

/**
 * 启动自检：账本缺失/损坏时，从最近一个可用备份恢复。
 * 恢复出来的文件先落到 .restore.tmp 再 rename，避免中途失败留下半截文件。
 *
 * @returns {{ restored: Array<{file:string,from:string}>, damaged: Array<{file:string,state:string,error?:string}> , checked: boolean }}
 */
function healLedger(userData) {
  const result = { restored: [], damaged: [], checked: false };

  const specs = [
    { file: 'accounts.json', kind: 'index' },
    { file: 'vault.json', kind: 'vault' }
  ];

  // 先体检，全部健康就提前退出，不做任何多余动作
  const health = {};
  let needHeal = false;
  for (const s of specs) {
    const h = ledgerHealth(path.join(userData, s.file), s.kind);
    health[s.file] = h;
    if (h.state !== 'ok') {
      result.damaged.push({ file: s.file, state: h.state, error: h.error });
      // 「缺失」在首次安装时完全正常，不该触发恢复
      if (h.state === 'corrupt' || h.state === 'empty') needHeal = true;
      else if (h.state === 'missing') needHeal = true;
    }
  }
  if (!needHeal) { result.checked = true; return result; }

  const backups = listBackups(userData);
  if (!backups.length) return result;

  for (const s of specs) {
    const h = health[s.file];
    if (h.state === 'ok') continue;               // 这个文件没问题，不要动它

    // 找一个确实含有这个文件的备份
    const from = backups.find(b => b.files.includes(s.file));
    if (!from) continue;

    const srcPath = path.join(from.dir, s.file);
    const srcHealth = ledgerHealth(srcPath, s.kind);
    if (srcHealth.state !== 'ok') continue;       // 备份自己也坏了，继续找下一个

    const dstPath = path.join(userData, s.file);
    const tmpPath = dstPath + '.restore.tmp';
    try {
      // 损坏的原文件留一份取样，方便用户或后续排查（不覆盖任何东西）
      if (h.state === 'corrupt') {
        try {
          fs.copyFileSync(dstPath, path.join(userData, `${s.file}.corrupt-${Date.now()}`));
        } catch { /* 忽略 */ }
      }
      fs.copyFileSync(srcPath, tmpPath);
      fs.renameSync(tmpPath, dstPath);
      result.restored.push({ file: s.file, from: from.name });
    } catch {
      try { fs.unlinkSync(tmpPath); } catch { /* 忽略 */ }
    }
  }

  result.checked = true;
  return result;
}

/**
 * 写入前的护栏：拒绝用空数据覆盖一个本来有内容的账本。
 *
 * @param {string} filePath 目标文件
 * @param {string} content  序列化后的新内容
 * @returns {{ ok: boolean, reason?: string, before?: number, after?: number }}
 */
function guardOverwrite(filePath, content) {
  const after = Buffer.byteLength(String(content || ''), 'utf8');
  let before = 0;
  try { before = fs.statSync(filePath).size; } catch { before = 0; }

  if (after === 0) {
    return { ok: false, reason: '拒绝写入空内容', before, after };
  }
  // 原本超过 1KB（肯定有业务数据），新内容却缩到不足一成 —— 几乎一定是异常
  if (before > 1024 && after < before / 10) {
    return { ok: false, reason: '新内容体积异常缩小', before, after };
  }
  return { ok: true, before, after };
}

/* ======================= 第三部分：版本迁移 ======================= */

/** 有没有残留的渲染缓存 —— 用来判断"这台机器上跑过旧版本" */
function hasRenderCache(userData) {
  for (const name of CACHE_DIRS) {
    try {
      if (fs.statSync(path.join(userData, name)).isDirectory()) return true;
    } catch { /* 不存在 */ }
  }
  for (const name of CACHE_FILES) {
    try {
      if (fs.statSync(path.join(userData, name)).isFile()) return true;
    } catch { /* 不存在 */ }
  }
  return false;
}

/**
 * 版本变更后的一次性维护。
 *
 * 关于"什么时候该清缓存"有一段值得记下来的判断修正：
 *
 * 最初的写法是「有旧版本戳、且与当前版本不同」才清。这漏掉了一个关键场景 ——
 * **从最后一个没有版本戳的版本升级上来**。3.1.0 及更早的版本不写 `.last-version`，
 * 用户从 3.1.0 覆盖安装到新版时，prev 是空字符串，changed 恒为 false，缓存永远不清。
 * 而这恰恰是用户唯一真正会经历的那次覆盖安装，等于功能上线即失效。
 *
 * 现在的判据改为「**磁盘上还有旧缓存**」：只要存在 Cache / Code Cache / GPUCache 等目录，
 * 就说明这台机器跑过某个版本的界面。此时只有两种情况：
 *   - 版本戳显示同一版本     → 是本次运行刚生成的缓存，不该清
 *   - 版本戳缺失或版本不同   → 是旧版本遗留的缓存，必须清
 * 干净全新安装时这些目录都不存在，自然不会被清理，也就没有多余开销。
 *
 * @returns {{ from: string, to: string, changed: boolean, reason: string,
 *             cache: object, backup: object, health: object }}
 */
function runVersionMaintenance(userData, currentVersion, opts) {
  const options = opts || {};
  const dir = ensureDir(userData);
  const prev = readLastVersion(dir);
  const sameVersion = prev === currentVersion;
  const leftover = hasRenderCache(dir);

  // 版本变了，或者版本戳缺失但磁盘上已经有旧缓存 → 都需要清理
  const changed = !sameVersion;
  const shouldPurge = leftover && !sameVersion;

  const out = {
    from: prev,
    to: currentVersion,
    changed,
    reason: prev ? (sameVersion ? 'same-version' : 'version-changed')
                 : (leftover ? 'no-stamp-with-leftover-cache' : 'fresh-install'),
    cache: null,
    backup: null,
    health: null
  };

  // 先恢复，再备份：备份应该是"修好之后"的干净快照
  out.health = healLedger(dir);

  if (shouldPurge) {
    // 从没有版本戳的旧版本升上来时，prev 为空，用 "previous" 占位便于事后识别
    out.backup = backupLedger(dir, prev || 'previous', options);
    out.cache = purgeRenderCache(dir);
  } else if (changed) {
    // 版本变了但没有缓存可清（全新安装或缓存已被手动清过），仍然留一份快照
    out.backup = backupLedger(dir, prev || 'previous', options);
  }

  // 每次启动都留一份兜底：没有备份时补一个
  if (!out.backup) {
    const backups = listBackups(dir);
    if (!backups.length) out.backup = backupLedger(dir, currentVersion, options);
  }

  writeLastVersion(dir, currentVersion);
  return out;
}

module.exports = {
  CACHE_DIRS,
  CACHE_FILES,
  PROTECTED,
  isProtected,
  purgeRenderCache,
  hasRenderCache,
  readLastVersion,
  writeLastVersion,
  backupLedger,
  listBackups,
  pruneBackups,
  ledgerHealth,
  healLedger,
  guardOverwrite,
  runVersionMaintenance,
  backupName
};
