/* =========================================================================
 * 债务计算引擎 —— 与原生版同一套算法
 *   等额本息 A = P·r·(1+r)^n / ((1+r)^n − 1)
 *   等额本金 每期本金固定，利息递减，总利息 = P·r·(n+1)/2
 *   先息后本 前 n−1 期只付息，末期还本，总利息 = P·r·n
 *   反算年利率：先息后本/等额本金闭式解；等额本息二分 200 次
 * ========================================================================= */
(function (global) {
  'use strict';

  const PRESET_TERMS = [3, 6, 9, 12, 24, 36, 48, 60];
  const MAX_TERMS = 600;

  function monthlyRate(annualRate) {
    return Math.max(0, Number(annualRate) || 0) / 100 / 12;
  }

  function annuityPayment(principal, r, n) {
    if (!(principal > 0) || !(n > 0)) return 0;
    if (r <= 0) return principal / n;
    const f = Math.pow(1 + r, n);
    return principal * r * f / (f - 1);
  }

  function equalPrincipalPayment(principal, r, n, k) {
    if (!(principal > 0) || !(n > 0) || k < 1 || k > n) return 0;
    const pp = principal / n;
    const interest = principal * r * (n - k + 1) / n;
    return pp + interest;
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  function quote(principal, annualRate, terms, method) {
    const p = Math.max(0, Number(principal) || 0);
    const r = monthlyRate(annualRate);
    const n = Math.max(1, Math.min(Math.round(Number(terms) || 1), MAX_TERMS));

    if (!(p > 0)) {
      return { terms: n, method, firstPayment: 0, lastPayment: 0, totalPayment: 0, totalInterest: 0 };
    }

    if (method === 'equalPrincipal') {
      const first = equalPrincipalPayment(p, r, n, 1);
      const last = equalPrincipalPayment(p, r, n, n);
      const totalInterest = p * r * (n + 1) / 2;
      return {
        terms: n, method,
        firstPayment: round2(first), lastPayment: round2(last),
        totalPayment: round2(p + totalInterest),
        totalInterest: round2(totalInterest)
      };
    }

    if (method === 'interestFirst') {
      const monthly = p * r;
      const last = monthly + p;
      const total = p + monthly * n;
      return {
        terms: n, method,
        firstPayment: round2(monthly), lastPayment: round2(last),
        totalPayment: round2(total),
        totalInterest: round2(monthly * n)
      };
    }

    // equalInstallment
    const a = annuityPayment(p, r, n);
    const total = round2(a * n);
    return {
      terms: n, method,
      firstPayment: round2(a), lastPayment: round2(a),
      totalPayment: total,
      totalInterest: round2(Math.max(0, total - p))
    };
  }

  function totalPayment(principal, annualRate, terms, method) {
    return quote(principal, annualRate, terms, method).totalPayment;
  }

  /** 由总还款额反算年利率（%），无法求解返回 null */
  function impliedAnnualRate(principal, totalRepay, terms, method) {
    const p = Math.max(0, Number(principal) || 0);
    const t = Number(totalRepay) || 0;
    const n = Math.max(1, Math.min(Math.round(Number(terms) || 1), MAX_TERMS));
    if (!(p > 0) || !(t > p + 0.005)) return null;

    if (method === 'interestFirst') {
      const r = (t - p) / (p * n);
      return sanitize(r * 12 * 100);
    }
    if (method === 'equalPrincipal') {
      const r = 2 * (t - p) / (p * (n + 1));
      return sanitize(r * 12 * 100);
    }

    // 等额本息：F(r) = annuity(P,r,n) − T/n，在 r 上单调递增
    const a = t / n;
    if (!(a > p / n)) return null;
    const f = (r) => annuityPayment(p, r, n) - a;
    let lo = 0, hi = 1;
    if (f(hi) < 0) return null;
    for (let i = 0; i < 200; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) < 0) lo = mid; else hi = mid;
    }
    return sanitize((lo + hi) / 2 * 12 * 100);
  }

  function sanitize(rate) {
    if (!isFinite(rate) || rate < 0 || rate >= 1000) return null;
    return Math.round(rate * 10000) / 10000;
  }

  /**
   * 逐期还款计划
   *
   * @param {number} offset  期号偏移。重新调整还款计划后，新计划的第 1 期
   *                         接着已还的期数继续编号（已还 12 期 → 新计划从第 13 期开始），
   *                         这样已还记录（按 period 关联）不会被新计划的期号覆盖。
   */
  function schedule(principal, annualRate, terms, method, startDate, offset) {
    const p = Math.max(0, Number(principal) || 0);
    const r = monthlyRate(annualRate);
    const n = Math.max(1, Math.min(Math.round(Number(terms) || 1), MAX_TERMS));
    if (!(p > 0)) return [];

    const out = [];
    const off = Math.max(0, Math.round(Number(offset) || 0));
    let remaining = p;
    const start = new Date(startDate || new Date());

    for (let k = 1; k <= n; k++) {
      const due = new Date(start.getFullYear(), start.getMonth() + k, start.getDate());
      let pay, pp, ip;

      if (method === 'equalPrincipal') {
        pp = p / n;
        ip = remaining * r;
        if (k === n) pp = remaining;
        pay = pp + ip;
      } else if (method === 'interestFirst') {
        ip = p * r;
        pp = k === n ? remaining : 0;
        pay = pp + ip;
      } else {
        const a = annuityPayment(p, r, n);
        ip = remaining * r;
        pp = a - ip;
        if (k === n) { pp = remaining; pay = pp + ip; }
        else pay = a;
      }

      remaining = Math.max(0, remaining - pp);
      out.push({
        period: k + off,
        dueDate: dateStr(due),
        payment: round2(Math.max(0, pay)),
        principalPart: round2(Math.max(0, pp)),
        interestPart: round2(Math.max(0, ip)),
        remaining: round2(remaining)
      });
    }
    return out;
  }

  function dateStr(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  }

  function rateRemark(rate) {
    const v = Number(rate) || 0;
    if (v <= 0.0001) return '零利率 / 免息';
    if (v < 3) return '低于常见水平，请确认是否含贴息';
    if (v <= 6) return '常见优质贷款区间';
    if (v <= 10) return '正常消费贷区间';
    if (v <= 24) return '利率偏高，注意资金成本';
    return '超过 24%，已属高成本借贷';
  }

  const METHODS = [
    { id: 'equalInstallment', label: '等额本息', hint: '每期还款额相同，前期利息占比高' },
    { id: 'equalPrincipal', label: '等额本金', hint: '每期本金相同，月供逐月递减' },
    { id: 'interestFirst', label: '先息后本', hint: '每月只还利息，到期一次还本' }
  ];

  /** 某笔债务的全部派生指标 */
  function debtStats(debt) {
    const plan = debt.plan || { terms: 12, method: 'equalInstallment', totalRepayment: 0 };
    const terms = Math.max(1, plan.terms || 12);
    const method = plan.method || 'equalInstallment';
    const principal = Number(debt.principal) || 0;
    const annualRate = Number(debt.annualRate) || 0;
    const offset = Math.max(0, Math.round(Number(plan.periodOffset) || 0));
    const payments = debt.payments || [];
    const paidSet = new Set(payments.filter(p => p.period != null).map(p => p.period));

    const recorded = Number(plan.totalRepayment) || 0;
    const totalRepay = recorded > principal + 0.005
      ? recorded
      : totalPayment(principal, annualRate, terms, method);

    const sched = schedule(principal, annualRate, terms, method, debt.startDate, offset);
    const paidSumAll = payments.reduce((a, p) => a + (Number(p.amount) || 0), 0);

    // 已还期数分两段：历次调整之前已经还掉的（offset 段）+ 当前计划内已还的。
    // terms 表示「本次计划还需要还几期」，所以对外的总期数 = offset + terms。
    const schedPaid = sched.filter(s => paidSet.has(s.period));
    const paidInPlan = schedPaid.length;
    const paidPeriods = offset + paidInPlan;
    const totalTerms = offset + terms;
    const remainPeriods = Math.max(0, sched.length - paidInPlan);

    // 上一次调整时「已还历史」的快照：调整后本金已经扣掉了这部分，
    // 命中历史期的还款记录不在当前期表里，得从这里接上累计值。
    const adjList = debt.adjustments || [];
    const lastAdj = adjList.length ? adjList[adjList.length - 1] : null;
    const priorSnap = (lastAdj && lastAdj.paidBefore) || null;
    const priorPrincipal = priorSnap ? Number(priorSnap.principal) || 0 : 0;
    const priorAmount = priorSnap ? Number(priorSnap.amount) || 0 : 0;

    // 自由还款（不绑定期号）直接冲抵本金，不计入已还期数。
    // 调整计划之前发生的自由还款已折进新的「本金 = 剩余本金」里，不能再冲一次。
    const adjAt = Number(plan.adjustedAt) || 0;
    const freeSum = payments
      .filter(p => p.period == null && (!adjAt || !p.createdAt || p.createdAt >= adjAt))
      .reduce((a, p) => a + (Number(p.amount) || 0), 0);

    const isInstallment = !!debt.plan;
    const planPaidPrincipal = schedPaid.reduce((a, s) => a + s.principalPart, 0) + freeSum;
    const paidPrincipal = isInstallment ? priorPrincipal + planPaidPrincipal : paidSumAll;

    // outstanding 只针对「当前计划的本金」：历史已还部分已不在 principal 里
    const outstanding = Math.max(0, principal - planPaidPrincipal);
    // 本次计划内的实际回款（按期还 + 自由还款），用于「剩余待还」；历史期不再重复计入
    const planPaidSum = schedPaid.reduce((a, s) => a + s.payment, 0) + freeSum;
    const remainingAmount = isInstallment
      ? Math.max(0, totalRepay - planPaidSum)
      : Math.max(0, totalRepay - paidSumAll);
    const paidSum = isInstallment ? priorAmount + planPaidSum : paidSumAll;
    // 原始本金口径下的进度：已还本金 / (已还本金 + 当前剩余)
    const principalBase = paidPrincipal + outstanding;

    return {
      terms: totalTerms, planTerms: terms,
      method, principal, annualRate, totalRepay,
      periodOffset: offset,
      paidInPlan, paidPrior: offset,
      totalInterest: Math.max(0, totalRepay - principal),
      schedule: sched,
      paidSum, paidPrincipal, outstanding,
      paidPeriods, remainPeriods,
      paidPeriodSet: paidSet,
      progress: principalBase > 0 ? Math.min(1, paidPrincipal / principalBase) : 0,
      remainingAmount,
      nextPeriod: sched.find(s => !paidSet.has(s.period)) || null,
      settled: remainPeriods === 0 || outstanding <= 0.005
    };
  }

  /**
   * 读取一笔债务「下一次需要还款的期」—— 调整计划时的默认起点。
   * 已还期号可能不连续（跳期），所以不能拿 paidPeriods + 1 当下一期。
   */
  function nextPeriodOf(debt) {
    const s = debtStats(debt);
    return s.nextPeriod ? s.nextPeriod.period : (s.periodOffset + s.planTerms + 1);
  }

  /**
   * 重新调整还款计划：
   *   保留已还的期数与对应记录，把「尚未还的期间」按新的金额 / 期数 / 利率 / 方式重排。
   *
   * @param {object} debt    原债务（不会被修改）
   * @param {object} adj     新参数 { principal?, annualRate?, terms, method, totalRepayment?, startDate? }
   *                        principal 指「重新调整时的本金」；不传则视为不变
   * @returns {object}       新债务对象（带 adjustments 变更记录、payments 推入一条 adjust 记录）
   *
   * 设计要点：
   *   - 期号接着已还期数往后编（plan.periodOffset = 已还期数），
   *     所以旧的已还记录不会与新计划的期号打架，完成进度仍连续。
   *   - 新的 startDate 就是「已还的最后一期到期日」，新计划第 offset+1 期 = 下一期。
   *   - 每次调整都会在 adjustments 里留一条记录，卡片上可以回看改过什么。
   */
  function rebalance(debt, adj) {
    const a = adj || {};
    const oldStats = debtStats(debt);
    const old = oldStats;
    const paidPeriods = old.paidPeriods;

    const newPrincipal = a.principal !== undefined && a.principal !== '' && isFinite(Number(a.principal))
      ? Math.max(0, Number(a.principal))
      : old.principal;
    const newRate = a.annualRate !== undefined && a.annualRate !== '' && isFinite(Number(a.annualRate))
      ? Math.max(0, Number(a.annualRate))
      : old.annualRate;
    const newTerms = a.terms !== undefined && isFinite(Number(a.terms))
      ? Math.max(1, Math.min(MAX_TERMS, Math.round(Number(a.terms))))
      : old.planTerms;
    const newMethod = a.method || old.method;
    const newTotal = a.totalRepayment !== undefined && isFinite(Number(a.totalRepayment))
      ? Math.max(0, Number(a.totalRepayment))
      : 0;

    // 新计划的「起始日」= 已还的最后一期到期日；没有已还记录则沿用原起始日
    let newStart = a.startDate || debt.startDate;
    if (!a.startDate) {
      const lastPaid = old.schedule.filter(s => old.paidPeriodSet.has(s.period)).pop();
      if (lastPaid) newStart = lastPaid.dueDate;
    }
    if (!newStart) newStart = dateStr(new Date());

    const now = Date.now();
    const adjRecord = {
      id: (global.UI && global.UI.uid) ? global.UI.uid() : 'adj-' + now + '-' + Math.random().toString(36).slice(2, 8),
      at: now,
      from: {
        principal: old.principal, annualRate: old.annualRate,
        terms: old.planTerms, method: old.method, paidPeriods
      },
      to: {
        principal: newPrincipal, annualRate: newRate,
        terms: newTerms, method: newMethod
      },
      // 已还部分在旧参数下的快照，用于回看「截至调整时已经还了多少」
      paidBefore: {
        periods: old.paidPeriods,
        principal: round2(old.paidPrincipal),
        interest: round2(old.schedule
          .filter(s => old.paidPeriodSet.has(s.period))
          .reduce((x, s) => x + s.interestPart, 0)),
        amount: round2(old.paidSum)
      }
    };

    const next = Object.assign({}, debt, {
      principal: newPrincipal,
      annualRate: newRate,
      startDate: newStart,
      plan: {
        terms: newTerms,
        method: newMethod,
        totalRepayment: newTotal,
        periodOffset: paidPeriods,
        adjustedAt: now
      },
      adjustments: (debt.adjustments || []).concat([adjRecord])
    });

    const q = quote(newPrincipal, newRate, newTerms, newMethod);
    return {
      debt: next,
      record: adjRecord,
      quote: q,
      before: {
        terms: old.planTerms, method: old.method, annualRate: old.annualRate,
        principal: old.principal, remaining: old.remainingAmount,
        nextPayment: old.nextPeriod ? old.nextPeriod.payment : 0
      },
      after: {
        terms: newTerms, method: newMethod, annualRate: newRate,
        principal: newPrincipal,
        nextPayment: q.firstPayment,
        totalInterest: q.totalInterest,
        totalRepay: q.totalPayment
      }
    };
  }

  global.VLDebt = {
    PRESET_TERMS, METHODS, MAX_TERMS,
    monthlyRate, annuityPayment, equalPrincipalPayment,
    quote, totalPayment, impliedAnnualRate, schedule, rateRemark,
    debtStats, nextPeriodOf, rebalance, dateStr
  };
})(typeof window !== 'undefined' ? window : globalThis);
