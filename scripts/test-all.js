/* 统一测试入口：引擎单测 → DOM 端到端 → 交互流程 */
const { execFileSync } = require('child_process');
const path = require('path');

const suites = [
  ['引擎：粘贴解析', 't-parse.js'],
  ['引擎：CSV 解析', 't-csv.js'],
  ['引擎：股票盈亏', 't-stocks.js'],
  ['引擎：债务计算', 't-debt.js'],
  ['引擎：债务重新调整', 't-debt-adjust.js'],
  ['引擎：工资条识别', 't-payslip.js'],
  ['账户：隔离与切换', 't-accounts.js'],
  ['维护：缓存与账本', 't-maintenance.js'],
  ['维护：启动接线', 't-boot.js'],
  ['维护：升级场景演练', 't-upgrade-scenario.js'],
  ['更新：版本比较与产物挑选', 't-update.js'],
  ['结构：路由与脚本顺序', 'smoke.js'],
  ['端到端：页面渲染', 'dom-e2e.js'],
  ['端到端：交互流程', 'flow-e2e.js']
];

let failed = 0;
for (const [label, file] of suites) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, file)], { encoding: 'utf8' });
    const tail = out.trim().split('\n').filter(Boolean).slice(-1)[0] || '';
    console.log(`✅ ${label}  ${tail.slice(0, 90)}`);
  } catch (err) {
    failed++;
    console.log(`❌ ${label}`);
    console.log((err.stdout || '').split('\n').slice(-14).join('\n'));
    if (err.stderr) console.log(err.stderr.split('\n').slice(0, 6).join('\n'));
  }
}
console.log(failed ? `\n${failed} 个套件失败` : '\n全部通过');
process.exit(failed ? 1 : 0);
