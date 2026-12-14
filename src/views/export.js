/* =========================================================================
 * 数据导入导出
 *   · CSV 导入：选文件 → 自动识别列 → 预览 → 去重 → 导入
 *   · CSV 导出：流水 / 持仓 / 债务
 *   · JSON 备份：全量加密数据导出
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h, money } = UI;

  let importState = null;   // { name, text, analysis, selected }

  function render() {
    const wrap = h('div.col', { style: { gap: '14px' } });

    wrap.appendChild(importCard());
    wrap.appendChild(exportCard());
    wrap.appendChild(backupCard());

    return wrap;
  }

  /* ==================== CSV 导入 ==================== */

  function importCard() {
    const body = h('div', { style: { padding: '16px 18px' } });

    const pickBtn = h('button.btn.btn-primary', {
      onclick: async () => {
        pickBtn.textContent = '正在读取…';
        pickBtn.disabled = true;
        try {
          const res = await VaultAPI.pickCsv();
          if (!res || res.canceled) {
            pickBtn.textContent = '选择 CSV 文件';
            pickBtn.disabled = false;
            return;
          }
          if (!res.ok) {
            UI.toast('读取失败：' + res.error, 'err');
            pickBtn.textContent = '选择 CSV 文件';
            pickBtn.disabled = false;
            return;
          }
          const analysis = VLCsv.analyze(res.text);
          if (!analysis.ok) {
            UI.toast(analysis.error || '解析失败', 'err');
            pickBtn.textContent = '选择 CSV 文件';
            pickBtn.disabled = false;
            return;
          }
          importState = {
            name: res.name,
            text: res.text,
            analysis,
            selected: analysis.records.map(() => true)
          };
          Store.emit();
        } catch (err) {
          UI.toast('读取失败：' + err.message, 'err');
          pickBtn.textContent = '选择 CSV 文件';
          pickBtn.disabled = false;
        }
      }
    }, importState ? '重新选择文件' : '选择 CSV 文件');

    if (!importState) {
      body.appendChild(h('div', {
        style: { display: 'flex', alignItems: 'flex-start', gap: '14px', flexWrap: 'wrap' }
      },
        h('div', {
          style: {
            width: '42px', height: '42px', borderRadius: '12px', flexShrink: 0,
            background: 'var(--brand-soft)', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontSize: '19px', color: 'var(--brand)'
          }
        }, '⇥'),
        h('div', { style: { flex: 1, minWidth: '240px' } },
          h('div', { style: { fontSize: '12.5px', fontWeight: '700', marginBottom: '5px' } },
            '从 CSV 批量导入流水'),
          h('div', {
            style: { fontSize: '11px', color: 'var(--ink-3)', lineHeight: '1.75' }
          },
            '支持 Excel、WPS、Numbers 及银行 App 导出的 CSV / TSV。自动识别分隔符（逗号、分号、制表符）、' +
            'UTF-8/GBK 编码、千分位金额与引号包裹字段；日期、金额、收支、分类、账户、备注列名会自动匹配。'
          )
        ),
        pickBtn
      ));
      return h('div.card',
        h('div.card-head', h('h3', 'CSV 导入')),
        body
      );
    }

    /* 已选文件：展示分析结果 */
    const a = importState.analysis;
    const st = importState;

    body.appendChild(h('div', {
      style: {
        display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 13px',
        background: 'var(--brand-tint)', borderRadius: '9px', marginBottom: '13px', flexWrap: 'wrap'
      }
    },
      h('span', { style: { fontSize: '13px' } }, '📄'),
      h('span', { style: { fontSize: '12px', fontWeight: '600', flex: 1, minWidth: '120px' } }, st.name),
      h('span.tag', `${a.records.length} 条`),
      h('span.tag.gray', `分隔符 ${{ ',': '逗号', ';': '分号', '\t': '制表符', '|': '竖线' }[a.delimiter] || a.delimiter}`),
      h('span.tag.gray', `${a.headers.length} 列`),
      pickBtn
    ));

    /* 列映射展示 */
    const MAP_LABEL = {
      date: '日期', amount: '金额', kind: '收支', category: '分类',
      wallet: '账户', note: '备注', income: '收入列', expense: '支出列'
    };
    const mapChips = Object.entries(a.map).map(([k, idx]) =>
      h('span.tag.ok', { style: { fontSize: '10px' } },
        MAP_LABEL[k] + ' ← ' + a.headers[idx])
    );
    if (mapChips.length) {
      body.appendChild(h('div', { style: { marginBottom: '12px' } },
        h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', marginBottom: '6px' } }, '自动识别的列对应关系'),
        h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } }, ...mapChips)
      ));
    }

    if (a.warnings.length) {
      body.appendChild(h('div.hint-box', { style: { marginBottom: '12px', maxHeight: '96px', overflowY: 'auto' } },
        ...a.warnings.slice(0, 8).map(w => h('div', { style: { fontSize: '10.5px' } }, '· ' + w)),
        a.warnings.length > 8 ? h('div.tiny.muted', `…共 ${a.warnings.length} 条提示`) : null
      ));
    }

    /* 预览表 */
    if (a.records.length) {
      const selectedCount = st.selected.filter(Boolean).length;

      const toggleAll = h('input', {
        type: 'checkbox',
        checked: selectedCount === a.records.length,
        onchange: (e) => {
          st.selected = st.selected.map(() => e.target.checked);
          Store.emit();
        }
      });

      const rows = a.records.map((rec, i) => {
        const tr = h('tr', { style: { background: st.selected[i] ? '' : '#fafbfd' } },
          h('td', { class: 'ta-c' },
            h('input', {
              type: 'checkbox',
              checked: st.selected[i],
              onchange: (e) => { st.selected[i] = e.target.checked; Store.emit(); }
            })
          ),
          h('td', { style: { fontSize: '10.5px' } }, rec.date),
          h('td',
            h('span', {
              style: {
                fontSize: '10px', fontWeight: '700',
                color: rec.kind === 'income' ? 'var(--ok)' : 'var(--ink-3)'
              }
            }, rec.kind === 'income' ? '收入' : '支出')
          ),
          h('td', { class: 'ta-r', style: { fontWeight: '600' } }, money(rec.amount)),
          h('td', { style: { fontSize: '11px' } }, rec.category),
          h('td', { style: { fontSize: '11px', color: 'var(--ink-3)' } }, rec.wallet),
          h('td', {
            style: { fontSize: '10.5px', color: 'var(--ink-3)', maxWidth: '180px',
                     overflow: 'hidden', textOverflow: 'ellipsis' }
          }, rec.note || '—')
        );
        return tr;
      });

      body.appendChild(h('div', {
        style: { border: '1px solid var(--line)', borderRadius: '9px', maxHeight: '300px', overflowY: 'auto' }
      }, h('table.tbl',
        h('thead', h('tr',
          h('th', { class: 'ta-c', style: { width: '34px' } }, toggleAll),
          h('th', { style: { width: '92px' } }, '日期'),
          h('th', { style: { width: '46px' } }, '方向'),
          h('th', { class: 'ta-r', style: { width: '88px' } }, '金额'),
          h('th', { style: { width: '96px' } }, '分类'),
          h('th', { style: { width: '72px' } }, '账户'),
          h('th', '', '备注')
        )),
        h('tbody', ...rows)
      )));

      /* 去重提示 */
      const dupInfo = checkDuplicates(a.records, st.selected);
      if (dupInfo.count > 0) {
        body.appendChild(h('div.hint-box', { style: { marginTop: '11px' } },
          h('span', { style: { color: 'var(--warn)', fontWeight: '700' } },
            `检测到 ${dupInfo.count} 条与现有记录重复`),
          '（同日期、同金额、同分类），导入时将被自动跳过。'
        ));
      }

      /* 操作 */
      const commitBtn = h('button.btn.btn-primary', {
        onclick: async () => {
          const picked = a.records.filter((r, i) => st.selected[i] && !dupInfo.dupSet.has(i));
          if (!picked.length) { UI.toast('没有可导入的记录', 'err'); return; }

          commitBtn.textContent = '正在导入…';
          commitBtn.disabled = true;
          try {
            const n = await Store.addEntries(picked.map(r => ({
              kind: r.kind,
              amount: r.amount,
              category: r.category,
              wallet: r.wallet,
              note: r.note,
              date: r.date
            })));
            importState = null;
            UI.toast(`成功导入 ${n} 条记录`, 'ok', 3200);
            Store.emit();
          } catch (err) {
            UI.toast('导入失败：' + err.message, 'err');
            commitBtn.textContent = '确认导入';
            commitBtn.disabled = false;
          }
        }
      }, `确认导入 ${selectedCount - [...dupInfo.dupSet].filter(i => st.selected[i]).length} 条`);

      const cancelBtn = h('button.btn.btn-ghost', {
        onclick: () => { importState = null; Store.emit(); }
      }, '取消');

      body.appendChild(h('div', {
        style: { display: 'flex', justifyContent: 'flex-end', gap: '9px', marginTop: '13px' }
      }, cancelBtn, commitBtn));
    } else {
      body.appendChild(h('div.empty', { style: { padding: '30px' } },
        h('p', '没有解析出任何记录。请确认文件包含金额列，且至少有一行数据。'),
        h('button.btn.btn-ghost.btn-sm.mt-8', {
          onclick: () => { importState = null; Store.emit(); }
        }, '重新选择')
      ));
    }

    return h('div.card',
      h('div.card-head', h('h3', 'CSV 导入')),
      body
    );
  }

  function checkDuplicates(records, selected) {
    const existing = new Set(
      Store.state.entries.map(e => `${e.date}|${(Number(e.amount) || 0).toFixed(2)}|${e.category}`)
    );
    const dupSet = new Set();
    let count = 0;
    records.forEach((r, i) => {
      if (!selected[i]) return;
      const k = `${r.date}|${r.amount.toFixed(2)}|${r.category}`;
      if (existing.has(k)) { dupSet.add(i); count++; }
      existing.add(k);   // 防止文件内部重复
    });
    return { count, dupSet };
  }

  /* ==================== 导出 ==================== */

  function exportCard() {
    const body = h('div', { style: { padding: '16px 18px' } });

    const items = [
      {
        icon: '☰', title: '收支流水',
        desc: '日期、方向、金额、分类、账户、备注，可按月份范围筛选',
        action: () => exportEntries()
      },
      {
        icon: '↗', title: '持仓与交易',
        desc: '每只股票的持仓快照，含成本、现价、市值与盈亏',
        action: () => exportStocks()
      },
      {
        icon: '▭', title: '债务台账',
        desc: '本金、利率、期数、已还期数、剩余本金与总利息',
        action: () => exportDebts()
      }
    ];

    body.appendChild(h('div', {
      style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '11px' }
    }, ...items.map(it =>
      h('div', {
        style: {
          border: '1px solid var(--line)', borderRadius: '11px', padding: '13px 14px',
          display: 'flex', flexDirection: 'column', gap: '8px'
        }
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('span', {
            style: {
              width: '28px', height: '28px', borderRadius: '8px', background: 'var(--brand-soft)',
              color: 'var(--brand)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: '13px'
            }
          }, it.icon),
          h('span', { style: { fontSize: '12px', fontWeight: '700' } }, it.title)
        ),
        h('div', { style: { fontSize: '10.5px', color: 'var(--ink-4)', lineHeight: '1.65', flex: 1 } }, it.desc),
        h('button.btn.btn-ghost.btn-sm', { onclick: it.action }, '导出 CSV')
      )
    )));

    return h('div.card',
      h('div.card-head', h('h3', '导出')),
      body
    );
  }

  async function doExport(filename, rows) {
    const csv = VLCsv.stringify(rows);
    const res = await VaultAPI.saveText({ defaultName: filename, content: csv, kind: 'csv' });
    if (!res || res.canceled) return;
    if (!res.ok) { UI.toast('导出失败：' + res.error, 'err'); return; }
    UI.toast(`已导出 ${(res.bytes / 1024).toFixed(1)} KB`, 'ok');
  }

  function exportEntries() {
    const rows = [['日期', '方向', '金额', '分类', '账户', '备注']];
    const sorted = Store.state.entries.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const e of sorted) {
      rows.push([
        e.date,
        e.kind === 'income' ? '收入' : '支出',
        (Number(e.amount) || 0).toFixed(2),
        e.category,
        e.wallet,
        e.note || ''
      ]);
    }
    doExport(`攒余-流水-${UI.todayStr()}.csv`, rows);
  }

  function exportStocks() {
    const st = Store.state;
    const pf = VLStocks.portfolio(st.stocks, st.quotes, st.fx);
    const rows = [[
      '市场', '代码', '名称', '行业', '持股', '成本价', '现价',
      '持仓成本(CNY)', '市值(CNY)', '浮动盈亏(CNY)', '已实现(CNY)', '收益率'
    ]];
    for (const r of pf.rows) {
      const s = r.stats;
      rows.push([
        (VLStocks.MARKET_MAP[r.stock.market] || {}).label || r.stock.market,
        r.stock.code,
        r.stock.name,
        r.stock.sector || '',
        s.shares,
        s.avgCost.toFixed(4),
        s.price.toFixed(4),
        s.costCNY.toFixed(2),
        s.marketValueCNY.toFixed(2),
        s.unrealizedCNY.toFixed(2),
        s.realizedCNY.toFixed(2),
        (s.returnRate * 100).toFixed(2) + '%'
      ]);
    }
    doExport(`攒余-持仓-${UI.todayStr()}.csv`, rows);
  }

  function exportDebts() {
    const rows = [[
      '方向', '名称', '对方', '类型', '本金', '年利率%', '期数',
      '还款方式', '已还期数', '剩余本金', '总还款', '总利息'
    ]];
    for (const d of Store.state.debts) {
      const s = VLDebt.debtStats(d);
      const method = (VLDebt.METHODS.find(m => m.id === s.method) || {}).label || '';
      rows.push([
        d.direction === 'liability' ? '待偿还' : '待收回',
        d.title, d.counterparty || '', d.kind || '',
        s.principal.toFixed(2),
        s.annualRate.toFixed(2),
        s.terms,
        method,
        s.paidPeriods,
        s.outstanding.toFixed(2),
        s.totalRepay.toFixed(2),
        s.totalInterest.toFixed(2)
      ]);
    }
    doExport(`攒余-债务-${UI.todayStr()}.csv`, rows);
  }

  /* ==================== JSON 备份 ==================== */

  function backupCard() {
    const st = Store.state;
    const records = Store.vaultInfo().records;

    return h('div.card',
      h('div.card-head', h('h3', '数据备份')),
      h('div', { style: { padding: '16px 18px' } },
        h('div', {
          style: { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '14px', marginBottom: '15px' }
        },
          stat('已加密记录', String(records.length) + ' 条'),
          stat('流水 / 持仓', `${st.entries.length} / ${st.stocks.length}`),
          stat('加密算法', 'AES-256-GCM')
        ),
        h('div', {
          style: { fontSize: '10.5px', color: 'var(--ink-4)', lineHeight: '1.75', marginBottom: '13px' }
        },
          'JSON 备份导出的是密文原始数据，不含任何明文。恢复时需要相同的密码。' +
          'CSV 导出为明文，请自行妥善保管。'),
        h('div', { style: { display: 'flex', gap: '9px', flexWrap: 'wrap' } },
          h('button.btn.btn-ghost.btn-sm', {
            onclick: async () => {
              const info = await VaultAPI.vaultPath();
              const recs = Store.vaultInfo().records;
              const payload = JSON.stringify({
                app: 'Zanyu',
                version: st.appInfo.version,
                exportedAt: new Date().toISOString(),
                account: st.session.meta.name,
                records: recs
              }, null, 2);
              const name = `攒余-备份-${UI.todayStr()}.json`;
              const res = await VaultAPI.saveText({ defaultName: name, content: payload, kind: 'json' });
              if (res && res.ok) UI.toast('备份已保存', 'ok');
              else if (res && !res.canceled) UI.toast('导出失败：' + res.error, 'err');
            }
          }, '导出密文备份'),
          h('button.btn.btn-ghost.btn-sm', {
            onclick: async () => {
              const p = await VaultAPI.vaultPath();
              await VaultAPI.showItemInFolder(p.db);
            }
          }, '在访达中显示数据文件')
        ),
        h('div.hint-box', { style: { marginTop: '13px' } },
          h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '数据位置'),
          h('div', { style: { fontFamily: 'var(--mono)', fontSize: '10px', wordBreak: 'break-all' } },
            st.session ? '' : '')
        )
      )
    );

    function stat(label, value) {
      return h('div',
        h('div', { style: { fontSize: '10px', color: 'var(--ink-4)', marginBottom: '3px' } }, label),
        h('div', { style: { fontSize: '13px', fontWeight: '700' } }, value)
      );
    }
  }

  Shell.register('export', { render });
})(window);
