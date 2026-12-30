'use strict';

// Only the verified REST declaration supplies the path and query mapping.
function review(_tool, binding, url) {
  if (url.origin !== binding.target) throw Error('AUTH_POLICY_REQUIRED');
  return {};
}

function execute({ tool, args, get }) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) query.set(tool.http.query[key], String(value));
  return get(tool.http.path, query);
}

module.exports = { namespace: 'local-rest', enabled: () => true, keys: [], review, execute };
