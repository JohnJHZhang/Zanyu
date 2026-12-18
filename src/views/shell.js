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
        { route: 'payslip', label: '工资条与五险一金', icon: '✦' },
        { route: 'insurance', label: '五险一金测算', icon: '⌂' }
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
    payslip: ['工资条与五险一金', '收入与缴费记录'],
    insurance: ['五险一金测算', '缴费与个税测算'],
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

  /**
   * 版本号行。
   *
   * 版本号本身**永远可点**——这是关键。
   *
   * 早前的实现只在"发现新版"时给出可点击的徽标，其余时候版本号是一段死文本。
   * 由此产生一个死循环：装上最新版之后徽标不再出现，用户点版本号没有任何反应，
   * 于是无从验证这个功能到底存不存在，只能认为它坏了。
   * 现在任何时候点版本号都会打开面板，里面写着当前版本、最新版本和上次检查的时间；
   * 有新版本时额外挂一枚「可更新」徽标，让该注意的时候能注意到。
   */
  function versionRow(st) {
    const up = st.update;
    const hasNew = up && up.ok && up.newer;

    const label = h('span.foot-version-text', '版本 ' + st.appInfo.version);

    const btn = h('button.foot-version-btn', {
      title: hasNew
        ? `发现新版本 ${up.latest}，点击查看`
        : '点击检查版本更新',
      onclick: () => openUpdatePanel()
    }, label, hasNew ? h('span.update-dot') : null);

    if (!hasNew) {
      return h('div.foot-version-line', btn);
    }

    return h('div.foot-version-line',
      btn,
      h('button.update-badge', {
        title: `发现新版本 ${up.latest}，点击查看`,
        onclick: () => openUpdatePanel()
      },
        h('span.update-badge-text', '可更新')
      )
    );
  }

  /* -------------------- 更新面板 -------------------- */

  /**
   * 把 GitHub Release 的 Markdown 正文压成纯文本摘要。
   * 不做完整 Markdown 渲染——够看出这次更新了什么就行，
   * 而且能避免引入第三方解析器（本项目零运行时依赖）。
   */
  function releaseSummary(md, maxLines) {
    if (!md) return [];
    return String(md)
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(line => line
        .replace(/^#{1,6}\s*/, '')                    // 标题符号
        .replace(/^\s*[-*+]\s+/, '· ')                // 列表符号
        .replace(/`([^`]*)`/g, '$1')                  // 行内代码
        .replace(/\*\*([^*]*)\*\*/g, '$1')            // 粗体
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')      // 链接只留文字
        .trim())
      .filter(line => line && !/^[|>-]/.test(line))   // 丢掉表格、引用、分隔线
      .slice(0, maxLines || 14);
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** GitHub 发布页（无法联网时也能手动去看） */
  const RELEASES_URL = 'https://github.com/JohnJHZhang/Zanyu/releases';

  function openUpdatePanel() {
    // 打开即检查一次：面板里要显示鲜活的信息，也让用户点一下就能验证功能在跑
    Store.checkUpdate(false);

    const body = h('div');
    const renderBody = () => {
      UI.clear(body);
      body.appendChild(buildUpdateBody(Store.state.update));
    };
    renderBody();

    // 检查完成后自动刷新面板内容（不重建整个弹窗，避免闪一下）
    const unsub = Store.subscribe(() => { try { renderBody(); } catch { /* 忽略 */ } });

    const state = Store.state.update;
    const m = UI.openModal({
      title: '版本更新',
      width: '540px',
      body,
      footer: [
        h('button.btn', {
          onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true; b.textContent = '检查中…';
            try { await Store.checkUpdate(true); } catch { /* 忽略 */ }
            b.disabled = false; b.textContent = '重新检查';
            renderBody();
          }
        }, '重新检查'),
        h('button.btn', {
          onclick: () => VaultAPI.openExternal(RELEASES_URL)
        }, '打开发布页'),
        (state && state.ok && state.newer)
          ? h('button.btn.btn-primary', {
              onclick: () => {
                if (VaultAPI.openDownload) VaultAPI.openDownload();
                else UI.toast('已在浏览器中打开下载页', 'info');
              }
            }, '前往下载')
          : h('button.btn.btn-primary', { onclick: () => m.close() }, '知道了')
      ]
    });

    // 弹窗关闭后取消订阅，否则会一直持有已销毁的节点
    if (typeof unsub === 'function') {
      const originalClose = m.close;
      m.close = function () {
        try { unsub(); } catch { /* 忽略 */ }
        return originalClose.apply(m, arguments);
      };
    }

    return m;
  }

  /** 面板顶部的固定信息：当前版本、GitHub 最新、上次检查、运行环境 */
  function versionFacts(up) {
    const st = Store.state;
    const rows = [
      infoPair('当前版本', st.appInfo.version)
    ];

    if (up && up.ok && up.latest) {
      rows.push(infoPair('GitHub 最新', up.latest + (up.newer ? ' · 有新版' : ' · 已最新')));
    }
    if (up && up.checkedAt) {
      rows.push(infoPair('上次检查', fmtTime(up.checkedAt)));
    }

    const env = [st.appInfo.platform, st.appInfo.arch].filter(Boolean).join(' / ');
    if (env) rows.push(infoPair('运行环境', env));

    return h('div.update-facts', rows);
  }

  function infoPair(k, v) {
    return h('div.update-fact',
      h('span.update-fact-k', k),
      h('span.update-fact-v', String(v))
    );
  }

  function fmtTime(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '—';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
         + `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function buildUpdateBody(up) {
    const facts = versionFacts(up);

    if (!up) {
      return h('div',
        facts,
        h('div.update-state',
          h('span.update-spin'),
          h('span', '正在检查 GitHub 上的最新版本…'))
      );
    }

    if (!up.ok) {
      return h('div',
        facts,
        h('div.update-state',
          h('div.update-state-title', '暂时无法连接 GitHub 查询更新'),
          h('div.update-state-sub',
            '离线、网络受限或接口限流时属于正常情况，不影响记账与本地数据。'),
          up.reason ? h('div.update-state-reason', '原因：' + up.reason) : null
        )
      );
    }

    if (!up.newer) {
      return h('div',
        facts,
        h('div.update-state.update-ok',
          h('div.update-state-title', '已是最新版本'),
          h('div.update-state-sub', `当前 ${up.current} 就是 GitHub 上的最新发布。`),
          up.publishedAt ? h('div.update-state-reason', '发布于 ' + fmtDate(up.publishedAt)) : null
        )
      );
    }

    const lines = releaseSummary(up.notes, 16);

    return h('div',
      facts,
      h('div.update-head',
        h('div',
          h('div.update-version-row',
            h('span.update-from', up.current),
            h('span.update-arrow', '→'),
            h('span.update-to', up.latest)
          ),
          h('div.update-sub',
            (up.name || '') + (up.publishedAt ? ' · ' + fmtDate(up.publishedAt) : ''))
        )
      ),
      h('div.update-notes',
        lines.length
          ? lines.map(l => h('div.update-note-line', l))
          : h('div.update-note-line', '本次更新暂无详细说明。')
      ),
      h('div.update-tip',
        '更新是覆盖安装。账本保存在本机数据目录，升级时会自动备份，不会被覆盖或清空。')
    );
  }

  async function checkUpdateNow(modalDone) {
    try {
      await Store.checkUpdate(true);
    } finally {
      if (modalDone) modalDone();
    }
  }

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
        versionRow(st),
        h('span.crypto-pill', '🔒 已加密')
      )
    );

    return h('aside.sidebar',
      h('div.sidebar-head',
        h('div.sidebar-brand',
          h('div.logo-mark'),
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

  global.Shell = { render, register, AUTHOR, AVATAR_COLORS, openUpdatePanel, versionRow };
})(window);
