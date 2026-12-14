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

  // 先建立"上次跑的是 3.2.0"的基线（真正的全新安装见【9】）
  // 这里有缓存但没版本戳，按修复后的判据会被当作旧版本遗留 → 清理一次
  const first = M.runVersionMaintenance(dir, '3.2.0');
  ok('基线运行写入版本戳', M.readLastVersion(dir) === '3.2.0');
  ok('基线运行已留底备份', M.listBackups(dir).length >= 1);
  ok('基线运行清掉了遗留缓存', !fs.existsSync(path.join(dir, 'Cache')),
    'reason=' + first.reason);
  ok('基线原因标记', first.reason === 'no-stamp-with-leftover-cache', first.reason);

  // 同版本再启动：什么也不做
  const again = M.runVersionMaintenance(dir, '3.2.0');
  ok('同版本不重复备份', again.backup === null, JSON.stringify(again.backup));
  ok('同版本 reason=same-version', again.reason === 'same-version', again.reason);
  ok('同版本不清缓存', again.cache === null);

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

/* ============ 8. 从「没有版本戳的旧版本」升级（回归） ============ */
console.log('\n【8】无障碍升级：旧版本没有版本戳');
{
  /*
   * 3.1.0 及更早的版本不写 .last-version。
   * 用户从 3.1.0 覆盖安装到新版本时，磁盘上完全没有版本戳，
   * 但缓存目录一应俱全 —— 这是真实用户唯一会经历的那次覆盖安装。
   * 早期实现因 prev 为空而判定 changed=false，导致缓存永远不清。
   */
  const dir = tmpdir('legacy-up');
  w(path.join(dir, 'accounts.json'), ACCOUNTS);
  w(path.join(dir, 'vault.json'), VAULT);
  w(path.join(dir, 'Cache', 'data_0'), 'c'.repeat(5000));
  w(path.join(dir, 'Code Cache', 'js', '001'), 'd'.repeat(3000));
  w(path.join(dir, 'GPUCache', 'blob'), 'e'.repeat(2000));
  // 故意不写 .last-version

  ok('确实没有版本戳', M.readLastVersion(dir) === '');
  ok('检测到旧缓存存在', M.hasRenderCache(dir) === true);

  const r = M.runVersionMaintenance(dir, '3.3.0');
  ok('判为需要维护', r.changed === true, 'reason=' + r.reason);
  ok('原因标记为「无版本戳但有残留缓存」',
    r.reason === 'no-stamp-with-leftover-cache', r.reason);
  ok('缓存被清空', !fs.existsSync(path.join(dir, 'Cache')), JSON.stringify(r.cache));
  ok('Code Cache 被清空', !fs.existsSync(path.join(dir, 'Code Cache')));
  ok('GPUCache 被清空', !fs.existsSync(path.join(dir, 'GPUCache')));
  ok('清理数量正确', r.cache && r.cache.removed === 3, r.cache && 'removed=' + r.cache.removed);
  ok('账本完好',
    fs.readFileSync(path.join(dir, 'vault.json'), 'utf8') === VAULT);
  ok('备份以 previous 命名（无旧版本号可用）',
    !!(r.backup && /previous$/.test(path.basename(r.backup.dir))),
    r.backup && path.basename(r.backup.dir));
  ok('版本戳已补写', M.readLastVersion(dir) === '3.3.0');

  // 同版本第二次启动：不该再清
  w(path.join(dir, 'Cache', 'new'), 'x'.repeat(1000));
  const r2 = M.runVersionMaintenance(dir, '3.3.0');
  ok('同版本不重复清理', r2.cache === null && r2.reason === 'same-version', r2.reason);
  ok('同版本时缓存保留', fs.existsSync(path.join(dir, 'Cache')));

  fs.rmSync(dir, { recursive: true, force: true });
}

/* ============ 9. 全新安装不该清理 ============ */
console.log('\n【9】全新安装');
{
  const dir = tmpdir('fresh');
  // 空目录：没有账本、没有缓存、没有版本戳
  ok('无缓存可清', M.hasRenderCache(dir) === false);
  const r = M.runVersionMaintenance(dir, '3.3.0');
  ok('全新安装不清缓存', r.cache === null, r.reason);
  ok('原因标记为全新安装', r.reason === 'fresh-install', r.reason);
  ok('全新安装不产生空备份', r.backup === null || r.backup.skipped === 'empty',
    JSON.stringify(r.backup));
  ok('写入版本戳', M.readLastVersion(dir) === '3.3.0');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`\n维护模块 结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
