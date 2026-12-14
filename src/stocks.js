/* =========================================================================
 * 攒余 Zanyu · 股票投资引擎
 *
 * 设计要点：
 *   · 持仓用「移动加权平均成本法」逐笔回放交易得出，与券商账单口径一致
 *   · 卖出按当时持仓均价结转成本，差额计入「已实现盈亏」
 *   · 分红/送股单独成类：现金分红计入已实现收益，送股摊薄成本
 *   · 支持多币种：每只股票带 market，折算用 fx 表（以 CNY 为基准）
 *   · 全部纯函数，无副作用，便于单测
 * ========================================================================= */
(function (global) {
  'use strict';

  const MARKETS = [
    { id: 'A',  label: 'A股',  currency: 'CNY', suffix: '沪深北' },
    { id: 'HK', label: '港股', currency: 'HKD', suffix: 'HK' },
    { id: 'US', label: '美股', currency: 'USD', suffix: 'US' },
    { id: 'JP', label: '日股', currency: 'JPY', suffix: 'JP' },
    { id: 'TW', label: '台股', currency: 'TWD', suffix: 'TW' }
  ];

  const MARKET_MAP = {};
  MARKETS.forEach(m => { MARKET_MAP[m.id] = m; });

  const TRADE_TYPES = [
    { id: 'buy',      label: '买入', sign: -1 },
    { id: 'sell',     label: '卖出', sign: 1 },
    { id: 'dividend', label: '分红', sign: 1 },
    { id: 'bonus',    label: '送股', sign: 0 }
  ];

  function marketCurrency(market) {
    return (MARKET_MAP[market] || MARKET_MAP.A).currency;
  }

  function round(v, n = 2) {
    const p = Math.pow(10, n);
    return Math.round(v * p) / p;
  }

  /**
   * 回放某只股票的全部交易
   * @param trades 该股票的成交列表（任意顺序，内部按日期排序）
   * @param quote  最新行情 { price, currency } 可为 null
   * @param rateToCNY  该股票计价货币 → CNY 的汇率（1 单位外币 = ? CNY）
   * @returns 持仓明细
   */
  function replay(trades, quote, rateToCNY) {
    const list = (trades || []).slice().sort((a, b) => {
      if (a.date === b.date) return (a.createdAt || 0) - (b.createdAt || 0);
      return String(a.date).localeCompare(String(b.date));
    });

    let shares = 0;          // 当前持股数
    let costTotal = 0;       // 当前持仓总成本（含费用）
    let realized = 0;        // 已实现盈亏（卖出 + 现金分红）
    let dividendsCash = 0;   // 累计现金分红
    let feesTotal = 0;       // 累计费用
    let buyAmount = 0;       // 累计买入金额（用于成本口径展示）
    let sellAmount = 0;
    let lastTradePrice = 0;  // 最近一次成交价（无行情时兜底展示）
    const lots = [];

    for (const t of list) {
      const qty = Math.abs(Number(t.quantity) || 0);
      const price = Number(t.price) || 0;
      const fee = Number(t.fee) || 0;
      const gross = qty * price;
      if (price > 0) lastTradePrice = price;

      if (t.type === 'buy') {
        if (qty <= 0) continue;
        shares += qty;
        costTotal += gross + fee;
        buyAmount += gross + fee;   // 累计投入含手续费，才是真实资金占用
        feesTotal += fee;
        lots.push({ date: t.date, qty, price, fee });
      } else if (t.type === 'sell') {
        if (qty <= 0 || shares <= 0) continue;
        const sellQty = Math.min(qty, shares);
        // 按移动加权平均结转成本
        const avgCost = shares > 0 ? costTotal / shares : 0;
        const costOut = avgCost * sellQty;
        const net = sellQty * price - fee;

        realized += net - costOut;
        shares -= sellQty;
        costTotal -= costOut;
        sellAmount += sellQty * price;
        feesTotal += fee;
        if (shares <= 1e-9) { shares = 0; costTotal = 0; }
      } else if (t.type === 'dividend') {
        // 现金分红：金额独立记，不改变持股数与成本
        const cash = gross > 0 ? gross : (Number(t.amount) || 0);
        realized += cash - fee;
        dividendsCash += cash;
        feesTotal += fee;
      } else if (t.type === 'bonus') {
        // 送股：股数增加、总成本不变 → 摊薄每股成本
        if (qty > 0) shares += qty;
      }
    }

    const avgCost = shares > 0 ? costTotal / shares : 0;
    // 无实时行情时，用「最近一次成交价」兜底；清仓后仍保留最后成交价供展示
    const fallbackPrice = lastTradePrice || avgCost;
    const price = quote && isFinite(quote.price) ? quote.price : fallbackPrice;
    const marketValue = shares * price;
    const unrealized = marketValue - costTotal;
    const rate = isFinite(rateToCNY) ? rateToCNY : 1;

    const invested = buyAmount;
    const totalPnl = unrealized + realized;

    // 收益率口径：累计收益 ÷ 累计买入金额。
    // 若已清仓（无持仓成本），用卖出额兜底作分母，避免除以 0 得到 ∞
    const denom = invested > 0 ? invested : sellAmount;

    return {
      shares,
      costTotal,
      avgCost,
      price,
      prevClose: quote && isFinite(quote.prevClose) ? quote.prevClose : null,
      marketValue,
      unrealized,
      realized,
      dividendsCash,
      feesTotal,
      totalPnl,
      invested,
      sellAmount,
      // 收益率口径：累计收益 / 累计投入
      returnRate: denom > 0 ? totalPnl / denom : 0,
      unrealizedRate: costTotal > 0 ? unrealized / costTotal : 0,
      // CNY 折算
      rate,
      marketValueCNY: marketValue * rate,
      costCNY: costTotal * rate,
      unrealizedCNY: unrealized * rate,
      realizedCNY: realized * rate,
      totalPnlCNY: totalPnl * rate,
      dayChange: (quote && isFinite(quote.prevClose) && quote.prevClose > 0)
        ? (price - quote.prevClose) * shares : 0,
      dayChangePct: (quote && isFinite(quote.prevClose) && quote.prevClose > 0)
        ? (price - quote.prevClose) / quote.prevClose : 0,
      quote: quote || null
    };
  }

  /** 汇总整个组合（所有股票折算到 CNY） */
  function portfolio(stocks, quotes, fxRates) {
    const rows = [];
    let marketValueCNY = 0, costCNY = 0, realizedCNY = 0, unrealizedCNY = 0;
    let dayChangeCNY = 0, dividendsCNY = 0, feesCNY = 0, investedCNY = 0;

    for (const s of stocks || []) {
      const q = quotes ? quotes[s.id] : null;
      const cur = marketCurrency(s.market);
      const rate = rateToCNY(cur, fxRates);
      const st = replay(s.trades, q, rate);
      rows.push({ stock: s, stats: st, currency: cur });

      marketValueCNY += st.marketValueCNY;
      costCNY += st.costCNY;
      realizedCNY += st.realizedCNY;
      unrealizedCNY += st.unrealizedCNY;
      dayChangeCNY += st.dayChange * rate;
      dividendsCNY += st.dividendsCash * rate;
      feesCNY += st.feesTotal * rate;
      investedCNY += st.invested * rate;
    }

    const totalPnl = realizedCNY + unrealizedCNY;

    return {
      rows,
      marketValueCNY,
      costCNY,
      realizedCNY,
      unrealizedCNY,
      totalPnl,
      dayChangeCNY,
      dividendsCNY,
      feesCNY,
      investedCNY,
      returnRate: investedCNY > 0 ? totalPnl / investedCNY : 0,
      unrealizedRate: costCNY > 0 ? unrealizedCNY / costCNY : 0
    };
  }

  /** 1 单位 currency = ? CNY */
  function rateToCNY(currency, fx) {
    if (!currency || currency === 'CNY') return 1;
    if (!fx || !fx.rates) return 1;
    // fx 表以 CNY 为基准：rates[X] = 1 CNY 可换 X 单位 X
    const r = fx.rates[currency];
    if (!r || !isFinite(r) || r <= 0) return 1;
    return 1 / r;
  }

  /** CNY → 目标货币 */
  function fromCNY(amountCNY, currency, fx) {
    if (!currency || currency === 'CNY') return amountCNY;
    if (!fx || !fx.rates) return amountCNY;
    const r = fx.rates[currency];
    if (!r || !isFinite(r) || r <= 0) return amountCNY;
    return amountCNY * r;
  }

  /** 某只股票按年度聚合已实现盈亏（用于盈亏报表） */
  function realizedByYear(stock) {
    const trades = (stock.trades || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const byYear = {};
    let shares = 0;
    let costTotal = 0;

    for (const t of trades) {
      const y = String(t.date || '').slice(0, 4) || '未知';
      if (!byYear[y]) byYear[y] = { year: y, realized: 0, dividend: 0, buy: 0, sell: 0, fees: 0 };
      const qty = Math.abs(Number(t.quantity) || 0);
      const price = Number(t.price) || 0;
      const fee = Number(t.fee) || 0;
      const gross = qty * price;

      if (t.type === 'buy') {
        shares += qty; costTotal += gross + fee;
        byYear[y].buy += gross; byYear[y].fees += fee;
      } else if (t.type === 'sell' && shares > 0) {
        const sellQty = Math.min(qty, shares);
        const avg = costTotal / shares;
        const pnl = sellQty * price - fee - avg * sellQty;
        byYear[y].realized += pnl;
        byYear[y].sell += sellQty * price;
        byYear[y].fees += fee;
        costTotal -= avg * sellQty;
        shares -= sellQty;
        if (shares <= 1e-9) { shares = 0; costTotal = 0; }
      } else if (t.type === 'dividend') {
        const cash = gross > 0 ? gross : (Number(t.amount) || 0);
        byYear[y].dividend += cash;
        byYear[y].realized += cash - fee;
        byYear[y].fees += fee;
      } else if (t.type === 'bonus') {
        shares += qty;
      }
    }
    return Object.values(byYear).sort((a, b) => a.year.localeCompare(b.year));
  }

  /** 分类（行业/板块）聚合 */
  function bySector(rows) {
    const map = {};
    for (const r of rows) {
      const key = (r.stock.sector || '未分类').trim() || '未分类';
      if (!map[key]) map[key] = { sector: key, value: 0, cost: 0, pnl: 0, count: 0 };
      map[key].value += r.stats.marketValueCNY;
      map[key].cost += r.stats.costCNY;
      map[key].pnl += r.stats.unrealizedCNY;
      map[key].count += 1;
    }
    return Object.values(map).sort((a, b) => b.value - a.value);
  }

  global.VLStocks = {
    MARKETS, MARKET_MAP, TRADE_TYPES,
    marketCurrency, replay, portfolio, rateToCNY, fromCNY, realizedByYear, bySector, round
  };
})(window);
