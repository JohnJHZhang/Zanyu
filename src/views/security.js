/* =========================================================================
 * 安全中心：加密状态、密钥指纹、改密、锁定、清空、删除账户
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h, money } = UI;

  function render() {
    const st = Store.state;
    const meta = st.session.meta;
    const recs = Store.vaultInfo().records;

    const wrap = h('div.col', { style: { gap: '14px' } });

    const fpEl = h('span.mono', '计算中…');
    VLCrypto.fingerprint(meta.name, VLCrypto.unb64(meta.saltB64))
      .then(fp => { fpEl.textContent = fp; })
      .catch(() => { fpEl.textContent = '—'; });

    const pathEl = h('span.mono', { style: { fontSize: '10px' } }, '读取中…');
    VaultAPI.vaultPath().then(p => { pathEl.textContent = p.db; }).catch(() => {});

    /* 加密状态 */
    wrap.appendChild(h('div.card',
      h('div.card-head',
        h('h3', '加密状态'),
        h('div.actions', h('span.crypto-pill', '🔒 已启用'))
      ),
      h('div', { style: { padding: '18px' } },
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '16px', padding: '15px',
            background: 'linear-gradient(135deg, #f0f7ff, #e6f2ff)',
            border: '1px solid #d4e6fc', borderRadius: '12px', marginBottom: '16px'
          }
        },
          h('div', {
            style: {
              width: '44px', height: '44px', borderRadius: '13px', flexShrink: 0,
              background: 'var(--brand)', color: '#fff', display: 'flex',
              alignItems: 'center', justifyContent: 'center', fontSize: '20px',
              boxShadow: '0 6px 18px rgba(47,116,208,.3)'
            }
          }, '🔐'),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: '13px', fontWeight: '700', marginBottom: '3px' } },
              '所有业务数据均已加密'),
            h('div', { style: { fontSize: '10.5px', color: 'var(--ink-3)', lineHeight: '1.65' } },
              '流水、预算、债务、持仓以整包 JSON 加密后落盘，密钥仅存在于内存。' +
              '数据库文件被直接拷贝也无法读出任何内容。')
          )
        ),

        h('div', {
          style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px' }
        },
          infoRow('加密算法', 'AES-256-GCM'),
          infoRow('密钥派生', 'PBKDF2-HMAC-SHA512 · 210,000 次'),
          infoRow('随机盐长度', '16 字节（每账户独立）'),
          infoRow('IV 长度', '96 bit（每条记录随机）'),
          infoRow('密钥指纹', fpEl),
          infoRow('加密记录数', String(recs.length) + ' 条')
        )
      )
    ));

    /* 账户信息 */
    wrap.appendChild(h('div.card',
      h('div.card-head', h('h3', '账户')),
      h('div', { style: { padding: '18px' } },
        h('div', {
          style: { display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px', marginBottom: '16px' }
        },
          infoRow('账户名称', meta.name),
          infoRow('创建时间', new Date(meta.createdAt).toLocaleString('zh-CN', { hour12: false })),
          infoRow('数据文件', pathEl),
          infoRow('账户数量', String(st.accounts.length) + ' 个')
        ),
        h('div', { style: { display: 'flex', gap: '9px', flexWrap: 'wrap' } },
          h('button.btn.btn-ghost.btn-sm', { onclick: changePassword }, '修改密码'),
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => { Store.lock(); UI.toast('账本已锁定', 'info'); }
          }, '锁定账本')
        )
      )
    ));

    /* 本机备份 */
    wrap.appendChild(backupCard());

    /* 危险操作 */
    wrap.appendChild(h('div.card', { style: { borderColor: '#f6dde2' } },
      h('div.card-head', { style: { borderBottomColor: '#fae9ec' } },
        h('h3', { style: { color: 'var(--danger)' } }, '危险操作')
      ),
      h('div', { style: { padding: '18px' } },
        h('div.hint-box', {
          style: { background: 'var(--danger-soft)', borderColor: '#f8d5db', color: 'var(--danger)', marginTop: 0, marginBottom: '15px' }
        },
          '⚠️ 以下操作不可撤销。清空或删除前，请先导出备份。'),
        h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap' } },
          h('button.btn.btn-danger.btn-sm', { onclick: clearData }, '清空当前账户数据'),
          h('button.btn.btn-danger.btn-sm', { onclick: deleteAccount }, '删除当前账户')
        )
      )
    ));

    return wrap;

    function infoRow(label, value) {
      return h('div',
        h('div', { style: { fontSize: '10px', color: 'var(--ink-4)', marginBottom: '3px' } }, label),
        h('div', {
          style: { fontSize: '11.5px', fontWeight: '600', wordBreak: 'break-all', lineHeight: '1.5' }
        }, value)
      );
    }
  }

  /* ============ 本机备份 ============ */

  function fmtBytes(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + ' B';
    if (v < 1048576) return (v / 1024).toFixed(1) + ' KB';
    return (v / 1048576).toFixed(2) + ' MB';
  }

  function fmtTime(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    const p = n => (n < 10 ? '0' + n : String(n));
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
         + `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /**
   * 备份卡片：展示自动快照、手动备份、恢复入口。
   *
   * 这些快照都是"加密后的原文件"直接复制，所以恢复时不需要密码，
   * 恢复后仍用原密码登录 —— 备份不会降低安全性。
   */
  function backupCard() {
    const listEl = h('div', { style: { marginBottom: '14px' } }, h('div.tiny.muted', '正在读取备份…'));
    const summary = h('span.tiny.muted');

    const refresh = async () => {
      let list = [];
      try { list = await VaultAPI.listBackups(); } catch { list = []; }
      listEl.innerHTML = '';

      if (!list.length) {
        listEl.appendChild(h('div.tiny.muted', { style: { padding: '10px 0' } },
          '还没有备份。首次运行或点击下方按钮后会生成。'));
        summary.textContent = '';
        return;
      }

      const latest = list[0];
      summary.textContent = `共 ${list.length} 份 · 最新 ${fmtTime(latest.mtime)} · ${fmtBytes(latest.bytes)}`;

      const rows = list.slice(0, 6).map(b =>
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: '10px',
            padding: '8px 10px', borderBottom: '1px solid var(--line)'
          }
        },
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div.mono', { style: { fontSize: '10.5px', wordBreak: 'break-all' } }, b.name),
            h('div.tiny.muted', fmtTime(b.mtime) + ' · ' + fmtBytes(b.bytes)
              + ' · ' + b.files.length + ' 个文件')
          ),
          h('button.btn.btn-ghost.btn-sm', {
            onclick: () => restoreFrom(b.name)
          }, '恢复')
        )
      );

      if (list.length > 6) {
        rows.push(h('div.tiny.muted', { style: { padding: '8px 10px' } },
          `还有 ${list.length - 6} 份更早的备份未显示`));
      }
      rows.forEach(r => listEl.appendChild(r));
    };

    const doBackup = async (btn) => {
      btn.disabled = true;
      const old = btn.textContent;
      btn.textContent = '备份中…';
      try {
        const r = await VaultAPI.backupNow();
        if (r && r.ok && r.name) UI.toast('已备份到 ' + r.name, 'ok', 3200);
        else if (r && r.skipped === 'empty') UI.toast('当前还没有数据可备份', 'info', 2600);
        else UI.toast('备份失败：' + ((r && r.error) || '未知错误'), 'err', 3600);
      } catch (err) {
        UI.toast('备份失败：' + err.message, 'err', 3600);
      } finally {
        btn.disabled = false;
        btn.textContent = old;
        refresh();
      }
    };

    const doPurge = async (btn) => {
      const yes = await UI.confirmBox({
        title: '清理渲染缓存？',
        message: '将删除界面缓存（Cache / Code Cache / GPUCache 等），下次启动会重新生成。',
        detail: '账本数据（accounts.json、vault.json）与 backups 目录不受影响。',
        okText: '确认清理'
      });
      if (!yes) return;
      btn.disabled = true;
      try {
        const r = await VaultAPI.purgeCache();
        if (r.ok) UI.toast(`已清理 ${r.removed} 项缓存（${fmtBytes(r.bytes)}）`, 'ok', 3200);
        else UI.toast('部分缓存未能清理：' + (r.failed || []).join('; '), 'warn', 3600);
      } catch (err) {
        UI.toast('清理失败：' + err.message, 'err', 3600);
      } finally {
        btn.disabled = false;
      }
    };

    async function restoreFrom(name) {
      const yes = await UI.confirmBox({
        title: '从这个备份恢复账本？',
        message: `将用「${name}」覆盖当前的 accounts.json 与 vault.json。`,
        detail: '当前账本会先自动另存一份再覆盖，所以选错了还能退回来。恢复后需要重新登录。',
        okText: '确认恢复'
      });
      if (!yes) return;
      try {
        const r = await VaultAPI.restoreBackup(name);
        if (r && r.ok) {
          UI.toast(`已恢复 ${r.restored.join('、')}，正在重新加载…`, 'ok', 3000);
          setTimeout(() => location.reload(), 1200);
        } else {
          const why = (r && r.failed && r.failed.map(f => f.file + '：' + f.reason).join('；'))
                   || (r && r.error) || '未知错误';
          UI.toast('恢复失败：' + why, 'err', 4200);
        }
      } catch (err) {
        UI.toast('恢复失败：' + err.message, 'err', 4200);
      }
    }

    const backupBtn = h('button.btn.btn-ghost.btn-sm', { onclick: () => doBackup(backupBtn) }, '立即备份');
    const purgeBtn = h('button.btn.btn-ghost.btn-sm', { onclick: () => doPurge(purgeBtn) }, '清理缓存');
    const showDirBtn = h('button.btn.btn-ghost.btn-sm', {
      onclick: async () => {
        try {
          const p = await VaultAPI.vaultPath();
          await VaultAPI.showItemInFolder(p.dir);
        } catch { /* 忽略 */ }
      }
    }, '在访达中显示');

    refresh();

    return h('div.card',
      h('div.card-head',
        h('h3', '本机备份'),
        h('div.actions', summary)
      ),
      h('div', { style: { padding: '18px' } },
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '14px' } },
          '每次启动、升级和正常退出时，应用会自动把账本复制到 backups 目录（最多保留 40 份）。' +
          '如果某次覆盖安装后账本损坏或丢失，启动时会自动从最近一份可用备份恢复。' +
          '备份内容是加密后的原文件，不降低安全性。'),
        h('div', {
          style: { display: 'flex', gap: '9px', flexWrap: 'wrap', marginBottom: '14px' }
        }, backupBtn, purgeBtn, showDirBtn),
        listEl
      )
    );
  }

  /* ============ 修改密码 ============ */

  function changePassword() {
    const oldInput = h('input.input', { type: 'password', placeholder: '当前密码' });
    const newInput = h('input.input', { type: 'password', placeholder: '新密码，至少 6 位' });
    const confirmInput = h('input.input', { type: 'password', placeholder: '再次输入新密码' });
    const statusEl = h('div.tiny.muted');

    const save = h('button.btn.btn-primary', '确认修改');
    const cancel = h('button.btn.btn-ghost', '取消');

    const m = UI.openModal({
      title: '修改密码',
      width: '420px',
      body: h('div',
        h('div.hint-box', { style: { marginTop: 0, marginBottom: '13px' } },
          '修改密码会用新密钥重新加密全部记录。改密期间请勿关闭应用。' +
          '如果忘记原密码，将无法修改 —— 这是加密的必然结果。'),
        h('div.field', h('label', '当前密码'), oldInput),
        h('div.field', h('label', '新密码'), newInput),
        h('div.field', { style: { marginBottom: '8px' } }, h('label', '确认新密码'), confirmInput),
        statusEl
      ),
      footer: [cancel, save]
    });

    cancel.addEventListener('click', () => m.close());
    save.addEventListener('click', async () => {
      if (newInput.value !== confirmInput.value) {
        statusEl.textContent = '两次输入的新密码不一致';
        statusEl.style.color = 'var(--danger)';
        return;
      }
      save.textContent = '正在重新加密…';
      save.disabled = true;
      statusEl.textContent = '正在逐条解密并用新密钥重新加密，请稍候…';
      statusEl.style.color = 'var(--ink-3)';
      try {
        const n = await Store.changePassword(oldInput.value, newInput.value);
        m.close();
        UI.toast(`密码已更新，${n} 条记录已重新加密`, 'ok', 3600);
      } catch (err) {
        statusEl.textContent = err.message;
        statusEl.style.color = 'var(--danger)';
        save.textContent = '确认修改';
        save.disabled = false;
      }
    });
  }

  /* ============ 清空数据 ============ */

  async function clearData() {
    const st = Store.state;
    const recs = Store.vaultInfo().records.length;

    const ok = await UI.confirmBox({
      title: '清空当前账户的全部数据？',
      message: `将删除 ${recs} 条加密记录（${st.entries.length} 笔流水、${st.stocks.length} 只持仓、${st.debts.length} 笔债务），账户本身保留。`,
      detail: '此操作不可撤销。建议先到「数据导入导出」导出备份。',
      okText: '确认清空'
    });
    if (!ok) return;

    const typed = await UI.promptBox({
      title: '二次确认',
      message: `请输入账户名「${st.session.meta.name}」以确认清空：`,
      placeholder: st.session.meta.name
    });
    if (typed !== st.session.meta.name) {
      UI.toast('账户名不匹配，已取消', 'err');
      return;
    }

    // 直接清空当前账户记录
    const info = Store.vaultInfo();
    for (const rec of info.records.slice()) {
      await Store.deleteEntry(rec.id).catch(() => {});
    }
    // 逐类型清理剩余
    for (const b of st.budgets.slice()) await Store.deleteBudget(b.id).catch(() => {});
    for (const d of st.debts.slice()) await Store.deleteDebt(d.id).catch(() => {});
    for (const s of st.stocks.slice()) await Store.deleteStock(s.id).catch(() => {});

    UI.toast('账户数据已清空', 'ok');
    Store.emit();
  }

  /* ============ 删除账户 ============ */

  async function deleteAccount() {
    const st = Store.state;
    const meta = st.session.meta;

    const ok = await UI.confirmBox({
      title: '删除账户？',
      message: `账户「${meta.name}」及其全部加密数据将被永久删除。`,
      detail: '本机其他账户不受影响。此操作不可撤销。',
      okText: '删除账户'
    });
    if (!ok) return;

    const typed = await UI.promptBox({
      title: '二次确认',
      message: `请输入账户名「${meta.name}」以确认删除：`,
      placeholder: meta.name
    });
    if (typed !== meta.name) {
      UI.toast('账户名不匹配，已取消', 'err');
      return;
    }

    await Store.deleteAccount(meta);
    UI.toast('账户已删除', 'ok');
  }

  Shell.register('security', { render });
})(window);
