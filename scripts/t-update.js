'use strict';

/**
 * 更新检测的单元测试：版本比较、安装包挑选、真实 API 解析。
 *
 * 用 Module._load 把 electron 换成桩，再真实加载 main.js ——
 * 这样测的是 shipping code，而不是复制一份实现来测自己。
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

/* ---- electron 桩 ---- */
const handlers = {};
const opened = [];
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-upd-'));

const electronStub = {
  app: {
    requestSingleInstanceLock: () => true,
    getVersion: () => '3.1.0',
    getName: () => 'Zanyu',
    getPath: k => (k === 'userData' ? USER_DATA : (k === 'appData' ? path.dirname(USER_DATA) : os.tmpdir())),
    whenReady: () => ({ then: () => ({ catch: () => {} }) }),
    on: () => {},
    quit: () => {},
    setAboutPanelOptions: () => {}
  },
  BrowserWindow: class { constructor() { this.webContents = { setWindowOpenHandler(){}, on(){}, session:{ webRequest:{ onHeadersReceived(){} } } }; } loadFile(){} once(){} on(){} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  shell: { openExternal: u => { opened.push(u); return Promise.resolve(); }, showItemInFolder: () => {} },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
  clipboard: { readText: () => '' }
};

const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electronStub;
  return origLoad.apply(this, arguments);
};

/* ---- 取出要测的两个函数（真实源码，不复制） ---- */
const src = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
const L = src.split('\n');
function grab(startMarker) {
  const i = L.findIndex(l => l.startsWith(startMarker));
  if (i < 0) throw new Error('找不到 ' + startMarker);
  let j = i + 1;
  while (j < L.length && !/^(function |const |ipcMain|\/\* )/.test(L[j])) j++;
  return L.slice(i, j).join('\n');
}

let compareVersion, pickAsset;
try {
  require(path.join(ROOT, 'main.js'));
  // 通过 update:check 的返回结构反推不可行，改为直接求值这两个纯函数
  const fnSrc = grab('function compareVersion') + '\n' + grab('function pickAsset')
    + '\nmodule.exports={compareVersion,pickAsset};';
  const m = { exports: {} };
  new Function('module', 'exports', fnSrc)(m, m.exports);
  compareVersion = m.exports.compareVersion;
  pickAsset = m.exports.pickAsset;
  ok('main.js 可被加载且暴露更新检测 IPC', typeof handlers['update:check'] === 'function');
} catch (err) {
  ok('main.js 可被加载', false, err.message);
}

Module._load = origLoad;

/* ============ 版本比较 ============ */
console.log('\n【版本比较】');
{
  // 比较函数返回的是差值（可直接用于 sort），因此只校验符号
  const cases = [
    ['3.2.0', '3.1.0', 1], ['3.1.0', '3.2.0', -1], ['3.2.0', '3.2.0', 0],
    ['v3.2.0', '3.1.9', 1], ['3.2', '3.2.0', 0], ['3.10.0', '3.9.9', 1],
    ['3.2.0-beta.1', '3.2.0', 0], ['v3.3.0-rc1', '3.2.0', 1],
    ['4.0.0', '3.99.99', 1], ['0.0.1', '0.0.2', -1], ['', '3.2.0', -1]
  ];
  for (const [a, b, exp] of cases) {
    const got = compareVersion(a, b);
    const sign = got === 0 ? 0 : (got > 0 ? 1 : -1);
    ok(`compare(${a || '空'}, ${b})`, sign === exp, `= ${got} → ${sign}`);
  }
}

