/* =========================================================================
 * 攒余 Zanyu · 智能粘贴解析
 *
 * 把随手粘贴的一段文字拆成结构化账单。支持：
 *   "午餐 38" / "打车 25.5 微信" / "2026-12-09 超市 268 支付宝"
 *   "12月9日 咖啡 -32" / "工资 +18600 银行卡"
 *   多行一次粘贴 → 多笔
 *   "肯德基 45.8 元 支付宝 昨天" 等混合顺序
 * ========================================================================= */
(function (global) {
  'use strict';

  const EXPENSE_HINT = {
    '餐饮': ['早餐', '午餐', '晚餐', '夜宵', '咖啡', '奶茶', '外卖', '食堂', '火锅', '烧烤',
             '肯德基', '麦当劳', '星巴克', '瑞幸', '喜茶', '蜜雪', '面包', '水果', '零食', '买菜'],
    '交通': ['地铁', '公交', '打车', '滴滴', '出租', '高铁', '火车', '机票', '加油', '停车', '过路',
             '共享单车', '骑车', '通勤', '油费'],
    '购物': ['购物', '超市', '衣服', '鞋子', '裤子', '化妆品', '护肤品', '京东', '淘宝',
             '拼多多', '天猫', '商场', '日用'],
    '居住': ['房租', '物业', '租金', '房贷', '中介费'],
    '水电燃气': ['水费', '电费', '燃气', '暖气', '物业水电'],
    '通讯': ['话费', '流量', '宽带', '手机费', '充值话费'],
    '娱乐': ['电影', '游戏', 'KTV', '演出', '门票', '健身', '会员', '视频会员', '音乐会'],
    '医疗': ['医院', '挂号', '买药', '药', '体检', '看病', '牙科', '门诊'],
    '教育': ['学费', '书', '课程', '培训', '考试', '报名费', '网课'],
    '人情往来': ['红包', '礼金', '份子', '送礼', '随礼', '请客'],
    '旅行': ['机票', '酒店', '住宿', '旅游', '景区', '民宿', '签证'],
    '保险': ['保险', '保费', '车险', '重疾'],
    '宠物': ['猫粮', '狗粮', '宠物', '铲屎', '疫苗'],
    '数码': ['手机', '电脑', '耳机', '显示器', '键盘', '鼠标', '充电器', '相机']
  };

  const INCOME_HINT = {
    '工资薪金': ['工资', '薪水', '薪资', '月薪', '发工资', '到手'],
    '奖金绩效': ['奖金', '绩效', '提成', '年终奖', '季度奖'],
    '副业收入': ['副业', '兼职', '外包', '稿费', '接单'],
    '投资收益': ['分红', '股息', '基金', '股票收益', '利息收入', '理财收益'],
    '报销': ['报销', '差旅报销'],
    '红包礼金': ['收红包', '礼金', '压岁钱', '收到红包'],
    '退款': ['退款', '退货', '返现'],
    '利息': ['利息', '存款利息', '余额宝']
  };

  const WALLET_HINT = {
    '微信': ['微信', 'wx', 'wechat', '零钱'],
    '支付宝': ['支付宝', 'alipay', '花呗', '余额宝'],
    '银行卡': ['银行卡', '储蓄卡', '借记卡', '银行', '转账'],
    '信用卡': ['信用卡', '贷记卡', '白条', '分期'],
    '现金': ['现金', '现金支付']
  };

  const CN_NUM = { '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7,
                   '八': 8, '九': 9, '十': 10, '十一': 11, '十二': 12 };

  function matchCategory(text) {
    let best = null;
    for (const [cat, words] of Object.entries(EXPENSE_HINT)) {
      for (const w of words) {
        if (text.includes(w)) {
          if (!best || w.length > best.word.length) best = { category: cat, word: w, kind: 'expense' };
        }
      }
    }
    for (const [cat, words] of Object.entries(INCOME_HINT)) {
      for (const w of words) {
        if (text.includes(w)) {
          // 收入词命中且更长时优先（如「工资」比「餐」更具体）
          if (!best || w.length > best.word.length) best = { category: cat, word: w, kind: 'income' };
        }
      }
    }
    return best;
  }

  function matchWallet(text) {
    for (const [w, words] of Object.entries(WALLET_HINT)) {
      if (words.some(x => text.toLowerCase().includes(x.toLowerCase()))) return w;
    }
    return null;
  }

  /** 解析日期：2026-12-09 / 2026/12/9 / 12月9日 / 12-09 / 昨天 / 今天 / 前天 */
  function parseDate(text, base) {
    const now = base ? new Date(base) : new Date();
    let y = now.getFullYear();
    let m = now.getMonth() + 1;
    let d = now.getDate();

    if (/今天/.test(text)) return fmt(new Date(y, m - 1, d));
    if (/前天/.test(text)) { const t = new Date(y, m - 1, d - 2); return fmt(t); }
    if (/昨天|昨日/.test(text)) { const t = new Date(y, m - 1, d - 1); return fmt(t); }

    let mm = text.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
    if (mm) return fmt(new Date(+mm[1], +mm[2] - 1, +mm[3]));

    mm = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
    if (mm) return fmt(new Date(y, +mm[1] - 1, +mm[2]));

    mm = text.match(/(?:^|\s)(\d{1,2})\s*[-/]\s*(\d{1,2})(?:\s|$)/);
    if (mm) {
      const mo = +mm[1], da = +mm[2];
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) return fmt(new Date(y, mo - 1, da));
    }
    return fmt(new Date(y, m - 1, d));
  }

  function fmt(dt) {
    const p = n => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  }

  /** 提取金额：优先带货币符号/单位，其次取最大的纯数字，排除日期片段 */
  function parseAmount(text) {
    let work = text;
    // 先抹掉日期，避免把 "12月9日" 的 12 当金额
    work = work.replace(/\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, ' ')
               .replace(/\d{1,2}\s*月\s*\d{1,2}\s*日?/g, ' ')
               .replace(/(?:^|\s)\d{1,2}[-/]\d{1,2}(?:\s|$)/g, ' ');

    let sign = 0;
    if (/[-−]\s*[¥￥$]?\s*\d/.test(work)) sign = -1;
    if (/[+＋]\s*[¥￥$]?\s*\d/.test(work)) sign = 1;

    const cands = [];
    const re = /([¥￥$]\s*)?(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s*(元|块|块钱|rmb|cny)?/gi;
    let m;
    while ((m = re.exec(work)) !== null) {
      const hasSymbol = !!m[1];
      const hasUnit = !!m[3];
      const raw = m[2].replace(/,/g, '');
      const val = parseFloat(raw);
      if (!isFinite(val) || val <= 0) continue;
      // 纯数字无符号无单位时，长度 ≤ 2 且无小数，可能是数量/期数，降权
      let weight = 0;
      if (hasSymbol) weight += 100;
      if (hasUnit) weight += 60;
      if (/\.\d{1,2}$/.test(raw)) weight += 40;   // 有小数更像金额
      if (raw.length >= 3) weight += 20;
      if (/^\d{1,2}$/.test(raw)) weight -= 50;    // "38" 仍可用但不优先
      cands.push({ val, weight, index: m.index });
    }
    if (!cands.length) return { amount: 0, sign };

    cands.sort((a, b) => b.weight - a.weight || b.val - a.val);
    const chosen = cands[0];

    // 金额出现位置之后的文字是备注，之前的也可能是备注
    const before = work.slice(0, chosen.index).trim();
    const after = work.slice(chosen.index).replace(re, '').trim();
    return { amount: chosen.val, sign, before, after };
  }

  /** 清理备注：去掉分类词、钱包词、标点噪声 */
  function cleanNote(text) {
    let t = text || '';
    t = t.replace(/[，,。;；、|]/g, ' ').replace(/\s+/g, ' ').trim();
    t = t.replace(/^(支付|付款|消费|花了|买了|收到|收入|支出)[:：\s]*/, '');
    // 去掉残留的正负号与孤立符号
    t = t.replace(/(^|\s)[+\-−＋](?=\s|$)/g, ' ');
    t = t.replace(/^[+\-−＋·:：\s]+|[+\-−＋·:：\s]+$/g, '');
    t = t.replace(/\s{2,}/g, ' ').trim();
    return t.slice(0, 40);
  }

  /** 解析单行 → 一笔账（无法识别金额时返回 null） */
  function parseLine(line, baseDate) {
    const raw = String(line || '').trim();
    if (!raw) return null;
    if (raw.length > 200) return null;

    const date = parseDate(raw, baseDate);
    const { amount, sign, before, after } = parseAmount(raw);
    if (!amount || amount <= 0) return null;

    const catHit = matchCategory(raw);
    const wallet = matchWallet(raw);

    let kind = sign < 0 ? 'expense' : (sign > 0 ? 'income' : (catHit ? catHit.kind : 'expense'));
    if (catHit && sign === 0) kind = catHit.kind;

    const category = catHit ? catHit.category : (kind === 'income' ? '其他收入' : '其他支出');

    // 备注：去掉已识别的词，保留剩余描述
    let noteSrc = (before + ' ' + after).trim();
    if (catHit) noteSrc = noteSrc.replace(catHit.word, ' ');
    if (wallet) {
      const ws = WALLET_HINT[wallet] || [];
      ws.forEach(w => { noteSrc = noteSrc.replace(new RegExp(w, 'gi'), ' '); });
    }
    noteSrc = noteSrc.replace(/[¥￥$]|元|块|块钱|rmb|cny/gi, ' ');
    noteSrc = noteSrc.replace(/今天|昨天|昨日|前天/g, ' ');
    noteSrc = noteSrc.replace(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' ');
    noteSrc = noteSrc.replace(/\d{1,2}\s*月\s*\d{1,2}\s*日?/g, ' ');

    return {
      kind,
      amount: Math.round(amount * 100) / 100,
      category,
      wallet: wallet || (kind === 'income' ? '银行卡' : '微信'),
      note: cleanNote(noteSrc),
      date
    };
  }

  /**
   * 解析整段粘贴文本 → { items, skipped }
   * 支持一行多笔（用 / 或 , 分隔的金额），也支持一行一笔
   */
  function parse(text, baseDate) {
    const src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = src.split('\n').map(s => s.trim()).filter(Boolean);
    const items = [];
    const skipped = [];

    for (const line of lines) {
      // 一行里出现多个"数字+元/块"时拆成多笔
      const multi = line.split(/[；;]/).map(s => s.trim()).filter(Boolean);
      const targets = multi.length > 1 ? multi : [line];
      for (const seg of targets) {
        const one = parseLine(seg, baseDate);
        if (one) items.push(one);
        else skipped.push(seg);
      }
    }
    return { items, skipped };
  }

  global.VLParse = { parse, parseLine, parseDate, parseAmount, matchCategory, matchWallet };
})(window);
