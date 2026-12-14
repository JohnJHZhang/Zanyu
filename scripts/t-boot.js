'use strict';

/**
 * main.js 启动维护的集成测试。
 *
 * 思路：把 require('electron') 替换成一个最小桩，
 * 让真实的 main.js 在 Node 里被完整加载并跑一遍 whenReady 回调。
 * 这样能验证「接线」是对的 —— 单测 lib/maintenance.js 只能证明模块本身可用，
 * 但接错参数、忘了调用、路径传反这类问题只有加载真文件才暴露。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  ' + extra : '')); }
}

function w(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }

const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-boot-'));
const VERSION = '3.2.0';

const ACCOUNTS = JSON.stringify({ accounts: [{ id: 'a1', name: '主账户', saltB64: 'x', verifierB64: 'y' }] });
const VAULT = JSON.stringify({ records: [{ id: 'r1', acct: 'a1', cipher: 'CIPHER' }] });

const handlers = {};
const opened = [];
let readyCbs = [];
let quitCbs = [];
let menuBuilt = false;
let windowCreated = false;

const appStub = {
  requestSingleInstanceLock: () => true,
  getVersion: () => VERSION,
  getName: () => 'Zanyu',
  getPath: (k) => {
    if (k === 'userData') return USER_DATA;
    if (k === 'appData') return path.dirname(USER_DATA);
    if (k === 'documents') return os.tmpdir();
    return os.tmpdir();
  },
  whenReady: () => ({ then: (cb) => { readyCbs.push(cb); return { catch: () => {} }; } }),
  on: (ev, cb) => { if (ev === 'before-quit') quitCbs.push(cb); },
  quit: () => {},
  setAboutPanelOptions: () => {},
  setName: () => {}
};

class BW {
  constructor() {
    windowCreated = true;
    this.webContents = {
      setWindowOpenHandler: () => {},
      on: () => {},
      session: { webRequest: { onHeadersReceived: () => {} } }
    };
  }
  loadFile() {}
  once() {}
  on() {}
  show() {}
  isMinimized() { return false; }
  restore() {}
  focus() {}
  static getAllWindows() { return []; }
}

const electronStub = {
  app: appStub,
  BrowserWindow: BW,
  Menu: {
    buildFromTemplate: () => { menuBuilt = true; return {}; },
    setApplicationMenu: () => {}
  },
  shell: { openExternal: (u) => { opened.push(u); return Promise.resolve(); }, showItemInFolder: () => {} },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
  clipboard: { readText: () => '' }
};

/* 拦截 require('electron') */
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electronStub;
  return origLoad.apply(this, arguments);
};

/* ============ 准备一个"上一版本留下的"用户目录 ============ */
fs.mkdirSync(USER_DATA, { recursive: true });
w(path.join(USER_DATA, 'accounts.json'), ACCOUNTS);
w(path.join(USER_DATA, 'vault.json'), VAULT);
w(path.join(USER_DATA, 'Cache', 'data_0'), 'x'.repeat(6000));
w(path.join(USER_DATA, 'Code Cache', 'js', '001'), 'y'.repeat(4000));
w(path.join(USER_DATA, 'GPUCache', 'blob'), 'z'.repeat(2000));
w(path.join(USER_DATA, 'Local Storage', 'leveldb', '000001.log'), 'v'.repeat(1000));
w(path.join(USER_DATA, '.last-version'), '3.1.0');       // 上次跑的是 3.1.0
// 一份旧备份，用于验证恢复路径
w(path.join(USER_DATA, 'backups', 'ledger-20261201-090000-3.1.0', 'accounts.json'), ACCOUNTS);
w(path.join(USER_DATA, 'backups', 'ledger-20261201-090000-3.1.0', 'vault.json'), VAULT);

console.log('\n【加载 main.js】');
let loadErr = null;
try {
  require(path.join(ROOT, 'main.js'));
} catch (err) {
  loadErr = err;
}
ok('main.js 可被加载（无 require / 顶层错误）', !loadErr, loadErr && loadErr.message);
if (loadErr) {
  console.log('\n启动集成 结果: ' + pass + ' 通过, ' + (fail + 1) + ' 失败');
  Module._load = origLoad;
  process.exit(1);
}

ok('注册了版本检查 IPC', typeof handlers['update:check'] === 'function');
ok('注册了启动报告 IPC', typeof handlers['vault:bootReport'] === 'function');
ok('注册了立即备份 IPC', typeof handlers['vault:backupNow'] === 'function');
ok('注册了备份列表 IPC', typeof handlers['vault:listBackups'] === 'function');
ok('注册了恢复备份 IPC', typeof handlers['vault:restoreBackup'] === 'function');
ok('注册了清理缓存 IPC', typeof handlers['vault:purgeCache'] === 'function');
ok('注册了账本读写 IPC', typeof handlers['vault:save'] === 'function'
  && typeof handlers['vault:load'] === 'function');

