/* =========================================================================
 * 攒余 Zanyu · UI 基础工具
 *   · DOM 构造（h）
 *   · 金额/百分比格式化
 *   · 弹层、确认框、吐司
 *   · 零依赖 SVG 图表（柱状、环形、折线）
 * ========================================================================= */
(function (global) {
  'use strict';

  /* ---------------- DOM ---------------- */

  /**
   * h('div.card', {onclick, style}, child1, child2...)
   * 标签语法支持 .class 与 #id
   */
  function h(spec, props, ...children) {
    const m = String(spec).match(/^([a-zA-Z0-9-]+)?([.#][^\s]*)?$/);
    const tag = (m && m[1]) || 'div';
    const el = document.createElement(tag);

    if (m && m[2]) {
      const parts = m[2].split(/(?=[.#])/).filter(Boolean);
      for (const p of parts) {
        if (p[0] === '.') el.classList.add(p.slice(1));
        else if (p[0] === '#') el.id = p.slice(1);
      }
    }

    if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
      children.unshift(props);
      props = null;
    }

    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class' || k === 'className') el.className += (el.className ? ' ' : '') + v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') {
          el.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === 'dataset' && typeof v === 'object') {
          Object.assign(el.dataset, v);
        } else if (k in el && k !== 'list' && typeof v !== 'string') {
          try { el[k] = v; } catch { el.setAttribute(k, v); }
        } else if (v === true) {
          el.setAttribute(k, '');
        } else {
          el.setAttribute(k, v);
        }
      }
    }

    const append = (c) => {
      if (c === null || c === undefined || c === false) return;
      if (Array.isArray(c)) { c.forEach(append); return; }
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    children.forEach(append);
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
    return el;
  }

  function mount(el, ...children) {
    clear(el);
    children.forEach(c => {
      if (c === null || c === undefined) return;
      if (Array.isArray(c)) c.forEach(x => x && el.appendChild(x));
      else el.appendChild(c);
    });
  }

  /* ---------------- 格式化 ---------------- */

  const CUR_SYMBOL = { CNY: '¥', HKD: 'HK$', USD: '$', JPY: '¥', TWD: 'NT$' };

  function num(v, digits = 2) {
    const n = Number(v);
    if (!isFinite(n)) return '0.00';
    return n.toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function money(v, currency) {
    const sym = currency ? (CUR_SYMBOL[currency] || currency + ' ') : '¥';
    const n = Number(v) || 0;
    return (n < 0 ? '-' : '') + sym + num(Math.abs(n));
  }

  /** 带正负号的金额 */
  function moneySigned(v, currency) {
    const n = Number(v) || 0;
    const sym = currency ? (CUR_SYMBOL[currency] || currency + ' ') : '¥';
    return (n > 0 ? '+' : n < 0 ? '-' : '') + sym + num(Math.abs(n));
  }

  function pct(v, digits = 2) {
    const n = Number(v);
    if (!isFinite(n)) return '0.00%';
    return (n >= 0 ? '' : '-') + Math.abs(n * 100).toFixed(digits) + '%';
  }

  function signedPct(v, digits = 2) {
    const n = Number(v) || 0;
    return (n > 0 ? '+' : n < 0 ? '-' : '') + Math.abs(n * 100).toFixed(digits) + '%';
  }

  function compact(v) {
    const n = Number(v) || 0;
    const a = Math.abs(n);
    if (a >= 1e8) return (n / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return (n / 1e4).toFixed(2) + '万';
    return num(n, 0);
  }

  /** 涨跌配色类名（中国习惯：涨红跌绿） */
  function trendClass(v) {
    const n = Number(v) || 0;
    return n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
  }
  function trendColor(v) {
    const n = Number(v) || 0;
    return n > 0 ? 'var(--up)' : n < 0 ? 'var(--down)' : 'var(--ink-4)';
  }

  const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

  function todayStr() {
    return dateStr(new Date());
  }

  function dateStr(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
  }

  function monthKey(d) {
    const s = dateStr(d || new Date());
    return s.slice(0, 7);
  }

  function monthLabel(key) {
    const [y, m] = String(key).split('-');
    return `${y} 年 ${parseInt(m, 10)} 月`;
  }

  function relDate(dateStrVal) {
    const d = new Date(dateStrVal + 'T00:00:00');
    if (isNaN(d.getTime())) return dateStrVal;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diff = Math.round((today - d) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff === 2) return '前天';
    if (diff > 2 && diff < 7) return `${diff} 天前`;
    return dateStrVal.slice(5).replace('-', ' 月 ') + ' 日';
  }

  function weekday(dateStrVal) {
    const d = new Date(dateStrVal + 'T00:00:00');
    return isNaN(d.getTime()) ? '' : '周' + WEEK[d.getDay()];
  }

  function uid() {
    if (global.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /* ---------------- 吐司 ---------------- */

  let toastStack = null;

  function toast(msg, kind = 'info', ms = 2600) {
    if (!toastStack) {
      toastStack = h('div.toast-stack');
      document.body.appendChild(toastStack);
    }
    const icons = { ok: '✓', err: '✕', info: 'ⓘ' };
    const el = h('div.toast.' + kind,
      h('span', { style: { fontWeight: '700' } }, icons[kind] || 'ⓘ'),
      h('span', msg)
    );
    toastStack.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .22s, transform .22s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      setTimeout(() => el.remove(), 240);
    }, ms);
  }

  /* ---------------- 弹层 ---------------- */

  const modalStack = [];

  /**
   * openModal({ title, body, footer, width, onClose }) → { close, el }
   */
  function openModal(opts) {
    const o = opts || {};
    const mask = h('div.modal-mask');

    const closeBtn = h('button.close', { title: '关闭' }, '✕');
    const modal = h('div.modal' + (o.size ? '.' + o.size : ''),
      h('div.modal-head',
        h('h3', o.title || ''),
        o.headExtra || null,
        closeBtn
      ),
      h('div.modal-body', o.body || null),
      o.footer ? h('div.modal-foot', o.footer) : null
    );

    if (o.width) modal.style.maxWidth = o.width;

    mask.appendChild(modal);

    const close = () => {
      const i = modalStack.indexOf(entry);
      if (i >= 0) modalStack.splice(i, 1);
      mask.remove();
      document.removeEventListener('keydown', escHandler);
      if (o.onClose) o.onClose();
    };

    const escHandler = (e) => {
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === entry) close();
    };

    closeBtn.addEventListener('click', close);
    mask.addEventListener('mousedown', (e) => {
      if (e.target === mask && o.maskClose !== false) close();
    });
    document.addEventListener('keydown', escHandler);

    document.body.appendChild(mask);
    const entry = { close, el: modal, mask };
    modalStack.push(entry);

    // 自动聚焦第一个可输入元素
    requestAnimationFrame(() => {
      const first = modal.querySelector('input:not([type=checkbox]):not([type=radio]), textarea, select');
      if (first) first.focus();
    });
    return entry;
  }

  function confirmBox(opts) {
    return new Promise(resolve => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      const okBtn = h('button.btn.btn-danger', opts.okText || '确认');
      const cancelBtn = h('button.btn.btn-ghost', opts.cancelText || '取消');

      const m = openModal({
        title: opts.title || '请确认',
        width: '420px',
        body: h('div', { style: { fontSize: '12.5px', lineHeight: '1.75', color: 'var(--ink-2)' } },
          opts.message || '',
          opts.detail ? h('div.hint-box', { style: { marginTop: '12px' } }, opts.detail) : null
        ),
        footer: [cancelBtn, okBtn],
        onClose: () => done(false)
      });

      okBtn.addEventListener('click', () => { done(true); m.close(); });
      cancelBtn.addEventListener('click', () => { done(false); m.close(); });
    });
  }

  function promptBox(opts) {
    return new Promise(resolve => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolve(v); } };
      const input = h('input.input', {
        type: opts.type || 'text',
        placeholder: opts.placeholder || '',
        value: opts.value || ''
      });
      const okBtn = h('button.btn.btn-primary', opts.okText || '确定');
      const cancelBtn = h('button.btn.btn-ghost', '取消');

      const m = openModal({
        title: opts.title || '请输入',
        width: '400px',
        body: h('div',
          opts.message ? h('p', { style: { margin: '0 0 10px', fontSize: '12px', color: 'var(--ink-3)' } }, opts.message) : null,
          input
        ),
        footer: [cancelBtn, okBtn],
        onClose: () => done(null)
      });

      const submit = () => { done(input.value.trim()); m.close(); };
      okBtn.addEventListener('click', submit);
      cancelBtn.addEventListener('click', () => { done(null); m.close(); });
      input.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
    });
  }

  /* ---------------- 图表 ---------------- */

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function svg(w, hgt, children) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
    s.setAttribute('width', '100%');
    s.setAttribute('height', hgt);
    s.style.display = 'block';
    s.style.overflow = 'visible';
    (children || []).forEach(c => c && s.appendChild(c));
    return s;
  }

  function rect(x, y, w, hgt, fill, rx) {
    const r = document.createElementNS(SVG_NS, 'rect');
    r.setAttribute('x', x); r.setAttribute('y', y);
    r.setAttribute('width', Math.max(0, w)); r.setAttribute('height', Math.max(0, hgt));
    r.setAttribute('fill', fill);
    if (rx) r.setAttribute('rx', rx);
    return r;
  }

  function text(x, y, str, opts = {}) {
    const t = document.createElementNS(SVG_NS, 'text');
    t.setAttribute('x', x); t.setAttribute('y', y);
    t.setAttribute('fill', opts.fill || 'var(--ink-4)');
    t.setAttribute('font-size', opts.size || 9.5);
    t.setAttribute('text-anchor', opts.anchor || 'middle');
    if (opts.weight) t.setAttribute('font-weight', opts.weight);
    if (opts.mono) t.setAttribute('font-family', 'var(--mono)');
    t.textContent = str;
    return t;
  }

  function line(x1, y1, x2, y2, stroke, w = 1, dash) {
    const l = document.createElementNS(SVG_NS, 'line');
    l.setAttribute('x1', x1); l.setAttribute('y1', y1);
    l.setAttribute('x2', x2); l.setAttribute('y2', y2);
    l.setAttribute('stroke', stroke); l.setAttribute('stroke-width', w);
    if (dash) l.setAttribute('stroke-dasharray', dash);
    return l;
  }

  function path(d, opts = {}) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', opts.fill || 'none');
    if (opts.stroke) {
      p.setAttribute('stroke', opts.stroke);
      p.setAttribute('stroke-width', opts.width || 2);
      p.setAttribute('stroke-linejoin', 'round');
      p.setAttribute('stroke-linecap', 'round');
    }
    if (opts.opacity !== undefined) p.setAttribute('opacity', opts.opacity);
    return p;
  }

  /** 月度收支双柱图 */
  function barChart(data, opts = {}) {
    const W = 660;
    const H = opts.height || 210;
    const padL = 40, padR = 8, padT = 12, padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    if (!data.length) {
      return svg(W, H, [text(W / 2, H / 2, '暂无数据', { size: 11 })]);
    }

    const maxVal = Math.max(1, ...data.map(d => Math.max(d.income || 0, d.expense || 0)));
    const step = niceStep(maxVal, 4);
    const top = step * 4;

    const kids = [];
    // 网格
    for (let i = 0; i <= 4; i++) {
      const y = padT + innerH - (innerH * i / 4);
      kids.push(line(padL, y, W - padR, y, 'var(--line-soft)', 1));
      kids.push(text(padL - 7, y + 3, compactShort(top * i / 4), { anchor: 'end', size: 9 }));
    }

    const slot = innerW / data.length;
    const barW = Math.min(13, slot * 0.3);
    const gap = 3;

    data.forEach((d, i) => {
      const cx = padL + slot * i + slot / 2;
      const xInc = cx - barW - gap / 2;
      const xExp = cx + gap / 2;

      const hInc = innerH * Math.min(1, (d.income || 0) / top);
      const hExp = innerH * Math.min(1, (d.expense || 0) / top);

      if (d.income > 0) {
        kids.push(rect(xInc, padT + innerH - hInc, barW, hInc, 'var(--brand)', 2.5));
      } else {
        kids.push(rect(xInc, padT + innerH - 2, barW, 2, 'var(--line)', 1));
      }
      if (d.expense > 0) {
        kids.push(rect(xExp, padT + innerH - hExp, barW, hExp, '#7cc4f5', 2.5));
      } else {
        kids.push(rect(xExp, padT + innerH - 2, barW, 2, 'var(--line)', 1));
      }
      kids.push(text(cx, H - 9, d.label, { size: 9 }));
    });

    // 图例由外层渲染
    return svg(W, H, kids);
  }

  function niceStep(maxVal, divisions) {
    const raw = maxVal / divisions;
    const mag = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const norm = raw / mag;
    let step;
    if (norm <= 1) step = 1;
    else if (norm <= 2) step = 2;
    else if (norm <= 2.5) step = 2.5;
    else if (norm <= 5) step = 5;
    else step = 10;
    return step * mag;
  }

  function compactShort(v) {
    const n = Number(v) || 0;
    if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(1) + '亿';
    if (Math.abs(n) >= 1e4) return (n / 1e4).toFixed(1) + '万';
    if (Math.abs(n) >= 1000) return (n / 1000).toFixed(1) + 'k';
    return String(Math.round(n));
  }

  /** 环形图：data = [{label, value, color}] */
  function donut(data, opts = {}) {
    const size = opts.size || 148;
    const thickness = opts.thickness || 20;
    const r = (size - thickness) / 2;
    const cx = size / 2, cy = size / 2;
    const total = data.reduce((a, b) => a + (b.value || 0), 0);

    const kids = [];
    kids.push(document.createElementNS(SVG_NS, 'circle'));
    const bg = kids[0];
    bg.setAttribute('cx', cx); bg.setAttribute('cy', cy); bg.setAttribute('r', r);
    bg.setAttribute('fill', 'none');
    bg.setAttribute('stroke', 'var(--line-soft)');
    bg.setAttribute('stroke-width', thickness);

    if (total > 0) {
      const C = 2 * Math.PI * r;
      let offset = 0;
      const CIRC_Y = -90;
      for (const d of data) {
        const frac = (d.value || 0) / total;
        if (frac <= 0) continue;
        const arc = document.createElementNS(SVG_NS, 'circle');
        arc.setAttribute('cx', cx); arc.setAttribute('cy', cy); arc.setAttribute('r', r);
        arc.setAttribute('fill', 'none');
        arc.setAttribute('stroke', d.color || 'var(--brand)');
        arc.setAttribute('stroke-width', thickness);
        arc.setAttribute('stroke-dasharray', `${C * frac} ${C * (1 - frac)}`);
        arc.setAttribute('stroke-dashoffset', -C * offset);
        arc.setAttribute('transform', `rotate(${CIRC_Y} ${cx} ${cy})`);
        arc.setAttribute('stroke-linecap', 'butt');
        kids.push(arc);
        offset += frac;
      }
    }

    if (opts.centerLabel !== false) {
      kids.push(text(cx, cy - 2, opts.centerTitle || '', {
        size: 10, fill: 'var(--ink-4)', anchor: 'middle'
      }));
      kids.push(text(cx, cy + 15, opts.centerValue || '', {
        size: 15, fill: 'var(--ink)', anchor: 'middle', weight: '700'
      }));
    }

    const s = svg(size, size, kids);
    s.setAttribute('width', size + 'px');
    s.setAttribute('height', size + 'px');
    return s;
  }

  /** 迷你折线（KPI 卡片内） */
  function sparkline(values, opts = {}) {
    const W = opts.width || 92;
    const H = opts.height || 26;
    const vals = (values || []).filter(v => isFinite(v));
    if (vals.length < 2) return svg(W, H, []);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const range = max - min || 1;
    const step = W / (vals.length - 1);
    const pts = vals.map((v, i) => [i * step, H - 3 - ((v - min) / range) * (H - 6)]);
    const d = pts.map((p, i) => (i === 0 ? 'M' : 'L') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' ');
    const color = opts.color || 'var(--brand)';
    const kids = [path(d, { stroke: color, width: 1.8 })];

    // 末端小圆点
    const last = pts[pts.length - 1];
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', last[0]); dot.setAttribute('cy', last[1]);
    dot.setAttribute('r', 2.2); dot.setAttribute('fill', color);
    kids.push(dot);

    return svg(W, H, kids);
  }

  /** 进度条 */
  function progressBar(ratio, opts = {}) {
    const pctVal = Math.max(0, Math.min(1, Number(ratio) || 0));
    let color = opts.color || 'var(--brand)';
    if (!opts.color) {
      if (pctVal >= 1) color = 'var(--danger)';
      else if (pctVal >= (opts.warnAt || 0.85)) color = 'var(--warn)';
    }
    return h('div', {
      style: {
        height: (opts.height || 6) + 'px',
        background: 'var(--line-soft)',
        borderRadius: '99px',
        overflow: 'hidden'
      }
    }, h('div', {
      style: {
        width: (pctVal * 100).toFixed(1) + '%',
        height: '100%',
        background: color,
        borderRadius: '99px',
        transition: 'width .3s ease'
      }
    }));
  }

  /* ---------------- 其他 ---------------- */

  function debounce(fn, ms = 220) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  global.UI = {
    h, clear, mount,
    num, money, moneySigned, pct, signedPct, compact, compactShort, niceStep,
    trendClass, trendColor, CUR_SYMBOL,
    todayStr, dateStr, monthKey, monthLabel, relDate, weekday, uid,
    toast, openModal, confirmBox, promptBox,
    barChart, donut, sparkline, progressBar,
    debounce, download
  };
})(window);
