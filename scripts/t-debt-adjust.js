/* =========================================================================
 * 债务「重新调整」单测：已还记录保留、期号衔接、期表重排
 * ========================================================================= */
'use strict';
global.window = global;
require('../src/debt.js');
const D = window.VLDebt;

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  cond ? pass++ : fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const near = (a, b, tol = 0.05) => Math.abs(a - b) <= tol;

console.log('=== 基线：12 万 / 6% / 12 期 等额本息，已还 4 期 ===');
const base = {
  title: '测试贷', principal: 120000, annualRate: 6, startDate: '2025-01-01',
  payments: [], plan: { terms: 12, method: 'equalInstallment', totalRepayment: 0 }
};
const s0 = D.debtStats(base);
for (let i = 1; i <= 4; i++) {
  base.payments.push({
    id: 'p' + i, date: s0.schedule[i - 1].dueDate,
    amount: s0.schedule[i - 1].payment, period: i, note: `第 ${i} 期`
  });
}
const s1 = D.debtStats(base);
ok('已还 4 期', s1.paidPeriods === 4, String(s1.paidPeriods));
ok('剩余 8 期', s1.remainPeriods === 8, String(s1.remainPeriods));
ok('下期是第 5 期', s1.nextPeriod.period === 5, String(s1.nextPeriod.period));
ok('已还本金 > 0', s1.paidPrincipal > 0, s1.paidPrincipal.toFixed(2));

console.log('\n=== 调整：剩余本金 6 期、利率 4.5% ===');
const r1 = D.rebalance(base, {
  principal: s1.outstanding, annualRate: 4.5, terms: 6, method: 'equalInstallment'
});
const n1 = D.debtStats(r1.debt);
ok('调整后本金 = 剩余本金', near(r1.debt.principal, s1.outstanding), r1.debt.principal.toFixed(2));
ok('调整后期数 6（本次计划）', n1.planTerms === 6, String(n1.planTerms));
ok('对外总期数 = 已还段 + 本次计划', n1.terms === n1.paidPeriods + n1.planTerms,
  `${n1.paidPeriods} + ${n1.planTerms} = ${n1.terms}`);
ok('调整后利率 4.5', n1.annualRate === 4.5, String(n1.annualRate));
ok('已还期数仍为 4（已还记录保留）', n1.paidPeriods === 4, String(n1.paidPeriods));
ok('剩余期数 6', n1.remainPeriods === 6, String(n1.remainPeriods));
ok('新计划期号 5..10', n1.schedule.map(p => p.period).join(',') === '5,6,7,8,9,10',
  n1.schedule.map(p => p.period).join(','));
ok('下期是第 5 期', n1.nextPeriod.period === 5, String(n1.nextPeriod.period));
ok('新每期还款按新参数算', near(n1.nextPeriod.payment, r1.quote.firstPayment), String(n1.nextPeriod.payment));
ok('留了 1 条调整记录', (r1.debt.adjustments || []).length === 1);
ok('调整记录带 from / to', r1.debt.adjustments[0].from.terms === 12 &&
  r1.debt.adjustments[0].to.terms === 6);
ok('调整记录带已还快照', r1.debt.adjustments[0].paidBefore.periods === 4,
  JSON.stringify(r1.debt.adjustments[0].paidBefore));

console.log('\n=== 调整后继续还款 ===');
const d2 = JSON.parse(JSON.stringify(r1.debt));
const p5 = n1.nextPeriod;
d2.payments.push({ id: 'p5', date: p5.dueDate, amount: p5.payment, period: 5 });
const s2 = D.debtStats(d2);
ok('还掉第 5 期后已还 5 期', s2.paidPeriods === 5, String(s2.paidPeriods));
ok('剩余 5 期', s2.remainPeriods === 5, String(s2.remainPeriods));
ok('下期是第 6 期', s2.nextPeriod.period === 6, String(s2.nextPeriod.period));

console.log('\n=== 再次调整（连续调整）===');
const r2 = D.rebalance(d2, { terms: 3, annualRate: 0 });
const n2 = D.debtStats(r2.debt);
ok('连续调整累计 2 条记录', r2.debt.adjustments.length === 2, String(r2.debt.adjustments.length));
ok('第二次调整 offset = 5', r2.debt.plan.periodOffset === 5, String(r2.debt.plan.periodOffset));
ok('新期号 6,7,8', n2.schedule.map(p => p.period).join(',') === '6,7,8');
ok('零利率下剩余总还 = 剩余本金', near(n2.schedule.reduce((a, p) => a + p.payment, 0), n2.principal, 0.1),
  n2.schedule.reduce((a, p) => a + p.payment, 0).toFixed(2) + ' vs ' + n2.principal.toFixed(2));

console.log('\n=== 边界 ===');
const r3 = D.rebalance(base, { terms: 3 });   // 已还 4 期后，剩余只分 3 期还
const n3 = D.debtStats(r3.debt);
ok('总期数 = 已还段 + 新计划', n3.terms === 7, `${n3.paidPeriods}/${n3.terms}`);
ok('已还期数不被冲掉', n3.paidPeriods === 4, String(n3.paidPeriods));
ok('剩余 3 期且未结清', n3.remainPeriods === 3 && n3.settled === false,
  `${n3.remainPeriods} / settled=${n3.settled}`);
ok('已还本金累计不丢', near(n3.paidPrincipal, s1.paidPrincipal, 0.01),
  `${s1.paidPrincipal.toFixed(2)} → ${n3.paidPrincipal.toFixed(2)}`);

const r4 = D.rebalance(base, { principal: 0 });
ok('本金调到 0 时计划为空', D.debtStats(r4.debt).schedule.length === 0);

const r5 = D.rebalance(base, { principal: 50000 });
ok('只改本金，利率 / 期数沿用', r5.debt.annualRate === 6 && r5.debt.plan.terms === 12,
  `${r5.debt.annualRate}% / ${r5.debt.plan.terms}期`);

const noPaid = { title: '新贷', principal: 60000, annualRate: 5, startDate: '2025-03-01',
  payments: [], plan: { terms: 12, method: 'equalInstallment', totalRepayment: 0 } };
const r6 = D.rebalance(noPaid, { terms: 24, annualRate: 4 });
ok('未还过 → offset 0，起始日不变', r6.debt.plan.periodOffset === 0 && r6.debt.startDate === '2025-03-01',
  r6.debt.startDate);
ok('未还过调整后 next = 第 1 期', D.debtStats(r6.debt).nextPeriod.period === 1);

console.log('\n=== 原对象未被修改 ===');
ok('rebalance 不修改入参', base.plan.terms === 12 && base.annualRate === 6 && base.adjustments === undefined);

console.log('\n=== 自由还款冲抵本金 ===');
const d3 = JSON.parse(JSON.stringify(base));
const before = D.debtStats(d3).outstanding;
d3.payments.push({ id: 'f1', date: '2025-06-01', amount: 10000, period: null, note: '提前还' });
const after = D.debtStats(d3);
ok('自由还款减少剩余本金', near(after.outstanding, before - 10000, 0.01),
  `${before.toFixed(2)} → ${after.outstanding.toFixed(2)}`);
ok('自由还款不增加已还期数', after.paidPeriods === 4, String(after.paidPeriods));

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
