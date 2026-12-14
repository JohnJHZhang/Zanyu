'use strict';

/**
 * 真实升级场景演练。
 *
 * 模拟本机上真实的用户目录结构：跑过 3.2.0（有缓存、有版本戳），
 * 然后再模拟「跑过 3.1.0（有缓存、但没有版本戳）」的机器。
 * 用真实的 lib/maintenance.js 处理，逐项检查缓存与账本的去留。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../lib/maintenance');

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log('  ✅ ' + n + (e ? '  ' + e : '')); }
  else { fail++; console.log('  ❌ ' + n + (e ? '  ' + e : '')); }
};
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s || 'x'); };

// 复刻本机真实目录里出现过的缓存布局
const CACHE_LAYOUT = [
  'Cache', 'Code Cache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GPUCache',
  'Local Storage', 'Session Storage', 'blob_storage', 'Shared Dictionary'
];
const CACHE_FILES = ['Network Persistent State', 'Trust Tokens', 'SharedStorage'];

const ACCOUNTS = JSON.stringify({ accounts: [{ id: 'a1', name: '主账户', saltB64: 's', verifierB64: 'v' }] });
const VAULT = JSON.stringify({ records: Array.from({ length: 20 }, (_, i) =>
  ({ id: 'r' + i, acct: 'a1', cipher: 'C'.repeat(120) })) });

function makeRealWorldDir(tag, withStamp) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-real-' + tag + '-'));
  for (const d of CACHE_LAYOUT) w(path.join(dir, d, 'x', 'data'), 'c'.repeat(3000));
  for (const f of CACHE_FILES) w(path.join(dir, f), 'n'.repeat(150));
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);
  w(path.join(dir, 'Preferences'), '{"keep":1}');
  if (withStamp) fs.writeFileSync(path.join(dir, '.last-version'), '3.2.0');
  return dir;
}

/* ============ 场景 A：从 3.1.0 升级（无版本戳） ============ */
console.log('\n【场景 A】从 3.1.0 覆盖安装（磁盘上没有版本戳）');
{
  const dir = makeRealWorldDir('a', false);
  ok('准备就绪：缓存目录齐全', fs.existsSync(path.join(dir, 'Cache')));
  ok('准备就绪：确实没有版本戳', M.readLastVersion(dir) === '');
  ok('准备就绪：有真实账本',
    JSON.parse(fs.readFileSync(path.join(dir, 'vault.json'), 'utf8')).records.length === 20);

  const r = M.runVersionMaintenance(dir, '3.2.1');

  ok('判定需要维护', r.changed === true, 'reason=' + r.reason);
  ok('原因是「无版本戳但残留缓存」',
    r.reason === 'no-stamp-with-leftover-cache', r.reason);

  let gone = 0;
  for (const d of CACHE_LAYOUT) if (!fs.existsSync(path.join(dir, d))) gone++;
  ok(`全部 ${CACHE_LAYOUT.length} 个缓存目录已清空`, gone === CACHE_LAYOUT.length,
    `${gone}/${CACHE_LAYOUT.length}`);

  let filesGone = 0;
  for (const f of CACHE_FILES) if (!fs.existsSync(path.join(dir, f))) filesGone++;
  ok(`全部 ${CACHE_FILES.length} 个缓存文件已清空`, filesGone === CACHE_FILES.length,
    `${filesGone}/${CACHE_FILES.length}`);

  ok('账本仍在', fs.existsSync(path.join(dir, 'vault.json')));
  ok('账本 20 条记录一条不少',
    JSON.parse(fs.readFileSync(path.join(dir, 'vault.json'), 'utf8')).records.length === 20);
  ok('账本内容逐字节未变',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);
  ok('账户索引未被删除', fs.existsSync(path.join(dir, 'accounts.json')));
  ok('Preferences 保留', fs.existsSync(path.join(dir, 'Preferences')));
  ok('已留备份', M.listBackups(dir).length >= 1, 'count=' + M.listBackups(dir).length);
  ok('版本戳写为 3.2.1', M.readLastVersion(dir) === '3.2.1');

  // 再启动一次：不该重复清
  const r2 = M.runVersionMaintenance(dir, '3.2.1');
  ok('同版本二次启动不清缓存', r2.cache === null, r2.reason);

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 场景 B：3.2.0 → 3.2.1（有版本戳） ============ */
console.log('\n【场景 B】从 3.2.0 覆盖安装（磁盘上有版本戳）');
{
  const dir = makeRealWorldDir('b', true);
  const r = M.runVersionMaintenance(dir, '3.2.1');
  ok('判定版本变更', r.changed === true && r.reason === 'version-changed', r.reason);
  ok('缓存已清空', !fs.existsSync(path.join(dir, 'Cache')));
  ok('账本完好',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);
  ok('备份以旧版本号命名',
    r.backup && /3\.2\.0(-\d+)?$/.test(path.basename(r.backup.dir)),
    r.backup && path.basename(r.backup.dir));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 场景 C：全新安装 ============ */
console.log('\n【场景 C】全新安装（没有缓存、没有账本）');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-real-c-'));
  const r = M.runVersionMaintenance(dir, '3.2.1');
  ok('不清缓存（无缓存可清）', r.cache === null, r.reason);
  ok('原因标记为全新安装', r.reason === 'fresh-install', r.reason);
  ok('不产生空备份', r.backup === null || r.backup.skipped === 'empty');
  ok('写入版本戳', M.readLastVersion(dir) === '3.2.1');
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 场景 D：账本损坏 + 升级同时发生 ============ */
console.log('\n【场景 D】升级时账本已损坏');
{
  const dir = makeRealWorldDir('d', true);
  // 先造一份可用备份
  const bk = M.backupLedger(dir, '3.2.0');
  ok('已备好可用备份', bk.ok && bk.files.length === 2);

  // 模拟覆盖安装把账本写坏
  fs.writeFileSync(path.join(dir, 'vault.json'), '{"records":[{"id":"r0"', 'utf8');

  const r = M.runVersionMaintenance(dir, '3.2.1');
  ok('检测到损坏并恢复', r.health.restored.some(x => x.file === 'vault.json'),
    JSON.stringify(r.health.restored));
  ok('恢复后账本完整',
    JSON.parse(fs.readFileSync(path.join(dir, 'vault.json'), 'utf8')).records.length === 20);
  ok('同时清了缓存', !fs.existsSync(path.join(dir, 'Cache')));
  ok('损坏样本留档',
    fs.readdirSync(dir).some(n => n.startsWith('vault.json.corrupt-')));

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 场景 E：白名单覆盖本机实测的完整布局 ============ */
console.log('\n【场景 E】白名单是否覆盖真实目录布局');
{
  // 这份清单照抄本机 ~/Library/Application Support/Zanyu 的实际内容
  const REAL_LAYOUT = [
    'Cache', 'Code Cache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GPUCache',
    'Local Storage', 'Session Storage', 'blob_storage', 'Shared Dictionary'
  ];
  const REAL_FILES = ['Network Persistent State', 'Trust Tokens', 'Trust Tokens-journal', 'SharedStorage'];

  const missingDirs = REAL_LAYOUT.filter(d => !M.CACHE_DIRS.includes(d));
  ok('所有实测缓存目录都在白名单内', missingDirs.length === 0,
    missingDirs.length ? '缺失: ' + missingDirs.join(', ') : `${REAL_LAYOUT.length} 项全覆盖`);

  const missingFiles = REAL_FILES.filter(f => !M.CACHE_FILES.includes(f));
  ok('所有实测缓存文件都在白名单内', missingFiles.length === 0,
    missingFiles.length ? '缺失: ' + missingFiles.join(', ') : `${REAL_FILES.length} 项全覆盖`);

  // 端到端：造出完整布局，清完必须一个不剩
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-real-e-'));
  for (const d of REAL_LAYOUT) w(path.join(dir, d, 'x', 'data'), 'c'.repeat(2000));
  for (const f of REAL_FILES) w(path.join(dir, f), 'n'.repeat(100));
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);

  const r = M.purgeRenderCache(dir);
  const left = REAL_LAYOUT.filter(d => fs.existsSync(path.join(dir, d)));
  ok('完整布局被彻底清理', left.length === 0, left.length ? '残留: ' + left.join(', ') : '全清');
  ok('清理无失败项', r.failed.length === 0, JSON.stringify(r.failed));
  ok('账本未被波及',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n升级场景演练 结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
