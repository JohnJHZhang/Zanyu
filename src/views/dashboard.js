/* =========================================================================
 * 概览：收支 KPI + 资产总览（现金/投资/负债合并）+ 趋势 + 结构
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h, money, moneySigned, num, pct, signedPct, compact } = UI;

  function render() {
    const st = Store.state;
    const ms = Store.monthStats();
    const ov = Store.assetOverview();
    const prev = prevMonthStats();

    const wrap = h('div.col', { style: { gap: '14px' } });

    /* ---- 第一排：本月收支 ---- */
    wrap.appendChild(h('div.grid.grid-4',
      kpi('本月收入', money(ms.income), 'var(--brand-soft)', '↑', 'var(--brand)', {
        delta: prev.income > 0 ? (ms.income - prev.income) / prev.income : null,
        foot: '共 ' + ms.list.filter(e => e.kind === 'income').length + ' 笔'
      }),
      kpi('本月支出', money(ms.expense), 'var(--warn-soft)', '↓', 'var(--warn)', {
        delta: prev.expense > 0 ? (ms.expense - prev.expense) / prev.expense : null,
        invert: true,
        foot: '日均 ' + money(dailyAvg(ms.expense))
      }),
      kpi('本月结余', money(ms.balance), 'var(--ok-soft)', '=', 'var(--ok)', {
        foot: ms.income > 0 ? '结余率 ' + pct(ms.balance / ms.income) : '暂无收入',
        accent: ms.balance >= 0 ? 'var(--ok)' : 'var(--danger)'
      }),
      kpi('净资产', money(ov.netWorth), 'var(--brand-soft)', '◆', 'var(--brand)', {
        foot: '含投资 ' + compact(ov.investCNY),
        accent: ov.netWorth >= 0 ? 'var(--ink)' : 'var(--danger)'
      })
    ));

    /* ---- 第二排：资产总览（现金/投资/负债） ---- */
    wrap.appendChild(assetCard(ov));

    /* ---- 第三排：趋势 + 结构 ---- */
    const trend = h('div.card',
      h('div.card-head',
        h('h3', '近 12 个月收支趋势'),
        h('div.actions',
          legend('收入', 'var(--brand)'),
          legend('支出', '#7cc4f5')
        )
      ),
      h('div', { style: { padding: '10px 14px 14px' } },
        UI.barChart(Store.last12Months(), { height: 200 })
      )
    );

    const structure = h('div.card',
      h('div.card-head', h('h3', '本月支出结构')),
      structureBody(ms)
    );

    wrap.appendChild(h('div', {
      style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.72fr) minmax(0,1fr)', gap: '14px' }
    }, trend, structure));

    /* ---- 第四排：最近流水 + 预算/债务 ---- */
    wrap.appendChild(h('div', {
      style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.72fr) minmax(0,1fr)', gap: '14px' }
    }, recentCard(), sideCards()));

    /* ---- 第五排：工资条 / 五险一金 统计 ---- */
    wrap.appendChild(payrollCard());

    return wrap;
  }

  /* ---------------- 工资条 / 五险一金 ---------------- */

  function payrollCard() {
    const sum = Store.payrollSummary();
    const head = h('div.card-head',
      h('h3', '工资与五险一金'),
      h('div.actions',
        h('button.btn.btn-ghost.btn-sm', {
          onclick: () => { Store.state.route = 'payslip'; Store.emit(); }
        }, '管理工资条')
      )
    );

    if (!sum.count && !sum.socialSeries.length) {
      return h('div.card', head,
        h('div.empty', { style: { padding: '25px 18px' } },
          h('div.big', '✦'),
          h('p', '还没有工资条或五险一金记录。导入一张工资条后，这里会显示最近实发、到手率与每月缴费情况。'),
          h('button.btn.btn-primary.btn-sm.mt-8', {
            onclick: () => { Store.state.route = 'payslip'; Store.emit(); }
          }, '去录入')
        )
      );
    }

    const latest = sum.latest;
    const bars = buildPayrollBars(Store.state.payslips || []);

    const topStats = h('div', {
      style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }
    },
      assetStat('最近实发', latest ? money(latest.net) : '—', 'var(--ok)'),
      assetStat('最近应发', latest ? money(latest.gross) : '—', 'var(--ink)'),
      assetStat('到手率', latest && latest.gross > 0
        ? (latest.net / latest.gross * 100).toFixed(1) + '%' : '—', 'var(--brand)'),
      assetStat('个人月缴五险一金', sum.socialSeries.length ? money(sum.socialAvgPersonal) : '—', 'var(--warn)')
    );

    const detailRows = [];
    if (latest) {
      detailRows.push(infoLine('最近工资月份', VLPayroll.monthLabel(latest.month) +
        (latest.company ? ' · ' + latest.company : '')));
    }
    if (sum.socialSeries.length) {
      detailRows.push(infoLine('最近缴费基数', (() => {
        const c = (Store.state.contributions || []).slice().sort((a, b) => String(b.month).localeCompare(String(a.month)))[0];
        return c && c.base > 0 ? money(c.base) : '—';
      })()));
      detailRows.push(infoLine('单位月缴（估算）', money(sum.socialAvgCompany)));
    }
    if (sum.count > 1) {
      detailRows.push(infoLine(`近 ${sum.months} 个月合计`, `应发 ${money(sum.totalGross)} · 实发 ${money(sum.totalNet)}`));
      detailRows.push(infoLine(`近 ${sum.months} 个月个税`, money(sum.totalTax)));
    }

    return h('div.card', head,
      h('div', { style: { padding: '14px 18px 16px' } },
        topStats,
        bars ? h('div', { style: { marginTop: '14px', paddingTop: '12px', borderTop: '1px dashed var(--line)' } },
          h('div', {
            style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--ink-4)', marginBottom: '7px' }
          },
            h('span', '近 ' + Math.min(12, (Store.state.payslips || []).length) + ' 个月应发 / 实发'),
            h('span', '柱体：上段为个人扣款，下段为实发')
          ),
          bars
        ) : null,
        detailRows.length ? h('div', {
          style: {
            marginTop: '12px', paddingTop: '10px', borderTop: '1px dashed var(--line)',
            display: 'flex', gap: '22px', flexWrap: 'wrap', fontSize: '10.5px', color: 'var(--ink-3)'
          }
        }, ...detailRows) : null
      )
    );
  }

  /** 近 12 个月工资柱状图：每根柱子 = 应发（上段扣款 + 下段实发） */
  function buildPayrollBars(payslips) {
    if (!Array.isArray(payslips) || !payslips.length) return null;
    const series = payslips.slice()
      .map(p => {
        const t = VLPayroll.totals(p);
        return { month: p.month, gross: t.gross, net: t.net, deductions: Math.max(0, t.gross - t.net) };
      })
      .sort((a, b) => String(a.month).localeCompare(String(b.month)))
      .slice(-12);
    const max = Math.max(1, ...series.map(x => x.gross));
    return h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '6px', height: '124px' } },
      ...series.map(x => {
        const netH = Math.max(3, x.net / max * 92);
        const dedH = x.deductions > 0 ? Math.max(2, x.deductions / max * 92) : 0;
        return h('div', {
          title: `${VLPayroll.monthLabel(x.month)} 应发 ${money(x.gross)} · 实发 ${money(x.net)}`,
          style: { flex: 1, minWidth: '22px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }
        },
          h('div', {
            style: { width: '100%', maxWidth: '26px', height: (netH + dedH) + 'px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }
          },
            h('div', { style: { height: dedH + 'px', background: '#d8e4f6', borderRadius: '3px 3px 0 0' } }),
            h('div', { style: { height: netH + 'px', background: 'var(--brand)', borderRadius: dedH ? '0 0 3px 3px' : '3px' } })
          ),
          h('div', { style: { fontSize: '9px', color: 'var(--ink-4)', whiteSpace: 'nowrap' } },
            String(x.month || '').slice(5).replace(/^0/, '') + '月')
        );
      })
    );
  }

  function infoLine(label, value) {
    return h('div',
      h('span', { style: { color: 'var(--ink-4)' } }, label + ' '),
      h('span', { style: { color: 'var(--ink-2)', fontWeight: '600', fontVariantNumeric: 'tabular-nums' } }, value)
    );
  }

  /* ---------------- KPI ---------------- */

  function kpi(label, value, bg, icon, iconColor, opts) {
    const o = opts || {};
    let deltaEl = null;
    if (o.delta !== null && o.delta !== undefined && isFinite(o.delta)) {
      const good = o.invert ? o.delta <= 0 : o.delta >= 0;
      const cls = o.delta > 0 ? 'up' : o.delta < 0 ? 'down' : 'flat';
      deltaEl = h('span.delta.' + (o.invert ? (o.delta > 0 ? 'up' : 'down') : cls),
        signedPct(o.delta), h('span', { style: { fontWeight: '400', opacity: '.7' } }, ' 较上月'));
    }
    return h('div.kpi',
      h('div.kpi-label',
        h('div.ic', { style: { background: bg, color: iconColor } }, icon),
        label
      ),
      h('div.kpi-value', { style: o.accent ? { color: o.accent } : {} }, value),
      h('div.kpi-foot', deltaEl || h('span', o.foot || ''))
    );
  }

  function dailyAvg(expense) {
    const now = new Date();
    return expense / Math.max(1, now.getDate());
  }

  function prevMonthStats() {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    return Store.monthStats(key);
  }

  function legend(label, color) {
    return h('span', {
      style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '10px', color: 'var(--ink-3)' }
    },
      h('span', { style: { width: '7px', height: '7px', borderRadius: '2px', background: color } }),
      label
    );
  }

  /* ---------------- 资产总览 ---------------- */

  function assetCard(ov) {
    const pf = ov.portfolio;
    const total = Math.max(1, ov.cash + ov.investCNY + ov.receivable);

    const segs = [
      { label: '现金结余', value: Math.max(0, ov.cash), color: 'var(--brand)' },
      { label: '投资市值', value: ov.investCNY, color: '#7c5cf0' },
      { label: '应收款', value: ov.receivable, color: 'var(--ok)' }
    ];

    const bar = h('div', {
      style: {
        display: 'flex', height: '9px', borderRadius: '99px',
        overflow: 'hidden', background: 'var(--line-soft)', margin: '4px 0 14px'
      }
    }, ...segs.filter(s => s.value > 0).map(s =>
      h('div', {
        style: {
          width: (s.value / total * 100).toFixed(2) + '%',
          background: s.color,
          height: '100%'
        },
        title: s.label + ' ' + money(s.value)
      })
    ));

    const stats = h('div', {
      style: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px' }
    },
      assetStat('总资产', money(ov.totalAssets), 'var(--ink)'),
      assetStat('总负债', money(ov.payable), ov.payable > 0 ? 'var(--danger)' : 'var(--ink)'),
      assetStat('投资市值', money(ov.investCNY), '#7c5cf0'),
      assetStat('投资盈亏', moneySigned(pf.totalPnl) + ' (' + signedPct(pf.returnRate) + ')',
        UI.trendColor(pf.totalPnl))
    );

    const legendRow = h('div', {
      style: { display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '12px' }
    }, ...segs.map(s =>
      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
        h('span', { style: { width: '8px', height: '8px', borderRadius: '2px', background: s.color } }),
        h('span', { style: { fontSize: '11px', color: 'var(--ink-3)' } }, s.label),
        h('span', { style: { fontSize: '11px', fontWeight: '700' } }, compact(s.value)),
        h('span', { style: { fontSize: '10px', color: 'var(--ink-4)' } },
          s.value > 0 ? '(' + (s.value / total * 100).toFixed(1) + '%)' : '')
      )
    ));

    return h('div.card',
      h('div.card-head',
        h('h3', '资产总览'),
        h('div.actions',
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => { Store.state.route = 'stocks'; Store.emit(); }
          }, '股票详情')
        )
      ),
      h('div', { style: { padding: '14px 18px 16px' } },
        bar, stats,
        legendRow,
        ov.payable > 0 || pf.rows.length ? h('div', {
          style: {
            marginTop: '12px', paddingTop: '11px', borderTop: '1px dashed var(--line)',
            fontSize: '10.5px', color: 'var(--ink-4)', lineHeight: '1.65'
          }
        },
          pf.rows.length
            ? `已纳入 ${pf.rows.length} 只标的、${pf.rows.filter(r => r.stats.shares > 0).length} 只在仓；` +
              `投资部分按最新行情折算为人民币，汇率取自 ${st() ? '实时接口' : '缓存'}。`
            : '尚未添加持仓，前往「股票管理」录入后，投资资产会自动并入净资产。'
        ) : null
      )
    );

    function st() { return Store.state.fx; }
  }

  function assetStat(label, value, color) {
    return h('div',
      h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginBottom: '3px' } }, label),
      h('div', {
        style: {
          fontSize: '15px', fontWeight: '700', color: color || 'var(--ink)',
          fontVariantNumeric: 'tabular-nums', letterSpacing: '-.3px'
        }
      }, value)
    );
  }

  /* ---------------- 支出结构 ---------------- */

  const PALETTE = ['#2f74d0', '#7c5cf0', '#0ea5e9', '#f0a13c', '#12b886',
                   '#e0566e', '#8b6fe8', '#38bdf8', '#94a3b8'];

  function structureBody(ms) {
    const groups = Store.groupedByCategory(ms.list, 'expense').slice(0, 6);
    if (!groups.length) {
      return h('div.empty', h('div.big', '◔'), h('p', '本月还没有支出记录'));
    }

    const data = groups.map((g, i) => ({
      label: g.category,
      value: g.value,
      color: PALETTE[i % PALETTE.length]
    }));

    const chart = UI.donut(data, {
      size: 132,
      thickness: 18,
      centerTitle: '总支出',
      centerValue: compact(ms.expense)
    });

    const legendList = h('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '7px', flex: 1, minWidth: 0 }
    }, ...data.map(d =>
      h('div', {
        style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '11px' }
      },
        h('span', {
          style: { width: '7px', height: '7px', borderRadius: '2px', background: d.color, flexShrink: 0 }
        }),
        h('span.ellipsis', { style: { flex: 1, color: 'var(--ink-2)' } }, d.label),
        h('span', {
          style: { fontWeight: '700', fontVariantNumeric: 'tabular-nums' }
        }, money(d.value)),
        h('span', {
          style: { fontSize: '10px', color: 'var(--ink-4)', width: '34px', textAlign: 'right' }
        }, (d.value / Math.max(1, ms.expense) * 100).toFixed(0) + '%')
      )
    ));

    return h('div', {
      style: { padding: '16px 18px', display: 'flex', alignItems: 'center', gap: '16px' }
    }, chart, legendList);
  }

  /* ---------------- 最近流水 ---------------- */

  function recentCard() {
    const st = Store.state;
    const recent = st.entries.slice(0, 7);

    const head = h('div.card-head',
      h('h3', '最近流水'),
      h('div.actions',
        h('button.btn.btn-ghost.btn-sm', {
          onclick: () => { Store.state.route = 'ledger'; Store.emit(); }
        }, '查看全部')
      )
    );

    if (!recent.length) {
      return h('div.card', head,
        h('div.empty', h('div.big', '☰'),
          h('p', '还没有任何流水记录。'),
          h('button.btn.btn-primary.btn-sm.mt-8', {
            onclick: () => { Store.state.route = 'entry'; Store.emit(); }
          }, '记第一笔')
        )
      );
    }

    const list = h('div');
    recent.forEach(e => {
      const c = Store.parseCategory(e.category);
      const isInc = e.kind === 'income';
      list.appendChild(h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: '11px',
          padding: '9px 18px', borderBottom: '1px solid var(--line-soft)'
        },
        onmouseenter: (ev) => { ev.currentTarget.style.background = 'var(--brand-tint)'; },
        onmouseleave: (ev) => { ev.currentTarget.style.background = ''; }
      },
        h('div', {
          style: {
            width: '30px', height: '30px', borderRadius: '9px', flexShrink: 0,
            background: isInc ? 'var(--ok-soft)' : 'var(--brand-soft)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px'
          }
        }, Store.CATEGORY_ICON[c.base] || '📌'),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', {
            style: { fontSize: '12px', fontWeight: '600', overflow: 'hidden',
                     textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
          }, c.detail || c.base),
          h('div', {
            style: { fontSize: '10.5px', color: 'var(--ink-4)', marginTop: '1px' }
          }, [e.note, e.wallet, UI.relDate(e.date)].filter(Boolean).join(' · '))
        ),
        h('div', {
          style: {
            fontSize: '12.5px', fontWeight: '700', fontVariantNumeric: 'tabular-nums',
            color: isInc ? 'var(--ok)' : 'var(--ink)'
          }
        }, (isInc ? '+' : '-') + money(e.amount).replace('¥', '¥'))
      ));
    });

    return h('div.card', head, list);
  }

  /* ---------------- 预算 / 债务 侧栏 ---------------- */

  function sideCards() {
    const wrap = h('div.col', { style: { gap: '14px' } });

    /* 预算执行 */
    const statuses = Store.budgetStatus();
    const total = statuses.find(s => s.budget.scope === 'total');
    const cats = statuses.filter(s => s.budget.scope === 'category').slice(0, 3);

    let budgetBody;
    if (!total) {
      budgetBody = h('div.empty', { style: { padding: '24px 18px' } },
        h('p', '未设置本月总预算'),
        h('button.btn.btn-ghost.btn-sm', {
          onclick: () => { Store.state.route = 'budget'; Store.emit(); }
        }, '去设置')
      );
    } else {
      const ratio = Math.min(1, total.progress);
      budgetBody = h('div', { style: { padding: '15px 18px 16px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '14px' } },
          budgetRing(total),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: '11.5px', color: 'var(--ink-3)' } },
              '已支出 ' + money(total.spent)),
            h('div', {
              style: { fontSize: '11px', marginTop: '3px', color: total.over ? 'var(--danger)' : 'var(--ink-4)' }
            }, total.over
              ? '已超支 ' + money(Math.abs(total.remaining))
              : '剩余 ' + money(total.remaining)),
            h('div', { style: { fontSize: '10px', color: 'var(--ink-4)', marginTop: '4px' } },
              '预算 ' + money(total.budget.amount))
          )
        ),
        cats.length ? h('div', {
          style: { marginTop: '13px', paddingTop: '11px', borderTop: '1px dashed var(--line)' }
        }, ...cats.map(s =>
          h('div', { style: { marginBottom: '8px' } },
            h('div', {
              style: { display: 'flex', justifyContent: 'space-between', fontSize: '10.5px', marginBottom: '4px' }
            },
              h('span', { style: { color: 'var(--ink-2)' } }, s.budget.category),
              h('span', {
                style: {
                  color: s.over ? 'var(--danger)' : s.warned ? 'var(--warn)' : 'var(--ink-4)',
                  fontWeight: '600'
                }
              }, Math.round(s.progress * 100) + '%')
            ),
            UI.progressBar(s.progress, { height: 4 })
          )
        )) : null
      );
    }

    wrap.appendChild(h('div.card',
      h('div.card-head', h('h3', '预算执行'),
        h('div.actions',
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => { Store.state.route = 'budget'; Store.emit(); }
          }, '管理')
        )
      ),
      budgetBody
    ));

    /* 债务概览 */
    const ov = Store.assetOverview();
    wrap.appendChild(h('div.card',
      h('div.card-head', h('h3', '债务概览'),
        h('div.actions',
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => { Store.state.route = 'debt'; Store.emit(); }
          }, '明细')
        )
      ),
      h('div', { style: { padding: '15px 18px 16px', display: 'flex', gap: '18px' } },
        h('div', { style: { flex: 1 } },
          h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginBottom: '3px' } }, '待偿还'),
          h('div', {
            style: {
              fontSize: '17px', fontWeight: '700', color: 'var(--danger)',
              fontVariantNumeric: 'tabular-nums'
            }
          }, money(ov.payable))
        ),
        h('div', { style: { width: '1px', background: 'var(--line-soft)' } }),
        h('div', { style: { flex: 1 } },
          h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginBottom: '3px' } }, '待收回'),
          h('div', {
            style: {
              fontSize: '17px', fontWeight: '700', color: 'var(--ok)',
              fontVariantNumeric: 'tabular-nums'
            }
          }, money(ov.receivable))
        )
      )
    ));

    return wrap;
  }

  function budgetRing(total) {
    const p = Math.max(0, Math.min(1, total.progress));
    const size = 66, thick = 8;
    const r = (size - thick) / 2;
    const C = 2 * Math.PI * r;
    const color = total.over ? 'var(--danger)' : p >= 0.85 ? 'var(--warn)' : 'var(--brand)';

    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', size);
    svg.setAttribute('height', size);
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`);

    const bg = document.createElementNS(ns, 'circle');
    bg.setAttribute('cx', size / 2); bg.setAttribute('cy', size / 2); bg.setAttribute('r', r);
    bg.setAttribute('fill', 'none');
    bg.setAttribute('stroke', 'var(--line-soft)');
    bg.setAttribute('stroke-width', thick);
    svg.appendChild(bg);

    const arc = document.createElementNS(ns, 'circle');
    arc.setAttribute('cx', size / 2); arc.setAttribute('cy', size / 2); arc.setAttribute('r', r);
    arc.setAttribute('fill', 'none');
    arc.setAttribute('stroke', color);
    arc.setAttribute('stroke-width', thick);
    arc.setAttribute('stroke-dasharray', `${C * p} ${C}`);
    arc.setAttribute('stroke-linecap', 'round');
    arc.setAttribute('transform', `rotate(-90 ${size / 2} ${size / 2})`);
    svg.appendChild(arc);

    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', size / 2); t.setAttribute('y', size / 2 + 4);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', '12');
    t.setAttribute('font-weight', '700');
    t.setAttribute('fill', color);
    t.textContent = Math.round(p * 100) + '%';
    svg.appendChild(t);

    return svg;
  }

  Shell.register('dashboard', { render });
})(window);
