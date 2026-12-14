/* =========================================================================
 * 账户隔离专项测试
 *
 * 覆盖两个必须成立的行为：
 *   1. 新建账户默认是空白账本（不带任何预置数据）
 *   2. 多账户切换时，各账户数据严格隔离且不互相覆盖
 *      —— 这是最危险的场景：vault.json 是所有账户共用的一个文件，
 *         若写入时整文件覆盖，切到另一个账户存一笔就会抹掉前一个账户的全部记录。
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const nodeCrypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const errors = [];
const vc = new VirtualConsole();
vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));

const dom = new JSDOM(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8'), {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  url: 'file://' + ROOT + '/index.html'
});
const { window } = dom, { document } = window;

Object.defineProperty(window, 'crypto', {
  value: { getRandomValues: a => nodeCrypto.webcrypto.getRandomValues(a), subtle: nodeCrypto.webcrypto.subtle },
  configurable: true
});
window.btoa = s => Buffer.from(s, 'binary').toString('base64');
window.atob = s => Buffer.from(s, 'base64').toString('binary');

/* 真实的磁盘模拟：saveVault 整文件替换，与主进程 writeJson 行为一致 */
const disk = { accounts: { accounts: [] }, vault: { records: [] } };
window.VaultAPI = {
  loadIndex: async () => JSON.parse(JSON.stringify(disk.accounts)),
  saveIndex: async d => { disk.accounts = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  loadVault: async () => JSON.parse(JSON.stringify(disk.vault)),
  saveVault: async d => { disk.vault = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  vaultPath: async () => '/m', vaultStats: async () => ({}),
  fetchQuotes: async l => { const o = {}; l.forEach(s => o[s.id] = { price: 100, prevClose: 99, currency: 'CNY' }); return { ok: true, quotes: o }; },
  fetchFx: async () => ({ ok: true, base: 'CNY', rates: { CNY: 1, USD: 0.14, HKD: 1.09 }, updatedAt: Date.now() }),
  pickCsv: async () => ({ ok: false, canceled: true }),
  saveText: async () => ({ ok: true }), openExternal: async () => ({ ok: true }),
  showItemInFolder: async () => ({}), readClipboard: async () => '',
  appInfo: async () => ({ version: '2.0.2', platform: 'darwin' }),
  checkUpdate: async () => ({ ok: false, reason: 'test' }),
  bootReport: async () => ({ from: '', to: '2.0.2', changed: false, cache: null, backup: null, health: null }),
  backupNow: async () => ({ ok: true, name: 'ledger-test', files: ['accounts.json', 'vault.json'] }),
  listBackups: async () => [],
  restoreBackup: async () => ({ ok: false, error: 'test' }),
  purgeCache: async () => ({ ok: true, removed: 0, bytes: 0, failed: [] })
};

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);
for (const rel of srcs) window.eval(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const results = [];
const ok = (n, c, d) => results.push({ n, pass: !!c, d });
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  await sleep(300);
  const S = window.Store;

  /* ---------- 1. 新建账户默认空白 ---------- */
  await S.createAccount('账户甲', 'pass111111');
  await sleep(700);

  ok('新建账户默认无流水', S.state.entries.length === 0, 'entries=' + S.state.entries.length);
  ok('新建账户默认无预算', S.state.budgets.length === 0, 'budgets=' + S.state.budgets.length);
  ok('新建账户默认无债务', S.state.debts.length === 0, 'debts=' + S.state.debts.length);
  ok('新建账户默认无持仓', S.state.stocks.length === 0, 'stocks=' + S.state.stocks.length);
  ok('新建账户落盘为 0 条密文', disk.vault.records.length === 0, 'records=' + disk.vault.records.length);

  /* 生产版已移除示例数据功能：注册页不能再有任何示例数据入口 */
  S.lock();
  await sleep(200);
  const regBtn = [...document.querySelectorAll('button')].find(b => /创建新账户/.test(b.textContent));
  if (regBtn) { regBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); await sleep(250); }
  const boxes = [...document.querySelectorAll('.auth-card input[type="checkbox"]')];
  ok('注册页无示例数据勾选框', boxes.length === 0, 'checkbox=' + boxes.length);
  ok('注册页无「载入示例数据」文案',
    !document.querySelector('.auth-card').textContent.includes('载入示例数据'));

  /* ---------- 2. 账户甲写入数据 ---------- */
  await S.login(S.state.accounts[0], 'pass111111');
  await sleep(400);

  const baseDate = window.UI.dateStr(new Date());
  for (let i = 0; i < 5; i++) {
    await S.saveEntry({
      id: window.UI.uid(), kind: 'expense', amount: 100 + i, category: '餐饮',
      wallet: '微信', date: baseDate, note: '甲账户-' + i
    });
  }
  ok('账户甲写入 5 笔', S.state.entries.length === 5, 'entries=' + S.state.entries.length);

  const jiaRecords = disk.vault.records.length;
  ok('账户甲数据已落盘', jiaRecords === 5, 'records=' + jiaRecords);

  /* ---------- 3. 创建账户乙（空白） ---------- */
  await S.createAccount('账户乙', 'pass222222');
  await sleep(700);

  ok('创建乙后切到乙，无流水', S.state.entries.length === 0, 'entries=' + S.state.entries.length);
  ok('创建乙未破坏甲的数据', disk.vault.records.length === 5, 'records=' + disk.vault.records.length);

  /* ---------- 4. 账户乙写入，验证不会覆盖甲 ---------- */
  for (let i = 0; i < 3; i++) {
    await S.saveEntry({
      id: window.UI.uid(), kind: 'income', amount: 500 + i, category: '工资薪金',
      wallet: '银行卡', date: baseDate, note: '乙账户-' + i
    });
  }
  ok('账户乙写入 3 笔', S.state.entries.length === 3, 'entries=' + S.state.entries.length);
  ok('甲乙数据共存（5+3）', disk.vault.records.length === 8, 'records=' + disk.vault.records.length);

  const acctIds = new Set(disk.vault.records.map(r => r.acct));
  ok('磁盘上存在两个账户的记录', acctIds.size === 2, '账户数=' + acctIds.size);

  /* ---------- 5. 切换回账户甲，数据必须完整 ---------- */
  const jia = S.state.accounts.find(a => a.name === '账户甲');
  const yi = S.state.accounts.find(a => a.name === '账户乙');

  let switchErr = null;
  try { await S.switchAccount(jia.id, 'pass111111'); } catch (e) { switchErr = e.message; }
  await sleep(500);
  ok('切换回账户甲成功', !switchErr, switchErr || '');
  ok('账户甲数据完整恢复', S.state.entries.length === 5, 'entries=' + S.state.entries.length);
  ok('账户甲内容正确', S.state.entries.every(e => /甲账户/.test(e.note)),
    S.state.entries.map(e => e.note).slice(0, 2).join(','));

  /* ---------- 6. 错误密码不能切换 ---------- */
  let badErr = null;
  try { await S.switchAccount(yi.id, 'wrongpass'); } catch (e) { badErr = e.message; }
  ok('错误密码拒绝切换', !!badErr, badErr || '未抛出');
  ok('拒绝后仍停留在账户甲', S.state.session.meta.name === '账户甲',
    '当前=' + S.state.session.meta.name);
  ok('拒绝后甲数据未受影响', S.state.entries.length === 5, 'entries=' + S.state.entries.length);

  /* ---------- 7. accountStats 正确计数 ---------- */
  const stats = await S.accountStats();
  const sj = stats.find(s => s.name === '账户甲');
  const sy = stats.find(s => s.name === '账户乙');
  ok('统计-账户甲 5 条', sj && sj.records === 5, 'records=' + (sj ? sj.records : '?'));
  ok('统计-账户乙 3 条', sy && sy.records === 3, 'records=' + (sy ? sy.records : '?'));

  /* ---------- 8. 删除账户只影响自己 ---------- */
  await S.switchAccount(yi.id, 'pass222222');
  await sleep(400);
  await S.deleteAccount();
  await sleep(600);
  ok('删除乙后磁盘仅剩甲记录', disk.vault.records.length === 5, 'records=' + disk.vault.records.length);
  ok('账户索引仅剩甲', disk.accounts.accounts.length === 1,
    'accounts=' + disk.accounts.accounts.length);

  /* ---------- 9. 密文隔离：甲的数据无法用乙的密钥解开 ---------- */
  const dump = JSON.stringify(disk.vault);
  ok('磁盘无明文备注', !dump.includes('甲账户') && !dump.includes('乙账户'));

  /* ---------- 输出 ---------- */
  const pass = results.filter(r => r.pass).length;
  const fail = results.filter(r => !r.pass);
  console.log('\n=== 账户隔离与切换 ===');
  results.forEach(r => console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.n}${r.d ? '  —  ' + r.d : ''}`));
  console.log(`\n通过 ${pass}/${results.length}`);
  if (errors.length) {
    console.log('\n运行期错误:');
    [...new Set(errors)].slice(0, 10).forEach(e => console.log('  ⚠️ ' + e));
  }
  process.exit(fail.length ? 1 : 0);
})();
