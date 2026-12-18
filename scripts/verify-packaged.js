/* =========================================================================
 * 打包产物验证：直接加载 asar 解包后的实际文件，
 * 确认打包版（而非源码目录）能完整启动、渲染、读写密文。
 * 用法：node scripts/verify-packaged.js /tmp/vl-extract
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const nodeCrypto = require('crypto');
const { seedTestData } = require('./test-fixtures');

const APP = process.argv[2] || '/tmp/vl-extract';
const errors = [];
const vc = new VirtualConsole();
vc.on('error', (...a) => errors.push(a.map(String).join(' ')));
vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));

if (!fs.existsSync(path.join(APP, 'index.html'))) {
  console.error('❌ 找不到 index.html：' + APP);
  process.exit(1);
}

const dom = new JSDOM(fs.readFileSync(path.join(APP, 'index.html'), 'utf8'), {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
  url: 'file://' + APP + '/index.html'
});
const { window } = dom, { document } = window;

Object.defineProperty(window, 'crypto', {
  value: { getRandomValues: a => nodeCrypto.webcrypto.getRandomValues(a), subtle: nodeCrypto.webcrypto.subtle },
  configurable: true
});
window.btoa = s => Buffer.from(s, 'binary').toString('base64');
window.atob = s => Buffer.from(s, 'base64').toString('binary');

// 版本号从打包产物自己的 package.json 读，避免测试里硬编码后自证
let PKG_VERSION = '0.0.0';
try {
  PKG_VERSION = JSON.parse(fs.readFileSync(path.join(APP, 'package.json'), 'utf8')).version || '0.0.0';
} catch { /* asar 里没有 package.json 时退回默认值 */ }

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
  appInfo: async () => ({ version: PKG_VERSION, platform: 'darwin' }),
  checkUpdate: async () => ({ ok: false, reason: 'offline-test' }),
  bootReport: async () => ({ from: '', to: '0.0.0-test', changed: false, cache: null, backup: null, health: null }),
  backupNow: async () => ({ ok: true, name: 'ledger-test', files: ['accounts.json', 'vault.json'] }),
  listBackups: async () => [],
  restoreBackup: async () => ({ ok: false, error: 'test' }),
  purgeCache: async () => ({ ok: true, removed: 0, bytes: 0, failed: [] })
};

// 按 index.html 里声明的顺序加载（验证打包版脚本清单完整）
const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(m => m[1]);

const results = [];
const ok = (n, c, d) => results.push({ n, pass: !!c, d });
const sleep = ms => new Promise(r => setTimeout(r, ms));

ok('index.html 声明了脚本清单', srcs.length >= 20, '数量=' + srcs.length);

const missing = [];
for (const rel of srcs) {
  const p = path.join(APP, rel);
  if (!fs.existsSync(p)) { missing.push(rel); continue; }
  try { window.eval(fs.readFileSync(p, 'utf8')); }
  catch (e) { errors.push(`加载失败 ${rel}: ${e.message}`); }
}
ok('脚本文件全部存在', missing.length === 0, missing.length ? '缺失: ' + missing.join(', ') : '');

