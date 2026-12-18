/* =========================================================================
 * 工资条 / 五险一金 自动识别引擎单测
 * ========================================================================= */
'use strict';
global.window = global;
require('../src/csv.js');
require('../src/payslip.js');
const P = window.VLPayroll;

let pass = 0, fail = 0;
function ok(name, cond, detail) {
  cond ? pass++ : fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;

console.log('=== 纯文本工资条 ===');
const TEXT = [
  'XX科技有限公司 2025年11月工资条',
  '姓名：张三   部门：研发部   工资月份：2025-11',
  '基本工资 12000.00   岗位工资 3000.00',
  '绩效奖金 2500.00   餐费补贴 300.00',
  '应发合计 17800.00',
  '养老保险 960.00   医疗保险 240.00   失业保险 60.00',
  '住房公积金 1440.00',
  '个人所得税 835.00',
  '实发工资 14265.00'
].join('\n');

const t1 = P.parse(TEXT);
ok('纯文本可识别', t1.ok && t1.mode === 'text');
const p1 = t1.payslips[0];
ok('识别出月份 2025-11', p1.month === '2025-11', p1.month);
ok('识别公司', /XX科技有限公司/.test(p1.company), p1.company);
ok('识别姓名', p1.employee === '张三', p1.employee);
ok('识别应发 17800', near(p1.gross, 17800), String(p1.gross));
ok('识别实发 14265', near(p1.net, 14265), String(p1.net));
ok('识别个税 835', near(p1.tax, 835), String(p1.tax));
ok('识别收入项 4 个', p1.items.filter(i => i.category === 'earn').length === 4,
  JSON.stringify(p1.items.map(i => i.name)));
ok('识别养老保险个人 960', near(p1.social.find(s => s.name === '养老保险').personal, 960));
ok('识别住房公积金 1440', near(p1.social.find(s => s.name === '住房公积金').personal, 1440));
ok('个人社保合计 2700', near(p1.socialPersonal, 2700), String(p1.socialPersonal));
ok('派生一条五险一金记录', t1.contributions.length === 1 && t1.contributions[0].month === '2025-11');

console.log('\n=== 单位缴纳（个人 / 单位同列区分）===');
const t2 = P.parse([
  '2025年10月 工资条 姓名:李四',
  '单位:某某科技股份有限公司',
  '应发工资 20000',
  '养老 1600 医疗 400 失业 100 公积金 2400',
  '单位养老 3200 单位医疗 800',
  '个税 1200 实发 16700'
].join('\n'));
const p2 = t2.payslips[0];
ok('单位养老 3200 归到单位列', near(p2.social.find(s => s.name === '养老保险').company, 3200));
ok('个人养老仍为 1600', near(p2.social.find(s => s.name === '养老保险').personal, 1600));
ok('单位医疗 800', near(p2.social.find(s => s.name === '医疗保险').company, 800));
ok('单位合计 4000', near(p2.socialCompany, 4000), String(p2.socialCompany));
ok('个人合计 4500', near(p2.socialPersonal, 4500), String(p2.socialPersonal));

console.log('\n=== 只有社保明细，不是工资条 ===');
const t3 = P.parse([
  '北京市社会保险缴费明细',
  '缴费月份：2025-11',
  '缴费基数：12000.00',
  '养老保险 960.00',
  '医疗保险 240.00',
  '失业保险 60.00',
  '住房公积金 1440.00'
].join('\n'));
ok('不生成工资条', t3.ok && t3.payslips.length === 0 && t3.mode === 'text-contribution', t3.mode);
const c3 = t3.contributions[0];
ok('生成五险一金记录', !!c3 && c3.month === '2025-11');
ok('识别缴费基数 12000', near(c3.base, 12000), String(c3.base));
ok('个人合计 2700', near(c3.personalTotal, 2700), String(c3.personalTotal));

console.log('\n=== CSV 表格：多个月工资条 ===');
const CSV = [
  '月份,应发合计,养老保险,医疗保险,失业保险,工伤保险,生育保险,住房公积金,个人所得税,实发合计,单位养老,单位医疗,单位公积金',
  '2025-09,17800,960,240,60,0,0,1440,835,14265,1920,384,1440',
  '2025-10,17800,960,240,60,0,0,1440,835,14265,1920,384,1440'
].join('\n');
const t4 = P.parse(CSV);
ok('表格模式识别 2 张工资条', t4.ok && t4.mode === 'table-payslips' && t4.payslips.length === 2, t4.mode);
ok('第 1 张月份 2025-09', t4.payslips[0].month === '2025-09', t4.payslips[0].month);
ok('第 2 张月份 2025-10', t4.payslips[1].month === '2025-10');
ok('应发 17800', near(t4.payslips[0].gross, 17800));
ok('实发 14265', near(t4.payslips[0].net, 14265));
ok('个人养老 960 / 单位养老 1920',
  near(t4.payslips[0].social.find(s => s.name === '养老保险').personal, 960) &&
  near(t4.payslips[0].social.find(s => s.name === '养老保险').company, 1920));
ok('五险一金派生 2 条', t4.contributions.length === 2, String(t4.contributions.length));

console.log('\n=== CSV 表格：只有五险一金缴费明细 ===');
const CSV2 = [
  '所属月份,养老（个人）,医疗（个人）,失业（个人）,公积金（个人）,养老（单位）,医疗（单位）,失业（单位）,公积金（单位）,缴费基数,参保城市',
  '2025-09,960,240,60,1440,1920,384,60,1440,12000,北京'
].join('\n');
const t5 = P.parse(CSV2);
ok('表格模式识别五险一金', t5.ok && t5.mode === 'table-contributions' && t5.payslips.length === 0, t5.mode);
const c5 = t5.contributions[0];
ok('个人合计 2700', near(c5.personalTotal, 2700), String(c5.personalTotal));
ok('单位合计 3804', near(c5.companyTotal, 3804), String(c5.companyTotal));
ok('城市 北京', c5.city === '北京', c5.city);
ok('基数 12000', near(c5.base, 12000), String(c5.base));

console.log('\n=== 边界 ===');
ok('空文本 → 失败', P.parse('').ok === false);
ok('无关文字 → 失败', P.parse('今天天气不错，出去散步').ok === false);
ok('normalizeMonth 2025/9 → 2025-09', P.normalizeMonth('2025/9') === '2025-09', P.normalizeMonth('2025/9'));
ok('normalizeMonth 202509 → 2025-09', P.normalizeMonth('202509') === '2025-09');
ok('lastDayOfMonth 2025-02 → 2025-02-28', P.lastDayOfMonth('2025-02') === '2025-02-28', P.lastDayOfMonth('2025-02'));
ok('lastDayOfMonth 2024-02 → 2024-02-29（闰年）', P.lastDayOfMonth('2024-02') === '2024-02-29', P.lastDayOfMonth('2024-02'));
ok('toNumber 处理 ¥ / 逗号', P.toNumber('¥12,345.67') === 12345.67, String(P.toNumber('¥12,345.67')));
ok('totals 到手率', near(P.totals(p1).takeHomeRate, 14265 / 17800, 0.0001));

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
