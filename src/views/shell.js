/* =========================================================================
 * 主框架：侧边栏 + 顶栏 + 内容路由
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h } = UI;

  const AUTHOR = {
    id: '©JohnJHZhang',
    github: 'https://github.com/JohnJHZhang',
    site: 'https://johnjhzhang.com'
  };

  const NAV = [
    {
      title: '主控台',
      items: [
        { route: 'dashboard', label: '概览', icon: '◉' },
        { route: 'entry', label: '记一笔', icon: '＋' }
      ]
    },
    {
      title: '账务分析',
      items: [
        { route: 'ledger', label: '收支流水', icon: '☰' },
        { route: 'reports', label: '报表', icon: '▤' },
        { route: 'budget', label: '预算与提醒', icon: '◎' }
      ]
    },
    {
      title: '投资管理',
      items: [
        { route: 'stocks', label: '股票管理', icon: '↗' }
      ]
    },
    {
      title: '资产与合规',
      items: [
        { route: 'debt', label: '债务与还款', icon: '▭' },
        { route: 'insurance', label: '五险一金', icon: '⌂' }
      ]
    },
    {
      title: '系统',
      items: [
        { route: 'export', label: '数据导入导出', icon: '⇅' },
        { route: 'security', label: '安全中心', icon: '⛨' }
      ]
    }
  ];

  const TITLES = {
    dashboard: ['概览', '资产与收支全景'],
    entry: ['记一笔', '手动记录或粘贴识别'],
    ledger: ['收支流水', '按月查看与检索'],
    reports: ['报表', '趋势、结构与洞察'],
    budget: ['预算与提醒', '预算执行与预警'],
    stocks: ['股票管理', '持仓、盈亏与行情'],
    debt: ['债务与还款', '待偿还 / 待收回'],
    insurance: ['五险一金', '缴费与个税测算'],
    export: ['数据导入导出', 'CSV 导入与多格式导出'],
    security: ['安全中心', '加密状态与账户管理']
  };

  const AVATAR_COLORS = ['#2f74d0', '#d9822b', '#12885f', '#8b5cf6', '#d3455b', '#0ea5e9'];

  let openSideId = null;

  function render() {
    const st = Store.state;
    const root = document.getElementById('root');
    UI.clear(root);

    const app = h('div.shell');
    app.appendChild(sidebar());
    app.appendChild(main());
    root.appendChild(app);
  }

  /* -------------------- 侧边栏 -------------------- */

  function sidebar() {
    const st = Store.state;
    const meta = st.session.meta;
    const color = AVATAR_COLORS[meta.colorSeed || 0];

    const nav = h('nav.sidebar-nav');

    for (const group of NAV) {
      const g = h('div.nav-group', h('div.nav-group-title', group.title));
      for (const item of group.items) {
        const active = st.route === item.route;
        let badge = null;

        if (item.route === 'stocks') {
          const n = st.stocks.filter(s => {
            const stats = VLStocks.replay(s.trades, st.quotes[s.id], Store.rateToCNY(VLStocks.marketCurrency(s.market)));
            return stats.shares > 0;
          }).length;
          if (n > 0) badge = String(n);
        }
        if (item.route === 'budget') {
          const over = Store.budgetStatus().filter(b => b.over).length;
          if (over > 0) badge = String(over);
        }

        g.appendChild(h('button.nav-item' + (active ? '.active' : ''), {
          onclick: () => { Store.state.route = item.route; Store.emit(); }
        },
          h('span.ico', item.icon),
          h('span', item.label),
          badge ? h('span.nav-badge', badge) : null
        ));
      }
      nav.appendChild(g);
    }

    const foot = h('div.sidebar-foot',
      h('button.foot-switch', {
        title: '切换账户',
        onclick: () => openAccountSwitcher()
      },
        h('div.avatar', { style: { background: color } },
          (meta.name || '?').slice(0, 1).toUpperCase()),
        h('div.foot-switch-meta',
          h('div.foot-switch-name', meta.name),
          h('div.foot-switch-sub', '切换账户')
        ),
        h('span.chip-caret', '⇄')
      ),
      h('div.foot-author',
        h('span.dot'),
        h('span', AUTHOR.id)
      ),
      h('div.foot-links',
        linkBtn('⌥', 'github.com/JohnJHZhang', AUTHOR.github),
        linkBtn('◍', 'johnjhzhang.com', AUTHOR.site)
      ),
      h('div.foot-version',
        h('span', '版本 ' + st.appInfo.version),
        h('span.crypto-pill', '🔒 已加密')
      )
    );

    return h('aside.sidebar',
      h('div.sidebar-head',
        h('div.sidebar-brand',
          h('div.logo-mark', '攒'),
          h('div',
            h('h1', '攒余', h('span.brand-en', 'Zanyu')),
            h('p', '本地加密记账')
          )
        )
      ),
      nav,
      foot
    );
  }

  /**
   * 作者链接：用真实 <a href> 渲染（可复制、可被辅助识别），
   * 但点击时拦截默认导航，交给系统浏览器打开，
   * 避免 Electron 窗口被内嵌页面顶掉。
   */
  function linkBtn(icon, label, url) {
    return h('a.foot-link', {
      href: url,
      title: url,
      rel: 'noopener noreferrer',
      onclick: (ev) => {
        ev.preventDefault();
        try { VaultAPI.openExternal(url); } catch { window.open(url, '_blank'); }
      }
    },
      h('span.ico', icon),
      h('span', label)
    );
  }

  /* -------------------- 顶栏 + 内容 -------------------- */

  function main() {
    const st = Store.state;
    const meta = st.session.meta;
    const color = AVATAR_COLORS[meta.colorSeed || 0];
    const t = TITLES[st.route] || ['', ''];

    const fpEl = h('span.fp', '密钥指纹计算中…');
    VLCrypto.fingerprint(meta.name, VLCrypto.unb64(meta.saltB64))
      .then(fp => { fpEl.textContent = '密钥 ' + fp; })
      .catch(() => { fpEl.textContent = ''; });

    const top = h('header.topbar',
      h('div',
        h('h2', t[0]),
        h('div.sub', t[1])
      ),
      h('div.topbar-right',
        quoteStatus(),
        h('button.icon-btn', {
          title: '锁定账本',
          onclick: () => {
            Store.lock();
            UI.toast('账本已锁定', 'info');
          }
        }, '🔒'),
        h('button.account-chip', {
          title: '切换账户',
          onclick: () => openAccountSwitcher()
        },
          h('div.avatar', { style: { background: color } },
            (meta.name || '?').slice(0, 1).toUpperCase()),
          h('div',
            h('div.nm', meta.name),
            fpEl
          ),
          h('span.chip-caret', '⌄')
        )
      )
    );

    const content = h('div.content');
    const view = VIEWS[st.route];
    if (view) {
      try {
        content.appendChild(view.render());
      } catch (err) {
        console.error(err);
        content.appendChild(h('div.empty',
          h('div.big', '⚠'),
          h('p', '页面渲染出错：' + err.message)
        ));
      }
    }

    return h('main.main', top, content);
  }

  /* -------------------- 账户切换器 -------------------- */

  /**
   * 每个账户有独立的盐与密钥，切换必须重新输入目标账户密码。
   * 这样既保证了隔离，也避免他人切换到他人口袋里偷看。
   */
  async function openAccountSwitcher() {
    let accounts = [];
    try {
      accounts = await Store.accountStats();
    } catch {
      accounts = Store.state.accounts.map(a => ({ ...a, records: 0 }));
    }

    const currentId = Store.state.session.meta.id;
    const listBox = h('div.acct-list');
    const errBox = h('div.acct-err');

    const m = UI.openModal({
      title: '切换账户',
      width: 440,
      headExtra: h('span', {
        style: { fontSize: '10.5px', color: 'var(--ink-4)' }
      }, '各账户独立加密'),
      body: listBox
    });

    function row(a) {
      const isCurrent = a.id === currentId;
      const color = AVATAR_COLORS[a.colorSeed || 0];
      const pwd = h('input.input', {
        type: 'password',
        placeholder: '输入该账户密码',
        style: { marginTop: '8px' }
      });

      const btn = h('button.btn.btn-sm' + (isCurrent ? '.btn-ghost' : '.btn-primary'),
        isCurrent ? '当前账户' : '切换');
      if (isCurrent) { btn.disabled = true; }

      btn.addEventListener('click', async () => {
        if (isCurrent) return;
        errBox.textContent = '';
        const pw = pwd.value;
        if (!pw) { errBox.textContent = '请输入密码'; return; }
        btn.textContent = '验证中…';
        btn.disabled = true;
        try {
          await Store.switchAccount(a.id, pw);
          m.close();
          UI.toast('已切换到「' + a.name + '」', 'ok');
        } catch (err) {
          errBox.textContent = err.message || '切换失败';
          btn.textContent = '切换';
          btn.disabled = false;
        }
      });
      pwd.addEventListener('keydown', e => { if (e.key === 'Enter') btn.click(); });

      const wrap = h('div.acct-row' + (isCurrent ? '.current' : ''),
        h('div.acct-head',
          h('div.avatar', { style: { background: color } },
            (a.name || '?').slice(0, 1).toUpperCase()),
          h('div.acct-meta',
            h('div.acct-name', a.name, isCurrent ? h('span.acct-badge', '当前') : null),
            h('div.acct-sub', a.records + ' 条记录')
          )
        ),
        isCurrent ? null : pwd,
        h('div.acct-actions', btn)
      );
      return wrap;
    }

    UI.clear(listBox);
    if (!accounts.length) {
      listBox.appendChild(h('div.empty', h('p', '还没有账户')));
    } else {
      accounts.forEach(a => listBox.appendChild(row(a)));
    }
    listBox.appendChild(errBox);
    listBox.appendChild(h('button.btn.btn-ghost.btn-block', {
      style: { marginTop: '10px' },
      onclick: () => {
        m.close();
        Store.lock();
        UI.toast('已锁定，可创建新账户', 'info');
      }
    }, '＋ 新建另一个账户'));
  }

  function quoteStatus() {
    const st = Store.state;
    if (!st.stocks.length) return null;
    if (st.quotesLoading) {
      return h('span', {
        style: { fontSize: '10.5px', color: 'var(--ink-4)' }
      }, '行情更新中…');
    }
    if (!st.quotesAt) return null;
    const d = new Date(st.quotesAt);
    const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    return h('button', {
      title: '点击立即更新股价',
      style: {
        fontSize: '10.5px', color: 'var(--ink-3)', display: 'flex',
        alignItems: 'center', gap: '4px', padding: '3px 8px',
        borderRadius: '6px', background: '#fff', border: '1px solid var(--line)'
      },
      onclick: () => Store.refreshQuotes(false)
    }, '↻ 行情 ' + hhmm);
  }

  /* 视图注册表 —— 各页面脚本自行挂载 */
  const VIEWS = {};
  function register(route, view) { VIEWS[route] = view; }

  global.Shell = { render, register, AUTHOR, AVATAR_COLORS };
})(window);
