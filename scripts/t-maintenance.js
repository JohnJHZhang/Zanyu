'use strict';

/**
 * lib/maintenance.js 的单元测试（不需要 Electron）。
 * 覆盖：缓存白名单、账本备份、损坏恢复、空写入护栏、版本迁移入口。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const M = require('../lib/maintenance');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ❌ ' + name + (extra ? '  ' + extra : '')); }
}

function tmpdir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zanyu-' + tag + '-'));
}
function w(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }
function ls(p) { try { return fs.readdirSync(p).sort(); } catch { return []; } }

const ACCOUNTS = JSON.stringify({ accounts: [{ id: 'a1', name: '主账户', saltB64: 'x', verifierB64: 'y' }] }, null, 0);
const VAULT = JSON.stringify({ records: [
  { id: 'r1', acct: 'a1', cipher: 'AAAA' },
  { id: 'r2', acct: 'a1', cipher: 'BBBB' }
] }, null, 0);

/* ============ 1. 缓存清理：只删白名单，账本毫发无损 ============ */
console.log('\n【1】渲染缓存清理');
{
  const dir = tmpdir('cache');
  w(path.join(dir, 'Cache', 'data_0'), 'x'.repeat(5000));
  w(path.join(dir, 'Code Cache', 'js', 'index'), 'y'.repeat(3000));
  w(path.join(dir, 'GPUCache', 'blob'), 'z'.repeat(1000));
  w(path.join(dir, 'DawnGraphiteCache', 'd'), 'w'.repeat(400));
  w(path.join(dir, 'Local Storage', 'leveldb', '000001.log'), 'v'.repeat(200));
  w(path.join(dir, 'Default', 'Cache', 'd2'), 'u'.repeat(700));
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);
  w(path.join(dir, 'backups', 'ledger-20250101-000000-3.1.0', 'vault.json'), VAULT);
  w(path.join(dir, 'Preferences'), '{"keep":1}');

  const r = M.purgeRenderCache(dir);

  ok('删除了缓存条目', r.removed >= 6, 'removed=' + r.removed);
  ok('统计出的字节数大于 0', r.bytes > 9000, 'bytes=' + r.bytes);
  ok('没有失败项', r.failed.length === 0, JSON.stringify(r.failed));

  ok('Cache 已清空', !fs.existsSync(path.join(dir, 'Cache')));
  ok('Code Cache 已清空', !fs.existsSync(path.join(dir, 'Code Cache')));
  ok('GPUCache 已清空', !fs.existsSync(path.join(dir, 'GPUCache')));
  ok('Local Storage 已清空', !fs.existsSync(path.join(dir, 'Local Storage')));
  ok('Default/Cache 已清空', !fs.existsSync(path.join(dir, 'Default', 'Cache')));

  ok('accounts.json 仍在', fs.existsSync(path.join(dir, 'accounts.json')));
  ok('vault.json 仍在', fs.existsSync(path.join(dir, 'vault.json')));
  ok('账本内容逐字节一致',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);
  ok('backups 未被动过',
    fs.existsSync(path.join(dir, 'backups', 'ledger-20250101-000000-3.1.0', 'vault.json')));
  ok('Preferences 未被动过', fs.readFileSync(path.join(dir, 'Preferences'), 'utf8') === '{"keep":1}');

  // 幂等：再跑一次不该炸
  const r2 = M.purgeRenderCache(dir);
  ok('重复清理安全', r2.removed === 0, 'removed=' + r2.removed);
  ok('重复清理后账本仍在', fs.existsSync(path.join(dir, 'vault.json')));
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 2. 白名单拒绝删除账本名 ============ */
console.log('\n【2】保护名单');
{
  ok('accounts.json 受保护', M.isProtected('accounts.json'));
  ok('vault.json 受保护', M.isProtected('vault.json'));
  ok('backups 受保护', M.isProtected('backups'));
  ok('Cache 不受保护', !M.isProtected('Cache'));
  ok('路径形式也能识别', M.isProtected('/x/y/accounts.json'));
}

