'use strict';

function draft() {
  return {
    template: 'app', key: 'page-read-fixture', name: 'Reader', description: 'Synthetic package',
    version: '1.0.0', instructions: 'Show reviewed rows',
    ui: { contributions: [{ id: 'main', title: 'Reader', slot: 'workspace.navigation',
      source: { type: 'package', entry: 'ui/index.html', bridge: { version: 1, capabilities: ['connector.read'] } } }] },
    resources: [{ path: 'ui/index.html', kind: 'ui', encoding: 'base64',
      content: Buffer.from('<!doctype html><title>Reader</title><script src="sdk.js"></script>').toString('base64') },
    { path: 'ui/sdk.js', kind: 'ui', encoding: 'base64',
      content: require('node:fs').readFileSync(require.resolve('../../sdk/soduwork-app.js')).toString('base64') }],
  };
}
module.exports = { draft };
