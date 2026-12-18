/* =========================================================================
 * 交互流程验证（jsdom）：粘贴识别 + CSV 导入 的真实 DOM 操作
 * 不只是调引擎函数，而是模拟用户输入 → 点击 → 断言落库。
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

const disk = { accounts: { accounts: [] }, vault: { records: [] } };
// CSV 内容由测试直接喂给 VLCsv.analyze，pickCsv 只负责返回文本
window.VaultAPI = {
  loadIndex: async () => JSON.parse(JSON.stringify(disk.accounts)),
  saveIndex: async d => { disk.accounts = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  loadVault: async () => JSON.parse(JSON.stringify(disk.vault)),
  saveVault: async d => { disk.vault = JSON.parse(JSON.stringify(d)); return { ok: true }; },
  vaultPath: async () => '/m', vaultStats: async () => ({}),
  fetchQuotes: async l => { const o = {}; l.forEach(s => o[s.id] = { price: 100, prevClose: 99, currency: 'CNY' }); return { ok: true, quotes: o }; },
  fetchFx: async () => ({ ok: true, base: 'CNY', rates: { CNY: 1, USD: 0.14, HKD: 1.09, JPY: 21, TWD: 4.4 }, updatedAt: Date.now() }),
  pickCsv: async () => ({ ok: true, name: 'bank.csv', text: CSV_SAMPLE }),
  saveText: async () => ({ ok: true, path: '/m/o.txt' }),
  openExternal: async () => ({ ok: true }), showItemInFolder: async () => ({}),
  readClipboard: async () => '', appInfo: async () => ({ version: '0.0.0-test', platform: 'darwin' }),
  checkUpdate: async () => ({ ok: false, reason: 'test' }),
  bootReport: async () => ({ from: '', to: '0.0.0-test', changed: false, cache: null, backup: null, health: null }),
  backupNow: async () => ({ ok: true, name: 'ledger-test', files: ['accounts.json', 'vault.json'] }),
  listBackups: async () => [],
  restoreBackup: async () => ({ ok: false, error: 'test' }),
  purgeCache: async () => ({ ok: true, removed: 0, bytes: 0, failed: [] })
};

const CSV_SAMPLE = [
  '交易日期,交易摘要,借方发生额,贷方发生额,对方户名',
  '2026-11-03,盒马鲜生,268.50,,盒马',
  '2026-11-05,地铁充值,50.00,,北京地铁',
  '2026-11-09,工资入账,,18600.00,某某公司',
  '2026-11-12,星巴克,42.00,,星巴克',
  '2026-11-20,房租,4800.00,,房东'
].join('\n');

const order = ['src/crypto.js','src/parse.js','src/csv.js','src/stocks.js','src/debt.js','src/payslip.js','src/ui.js','src/store.js',
  'src/views/auth.js','src/views/shell.js','src/views/dashboard.js','src/views/entry.js','src/views/ledger.js',
  'src/views/reports.js','src/views/budget.js','src/views/debt.js','src/views/stocks.js','src/views/insurance.js',
  'src/views/payslip.js','src/views/export.js','src/views/security.js','src/app.js'];
for (const rel of order) window.eval(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const results = [];
const ok = (n, c, d) => results.push({ n, pass: !!c, d });
const sleep = ms => new Promise(r => setTimeout(r, ms));
function fire(el, type) { el.dispatchEvent(new window.Event(type, { bubbles: true })); }
function fireInput(el, val) {
  el.value = val;
  fire(el, 'input');
}
function click(el) { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); }

(async () => {
  document.dispatchEvent(new window.Event('DOMContentLoaded', { bubbles: true }));
  await sleep(300);
  await window.Store.createAccount('交互测试', 'demo123456');
  await sleep(1000);

  /* ============ 1. 粘贴识别流程 ============ */
  window.Store.state.route = 'entry';
  window.Store.emit();
  await sleep(300);

  // 切到「粘贴识别」标签
  const segs = [...document.querySelectorAll('.seg button, .seg .seg-item, [role="tab"]')];
  const pasteTab = segs.find(b => /粘贴/.test(b.textContent));
  ok('找到「粘贴识别」标签', !!pasteTab);
  if (pasteTab) { click(pasteTab); await sleep(220); }

  const ta = document.querySelector('textarea.textarea');
  ok('粘贴文本框已渲染', !!ta);

  const PASTE = [
    '午餐 38 微信',
    '打车 25.5 支付宝 昨天',
    '超市采购 268 支付宝',
    '工资 +18600 银行卡',
    '看电影 68 支付宝；爆米花 25 微信',
    '这是随便一句话没有金额'
  ].join('\n');

  if (ta) { fireInput(ta, PASTE); await sleep(260); }

  const previewRows = document.querySelectorAll('.content table.tbl tbody tr, .content .tbl tbody tr');
  const parsed = window.VLParse.parse(PASTE);
  ok('粘贴解析出 6 条（含分号拆分）', parsed.items.length === 6, '实际=' + parsed.items.length);
  ok('无金额行被跳过', parsed.skipped.length === 1, 'skipped=' + parsed.skipped.length);
  ok('预览表渲染出对应行', previewRows.length >= 6, '行数=' + previewRows.length);

  // 工资行必须是收入、金额 18600
  const wage = parsed.items.find(i => /工资/.test(i.note || '') || i.kind === 'income');
  ok('工资被识别为收入', wage && wage.kind === 'income', wage ? JSON.stringify({ kind: wage.kind, amount: wage.amount }) : '缺失');
  ok('工资金额 18600', wage && Math.abs(wage.amount - 18600) < 0.01, wage ? String(wage.amount) : '');

  // 点击批量入账
  const before = window.Store.state.entries.length;
  const commitBtn = [...document.querySelectorAll('button')].find(b => /批量入账/.test(b.textContent));
  ok('找到「批量入账」按钮', !!commitBtn);
  if (commitBtn) { click(commitBtn); await sleep(900); }
  const after = window.Store.state.entries.length;
  ok('批量入账写入 6 条', after === before + 6, `${before} → ${after}`);

  /* ============ 2. CSV 导入流程 ============ */
  window.Store.state.route = 'export';
  window.Store.emit();
  await sleep(350);

  const impBtn = [...document.querySelectorAll('button')].find(b => /选择\s*CSV|导入\s*CSV|选择文件|CSV\s*文件/.test(b.textContent));
  ok('找到 CSV 选择按钮', !!impBtn);

  const analysis = window.VLCsv.analyze(CSV_SAMPLE);
  ok('CSV 解析出 5 数据行', analysis.records.length === 5, '实际=' + analysis.records.length);
  ok('CSV 识别出借方=支出', analysis.records.filter(r => r.kind === 'expense').length === 4,
    '支出=' + analysis.records.filter(r => r.kind === 'expense').length);
  ok('CSV 识别出贷方=收入', analysis.records.filter(r => r.kind === 'income').length === 1,
    '收入=' + analysis.records.filter(r => r.kind === 'income').length);
  const salaryRow = analysis.records.find(r => r.kind === 'income');
  ok('CSV 工资金额 18600', salaryRow && Math.abs(salaryRow.amount - 18600) < 0.01,
    salaryRow ? String(salaryRow.amount) : '');
  ok('CSV 摘要进入备注', analysis.records.some(r => /盒马|星巴克/.test(JSON.stringify(r))),
    JSON.stringify(analysis.records[0] || {}));

  if (impBtn) {
    const b2 = window.Store.state.entries.length;
    click(impBtn);
    await sleep(700);
    const doImport = [...document.querySelectorAll('.modal button, button')]
      .filter(b => /确认导入/.test(b.textContent))
      .pop();
    if (doImport) { click(doImport); await sleep(900); }
    const a2 = window.Store.state.entries.length;
    ok('CSV 导入后记录数增加', a2 > b2, `${b2} → ${a2}`);
  }

  /* ============ 3. 汇率换算 ============ */
  const rate = window.Store.rateToCNY('HKD');
  ok('HKD→CNY 汇率可用', isFinite(rate) && rate > 0, 'rate=' + rate);
  const usd = window.Store.rateToCNY('USD');
  ok('USD→CNY 汇率可用', isFinite(usd) && usd > 0, 'rate=' + usd);

  /* ============ 输出 ============ */
  const pass = results.filter(r => r.pass).length;
  const fail = results.filter(r => !r.pass);
  console.log('\n=== 交互流程验证 ===');
  results.forEach(r => console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.n}${r.d ? '  —  ' + r.d : ''}`));
  console.log(`\n通过 ${pass}/${results.length}`);
  if (errors.length) {
    console.log('\n=== 运行期错误 ===');
    [...new Set(errors)].slice(0, 15).forEach(e => console.log('  ⚠️ ' + e));
  }
  process.exit(fail.length ? 1 : 0);
})();