/* ============ 3. 备份 ============ */
console.log('\n【3】账本备份');
{
  const dir = tmpdir('backup');
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);

  const r = M.backupLedger(dir, '3.1.0', { when: new Date(2026, 0, 5, 14, 32, 10) });
  ok('备份成功', r.ok === true);
  ok('备份目录名含时间与版本',
    /ledger-20260105-143210-3\.1\.0/.test(path.basename(r.dir)), path.basename(r.dir));
  ok('两个文件都备份了', r.files.length === 2, JSON.stringify(r.files));
  ok('备份内容一致',
    fs.readFileSync(path.join(r.dir, 'vault.json'), 'utf8') === VAULT);
  ok('原账本未被移动', fs.existsSync(path.join(dir, 'vault.json')));

  // 空目录不该产出空备份
  const empty = tmpdir('empty');
  const e = M.backupLedger(empty, '3.1.0');
  ok('无账本时不产生备份', e.ok === true && e.dir === null, JSON.stringify(e));
  fs.rmSync(empty, { recursive: true, force: true });

  // 保留上限
  for (let i = 0; i < 8; i++) {
    M.backupLedger(dir, '3.1.0', { when: new Date(2026, 1, 1, 0, 0, i), keep: 5 });
  }
  const list = M.listBackups(dir);
  ok('备份数量被裁剪到上限', list.length <= 5, 'count=' + list.length);
  ok('最新的排在最前', /ledger-20260201-000007/.test(list[0].name), list[0].name);
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 4. 健康检查 ============ */
console.log('\n【4】账本体检');
{
  const dir = tmpdir('health');
  const a = path.join(dir, 'accounts.json');
  const v = path.join(dir, 'vault.json');

  ok('缺失', M.ledgerHealth(a, 'index').state === 'missing');

  w(a, '');
  ok('空文件', M.ledgerHealth(a, 'index').state === 'empty');

  w(a, '{ 坏掉的 json');
  ok('坏 JSON', M.ledgerHealth(a, 'index').state === 'corrupt');

  w(a, '{"foo":1}');
  ok('缺 accounts 字段', M.ledgerHealth(a, 'index').state === 'corrupt');

  w(a, ACCOUNTS);
  const h = M.ledgerHealth(a, 'index');
  ok('健康且能数出账户', h.state === 'ok' && h.count === 1, 'count=' + h.count);

  w(v, '{"records":[]}');
  ok('空账本也算健康（新账户）', M.ledgerHealth(v, 'vault').state === 'ok');
  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 5. 从备份恢复 ============ */
console.log('\n【5】损坏自动恢复');
{
  const dir = tmpdir('heal');
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);
  const b = M.backupLedger(dir, '3.1.0', { when: new Date(2026, 2, 3, 10, 0, 0) });
  ok('已准备备份', b.ok && b.files.length === 2);

  // 模拟覆盖安装把账本写坏
  w(path.join(dir, 'vault.json'), '{"records":[{"id":"r1"');   // 截断的 JSON

  const r = M.healLedger(dir);
  ok('检测到损坏', r.damaged.some(d => d.file === 'vault.json' && d.state === 'corrupt'),
    JSON.stringify(r.damaged));
  ok('从备份恢复了 vault.json',
    r.restored.some(x => x.file === 'vault.json'), JSON.stringify(r.restored));
  ok('恢复后内容与备份一致',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);
  ok('损坏样本另存留档',
    ls(dir).some(n => n.startsWith('vault.json.corrupt-')), JSON.stringify(ls(dir)));

  // 健康的账本不该被动
  const dir2 = tmpdir('heal-ok');
  w(path.join(dir2, 'accounts.json'), ACCOUNTS);
  w(path.join(dir2, 'vault.json'), VAULT);
  const r2 = M.healLedger(dir2);
  ok('健康账本不触发恢复', r2.restored.length === 0, JSON.stringify(r2.restored));
  ok('健康账本内容不变',
    fs.readFileSync(path.join(dir2, 'vault.json'), 'utf8') === VAULT);

  // 没有任何备份时不能崩，也不能凭空造数据
  const dir3 = tmpdir('heal-nobak');
  w(path.join(dir3, 'vault.json'), '坏掉');
  const r3 = M.healLedger(dir3);
  ok('无备份时不崩溃', r3.restored.length === 0);
  ok('无备份时不伪造账本', fs.readFileSync(path.join(dir3, 'vault.json'), 'utf8') === '坏掉');

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
  fs.rmSync(dir3, { recursive: true, force: true });
}

/* ============ 6. 写入护栏 ============ */
console.log('\n【6】覆盖写入护栏');
{
  const dir = tmpdir('guard');
  const v = path.join(dir, 'vault.json');
  w(v, VAULT);

  ok('空内容被拒绝', M.guardOverwrite(v, '') .ok === false);
  ok('正常追加被允许', M.guardOverwrite(v, JSON.stringify({ records: new Array(5).fill({ id: 'x' }) })).ok === true);

  // 大账本被写成极小内容 → 拒绝
  const big = path.join(dir, 'big.json');
  w(big, JSON.stringify({ records: new Array(200).fill({ id: 'x'.repeat(50), cipher: 'y'.repeat(50) }) }));
  const res = M.guardOverwrite(big, '{"records":[]}');
  ok('体积断崖被拒绝', res.ok === false, res.reason);

  // 首次写入（文件不存在）应放行
  ok('首次写入放行', M.guardOverwrite(path.join(dir, 'new.json'), '{"records":[]}').ok === true);

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 7. 版本迁移入口 ============ */
console.log('\n【7】版本变更维护');
{
  const dir = tmpdir('ver');
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);
  w(path.join(dir, 'Cache', 'x'), 'c'.repeat(2000));

  // 首次运行：没有版本戳，不该清缓存
  const first = M.runVersionMaintenance(dir, '3.2.0');
  ok('首次运行 changed=false', first.changed === false, JSON.stringify({ from: first.from }));
  ok('首次运行不清缓存', fs.existsSync(path.join(dir, 'Cache')));
  ok('首次运行写入版本戳', M.readLastVersion(dir) === '3.2.0');
  ok('首次运行已留底备份', M.listBackups(dir).length >= 1);

  // 同版本再启动：什么也不做
  const again = M.runVersionMaintenance(dir, '3.2.0');
  ok('同版本不重复备份', again.backup === null, JSON.stringify(again.backup));

  // 升级：清缓存 + 按旧版本号留一份备份
  w(path.join(dir, 'Cache', 'y'), 'd'.repeat(2000));
  const up = M.runVersionMaintenance(dir, '3.3.0');
  ok('升级 changed=true', up.changed === true);
  ok('升级时清了缓存', !fs.existsSync(path.join(dir, 'Cache')), JSON.stringify(up.cache));
  ok('升级备份以旧版本命名',
    up.backup && /3\.2\.0(-\d+)?$/.test(path.basename(up.backup.dir)), up.backup && up.backup.dir);
  ok('版本戳更新', M.readLastVersion(dir) === '3.3.0');
  ok('升级后账本完好',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n维护模块 结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
