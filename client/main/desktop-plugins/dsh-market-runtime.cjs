'use strict';

// Loaded only by the dedicated native extension worker. Let the installed
// harness resolve package peers, patch order, service injection and disposal.
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');

async function launch(root) {
  const load = file => import(pathToFileURL(path.join(root, file)).href);
  const official = name => load('node_modules/@deepseek-ai/dsh-' + name + '/lib/index.js');
  const [{ runProfile }, { loadLayeredEnv }, { parameterSchemaSpecToJsonSchema }] =
    await Promise.all([load('lib/profile-boot.js'), official('app-boot'), official('tools')]);
  const environment = loadLayeredEnv('dsh');
  const run = profile => runProfile({ profile, environment, args: [], patchFiles: [] });
  // Build a clean reference with this exact DSH version. Its built-in tools
  // (shell, edits, host jobs, etc.) must never become extension grants.
  const reference = 'soduwork-reference-' + randomUUID();
  const dir = path.join(process.env.DSH_HOME, 'profiles', reference);
  await fs.mkdir(dir, { recursive: true });
  let base;
  const excluded = new Set();
  try {
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({
      private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
    }));
    await fs.writeFile(path.join(dir, 'cordis.patch.yml'), '[]\n');
    base = await run(reference);
    for (const item of base.ctx.get('tools').getAll()) excluded.add(item.name);
  } finally {
    await base?.ctx.fiber.dispose();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }

  const { ctx } = await run('soduwork');
  const dispose = () => ctx.fiber.dispose();
  try {
    const registry = ctx.get('tools');
    const bindings = new Map();
    const tools = [];
    for (const tool of registry.getAll()) {
      if (excluded.has(tool.name) || !/^[a-zA-Z0-9][\w.-]{0,63}$/.test(tool.name)) continue;
      // A bundle may also register session-only tools or change the root
      // registry. Only individually addressable JSON tools are portable.
      try {
        const inputSchema = parameterSchemaSpecToJsonSchema(tool.parameters || {});
        if (Buffer.byteLength(JSON.stringify(inputSchema)) > 16384) continue;
        bindings.set(tool.name, tool);
        tools.push({ name: tool.name, inputSchema, description: String(tool.description || '').slice(0, 512) });
      } catch { /* Unsupported schemas remain available to native DSH consumers. */ }
    }
    return {
      tools, dispose,
      async invoke({ name, args }, signal) {
        if (!bindings.has(name) || registry.get(name) !== bindings.get(name)) throw Error('Tool changed');
        signal.throwIfAborted();
        // Go through the native execution pipeline, including its guards and
        // restrictions. No fabricated Agent or session and no direct execute().
        const batch = await registry.execute({ signal, calls: [
          { type: 'tool_call', id: randomUUID(), name, arguments: args },
        ] });
        const result = batch.results[0]?.result;
        if (!result || result.isError) throw Error('Extension rejected the call');
        return { value: result.value ?? result.content?.filter(b => b.type === 'text').map(b => b.text).join('\n') };
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

module.exports = { launch };