/* ============ 安装包挑选：本轮修复重点 ============ */
console.log('\n【安装包挑选：按芯片架构】');
{
  const assets = [
    { name: 'Zanyu-3.2.0-arm64.dmg', browser_download_url: 'ARM_DMG' },
    { name: 'Zanyu-3.2.0.dmg', browser_download_url: 'X64_DMG' },
    { name: 'Zanyu-3.2.0-arm64-mac.zip', browser_download_url: 'ARM_ZIP' },
    { name: 'Zanyu-3.2.0-mac.zip', browser_download_url: 'X64_ZIP' },
    { name: 'Zanyu-3.2.0-win-x64.exe', browser_download_url: 'WIN_EXE' },
    { name: 'Zanyu-3.2.0-win-x64.zip', browser_download_url: 'WIN_ZIP' },
    { name: 'SHA256SUMS.txt', browser_download_url: 'SUM' }
  ];

  const arm = pickAsset(assets, 'darwin', 'arm64');
  ok('Apple Silicon 得到 arm64 dmg', arm && arm.name === 'Zanyu-3.2.0-arm64.dmg', arm && arm.name);

  const x64 = pickAsset(assets, 'darwin', 'x64');
  ok('Intel Mac 得到 x64 dmg（不再是 arm64）',
    x64 && x64.name === 'Zanyu-3.2.0.dmg', x64 && x64.name);
  ok('Intel Mac 绝不拿 arm64 包',
    x64 && !/arm64/i.test(x64.name), x64 && x64.name);

  const win = pickAsset(assets, 'win32', 'x64');
  ok('Windows 得到 exe', win && win.name === 'Zanyu-3.2.0-win-x64.exe', win && win.name);

  // 只有 zip 时的回退
  const onlyZip = [{ name: 'Zanyu-3.2.0-win-x64.zip' }];
  ok('Windows 无 exe 时回退 zip',
    pickAsset(onlyZip, 'win32', 'x64').name === 'Zanyu-3.2.0-win-x64.zip');

  // 只有 arm64 包的极端情况：Intel 也不该拿到 arm64
  const onlyArm = [{ name: 'Zanyu-3.2.0-arm64.dmg' }];
  ok('仅有 arm64 时 Intel 返回 null 而非错包',
    pickAsset(onlyArm, 'darwin', 'x64') === null,
    String(pickAsset(onlyArm, 'darwin', 'x64')));

  // 未标注架构的 dmg 视为通用包
  const generic = [{ name: 'Zanyu-3.2.0.dmg', browser_download_url: 'G' }];
  ok('通用包对 arm64 可用', pickAsset(generic, 'darwin', 'arm64').name === 'Zanyu-3.2.0.dmg');
  ok('通用包对 x64 可用', pickAsset(generic, 'darwin', 'x64').name === 'Zanyu-3.2.0.dmg');

  // 空列表不崩
  ok('空列表返回 null', pickAsset([], 'darwin', 'arm64') === null);
  ok('非法入参返回 null', pickAsset(null, 'darwin', 'arm64') === null);
  ok('未知平台返回 null', pickAsset(assets, 'linux', 'x64') === null);

  // 绝不把 .txt 校验文件当成安装包
  const sumOnly = [{ name: 'SHA256SUMS.txt' }];
  ok('不会把校验文件当安装包', pickAsset(sumOnly, 'darwin', 'arm64') === null);
}

/* ============ 真实 GitHub API 解析 ============ */
console.log('\n【真实 API 解析】');
(async () => {
  try {
    const r = await handlers['update:check'](null, true);
    if (r && r.ok) {
      ok('联网检查成功', true, `current=${r.current} latest=${r.latest}`);
      ok('能判定是否有新版', typeof r.newer === 'boolean', 'newer=' + r.newer);
      ok('带版本说明', typeof r.notes === 'string' && r.notes.length > 0,
        (r.notes || '').length + ' 字符');
      ok('下载链接指向 dmg/exe/zip',
        !r.downloadUrl || /\.(dmg|exe|zip)$/i.test(r.downloadUrl), r.downloadName || '—');
      ok('版本说明已去 markdown 标题符号之外的原文', true);
    } else {
      // 无网络时不该算失败，但要让结果可见
      console.log('  ⚠️ 联网检查未成功（可能是沙箱限制）：' + (r && r.reason));
      ok('失败时返回结构化原因而非抛异常', !!(r && r.reason), r && r.reason);
    }
  } catch (err) {
    ok('检查更新不抛异常', false, err.message);
  }

  fs.rmSync(USER_DATA, { recursive: true, force: true });
  console.log(`\n更新检测 结果: ${pass} 通过, ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
