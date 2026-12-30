'use strict';

// The page supplies its own dataset. It never loads the host ledger or the
// expected results used by the test runner. Product keys survive reordering.
const products = {
  atlas: {
    label: '星图',
    rows: [
      [301, '待处理', '2026-12-14', '交付一组', '导入进度未更新'],
      [302, '处理中', '2026-12-18', '研发二组', '筛选后列表闪烁'],
      [303, '待验证', '2026-12-20', '验证一组', '日期边界重复计数'],
      [304, '已关闭', '2026-12-13', '交付二组', '空结果占位缺失'],
      [305, '待处理', '2026-12-21', '研发三组', '切换视图后选中项未清空'],
    ],
  },
  nova: {
    label: '新星',
    rows: [
      [401, '已驳回', '2026-12-16', '研发四组', '通知合并请求'],
      [402, '已关闭', '2026-12-17', '验证二组', '列表宽度超限'],
    ],
  },
};
function selectAccount() {
  const intro = element('section');
  intro.dataset.login = '';
  intro.append(element('h1', '选择合成账号'),
    element('p', '仅在本机模拟两种产品权限，不需要账号或密码。'));
  for (const subject of ['A', 'B']) {
    const name = subject === 'A' ? 'A　两个产品 · 完整样例范围' : 'B　一个产品 · 部分缺陷';
    intro.append(button('login-' + subject.toLowerCase(), name, () => inspect(subject)));
  }
  main.replaceChildren(intro);
}

function inspect(subject) {
  const bar = element('section');
  const identity = element('strong', '合成账号 ' + subject);
  identity.dataset.subject = subject;
  bar.append(element('h1', '缺陷列表'), identity,
    button('switch', '切换账号', () => inspect(subject === 'A' ? 'B' : 'A')),
    button('logout', '退出', selectAccount));
  const controls = element('nav');
  controls.setAttribute('aria-label', '列表筛选');
  const container = element('article');
  const guide = element('aside', '从浏览器的扩展菜单打开 SoduWork，核对账号、产品、状态和页码。每次只核对当前页。');
  main.replaceChildren(bar, controls, container, guide);
  let product = 'atlas', filter = 'all';
  const choose = (key, value, label) => {
    const control = button(key + '-' + value, label, () => {
      if (key === 'product') product = value;
      else filter = value;
      show(1);
    });
    controls.append(control);
  };
  choose('product', 'atlas', '星图');
  if (subject === 'A') choose('product', 'nova', '新星');
  choose('filter', 'all', '所有状态');
  choose('filter', 'active', '待处理和处理中');

  function show(page) {
    for (const control of controls.children) {
      control.setAttribute('aria-pressed', String(['product-' + product, 'filter-' + filter].includes(control.id)));
    }
    const source = products[product];
    const scope = element('div');
    scope.className = 'selection';
    for (const [key, value, text] of [
      ['product', product, '产品 · ' + source.label],
      ['filter', filter, '状态 · ' + (filter === 'all' ? '所有状态' : '待处理和处理中')],
      ['page', page, '第 ' + page + ' 页'],
    ]) {
      const marker = element('span', text);
      marker.dataset[key] = value;
      scope.append(marker);
    }
    const filtered = source.rows.filter(([key, state]) =>
      (subject === 'A' || [302, 303, 305].includes(key)) &&
      (filter === 'all' || state === '待处理' || state === '处理中'));
    const rows = filtered.slice((page - 1) * 3, page * 3).map(([id, ...rest]) => ['BUG-' + id, ...rest]);
    const body = element('div');
    body.append(makeTable('normal', rows));
    container.replaceChildren(scope, body);
    if (rows.length === 0) {
      container.append(element('p', '暂无数据', 'status'));
      return;
    }
    const footer = element('footer', '本页 ' + rows.length + ' 条');
    if (filtered.length > 3) {
      const pager = button('page', page === 1 ? '下一页' : '上一页', () => show(page === 1 ? 2 : 1));
      pager.setAttribute('aria-label', pager.textContent);
      footer.append(pager);
    }
    container.append(footer);
  }
  show(1);
}

selectAccount();
