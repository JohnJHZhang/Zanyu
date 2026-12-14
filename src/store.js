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
    appInfo: { version: '3.1.0', platform: 'darwin' }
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

  async function createAccount(name, password, withDemo) {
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

    if (withDemo) await seedDemo();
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

  async function deleteStock(id) {
    await dropRecord(id);
    state.stocks = state.stocks.filter(x => x.id !== id);
    delete state.quotes[id];
    emit();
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

  /* ================= 示例数据 ================= */

  async function seedDemo() {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const p2 = n => String(n).padStart(2, '0');
    const ds = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

    const out = [];
    const expenseTemplate = [
      ['餐饮', 38, '午餐 · 公司楼下'], ['交通', 12, '地铁通勤'], ['购物', 268, '超市采购'],
      ['居住', 4800, '房租'], ['水电燃气', 186, '水电费'], ['通讯', 59, '话费'],
      ['娱乐', 128, '电影'], ['医疗', 320, '体检'], ['教育', 599, '网课'],
      ['人情往来', 500, '份子钱'], ['旅行', 1280, '周末出游'], ['保险', 260, '商业医疗险']
    ];
    const wallets = CATEGORIES.wallets;

    for (let back = 5; back >= 0; back--) {
      const base = new Date(now.getFullYear(), now.getMonth() - back, 1);
      // 工资
      const payDay = new Date(base.getFullYear(), base.getMonth(), 9);
      if (payDay <= today) {
        out.push({
          kind: 'income', amount: 18600 + Math.floor(Math.random() * 13) * 100,
          category: '工资薪金', wallet: '银行卡', note: '月度薪资', date: ds(payDay)
        });
      }
      // 投资收益
      if (back % 2 === 0) {
        const d = new Date(base.getFullYear(), base.getMonth(), 17);
        if (d <= today) {
          out.push({
            kind: 'income', amount: (8 + Math.floor(Math.random() * 19)) * 100,
            category: '投资收益', wallet: '支付宝', note: '基金分红', date: ds(d)
          });
        }
      }
      // 支出
      expenseTemplate.forEach(([cat, amt, note], i) => {
        const d = new Date(base.getFullYear(), base.getMonth(), Math.min(i * 2 + 2, 26));
        if (d > today) return;
        const wobble = 1 + (Math.random() * 0.4 - 0.18);
        out.push({
          kind: 'expense',
          amount: Math.round(amt * wobble),
          category: cat,
          wallet: wallets[i % wallets.length],
          note: i % 3 === 0 ? '示例数据 · 可删除' : note,
          date: ds(d)
        });
      });
    }

    await addEntries(out);

    await saveBudget({ scope: 'total', category: '', amount: 12000, threshold: 0.8 });
    for (const [cat, amt] of [['餐饮', 1800], ['购物', 2000], ['交通', 600], ['娱乐', 800]]) {
      await saveBudget({ scope: 'category', category: cat, amount: amt, threshold: 0.85 });
    }

    // 示例持仓
    const mk = (code, name, market, sector, trades) => ({
      code, name, market, sector, note: '示例数据 · 可删除',
      trades: trades.map(t => Object.assign({ id: UI.uid(), createdAt: Date.now() }, t))
    });

    await saveStock(mk('600519', '贵州茅台', 'A', '消费', [
      { type: 'buy', date: shiftDate(-120), quantity: 100, price: 1450, fee: 15 },
      { type: 'dividend', date: shiftDate(-30), quantity: 100, price: 24.5, fee: 0 }
    ]));
    await saveStock(mk('00700', '腾讯控股', 'HK', '科技', [
      { type: 'buy', date: shiftDate(-200), quantity: 200, price: 320, fee: 30 },
      { type: 'sell', date: shiftDate(-60), quantity: 100, price: 380, fee: 22 }
    ]));
    await saveStock(mk('AAPL', 'Apple Inc.', 'US', '科技', [
      { type: 'buy', date: shiftDate(-300), quantity: 50, price: 185, fee: 1.5 }
    ]));

    // 示例债务：一笔房贷（负债，等额本息）、一笔信用卡分期（负债）、一笔借出（应收）
    const backDate = (days) => shiftDate(-days);

    /**
     * 按「起始日已过去几期」生成已还款记录，
     * 让示例数据里的「下期到期」「已还期数」「剩余待还」都落在合理状态，
     * 而不是全部停在 0%（否则 420 天前的房贷会显示下期在去年）。
     */
    function paidSoFar(startDate, terms, principal, annualRate, method) {
      const sched = VLDebt.schedule(principal, annualRate, terms, method, startDate);
      const today = new Date();
      const out = [];
      for (const s of sched) {
        if (new Date(s.dueDate) > today) break;
        out.push({
          id: UI.uid(),
          date: s.dueDate,
          amount: s.payment,
          note: `第 ${s.period} 期`,
          period: s.period,
          createdAt: Date.now()
        });
      }
      return out;
    }

    const mortgagePlan = { terms: 240, method: 'equalInstallment', totalRepayment: 0 };
    await saveDebt({
      title: '首套房贷', counterparty: '招商银行', direction: 'liability', kind: '房贷',
      principal: 860000, startDate: backDate(420), annualRate: 4.2,
      note: '示例数据 · 可删除',
      payments: paidSoFar(backDate(420), 240, 860000, 4.2, 'equalInstallment'),
      plan: mortgagePlan
    });

    const cardPlan = { terms: 12, method: 'equalInstallment', totalRepayment: 0 };
    await saveDebt({
      title: '信用卡分期', counterparty: '中信银行', direction: 'liability', kind: '信用卡分期',
      principal: 24000, startDate: backDate(120), annualRate: 13.5,
      note: '示例数据 · 可删除',
      payments: paidSoFar(backDate(120), 12, 24000, 13.5, 'equalInstallment'),
      plan: cardPlan
    });

    await saveDebt({
      title: '借给同学', counterparty: '王同学', direction: 'receivable', kind: '亲友借款',
      principal: 15000, startDate: backDate(96), annualRate: 0,
      note: '示例数据 · 可删除', payments: [],
      plan: { terms: 12, method: 'interestFirst', totalRepayment: 0 }
    });

    function shiftDate(days) {
      const d = new Date();
      d.setDate(d.getDate() + days);
      return ds(d);
    }

    UI.toast('示例数据已载入，可随时删除', 'ok');
    refreshQuotes(true);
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
  }

  global.Store = {
    state, subscribe, emit,
    CATEGORIES, CATEGORY_ICON, SENTINELS, isSentinel, parseCategory, composeCategory,
    boot, loadAccounts,
    createAccount, login, lock, deleteAccount, changePassword,
    switchAccount, accountStats,
    saveEntry, deleteEntry, addEntries,
    saveBudget, deleteBudget,
    saveDebt, deleteDebt,
    saveStock, deleteStock, addTrade, removeTrade,
    saveSettings,
    refreshQuotes, refreshFx, rateToCNY,
    entriesInMonth, sumKind, monthStats, last12Months, groupedByCategory,
    budgetStatus, assetOverview, seedDemo,
    vaultInfo: () => ({ count: vaultRecords.length, records: vaultRecords })
  };
})(window);
