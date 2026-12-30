// Display vocabulary only. A catalog declaration cannot grant access, select
// an execution path, or claim that a tool or an account has been verified.
(function(root) {
  'use strict';

  const domainLabels = {
    business: '企业业务系统', office: '办公协同', knowledge: '知识与文件', data: '数据库与分析',
    engineering: '研发与运维', web: '网站与在线服务', services: '通用 API 与专业服务', local: '本地和内网工具',
  };
  // The upstream interface is independent of the local wrapper and host location.
  const accessLabels = {
    rest: 'REST API', http: 'HTTP API', graphql: 'GraphQL', driver: '原生驱动',
    graphql_mcp: 'GraphQL / 远程 MCP（只读）',
  };
  const actionLabels = {
    query: '查询检索', analyze: '汇总分析', edit: '新增修改',
    perform: '业务动作', deliver: '导出交付', manage: '管理与高影响操作',
  };

  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const known = (labels, key) => typeof key === 'string' && Object.hasOwn(labels, key);

  // Ignore a stale or unfamiliar classification as a whole. In particular, a
  // catalog update must not leave only its read actions visible in search.
  function describe(item) {
    const meta = item?.taxonomy;
    if (!record(meta) || Object.keys(meta).length !== 3 ||
        !['domain','access','tools'].every(key => Object.hasOwn(meta, key)) ||
        !known(domainLabels, meta.domain) || !known(accessLabels, meta.access) ||
        !record(meta.tools) || !Array.isArray(item.tools) || !item.tools.length ||
        item.tools.length !== Object.keys(meta.tools).length) return null;
    const tools = Object.create(null);
    for (const tool of item.tools) {
      const name = tool?.name;
      if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(name) ||
          Object.hasOwn(tools, name) || !Object.hasOwn(meta.tools, name) ||
          typeof tool.readOnly !== 'boolean') return null;
      const action = meta.tools[name];
      if (!known(actionLabels, action) || (!tool.readOnly && (action === 'query' || action === 'analyze'))) return null;
      tools[name] = actionLabels[action];
    }
    return Object.freeze({
      domain: domainLabels[meta.domain], access: accessLabels[meta.access],
      actions: Object.freeze([...new Set(Object.values(tools))]), tools: Object.freeze(tools),
    });
  }

  const api = Object.freeze({
    domains: Object.freeze(Object.values(domainLabels)), accesses: Object.freeze(Object.values(accessLabels)),
    actions: Object.freeze(Object.values(actionLabels)), describe,
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SoduWorkConnectorTaxonomy = api;
})(typeof window === 'object' ? window : globalThis);