(async () => {
  document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  await sleep(320);

  ok('全局导出齐全', ['VLCrypto','VLParse','VLCsv','VLStocks','VLDebt','VLPayroll','UI','Store'].every(k => window[k]));
  ok('登录页渲染', !!document.querySelector('.auth-card'));

  await window.Store.createAccount('打包验证', 'demo123456');
  // 生产版已移除示例数据，这里自行构造数据再验证页面与统计
  await seedTestData(window);
  await sleep(1100);

  ok('进入主界面', !!document.querySelector('.sidebar'));
  ok('作者信息完整', document.body.textContent.includes('JohnJHZhang'));
  ok('版本号正确', PKG_VERSION !== '0.0.0' && document.body.textContent.includes(PKG_VERSION), '期望 ' + PKG_VERSION);

  const routes = ['dashboard','entry','ledger','reports','budget','debt','payslip','stocks','insurance','export','security'];
  let rendered = 0;
  for (const r of routes) {
    window.Store.state.route = r;
    window.Store.emit();
    await sleep(200);
    const c = document.querySelector('.content');
    if (c && c.textContent.trim().length > 30) rendered++;
  }
  ok(`全部 ${routes.length} 个页面可渲染`, rendered === routes.length, `${rendered}/${routes.length}`);

  ok('测试流水可写入', window.Store.state.entries.length > 50, 'entries=' + window.Store.state.entries.length);
  ok('测试持仓可写入', window.Store.state.stocks.length === 3, 'stocks=' + window.Store.state.stocks.length);
  ok('测试债务可写入', window.Store.state.debts.length === 3, 'debts=' + window.Store.state.debts.length);
  ok('测试工资条可写入', window.Store.state.payslips.length === 3, 'payslips=' + window.Store.state.payslips.length);
  ok('测试五险一金可写入', window.Store.state.contributions.length === 3, 'contributions=' + window.Store.state.contributions.length);

  const ps = window.Store.payrollSummary();
  ok('工资汇总可计算', ps.count === 3 && ps.totalGross > 0 && ps.socialSeries.length === 3,
    `count=${ps.count} gross=${Math.round(ps.totalGross)}`);

  // 打包版也要能跑「工资条入账 + 债务调整」这两个新功能
  await window.Store.bookPayslipEntry(window.Store.state.payslips[0]);
  ok('工资条可记入收入流水',
    window.Store.state.entries.some(e => e.payslipId === window.Store.state.payslips[0].id));
  {
    const d0 = window.Store.state.debts.find(x => x.direction === 'liability');
    const st0 = window.VLDebt.debtStats(d0);
    const rb = window.VLDebt.rebalance(d0, { principal: st0.outstanding, terms: 18, annualRate: 3.8 });
    await window.Store.saveDebt(rb.debt);
    const st1 = window.VLDebt.debtStats(window.Store.state.debts.find(x => x.id === d0.id));
    ok('债务可重新调整计划', st1.paidPeriods === st0.paidPeriods &&
      Math.abs(st1.paidPrincipal - st0.paidPrincipal) < 0.01 && st1.planTerms === 18,
      `已还 ${st1.paidPeriods} 期 · 新计划 ${st1.planTerms} 期`);
  }

  // 概览渲染「工资与五险一金」卡片
  window.Store.state.route = 'dashboard';
  window.Store.emit();
  await sleep(220);
  ok('概览有工资卡片', (document.querySelector('.content') || document.body).textContent.includes('工资与五险一金'));

  const ov = window.Store.assetOverview();
  ok('净资产可计算', isFinite(ov.netWorth), 'net=' + Math.round(ov.netWorth));
  ok('投资市值非零', ov.investCNY > 0, 'invest=' + Math.round(ov.investCNY));

  const dump = JSON.stringify(disk.vault);
  ok('密文不含明文分类', !dump.includes('餐饮'));
  ok('密文不含持仓明文', !dump.includes('贵州茅台'));

  // 生产包必须没有任何示例数据入口
  const src_Demo = fs.existsSync(path.join(APP, 'src', 'store.js'))
    ? fs.readFileSync(path.join(APP, 'src', 'store.js'), 'utf8') : '';
  ok('不含示例数据种子函数', !/seedDemo/.test(src_Demo));
  ok('不含「载入示例数据」入口', !document.body.textContent.includes('载入示例数据'));

  const pass = results.filter(r => r.pass).length;
  const fail = results.filter(r => !r.pass);
  console.log('\n=== 打包产物验证 ===');
  console.log('路径: ' + APP);
  results.forEach(r => console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.n}${r.d ? '  —  ' + r.d : ''}`));
  console.log(`\n通过 ${pass}/${results.length}`);
  if (errors.length) {
    console.log('\n运行期错误:');
    [...new Set(errors)].slice(0, 10).forEach(e => console.log('  ⚠️ ' + e));
  }
  process.exit(fail.length ? 1 : 0);
})();
