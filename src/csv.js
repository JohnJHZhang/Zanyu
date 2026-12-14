/* =========================================================================
 * 攒余 Zanyu · CSV 处理
 * 兼容 Excel / WPS / Numbers / 银行 App 导出的常见形态：
 *   · 分隔符自动识别（,  ;  \t  |）
 *   · 引号包裹与转义（""）
 *   · UTF-8 BOM、GBK 已在主进程解码
 *   · 列名智能映射（日期/金额/收支/分类/账户/备注 的多种叫法）
 *   · 金额列里的 ¥ , 空格、"元" 前缀后缀自动清洗
 * ========================================================================= */
(function (global) {
  'use strict';

  const DELIMS = [',', ';', '\t', '|'];

  function sniffDelimiter(sample) {
    let best = ',';
    let bestScore = -1;
    for (const d of DELIMS) {
      const counts = sample.split(/\r?\n/).slice(0, 12)
        .map(l => (l.split(d).length - 1));
      const valid = counts.filter(c => c > 0);
      if (!valid.length) continue;
      // 每行分隔符数量越稳定，越可能是正确分隔符
      const avg = valid.reduce((a, b) => a + b, 0) / valid.length;
      const variance = valid.reduce((a, b) => a + (b - avg) ** 2, 0) / valid.length;
      const score = avg * 10 - variance;
      if (score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  }

  /** 解析 CSV 文本 → 二维数组 */
  function parseRows(text, delimiter) {
    const d = delimiter || sniffDelimiter(String(text || '').slice(0, 4000));
    const src = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === d) {
        row.push(field); field = '';
      } else if (ch === '\n') {
        row.push(field); field = '';
        if (row.some(c => c !== '')) rows.push(row);
        row = [];
      } else if (ch === '\r') {
        // 交由 \n 处理
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length) {
      row.push(field);
      if (row.some(c => c !== '')) rows.push(row);
    }
    return { rows, delimiter: d };
  }

  const HEADER_MAP = {
    date: ['日期', '交易日期', '时间', '交易时间', '记账日期', 'date', 'day', 'time'],
    amount: ['金额', '交易金额', '发生额', '收支金额', '钱', 'amount', 'money', 'sum'],
    kind: ['收支', '类型', '交易类型', '方向', '收/支', '借贷', 'type', 'direction', 'inout'],
    category: ['分类', '类别', '交易分类', '消费类型', '科目', 'category', 'tag'],
    wallet: ['账户', '支付方式', '钱包', '银行卡', 'account', 'wallet', 'pay'],
    note: ['备注', '说明', '摘要', '商品', '交易说明', '描述', 'note', 'memo', 'remark', 'desc'],
    income: ['收入', '收入金额', '贷方发生额', 'income', 'credit'],
    expense: ['支出', '支出金额', '借方发生额', 'expense', 'debit']
  };

  function normalizeHeader(h) {
    return String(h || '').trim().toLowerCase().replace(/\s|_|-|\//g, '');
  }

  /**
   * 识别表头 → 列索引映射
   * 关键：借贷分列（借方发生额/贷方发生额）与通用金额列互斥。
   * 一旦命中借方/贷方，就不能再把它当成 amount，否则会取错列导致金额方向全反。
   */
  function mapHeaders(headerRow) {
    const map = {};
    const normalized = headerRow.map(normalizeHeader);
    const used = new Set();

    const EXCLUSIVE_FIRST = ['income', 'expense'];
    const REST = ['date', 'amount', 'kind', 'category', 'wallet', 'note'];

    // 第一轮：先锁定借贷分列（它们最容易与 amount 冲突）
    for (const key of EXCLUSIVE_FIRST) {
      const aliases = HEADER_MAP[key].map(normalizeHeader);
      for (let i = 0; i < normalized.length; i++) {
        const n = normalized[i];
        if (!n || used.has(i)) continue;
        // 精确匹配优先，避免「发生额」被泛化吃掉
        if (aliases.includes(n)) { map[key] = i; used.add(i); break; }
      }
      if (map[key] === undefined) {
        for (let i = 0; i < normalized.length; i++) {
          const n = normalized[i];
          if (!n || used.has(i)) continue;
          if (aliases.some(a => a.length >= 2 && n.includes(a))) { map[key] = i; used.add(i); break; }
        }
      }
    }

    const hasSplit = map.income !== undefined || map.expense !== undefined;

    // 第二轮：其余列
    for (const key of REST) {
      const aliases = HEADER_MAP[key].map(normalizeHeader);
      for (let i = 0; i < normalized.length; i++) {
        const n = normalized[i];
        if (!n || used.has(i)) continue;

        // 若已识别出借贷分列，通用 amount 不允许再吃同一列
        if (key === 'amount' && hasSplit) {
          const isDebitCol = i === map.expense || i === map.income;
          if (isDebitCol) continue;
        }
        if (aliases.includes(n)) { map[key] = i; used.add(i); break; }
      }
      if (map[key] === undefined) {
        for (let i = 0; i < normalized.length; i++) {
          const n = normalized[i];
          if (!n || used.has(i)) continue;
          if (key === 'amount' && hasSplit && (i === map.expense || i === map.income)) continue;
          if (aliases.some(a => a.length >= 2 && n.includes(a))) { map[key] = i; used.add(i); break; }
        }
      }
    }
    return map;
  }

  function cleanAmount(raw) {
    if (raw === null || raw === undefined) return NaN;
    let s = String(raw).trim();
    if (!s) return NaN;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
    if (/[-−]\s*[¥￥$]?\s*\d/.test(s) || /^[-−]/.test(s)) neg = true;
    s = s.replace(/[¥￥$,\s，]|元|块|rmb|cny/gi, '');
    s = s.replace(/[^0-9.]/g, '');
    if (!s) return NaN;
    const v = parseFloat(s);
    if (!isFinite(v)) return NaN;
    return neg ? -v : v;
  }

  function parseDateLoose(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m = s.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
    if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
    m = s.match(/^(\d{1,2})\s*[-/]\s*(\d{1,2})\s*[-/]\s*(\d{4})/);
    if (m) return `${m[3]}-${pad2(m[1])}-${pad2(m[2])}`;
    m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})/);
    if (m) return `${new Date().getFullYear()}-${pad2(m[1])}-${pad2(m[2])}`;
    const dt = new Date(s.replace(/\//g, '-'));
    if (!isNaN(dt.getTime())) {
      return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    }
    return '';
  }

  function pad2(n) { return String(parseInt(n, 10)).padStart(2, '0'); }

  function normalizeKind(raw, amount) {
    const s = String(raw || '').trim();
    if (/收入|收|贷|income|credit|入账|\+/.test(s)) return 'income';
    if (/支出|支|借|expense|debit|出账|-/.test(s)) return 'expense';
    return amount < 0 ? 'expense' : (String(raw).trim() ? 'income' : 'expense');
  }

  /** 主入口：CSV 文本 → { headers, rows, map, records, warnings } */
  function analyze(text) {
    const { rows, delimiter } = parseRows(text);
    if (!rows.length) return { ok: false, error: '文件里没有可读取的内容' };

    // 前 5 行里找表头：包含已知关键词最多的一行
    let headerIdx = 0;
    let bestHits = -1;
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      const hits = Object.values(mapHeaders(rows[i])).length;
      if (hits > bestHits) { bestHits = hits; headerIdx = i; }
    }
    const headers = rows[headerIdx];
    const map = mapHeaders(headers);
    const body = rows.slice(headerIdx + 1);

    const records = [];
    const warnings = [];

    if (map.amount === undefined && map.income === undefined && map.expense === undefined) {
      warnings.push('未识别到金额列，请手动指定列对应关系');
    }

    body.forEach((cells, idx) => {
      const lineNo = headerIdx + idx + 2;
      if (!cells.length) return;

      const get = (k) => (map[k] !== undefined ? cells[map[k]] : undefined);

      let amount = NaN;
      if (map.amount !== undefined) amount = cleanAmount(get('amount'));
      if (!isFinite(amount) && (map.income !== undefined || map.expense !== undefined)) {
        const inc = cleanAmount(get('income'));
        const exp = cleanAmount(get('expense'));
        if (isFinite(inc) && inc !== 0) amount = Math.abs(inc);
        else if (isFinite(exp) && exp !== 0) amount = -Math.abs(exp);
      }
      if (!isFinite(amount) || amount === 0) {
        warnings.push(`第 ${lineNo} 行金额无法识别，已跳过`);
        return;
      }

      const rawKind = get('kind');
      let kind;
      if (rawKind !== undefined && String(rawKind).trim()) {
        kind = normalizeKind(rawKind, amount);
      } else if (amount < 0) {
        kind = 'expense';
      } else if (map.income !== undefined && map.expense !== undefined) {
        // 借贷分列表：填在贷方就是收入，填在借方就是支出
        const inc = cleanAmount(get('income'));
        kind = (isFinite(inc) && inc !== 0) ? 'income' : 'expense';
      } else if (map.income !== undefined) {
        kind = 'income';
      } else {
        kind = 'expense';
      }

      const date = parseDateLoose(get('date')) || todayStr();
      const abs = Math.abs(amount);

      records.push({
        kind,
        amount: Math.round(abs * 100) / 100,
        category: String(get('category') || '').trim() || (kind === 'income' ? '其他收入' : '其他支出'),
        wallet: String(get('wallet') || '').trim() || (kind === 'income' ? '银行卡' : '微信'),
        note: String(get('note') || '').trim().slice(0, 60),
        date,
        _line: lineNo
      });
    });

    return {
      ok: true,
      delimiter,
      headers,
      map,
      headerRow: headerIdx,
      totalRows: body.length,
      records,
      warnings,
      preview: body.slice(0, 8)
    };
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  /** 导出 CSV：二维数组 → 带 BOM 的文本（Excel 直接识别中文） */
  function stringify(rows) {
    const esc = v => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return '\uFEFF' + rows.map(r => r.map(esc).join(',')).join('\r\n');
  }

  global.VLCsv = { analyze, parseRows, mapHeaders, stringify, cleanAmount, parseDateLoose, sniffDelimiter };
})(window);
