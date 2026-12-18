/* =========================================================================
 * 债务与还款：待偿还 / 待收回 双向台账
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h, money, pct } = UI;

  let tab = 'liability';

  function render() {
    const st = Store.state;
    const debts = st.debts;
    const liab = debts.filter(d => d.direction === 'liability');
    const recv = debts.filter(d => d.direction === 'receivable');
    const list = tab === 'liability' ? liab : recv;

    const sumL = liab.reduce((a, d) => a + VLDebt.debtStats(d).outstanding, 0);
    const sumR = recv.reduce((a, d) => a + VLDebt.debtStats(d).outstanding, 0);

    const wrap = h('div.col', { style: { gap: '14px' } });

    wrap.appendChild(h('div.grid.grid-3',
      h('div.kpi',
        h('div.kpi-label', '待偿还本金'),
        h('div.kpi-value.sm', { style: { color: 'var(--danger)' } }, money(sumL)),
        h('div.kpi-foot', h('span', `${liab.length} 笔负债`))
      ),
      h('div.kpi',
        h('div.kpi-label', '待收回本金'),
        h('div.kpi-value.sm', { style: { color: 'var(--ok)' } }, money(sumR)),
        h('div.kpi-foot', h('span', `${recv.length} 笔借出`))
      ),
      h('div.kpi',
        h('div.kpi-label', '净负债'),
        h('div.kpi-value.sm', { style: { color: sumL - sumR > 0 ? 'var(--danger)' : 'var(--ok)' } },
          money(sumL - sumR)),
        h('div.kpi-foot', h('span', sumL > sumR ? '负债高于应收' : '应收高于负债'))
      )
    ));

    /* 切换 + 新增 */
    wrap.appendChild(h('div.row-between',
      h('div.seg',
        h('button' + (tab === 'liability' ? '.on' : ''), {
          onclick: () => { tab = 'liability'; Store.emit(); }
        }, `待偿还 ${liab.length}`),
        h('button' + (tab === 'receivable' ? '.on' : ''), {
          onclick: () => { tab = 'receivable'; Store.emit(); }
        }, `待收回 ${recv.length}`)
      ),
      h('button.btn.btn-primary.btn-sm', {
        onclick: () => editDebt(null, tab)
      }, '＋ 新增' + (tab === 'liability' ? '负债' : '应收'))
    ));

    if (!list.length) {
      wrap.appendChild(h('div.card', h('div.empty',
        h('div.big', '▭'),
        h('p', tab === 'liability'
          ? '还没有负债记录。房贷、车贷、信用卡分期、亲友借款都可以记在这里，系统会自动生成还款计划。'
          : '还没有借出记录。别人欠你的钱记在这里，到期可以提醒自己催收。'),
        h('button.btn.btn-primary.btn-sm.mt-8', {
          onclick: () => editDebt(null, tab)
        }, '新增一笔')
      )));
      return wrap;
    }

    for (const d of list) {
      wrap.appendChild(debtCard(d));
    }

    return wrap;
  }

  function debtCard(d) {
    const s = VLDebt.debtStats(d);
    const isLiab = d.direction === 'liability';
    const color = isLiab ? 'var(--danger)' : 'var(--ok)';
    const methodLabel = (VLDebt.METHODS.find(m => m.id === s.method) || {}).label || '—';

    const next = s.nextPeriod;

    return h('div.card',
      h('div', { style: { padding: '15px 18px 14px' } },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '12px' } },
          h('div', {
            style: {
              width: '34px', height: '34px', borderRadius: '10px', flexShrink: 0,
              background: isLiab ? 'var(--danger-soft)' : 'var(--ok-soft)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '15px', color
            }
          }, isLiab ? '▭' : '▯'),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '7px', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: '13px', fontWeight: '700' } }, d.title || '未命名'),
              d.kind ? h('span.tag.gray', { style: { fontSize: '9.5px' } }, d.kind) : null,
              s.settled ? h('span.tag.ok', { style: { fontSize: '9.5px' } }, '已结清') : null
            ),
            h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginTop: '3px' } },
              [d.counterparty, `${s.terms} 期 · ${methodLabel}`,
               `年利率 ${s.annualRate.toFixed(2)}%`,
               (d.adjustments && d.adjustments.length) ? '已调整 ' + d.adjustments.length + ' 次' : ''
              ].filter(Boolean).join(' · ')
            )
          ),
          h('div', { style: { textAlign: 'right', flexShrink: 0 } },
            h('div', { style: { fontSize: '16px', fontWeight: '700', color, fontVariantNumeric: 'tabular-nums' } },
              money(s.outstanding)),
            h('div', { style: { fontSize: '10px', color: 'var(--ink-4)' } }, '剩余本金')
          ),
          h('div', { style: { display: 'flex', gap: '2px', flexShrink: 0 } },
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '编辑资料',
              onclick: () => editDebt(d, d.direction) }, '✎'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '调整计划',
              onclick: () => adjustPlan(d) }, '⚙'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '还款计划',
              onclick: () => showSchedule(d) }, '☰'),
            h('button.icon-btn', { style: { width: '26px', height: '26px' }, title: '删除',
              onclick: async () => {
                const ok = await UI.confirmBox({
                  title: '删除这笔债务？',
                  message: `${d.title} · ${money(s.outstanding)}`,
                  detail: '还款记录将一并删除，无法恢复。',
                  okText: '删除'
                });
                if (ok) { await Store.deleteDebt(d.id); UI.toast('已删除', 'ok'); }
              } }, '✕')
          )
        ),

        /* 进度 */
        h('div', { style: { marginTop: '12px' } },
          h('div', {
            style: { display: 'flex', justifyContent: 'space-between', fontSize: '10.5px', marginBottom: '5px' }
          },
            h('span', { style: { color: 'var(--ink-3)' } },
              `已还本金 ${money(s.paidPrincipal)} / ${money(s.principal)}`),
            h('span', { style: { fontWeight: '700', color: 'var(--ink-2)' } },
              `${(s.progress * 100).toFixed(1)}%`)
          ),
          UI.progressBar(s.progress, { height: 6, color })
        ),

        /* 指标 + 操作 */
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '16px', marginTop: '12px',
            paddingTop: '11px', borderTop: '1px dashed var(--line)', flexWrap: 'wrap'
          }
        },
          miniMetric('总还款', money(s.totalRepay)),
          miniMetric('总利息', money(s.totalInterest)),
          miniMetric('已还期数', `${s.paidPeriods} / ${s.terms}`),
          miniMetric('剩余待还', money(s.remainingAmount)),
          next && !s.settled ? miniMetric('下期到期',
            UI.relDate(next.dueDate) + ' · ' + money(next.payment)) : null,
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: '6px' } },
            !s.settled && next
              ? h('button.btn.btn-primary.btn-sm', {
                  onclick: () => payPeriod(d, next)
                }, `记第 ${next.period} 期还款`)
              : null,
            h('button.btn.btn-ghost.btn-sm', {
              onclick: () => addFreePayment(d)
            }, '自由还款')
          )
        )
      )
    );
  }

  function miniMetric(label, value) {
    return h('div',
      h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
      h('div', { style: { fontSize: '11.5px', fontWeight: '600', fontVariantNumeric: 'tabular-nums' } }, value)
    );
  }

  /* ==================== 还款 ==================== */

  async function payPeriod(debt, period) {
    const s = VLDebt.debtStats(debt);
    if (s.paidPeriodSet.has(period.period)) {
      UI.toast(`第 ${period.period} 期已经记录过了`, 'err');
      return;
    }

    const amtInput = h('input.input', {
      value: String(period.payment),
      style: { fontSize: '15px', fontWeight: '700' }
    });
    const dateInput = h('input.input', { type: 'date', value: UI.todayStr() });
    const noteInput = h('input.input', { value: `第 ${period.period} 期`, placeholder: '备注（可选）' });

    const save = h('button.btn.btn-primary', '确认还款');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: `记录第 ${period.period} 期还款`,
      width: '430px',
      body: h('div',
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '13px' } },
          h('div', { style: { marginBottom: '4px' } },
            `到期日 ${period.dueDate} · 应还 ${money(period.payment)}`),
          h('div', { style: { fontSize: '10.5px' } },
            `其中本金 ${money(period.principalPart)}，利息 ${money(period.interestPart)}`)
        ),
        h('div.field', h('label', '实还金额'), amtInput),
        h('div.field', h('label', '还款日期'), dateInput),
        h('div.field', { style: { marginBottom: 0 } }, h('label', '备注'), noteInput)
      ),
      footer: [cancel, save]
    });

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      const amt = parseFloat(amtInput.value.replace(/[^\d.]/g, ''));
      if (!isFinite(amt) || amt <= 0) { UI.toast('请输入正确金额', 'err'); return; }

      const d = Object.assign({}, debt);
      d.payments = (d.payments || []).concat([{
        id: UI.uid(),
        date: dateInput.value || UI.todayStr(),
        amount: amt,
        note: noteInput.value || `第 ${period.period} 期`,
        period: period.period,
        createdAt: Date.now()
      }]);
      await Store.saveDebt(d);
      m.close();

      const after = VLDebt.debtStats(d);
      if (after.settled) {
        UI.toast(`「${debt.title}」已全部还清 🎉`, 'ok', 4200);
      } else {
        UI.toast(`已记录第 ${period.period} 期，还剩 ${after.remainPeriods} 期`, 'ok');
      }
    });
  }

  async function addFreePayment(debt) {
    const amtInput = h('input.input', { placeholder: '0.00', style: { fontSize: '15px', fontWeight: '700' } });
    const dateInput = h('input.input', { type: 'date', value: UI.todayStr() });
    const noteInput = h('input.input', { placeholder: '例如：提前还一部分' });

    const save = h('button.btn.btn-primary', '记录');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: '自由还款（不绑定期号）',
      width: '420px',
      body: h('div',
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '13px' } },
          '自由还款会直接冲抵剩余本金，不占用分期期号。适合提前还款或临时补还。'),
        h('div.field', h('label', '还款金额'), amtInput),
        h('div.field', h('label', '日期'), dateInput),
        h('div.field', { style: { marginBottom: 0 } }, h('label', '备注'), noteInput)
      ),
      footer: [cancel, save]
    });

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      const amt = parseFloat(amtInput.value.replace(/[^\d.]/g, ''));
      if (!isFinite(amt) || amt <= 0) { UI.toast('请输入正确金额', 'err'); return; }

      const d = Object.assign({}, debt);
      d.payments = (d.payments || []).concat([{
        id: UI.uid(),
        date: dateInput.value || UI.todayStr(),
        amount: amt,
        note: noteInput.value || '自由还款',
        period: null,
        createdAt: Date.now()
      }]);
      await Store.saveDebt(d);
      m.close();
      UI.toast('已记录还款', 'ok');
    });
  }

  /* ==================== 还款计划表 ==================== */

  function showSchedule(debt) {
    const s = VLDebt.debtStats(debt);

    const rows = s.schedule.map(p => {
      const paid = s.paidPeriodSet.has(p.period);
      const next = s.nextPeriod && s.nextPeriod.period === p.period;
      return h('tr', {
        style: {
          background: paid ? 'var(--ok-soft)' : next ? 'var(--brand-tint)' : ''
        }
      },
        h('td', { class: 'ta-c' }, String(p.period)),
        h('td', { style: { fontSize: '10.5px' } }, p.dueDate),
        h('td', { class: 'ta-r' }, money(p.payment)),
        h('td', { class: 'ta-r', style: { color: 'var(--ink-3)' } }, money(p.principalPart)),
        h('td', { class: 'ta-r', style: { color: 'var(--warn)' } }, money(p.interestPart)),
        h('td', { class: 'ta-r', style: { color: 'var(--ink-4)' } }, money(p.remaining)),
        h('td', { class: 'ta-c' },
          paid ? h('span.tag.ok', { style: { fontSize: '9.5px' } }, '已还')
               : next ? h('span.tag', { style: { fontSize: '9.5px' } }, '下期')
               : h('span', { style: { fontSize: '10px', color: 'var(--ink-4)' } }, '待还')
        )
      );
    });

    /* 已还但不在新计划期号范围内的历史期（调整计划时被截掉的旧期）单独列出 */
    const orphan = (debt.payments || []).filter(p => p.period != null && !s.paidPeriodSet.has(p.period));

    const adjList = (debt.adjustments || []).slice().reverse();

    const body = h('div',
      h('div', {
        style: {
          display: 'flex', gap: '18px', padding: '11px 14px', marginBottom: '12px',
          background: 'var(--brand-tint)', borderRadius: '9px', flexWrap: 'wrap'
        }
      },
        stat2('本金', money(s.principal)),
        stat2('总利息', money(s.totalInterest)),
        stat2('总还款', money(s.totalRepay)),
        stat2('已还期数', `${s.paidPeriods} / ${s.terms}`),
        s.periodOffset > 0 ? stat2('本次计划', `第 ${s.periodOffset + 1} – ${s.periodOffset + s.planTerms} 期 · ${s.planTerms} 期`) : null
      ),
      orphan.length ? h('div.hint-box', { style: { marginBottom: '11px' } },
        h('div', { style: { fontSize: '10.5px' } },
          `另有 ${orphan.length} 笔调整前已还的历史期（期号已不在当前计划内）：`,
          orphan.map(p => `第 ${p.period} 期 ${money(p.amount)}`).join('、'))
      ) : null,
      adjList.length ? h('div', { style: { marginBottom: '12px' } },
        h('div', { style: { fontSize: '11px', fontWeight: '700', marginBottom: '6px' } }, '调整记录'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
          ...adjList.slice(0, 6).map(a => h('div', {
            style: {
              border: '1px solid var(--line)', borderRadius: '8px', padding: '8px 11px',
              fontSize: '10.5px', color: 'var(--ink-3)', background: '#fbfdff'
            }
          },
            h('div', { style: { fontWeight: '600', color: 'var(--ink-2)', marginBottom: '2px' } },
              fmtAdjTime(a.at) + ' · 第 ' + ((a.from.paidPeriods || 0) + 1) + ' 期起'),
            h('div', joinAdj(a))
          ))
        )
      ) : null,
      h('div', {
        style: {
          maxHeight: '440px', overflowY: 'auto',
          border: '1px solid var(--line)', borderRadius: '9px'
        }
      },
        h('table.tbl',
          h('thead', h('tr',
            h('th', { class: 'ta-c', style: { width: '38px' } }, '期'),
            h('th', { style: { width: '92px' } }, '到期日'),
            h('th', { class: 'ta-r' }, '应还'),
            h('th', { class: 'ta-r' }, '本金'),
            h('th', { class: 'ta-r' }, '利息'),
            h('th', { class: 'ta-r' }, '剩余本金'),
            h('th', { class: 'ta-c', style: { width: '50px' } }, '状态')
          )),
          h('tbody', ...rows)
        )
      )
    );

    UI.openModal({
      title: `${debt.title} · 还款计划`,
      size: 'wide',
      body
    });

    function stat2(label, value) {
      return h('div',
        h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
        h('div', { style: { fontSize: '12px', fontWeight: '700' } }, value)
      );
    }
  }

  function fmtAdjTime(ms) {
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function adjMethod(id) {
    return (VLDebt.METHODS.find(m => m.id === id) || {}).label || id || '—';
  }

  function joinAdj(a) {
    const f = a.from, t = a.to;
    const parts = [];
    if (Math.abs((f.principal || 0) - (t.principal || 0)) > 0.005) {
      parts.push(`本金 ${money(f.principal)} → ${money(t.principal)}`);
    }
    if ((f.terms || 0) !== (t.terms || 0)) parts.push(`期数 ${f.terms} → ${t.terms}`);
    if (Math.abs((f.annualRate || 0) - (t.annualRate || 0)) > 0.0001) {
      parts.push(`年利率 ${Number(f.annualRate).toFixed(2)}% → ${Number(t.annualRate).toFixed(2)}%`);
    }
    if ((f.method || '') !== (t.method || '')) {
      parts.push(`方式 ${adjMethod(f.method)} → ${adjMethod(t.method)}`);
    }
    if (!parts.length) parts.push('参数未变化');
    return parts.join(' · ');
  }

  /* ==================== 重新调整还款计划 ==================== */

  /**
   * 「随时重新调整金额 / 期数 / 利率」
   *
   * 和「编辑资料」不同：编辑只改标题、对方这类身份信息（本金/期数/利率在那边是
   * 只读回填的既有参数，改了一没有已还记录、二会打乱已还期数的编号）。
   * 调整计划是把「还没还的那部分」按新参数重新摊开：
   *   · 已还的期数与记录原样保留，新计划从下一期（已还期数 + 1）接着编号
   *   · 金额默认填当前「剩余本金」，想改大改小都行
   *   · 每次调整留一条变更记录，卡片与期表里能回看
   */
  function adjustPlan(debt) {
    const s0 = VLDebt.debtStats(debt);
    const offset = s0.periodOffset;
    const paidCount = s0.paidPeriods;

    const d = {
      principal: s0.outstanding,
      annualRate: s0.annualRate,
      terms: Math.max(1, s0.remainPeriods || s0.planTerms),
      method: s0.method,
      totalRepayment: 0
    };

    const principalInput = h('input.input', {
      value: s0.outstanding ? String(Math.round(s0.outstanding * 100) / 100) : '',
      placeholder: '0.00',
      style: { fontSize: '15px', fontWeight: '700' },
      oninput: (e) => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        d.principal = isFinite(v) ? v : 0;
        d.totalRepayment = 0;
        totalInput.value = '';
        recalc();
      }
    });

    const rateInput = h('input.input', {
      value: String(s0.annualRate),
      placeholder: '4.35',
      oninput: (e) => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        d.annualRate = isFinite(v) ? v : 0;
        d.totalRepayment = 0;
        totalInput.value = '';
        recalc();
      }
    });

    const termsInput = h('input.input', {
      type: 'number', min: '1', max: '600', value: String(Math.max(1, s0.remainPeriods || s0.planTerms)),
      style: { width: '88px', textAlign: 'center', fontWeight: '700' },
      oninput: (e) => {
        const v = parseInt(e.target.value, 10);
        d.terms = isFinite(v) ? Math.max(1, Math.min(600, v)) : 1;
        recalc();
      }
    });

    const methodSeg = h('div.seg');
    const methodHint = h('div.tiny.muted', { style: { marginTop: '6px' } });

    function refreshMethodUi() {
      const m = VLDebt.METHODS.find(x => x.id === d.method);
      methodHint.textContent = m ? m.hint : '';
      UI.clear(methodSeg);
      VLDebt.METHODS.forEach(x => {
        methodSeg.appendChild(h('button' + (d.method === x.id ? '.on' : ''), {
          onclick: () => {
            d.method = x.id;
            d.totalRepayment = 0;
            totalInput.value = '';
            refreshMethodUi();
            recalc();
          }
        }, x.label));
      });
    }

    const termsChips = h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '7px' } },
      ...VLDebt.PRESET_TERMS.map(t =>
        h('button', {
          style: {
            padding: '3px 9px', borderRadius: '6px', fontSize: '10.5px',
            border: '1px solid ' + (d.terms === t ? 'var(--brand)' : 'var(--line)'),
            background: d.terms === t ? 'var(--brand-soft)' : '#fff',
            color: d.terms === t ? 'var(--brand-dark)' : 'var(--ink-3)',
            fontWeight: d.terms === t ? '700' : '400'
          },
          onclick: () => { d.terms = t; termsInput.value = String(t); recalc(); }
        }, t + ' 期')
      )
    );

    const totalInput = h('input.input', {
      value: '',
      placeholder: '留空则按年利率计算',
      oninput: (e) => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        d.totalRepayment = isFinite(v) ? v : 0;
        recalc();
      }
    });

    const quoteBox = h('div');
    const adjBox = h('div');

    function qMetric(label, value) {
      return h('div',
        h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
        h('div', { style: { fontSize: '12px', fontWeight: '700', fontVariantNumeric: 'tabular-nums' } }, value)
      );
    }

    function recalc() {
      UI.clear(quoteBox);
      UI.clear(adjBox);

      const p = Number(d.principal) || 0;
      if (!(p > 0)) {
        quoteBox.appendChild(h('div.tiny.muted', '填入剩余需还本金后显示新计划'));
        return;
      }

      let rate = Number(d.annualRate) || 0;
      let implied = null;
      if (d.totalRepayment > p) {
        implied = VLDebt.impliedAnnualRate(p, d.totalRepayment, d.terms, d.method);
        if (implied !== null) {
          rate = implied;
          d.annualRate = Math.round(implied * 100) / 100;
          rateInput.value = d.annualRate.toFixed(2);
        }
      }

      const q = VLDebt.quote(p, rate, d.terms, d.method);
      const flat = Math.abs(q.firstPayment - q.lastPayment) < 0.01;
      const nextNo = offset + 1;
      const lastNo = offset + d.terms;
      // 旧计划里「还没还的那部分」总利息（仅用于对比）
      const oldLeftInterest = Math.max(0, s0.remainingAmount - s0.outstanding);
      const deltaInterest = q.totalInterest - oldLeftInterest;

      quoteBox.appendChild(h('div', {
        style: { background: 'var(--brand-tint)', border: '1px solid #d9e7fb', borderRadius: '9px', padding: '11px 13px' }
      },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '9px 12px' } },
          qMetric(flat ? '每期还款' : '首期 / 末期',
            flat ? money(q.firstPayment) : money(q.firstPayment) + ' → ' + money(q.lastPayment)),
          qMetric('剩余总利息', money(q.totalInterest)),
          qMetric('剩余总还款', money(q.totalPayment)),
          qMetric('年利率', rate.toFixed(2) + '%')
        ),
        h('div', {
          style: { marginTop: '8px', paddingTop: '7px', borderTop: '1px dashed #c9dbf5', fontSize: '10px', color: 'var(--ink-3)' }
        },
          `新计划接在已还的 ${paidCount} 期之后：第 ${nextNo} 期 → 第 ${lastNo} 期`,
          implied !== null ? ' · 由总还款额反算得出' : '',
          oldLeftInterest > 0
            ? (deltaInterest >= 0 ? ` · 剩余利息较原计划多 ${money(deltaInterest)}`
                                  : ` · 剩余利息较原计划少 ${money(-deltaInterest)}`)
            : ''
        )
      ));

      if (s0.paidPeriods > 0 || offset > 0) {
        adjBox.appendChild(h('div.hint-box', { style: { marginTop: '10px', marginBottom: 0 } },
          h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '已还部分会被保留'),
          h('div', { style: { fontSize: '10.5px' } },
            `已还 ${s0.paidPeriods} 期、已还本金 ${money(s0.paidPrincipal)} 保持不动；` +
            `本次只重排尚未还的期间（共 ${d.terms} 期）。`)
        ));
      }
    }

    refreshMethodUi();
    recalc();

    const save = h('button.btn.btn-primary', '确认调整');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: `调整「${debt.title}」还款计划`,
      size: 'wide',
      body: h('div',
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '13px' } },
          h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '调整不会动已还记录'),
          h('div', { style: { fontSize: '10.5px' } },
            `当前：本金 ${money(s0.principal)} · ${s0.terms} 期 · 年利率 ${s0.annualRate.toFixed(2)}% · ` +
            `已还 ${s0.paidPeriods} 期（本金 ${money(s0.paidPrincipal)}）· 剩余本金 ${money(s0.outstanding)}`)
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' } },
          h('div.field', h('label', '剩余需还本金（新计划的本金）'), principalInput),
          h('div.field', h('label', '新年利率 %'), rateInput)
        ),
        h('div.field',
          h('label', '新的剩余期数'),
          h('div.row', termsInput, h('span.tiny.muted', '期')),
          termsChips
        ),
        h('div.field',
          h('label', '还款方式'),
          methodSeg, methodHint
        ),
        h('div.field',
          h('label', '剩余总还款额（可选，填了自动反算年利率）'),
          totalInput
        ),
        h('div.field', quoteBox),
        adjBox
      ),
      footer: [cancel, save]
    });

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      const p = Number(d.principal) || 0;
      if (!(p > 0)) { UI.toast('剩余本金必须大于 0', 'err'); return; }
      const paidCountNow = s0.paidPeriods;
      if (paidCountNow + Number(d.terms) > VLDebt.MAX_TERMS) {
        UI.toast(`总期数不能超过 ${VLDebt.MAX_TERMS} 期`, 'err');
        return;
      }

      const res = VLDebt.rebalance(debt, {
        principal: p, annualRate: Number(d.annualRate) || 0,
        terms: Number(d.terms) || 1, method: d.method,
        totalRepayment: Number(d.totalRepayment) || 0
      });
      await Store.saveDebt(res.debt);
      m.close();
      UI.toast(`已按新计划重排：下期 ${money(res.quote.firstPayment)}，共 ${d.terms} 期`, 'ok', 3800);
    });
  }

  /* ==================== 编辑 ==================== */

  function editDebt(existing, direction) {
    const isEdit = !!existing;
    const draft = existing ? JSON.parse(JSON.stringify(existing)) : {
      title: '',
      counterparty: '',
      direction: direction || 'liability',
      kind: '房贷',
      principal: '',
      startDate: UI.todayStr(),
      annualRate: 4.35,
      note: '',
      payments: [],
      plan: { terms: 12, method: 'equalInstallment', totalRepayment: 0 }
    };

    if (!draft.plan) draft.plan = { terms: 12, method: 'equalInstallment', totalRepayment: 0 };

    /* 表单控件 */
    const titleInput = h('input.input', {
      value: draft.title, placeholder: '例如：首套房贷',
      oninput: e => { draft.title = e.target.value; }
    });
    const cpInput = h('input.input', {
      value: draft.counterparty || '', placeholder: '例如：招商银行 / 王同学',
      oninput: e => { draft.counterparty = e.target.value; }
    });
    const kindSel = h('select.select', {
      onchange: e => { draft.kind = e.target.value; }
    }, ...['房贷', '车贷', '信用卡', '消费贷', '亲友借款', '其他']
      .map(k => h('option', { value: k, selected: draft.kind === k }, k)));

    const principalInput = h('input.input', {
      value: draft.principal === '' ? '' : String(draft.principal),
      placeholder: '0.00',
      style: { fontSize: '15px', fontWeight: '700' },
      oninput: e => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        draft.principal = isFinite(v) ? v : 0;
        recalced();
      }
    });

    const startInput = h('input.input', {
      type: 'date', value: draft.startDate,
      onchange: e => { draft.startDate = e.target.value; }
    });

    const rateInput = h('input.input', {
      value: String(draft.annualRate),
      placeholder: '4.35',
      oninput: e => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        draft.annualRate = isFinite(v) ? v : 0;
        recalced();
      }
    });

    const noteInput = h('textarea.textarea', {
      style: { minHeight: '54px' }, placeholder: '备注（可选）',
      oninput: e => { draft.note = e.target.value; }
    }, draft.note || '');

    /* 还款方式 */
    const methodSeg = h('div.seg', ...VLDebt.METHODS.map(m =>
      h('button' + (draft.plan.method === m.id ? '.on' : ''), {
        onclick: () => {
          draft.plan.method = m.id;
          draft.plan.totalRepayment = 0;   // 换方式后重新按利率算
          refreshMethodUi();
          recalced();
        }
      }, m.label)
    ));

    const methodHint = h('div.tiny.muted', { style: { marginTop: '6px' } });

    /* 期数 */
    const termsInput = h('input.input', {
      type: 'number', min: '1', max: string600(), value: String(draft.plan.terms || 12),
      style: { width: '88px', textAlign: 'center', fontWeight: '700' },
      oninput: e => {
        const v = parseInt(e.target.value, 10);
        draft.plan.terms = isFinite(v) ? Math.max(1, Math.min(600, v)) : 12;
        recalced();
      }
    });

    const termsChips = h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '7px' } },
      ...VLDebt.PRESET_TERMS.map(t =>
        h('button', {
          style: {
            padding: '3px 9px', borderRadius: '6px', fontSize: '10.5px',
            border: '1px solid ' + (draft.plan.terms === t ? 'var(--brand)' : 'var(--line)'),
            background: draft.plan.terms === t ? 'var(--brand-soft)' : '#fff',
            color: draft.plan.terms === t ? 'var(--brand-dark)' : 'var(--ink-3)',
            fontWeight: draft.plan.terms === t ? '700' : '400'
          },
          onclick: () => {
            draft.plan.terms = t;
            termsInput.value = String(t);
            recalced();
          }
        }, t + ' 期')
      )
    );

    /* 总还款额（用于反算利率） */
    const totalInput = h('input.input', {
      value: draft.plan.totalRepayment > 0 ? String(draft.plan.totalRepayment) : '',
      placeholder: '留空则按年利率计算',
      oninput: e => {
        const v = parseFloat(e.target.value.replace(/[^\d.]/g, ''));
        draft.plan.totalRepayment = isFinite(v) ? v : 0;
        recalced();
      }
    });

    /* 试算结果 */
    const quoteBox = h('div');

    function string600() { return '600'; }

    function refreshMethodUi() {
      const m = VLDebt.METHODS.find(x => x.id === draft.plan.method);
      methodHint.textContent = m ? m.hint : '';
      UI.clear(methodSeg);
      VLDebt.METHODS.forEach(x => {
        methodSeg.appendChild(h('button' + (draft.plan.method === x.id ? '.on' : ''), {
          onclick: () => {
            draft.plan.method = x.id;
            draft.plan.totalRepayment = 0;
            totalInput.value = '';
            refreshMethodUi();
            recalced();
          }
        }, x.label));
      });
    }

    function recalced() {
      UI.clear(quoteBox);
      const p = Number(draft.principal) || 0;
      const n = draft.plan.terms || 12;
      const method = draft.plan.method;

      if (!(p > 0)) {
        quoteBox.appendChild(h('div.tiny.muted', '填入本金后显示试算'));
        return;
      }

      // 若填了总还款额，则反算利率
      let rate = Number(draft.annualRate) || 0;
      let implied = null;
      if (draft.plan.totalRepayment > p) {
        implied = VLDebt.impliedAnnualRate(p, draft.plan.totalRepayment, n, method);
        if (implied !== null) {
          rate = implied;
          draft.annualRate = Math.round(implied * 100) / 100;
          rateInput.value = draft.annualRate.toFixed(2);
        }
      }

      const q = VLDebt.quote(p, rate, n, method);
      const flat = Math.abs(q.firstPayment - q.lastPayment) < 0.01;

      quoteBox.appendChild(h('div', {
        style: {
          background: 'var(--brand-tint)', border: '1px solid #d9e7fb',
          borderRadius: '9px', padding: '11px 13px'
        }
      },
        h('div', {
          style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '9px 16px' }
        },
          qMetric(flat ? '每期还款' : '首期 / 末期',
            flat ? money(q.firstPayment) : money(q.firstPayment) + ' → ' + money(q.lastPayment)),
          qMetric('总还款额', money(q.totalPayment)),
          qMetric('总利息', money(q.totalInterest)),
          qMetric('年利率', rate.toFixed(2) + '%')
        ),
        h('div', {
          style: {
            marginTop: '8px', paddingTop: '7px', borderTop: '1px dashed #c9dbf5',
            fontSize: '10px', color: 'var(--ink-3)'
          }
        },
          VLDebt.rateRemark(rate),
          implied !== null ? ` · 由总还款额反算得出` : ''
        )
      ));
    }

    function qMetric(label, value) {
      return h('div',
        h('div', { style: { fontSize: '9.5px', color: 'var(--ink-4)' } }, label),
        h('div', { style: { fontSize: '12px', fontWeight: '700', fontVariantNumeric: 'tabular-nums' } }, value)
      );
    }

    refreshMethodUi();
    recalced();

    const save = h('button.btn.btn-primary', isEdit ? '保存修改' : '创建');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: isEdit ? '编辑债务资料' : (draft.direction === 'liability' ? '新增负债' : '新增应收'),
      size: 'wide',
      body: h('div',
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 14px' } },
          h('div.field', h('label', '名称'), titleInput),
          h('div.field', h('label', '类型'), kindSel),
          h('div.field', h('label', draft.direction === 'liability' ? '债权人' : '债务人'), cpInput),
          h('div.field', h('label', '起始日期'), startInput),
          isEdit ? null : h('div.field', h('label', '本金'), principalInput),
          isEdit ? null : h('div.field', h('label', '年利率 %'), rateInput)
        ),
        isEdit ? editFinanceNote(existing) : null,
        isEdit ? null : h('div.divider'),
        isEdit ? null : h('div.field',
          h('label', '还款方式'),
          methodSeg,
          methodHint
        ),
        isEdit ? null : h('div.field',
          h('label', '期数'),
          h('div.row', termsInput, h('span.tiny.muted', '期')),
          termsChips
        ),
        isEdit ? null : h('div.field',
          h('label', '总还款额（可选，填了自动反算年利率）'),
          totalInput
        ),
        isEdit ? null : h('div.field', quoteBox),
        h('div.field', { style: { marginBottom: 0 } }, h('label', '备注'), noteInput)
      ),
      footer: [cancel, save]
    });

    /** 编辑已有债务时，金额 / 期数 / 利率 改成只读并引导到「调整计划」 */
    function editFinanceNote(ex) {
      const s = VLDebt.debtStats(ex);
      return h('div',
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '13px' } },
          h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '金额 / 期数 / 利率 走「调整计划」'),
          h('div', { style: { fontSize: '10.5px', lineHeight: '1.7' } },
            `当前：本金 ${money(s.principal)} · ${s.terms} 期 · 年利率 ${s.annualRate.toFixed(2)}% · ` +
            `已还 ${s.paidPeriods} 期。`,
            '直接改这些参数会打乱已还期数的衔接，所以这里只改名称、对方、类型、日期与备注；' +
            '要重新调整金额、期数或利率，请点「调整计划」，已还记录会保留。')
        ),
        h('div', { style: { marginBottom: '13px' } },
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => { m.close(); adjustPlan(ex); }
          }, '调整金额 / 期数 / 利率 →')
        )
      );
    }

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      if (!draft.title.trim()) { UI.toast('请填写名称', 'err'); return; }
      if (!isEdit && !(Number(draft.principal) > 0)) { UI.toast('本金必须大于 0', 'err'); return; }

      await Store.saveDebt({
        id: existing ? existing.id : undefined,
        title: draft.title.trim(),
        counterparty: (draft.counterparty || '').trim(),
        direction: draft.direction,
        kind: draft.kind,
        principal: isEdit ? Number(existing.principal) : Number(draft.principal),
        startDate: draft.startDate,
        dueDate: null,
        annualRate: isEdit ? Number(existing.annualRate) || 0 : (Number(draft.annualRate) || 0),
        note: draft.note || '',
        payments: draft.payments || [],
        plan: isEdit
          ? (existing.plan || { terms: 12, method: 'equalInstallment', totalRepayment: 0 })
          : {
              terms: draft.plan.terms,
              method: draft.plan.method,
              totalRepayment: Number(draft.plan.totalRepayment) || 0
            },
        adjustments: isEdit ? (existing.adjustments || []) : []
      });
      m.close();
      UI.toast(isEdit ? '已保存' : '已创建', 'ok');
    });
  }

  Shell.register('debt', { render });
})(window);
