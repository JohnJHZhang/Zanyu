/* =========================================================================
 * 测试数据构造器
 *
 * 生产版已彻底移除「示例数据」功能（新账户一定是空账本），
 * 因此测试需要自己造数据。这个模块被 dom-e2e / flow-e2e / verify-packaged 共用，
 * 保证三个测试看到的是同一份数据形态。
 *
 * 用法：
 *   const { seedTestData } = require('./test-fixtures');
 *   await seedTestData(window, { months: 6 });
 * ========================================================================= */
'use strict';

/** 生成 YYYY-MM-DD */
function ds(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function shift(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return ds(d);
}

/**
 * 向已登录的 Store 写入测试数据。
 * @param {Window} g  jsdom window（其上挂着 Store / UI / VLDebt）
 * @param {Object}  opt
 *   months   生成多少个月的流水，默认 6
 *   wallets  使用的支付账户列表，默认取 Store.CATEGORIES.wallets
 */
async function seedTestData(g, opt = {}) {
  const Store = g.Store;
  const months = opt.months || 6;
  const wallets = (Store.CATEGORIES && Store.CATEGORIES.wallets) || ['现金'];

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  /* ---------- 流水 ---------- */
  const rows = [];
  const expenseTemplate = [
    ['餐饮', 38, '午餐'], ['交通', 12, '地铁'], ['购物', 268, '超市'],
    ['居住', 4800, '房租'], ['水电燃气', 186, '水电费'], ['通讯', 59, '话费'],
    ['娱乐', 128, '电影'], ['医疗', 320, '体检'], ['教育', 599, '网课'],
    ['人情往来', 500, '份子钱'], ['旅行', 1280, '出游'], ['保险', 260, '医疗险']
  ];

  for (let back = months - 1; back >= 0; back--) {
    const base = new Date(now.getFullYear(), now.getMonth() - back, 1);

    const payDay = new Date(base.getFullYear(), base.getMonth(), 9);
    if (payDay <= today) {
      rows.push({
        kind: 'income', amount: 18600, category: '工资薪金',
        wallet: '银行卡', note: '月度薪资', date: ds(payDay)
      });
    }

    if (back % 2 === 0) {
      const d = new Date(base.getFullYear(), base.getMonth(), 17);
      if (d <= today) {
        rows.push({
          kind: 'income', amount: 1200, category: '投资收益',
          wallet: '支付宝', note: '基金分红', date: ds(d)
        });
      }
    }

    expenseTemplate.forEach(([cat, amt, note], i) => {
      const d = new Date(base.getFullYear(), base.getMonth(), Math.min(i * 2 + 2, 26));
      if (d > today) return;
      rows.push({
        kind: 'expense', amount: amt, category: cat,
        wallet: wallets[i % wallets.length], note, date: ds(d)
      });
    });
  }

  await Store.addEntries(rows);

  /* ---------- 预算 ---------- */
  await Store.saveBudget({ scope: 'total', category: '', amount: 12000, threshold: 0.8 });
  for (const [cat, amt] of [['餐饮', 1800], ['购物', 2000], ['交通', 600], ['娱乐', 800]]) {
    await Store.saveBudget({ scope: 'category', category: cat, amount: amt, threshold: 0.85 });
  }

  /* ---------- 持仓 ---------- */
  const mk = (code, name, market, sector, trades) => ({
    code, name, market, sector, note: '测试持仓',
    trades: trades.map(t => Object.assign({ id: g.UI.uid(), createdAt: Date.now() }, t))
  });

  await Store.saveStock(mk('600519', '贵州茅台', 'A', '消费', [
    { type: 'buy', date: shift(-120), quantity: 100, price: 1450, fee: 15 },
    { type: 'dividend', date: shift(-30), quantity: 100, price: 24.5, fee: 0 }
  ]));
  await Store.saveStock(mk('00700', '腾讯控股', 'HK', '科技', [
    { type: 'buy', date: shift(-200), quantity: 200, price: 320, fee: 30 },
    { type: 'sell', date: shift(-60), quantity: 100, price: 380, fee: 22 }
  ]));
  await Store.saveStock(mk('AAPL', 'Apple Inc.', 'US', '科技', [
    { type: 'buy', date: shift(-300), quantity: 50, price: 185, fee: 1.5 }
  ]));

  /* ---------- 债务 ---------- */
  // 按「起始日已过去几期」生成已还记录，让「下期到期」「已还期数」落在合理状态
  function paidSoFar(startDate, terms, principal, annualRate, method) {
    const sched = g.VLDebt.schedule(principal, annualRate, terms, method, startDate);
    const now2 = new Date();
    const out = [];
    for (const s of sched) {
      if (new Date(s.dueDate) > now2) break;
      out.push({
        id: g.UI.uid(), date: s.dueDate, amount: s.payment,
        note: `第 ${s.period} 期`, period: s.period, createdAt: Date.now()
      });
    }
    return out;
  }

  await Store.saveDebt({
    title: '首套房贷', counterparty: '银行', direction: 'liability', kind: '房贷',
    principal: 860000, startDate: shift(-420), annualRate: 4.2, note: '测试债务',
    payments: paidSoFar(shift(-420), 240, 860000, 4.2, 'equalInstallment'),
    plan: { terms: 240, method: 'equalInstallment', totalRepayment: 0 }
  });

  await Store.saveDebt({
    title: '信用卡分期', counterparty: '银行', direction: 'liability', kind: '信用卡分期',
    principal: 24000, startDate: shift(-120), annualRate: 13.5, note: '测试债务',
    payments: paidSoFar(shift(-120), 12, 24000, 13.5, 'equalInstallment'),
    plan: { terms: 12, method: 'equalInstallment', totalRepayment: 0 }
  });

  await Store.saveDebt({
    title: '借给同学', counterparty: '王同学', direction: 'receivable', kind: '亲友借款',
    principal: 15000, startDate: shift(-96), annualRate: 0, note: '测试债务',
    payments: [], plan: { terms: 12, method: 'interestFirst', totalRepayment: 0 }
  });

  /* ---------- 工资条 / 五险一金 ---------- */
  // 造最近 3 个月的工资条（含五险一金个人/单位明细），供概览「工资与五险一金」卡片、
  // 工资条页 KPI / 明细 / 入账 / 派生缴纳记录等断言使用。
  const socialTemplate = [
    ['养老保险', 0.08, 0.16],
    ['医疗保险', 0.02, 0.098],
    ['失业保险', 0.005, 0.005],
    ['工伤保险', 0, 0.0035],
    ['生育保险', 0, 0.008],
    ['住房公积金', 0.12, 0.12]
  ];
  const monthlyGross = [24800, 26300, 27900];

  for (let back = 2; back >= 0; back--) {
    const base = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const ym = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}`;
    const gross = monthlyGross[2 - back];
    const socialBase = Math.min(30000, Math.max(6000, Math.round(gross * 0.92)));
    const social = socialTemplate.map(([name, pr, cr]) => ({
      name,
      personal: Math.round(socialBase * pr * 100) / 100,
      company: Math.round(socialBase * cr * 100) / 100
    }));
    const socialPersonal = Math.round(social.reduce((a, r) => a + r.personal, 0) * 100) / 100;
    const socialCompany = Math.round(social.reduce((a, r) => a + r.company, 0) * 100) / 100;
    const tax = Math.round(Math.max(0, (gross - 5000 - socialPersonal) * 0.1) * 100) / 100;

    const saved = await Store.savePayslip({
      month: ym,
      company: '测试科技有限公司',
      employee: '测试员工',
      city: '上海',
      base: socialBase,
      items: [
        { name: '基本工资', category: 'earn', amount: Math.round(gross * 0.7 * 100) / 100 },
        { name: '绩效奖金', category: 'earn', amount: Math.round(gross * 0.3 * 100) / 100 }
      ],
      social,
      tax,
      gross,
      net: Math.round((gross - socialPersonal - tax) * 100) / 100,
      source: 'manual'
    });

    await Store.saveContribution({
      month: ym,
      city: '上海',
      base: socialBase,
      rows: social,
      personalTotal: socialPersonal,
      companyTotal: socialCompany,
      source: 'payslip',
      payslipId: saved.id,
      note: '来自工资条'
    });
  }

  return {
    entries: Store.state.entries.length,
    stocks: Store.state.stocks.length,
    debts: Store.state.debts.length,
    payslips: Store.state.payslips.length,
    contributions: Store.state.contributions.length
  };
}

module.exports = { seedTestData, ds, shift };
