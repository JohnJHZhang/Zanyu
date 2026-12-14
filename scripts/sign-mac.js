/* =========================================================================
 * macOS 深度重签名（ad-hoc）
 *
 * 为什么需要这个脚本：
 *   Electron 的预编译包自带的是「链接器签名」(linker-signed)，
 *   一旦我们把 app.asar、图标、Info.plist 换成自己的内容，
 *   这份签名就和实际内容对不上了。
 *   macOS 对「内容与签名不符」的包直接判为「已损坏」，
 *   对用户表现为：
 *     · 「Zanyu.app」已损坏，无法打开
 *     · 未打开 Zanyu.app，因其包含恶意软件
 *
 *   仅设置 identity=null 只是跳过签名，并不会修好上面这份错位签名，
 *   所以必须在打包后把整棵 bundle 重新签一遍。
 *
 * 签名策略：
 *   由内到外逐个签（先框架/动态库/Helper，最后主程序），
 *   ad-hoc 身份（"-"），不带 hardened runtime。
 *   理由：没有付费 Apple 开发者证书时无法公证，而 ad-hoc + runtime
 *   反而可能因库校验导致启动失败；ad-hoc 不带 runtime 最稳。
 *   代价是首次打开仍会有「未验证开发者」提示，但可以「仍要打开」，
 *   不再被判为损坏或恶意软件。
 * ========================================================================= */
'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

function tryRun(cmd, args) {
  try {
    return { ok: true, out: run(cmd, args), err: '' };
  } catch (err) {
    // codesign 系列命令即使「成功解析」也会把信息写进 stderr，
    // 所以这里把两路输出都保留，交给调用方自己判断。
    return { ok: false, out: err.stdout || '', err: err.stderr || '' };
  }
}

/** 递归收集需要单独签名的 Mach-O 产物（框架、dylib、Helper、可执行文件） */
function collectTargets(appPath) {
  const targets = [];

  const framworksDir = path.join(appPath, 'Contents', 'Frameworks');
  if (fs.existsSync(framworksDir)) {
    for (const name of fs.readdirSync(framworksDir)) {
      const p = path.join(framworksDir, name);
      if (name.endsWith('.framework') || name.endsWith('.app') || name.endsWith('.dylib')) {
        targets.push(p);
      }
    }
  }

  // Helper 内部还可能嵌着可执行文件，深层统一交给 --deep 处理；
  // 这里额外把 Frameworks 下的 dylib/so 收进来，避免漏签。
  const walk = (dir, depth) => {
    if (depth > 6 || !fs.existsSync(dir)) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.endsWith('.framework') || e.name.endsWith('.app')) continue;
        walk(p, depth + 1);
      } else if (/\.(dylib|so)$/.test(e.name)) {
        targets.push(p);
      }
    }
  };
  walk(framworksDir, 0);

  return targets;
}

function signPath(target, { entitlements } = {}) {
  const args = ['--force', '--deep', '--sign', '-'];
  if (entitlements && fs.existsSync(entitlements)) {
    args.push('--entitlements', entitlements);
  }
  args.push(target);
  return tryRun('codesign', args);
}

function signApp(appPath, log = console.log) {
  if (!fs.existsSync(appPath)) throw new Error('找不到应用包：' + appPath);

  const entitlements = path.join(__dirname, '..', 'assets', 'entitlements.mac.plist');

  log('  清除扩展属性…');
  tryRun('xattr', ['-cr', appPath]);

  log('  移除旧签名…');
  tryRun('codesign', ['--remove-signature', appPath]);

  const targets = collectTargets(appPath);
  log(`  逐层签名 ${targets.length} 个内部组件…`);
  for (const t of targets) {
    const r = signPath(t);
    const rText = r.out + r.err;
    if (!r.ok && !/replacing existing signature/.test(rText)) {
      log(`    ⚠ ${path.basename(t)}: ${rText.trim().split('\n')[0]}`);
    }
  }

  log('  签名主程序…');
  const main = signPath(appPath, { entitlements });
  if (!main.ok) {
    // 部分场景 --entitlements 不被 ad-hoc 接受，退回不带 entitlements
    const retry = signPath(appPath);
    if (!retry.ok) throw new Error('主程序签名失败：' + (retry.out + retry.err).trim());
  }

  // 校验
  const verify = tryRun('codesign', ['--verify', '--deep', '--strict', '--verbose=1', appPath]);
  if (!verify.ok) {
    throw new Error('签名校验未通过：' + (verify.out + verify.err).trim());
  }
  log('  ✅ 签名校验通过（deep + strict）');

  // codesign -dv 把信息写到 stderr，所以这里同时读 stdout 与 stderr
  const dv = tryRun('codesign', ['-dv', '--verbose=2', appPath]);
  const dvText = (dv.out || '') + (dv.err || '');
  const idLine = (dvText.split('\n').find(l => /^Identifier=/.test(l)) || '').trim();
  const flagLine = (dvText.split('\n').find(l => /^CodeDirectory/.test(l)) || '').trim();
  log('  ' + (idLine || 'Identifier=?'));
  if (flagLine) {
    const m = flagLine.match(/flags=0x[0-9a-f]+\([^)]*\)/i);
    if (m) log('  ' + m[0]);
  }

  return true;
}

/** electron-builder afterPack 钩子 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;

  const appName = context.packager.appInfo.productFilename + '.app';
  const appPath = path.join(context.appOutDir, appName);

  console.log(`\n  • 重新签名 ${appName}（修复「已损坏 / 恶意软件」判定）`);
  signApp(appPath, console.log);
};

module.exports.signApp = signApp;

// 允许单独调用：node scripts/sign-mac.js <path-to-app>
if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('用法：node scripts/sign-mac.js <Zanyu.app>');
    process.exit(1);
  }
  signApp(path.resolve(target));
}