/* ============ 触发启动维护 ============ */
console.log('\n【启动维护】');
(async () => {
  ok('whenReady 已注册回调', readyCbs.length === 1);
  await readyCbs[0]();

  ok('已创建窗口', windowCreated);
  ok('已构建菜单', menuBuilt);

  ok('升级后缓存被清空', !fs.existsSync(path.join(USER_DATA, 'Cache')),
    JSON.stringify(fs.readdirSync(USER_DATA)));
  ok('Code Cache 被清空', !fs.existsSync(path.join(USER_DATA, 'Code Cache')));
  ok('GPUCache 被清空', !fs.existsSync(path.join(USER_DATA, 'GPUCache')));
  ok('Local Storage 被清空', !fs.existsSync(path.join(USER_DATA, 'Local Storage')));

  ok('账本未被删除', fs.existsSync(path.join(USER_DATA, 'vault.json')));
  ok('账本内容逐字节未变',
    fs.readFileSync(path.join(USER_DATA, 'vault.json'), 'utf8') === VAULT);
  ok('账户索引未被删除', fs.existsSync(path.join(USER_DATA, 'accounts.json')));

  ok('版本戳已更新为新版本',
    fs.readFileSync(path.join(USER_DATA, '.last-version'), 'utf8') === VERSION,
    fs.readFileSync(path.join(USER_DATA, '.last-version'), 'utf8'));

  const report = await handlers['vault:bootReport']();
  ok('启动报告标记版本变更', report.changed === true, `from=${report.from} to=${report.to}`);
  ok('启动报告带缓存清理数量', report.cache && report.cache.removed >= 4,
    report.cache && `removed=${report.cache.removed} bytes=${report.cache.bytes}`);
  ok('启动报告带备份信息', !!(report.backup && report.backup.dir), report.backup && report.backup.dir);

  /* ============ 手动备份 / 恢复 IPC ============ */
  console.log('\n【备份与恢复 IPC】');
  const bk = await handlers['vault:backupNow']();
  ok('立即备份返回成功', bk.ok === true && !!bk.name, bk.name);
  ok('备份含两个账本文件', bk.files.length === 2, JSON.stringify(bk.files));

  const list = await handlers['vault:listBackups']();
  ok('备份列表非空', list.length > 0, 'count=' + list.length);
  ok('列表项含文件信息', list.every(b => b.files && b.files.length > 0));

  // 把账本写坏，再从备份恢复
  fs.writeFileSync(path.join(USER_DATA, 'vault.json'), '{"records":[{"id":', 'utf8');
  const rs = await handlers['vault:restoreBackup'](null, bk.name);
  ok('恢复成功', rs.ok === true, JSON.stringify(rs));
  ok('恢复后内容与备份一致',
    JSON.parse(fs.readFileSync(path.join(USER_DATA, 'vault.json'), 'utf8')).records.length === 1);
  ok('恢复前给现状留了底', !!rs.safety, rs.safety);

  const bad = await handlers['vault:restoreBackup'](null, '不存在的备份');
  ok('恢复不存在的备份时报错', bad.ok === false && !!bad.error, bad.error);

  /* ============ 写入护栏 IPC ============ */
  console.log('\n【写入护栏 IPC】');
  // 大账本被写成空 → 拒绝
  const bigRecords = new Array(300).fill(0).map((_, i) => ({ id: 'r' + i, acct: 'a1', cipher: 'C'.repeat(80) }));
  const saveOk = await handlers['vault:save'](null, { records: bigRecords });
  ok('正常批量写入成功', saveOk.ok === true && saveOk.count === 300, JSON.stringify({ n: saveOk.count }));

  const saveEmpty = await handlers['vault:save'](null, { records: [] });
  ok('把 300 条写成 0 条被拒绝', saveEmpty.ok === false, saveEmpty.error);
  ok('拒绝后账本仍是 300 条',
    JSON.parse(fs.readFileSync(path.join(USER_DATA, 'vault.json'), 'utf8')).records.length === 300);

  const saveBad = await handlers['vault:saveIndex'](null, { accounts: null });
  ok('非法索引参数被规整而非崩溃', saveBad.ok === true || saveBad.ok === false,
    JSON.stringify(saveBad));

  /* ============ 退出备份 ============ */
  console.log('\n【退出备份】');
  const before = (await handlers['vault:listBackups']()).length;
  quitCbs.forEach(cb => cb());
  const after = (await handlers['vault:listBackups']()).length;
  ok('退出时新增了一份快照', after > before, `${before} → ${after}`);

  /* ============ 清理 ============ */
  Module._load = origLoad;
  fs.rmSync(USER_DATA, { recursive: true, force: true });

  console.log(`\n启动集成 结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})().catch(err => {
  Module._load = origLoad;
  console.error('未捕获错误：', err);
  console.log(`\n启动集成 结果: ${pass} 通过, ${fail + 1} 失败`);
  process.exit(1);
});
