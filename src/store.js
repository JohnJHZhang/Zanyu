/* =========================================================================
 * 攒余 Zanyu · 应用状态与加密存储
 *
 * 磁盘上只有两类文件：
 *   accounts.json  { accounts: [{id, name, saltB64, verifierB64, createdAt}] }
 *   vault.json     { records: [{ id, acct, cipher }] }   ← cipher 是整包密文
 * 业务字段全部在密文里，明文永不落盘。
 * ========================================================================= */
(function (global) {
  'use strict';

  const CATEGORIES = {
    expense: ['餐饮', '交通', '购物', '居住', '水电燃气', '通讯', '娱乐', '医疗', '教育',
              '人情往来', '旅行', '保险', '宠物', '数码', '其他支出'],
    income: ['工资薪金', '奖金绩效', '副业收入', '投资收益', '报销', '红包礼金',
             '退款', '利息', '其他收入'],
    wallets: ['现金', '微信', '支付宝', '银行卡', '信用卡']
  };

  const CATEGORY_ICON = {
    '餐饮': '🍜', '交通': '🚇', '购物': '🛍', '居住': '🏠', '水电燃气': '⚡', '通讯': '📶',
    '娱乐': '🎮', '医疗': '💊', '教育': '📚', '人情往来': '🎁', '旅行': '✈️', '保险': '🛡',
    '宠物': '🐾', '数码': '💻', '其他支出': '📌',
    '工资薪金': '💼', '奖金绩效': '🏅', '副业收入': '💡', '投资收益': '📈', '报销': '🧾',
    '红包礼金': '🧧', '退款': '↩️', '利息': '％', '其他收入': '✨'
  };

  const SENTINELS = ['其他支出', '其他收入'];

  function isSentinel(s) { return SENTINELS.indexOf(s) >= 0; }

  function parseCategory(raw) {
    const s = String(raw || '');
    const idx = s.indexOf(' · ');
    if (idx < 0) return { base: s, detail: '' };
    const base = s.slice(0, idx);
    if (!isSentinel(base)) return { base: s, detail: '' };
    return { base, detail: s.slice(idx + 3) };
  }

  function composeCategory(base, detail) {
    const d = String(detail || '').trim();
    return d ? `${base} · ${d}` : base;
  }

  /* ================= 状态 ================= */

  const state = {
    ready: false,
    accounts: [],
    session: null,          // { meta, key }
    entries: [],
    budgets: [],
    debts: [],
    stocks: [],
    payslips: [],           // 工资条
    contributions: [],      // 五险一金缴纳明细
    settings: {},
    quotes: {},             // { [stockId]: {price, prevClose, currency, name, time, source} }
    quotesAt: 0,
    quotesLoading: false,
    fx: null,               // { base, rates, updatedAt }
    fxAt: 0,
    fxLoading: false,
    route: 'dashboard',
    month: '',              // 当前查看月份 YYYY-MM
    search: '',
    appInfo: { version: '3.3.0', platform: 'darwin' },
    update: null,           // { ok, current, latest, newer, url, notes, ... }
    updateChecking: false
  };

  let vaultRecords = [];    // [{ id, acct, cipher }]
  let rowMap = {};          // 业务对象 id → 记录下标
  const listeners = new Set();

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function emit() {
    listeners.forEach(fn => {
      try { fn(state); } catch (e) { console.error('render error', e); }
    });
  }

  /* ================= 加密读写 ================= */

  async function persistRecord(objId, payload) {
    if (!state.session) throw new Error('未登录');
    const key = state.session.key;
    const plain = JSON.stringify(payload);
    const cipher = await VLCrypto.seal(plain, key);
    const acct = state.session.meta.id;

    const idx = rowMap[objId];
    if (idx !== undefined && vaultRecords[idx]) {
      vaultRecords[idx].cipher = cipher;
    } else {
      vaultRecords.push({ id: objId, acct, cipher });
      rowMap[objId] = vaultRecords.length - 1;
    }
    await flushVault();
  }

  async function dropRecord(objId) {
    const idx = rowMap[objId];
    if (idx === undefined) return;
    vaultRecords.splice(idx, 1);
    delete rowMap[objId];
    // 重建索引
    rowMap = {};
    vaultRecords.forEach((r, i) => { rowMap[r.id] = i; });
    await flushVault();
  }

  async function flushVault() {
    /*
     * 关键：vault.json 是「所有账户」共用的一个文件，
     * 而内存里的 vaultRecords 只装了「当前账户」的记录。
     * 如果直接把 vaultRecords 覆盖写回，其它账户的数据会被整体抹掉
     * —— 一旦切换账户后存一笔，另一边的账本就会消失。
     *
     * 因此这里做定向合并：
     *   1. 重新读一次磁盘上的全量记录
     *   2. 剔除属于当前账户的旧记录
     *   3. 拼上内存中的当前账户记录
     *   4. 整体写回
     * 这样既保证当前账户的增删改落盘，又完全不碰其它账户。
     */
    const acctId = state.session ? state.session.meta.id : null;
    let all = [];
    if (acctId) {
      const disk = await VaultAPI.loadVault();
      const diskRecords = (disk && Array.isArray(disk.records)) ? disk.records : [];
      all = diskRecords.filter(r => r.acct !== acctId);
    }
    const merged = all.concat(vaultRecords);
    const res = await VaultAPI.saveVault({ records: merged });
    if (!res || !res.ok) throw new Error((res && res.error) || '写入本地数据库失败');
    return res;
  }

  /* ================= 账户 ================= */

  async function loadAccounts() {
    const data = await VaultAPI.loadIndex();
    state.accounts = (data && Array.isArray(data.accounts)) ? data.accounts : [];
  }

  async function saveAccounts() {
    const res = await VaultAPI.saveIndex({ accounts: state.accounts });
    if (!res || !res.ok) throw new Error((res && res.error) || '保存账户索引失败');
  }

  async function createAccount(name, password) {
    const nm = String(name || '').trim();
    if (!nm) throw new Error('请输入账户名称');
    if (String(password || '').length < 6) throw new Error('密码至少 6 位字符');
    if (state.accounts.some(a => a.name.toLowerCase() === nm.toLowerCase())) {
      throw new Error('该账户名称已存在');
    }

    const salt = VLCrypto.randomBytes(16);
    const key = await VLCrypto.deriveKey(password, salt);
    const verifier = await VLCrypto.makeVerifier(key);

    const meta = {
      id: UI.uid(),
      name: nm,
      saltB64: VLCrypto.b64(salt),
      verifierB64: verifier,
      createdAt: new Date().toISOString(),
      colorSeed: Math.floor(Math.random() * 6)
    };

    state.accounts.push(meta);
    await saveAccounts();
    await openSession(meta, key);

  }

  async function login(account, password) {
    const salt = VLCrypto.unb64(account.saltB64);
    const key = await VLCrypto.deriveKey(password, salt);
    const ok = await VLCrypto.checkVerifier(account.verifierB64, key);
    if (!ok) throw new Error('密码不正确');
    await openSession(account, key);
  }

  async function openSession(meta, key) {
    state.session = { meta, key };
    state.entries = [];
    state.budgets = [];
    state.debts = [];
    state.stocks = [];
    state.payslips = [];
    state.contributions = [];
    state.settings = defaultSettings();
    state.quotes = {};
    rowMap = {};

    const data = await VaultAPI.loadVault();
    const all = (data && Array.isArray(data.records)) ? data.records : [];
    vaultRecords = all.filter(r => r.acct === meta.id);
    rowMap = {};
    vaultRecords.forEach((r, i) => { rowMap[r.id] = i; });

    let failed = 0;
    for (let i = 0; i < vaultRecords.length; i++) {
      const rec = vaultRecords[i];
      try {
        const plain = await VLCrypto.open(rec.cipher, key);
        const payload = JSON.parse(plain);
        absorb(payload);
      } catch {
        failed++;
      }
    }

    sortAll();
    state.route = 'dashboard';
    state.month = UI.monthKey();
    if (failed) UI.toast(`有 ${failed} 条记录无法解密，可能属于其它账户`, 'err', 3600);
    emit();
    refreshQuotes(true);
    refreshFx(true);
  }

  function absorb(p) {
    if (!p || !p.kind) return;
    if (p.kind === 'entry' && p.entry) state.entries.push(p.entry);
    else if (p.kind === 'budget' && p.budget) state.budgets.push(p.budget);
    else if (p.kind === 'debt' && p.debt) state.debts.push(p.debt);
    else if (p.kind === 'stock' && p.stock) state.stocks.push(p.stock);
    else if (p.kind === 'payslip' && p.payslip) state.payslips.push(p.payslip);
    else if (p.kind === 'contribution' && p.contribution) state.contributions.push(p.contribution);
    else if (p.kind === 'settings' && p.settings) {
      state.settings = Object.assign(defaultSettings(), p.settings);
    }
  }

  /* ================= 账户切换 ================= */

  /**
   * 切换到另一个账户。
   *
   * 每个账户有独立的盐与密钥，因此切换本质上是一次「用目标账户密码解锁」。
   * 切换前会先把当前账户挂起（清空内存中的业务数据），
   * 确保上一个账户的明细不会串到新账户的界面上。
   * 落盘的数据始终按 acct 字段隔离，互不可见、互不可解密。
   */
  async function switchAccount(accountId, password) {
    if (!state.session) throw new Error('请先登录');
    const current = state.session.meta.id;
    if (accountId === current) return { same: true };

    const target = state.accounts.find(a => a.id === accountId);
    if (!target) throw new Error('账户不存在');

    // 先验证目标账户密码，失败则完全不影响当前会话
    await login(target, password);

    return { same: false, account: target };
  }

  /** 当前账户的记录条数（用于账户列表展示，不需要解密） */
  async function accountStats() {
    const disk = await VaultAPI.loadVault();
    const all = (disk && Array.isArray(disk.records)) ? disk.records : [];
    const map = {};
    for (const r of all) {
      map[r.acct] = (map[r.acct] || 0) + 1;
    }
    const diskIndex = await VaultAPI.loadIndex();
    const accounts = (diskIndex && Array.isArray(diskIndex.accounts)) ? diskIndex.accounts : [];
    return accounts.map(a => ({
      ...a,
      records: map[a.id] || 0
    }));
  }

  function defaultSettings() {
    return {
      nickname: '',
      currency: 'CNY',
      notifyEnabled: true,
      baseCurrency: 'CNY',
      insurance: {
        city: '北京',
        base: 12000,
        housingRate: 12,
        specialDeduction: 0,
        customRates: false
      },
      createdAt: new Date().toISOString()
    };
  }

  function lock() {
    state.session = null;
    state.entries = [];
    state.budgets = [];
    state.debts = [];
    state.stocks = [];
    state.payslips = [];
    state.contributions = [];
    state.settings = defaultSettings();
    state.quotes = {};
    vaultRecords = [];
    rowMap = {};
    state.route = 'dashboard';
    emit();
  }

  async function deleteAccount(meta) {
    const target = meta || (state.session && state.session.meta);
    if (!target) throw new Error('账户不存在');

    /*
     * 若删除的是当前账户，必须先把 session 置空再调用 flushVault，
     * 否则 flushVault 会按「当前账户」的 id 做合并，
     * 把刚删掉的记录又写回去。
     * 这里改成：直接把要删的记录从磁盘全量里剔除后整体写回。
     */
    const disk = await VaultAPI.loadVault();
    const all = (disk && Array.isArray(disk.records)) ? disk.records : [];
    const keep = all.filter(r => r.acct !== target.id);

    const res = await VaultAPI.saveVault({ records: keep });
    if (!res || !res.ok) throw new Error((res && res.error) || '删除账户数据失败');

    state.accounts = state.accounts.filter(a => a.id !== target.id);
    await saveAccounts();

    if (state.session && state.session.meta.id === target.id) {
      lock();
    } else {
      vaultRecords = keep.filter(r => state.session && r.acct === state.session.meta.id);
      rowMap = {};
      vaultRecords.forEach((r, i) => { rowMap[r.id] = i; });
      emit();
    }
  }

  async function changePassword(oldPwd, newPwd) {
    if (!state.session) throw new Error('未登录');
    if (String(newPwd || '').length < 6) throw new Error('新密码至少 6 位字符');

    const meta = state.session.meta;
    const oldSalt = VLCrypto.unb64(meta.saltB64);
    const oldKey = await VLCrypto.deriveKey(oldPwd, oldSalt);
    const ok = await VLCrypto.checkVerifier(meta.verifierB64, oldKey);
    if (!ok) throw new Error('原密码不正确');

    const newSalt = VLCrypto.randomBytes(16);
    const newKey = await VLCrypto.deriveKey(newPwd, newSalt);

    // 全库重新加密
    for (const rec of vaultRecords) {
      const plain = await VLCrypto.open(rec.cipher, oldKey);
      rec.cipher = await VLCrypto.seal(plain, newKey);
    }
    await flushVault();

    const newVerifier = await VLCrypto.makeVerifier(newKey);
    const idx = state.accounts.findIndex(a => a.id === meta.id);
    if (idx >= 0) {
      state.accounts[idx].saltB64 = VLCrypto.b64(newSalt);
      state.accounts[idx].verifierB64 = newVerifier;
      await saveAccounts();
    }
    state.session = { meta: state.accounts[idx] || meta, key: newKey };
    return vaultRecords.length;
  }

  /* ================= 排序 ================= */

  function sortAll() {
    state.entries.sort((a, b) => {
      if (a.date === b.date) return (b.createdAt || 0) - (a.createdAt || 0);
      return String(b.date).localeCompare(String(a.date));
    });
    state.budgets.sort((a, b) => (a.scope === 'total' ? 0 : 1) - (b.scope === 'total' ? 0 : 1));
    state.debts.sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)));
    state.stocks.sort((a, b) => String(a.code).localeCompare(String(b.code)));
    if (typeof sortPayroll === 'function') sortPayroll();
  }

  /* ================= 流水 ================= */

  async function saveEntry(entry) {
    const e = Object.assign({}, entry);
    if (!e.id) e.id = UI.uid();
    if (!e.createdAt) e.createdAt = Date.now();

    const existing = state.entries.findIndex(x => x.id === e.id);
    if (existing >= 0) state.entries[existing] = e;
    else state.entries.push(e);
    sortAll();

    await persistRecord(e.id, { kind: 'entry', entry: e });
    emit();
    evaluateBudgets(['close']);
    emit();
    return e;
  }

  async function deleteEntry(id) {
    await dropRecord(id);
    state.entries = state.entries.filter(x => x.id !== id);
    emit();
  }

  async function addEntries(list) {
    let n = 0;
    for (const item of list) {
      const e = Object.assign({ id: UI.uid(), createdAt: Date.now() }, item);
      state.entries.push(e);
      await persistRecord(e.id, { kind: 'entry', entry: e });
      n++;
    }
    sortAll();
    emit();
    evaluateBudgets(['close']);
    emit();
    return n;
  }

  /* ================= 预算 ================= */

  async function saveBudget(budget) {
    const b = Object.assign({}, budget);
    if (!b.id) b.id = UI.uid();
    if (!b.createdAt) b.createdAt = Date.now();
    const i = state.budgets.findIndex(x => x.id === b.id);
    if (i >= 0) state.budgets[i] = b; else state.budgets.push(b);
    sortAll();
    await persistRecord(b.id, { kind: 'budget', budget: b });
    emit();
    evaluateBudgets(['close']);
    emit();
    return b;
  }

  async function deleteBudget(id) {
    await dropRecord(id);
    state.budgets = state.budgets.filter(x => x.id !== id);
    emit();
  }

  /* ================= 债务 ================= */

  async function saveDebt(debt) {
    const d = Object.assign({}, debt);
    if (!d.id) d.id = UI.uid();
    if (!d.createdAt) d.createdAt = Date.now();
    const i = state.debts.findIndex(x => x.id === d.id);
    if (i >= 0) state.debts[i] = d; else state.debts.push(d);
    sortAll();
    await persistRecord(d.id, { kind: 'debt', debt: d });
    emit();
    return d;
  }

  async function deleteDebt(id) {
    await dropRecord(id);
    state.debts = state.debts.filter(x => x.id !== id);
    emit();
  }

  /* ================= 股票 ================= */

  async function saveStock(stock) {
    const s = Object.assign({}, stock);
    if (!s.id) s.id = UI.uid();
    if (!s.trades) s.trades = [];
    if (!s.createdAt) s.createdAt = Date.now();
    const i = state.stocks.findIndex(x => x.id === s.id);
    if (i >= 0) state.stocks[i] = s; else state.stocks.push(s);
    sortAll();
    await persistRecord(s.id, { kind: 'stock', stock: s });
    emit();
    return s;
  }

  async function addTrade(stockId, trade) {
    const s = state.stocks.find(x => x.id === stockId);
    if (!s) throw new Error('未找到该持仓');
    const t = Object.assign({ id: UI.uid(), createdAt: Date.now() }, trade);
    s.trades = (s.trades || []).concat([t]);
    await saveStock(s);
    return t;
  }

  async function removeTrade(stockId, tradeId) {
    const s = state.stocks.find(x => x.id === stockId);
    if (!s) return;
    s.trades = (s.trades || []).filter(t => t.id !== tradeId);
    await saveStock(s);
  }

  async function deleteStock(id) {
    await dropRecord(id);
    state.stocks = state.stocks.filter(x => x.id !== id);
    delete state.quotes[id];
    emit();
  }

  /* ================= 工资条 / 五险一金 ================= */

  /**
   * 工资条去重键：同月份 + 同公司 + 同应发合计。
   * 同一个月发两次（补发、年终奖）时，应发合计一般不同，所以不会误判。
   */
  function payslipKey(p) {
    const q = p || {};
    return [String(q.month || ''), String(q.company || '').trim().toLowerCase(),
            (Number(q.gross) || 0).toFixed(2)].join('|');
  }

  function contributionKey(c) {
    const q = c || {};
    return [String(q.month || ''), String(q.city || '').trim().toLowerCase()].join('|');
  }

  async function savePayslip(payslip, opt) {
    const o = opt || {};
    const p = Object.assign({}, payslip);
    if (!p.id) p.id = UI.uid();
    if (!p.createdAt) p.createdAt = Date.now();
    p.updatedAt = Date.now();
    if (!p.source) p.source = 'manual';
    if (!Array.isArray(p.items)) p.items = [];
    if (!Array.isArray(p.social)) p.social = [];
    if (!Array.isArray(p.adjustments)) p.adjustments = [];

    // 同月重复：默认合并覆盖（先删旧记录再写新记录），避免两份相同的工资条并存
    if (o.merge !== false) {
      const k = payslipKey(p);
      const dup = state.payslips.find(x => x.id !== p.id && payslipKey(x) === k);
      if (dup) {
        p.id = dup.id;
        p.createdAt = dup.createdAt || p.createdAt;
      }
    }

    const i = state.payslips.findIndex(x => x.id === p.id);
    if (i >= 0) state.payslips[i] = p; else state.payslips.push(p);
    sortPayroll();
    await persistRecord(p.id, { kind: 'payslip', payslip: p });
    emit();
    return p;
  }

  async function deletePayslip(id) {
    await dropRecord(id);
    state.payslips = state.payslips.filter(x => x.id !== id);
    // 工资条删掉后，由它派生的五险一金记录没必要留着
    const linked = state.contributions.filter(c => c.payslipId === id);
    for (const c of linked) {
      await dropRecord(c.id);
      state.contributions = state.contributions.filter(x => x.id !== c.id);
    }
    emit();
  }

  async function saveContribution(contribution) {
    const c = Object.assign({}, contribution);
    if (!c.id) c.id = UI.uid();
    if (!c.createdAt) c.createdAt = Date.now();
    c.updatedAt = Date.now();
    if (!c.source) c.source = 'manual';
    if (!Array.isArray(c.rows)) c.rows = [];
    if (!Array.isArray(c.social)) c.social = [];

    if (c.merge !== false) {
      const k = contributionKey(c);
      const dup = state.contributions.find(x => x.id !== c.id && contributionKey(x) === k);
      if (dup) {
        c.id = dup.id;
        c.createdAt = dup.createdAt || c.createdAt;
      }
    }

    const i = state.contributions.findIndex(x => x.id === c.id);
    if (i >= 0) state.contributions[i] = c; else state.contributions.push(c);
    sortPayroll();
    await persistRecord(c.id, { kind: 'contribution', contribution: c });
    emit();
    return c;
  }

  async function deleteContribution(id) {
    await dropRecord(id);
    state.contributions = state.contributions.filter(x => x.id !== id);
    emit();
  }

  function sortPayroll() {
    state.payslips.sort((a, b) => String(b.month).localeCompare(String(a.month)));
    state.contributions.sort((a, b) => String(b.month).localeCompare(String(a.month)));
  }

  /* ---------------- 工资条 / 五险一金 汇总 ---------------- */

  function payrollSummary() {
    const ps = state.payslips || [];
    const cs = state.contributions || [];

    const monthly = ps.slice().sort((a, b) => String(a.month).localeCompare(String(b.month))).map(p => {
      const t = VLPayroll.totals(p);
      const c = cs.find(x => x.month === p.month && x.payslipId === p.id)
        || cs.find(x => x.month === p.month);
      return {
        month: p.month,
        id: p.id,
        gross: t.gross,
        net: t.net,
        tax: t.tax,
        socialPersonal: t.socialPersonal,
        socialCompany: t.socialCompany,
        deductions: t.deductions,
        company: p.company || '',
        city: (c && c.city) || p.city || ''
      };
    });

    const latest = monthly.length ? monthly[monthly.length - 1] : null;
    const last12 = monthly.slice(-12);
    const sum = (arr, k) => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);

    let socialSeries = cs.slice().sort((a, b) => String(a.month).localeCompare(String(b.month)));
    // 没有独立缴纳记录时，退回到工资条里的社保明细
    if (!socialSeries.length && monthly.length) {
      socialSeries = monthly.map(m => ({
        month: m.month, personalTotal: m.socialPersonal, companyTotal: m.socialCompany
      }));
    }
    const last12c = socialSeries.slice(-12);

    return {
      count: ps.length,
      contributionCount: cs.length,
      latest,
      monthly,
      last12,
      months: last12.length,
      avgGross: last12.length ? sum(last12, 'gross') / last12.length : 0,
      avgNet: last12.length ? sum(last12, 'net') / last12.length : 0,
      avgTax: last12.length ? sum(last12, 'tax') / last12.length : 0,
      totalGross: sum(last12, 'gross'),
      totalNet: sum(last12, 'net'),
      totalTax: sum(last12, 'tax'),
      totalSocialPersonal: sum(last12, 'socialPersonal'),
      totalSocialCompany: sum(last12, 'socialCompany'),
      totalPersonal: sum(last12, 'socialPersonal') + sum(last12, 'tax'),
      takeHomeRate: last12.length && sum(last12, 'gross') > 0
        ? sum(last12, 'net') / sum(last12, 'gross') : 0,
      socialSeries,
      socialAvgPersonal: last12c.length ? sum(last12c, 'personalTotal') / last12c.length : 0,
      socialAvgCompany: last12c.length ? sum(last12c, 'companyTotal') / last12c.length : 0,
      socialLast12: last12c
    };
  }

  /** 取某个月的工资条（没有则返回 null） */
  function payslipOf(month) {
    return (state.payslips || []).find(p => p.month === month) || null;
  }

  /* ================= 行情 / 汇率 ================= */

  async function refreshQuotes(silent) {
    const list = state.stocks
      .filter(s => s.code && s.market)
      .map(s => ({ id: s.id, market: s.market, code: s.code }));
    if (!list.length) {
      state.quotes = {};
      state.quotesAt = Date.now();
      emit();
      return;
    }

    state.quotesLoading = true;
    emit();

    try {
      const res = await VaultAPI.fetchQuotes(list);
      if (res && res.ok) {
        const merged = Object.assign({}, state.quotes);
        for (const [id, q] of Object.entries(res.quotes || {})) {
          const s = state.stocks.find(x => x.id === id);
          merged[id] = {
            price: q.price,
            prevClose: q.prevClose,
            currency: q.currency || (s ? VLStocks.marketCurrency(s.market) : 'CNY'),
            name: q.name,
            time: q.time,
            source: q.source
          };
        }
        state.quotes = merged;
        state.quotesAt = res.at || Date.now();
        const failed = (res.failed || []).length;
        if (!silent) {
          if (failed) UI.toast(`已更新 ${list.length - failed} 只，${failed} 只获取失败`, 'err');
          else UI.toast(`已更新 ${list.length} 只最新股价`, 'ok');
        }
      } else if (!silent) {
        UI.toast('行情获取失败，请检查网络', 'err');
      }
    } catch (err) {
      if (!silent) UI.toast('行情获取失败：' + err.message, 'err');
    } finally {
      state.quotesLoading = false;
      emit();
    }
  }

  async function refreshFx(silent) {
    state.fxLoading = true;
    emit();
    try {
      const res = await VaultAPI.fetchFx(false);
      if (res && res.ok) {
        state.fx = { base: res.base || 'CNY', rates: res.rates, updatedAt: res.updatedAt };
        state.fxAt = Date.now();
        if (!silent && !res.cached) UI.toast('汇率已更新', 'ok');
      } else if (!silent) {
        UI.toast('汇率获取失败，使用上次缓存', 'err');
      }
    } catch (err) {
      if (!silent) UI.toast('汇率获取失败：' + err.message, 'err');
    } finally {
      state.fxLoading = false;
      emit();
    }
  }

  function rateToCNY(currency) {
    return VLStocks.rateToCNY(currency, state.fx);
  }

  /* ================= 设置 ================= */

  async function saveSettings() {
    const id = state.session ? state.session.meta.id + ':settings' : 'settings';
    await persistRecord(id, { kind: 'settings', settings: state.settings });
    emit();
  }

  /* ================= 统计派生 ================= */

  function entriesInMonth(monthKeyStr) {
    return state.entries.filter(e => String(e.date).slice(0, 7) === monthKeyStr);
  }

  function sumKind(list, kind) {
    return list.reduce((acc, e) => acc + (e.kind === kind ? Number(e.amount) || 0 : 0), 0);
  }

  function monthStats(monthKeyStr) {
    const list = entriesInMonth(monthKeyStr || state.month);
    const income = sumKind(list, 'income');
    const expense = sumKind(list, 'expense');
    return { list, income, expense, balance: income - expense, count: list.length };
  }

  function last12Months() {
    const out = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const list = entriesInMonth(key);
      out.push({
        key,
        label: (d.getMonth() + 1) + '月',
        income: sumKind(list, 'income'),
        expense: sumKind(list, 'expense')
      });
    }
    return out;
  }

  function groupedByCategory(list, kind) {
    const map = {};
    for (const e of list) {
      if (e.kind !== kind) continue;
      const c = e.category || '未分类';
      map[c] = (map[c] || 0) + (Number(e.amount) || 0);
    }
    return Object.entries(map)
      .map(([category, value]) => ({ category, value }))
      .sort((a, b) => b.value - a.value);
  }

  function budgetStatus(monthKeyStr) {
    const list = entriesInMonth(monthKeyStr || state.month);
    const totalSpent = sumKind(list, 'expense');
    return state.budgets.map(b => {
      const spent = b.scope === 'total'
        ? totalSpent
        : list.filter(e => e.kind === 'expense' && e.category === b.category)
              .reduce((a, e) => a + (Number(e.amount) || 0), 0);
      const progress = b.amount > 0 ? spent / b.amount : 0;
      return {
        budget: b,
        spent,
        progress,
        remaining: b.amount - spent,
        over: progress >= 1,
        warned: progress >= (b.threshold || 0.8) && progress < 1
      };
    });
  }

  /** 资产总览：现金 + 投资 + 应收 - 应付 */
  function assetOverview() {
    const cash = state.entries.reduce(
      (a, e) => a + (e.kind === 'income' ? Number(e.amount) || 0 : -(Number(e.amount) || 0)), 0
    );
    const pf = VLStocks.portfolio(state.stocks, state.quotes, state.fx);

    let receivable = 0, payable = 0;
    for (const d of state.debts) {
      const paid = (d.payments || []).reduce((a, p) => a + (Number(p.amount) || 0), 0);
      const remain = Math.max(0, (Number(d.principal) || 0) - paid);
      if (d.direction === 'receivable') receivable += remain;
      else payable += remain;
    }

    const investCNY = pf.marketValueCNY;
    const netWorth = cash + investCNY + receivable - payable;

    return {
      cash, investCNY, receivable, payable, netWorth,
      portfolio: pf,
      totalAssets: cash + investCNY + receivable
    };
  }

  /* ================= 预算提醒 ================= */

  const firedAlerts = new Set();

  function evaluateBudgets(trigger) {
    const mk = UI.monthKey();
    const list = entriesInMonth(mk);
    const totalSpent = sumKind(list, 'expense');
    const out = [];

    for (const b of state.budgets) {
      if (!(b.amount > 0)) continue;
      const spent = b.scope === 'total'
        ? totalSpent
        : list.filter(e => e.kind === 'expense' && e.category === b.category)
              .reduce((a, e) => a + (Number(e.amount) || 0), 0);
      const ratio = spent / b.amount;
      const label = b.scope === 'total' ? '本月总支出' : `「${b.category}」`;

      if (ratio >= 1) {
        const k = `${mk}|${b.id}|over`;
        if (!firedAlerts.has(k)) {
          firedAlerts.add(k);
          out.push({ level: 'critical', title: '预算超支',
            message: `${label}已达 ${UI.money(b.amount)} 的 ${Math.round(ratio * 100)}%，超出 ${UI.money(spent - b.amount)}` });
        }
      } else if (ratio >= (b.threshold || 0.8)) {
        const k = `${mk}|${b.id}|warn`;
        if (!firedAlerts.has(k)) {
          firedAlerts.add(k);
          out.push({ level: 'warning', title: '预算接近上限',
            message: `${label}已用 ${Math.round(ratio * 100)}%，剩余 ${UI.money(b.amount - spent)}` });
        }
      }
    }

    for (const a of out) UI.toast(a.message, a.level === 'critical' ? 'err' : 'info', 4200);
    return out;
  }

  /* ================= 工资条 → 流水 入账 ================= */

  /**
   * 把一张工资条记成一笔收入流水。
   *   kind=income，category='工资薪金'，金额=实发工资，备注带公司/月份。
   * 用 payslipId 记着来源，重复调用会先删旧的那笔，不会产生两条重复收入。
   */
  async function bookPayslipEntry(payslip) {
    const p = payslip || {};
    const t = VLPayroll.totals(p);
    if (!(t.net > 0)) throw new Error('实发工资为 0，无法入账');

    const old = (state.entries || []).find(e => e.payslipId && e.payslipId === p.id);
    if (old) await deleteEntry(old.id);

    const note = [p.company, VLPayroll.monthLabel(p.month), '工资条'].filter(Boolean).join(' · ');
    const entry = {
      kind: 'income',
      amount: round2Store(t.net),
      category: '工资薪金',
      wallet: '银行卡',
      note: note.slice(0, 60),
      date: VLPayroll.lastDayOfMonth(p.month),
      payslipId: p.id || ''
    };
    return saveEntry(entry);
  }

  function round2Store(v) { return Math.round((Number(v) || 0) * 100) / 100; }

  /** 某张工资条是否已经生成过流水 */
  function payslipBooked(id) {
    return (state.entries || []).some(e => e.payslipId === id);
  }

  /* ================= 初始化 ================= */

  async function boot() {
    await loadAccounts();
    try {
      const info = await VaultAPI.appInfo();
      if (info) state.appInfo = info;
    } catch { /* 忽略 */ }
    state.ready = true;
    emit();

    // 版本检查放在启动之后单独跑：它要联网，不能挡住首屏渲染，
    // 而且它失败也不该影响任何功能。
    checkUpdateSoon();
  }

  /**
   * 静默检查新版本。
   *
   * 默认延迟 1.5 秒再发请求——启动瞬间有窗口创建、解密账本等更重要的活，
   * 检查更新是锦上添花，不该和它们抢。整个过程不弹窗、不报错，
   * 只在成功且确有新版时把结果写进 state，由侧边栏自己长出徽标。
   */
  function checkUpdateSoon(delay) {
    if (!VaultAPI || typeof VaultAPI.checkUpdate !== 'function') return;
    setTimeout(async () => {
      try {
        const res = await VaultAPI.checkUpdate(false);
        if (res && res.ok) {
          state.update = res;
          emit();
        }
      } catch { /* 版本检查失败完全静默 */ }
    }, typeof delay === 'number' ? delay : 1500);
  }

  /** 手动检查（更新面板里的「重新检查」用） */
  async function checkUpdate(force) {
    if (!VaultAPI || typeof VaultAPI.checkUpdate !== 'function') {
      return { ok: false, reason: '当前环境不支持检查更新' };
    }
    state.updateChecking = true;
    emit();
    try {
      const res = await VaultAPI.checkUpdate(!!force);
      state.update = res;
      return res;
    } catch (err) {
      const res = { ok: false, reason: err.message || '检查失败' };
      state.update = res;
      return res;
    } finally {
      state.updateChecking = false;
      emit();
    }
  }

  global.Store = {
    state, subscribe, emit,
    CATEGORIES, CATEGORY_ICON, SENTINELS, isSentinel, parseCategory, composeCategory,
    boot, loadAccounts, checkUpdate, checkUpdateSoon,
    createAccount, login, lock, deleteAccount, changePassword,
    switchAccount, accountStats,
    saveEntry, deleteEntry, addEntries,
    saveBudget, deleteBudget,
    saveDebt, deleteDebt,
    saveStock, deleteStock, addTrade, removeTrade,
    savePayslip, deletePayslip, saveContribution, deleteContribution,
    payrollSummary, payslipOf, bookPayslipEntry, payslipBooked,
    saveSettings,
    refreshQuotes, refreshFx, rateToCNY,
    entriesInMonth, sumKind, monthStats, last12Months, groupedByCategory,
    budgetStatus, assetOverview,
    vaultInfo: () => ({ count: vaultRecords.length, records: vaultRecords })
  };
})(window);
