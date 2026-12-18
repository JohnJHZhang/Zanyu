/* =========================================================================
 * 工资条与五险一金缴纳：手动录入 + 文件导入 + 自动识别
 *
 * 一条工资条 = 一个月一张，记：
 *   应发（固定/浮动收入项）、五险一金个人与单位部分、个税、实发
 * 五险一金缴纳记录有两种来源：
 *   1. 由工资条自动派生（保持每月同步，改工资条会重建）
 *   2. 单独录入 / 导入（例如只有「社保缴费明细」没有工资条时）
 *
 * 所有数据都走 Store.savePayslip / Store.saveContribution，
 * 与流水一样加密成一条独立记录存进 vault.json。
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h, money } = UI;

  const SOCIAL_ITEMS = (global.VLPayroll && global.VLPayroll.SOCIAL_ITEMS) || [
    { name: '养老保险' }, { name: '医疗保险' }, { name: '失业保险' },
    { name: '工伤保险' }, { name: '生育保险' }, { name: '住房公积金' }
  ];
  const EARN_PRESET = ['基本工资', '绩效奖金', '加班费', '交通补贴', '餐费补贴', '通讯补贴', '其他补贴', '年终奖'];
  const DEDUCT_PRESET = ['事假扣款', '迟到扣款', '其他扣款'];

  let tab = 'payslip';
  let importState = null;   // { name, text, analysis, selected }

  const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
  function numOf(v) {
    const n = parseFloat(String(v === null || v === undefined ? '' : v).replace(/[^\d.-]/g, ''));
    return isFinite(n) ? n : 0;
  }

  /* ==================== 页面 ==================== */

  function render() {
    const st = Store.state;
    const sum = Store.payrollSummary();

    const wrap = h('div.col', { style: { gap: '14px' } });

    wrap.appendChild(kpiRow(sum));
    wrap.appendChild(TabBar());
    wrap.appendChild(tab === 'payslip' ? payslipTab(sum) : contribTab(sum));

    return wrap;
  }

  function TabBar() {
    return h('div.row-between',
      h('div.seg',
        h('button' + (tab === 'payslip' ? '.on' : ''), {
          onclick: () => { tab = 'payslip'; Store.emit(); }
        }, `工资条 ${Store.state.payslips.length}`),
        h('button' + (tab === 'contrib' ? '.on' : ''), {
          onclick: () => { tab = 'contrib'; Store.emit(); }
        }, `五险一金缴纳 ${Store.state.contributions.length}`)
      ),
      h('span.tiny.muted',
        tab === 'payslip' ? '每月一张，自动汇总到概览' : '按月份记录缴费基数与六项明细')
    );
  }

  function kpiRow(sum) {
    const latest = sum.latest;
    return h('div.grid.grid-4',
      kpi('最近一次实发', latest ? money(latest.net) : '—', 'var(--ok)',
        latest ? (global.VLPayroll.monthLabel(latest.month) + (latest.company ? ' · ' + latest.company : '')) : '还没有工资条'),
      kpi('最近一次应发', latest ? money(latest.gross) : '—', 'var(--ink)',
        latest ? `个人扣款 ${money(latest.deductions)}` : '录入后自动计算'),
      kpi('近 ' + sum.months + ' 个月平均实发', sum.months ? money(sum.avgNet) : '—', 'var(--brand)',
        sum.months ? `到手率 ${(sum.takeHomeRate * 100).toFixed(1)}%` : '至少录入 1 张后开始统计'),
      kpi('五险一金月均（个人）', sum.socialSeries.length ? money(sum.socialAvgPersonal) : '—', 'var(--warn)',
        sum.socialSeries.length ? `单位部分 ${money(sum.socialAvgCompany)}` : '暂无缴纳记录')
    );
  }

  function kpi(label, value, color, sub) {
    return h('div.kpi',
      h('div.kpi-label', label),
      h('div.kpi-value.sm', { style: { color } }, value),
      sub ? h('div.kpi-foot', h('span', sub)) : null
    );
  }

  /* ==================== 工资条 ==================== */

  function payslipTab(sum) {
    const st = Store.state;
    const ps = st.payslips || [];
    const wrap = h('div.col', { style: { gap: '14px' } });

    /* 导入 / 录入入口 */
    wrap.appendChild(payslipImportCard());

    if (!ps.length) {
      if (importState) return wrap;
      wrap.appendChild(h('div.card', h('div.empty',
        h('div.big', '✦'),
        h('p', '还没有工资条。可以点上面「录入工资条」手动填写，也可以选一个 CSV / 文本工资条文件，系统会自动识别应发、五险一金、个税和实发。'),
        h('button.btn.btn-primary.btn-sm.mt-8', { onclick: () => editPayslip(null) }, '录入第一张工资条')
      )));
      return wrap;
    }

    /* 汇总卡 */
    if (sum.monthly.length) wrap.appendChild(payrollSummaryCard(sum));

    /* 列表 */
    const list = h('div.col', { style: { gap: '10px' } });
    for (const p of ps) list.appendChild(payslipRow(p));
    wrap.appendChild(list);

    return wrap;
  }

  function payslipImportCard() {
    const body = h('div', { style: { padding: '15px 18px' } });

    const pickBtn = h('button.btn.btn-primary.btn-sm', {
      onclick: () => pickFile()
    }, importState ? '重新选择' : '选择文件导入');

    body.appendChild(h('div', {
      style: { display: 'flex', alignItems: 'flex-start', gap: '13px', flexWrap: 'wrap' }
    },
      h('div', {
        style: {
          width: '38px', height: '38px', borderRadius: '11px', flexShrink: 0,
          background: 'var(--brand-soft)', display: 'flex', alignItems: 'center',
          justifyContent: 'center', fontSize: '17px', color: 'var(--brand)'
        }
      }, '⇥'),
      h('div', { style: { flex: 1, minWidth: '220px' } },
        h('div', { style: { fontSize: '12.5px', fontWeight: '700', marginBottom: '4px' } }, '文件导入并自动识别'),
        h('div', { style: { fontSize: '11px', color: 'var(--ink-3)', lineHeight: '1.7' } },
          '支持 CSV / TSV / TXT / HTML 工资条，自动识别应发合计、实发工资、个税、五险一金逐项明细与缴纳月份。' +
          '没有文件？也可以把工资条文字整段粘贴进来。')
      ),
      h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
        h('button.btn.btn-ghost.btn-sm', { onclick: () => editPayslip(null) }, '＋ 录入工资条'),
        pickBtn
      )
    ));

    /* 粘贴区 */
    const ta = h('textarea.textarea', {
      style: { minHeight: '92px', marginTop: '11px', fontFamily: 'var(--mono)', fontSize: '11px' },
      placeholder: '把工资条文字粘贴到这里，例如：\n2025年11月工资条  应发合计 17800  养老保险 960 ... 实发工资 14265'
    });
    const parseBtn = h('button.btn.btn-ghost.btn-sm', {
      onclick: () => {
        const txt = ta.value || '';
        if (!txt.trim()) { UI.toast('请先粘贴工资条内容', 'err'); return; }
        const a = VLPayroll.parse(txt);
        if (!a.ok) { UI.toast(a.error || '未能识别', 'err'); return; }
        importState = {
          name: '粘贴文本',
          text: txt,
          analysis: a,
          selected: a.payslips.map(() => true),
          selectedC: (a.contributions || []).map(() => true)
        };
        Store.emit();
      }
    }, '识别粘贴内容');
    body.appendChild(h('div', { style: { marginTop: '11px' } },
      h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginBottom: '5px' } }, '或直接粘贴工资条文字'),
      ta,
      h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: '7px' } }, parseBtn)
    ));

    if (!importState) {
      return h('div.card', h('div.card-head', h('h3', '导入工资条')), body);
    }

    body.appendChild(renderImportPreview());

    return h('div.card', h('div.card-head', h('h3', '导入工资条')), body);
  }

  async function pickFile() {
    try {
      const res = await VaultAPI.pickCsv();
      if (!res || res.canceled) return;
      if (!res.ok) { UI.toast('读取失败：' + res.error, 'err'); return; }
      const a = VLPayroll.parse(res.text);
      if (!a.ok) { UI.toast(a.error || '未能从文件中识别出工资数据', 'err'); return; }
      importState = {
        name: res.name,
        text: res.text,
        analysis: a,
        selected: a.payslips.map(() => true),
        selectedC: (a.contributions || []).map(() => true)
      };
      Store.emit();
    } catch (err) {
      UI.toast('读取失败：' + err.message, 'err');
    }
  }

  function renderImportPreview() {
    const a = importState.analysis;
    const box = h('div', { style: { marginTop: '13px' } });

    const isTable = /^table-/.test(a.mode || '');
    box.appendChild(h('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '9px', padding: '9px 12px',
        background: 'var(--brand-tint)', borderRadius: '9px', marginBottom: '11px', flexWrap: 'wrap'
      }
    },
      h('span', { style: { fontSize: '13px' } }, '📄'),
      h('span', { style: { fontSize: '12px', fontWeight: '600', flex: 1, minWidth: '110px' } }, importState.name),
      h('span.tag', `识别出 ${a.payslips.length} 张工资条`),
      a.contributions.length ? h('span.tag.gray', `五险一金 ${a.contributions.length} 条`) : null,
      h('span.tag.gray', isTable ? '表格模式' : '文本模式'),
      h('button.btn.btn-ghost.btn-sm', { onclick: () => { importState = null; Store.emit(); } }, '取消')
    ));

    if (a.warnings.length) {
      box.appendChild(h('div.hint-box', { style: { marginBottom: '11px', maxHeight: '86px', overflowY: 'auto' } },
        ...a.warnings.slice(0, 6).map(w => h('div', { style: { fontSize: '10.5px' } }, '· ' + w))
      ));
    }

    if (a.payslips.length) {
      const rows = a.payslips.map((p, i) => {
        const t = VLPayroll.totals(p);
        const dup = Store.state.payslips.find(x => x.month === p.month && (x.company || '') === (p.company || ''));
        return h('tr', { style: { background: importState.selected[i] ? '' : '#fafbfd' } },
          h('td', { class: 'ta-c' },
            h('input', {
              type: 'checkbox', checked: importState.selected[i],
              onchange: (e) => { importState.selected[i] = e.target.checked; Store.emit(); }
            })
          ),
          h('td', { style: { fontSize: '11px', fontWeight: '600' } }, VLPayroll.monthLabel(p.month)),
          h('td', { style: { fontSize: '10.5px', color: 'var(--ink-3)' } },
            [p.company, p.employee].filter(Boolean).join(' · ') || '—'),
          h('td', { class: 'ta-r' }, money(t.gross)),
          h('td', { class: 'ta-r', style: { color: 'var(--warn)' } }, money(t.socialPersonal)),
          h('td', { class: 'ta-r' }, money(t.tax)),
          h('td', { class: 'ta-r', style: { fontWeight: '700', color: 'var(--ok)' } }, money(t.net)),
          h('td', { class: 'ta-c' },
            dup ? h('span.tag.warn', { style: { fontSize: '9.5px' } }, '同月已存在') : '')
        );
      });

      box.appendChild(h('div', {
        style: { border: '1px solid var(--line)', borderRadius: '9px', maxHeight: '250px', overflowY: 'auto' }
      }, h('table.tbl',
        h('thead', h('tr',
          h('th', { class: 'ta-c', style: { width: '34px' } }, ''),
          h('th', { style: { width: '96px' } }, '月份'),
          h('th', '', '公司 / 姓名'),
          h('th', { class: 'ta-r' }, '应发'),
          h('th', { class: 'ta-r' }, '个人社保'),
          h('th', { class: 'ta-r' }, '个税'),
          h('th', { class: 'ta-r' }, '实发'),
          h('th', { class: 'ta-c', style: { width: '78px' } }, '')
        )),
        h('tbody', ...rows)
      )));
    }

    const commitBtn = h('button.btn.btn-primary.btn-sm', {
      onclick: async () => {
        if (!a.payslips.length) { UI.toast('没有可导入的工资条', 'err'); return; }
        commitBtn.disabled = true;
        commitBtn.textContent = '正在导入…';
        try {
          let n = 0;
          for (let i = 0; i < a.payslips.length; i++) {
            if (!importState.selected[i]) continue;
            const raw = a.payslips[i];
            const saved = await Store.savePayslip(Object.assign({}, raw, { source: 'import' }));
            // 工资条派生的五险一金记录：与工资条绑定，重复导入时由工资条 id 覆盖
            if ((raw.social || []).length) {
              await syncContributionFromPayslip(saved);
            }
            n++;
          }
          importState = null;
          UI.toast(`已导入 ${n} 张工资条`, 'ok', 3000);
          Store.emit();
        } catch (err) {
          UI.toast('导入失败：' + err.message, 'err');
          commitBtn.disabled = false;
          commitBtn.textContent = '确认导入';
        }
      }
    }, `确认导入 ${importState.selected.filter(Boolean).length} 张`);

    box.appendChild(h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '11px' } },
      h('div', { style: { flex: 1, fontSize: '10.5px', color: 'var(--ink-4)', alignSelf: 'center' } },
        '同月份、同公司的记录会被覆盖为最新一次'),
      commitBtn
    ));
    return box;
  }

  /* 工资条与五险一金缴纳记录同步：改/存工资条时重建它派生出的那条缴纳记录 */
  async function syncContributionFromPayslip(payslip) {
    const p = payslip;
    const t = VLPayroll.totals(p);
    const rows = (p.social || []).map(r => ({
      name: r.name, personal: r2(r.personal), company: r2(r.company)
    })).filter(r => r.personal || r.company);

    const existing = Store.state.contributions.find(c => c.payslipId === p.id);
    if (!rows.length) {
      if (existing) await Store.deleteContribution(existing.id);
      return;
    }
    await Store.saveContribution({
      id: existing ? existing.id : undefined,
      month: p.month,
      city: p.city || '',
      base: r2(p.base || 0),
      rows: rows.map(r => ({ name: r.name, personal: r.personal, company: r.company })),
      social: rows,
      personalTotal: r2(t.socialPersonal),
      companyTotal: r2(t.socialCompany),
      source: 'payslip',
      payslipId: p.id,
      note: (p.company || '') + ' 工资条',
      merge: false
    });
  }

  function payrollSummaryCard(sum) {
    const series = sum.last12;
    const maxNet = Math.max(1, ...series.map(m => Math.max(m.gross, m.net)));

    const bars = series.map(m => {
      const hp = Math.max(4, m.gross > 0 ? m.net / maxNet * 100 : 0);
      const hg = Math.max(4, m.gross > 0 ? Math.max(0, m.gross - m.net) / maxNet * 100 : 0);
      return h('div', {
        title: `${VLPayroll.monthLabel(m.month)} 应发 ${money(m.gross)} · 实发 ${money(m.net)}`,
        style: {
          flex: 1, minWidth: '34px', display: 'flex', flexDirection: 'column',
          alignItems: 'center', gap: '4px', justifyContent: 'flex-end'
        }
      },
        h('div', {
          style: {
            width: '100%', maxWidth: '30px', height: '92px', display: 'flex',
            flexDirection: 'column', justifyContent: 'flex-end', gap: '2px'
          }
        },
          h('div', { style: { height: hg + '%', background: '#cfe0f7', borderRadius: '3px 3px 0 0' } }),
          h('div', { style: { height: hp + '%', background: 'var(--brand)', borderRadius: '0 0 3px 3px' } })
        ),
        h('div', { style: { fontSize: '9px', color: 'var(--ink-4)', whiteSpace: 'nowrap' } },
          String(m.month || '').slice(5).replace(/^0/, '') + '月')
      );
    });

    return h('div.card',
      h('div.card-head',
        h('h3', '工资走势'),
        h('div.actions',
          h('span.tiny.muted', '浅色：个人扣款 · 深色：实发'),
          h('span.tiny.muted', { style: { marginLeft: '10px' } },
            `近 ${sum.months} 个月应发 ${money(sum.totalGross)} · 实发 ${money(sum.totalNet)}`)
        )
      ),
      h('div', { style: { padding: '14px 18px 15px' } },
        h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '6px', height: '118px' } }, ...bars)
      )
    );
  }

  function payslipRow(p) {
    const t = VLPayroll.totals(p);
    const booked = Store.payslipBooked(p.id);
    const rows = (p.items || []).filter(i => i.category === 'earn');
    const social = p.social || [];

    return h('div.card',
      h('div', { style: { padding: '13px 18px 12px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '11px', flexWrap: 'wrap' } },
          h('div', {
            style: {
              width: '36px', height: '36px', borderRadius: '10px', flexShrink: 0,
              background: 'var(--brand-soft)', color: 'var(--brand)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px'
            }
          }, '✦'),
          h('div', { style: { flex: 1, minWidth: '140px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '13px', fontWeight: '700' } }, VLPayroll.monthLabel(p.month)),
              p.source === 'import' ? h('span.tag.gray', { style: { fontSize: '9.5px' } }, '文件导入') : null,
              p.source === 'paste' ? h('span.tag.gray', { style: { fontSize: '9.5px' } }, '粘贴识别') : null,
              booked ? h('span.tag.ok', { style: { fontSize: '9.5px' } }, '已入账') : null
            ),
            h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginTop: '2px' } },
              [p.company, p.employee, p.city].filter(Boolean).join(' · ') || '手动录入')
          ),
          h('div', { style: { textAlign: 'right', flexShrink: 0 } },
            h('div', { style: { fontSize: '16px', fontWeight: '700', color: 'var(--ok)', fontVariantNumeric: 'tabular-nums' } },
              money(t.net)),
            h('div', { style: { fontSize: '10px', color: 'var(--ink-4)' } }, '实发工资')
          ),
          h('div', { style: { display: 'flex', gap: '2px', flexShrink: 0 } },
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '编辑',
              onclick: () => editPayslip(p) }, '✎'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '明细',
              onclick: () => showPayslip(p) }, '☰'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '删除',
              onclick: async () => {
                const ok = await UI.confirmBox({
                  title: '删除这张工资条？',
                  message: `${VLPayroll.monthLabel(p.month)} · 实发 ${money(t.net)}`,
                  detail: '由它派生的五险一金缴纳记录会一并移除，无法恢复。',
                  okText: '删除'
                });
                if (ok) { await Store.deletePayslip(p.id); UI.toast('已删除', 'ok'); }
              } }, '✕')
          )
        ),

        /* 指标行 */
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '16px', marginTop: '11px',
            paddingTop: '10px', borderTop: '1px dashed var(--line)', flexWrap: 'wrap'
          }
        },
          mini('应发', money(t.gross)),
          mini('个人社保', money(t.socialPersonal)),
          mini('个税', money(t.tax)),
          mini('个人扣款', money(t.deductions)),
          mini('单位缴纳', money(t.socialCompany)),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: '6px', flexWrap: 'wrap' } },
            booked
              ? h('button.btn.btn-ghost.btn-sm', {
                  onclick: async () => {
                    await Store.bookPayslipEntry(p);
                    UI.toast('已重新记入流水', 'ok');
                  }
                }, '更新入账')
              : h('button.btn.btn-primary.btn-sm', {
                  onclick: async () => {
                    try {
                      await Store.bookPayslipEntry(p);
                      UI.toast(`已记入收入 ${money(t.net)}`, 'ok');
                    } catch (e) { UI.toast(e.message, 'err'); }
                  }
                }, '记入收入')
          )
        ),

        /* 明细 */
        (rows.length || social.length)
          ? h('div', {
              style: {
                marginTop: '10px', paddingTop: '9px', borderTop: '1px dashed var(--line)',
                display: 'flex', gap: '18px', flexWrap: 'wrap', fontSize: '10.5px', color: 'var(--ink-3)'
              }
            },
              rows.length ? h('div', { style: { flex: 1, minWidth: '180px' } },
                h('div', { style: { color: 'var(--ink-4)', marginBottom: '3px' } }, '收入项'),
                ...rows.map(i => h('div', { style: { display: 'flex', justifyContent: 'space-between' } },
                  h('span', i.name), h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, money(i.amount))))
              ) : null,
              social.length ? h('div', { style: { flex: 1, minWidth: '200px' } },
                h('div', { style: { color: 'var(--ink-4)', marginBottom: '3px' } }, '五险一金'),
                ...social.map(s => h('div', { style: { display: 'flex', justifyContent: 'space-between' } },
                  h('span', s.name),
                  h('span', { style: { fontVariantNumeric: 'tabular-nums' } },
                    `${money(s.personal)}${s.company > 0 ? ' / ' + money(s.company) : ''}`)))
              ) : null
            )
          : null
      )
    );
  }

  function mini(label, value) {
    return h('div',
      h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
      h('div', { style: { fontSize: '11.5px', fontWeight: '600', fontVariantNumeric: 'tabular-nums' } }, value)
    );
  }

  /* ==================== 工资条详情 ==================== */

  function showPayslip(p) {
    const t = VLPayroll.totals(p);
    const body = h('div');
    body.appendChild(h('div', {
      style: { display: 'flex', gap: '18px', padding: '11px 14px', background: 'var(--brand-tint)', borderRadius: '9px', flexWrap: 'wrap', marginBottom: '12px' }
    },
      info2('月份', VLPayroll.monthLabel(p.month)),
      info2('应发', money(t.gross)),
      info2('个人扣款', money(t.deductions)),
      info2('实发', money(t.net)),
      t.gross > 0 ? info2('到手率', (t.takeHomeRate * 100).toFixed(2) + '%') : null
    ));

    const rows = (p.items || []);
    if (rows.length) {
      body.appendChild(h('div', { style: { fontSize: '11px', fontWeight: '700', marginBottom: '6px' } }, '收入与扣款项'));
      body.appendChild(h('div', { style: { border: '1px solid var(--line)', borderRadius: '9px', overflow: 'hidden', marginBottom: '12px' } },
        h('table.tbl',
          h('thead', h('tr', h('th', '项目'), h('th', { class: 'ta-c', style: { width: '64px' } }, '类别'), h('th', { class: 'ta-r', style: { width: '110px' } }, '金额'))),
          h('tbody', ...rows.map(i => h('tr',
            h('td', i.name),
            h('td', { class: 'ta-c' }, h('span.tag' + (i.category === 'earn' ? '.ok' : '.warn'), { style: { fontSize: '9.5px' } },
              i.category === 'earn' ? '收入' : '扣款')),
            h('td', { class: 'ta-r' }, money(i.amount))
          )))
        )
      ));
    }

    const social = p.social || [];
    if (social.length) {
      body.appendChild(h('div', { style: { fontSize: '11px', fontWeight: '700', marginBottom: '6px' } }, '五险一金明细'));
      body.appendChild(h('div', { style: { border: '1px solid var(--line)', borderRadius: '9px', overflow: 'hidden', marginBottom: '12px' } },
        h('table.tbl',
          h('thead', h('tr', h('th', '项目'), h('th', { class: 'ta-r' }, '个人缴纳'), h('th', { class: 'ta-r' }, '单位缴纳'))),
          h('tbody',
            ...social.map(s => h('tr',
              h('td', s.name),
              h('td', { class: 'ta-r', style: { color: 'var(--warn)' } }, money(s.personal)),
              h('td', { class: 'ta-r', style: { color: 'var(--brand)' } }, money(s.company))
            )),
            h('tr', { style: { background: '#fbfdff', fontWeight: '700' } },
              h('td', '合计'),
              h('td', { class: 'ta-r' }, money(t.socialPersonal)),
              h('td', { class: 'ta-r' }, money(t.socialCompany))
            )
          )
        )
      ));
    }

    if (!rows.length && !social.length) {
      body.appendChild(h('div.empty', { style: { padding: '18px' } }, h('p', '这张工资条没有明细项')));
    }

    UI.openModal({ title: `${VLPayroll.monthLabel(p.month)} · 工资条明细`, size: 'wide', body });
  }

  function info2(k, v) {
    return h('div',
      h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, k),
      h('div', { style: { fontSize: '12px', fontWeight: '700' } }, v)
    );
  }

  /* ==================== 工资条编辑 ==================== */

  function editPayslip(existing) {
    const isEdit = !!existing;
    const d = existing ? JSON.parse(JSON.stringify(existing)) : {
      month: latestMonthHint(),
      company: '', employee: '', city: '', base: 0,
      items: [{ name: '基本工资', amount: 0, category: 'earn' }],
      social: SOCIAL_ITEMS.map(i => ({ name: i.name, personal: 0, company: 0 })),
      gross: 0, tax: 0, net: 0, deductionsTotal: 0,
      source: 'manual', note: '', adjustments: []
    };
    if (!Array.isArray(d.items)) d.items = [];
    if (!Array.isArray(d.social)) d.social = SOCIAL_ITEMS.map(i => ({ name: i.name, personal: 0, company: 0 }));
    // 补齐缺失的险种行
    SOCIAL_ITEMS.forEach(it => {
      if (!d.social.some(s => s.name === it.name)) d.social.push({ name: it.name, personal: 0, company: 0 });
    });

    const monthInput = h('input.input', { type: 'month', value: d.month || latestMonthHint() });
    const companyInput = h('input.input', { value: d.company || '', placeholder: '例如：某某科技有限公司' });
    const employeeInput = h('input.input', { value: d.employee || '', placeholder: '可选' });
    const cityInput = h('input.input', { value: d.city || '', placeholder: '如：北京' });
    const baseInput = h('input.input', { type: 'number', value: d.base ? String(d.base) : '', placeholder: '可选' });

    const grossInput = h('input.input', {
      value: d.gross ? String(d.gross) : '', placeholder: '0.00',
      style: { fontSize: '15px', fontWeight: '700' }
    });
    const taxInput = h('input.input', { value: d.tax ? String(d.tax) : '', placeholder: '0.00' });
    const netInput = h('input.input', {
      value: d.net ? String(d.net) : '', placeholder: '留空按应发 - 扣款自动算',
      style: { fontSize: '15px', fontWeight: '700' }
    });

    /* 收入项 */
    const earnBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const deductBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const socialBox = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });

    function itemRow(it, box) {
      const nameInput = h('input.input', {
        value: it.name, placeholder: '项目名', style: { flex: 1, minWidth: '90px' },
        oninput: (e) => { it.name = e.target.value; calc(); }
      });
      const amtInput = h('input.input', {
        value: it.amount ? String(it.amount) : '', placeholder: '0.00', type: 'number', step: '0.01',
        style: { width: '110px', textAlign: 'right' },
        oninput: (e) => { it.amount = numOf(e.target.value); calc(); }
      });
      const del = h('button.icon-btn', {
        style: { width: '26px', height: '26px' }, title: '移除',
        onclick: () => { box.removeChild(row); d.items = d.items.filter(x => x !== it); calc(); }
      }, '✕');
      const row = h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } }, nameInput, amtInput, del);
      return row;
    }

    function socialRow(s) {
      const pInput = h('input.input', {
        value: s.personal ? String(s.personal) : '', placeholder: '0.00', type: 'number', step: '0.01',
        style: { width: '105px', textAlign: 'right' },
        oninput: (e) => { s.personal = numOf(e.target.value); calc(); }
      });
      const cInput = h('input.input', {
        value: s.company ? String(s.company) : '', placeholder: '0.00', type: 'number', step: '0.01',
        style: { width: '105px', textAlign: 'right' },
        oninput: (e) => { s.company = numOf(e.target.value); calc(); }
      });
      return h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
        h('span', { style: { flex: 1, fontSize: '11.5px' } }, s.name),
        pInput, cInput
      );
    }

    function buildBoxes() {
      UI.clear(earnBox); UI.clear(deductBox); UI.clear(socialBox);
      const earn = d.items.filter(i => (i.category || 'earn') === 'earn');
      const deduct = d.items.filter(i => i.category === 'deduct' && i.name !== '个人所得税');
      earn.forEach(i => earnBox.appendChild(itemRow(i, earnBox)));
      deduct.forEach(i => deductBox.appendChild(itemRow(i, deductBox)));
      d.social.forEach(s => socialBox.appendChild(socialRow(s)));
    }

    const qBox = h('div');
    function calc() {
      UI.clear(qBox);
      const t = VLPayroll.totals({
        items: d.items, social: d.social,
        gross: numOf(grossInput.value), tax: numOf(taxInput.value),
        net: 0, deductionsTotal: 0
      });
      const gross = numOf(grossInput.value) || t.gross;
      const net = numOf(netInput.value) || t.net;
      const earnSum = r2(d.items.filter(i => (i.category || 'earn') === 'earn')
        .reduce((a, i) => a + numOf(i.amount), 0));
      const autoGross = earnSum;
      const lines = [];
      if (grossInput.value === '' && earnSum > 0) lines.push(`应发为空，按收入项合计 ${money(earnSum)}`);
      else if (Math.abs(gross - autoGross) > 0.01 && autoGross > 0) {
        lines.push(`收入项合计 ${money(autoGross)} 与应发 ${money(gross)} 不一致（以应发为准）`);
      }
      if (netInput.value === '' ) lines.push(`实发自动按 ${money(round2(Math.max(0, gross - (t.deductions)) ))} 计算`);
      else if (Math.abs(net - (gross - t.deductions)) > 0.01) {
        lines.push(`实发与「应发 − 个人扣款」不一致（以实发为准）`);
      }

      qBox.appendChild(h('div', {
        style: { background: 'var(--brand-tint)', border: '1px solid #d9e7fb', borderRadius: '9px', padding: '11px 13px' }
      },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '9px 12px' } },
          qMetric('应发', money(gross)),
          qMetric('个人社保', money(t.socialPersonal)),
          qMetric('个税', money(numOf(taxInput.value))),
          qMetric('实发', money(net))
        ),
        lines.length ? h('div', { style: { marginTop: '8px', paddingTop: '7px', borderTop: '1px dashed #c9dbf5', fontSize: '10px', color: 'var(--ink-3)' } },
          ...lines.map(x => h('div', x))) : null
      ));
    }

    function qMetric(label, value) {
      return h('div',
        h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
        h('div', { style: { fontSize: '12px', fontWeight: '700', fontVariantNumeric: 'tabular-nums' } }, value)
      );
    }

    grossInput.addEventListener('input', calc);
    taxInput.addEventListener('input', calc);
    netInput.addEventListener('input', calc);

    buildBoxes();
    calc();

    const addEarn = h('button.btn.btn-ghost.btn-sm', {
      onclick: () => {
        const it = { name: '', amount: 0, category: 'earn' };
        d.items.push(it);
        buildBoxes();
        calc();
      }
    }, '＋ 添加收入项');
    const addDeduct = h('button.btn.btn-ghost.btn-sm', {
      onclick: () => {
        const it = { name: '', amount: 0, category: 'deduct' };
        d.items.push(it);
        buildBoxes();
        calc();
      }
    }, '＋ 添加扣款项');

    const save = h('button.btn.btn-primary', isEdit ? '保存修改' : '保存工资条');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: isEdit ? '编辑工资条' : '录入工资条',
      size: 'wide',
      body: h('div',
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0 14px' } },
          h('div.field', h('label', '工资月份'), monthInput),
          h('div.field', h('label', '公司'), companyInput),
          h('div.field', h('label', '姓名'), employeeInput),
          h('div.field', h('label', '参保城市'), cityInput),
          h('div.field', h('label', '缴费基数'), baseInput),
          h('div.field', h('label', '个人所得税'), taxInput)
        ),
        h('div.divider'),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' } },
          h('div.field',
            h('label', { style: { display: 'flex', justifyContent: 'space-between' } }, '收入项', h('span', { style: { fontSize: '10px', color: 'var(--ink-4)', fontWeight: '400' } }, EARN_PRESET.slice(0, 3).join(' / '))),
            earnBox, addEarn
          ),
          h('div.field', h('label', '其他扣款'), deductBox, addDeduct)
        ),
        h('div.field',
          h('label', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            '五险一金（个人 / 单位）',
            h('span', { style: { fontSize: '10px', color: 'var(--ink-4)', fontWeight: '400' } }, '单位列留空即未提供')),
          h('div', { style: { display: 'flex', gap: '6px', padding: '0 26px 4px 0' } },
            h('span', { style: { flex: 1 } }),
            h('span', { style: { width: '105px', textAlign: 'right', fontSize: '9.5px', color: 'var(--ink-4)' } }, '个人'),
            h('span', { style: { width: '105px', textAlign: 'right', fontSize: '9.5px', color: 'var(--ink-4)' } }, '单位')
          ),
          socialBox
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' } },
          h('div.field', h('label', '应发合计'), grossInput),
          h('div.field', h('label', '实发工资'), netInput)
        ),
        h('div.field', quoteBox(qBox))
      ),
      footer: [cancel, save]
    });

    function quoteBox(el) { return el; }

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      const month = VLPayroll.normalizeMonth(monthInput.value);
      if (!month) { UI.toast('请选择正确的工资月份', 'err'); return; }
      const cleanItems = d.items
        .map(i => ({ name: String(i.name || '').trim(), amount: r2(numOf(i.amount)), category: i.category === 'deduct' ? 'deduct' : 'earn' }))
        .filter(i => i.name);
      const social = d.social.map(s => ({ name: s.name, personal: r2(numOf(s.personal)), company: r2(numOf(s.company)) }))
        .filter(s => s.personal > 0 || s.company > 0);

      let gross = r2(numOf(grossInput.value));
      if (!(gross > 0)) gross = r2(cleanItems.filter(i => i.category === 'earn').reduce((a, i) => a + i.amount, 0));
      if (!(gross > 0) && !social.length) { UI.toast('请至少填写应发工资或五险一金', 'err'); return; }

      const tax = r2(numOf(taxInput.value));
      const socialPersonal = r2(social.reduce((a, s) => a + s.personal, 0));
      const otherDeduct = r2(cleanItems.filter(i => i.category === 'deduct' && i.name !== '个人所得税').reduce((a, i) => a + i.amount, 0));
      const deductionsTotal = r2(socialPersonal + tax + otherDeduct);
      let net = r2(numOf(netInput.value));
      if (!(net > 0)) net = r2(Math.max(0, gross - deductionsTotal));

      const payload = {
        id: existing ? existing.id : undefined,
        month, company: companyInput.value.trim(), employee: employeeInput.value.trim(),
        city: cityInput.value.trim(), base: r2(numOf(baseInput.value)),
        items: cleanItems, social,
        gross, net, tax, deductionsTotal,
        source: existing ? (existing.source || 'manual') : 'manual',
        note: existing ? (existing.note || '') : '',
        adjustments: existing ? (existing.adjustments || []) : []
      };

      const saved = await Store.savePayslip(payload);
      await syncContributionFromPayslip(saved);
      m.close();
      UI.toast(isEdit ? '已更新' : '已保存', 'ok');
    });
  }

  function latestMonthHint() {
    const ps = Store.state.payslips || [];
    if (!ps.length) return VLPayroll.normalizeMonth(new Date().toISOString().slice(0, 7));
    return VLPayroll.normalizeMonth(ps[0].month) || VLPayroll.normalizeMonth(new Date().toISOString().slice(0, 7));
  }

  /* ==================== 五险一金缴纳 ==================== */

  function contribTab(sum) {
    const cs = Store.state.contributions || [];
    const wrap = h('div.col', { style: { gap: '14px' } });

    wrap.appendChild(contribCards(cs));

    if (!cs.length) {
      wrap.appendChild(h('div.card', h('div.empty',
        h('div.big', '⌂'),
        h('p', '还没有五险一金缴纳记录。录入工资条时会自动生成，也可以单独导入或手动添加。'),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '10px' } },
          h('button.btn.btn-ghost.btn-sm', { onclick: () => { tab = 'payslip'; Store.emit(); } }, '去录入工资条'),
          h('button.btn.btn-primary.btn-sm', { onclick: () => editContribution(null) }, '手动添加')
        )
      )));
      return wrap;
    }

    const list = h('div.col', { style: { gap: '10px' } });
    for (const c of cs) list.appendChild(contributionRow(c));
    wrap.appendChild(list);
    return wrap;
  }

  function contribCards(cs) {
    const latest = cs.slice().sort((a, b) => String(b.month).localeCompare(String(a.month)))[0];
    const p = (latest && (latest.personalTotal || latest.personal)) || 0;
    const c = (latest && (latest.companyTotal || latest.company)) || 0;
    const sumP = cs.slice(-12).reduce((a, x) => a + (Number(x.personalTotal || x.personal) || 0), 0);
    const sumC = cs.slice(-12).reduce((a, x) => a + (Number(x.companyTotal || x.company) || 0), 0);

    return h('div.grid.grid-4',
      h('div.kpi',
        h('div.kpi-label', '最近缴费基数'),
        h('div.kpi-value.sm', latest ? money(latest.base || 0) : '—'),
        h('div.kpi-foot', h('span', latest ? VLPayroll.monthLabel(latest.month) + (latest.city ? ' · ' + latest.city : '') : '暂无记录'))
      ),
      h('div.kpi',
        h('div.kpi-label', '个人月缴'),
        h('div.kpi-value.sm', { style: { color: 'var(--warn)' } }, latest ? money(p) : '—'),
        h('div.kpi-foot', h('span', latest ? `${cs.length} 个月记录` : ''))
      ),
      h('div.kpi',
        h('div.kpi-label', '单位月缴'),
        h('div.kpi-value.sm', { style: { color: 'var(--brand)' } }, latest ? money(c) : '—'),
        h('div.kpi-foot', h('span', latest && latest.base ? `约为基数的 ${(latest.base > 0 ? (p + c) / latest.base * 100 : 0).toFixed(1)}%` : ''))
      ),
      h('div.kpi',
        h('div.kpi-label', '近 12 个月合计'),
        h('div.kpi-value.sm', {}, money(sumP + sumC)),
        h('div.kpi-foot', h('span', `个人 ${money(sumP)} · 单位 ${money(sumC)}`))
      )
    );
  }

  function contributionRow(c) {
    const rows = c.rows || c.social || [];
    const p = Number(c.personalTotal || c.personal) || rows.reduce((a, r) => a + (Number(r.personal) || 0), 0);
    const co = Number(c.companyTotal || c.company) || rows.reduce((a, r) => a + (Number(r.company) || 0), 0);
    const fromPayslip = c.payslipId && Store.state.payslips.some(x => x.id === c.payslipId);

    return h('div.card',
      h('div', { style: { padding: '13px 18px 12px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '11px', flexWrap: 'wrap' } },
          h('div', {
            style: {
              width: '34px', height: '34px', borderRadius: '10px', flexShrink: 0,
              background: 'var(--warn-soft)', color: 'var(--warn)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px'
            }
          }, '⌂'),
          h('div', { style: { flex: 1, minWidth: '140px' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '13px', fontWeight: '700' } }, VLPayroll.monthLabel(c.month)),
              c.city ? h('span.tag.gray', { style: { fontSize: '9.5px' } }, c.city) : null,
              fromPayslip ? h('span.tag.ok', { style: { fontSize: '9.5px' } }, '来自工资条') : null
            ),
            h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginTop: '2px' } },
              [c.base ? '基数 ' + money(c.base) : '', c.note].filter(Boolean).join(' · ') || '手动录入')
          ),
          h('div', { style: { textAlign: 'right', flexShrink: 0 } },
            h('div', { style: { fontSize: '15px', fontWeight: '700', color: 'var(--warn)', fontVariantNumeric: 'tabular-nums' } },
              money(p)),
            h('div', { style: { fontSize: '10px', color: 'var(--ink-4)' } }, '个人合计')
          ),
          h('div', { style: { textAlign: 'right', flexShrink: 0 } },
            h('div', { style: { fontSize: '15px', fontWeight: '700', color: 'var(--brand)', fontVariantNumeric: 'tabular-nums' } },
              money(co)),
            h('div', { style: { fontSize: '10px', color: 'var(--ink-4)' } }, '单位合计')
          ),
          h('div', { style: { display: 'flex', gap: '2px', flexShrink: 0 } },
            fromPayslip ? null : h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '编辑',
              onclick: () => editContribution(c) }, '✎'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '删除',
              onclick: async () => {
                const ok = await UI.confirmBox({
                  title: '删除这条缴纳记录？',
                  message: `${VLPayroll.monthLabel(c.month)} · 个人 ${money(p)}`,
                  detail: '删除后无法恢复。', okText: '删除'
                });
                if (ok) { await Store.deleteContribution(c.id); UI.toast('已删除', 'ok'); }
              } }, '✕')
          )
        ),
        rows.length ? h('div', {
          style: {
            display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))',
            gap: '6px 14px', marginTop: '10px', paddingTop: '9px', borderTop: '1px dashed var(--line)'
          }
        }, ...rows.map(r => h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '10.5px' } },
          h('span', { style: { color: 'var(--ink-3)' } }, r.name),
          h('span', { style: { fontVariantNumeric: 'tabular-nums' } },
            money(r.personal) + (r.company > 0 ? ' / ' + money(r.company) : ''))
        ))) : null
      )
    );
  }

  function editContribution(existing) {
    const isEdit = !!existing;
    const d = existing ? JSON.parse(JSON.stringify(existing)) : {
      month: latestMonthHint(), city: '', base: 0,
      rows: SOCIAL_ITEMS.map(i => ({ name: i.name, personal: 0, company: 0 })),
      source: 'manual', note: ''
    };
    if (!Array.isArray(d.rows)) d.rows = d.social || [];
    SOCIAL_ITEMS.forEach(it => {
      if (!d.rows.some(r => r.name === it.name)) d.rows.push({ name: it.name, personal: 0, company: 0 });
    });

    const monthInput = h('input.input', { type: 'month', value: d.month || latestMonthHint() });
    const cityInput = h('input.input', { value: d.city || '', placeholder: '如：北京' });
    const baseInput = h('input.input', { type: 'number', value: d.base ? String(d.base) : '', placeholder: '0.00' });
    const noteInput = h('input.input', { value: d.note || '', placeholder: '备注（可选）' });

    const box = h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } });
    const qBox = h('div');

    function row(s) {
      const pInput = h('input.input', {
        type: 'number', step: '0.01', value: s.personal ? String(s.personal) : '', placeholder: '0.00',
        style: { width: '110px', textAlign: 'right' },
        oninput: (e) => { s.personal = numOf(e.target.value); refresh(); }
      });
      const cInput = h('input.input', {
        type: 'number', step: '0.01', value: s.company ? String(s.company) : '', placeholder: '0.00',
        style: { width: '110px', textAlign: 'right' },
        oninput: (e) => { s.company = numOf(e.target.value); refresh(); }
      });
      return h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
        h('span', { style: { flex: 1, fontSize: '11.5px' } }, s.name), pInput, cInput);
    }

    function build() {
      UI.clear(box);
      d.rows.forEach(s => box.appendChild(row(s)));
      refresh();
    }

    function refresh() {
      UI.clear(qBox);
      const p = r2(d.rows.reduce((a, r) => a + numOf(r.personal), 0));
      const c = r2(d.rows.reduce((a, r) => a + numOf(r.company), 0));
      qBox.appendChild(h('div', {
        style: { display: 'flex', gap: '18px', padding: '10px 13px', background: 'var(--brand-tint)', borderRadius: '9px' }
      },
        mini('个人合计', money(p)), mini('单位合计', money(c)), mini('合计', money(p + c)),
        numOf(baseInput.value) > 0 ? mini('占基数', ((p + c) / numOf(baseInput.value) * 100).toFixed(1) + '%') : null
      ));
    }

    baseInput.addEventListener('input', refresh);
    build();

    const save = h('button.btn.btn-primary', isEdit ? '保存修改' : '保存');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: isEdit ? '编辑五险一金缴纳' : '添加五险一金缴纳',
      width: '540px',
      body: h('div',
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' } },
          h('div.field', h('label', '缴费月份'), monthInput),
          h('div.field', h('label', '参保城市'), cityInput),
          h('div.field', h('label', '缴费基数'), baseInput),
          h('div.field', h('label', '备注'), noteInput)
        ),
        h('div.field',
          h('label', '六项明细（个人 / 单位）'),
          h('div', { style: { display: 'flex', gap: '6px', padding: '0 0 4px 0' } },
            h('span', { style: { flex: 1 } }),
            h('span', { style: { width: '110px', textAlign: 'right', fontSize: '9.5px', color: 'var(--ink-4)' } }, '个人'),
            h('span', { style: { width: '110px', textAlign: 'right', fontSize: '9.5px', color: 'var(--ink-4)' } }, '单位')
          ),
          box
        ),
        h('div.field', qBox)
      ),
      footer: [cancel, save]
    });

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      const month = VLPayroll.normalizeMonth(monthInput.value);
      if (!month) { UI.toast('请选择正确的缴费月份', 'err'); return; }
      const rows = d.rows.map(s => ({ name: s.name, personal: r2(numOf(s.personal)), company: r2(numOf(s.company)) }))
        .filter(s => s.personal > 0 || s.company > 0);
      if (!rows.length) { UI.toast('至少填写一项缴纳金额', 'err'); return; }
      const personalTotal = r2(rows.reduce((a, s) => a + s.personal, 0));
      const companyTotal = r2(rows.reduce((a, s) => a + s.company, 0));
      await Store.saveContribution({
        id: existing ? existing.id : undefined,
        month, city: cityInput.value.trim(), base: r2(numOf(baseInput.value)),
        rows, social: rows, personalTotal, companyTotal,
        source: existing ? (existing.source || 'manual') : 'manual',
        payslipId: existing ? existing.payslipId : undefined,
        note: noteInput.value.trim()
      });
      m.close();
      UI.toast(isEdit ? '已更新' : '已保存', 'ok');
    });
  }

  global.PayrollView = { render };
  Shell.register('payslip', { render });
})(window);
