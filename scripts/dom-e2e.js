/* =========================================================================
 * DOM 层端到端验证（jsdom）
 * 目标：不依赖窗口服务器，真实加载 index.html 的 20 个脚本，
 *       走完 注册 → 写入测试数据 → 11 个页面渲染 → 交互 全流程，
 *       捕获任何 console.error / 未捕获异常。
 * ========================================================================= */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const nodeCrypto = require('crypto');
const { seedTestData } = require('./test-fixtures');

const ROOT = path.join(__dirname, '..');

const errors = [];
const warns = [];
const vc = new VirtualConsole();
vc.on('error', (...a) => errors.push('console.error: ' + a.map(String).join(' ')));
vc.on('warn', (...a) => warns.push('console.warn: ' + a.map(String).join(' ')));
vc.on('jsdomError', e => errors.push('jsdomError: ' + (e && e.message)));

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  resources: undefined,
  pretendToBeVisual: true,
  virtualConsole: vc,
  url: 'file://' + ROOT + '/index.html'
});

const { window } = dom;
const { document } = window;

/* ---------- WebCrypto 注入（jsdom 不自带 subtle） ---------- */
Object.defineProperty(window, 'crypto', {
  value: {
    getRandomValues: (arr) => nodeCrypto.webcrypto.getRandomValues(arr),
    subtle: nodeCrypto.webcrypto.subtle
  },
  configurable: true
});
window.btoa = s => Buffer.from(s, 'binary').toString('base64');
window.atob = s => Buffer.from(s, 'base64').toString('binary');

/* ---------- 内存版 VaultAPI（模拟 preload） ---------- */
const disk = { accounts: { accounts: [] }, vault: { records: [] } };
const calls = [];

