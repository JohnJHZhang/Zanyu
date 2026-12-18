/* =========================================================================
 * 攒余 Zanyu · 工资条 / 五险一金 自动识别引擎
 *
 * 支持三类输入：
 *   1. 工资条文件（CSV / TSV / TXT / HTML）：一张表多个月，或一行一条工资条
 *   2. 五险一金缴纳明细表（CSV / TSV）：按月份汇总的社保公积金台账
 *   3. 任意纯文本工资条：从邮件、图片复制过来的「基本工资 12000 ... 实发 12800」
 *
 * 识别不依赖任何运行时库：工资项词典 + 关键词就近取数 + 表头列映射。
 * 所有函数都是纯函数（只读 VLCsv 的解析器），可在 Node 里直接单测。
 * ========================================================================= */
(function (global) {
  'use strict';

  const round2 = v => Math.round((Number(v) || 0) * 100) / 100;

  /* ---------------- 五险一金六项 ---------------- */
  const SOCIAL_ITEMS = [
    { name: '养老保险', keys: ['养老'] },
    { name: '医疗保险', keys: ['医疗'] },
    { name: '失业保险', keys: ['失业'] },
    { name: '工伤保险', keys: ['工伤'] },
    { name: '生育保险', keys: ['生育'] },
    { name: '住房公积金', keys: ['公积金'] }
  ];

  /* ---------------- 应发 / 扣款 词典 ---------------- */
  const EARN_ALIAS = {
    '底薪': '基本工资', '加班工资': '加班费', '餐补': '餐费补贴',
    '餐费补助': '餐费补贴', '话费补贴': '通讯补贴', '交通补助': '交通补贴',
    '岗位津贴': '岗位津贴', '职务津贴': '岗位津贴', '出差补助': '出差补贴',
    '高温补助': '高温补贴', '全勤': '全勤奖', '工龄补贴': '工龄工资'
  };
  const EARN_WORDS = [
    '基本工资', '底薪', '岗位工资', '职务工资', '绩效工资', '绩效奖金',
    '月度奖金', '季度奖金', '年度奖金', '年终奖', '全勤奖', '全勤',
    '加班费', '加班工资', '交通补贴', '交通补助', '餐费补贴', '餐费补助',
    '餐补', '通讯补贴', '话费补贴', '住房补贴', '高温补贴', '高温补助',
    '出差补贴', '出差补助', '工龄工资', '工龄补贴', '提成', '补发工资',
    '岗位津贴', '职务津贴', '其他补贴', '津贴', '奖金', '补贴'
  ];
  const DEDUCT_WORDS = [
    '事假扣款', '病假扣款', '迟到扣款', '缺勤扣款', '考勤扣款', '其他扣款',
    '水电费', '餐费扣款', '罚款'
  ];
  const TAX_WORDS = ['个人所得税', '个人所得税额', '个人收入所得税', '个税', '所得税'];
  const GROSS_WORDS = ['应发工资', '应发合计', '应发总额', '应发金额', '税前工资', '税前合计', '应发'];
  const NET_WORDS = ['实发工资', '实发合计', '实发金额', '实发总额', '税后工资', '税后合计', '到手工资', '实发', '到手'];
  const DEDUCT_SUM_WORDS = ['扣款合计', '个人扣款合计', '个人扣款总额', '扣款总额', '扣款小计', '扣除合计', '个人扣款'];
  const SOCIAL_SUM_WORDS = ['社保个人合计', '五险一金合计', '五险合计', '社保合计', '五险一金'];
  const COMPANY_SUM_WORDS = ['单位缴纳合计', '单位合计', '公司合计', '单位缴纳', '公司缴纳', '单位承担', '企业承担', '单位部分合计'];

  /* ---------------- 构建关键词表（长词优先） ---------------- */
  const KEYWORDS = (() => {
    const list = [];
    const seen = new Set();
    const put = (kw, spec) => {
      if (!kw || seen.has(kw)) return;
      seen.add(kw);
      list.push(Object.assign({ kw }, spec));
    };

    SOCIAL_ITEMS.forEach(it => {
      it.keys.forEach(k => {
        put(k, { kind: 'social', name: it.name, scope: 'personal' });
        put('个人' + k, { kind: 'social', name: it.name, scope: 'personal' });
        put('单位' + k, { kind: 'social', name: it.name, scope: 'company' });
        put('公司' + k, { kind: 'social', name: it.name, scope: 'company' });
      });
      put(it.name, { kind: 'social', name: it.name, scope: 'personal' });
      put('个人' + it.name, { kind: 'social', name: it.name, scope: 'personal' });
      put('单位' + it.name, { kind: 'social', name: it.name, scope: 'company' });
      put('公司' + it.name, { kind: 'social', name: it.name, scope: 'company' });
    });

    EARN_WORDS.forEach(w => put(w, { kind: 'earn', name: EARN_ALIAS[w] || w }));
    DEDUCT_WORDS.forEach(w => put(w, { kind: 'deduct', name: w }));
    TAX_WORDS.forEach(w => put(w, { kind: 'tax', name: '个人所得税' }));
    GROSS_WORDS.forEach(w => put(w, { kind: 'summary', field: 'gross' }));
    NET_WORDS.forEach(w => put(w, { kind: 'summary', field: 'net' }));
    DEDUCT_SUM_WORDS.forEach(w => put(w, { kind: 'summary', field: 'deductTotal' }));
    SOCIAL_SUM_WORDS.forEach(w => put(w, { kind: 'summary', field: 'socialTotal' }));
    COMPANY_SUM_WORDS.forEach(w => put(w, { kind: 'summary', field: 'companyTotal' }));

    // 长词优先：先匹配「单位养老」再匹配「养老」，避免单位部分被算成个人
    list.sort((a, b) => b.kw.length - a.kw.length);
    const byKw = {};
    list.forEach(x => { byKw[x.kw] = x; });
    return { list, byKw };
  })();

  function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  const MASTER = new RegExp(KEYWORDS.list.map(x => escapeRe(x.kw)).join('|'), 'g');

  /* ---------------- 工具 ---------------- */

  function pad2(n) { return String(n).padStart(2, '0'); }

  function stripHtml(s) {
    let t = String(s || '');
    if (!/<(?:table|tr|td|div|p|br|span|html|body|li)\b/i.test(t)) return t;
    t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
    t = t.replace(/<\s*br\s*\/?>/gi, '\n');
    t = t.replace(/<\/\s*(tr|p|div|h[1-6]|li)\s*>/gi, '\n');
    t = t.replace(/<\/\s*(td|th)\s*>/gi, '\t');
    t = t.replace(/<[^>]+>/g, '');
    t = t.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
         .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
         .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d));
    return t;
  }

  function todayMonth() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }

  function normalizeMonth(v) {
    const s = String(v || '').trim();
    if (!s) return '';
    let m = s.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad2(m[2])}`;
    m = s.match(/^(20\d{2})(\d{2})(?:\d{2})?$/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
    m = s.match(/(20\d{2})\s*年\s*(\d{1,2})/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad2(m[2])}`;
    return '';
  }

  function parseMonthFromText(text) {
    const s = String(text || '');
    let m = s.match(/(?:工资月份|工资所属|所属月份|所属期|发薪月份|计税月份|期间|月份)[^\d\n]{0,6}(20\d{2})\s*[-/.年]\s*(\d{1,2})/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad2(m[2])}`;
    m = s.match(/(20\d{2})\s*年\s*(\d{1,2})\s*月/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad2(m[2])}`;
    m = s.match(/(20\d{2})\s*[-/.]\s*(\d{1,2})/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${pad2(m[2])}`;
    m = s.match(/(20\d{2})(\d{2})(?:\d{2})?/);
    if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
    return '';
  }

  function toNumber(raw) {
    if (raw === null || raw === undefined) return NaN;
    if (typeof raw === 'number') return raw;
    let s = String(raw).trim();
    if (!s) return NaN;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    s = s.replace(/[¥￥$,，\s]/g, '').replace(/元|元整/g, '');
    if (/^[-−]/.test(s)) { neg = true; s = s.replace(/^[-−]/, ''); }
    s = s.replace(/[^0-9.]/g, '');
    if (!s) return NaN;
    const v = parseFloat(s);
    if (!isFinite(v)) return NaN;
    return neg ? -v : v;
  }

  /** 关键词后面紧跟的数值（不跨行：避免两列排版里串到下一项） */
  function amountAfter(text, idx) {
    const slice = text.slice(idx, idx + 26);
    const m = slice.match(/^[^\S\n:：,，]{0,8}[:：,，]?[^\S\n]{0,8}[¥￥]?\s*(?:rmb|cny)?[^\S\n]{0,4}(\(?-?[\d,]+(?:\.\d+)?\)?)/i);
    if (!m) return NaN;
    const v = toNumber(m[1]);
    return isFinite(v) ? Math.abs(v) : NaN;
  }

  /* ---------------- 纯文本工资条 ---------------- */

  function parseText(rawText) {
    const text = stripHtml(String(rawText || '')).replace(/\r\n?/g, '\n').replace(/\u3000/g, ' ');
    if (!text.trim()) return null;

    const warnings = [];
    const socialMap = {};
    const items = [];
    const itemSeen = {};
    const summary = {};
    let tax = 0;

    function socialRow(name) {
      if (!socialMap[name]) socialMap[name] = { name, personal: 0, company: 0, _p: false, _c: false };
      return socialMap[name];
    }

    MASTER.lastIndex = 0;
    let m;
    while ((m = MASTER.exec(text)) !== null) {
      const kw = m[0];
      const spec = KEYWORDS.byKw[kw];
      if (!spec) continue;
      const val = amountAfter(text, m.index + kw.length);
      if (!isFinite(val)) continue;

      if (spec.kind === 'social') {
        const row = socialRow(spec.name);
        if (spec.scope === 'company') {
          if (!row._c) { row.company = round2(val); row._c = true; }
        } else if (!row._p) {
          row.personal = round2(val); row._p = true;
        }
      } else if (spec.kind === 'earn') {
        if (!itemSeen[spec.name]) {
          itemSeen[spec.name] = true;
          items.push({ name: spec.name, amount: round2(val), category: 'earn' });
        } else {
          warnings.push(`「${spec.name}」出现多次，已只取第一次`);
        }
      } else if (spec.kind === 'deduct') {
        if (!itemSeen[spec.name]) {
          itemSeen[spec.name] = true;
          items.push({ name: spec.name, amount: round2(val), category: 'deduct' });
        }
      } else if (spec.kind === 'tax') {
        tax = round2(val);
      } else if (spec.kind === 'summary') {
        if (summary[spec.field] === undefined) summary[spec.field] = round2(val);
      }
    }

    const social = Object.values(socialMap).map(r => ({
      name: r.name, personal: round2(r.personal), company: round2(r.company)
    }));
    const socialPersonal = round2(social.reduce((a, r) => a + r.personal, 0));
    const socialCompany = round2(social.reduce((a, r) => a + r.company, 0));

    if (tax > 0) items.push({ name: '个人所得税', amount: tax, category: 'deduct' });

    const earnSum = round2(items.filter(i => i.category === 'earn').reduce((a, i) => a + i.amount, 0));
    const deductSum = round2(items.filter(i => i.category === 'deduct').reduce((a, i) => a + i.amount, 0));

    const gross = summary.gross !== undefined ? summary.gross : earnSum;
    const socialPersonalSum = round2(social.reduce((a, r) => a + r.personal, 0));
    const socialCompanySum = round2(social.reduce((a, r) => a + r.company, 0));
    // 个人扣款合计：有显式合计就用它，否则 = 五险一金个人部分 + 其他扣款（含个税）
    const deductionsTotal = summary.deductTotal !== undefined
      ? summary.deductTotal
      : round2(socialPersonalSum + deductSum);
    const net = summary.net !== undefined
      ? summary.net
      : Math.max(0, round2(gross - deductionsTotal));

    if (!(gross > 0) && !(net > 0) && !social.length && !items.length) return null;

    // 只有社保明细、没有任何工资项 → 这不是工资条，只作为五险一金缴纳记录
    const isSalary = gross > 0 || net > 0 || items.length > 0;

    /* 公司 / 姓名 / 月份 / 缴费基数 */
    let company = '';
    let cm = text.match(/(?:公司名称|单位名称|公司|单位)[:：]\s*([^\s\n,，;；]{2,30})/);
    if (cm && !/^(个人|单位缴纳|公司缴纳)$/.test(cm[1])) company = cm[1];
    if (!company) {
      cm = text.match(/([\u4e00-\u9fa5A-Za-z0-9（）()]{2,24}(?:有限公司|股份有限公司|有限责任公司|集团|科技|银行|事务所))/);
      if (cm) company = cm[1];
    }
    let employee = '';
    const em = text.match(/(?:姓名|员工姓名|职工姓名|员工)[:：]\s*([^\s\n,，;；]{1,20})/);
    if (em) employee = em[1];

    let base = 0;
    const bm = text.match(/(?:缴费基数|社保基数|工资基数|计薪基数)[^\d\n]{0,6}([\d,]+(?:\.\d+)?)/);
    if (bm) base = round2(toNumber(bm[1]));

    let month = parseMonthFromText(text);
    if (!month) {
      month = todayMonth();
      warnings.push(`未识别到工资月份，已暂按 ${month} 记录，可手动修改`);
    }

    /* 若只有社保合计、没有逐项明细，仍保留一个合计行 */
    let socialRows = social;
    if (!socialRows.length && summary.socialTotal > 0) {
      socialRows = [{ name: '社保合计', personal: summary.socialTotal, company: summary.companyTotal || 0 }];
    } else if (summary.companyTotal > 0 && socialCompany === 0) {
      warnings.push('识别到单位缴纳合计但缺少逐项明细，单位部分未计入明细');
    }

    if (!socialRows.length) warnings.push('未识别到五险一金明细');

    return {
      id: undefined,
      isSalary,
      month,
      company,
      employee,
      base,
      items,
      social: socialRows,
      gross: round2(gross),
      net: round2(net),
      tax: round2(tax),
      deductionsTotal: round2(deductionsTotal),
      socialPersonal: socialPersonalSum,
      socialCompany: socialCompanySum,
      source: 'paste',
      note: '',
      warnings
    };
  }

  /* ---------------- 表格（CSV / TSV / HTML 表格） ---------------- */

  function detectColumns(headerRow) {
    const cells = headerRow.map(h => String(h || '').replace(/\s|_|-|\//g, ''));
    const used = new Set();
    const out = { social: {} };

    const claim = (re, filter) => {
      for (let i = 0; i < cells.length; i++) {
        const h = cells[i];
        if (!h || used.has(i)) continue;
        if (re.test(h) && (!filter || filter(h))) { used.add(i); return i; }
      }
      return -1;
    };

    out.month = claim(/月份|所属期|工资月|发薪月|年月|期间|^month$/i);
    out.gross = claim(/应发|税前|^gross$/i);
    out.net = claim(/实发|税后|到手|^net$/i);
    out.tax = claim(/个税|个人所得税|所得税|^tax$/i);
    out.base = claim(/缴费基数|社保基数|工资基数|基数|^base$/i);
    out.city = claim(/城市|参保地|参保城市|地区|^city$/i);
    out.company = claim(/公司名称|单位名称|^公司$|^单位$/);
    out.employee = claim(/姓名|员工|职工|^name$/);

    /* 五险一金逐项列：个人 / 单位由表头前缀区分 */
    for (let i = 0; i < cells.length; i++) {
      const h = cells[i];
      if (!h || used.has(i)) continue;
      for (const it of SOCIAL_ITEMS) {
        const hit = it.keys.some(k => h.includes(k)) || h.includes(it.name);
        if (!hit) continue;
        const isCompany = /单位|公司|企业|雇主/.test(h);
        if (!out.social[it.name]) out.social[it.name] = { personal: -1, company: -1 };
        if (isCompany) {
          if (out.social[it.name].company < 0) out.social[it.name].company = i;
        } else if (out.social[it.name].personal < 0) {
          out.social[it.name].personal = i;
        }
        used.add(i);
        break;
      }
    }
    return out;
  }

  function socialRowsFromRow(cells, socialCols) {
    const rows = [];
    Object.keys(socialCols).forEach(name => {
      const c = socialCols[name];
      const personal = c.personal >= 0 ? Math.max(0, toNumber(cells[c.personal]) || 0) : 0;
      const company = c.company >= 0 ? Math.max(0, toNumber(cells[c.company]) || 0) : 0;
      if (personal || company || c.personal >= 0 || c.company >= 0) {
        rows.push({ name, personal: round2(personal), company: round2(company) });
      }
    });
    return rows;
  }

  function tryTable(text) {
    if (!global.VLCsv) return null;
    let parsed;
    try { parsed = global.VLCsv.parseRows(text); } catch { return null; }
    const rows = (parsed && parsed.rows) || [];
    if (rows.length < 2) return null;
    if (!rows.some(r => r.length >= 2)) return null;

    let best = null;
    for (let i = 0; i < Math.min(5, rows.length - 1); i++) {
      const cols = detectColumns(rows[i]);
      if (cols.month < 0) continue;
      const score = 1 + (cols.gross >= 0 ? 2 : 0) + (cols.net >= 0 ? 2 : 0) +
                    (cols.tax >= 0 ? 1 : 0) + Object.keys(cols.social).length;
      if (!best || score > best.score) best = { i, cols, score };
    }
    if (!best || best.score < 3) return null;

    const cols = best.cols;
    const isPayslip = cols.gross >= 0 || cols.net >= 0;
    const warnings = [];
    const payslips = [];
    const contributions = [];
    const cellNum = (cells, idx) => (idx >= 0 ? toNumber(cells[idx]) : NaN);

    for (let r = best.i + 1; r < rows.length; r++) {
      const cells = rows[r];
      if (!cells || !cells.some(c => String(c || '').trim())) continue;
      const month = normalizeMonth(cells[cols.month]) || parseMonthFromText(cells[cols.month]);
      if (!month) {
        warnings.push(`第 ${r + 1} 行未识别到月份，已跳过`);
        continue;
      }
      const social = socialRowsFromRow(cells, cols.social);
      const base = Math.max(0, cellNum(cells, cols.base) || 0);
      const city = cols.city >= 0 ? String(cells[cols.city] || '').trim() : '';
      const company = cols.company >= 0 ? String(cells[cols.company] || '').trim() : '';
      const employee = cols.employee >= 0 ? String(cells[cols.employee] || '').trim() : '';

      if (isPayslip) {
        const gross = Math.max(0, cellNum(cells, cols.gross) || 0);
        const net = Math.max(0, cellNum(cells, cols.net) || 0);
        const tax = Math.max(0, cellNum(cells, cols.tax) || 0);
        if (!gross && !net && !social.length) {
          warnings.push(`第 ${r + 1} 行没有任何金额，已跳过`);
          continue;
        }
        const items = tax > 0 ? [{ name: '个人所得税', amount: round2(tax), category: 'deduct' }] : [];
        const socialPersonal = round2(social.reduce((a, x) => a + x.personal, 0));
        const socialCompany = round2(social.reduce((a, x) => a + x.company, 0));
        payslips.push({
          month, company, employee, base, city,
          items, social,
          gross: round2(gross || (net + socialPersonal + tax)),
          net: round2(net || Math.max(0, gross - socialPersonal - tax)),
          tax: round2(tax),
          deductionsTotal: round2(socialPersonal + tax),
          socialPersonal, socialCompany,
          source: 'file', note: '',
          warnings: []
        });
      } else {
        const personalTotal = round2(social.reduce((a, x) => a + x.personal, 0));
        const companyTotal = round2(social.reduce((a, x) => a + x.company, 0));
        if (!social.length && !base) {
          warnings.push(`第 ${r + 1} 行没有任何社保或基数数据，已跳过`);
          continue;
        }
        contributions.push({
          month, city, base,
          rows: social,
          personalTotal, companyTotal,
          source: 'file', note: '',
          warnings: []
        });
      }
    }

    if (!payslips.length && !contributions.length) return null;
    return {
      ok: true,
      mode: isPayslip ? 'table-payslips' : 'table-contributions',
      headers: rows[best.i],
      delimiter: parsed.delimiter,
      payslips,
      contributions,
      warnings
    };
  }

  /* ---------------- 对外主入口 ---------------- */

  /**
   * 自动识别任意文本 → { ok, mode, payslips, contributions, warnings }
   * 先按表格试（CSV/TSV/HTML 表格），不行再按标签-数值逐项扫描。
   */
  function parse(rawText) {
    const text = stripHtml(String(rawText || '')).replace(/\r\n?/g, '\n');
    if (!text.trim()) {
      return { ok: false, error: '内容为空', payslips: [], contributions: [], warnings: [] };
    }

    const table = tryTable(text);
    if (table) {
      if (table.mode === 'table-payslips') {
        table.payslips.forEach(p => { table.contributions.push(toContribution(p)); });
      }
      return table;
    }

    const one = parseText(text);
    if (!one) {
      return {
        ok: false,
        error: '未能识别出工资数据',
        payslips: [],
        contributions: [],
        warnings: ['请确认内容包含「应发合计 / 实发工资 / 养老保险 / 住房公积金」等常见工资项']
      };
    }
    const warns = one.warnings.slice();
    delete one.warnings;

    if (!one.isSalary) {
      // 只有社保明细：不造一张空的工资条
      return {
        ok: true,
        mode: 'text-contribution',
        payslips: [],
        contributions: [toContribution(one)],
        warnings: warns.concat(['只识别到五险一金明细，已作为缴纳记录保存'])
      };
    }

    const out = {
      ok: true,
      mode: 'text',
      payslips: [one],
      contributions: [],
      warnings: warns
    };
    if (one.social.length) out.contributions.push(toContribution(one));
    return out;
  }

  /** 工资条 → 五险一金缴纳记录 */
  function toContribution(p) {
    const rows = (p.social || []).map(r => ({
      name: r.name,
      personal: round2(r.personal),
      company: round2(r.company)
    })).filter(r => r.personal || r.company);
    return {
      month: p.month,
      city: p.city || '',
      base: round2(p.base || 0),
      rows,
      personalTotal: round2(rows.reduce((a, r) => a + r.personal, 0)),
      companyTotal: round2(rows.reduce((a, r) => a + r.company, 0)),
      source: 'payslip',
      payslipId: p.id || '',
      note: '来自工资条',
      warnings: []
    };
  }

  /** 汇总工资条各项（容错：字段缺失时按明细重算） */
  function totals(p) {
    const q = p || {};
    const items = Array.isArray(q.items) ? q.items : [];
    const earn = round2(items.filter(i => i.category === 'earn').reduce((a, i) => a + (Number(i.amount) || 0), 0));
    const gross = Number(q.gross) > 0 ? round2(q.gross) : earn;
    const social = Array.isArray(q.social) ? q.social : [];
    const socialPersonal = round2(social.reduce((a, r) => a + (Number(r.personal) || 0), 0));
    const socialCompany = round2(social.reduce((a, r) => a + (Number(r.company) || 0), 0));
    const tax = round2(q.tax || 0);
    const otherDeduct = round2(items
      .filter(i => i.category === 'deduct' && i.name !== '个人所得税')
      .reduce((a, i) => a + (Number(i.amount) || 0), 0));
    // 个人扣款合计：优先用记录下来的，缺失时按「社保个人 + 个税 + 其他扣款」估算
    const deductions = Number(q.deductionsTotal) > 0
      ? round2(q.deductionsTotal)
      : round2(socialPersonal + tax + otherDeduct);
    const net = Number(q.net) > 0 ? round2(q.net) : round2(Math.max(0, gross - deductions));
    return {
      gross, net, tax, socialPersonal, socialCompany,
      socialTotal: round2(socialPersonal + socialCompany),
      deductions,
      otherDeduct,
      takeHomeRate: gross > 0 ? net / gross : 0,
      burdenRate: gross > 0 ? (gross - net) / gross : 0
    };
  }

  /** month 的最后一天（作为默认发放/入账日） */
  function lastDayOfMonth(month) {
    const m = normalizeMonth(month) || todayMonth();
    const [y, mo] = m.split('-').map(Number);
    const d = new Date(y, mo, 0);
    return `${y}-${pad2(mo)}-${pad2(d.getDate())}`;
  }

  function monthLabel(month) {
    const m = normalizeMonth(month);
    if (!m) return '';
    const [y, mo] = m.split('-');
    return `${y} 年 ${Number(mo)} 月`;
  }

  global.VLPayroll = {
    SOCIAL_ITEMS,
    parse, parseText, tryTable, parseMonthFromText, normalizeMonth,
    toContribution, totals, lastDayOfMonth, monthLabel,
    stripHtml, toNumber, round2
  };
})(typeof window !== 'undefined' ? window : globalThis);
