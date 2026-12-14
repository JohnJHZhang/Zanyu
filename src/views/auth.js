/* =========================================================================
 * 登录 / 注册
 * ========================================================================= */
(function (global) {
  'use strict';
  const { h } = UI;

  const AUTHORS = {
    github: 'https://github.com/JohnJHZhang',
    site: 'https://johnjhzhang.com'
  };

  /**
   * 版本号行：`©JohnJHZhang · v3.2.0`，有新版本时后面跟一枚小标。
   * 单独成函数，是为了让「原地刷新」能只重建这一块。
   */
  function versionLine(st) {
    return h('span', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
      '©JohnJHZhang · v' + st.appInfo.version,
      updateBadge(st)
    );
  }

  /**
   * 登录页的更新提示。
   *
   * 侧边栏的徽标只在登录后才存在，但更新检查在启动时就跑了——
   * 如果用户停在登录页，那份结果就永远没人看见。
   * 这里在版本号后面补一枚同样的小标，让提醒在登录前后都能被看到。
   */
  function updateBadge(st) {
    const up = st.update;
    if (!up || !up.ok || !up.newer) return null;
    return h('button.update-badge', {
      title: `发现新版本 ${up.latest}，点击查看`,
      onclick: () => Shell.openUpdatePanel()
    },
      h('span.update-dot'),
      h('span', up.latest)
    );
  }

  function render() {
    const st = Store.state;
    const root = document.getElementById('root');

    /*
     * 原地刷新。
     *
     * 更新检查在启动后 1.5 秒才返回，若此时用户已经在输入密码，
     * 整页重建会把输入框清空 —— 一个纯后台动作不该毁掉用户的输入。
     * 因此页面已在时只更新版本号那一小块（徽标可能刚刚出现），
     * 其余节点一律不动。
     */
    const existing = root.querySelector('.auth-version-slot');
    if (existing) {
      UI.clear(existing);
      existing.appendChild(versionLine(st));
      return;
    }

    UI.clear(root);

    let mode = 'login';   // login | register
    let busy = false;
    let error = '';
    let selected = st.accounts[0] || null;

    const errBox = h('div.err-box.hidden');
    const wrap = h('div.auth-wrap');

    function setError(msg) {
      error = msg || '';
      if (error) {
        errBox.textContent = error;
        errBox.classList.remove('hidden');
      } else {
        errBox.classList.add('hidden');
      }
    }

    function redraw() {
      UI.clear(wrap);

      const brand = h('div.auth-brand',
        h('div.logo-mark'),
        h('div',
          h('h1', '攒余', h('span.brand-en', 'Zanyu')),
          h('p', '本地加密记账 · 投资资产管理')
        )
      );

      let body;
      if (mode === 'login') body = loginForm();
      else body = registerForm();

      const card = h('div.auth-card', brand, errBox, body,
        h('div.hint-box',
          h('div', { style: { fontWeight: '600', marginBottom: '4px' } }, '关于加密'),
          '账本以 AES-256-GCM 加密后保存在本机，密钥由密码经 PBKDF2-HMAC-SHA512（210,000 次）' +
          '派生且只存在于内存。忘记密码无法找回，请务必记住，并定期导出备份。'
        ),
        h('div', {
          style: {
            marginTop: '18px', paddingTop: '14px', borderTop: '1px dashed var(--line)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            fontSize: '10.5px', color: 'var(--ink-4)', flexWrap: 'wrap', gap: '8px'
          }
        },
        h('div.auth-version-slot', { style: { display: 'contents' } },
          versionLine(st)
        ),
          h('span', { style: { display: 'flex', gap: '10px' } },
            h('a', {
              href: AUTHORS.github, target: '_blank',
              style: { color: 'var(--ink-3)', textDecoration: 'none' },
              onclick: (e) => { e.preventDefault(); VaultAPI.openExternal(AUTHORS.github); }
            }, 'GitHub'),
            h('a', {
              href: AUTHORS.site, target: '_blank',
              style: { color: 'var(--ink-3)', textDecoration: 'none' },
              onclick: (e) => { e.preventDefault(); VaultAPI.openExternal(AUTHORS.site); }
            }, 'johnjhzhang.com')
          )
        )
      );

      wrap.appendChild(card);
      requestAnimationFrame(() => {
        const f = card.querySelector('input');
        if (f) f.focus();
      });
    }

    function loginForm() {
      const hasAccounts = st.accounts.length > 0;

      if (!hasAccounts) {
        return h('div',
          h('p', { style: { margin: '0 0 16px', fontSize: '12.5px', color: 'var(--ink-3)', lineHeight: '1.7' } },
            '本机还没有账户。创建一个后，所有账本数据都会用你的密码加密保存在本地。'),
          h('button.btn.btn-primary.btn-block', {
            onclick: () => { mode = 'register'; setError(''); redraw(); }
          }, '创建新账户')
        );
      }

      let active = selected || st.accounts[0];
      const pwd = h('input.input', { type: 'password', placeholder: '请输入密码' });

      const accountChips = h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '7px', marginBottom: '14px' } },
        ...st.accounts.map(a =>
          h('button', {
            style: {
              padding: '6px 13px', borderRadius: '8px', fontSize: '12px', fontWeight: '600',
              border: '1px solid ' + (a.id === active.id ? 'var(--brand)' : 'var(--line)'),
              background: a.id === active.id ? 'var(--brand-soft)' : '#fff',
              color: a.id === active.id ? 'var(--brand-dark)' : 'var(--ink-2)',
              display: 'flex', alignItems: 'center', gap: '6px'
            },
            onclick: () => { active = a; selected = a; setError(''); redraw(); }
          },
            h('span', {
              style: {
                width: '7px', height: '7px', borderRadius: '50%',
                background: ['#2f74d0', '#d9822b', '#12885f', '#8b5cf6', '#d3455b', '#0ea5e9'][a.colorSeed || 0]
              }
            }),
            a.name
          )
        )
      );

      const submit = async () => {
        if (busy) return;
        const p = pwd.value;
        if (!p) { setError('请输入密码'); return; }
        busy = true;
        btn.textContent = '正在解密…';
        btn.disabled = true;
        setError('');
        try {
          await Store.login(active, p);
        } catch (err) {
          setError(err.message || '登录失败');
          busy = false;
          btn.textContent = '解锁账本';
          btn.disabled = false;
          pwd.value = '';
          pwd.focus();
        }
      };

      const btn = h('button.btn.btn-primary.btn-block', { onclick: submit }, '解锁账本');
      pwd.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });

      return h('div',
        h('div.field',
          h('label', '选择账户'),
          accountChips
        ),
        h('div.field',
          h('label', '密码'),
          pwd
        ),
        h('div', { style: { height: '4px' } }),
        btn,
        h('div', {
          style: { marginTop: '12px', textAlign: 'center', fontSize: '11.5px' }
        },
          h('button', {
            style: { color: 'var(--brand)', background: 'none', fontWeight: '600' },
            onclick: () => { mode = 'register'; setError(''); redraw(); }
          }, '＋ 创建新账户')
        )
      );
    }

    function registerForm() {
      const name = h('input.input', { type: 'text', placeholder: '例如：我的账本' });
      const pwd1 = h('input.input', { type: 'password', placeholder: '至少 6 位' });
      const pwd2 = h('input.input', { type: 'password', placeholder: '再次输入密码' });

      const btn = h('button.btn.btn-primary.btn-block', '创建并进入');

      const submit = async () => {
        if (busy) return;
        setError('');
        if (pwd1.value !== pwd2.value) { setError('两次输入的密码不一致'); return; }
        if (pwd1.value.length < 6) { setError('密码至少 6 位字符'); return; }
        busy = true;
        btn.textContent = '正在加密初始化…';
        btn.disabled = true;
        try {
          await Store.createAccount(name.value, pwd1.value);
        } catch (err) {
          setError(err.message || '创建失败');
          busy = false;
          btn.textContent = '创建并进入';
          btn.disabled = false;
        }
      };
      btn.addEventListener('click', submit);
      pwd2.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });

      return h('div',
        h('div.field', h('label', '账户名称'), name),
        h('div.field', h('label', '密码'), pwd1),
        h('div.field', h('label', '确认密码'), pwd2),
        h('div.hint-box', { style: { margin: '12px 0 15px' } },
          '新账户是一本空账本。所有数据都用你的密码加密保存在本机，不上传任何服务器。'),
        btn,
        h('div', { style: { marginTop: '12px', textAlign: 'center', fontSize: '11.5px' } },
          h('button', {
            style: { color: 'var(--ink-3)', background: 'none' },
            onclick: () => { mode = 'login'; setError(''); redraw(); }
          }, '返回登录')
        )
      );
    }

    redraw();
    root.appendChild(wrap);
  }

  global.AuthView = { render };
})(window);