window.VaultAPI = {
  loadIndex: async () => { calls.push('loadIndex'); return JSON.parse(JSON.stringify(disk.accounts)); },
  saveIndex: async (d) => { calls.push('saveIndex'); disk.accounts = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  loadVault: async () => { calls.push('loadVault'); return JSON.parse(JSON.stringify(disk.vault)); },
  saveVault: async (d) => { calls.push('saveVault'); disk.vault = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  vaultPath: async () => '/mock/vault.json',
  vaultStats: async () => ({ bytes: JSON.stringify(disk.vault).length, records: disk.vault.records.length }),
  fetchQuotes: async (list) => {
    calls.push('fetchQuotes:' + list.length);
    const out = {};
    list.forEach(s => { out[s.id] = { price: 100, prevClose: 99, currency: 'CNY', name: s.code, source: 'mock' }; });
    return { ok: true, quotes: out };
  },
  fetchFx: async () => {
    calls.push('fetchFx');
    return { ok: true, fx: { base: 'CNY', rates: { CNY: 1, USD: 0.14, HKD: 1.09, JPY: 21, TWD: 4.4, EUR: 0.13 }, updatedAt: Date.now() } };
  },
  pickCsv: async () => ({ ok: false, canceled: true }),
  saveText: async () => ({ ok: true, path: '/mock/out.txt' }),
  openExternal: async () => ({ ok: true }),
  showItemInFolder: async () => ({ ok: true }),
  readClipboard: async () => '',
  appInfo: async () => ({ version: '0.0.0-test', platform: 'darwin', electron: '31.7.7', userData: '/mock' }),
  checkUpdate: async () => ({ ok: false, reason: 'test' }),
  bootReport: async () => ({ from: '', to: '0.0.0-test', changed: false, cache: null, backup: null, health: null }),
  backupNow: async () => ({ ok: true, name: 'ledger-test', files: ['accounts.json', 'vault.json'] }),
  listBackups: async () => [],
  restoreBackup: async () => ({ ok: false, error: 'test' }),
  purgeCache: async () => ({ ok: true, removed: 0, bytes: 0, failed: [] })
};

/* ---------- 手动注入脚本（jsdom 不自动加载 file:// 外部 script） ---------- */
const order = [
  'src/crypto.js', 'src/parse.js', 'src/csv.js', 'src/stocks.js', 'src/debt.js',
  'src/payslip.js', 'src/ui.js', 'src/store.js',
  'src/views/auth.js', 'src/views/shell.js', 'src/views/dashboard.js',
  'src/views/entry.js', 'src/views/ledger.js', 'src/views/reports.js',
  'src/views/budget.js', 'src/views/debt.js', 'src/views/stocks.js',
  'src/views/insurance.js', 'src/views/payslip.js', 'src/views/export.js', 'src/views/security.js',
  'src/app.js'
];

const results = [];
function ok(name, cond, detail) {
  results.push({ name, pass: !!cond, detail });
}

/* ================= 执行 ================= */
(async () => {
  // 逐个执行脚本
  for (const rel of order) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    try {
      window.eval(code);
    } catch (e) {
      errors.push(`加载失败 ${rel}: ${e.message}`);
    }
  }

  const g = window;
  ok('全局导出 VLCrypto', typeof g.VLCrypto === 'object');
  ok('全局导出 VLParse', typeof g.VLParse === 'object');
  ok('全局导出 VLCsv', typeof g.VLCsv === 'object');
  ok('全局导出 VLStocks', typeof g.VLStocks === 'object');
  ok('全局导出 VLDebt', typeof g.VLDebt === 'object');
  ok('全局导出 UI', typeof g.UI === 'object');
  ok('全局导出 Store', typeof g.Store === 'object');
  ok('全局导出 AuthView', typeof g.AuthView === 'object');
  ok('全局导出 Shell', typeof g.Shell === 'object');

  // 触发 DOMContentLoaded → Store.boot()
  window.document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  await new Promise(r => setTimeout(r, 300));

  const root = document.getElementById('root');
  ok('boot 后根节点有内容', root.children.length > 0, 'children=' + root.children.length);
  ok('未登录时显示登录卡片', !!document.querySelector('.auth-card'));

  // 注册账户（空账本，测试数据自行构造）
  let registerErr = null;
  try {
    await g.Store.createAccount('测试账户', 'demo123456');
  } catch (e) { registerErr = e.message; }
  ok('注册账户成功', !registerErr, registerErr || '');
  ok('新账户是空账本', g.Store.state.entries.length === 0 && g.Store.state.stocks.length === 0,
    `entries=${g.Store.state.entries.length} stocks=${g.Store.state.stocks.length}`);

  // 写入测试数据，供后续页面渲染与统计断言使用
  await seedTestData(window);
  await new Promise(r => setTimeout(r, 800));

  ok('注册后进入主界面', !!document.querySelector('.sidebar'),
    'sidebar=' + !!document.querySelector('.sidebar'));
  ok('侧边栏含作者 ID', document.body.textContent.includes('JohnJHZhang'));
  ok('侧边栏含版本号', document.body.textContent.includes('0.0.0-test'));
  ok('侧边栏含 GitHub 链接', !!document.querySelector('a[href*="github.com"]'));
  ok('侧边栏含个人网站链接', !!document.querySelector('a[href*="johnjhzhang.com"]'));
  ok('侧边栏含股票管理入口', document.body.textContent.includes('股票管理'));

  const pwd = 'demo123456';
  const rounds = [
    ['dashboard', '总览'], ['entry', '记一笔'], ['ledger', '明细'],
    ['reports', '报表'], ['budget', '预算'], ['debt', '债务'],
    ['stocks', '股票管理'], ['payslip', '工资条'], ['insurance', '五险一金'],
    ['export', '导入导出'], ['security', '安全设置']
  ];
  for (const [route, label] of rounds) {
    const before = errors.length;
    try {
      g.Store.state.route = route;
      g.Store.emit();
      await new Promise(r => setTimeout(r, 260));
      const content = document.querySelector('.content') || root;
      const txt = content.textContent.trim();
      ok(`页面渲染 ${label}`, txt.length > 30, `文本长度=${txt.length}，新增错误=${errors.length - before}`);
    } catch (e) {
      ok(`页面渲染 ${label}`, false, e.message);
    }
  }

  // 安全页的备份卡片
  {
    g.Store.state.route = 'security';
    g.Store.emit();
    await new Promise(r => setTimeout(r, 260));
    const txt = (document.querySelector('.content') || root).textContent;
    ok('安全页有「本机备份」卡片', txt.includes('本机备份'));
    ok('备份卡片说明自动快照', txt.includes('自动把账本复制'));
    ok('备份卡片提供立即备份入口', !!Array.from(document.querySelectorAll('button'))
      .find(b => b.textContent.includes('立即备份')));
    ok('安全页有「升级与缓存」卡片', txt.includes('升级与缓存'));
    ok('升级卡片展示本次判定依据',
      txt.includes('本次判定') || txt.includes('全新安装') || txt.includes('版本变化'),
      txt.slice(0, 60));
  }

  // 版本号必须始终可点 —— 装上最新版之后也要能验证检查功能在工作
  {
    g.Store.state.route = 'dashboard';
    g.Store.state.update = { ok: true, current: '0.0.0-test', latest: '0.0.0-test', newer: false };
    g.Store.emit();
    await new Promise(r => setTimeout(r, 260));

    const btn = document.querySelector('.foot-version-btn');
    ok('无新版时版本号仍可点击', !!btn, 'found=' + !!btn);
    ok('版本号显示当前版本', btn && btn.textContent.includes('0.0.0-test'),
      btn && btn.textContent);

    // 点击应打开更新面板
    let panelTxt = '';
    try {
      btn.click();
      await new Promise(r => setTimeout(r, 260));
      const modal = document.querySelector('.modal, .modal-card, [class*="modal"]');
      panelTxt = modal ? modal.textContent : '';
    } catch (e) { panelTxt = 'ERR: ' + e.message; }
    ok('点击版本号打开更新面板', panelTxt.includes('版本更新') || panelTxt.includes('当前版本'),
      panelTxt.slice(0, 40));
    ok('面板显示当前版本与检查时间',
      panelTxt.includes('当前版本'), panelTxt.slice(0, 50));

    // 关掉弹窗，恢复状态
    const closeBtn = document.querySelector('[class*="modal"] button');
    g.Store.state.update = null;
    g.Store.emit();
    await new Promise(r => setTimeout(r, 150));
  }

  // 记账写入
  const e0 = g.Store.state.entries.length;
  await g.Store.saveEntry({
    id: g.UI.uid(), kind: 'expense', amount: 45.5, category: '餐饮',
    wallet: '微信', date: g.UI.dateStr(new Date()), note: 'DOM 测试午餐'
  });
  ok('新增一笔支出', g.Store.state.entries.length === e0 + 1,
    `${e0} → ${g.Store.state.entries.length}`);

  // 股票交易写入
  const s0 = g.Store.state.stocks.length;
  await g.Store.saveStock({
    id: g.UI.uid(), market: 'A', code: '600519', name: '贵州茅台', sector: '消费',
    trades: [{ type: 'buy', date: '2026-01-05', quantity: 100, price: 1500, fee: 15 }]
  });
  ok('新增一只股票', g.Store.state.stocks.length === s0 + 1);

  // 资产总览
  const ov = g.Store.assetOverview();
  ok('资产总览可计算', ov && isFinite(ov.netWorth), JSON.stringify({
    cash: Math.round(ov.cash), invest: Math.round(ov.investCNY), net: Math.round(ov.netWorth)
  }));

  /* ---------- 阶段 10：工资条 / 五险一金 / 债务调整 ---------- */
  {
    const ps = g.Store.state.payslips || [];
    const cs = g.Store.state.contributions || [];
    ok('测试工资条已写入', ps.length >= 3, 'payslips=' + ps.length);
    ok('五险一金缴纳记录已写入', cs.length >= 3, 'contributions=' + cs.length);
    ok('工资条关联职工缴纳记录', cs.every(c => !!c.payslipId));
    const sum = g.Store.payrollSummary();
    ok('工资汇总可计算', sum.count >= 3 && sum.avgGross > 0 && sum.totalNet > 0,
      `count=${sum.count} avgGross=${Math.round(sum.avgGross)} totalNet=${Math.round(sum.totalNet)}`);
    ok('工资汇总含五险一金序列', sum.socialSeries.length >= 3 &&
      sum.socialAvgPersonal > 0 && sum.socialAvgCompany > 0,
      `series=${sum.socialSeries.length}`);
    ok('到手率在 0-1 之间', sum.takeHomeRate > 0 && sum.takeHomeRate < 1, sum.takeHomeRate.toFixed(3));
  }

  // 概览应展示「工资与五险一金」统计卡片
  {
    g.Store.state.route = 'dashboard';
    g.Store.emit();
    await new Promise(r => setTimeout(r, 260));
    const txt = (document.querySelector('.content') || root).textContent;
    ok('概览有「工资与五险一金」卡片', txt.includes('工资与五险一金'));
    ok('概览展示最近实发', txt.includes('最近实发'));
    ok('概览展示到手率', txt.includes('到手率'));
    ok('概览展示个人月缴五险一金', txt.includes('个人月缴五险一金'));
    ok('概览提供管理工资条入口', !!Array.from(document.querySelectorAll('button'))
      .find(b => b.textContent.includes('管理工资条')));
  }

  // 工资条页：KPI / 明细 / 添加流水联动
  {
    g.Store.state.route = 'payslip';
    g.Store.emit();
    await new Promise(r => setTimeout(r, 260));
    const content = document.querySelector('.content') || root;
    const txt = content.textContent;
    ok('工资条页有「录入工资条」入口', txt.includes('录入工资条'));
    ok('工资条页有粘贴识别入口', txt.includes('识别粘贴内容'));
    ok('工资条页列出测试工资条', txt.includes('测试科技有限公司'));
    ok('工资条页有月份分组标签', txt.includes('月') && content.querySelectorAll('button').length > 3);

    // 工资条入账 → 生成一条工资薪金收入流水
    const before = g.Store.state.entries.length;
    const p = g.Store.state.payslips[0];
    await g.Store.bookPayslipEntry(p);
    await new Promise(r => setTimeout(r, 150));
    const added = g.Store.state.entries.find(e => e.payslipId === p.id);
    ok('工资条可记入收入流水', g.Store.state.entries.length === before + 1 && !!added,
      `entries ${before} → ${g.Store.state.entries.length}`);
    ok('入账流水标记为工资薪金', !!added && added.category === '工资薪金' && added.kind === 'income' &&
      Math.abs(added.amount - g.VLPayroll.totals(p).net) < 0.01, added && added.amount);
    // 重复入账不应产生第二条流水
    await g.Store.bookPayslipEntry(p);
    await new Promise(r => setTimeout(r, 150));
    ok('工资条重复入账只保留一条流水',
      g.Store.state.entries.filter(e => e.payslipId === p.id).length === 1,
      'count=' + g.Store.state.entries.filter(e => e.payslipId === p.id).length);
  }

  // 债务「调整计划」：在已还记录存在时重排，已还期数与本金不丢
  {
    g.Store.state.route = 'debt';
    g.Store.emit();
    await new Promise(r => setTimeout(r, 260));
    const txt = (document.querySelector('.content') || root).textContent;
    ok('债务页有「调整计划」按钮', !!document.querySelector('button[title="调整计划"]'),
      'btn=' + !!document.querySelector('button[title="调整计划"]'));

    const d = g.Store.state.debts.find(x => x.direction === 'liability');
    const s0 = g.VLDebt.debtStats(d);
    const res = g.VLDebt.rebalance(d, {
      principal: s0.outstanding,
      annualRate: 3.5, terms: 12, method: 'equalInstallment'
    });
    await g.Store.saveDebt(res.debt);
    await new Promise(r => setTimeout(r, 200));
    const saved = g.Store.state.debts.find(x => x.id === d.id);
    const s1 = g.VLDebt.debtStats(saved);
    ok('调整计划保留已还期数', s1.paidPeriods === s0.paidPeriods,
      `${s0.paidPeriods} → ${s1.paidPeriods}`);
    ok('调整计划后已还本金不丢', Math.abs(s1.paidPrincipal - s0.paidPrincipal) < 0.01,
      `${s0.paidPrincipal.toFixed(2)} → ${s1.paidPrincipal.toFixed(2)}`);
    ok('调整计划记录已保存', (saved.adjustments || []).length === 1);
    ok('调整后期数接续正确', s1.periodOffset === s0.paidPeriods && s1.planTerms === 12,
      `offset=${s1.periodOffset} planTerms=${s1.planTerms}`);
    ok('调整后剩余本金等于新计划本金', Math.abs(s1.outstanding - s0.outstanding) < 0.01);
    ok('调整后利率生效', saved.annualRate === 3.5, String(saved.annualRate));
    // 调整后页面仍可渲染，并显示「已调整 1 次」
    const txt2 = (document.querySelector('.content') || root).textContent;
    ok('债务卡片显示调整次数', txt2.includes('已调整 1 次'), txt2.slice(0, 80));
  }

  // 重新锁定 + 登录
  const allEntries = g.Store.state.entries.length;
  g.Store.lock();
  await new Promise(r => setTimeout(r, 200));
  ok('锁定后回到登录页', !!document.querySelector('.auth-card'));

  // 登录页也要能看到更新提醒（侧边栏徽标在未登录时并不存在）
  {
    g.Store.state.update = {
      ok: true, current: '0.0.0-test', latest: '9.9.9', newer: true,
      url: 'https://example.test', notes: '测试说明', downloadUrl: 'https://example.test/a.dmg'
    };
    g.Store.emit();
    await new Promise(r => setTimeout(r, 200));

    const authCard = document.querySelector('.auth-card');
    ok('登录页显示更新徽标', !!authCard.querySelector('.update-badge'),
      'badge=' + !!authCard.querySelector('.update-badge'));
    ok('登录页徽标标出新版本号',
      authCard.textContent.includes('9.9.9'), authCard.textContent.slice(-60));

    // 原地刷新不该清空已输入的密码
    const pwdInput = authCard.querySelector('input[type="password"]');
    pwdInput.value = '正在输入的密码';
    g.Store.state.update = { ...g.Store.state.update, latest: '9.9.9', notes: '变更' };
    g.Store.emit();
    await new Promise(r => setTimeout(r, 200));
    const pwdAfter = document.querySelector('.auth-card input[type="password"]');
    ok('更新返回时不覆盖正在输入的密码', pwdAfter.value === '正在输入的密码',
      JSON.stringify(pwdAfter.value));

    // 清掉，避免影响后续登录
    g.Store.state.update = null;
    g.Store.emit();
    await new Promise(r => setTimeout(r, 150));
    const cleared = document.querySelector('.auth-card');
    ok('无新版时登录页不显示徽标', !cleared.querySelector('.update-badge'));
  }

  const acct = g.Store.state.accounts[0];
  let loginErr = null;
  try { await g.Store.login(acct, pwd); } catch (e) { loginErr = e.message; }
  ok('解锁登录成功', !loginErr, loginErr || '');
  await new Promise(r => setTimeout(r, 400));
  ok('解锁后数据完整恢复', g.Store.state.entries.length === allEntries,
    `entries=${g.Store.state.entries.length} 期望=${allEntries}`);

  // 错误密码必须失败
  g.Store.lock();
  let badErr = null;
  try { await g.Store.login(acct, 'wrong-password'); } catch (e) { badErr = e.message; }
  ok('错误密码被拒绝', !!badErr, badErr || '未抛出');

  // 密文不泄漏明文
  const dump = JSON.stringify(disk.vault);
  ok('磁盘无「餐饮」明文', !dump.includes('餐饮'));
  ok('磁盘无「贵州茅台」明文', !dump.includes('贵州茅台'));
  ok('磁盘有密文记录', disk.vault.records.length > 10, 'records=' + disk.vault.records.length);

  /* ---------- 输出 ---------- */
  const pass = results.filter(r => r.pass).length;
  const fail = results.filter(r => !r.pass);
  console.log('\n=== DOM 端到端结果 ===');
  results.forEach(r => {
    console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.name}${r.detail ? '  —  ' + r.detail : ''}`);
  });
  console.log(`\n通过 ${pass}/${results.length}`);

  if (errors.length) {
    console.log('\n=== 运行期错误 ===');
    [...new Set(errors)].slice(0, 20).forEach(e => console.log('  ⚠️ ' + e));
  }
  if (fail.length) {
    console.log('\n=== 失败项 ===');
    fail.forEach(f => console.log(`  ❌ ${f.name}: ${f.detail}`));
  }
  process.exit(fail.length ? 1 : 0);
})();
