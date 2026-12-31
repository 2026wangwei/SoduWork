'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=['../../core/connector-setup.js', 'connector-config.js','connector-auth.js','connector-editor.js','panels-capability-editors.js'].map(f=>fs.readFileSync(path.join(__dirname,'../components/panels/'+f),'utf8')).join('\n');
function setup(initial, options = {}) {
 const template={key:'connector-test',name:'Test service',configurable:true,permissions:[],officialDocs:['https://example.com/docs'],limitations:[],tools:[{name:'read'}],connectionFields:[{key:'TENANT',label:'Tenant',required:true},{key:'TOKEN',label:'Token',secret:true,required:true},{key:'ALLOW_WRITES',label:'Write',type:'boolean'}]};
 const doc={createElement(tag){return {tag,children:[],textContent:'',append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},get innerHTML(){return this.textContent+this.children.map(n=>'<'+n.tag+'>'+n.innerHTML+'</'+n.tag+'>').join('')},set innerHTML(x){this.textContent=x;this.children=[]}};}};
 const nodes=new Map(),notices=[],calls={save:0,probe:0,preflight:0,catalog:0,state:0,close:0,render:0,onSaved:0};
 let html='',saved,owner='owner-a',revision=0;
 const decode=s=>s.replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&amp;/g,'&');
 const layer={hidden:false,isConnected:true,querySelector:s=>nodes.get(s)||null,querySelectorAll:s=>s==='[data-connector-field]'?[...nodes.values()].filter(x=>x.dataset.connectorField):s==='#capModalBody input, #capModalBody textarea, #capModalBody select'?[...nodes.values()].filter(x=>x.tag==='input'||x.tag==='textarea'||x.tag==='select'):[...nodes.values()]};
 function open(_title,_sub,body,foot){
  revision++;layer.hidden=false;nodes.clear();html=body+foot;
  for(const m of html.matchAll(/<(input|button|textarea|div|select)\b([^>]*)(?:>([^<]*))?/g)){
   const attrs=m[2],id=/id="([^"]+)"/.exec(attrs)?.[1],key=/data-connector-field="([^"]+)"/.exec(attrs)?.[1];if(!id&&!key)continue;
   nodes.set(id?'#'+id:'field:'+key,{...doc.createElement(m[1]),ownerDocument:doc,tag:m[1],disabled:/ disabled/.test(attrs),value:decode(/value="([^"]*)"/.exec(attrs)?.[1]||m[3]||''),checked:/ checked/.test(attrs),type:/type="([^"]*)"/.exec(attrs)?.[1],dataset:{connectorField:key},events:{},focus(){},addEventListener(e,fn){const prev=this.events[e];this.events[e]=prev?function(...args){prev.apply(this,args);return fn.apply(this,args);}:fn;}});
  }for(const n of nodes.values())Object.defineProperty(n,'innerHTML',{get(){return this.textContent+this.children.map(c=>'<'+c.tag+'>'+c.innerHTML+'</'+c.tag+'>').join('')},set(x){this.textContent=x;this.children=[]}});return layer;
 }
 const window={crypto:require('node:crypto')};vm.runInNewContext(source,{window,Set,Array,Object,JSON,URL,setTimeout:fn=>fn()});
 if (options.observePolicy) {
   const config = window.SoduWorkConnectorConfig;
   const scopes = config.databaseScopes;
   config.databaseScopes = { ...scopes, grants(id, policy) {
     options.observePolicy(policy);
     return scopes.grants(id, policy);
   } };
 }
 if(options.database){
   const def=require('../../skills/mcp-tools/connectors/providers/'+options.database+'.json');
   Object.assign(template,{key:'connector-'+def.id,template:{command:'soduwork-connector',args:[def.id]},
    setup:options.legacy ? undefined : def.setup,connectionFields:def.fields,...options.template});
 }
 const directQuery=layer.querySelector;
 layer.querySelector=selector=>directQuery(selector)||nodes.get('field:'+/^\[data-connector-field="([^"]+)"\]$/.exec(selector)?.[1])||null;
 const data={mcpTemplates:[template]};
 const api={
  taskStorageKey:()=>owner,
  saveMyMcpServer:async (row,original)=>{calls.save++;saved=[row];calls.original=original;return options.save?options.save([row]):{personal:[row]};},
  capabilityCatalog:async()=>{calls.catalog++;return options.catalog?options.catalog():data;},
  preflightMyMcpServer:async spec=>{calls.preflight++;return options.preflight?options.preflight(spec):{ok:true};},
  probeMyMcpServer:async spec=>{calls.probe++;return options.probe?options.probe(spec):{ok:true,tools:['read'],toolCount:1,authenticationTested:true};},
 };
 const ctx={api,h:s=>String(s??'').replace(/&/g,'&amp;').replace(/"/g,'&quot;'),say:s=>notices.push(s),errorText:(e,f)=>e.message||f,
  openModal:open,closeModal(){calls.close++;revision++;layer.hidden=true;},viewRevision:()=>revision,
  load(){},render(){calls.render++;},mcp:{personal:initial?[initial]:[]},companyMcp:new Set(),data,
  setState(mcp,data){calls.state++;ctx.mcp=mcp;ctx.data=data;}};
 function reopen(value=initial){window.SoduWorkCapabilityEditors.create(ctx).openMcpEditor(value,value?null:template,{onSaved(...args){calls.onSaved++;return options.onSaved?.(...args);}});}
 reopen();
 if(!initial&&!options.database){nodes.get('field:TENANT').value='company';nodes.get('field:TOKEN').value='private-token';}
 return {nodes,layer,calls,api,reopen,get saved(){return saved;},get html(){return html;},get notice(){return notices.at(-1)||'';},
  close:()=>ctx.closeModal(),leave(){revision++;},switchOwner(){owner='owner-b';},
  change(id,value,event='input'){const node=nodes.get(id);if(node.type==='checkbox')node.checked=value;else node.value=value;node.events[event]?.call(node);},
  async click(id){const node=nodes.get(id);await node.events.click.call(node);}};
}
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return{promise,resolve,reject};}
async function settle(){await new Promise(resolve=>setImmediate(resolve));}

for (const [database,key,expected] of [['postgres','PG_PORT','5432'],['mysql','MYSQL_PORT','3306'],
  ['mongodb','MONGO_PORT','27017'],['redis','REDIS_PORT','6379']]) test(database+' shows its declared editable port next to the host',()=>{
  const f=setup(null,{database}), basic=f.html.split('<details')[0];
  assert.ok(basic.includes('data-connector-field="'+key+'"'));
  assert.equal(f.nodes.get('field:'+key).value,expected);
});
for (const [database,prefix] of [['postgres','PG'],['mysql','MYSQL'],['mongodb','MONGO']]) test(database+' saves and restores the per-connection TLS opt-out',async()=>{
 const env={[`${prefix}_HOST`]:'db.example.invalid',[`${prefix}_DATABASE`]:'fixture',[`${prefix}_USER`]:'reader',[`${prefix}_PASSWORD`]:'••••••••'};
 const initial={id:'db',name:database,templateKey:'connector-'+database,type:'stdio',env};
 const f=setup(initial,{database});
 assert.equal(f.nodes.get('field:DISABLE_TLS').checked,true);
 assert.ok(f.html.split('<details')[0].includes('使用 TLS'));
 assert.equal(f.nodes.has('field:LOCAL_TLS'),false);
 f.change('field:DISABLE_TLS',false);await f.click('#capMcpSave');
 assert.equal(f.saved[0].env.DISABLE_TLS,'true');
 f.reopen(f.saved[0]);assert.equal(f.nodes.get('field:DISABLE_TLS').checked,false);
});
test('the TLS switch preserves legacy loopback settings and can require TLS on the same host',async()=>{
 const env={PG_HOST:'localhost',PG_DATABASE:'fixture',PG_USER:'reader',PG_PASSWORD:'••••••••',DISABLE_TLS:'false'};
 const f=setup({id:'db',name:'local',templateKey:'connector-postgres',type:'stdio',env},{database:'postgres'});
 assert.equal(f.nodes.get('field:DISABLE_TLS').checked,false);
 await f.click('#capMcpSave');
 assert.equal(f.saved[0].env.LOCAL_TLS,undefined);
 assert.equal(f.saved[0].env.DISABLE_TLS,'false');
 f.reopen(f.saved[0]);f.change('field:DISABLE_TLS',true);await f.click('#capMcpSave');
 assert.equal(f.saved[0].env.LOCAL_TLS,'true');
 assert.equal(f.saved[0].env.DISABLE_TLS,'false');
 f.reopen(f.saved[0]);assert.equal(f.nodes.get('field:DISABLE_TLS').checked,true);
 f.change('field:DISABLE_TLS',false);await f.click('#capMcpSave');
 assert.equal(f.saved[0].env.LOCAL_TLS,undefined);
 assert.equal(f.saved[0].env.DISABLE_TLS,'true');
});
test('removing a CA from a legacy local connection keeps encryption enabled',async()=>{
 const env={PG_HOST:'127.0.0.1',PG_DATABASE:'fixture',PG_USER:'reader',PG_PASSWORD:'••••••••',TLS_CA_PEM:'fixture-ca'};
 const f=setup({id:'db',name:'local',templateKey:'connector-postgres',type:'stdio',env},{database:'postgres'});
 assert.equal(f.nodes.get('field:DISABLE_TLS').checked,true);
 f.change('field:TLS_CA_PEM','');await f.click('#capMcpSave');
 assert.equal(f.saved[0].env.LOCAL_TLS,'true');
 assert.equal(f.saved[0].env.DISABLE_TLS,'false');
});
test('Redis preserves custom ports, masked ACL credentials and explicit remote TLS choices on retry',async()=>{
 const env={REDIS_HOST:'cache.example.invalid',REDIS_PORT:'16379',REDIS_USER:'reader',REDIS_PASSWORD:'••••••••',REDIS_TLS:'false',REDIS_DB:'0'};
 const f=setup({id:'local',name:'Cache',templateKey:'connector-redis',type:'stdio',env},{database:'redis'});
 assert.equal(f.nodes.get('field:REDIS_TLS').checked,false);
 await f.click('#capMcpSave');for(const [key,value] of Object.entries(env))assert.equal(f.saved[0].env[key],value);
});
test('invalid Redis settings block probes, while an empty port restores the visible catalog default',async()=>{
 const f=setup(null,{database:'redis'}); f.change('field:REDIS_HOST','cache.example.invalid');
 f.change('field:REDIS_PORT','65536');await f.click('#capMcpCheck');assert.equal(f.calls.preflight,0);
 f.change('field:REDIS_PORT','');f.change('field:REDIS_TLS',false);f.change('field:REDIS_CA_PEM','ca');await f.click('#capMcpCheck');assert.equal(f.calls.probe,0);
 assert.equal(f.nodes.get('field:REDIS_PORT').value,'6379');
 f.change('field:REDIS_CA_PEM','');f.change('field:REDIS_USER','reader');await f.click('#capMcpCheck');assert.equal(f.calls.probe,0);
 f.change('field:REDIS_USER','');await f.click('#capMcpSave');assert.equal(f.saved[0].env.REDIS_TLS,'false');assert.equal(f.saved[0].env.REDIS_PORT,'6379');
});

test('editing legacy grants reads only policy controls and preserves the connection on save', async () => {
  const provider = require('../../skills/mcp-studio/references/connectors.json').find(item => item.id === 'postgres');
  const seen = [];
  const env = { PG_HOST: 'db.invalid', PG_DATABASE: 'shop', PG_USER: 'writer', PG_PASSWORD: 'private-fixture',
    ALLOW_WRITES: 'true', PG_INSERT_TABLES: 'orders', READ_TABLES: 'orders' };
  const row = { id: 'db', name: 'Reports', type: 'stdio', templateKey: 'connector-postgres',
    enabledTools: ['read_rows', 'insert_row'], env };
  const f = setup(row, { database: provider.id, template: { connectionFields: provider.fields, tools: provider.tools },
    observePolicy: policy => seen.push({ ...policy }) });
  const input = f.nodes.get('field:PG_PASSWORD');
  const original = input.value;
  Object.defineProperty(input, 'value', { configurable: true, get() { throw Error('Credential read during scope update'); } });
  f.change('field:PG_INSERT_TABLES', 'invoices', 'change');
  Object.defineProperty(input, 'value', { configurable: true, writable: true, value: original });
  assert.ok(seen.length);
  await f.click('#capMcpSave');
  assert.equal(f.saved[0].env.PG_PASSWORD, env.PG_PASSWORD);
  assert.equal(f.saved[0].env.PG_INSERT_TABLES, 'invoices');
  assert.ok(f.saved[0].enabledTools.includes('insert_row'));
  for (const policy of seen) {
    assert.equal(policy.PG_INSERT_TABLES, 'invoices');
    assert.equal(policy.READ_TABLES, 'orders');
    assert.equal(policy.ALLOW_WRITES, 'true');
    assert.equal(Object.keys(policy).some(key => key.startsWith('PG_') && key !== 'PG_INSERT_TABLES'), false);
  }
});

test('the SQLite editor keeps split grants separate from legacy and copied scopes', async () => {
  const provider = require('../../skills/mcp-studio/references/connectors.json').find(item => item.id === 'sqlite');
  const options = { database: provider.id, template: { connectionFields: provider.fields, tools: provider.tools,
    providerId: provider.id } };
  const f = setup(null, options);
  for (const field of ['DATA_WRITE_SCOPE', 'SQLITE_INSERT_TABLES']) assert.equal(f.nodes.has('field:' + field), false);
  f.change('field:SQLITE_PATH', '/tmp/fixture.db');
  f.change('#capMcpEnabledTools', 'read_rows');
  f.change('field:ALLOW_WRITES', true, 'change');
  f.change('field:DATA_INSERT_SCOPE', 'orders', 'change');
  f.change('field:DATA_UPDATE_SCOPE', 'orders', 'change');
  await f.click('#capMcpSave');
  const [saved] = f.saved;
  assert.deepEqual(Array.from(saved.enabledTools), ['read_rows', 'database_change']);
  assert.equal(saved.env.DATA_INSERT_SCOPE, 'orders');
  assert.equal(saved.env.DATA_UPDATE_SCOPE, 'orders');
  assert.equal(Object.hasOwn(saved.env, 'DATA_DELETE_SCOPE'), false);
  const copy = setup({ ...saved, storage: 'hub' }, options);
  assert.equal(copy.nodes.get('field:DATA_UPDATE_SCOPE').value, '');
  assert.equal(copy.nodes.get('field:ALLOW_WRITES').checked, false);
  const old = setup({ ...saved, env: { SQLITE_PATH: '/tmp/fixture.db', ALLOW_WRITES: 'true', DATA_WRITE_SCOPE: 'orders' } }, options);
  assert.equal(old.nodes.get('field:DATA_WRITE_SCOPE').value, 'orders');
  old.change('field:DATA_UPDATE_SCOPE', 'orders', 'change');
  await old.click('#capMcpSave');
  assert.equal(old.calls.preflight, 0);
  assert.equal(old.calls.save, 0);
  assert.match(old.nodes.get('#capMcpProbe').innerHTML, /旧版写入范围/);
  old.change('field:DATA_WRITE_SCOPE', '', 'change');
  await old.click('#capMcpSave');
  assert.equal(old.saved[0].env.DATA_UPDATE_SCOPE, 'orders');
  assert.ok(!old.saved[0].env.DATA_WRITE_SCOPE);
});

test('SQLite file changes clear SQL, legacy and split write grants while keeping restrictions', async () => {
  const provider = require('../../skills/mcp-studio/references/connectors.json').find(item => item.id === 'sqlite');
  const options = { database: provider.id, template: { connectionFields: provider.fields, tools: provider.tools,
    providerId: provider.id } };
  for (const grants of [{ DATA_DELETE_SCOPE: '*', SCHEMA_WRITE_SCOPE: '*' },
    { DATA_WRITE_SCOPE: '*', SQLITE_INSERT_TABLES: '*' }]) {
    const row = { id: 'db', name: 'Reports', type: 'stdio', templateKey: 'connector-sqlite',
      enabledTools: ['read_rows', 'database_change', 'query_sql'],
      env: { SQLITE_PATH: '/source.db', READ_TABLES: 'orders', SQL_QUERY_TABLES: 'orders', ALLOW_WRITES: 'true', ...grants } };
    const edit = setup(row, options);
    edit.change('field:SQLITE_PATH', '/target.db');
    await edit.click('#capMcpSave');
    const [saved] = edit.saved;
    assert.equal(saved.env.SQLITE_PATH, '/target.db');
    assert.equal(saved.env.READ_TABLES, 'orders');
    assert.equal(saved.env.ALLOW_WRITES, 'false');
    assert.deepEqual([...saved.enabledTools], ['read_rows']);
    for (const key of ['SQL_QUERY_TABLES', ...Object.keys(grants)]) assert.ok(!saved.env[key], key);
  }
});

test('SQLite editor synchronizes optional SQL access and drops it when copying or changing files', async () => {
  const provider = require('../../skills/mcp-studio/references/connectors.json').find(item => item.id === 'sqlite');
  const options = { database: provider.id, template: { connectionFields: provider.fields, tools: provider.tools,
    providerId: provider.id } };
  const f = setup(null, options);
  f.change('field:SQLITE_PATH', '/fixture.db');
  f.change('#capMcpEnabledTools', 'read_rows');
  f.change('field:READ_TABLES', 'items,products');
  for (const bad of ['*', 'sqlite_schema', 'other']) {
    f.change('field:SQL_QUERY_TABLES', bad);
    await f.click('#capMcpSave');
    assert.equal(f.calls.preflight, 0);
    assert.match(f.nodes.get('#capMcpProbe').innerHTML, /读取范围/);
  }
  f.change('field:SQL_QUERY_TABLES', 'items');
  f.change('#capMcpDisabledTools', 'query_sql');
  await f.click('#capMcpSave');
  assert.equal(f.calls.preflight, 0);
  f.change('#capMcpDisabledTools', '');
  await f.click('#capMcpSave');
  const [saved] = f.saved;
  assert.deepEqual(Array.from(saved.enabledTools), ['read_rows', 'query_sql']);
  assert.equal(saved.env.SQL_QUERY_TABLES, 'items');
  assert.equal(saved.env.ALLOW_WRITES, 'false');
  const edited = setup(saved, options);
  edited.change('#capMcpName', 'Other name');
  await edited.click('#capMcpSave');
  assert.equal(edited.saved[0].env.SQL_QUERY_TABLES, 'items');
  const migrated = setup({ ...saved, env: { SQLITE_PATH: '/new.db', READ_TABLES: 'items' } }, options);
  migrated.change('#capMcpName', 'Imported');
  await migrated.click('#capMcpSave');
  assert.deepEqual([...migrated.saved[0].enabledTools], ['read_rows']);
  assert.equal(migrated.saved[0].env.SQL_QUERY_TABLES, undefined);
  const stale = setup(saved, { ...options, template: { ...options.template,
    connectionFields: provider.fields.filter(field => field.key !== 'SQL_QUERY_TABLES'),
    tools: provider.tools.filter(tool => tool.name !== 'query_sql') } });
  assert.match(stale.notice, /更新 Hub/);
  assert.equal(stale.calls.save, 0);
  for (const action of ['copy', 'path', 'off']) {
    const next = setup(action === 'copy' ? { ...saved, storage: 'hub' } : saved, options);
    if (action === 'path') next.change('field:SQLITE_PATH', '/other.db');
    if (action === 'off') next.change('field:SQL_QUERY_TABLES', '');
    assert.equal(next.nodes.get('field:SQL_QUERY_TABLES').value, '');
    await next.click('#capMcpSave');
    assert.deepEqual(Array.from(next.saved[0].enabledTools), ['read_rows']);
    assert.equal(Object.hasOwn(next.saved[0].env, 'SQL_QUERY_TABLES'), false);
  }
  const only = setup({ ...saved, enabledTools: ['query_sql'] }, options);
  only.change('field:SQL_QUERY_TABLES', '');
  await only.click('#capMcpSave');
  assert.equal(only.calls.preflight, 0);
  assert.match(only.nodes.get('#capMcpProbe').innerHTML, /query_sql/);
});

for (const [database, prefix] of [['mysql', 'MYSQL'], ['postgres', 'PG']]) {
  const provider = require('../../skills/mcp-studio/references/connectors.json').find(item => item.id === database);
  const options = { database, template: { connectionFields: provider.fields, tools: provider.tools, providerId: database } };
  const env = { [prefix + '_HOST']: 'db.invalid', [prefix + '_DATABASE']: 'store', [prefix + '_USER']: 'reader',
    [prefix + '_PASSWORD']: '••••', ALLOW_WRITES: 'false', SQL_QUERY_TABLES: 'items',
    READ_TABLES: database === 'postgres' ? 'public.items' : 'items' };
  const row = { id: 'db', name: 'Reports', type: 'stdio', templateKey: 'connector-' + database,
    enabledTools: ['read_rows', 'query_sql'], env };

  test(database + ' editor requires separate read-only SQL access and enforces its scope and tool filter', async () => {
    const f = setup(row, options);
    assert.match(f.html, /只读账号/);
    f.change('field:ALLOW_WRITES', true, 'change');
    await f.click('#capMcpSave');
    assert.match(f.nodes.get('#capMcpProbe').innerHTML, /独立的只读数据库账号/);
    f.change('field:ALLOW_WRITES', false, 'change');
    for (const name of ['*', 'outside', database === 'postgres' ? 'finance.items' : 'public.items']) {
      f.change('field:SQL_QUERY_TABLES', name);
      await f.click('#capMcpSave');
      assert.match(f.nodes.get('#capMcpProbe').innerHTML, /读取范围/);
    }
    f.change('field:SQL_QUERY_TABLES', 'items');
    f.change('#capMcpDisabledTools', 'query_sql');
    await f.click('#capMcpSave');
    assert.equal(f.calls.preflight, 0);
    f.change('#capMcpDisabledTools', '');
    f.change('#capMcpName', 'Renamed');
    await f.click('#capMcpSave');
    assert.equal(f.saved[0].env.SQL_QUERY_TABLES, 'items');
    assert.deepEqual([...f.saved[0].enabledTools], row.enabledTools);
    const stale = setup(row, { database, template: { tools: provider.tools.filter(tool => tool.name !== 'query_sql') } });
    assert.match(stale.notice, /更新 Hub/);
    const only = setup({ ...row, enabledTools: ['query_sql'] }, options);
    only.change('field:SQL_QUERY_TABLES', '');
    await only.click('#capMcpSave');
    assert.equal(only.calls.preflight, 0);
    assert.match(only.nodes.get('#capMcpProbe').innerHTML, /query_sql/);
    if (database === 'mysql') {
      const system = setup({ ...row, env: { ...env, MYSQL_DATABASE: 'sys' } }, options);
      await system.click('#capMcpSave');
      assert.equal(system.calls.preflight, 0);
      assert.match(system.nodes.get('#capMcpProbe').innerHTML, /系统数据库/);
    }
  });

  test(database + ' editor clears SQL on revoke, copy, import or target changes and keeps ordinary read limits', async () => {
    for (const [action, value] of Object.entries({ HOST: 'new.invalid', PORT: '4444', USER: 'other', DATABASE: 'other',
      off: '', copy: '', import: '' })) {
      let initial = row;
      if (action === 'copy') initial = { ...row, storage: 'hub' };
      if (action === 'import') initial = { ...row, env: { ...env, SQL_QUERY_TABLES: undefined } };
      const f = setup(initial, options);
      if (action === 'off') f.change('field:SQL_QUERY_TABLES', '');
      if (value) f.change('field:' + prefix + '_' + action, value);
      if (action === 'copy' || value) f.change('field:' + prefix + '_PASSWORD', 'new-pass');
      assert.equal(f.nodes.get('field:SQL_QUERY_TABLES').value, '');
      await f.click('#capMcpSave');
      const [saved] = f.saved;
      assert.deepEqual([...saved.enabledTools], ['read_rows']);
      assert.equal(saved.env.READ_TABLES, env.READ_TABLES);
      assert.equal(saved.env.ALLOW_WRITES, 'false');
      assert.equal(Object.hasOwn(saved.env, 'SQL_QUERY_TABLES'), false);
    }
  });
}

test('one connection action validates and enables, while writes stay off',async()=>{
 const f=setup();assert.match(f.html,/type="password"/);assert.equal(f.nodes.has('#capMcpEnabled'),false);assert.equal(f.nodes.has('#capMcpApprove'),false);assert.equal(f.nodes.get('field:ALLOW_WRITES').checked,false);
 f.nodes.get('field:TENANT').value='company';f.nodes.get('field:TOKEN').value='private-token';
 await f.click('#capMcpSave');assert.equal(f.saved[0].env.TOKEN,'private-token');assert.equal(f.saved[0].env.ALLOW_WRITES,'false');assert.equal(f.saved[0].enabled,true);assert.equal(f.calls.probe,1);assert.equal(f.calls.preflight,1);assert.match(f.saved[0].id,/^[0-9a-f-]{36}$/);assert.equal(f.calls.original,null);
});
test('editing rehydrates the catalog and preserves masked credential and write permission',async()=>{
 const f=setup({id:'one',name:'saved',type:'stdio',templateKey:'connector-test',canEdit:true,env:{TOKEN:'••••••••',TENANT:'company',ALLOW_WRITES:'true'},enabled:true});
 assert.equal(f.nodes.get('field:TOKEN').value,'••••••••');assert.equal(f.nodes.get('field:ALLOW_WRITES').checked,true);
 await f.click('#capMcpSave');assert.equal(f.saved[0].env.ALLOW_WRITES,'true');assert.equal(f.saved[0].env.TENANT,'company');assert.equal(f.calls.original.id,'one');assert.equal(f.calls.original.env.TOKEN,'••••••••');
});
test('connector editor enables the existing disabled connection on save',async()=>{
 const f=setup({id:'disabled',name:'saved',type:'stdio',templateKey:'connector-test',canEdit:true,
   env:{TOKEN:'••••••••',TENANT:'company'},enabled:false});
 assert.match(f.html,/启用并连接/);
 await f.click('#capMcpSave');
 assert.equal(f.saved[0].id,'disabled');
 assert.equal(f.saved[0].enabled,true);
 assert.equal(f.calls.probe,1);
});
test('a saved connection blocked by Hub policy is not advertised as usable', async () => {
 let completion;
 const f=setup(null,{
   save:async personal=>({ok:true,personal,warning:'untrusted server text'}),
   onSaved:(_result,status,available)=>{completion={status,available};},
 });
 await f.click('#capMcpSave');
 assert.equal(f.saved[0].enabled,true);
 assert.match(f.notice,/管理员尚未开放 mcp-tools/);
 assert.doesNotMatch(f.notice,/直接使用|untrusted/);
 assert.deepEqual(completion,{status:f.notice,available:false});
});
test('tool list validation does not claim vendor authorization or successful business use',async()=>{
 const f=setup(null,{probe:async()=>({ok:true,tools:['read'],authenticationTested:false})});await f.click('#capMcpCheck');assert.match(f.nodes.get('#capMcpProbe').innerHTML,/业务授权尚未验证/);
 await f.click('#capMcpSave');assert.match(f.notice,/业务授权待验证/);
});

for(const ending of ['success','failure'])test('late save '+ending+' never closes or refreshes a replacement dialog',async()=>{
 const wait=deferred(),f=setup(null,{save:()=>wait.promise});
 const pending=f.click('#capMcpSave');await settle();f.close();f.reopen();f.change('field:TENANT','new-draft');
 const current=f.nodes.get('#capMcpSave');if(ending==='success')wait.resolve({personal:[]});else wait.reject(Error('old-error'));await pending;
 assert.equal(f.layer.hidden,false);assert.equal(f.nodes.get('#capMcpSave'),current);assert.equal(f.nodes.get('field:TENANT').value,'new-draft');
 assert.equal(f.calls.close,1);assert.equal(f.calls.state,0);assert.equal(f.calls.catalog,0);assert.equal(f.calls.render,0);assert.equal(f.calls.onSaved,0);assert.equal(f.notice,'');
});
for(const exit of ['closed','replaced','account','navigation'])test('late preflight after '+exit+' never starts device probing',async()=>{
 const wait=deferred(),f=setup(null,{preflight:()=>wait.promise});
 const pending=f.click('#capMcpCheck');if(exit==='closed')f.close();else if(exit==='replaced')f.reopen();else if(exit==='account')f.switchOwner();else f.leave();
 const current=f.nodes.get('#capMcpProbe'),before=current.innerHTML;wait.resolve({ok:true});await pending;
 assert.equal(f.calls.probe,0);assert.equal(current.innerHTML,before);
});
test('changing configuration invalidates pending probe and stale response cannot replace a newer result',async()=>{
 const old=deferred(),fresh=deferred();let n=0;const f=setup(null,{probe:()=>++n===1?old.promise:fresh.promise});
 const first=f.click('#capMcpCheck');await settle();
 f.change('field:TOKEN','new-token');assert.equal(f.nodes.get('#capMcpCheck').disabled,false);
 assert.match(f.nodes.get('#capMcpProbe').innerHTML,/配置已更新/);
 const second=f.click('#capMcpCheck');await settle();fresh.resolve({tools:['new_tool'],toolCount:1});await second;
 const shown=f.nodes.get('#capMcpProbe').innerHTML;old.reject(Error('old-probe-error'));await first;
 assert.equal(f.calls.probe,2);assert.equal(f.nodes.get('#capMcpProbe').innerHTML,shown);assert.match(shown,/连接配置已就绪/);
});
test('configuration fingerprint catches programmatic changes even without an input event',async()=>{
 const wait=deferred(),f=setup(null,{preflight:()=>wait.promise});
 const pending=f.click('#capMcpCheck');await settle();f.nodes.get('field:TOKEN').value='changed-without-event';wait.resolve({ok:true});await pending;
 assert.equal(f.calls.probe,0);assert.equal(f.nodes.get('#capMcpCheck').disabled,false);assert.match(f.nodes.get('#capMcpProbe').innerHTML,/配置已更新/);
});
test('explicit negative probe response is not displayed as successful discovery',async()=>{
 const f=setup(null,{probe:async()=>({ok:false,error:'rejected'})});await f.click('#capMcpCheck');
 assert.match(f.nodes.get('#capMcpProbe').innerHTML,/rejected/);assert.match(f.nodes.get('#capMcpProbe').className,/bad/);
 assert.equal(f.nodes.get('#capMcpCheck').disabled,false);
});
test('late catalog refresh after saving cannot overwrite another dialog or resume old plugin flow',async()=>{
 const wait=deferred(),f=setup(null,{catalog:()=>wait.promise});
 const pending=f.click('#capMcpSave');await settle();assert.equal(f.calls.state,1);assert.equal(f.calls.close,1);
 f.reopen();f.change('field:TENANT','new-draft');wait.resolve({mcpTemplates:[]});await pending;
 assert.equal(f.calls.state,1);assert.equal(f.calls.render,0);assert.equal(f.calls.onSaved,0);assert.equal(f.layer.hidden,false);
 assert.equal(f.nodes.get('field:TENANT').value,'new-draft');
});
test('save runs once on rapid clicks, locks submitted fields and still allows closing',async()=>{
 const wait=deferred(),f=setup(null,{save:()=>wait.promise});
 const one=f.click('#capMcpSave'),two=f.click('#capMcpSave');await settle();assert.equal(f.calls.save,1);assert.equal(f.nodes.get('field:TOKEN').disabled,true);
 assert.equal(f.nodes.get('#capModalCancel').disabled,false);wait.resolve({personal:[]});await Promise.all([one,two]);
 assert.equal(f.calls.close,1);assert.equal(f.calls.render,1);assert.equal(f.calls.onSaved,1);
});
test('failed save keeps the current draft and unlocks fields for a safe retry',async()=>{
 let n=0;const f=setup(null,{save:async rows=>{if(++n===1)throw Error('save-failed');return{personal:rows};}});
 f.change('field:TENANT','company');await f.click('#capMcpSave');
 assert.equal(f.layer.hidden,false);assert.equal(f.nodes.get('field:TENANT').value,'company');assert.equal(f.nodes.get('field:TOKEN').disabled,false);
 assert.equal(f.nodes.get('#capMcpSave').disabled,false);const submittedId=f.saved[0].id;await f.click('#capMcpSave');assert.equal(f.saved[0].id,submittedId);assert.equal(f.calls.save,2);assert.equal(f.calls.onSaved,1);
});
test('catalog failure after committed save states that save succeeded instead of suggesting resubmission',async()=>{
 const f=setup(null,{catalog:async()=>{throw Error('catalog-unavailable');}});await f.click('#capMcpSave');
 assert.equal(f.calls.save,1);assert.equal(f.calls.state,1);assert.equal(f.calls.close,1);assert.match(f.notice,/连接已经保存/);assert.equal(f.calls.onSaved,1);
});
test('changing account while saving cannot apply old account state or notification',async()=>{
 const wait=deferred(),f=setup(null,{save:()=>wait.promise});
 const pending=f.click('#capMcpSave');await settle();f.switchOwner();wait.resolve({personal:[]});await pending;
 assert.equal(f.calls.state,0);assert.equal(f.calls.close,0);assert.equal(f.notice,'');
});
test('pending probe cannot update replacement dialog or bypass connection checks',async()=>{
 const wait=deferred(),f=setup(null,{probe:()=>wait.promise});
 const probe=f.click('#capMcpCheck');await settle();await f.click('#capMcpSave');f.reopen();
 const current=f.nodes.get('#capMcpProbe'),before=current.innerHTML;wait.resolve({tools:['old_tool'],toolCount:1});await probe;
 assert.equal(current.innerHTML,before);assert.equal(f.calls.save,0);
});

test('post-save continuation failure does not claim that the committed connection was lost',async()=>{
 const f=setup(null,{onSaved:async()=>{throw Error('next-step-failed');}});
 await f.click('#capMcpSave');assert.equal(f.calls.save,1);assert.equal(f.calls.onSaved,1);assert.match(f.notice,/连接已保存/);assert.match(f.notice,/next-step-failed/);
});
test('connect cannot bypass a pending check, and draft save does not probe or enable',async()=>{
 const wait=deferred(),f=setup(null,{probe:()=>wait.promise});
 const probe=f.click('#capMcpCheck');await settle();await f.click('#capMcpSave');assert.equal(f.calls.save,0);
 wait.resolve({ok:false,error:'needs-auth'});await probe;await f.click('#capMcpDraft');
 assert.equal(f.calls.save,1);assert.equal(f.saved[0].enabled,false);assert.equal(f.calls.probe,1);
});
test('failed business authorization never saves or enables the connector',async()=>{
 const f=setup(null,{probe:async()=>({ok:false,connectionState:'needs_auth',error:'授权已失效'})});
 await f.click('#capMcpSave');assert.equal(f.calls.save,0);assert.equal(f.nodes.get('field:TOKEN').value,'private-token');
 assert.equal(f.nodes.get('field:TOKEN').disabled,false);assert.match(f.nodes.get('#capMcpProbe').innerHTML,/授权已失效/);
});
test('missing required credentials are focused without any remote calls',async()=>{
 const f=setup();f.change('field:TOKEN','');await f.click('#capMcpSave');assert.equal(f.calls.preflight,0);assert.equal(f.calls.probe,0);assert.equal(f.calls.save,0);
});

test('an unfamiliar reviewed database can choose TLS and port fields without field-name conventions', async () => {
  const template = {
    key:'connector-demo', template:{command:'soduwork-connector',args:['demo']},
    connectionFields:[
      {key:'NODE',label:'Host',secret:false,required:true},
      {key:'SOCKET',label:'Port',secret:false,default:'4321'},
      {key:'ENCRYPT',label:'Encrypted',type:'boolean',secret:false},
    ],
    setup:{kind:'database',host:'NODE',port:'SOCKET',tls:{mode:'enable',key:'ENCRYPT'}},
  };
  const f = setup(null,{database:'postgres',template});
  assert.equal(f.nodes.get('field:ENCRYPT').checked,true);
  assert.equal(f.nodes.get('field:SOCKET').value,'4321');
  f.change('field:NODE','demo.invalid');
  f.change('field:ENCRYPT',false);
  await f.click('#capMcpSave');
  assert.deepEqual({...f.saved[0].env},{NODE:'demo.invalid',SOCKET:'4321',ENCRYPT:'false'});
});
test('a malformed declaration cannot enter the generic editor', () => {
  for (const template of [{template:undefined}, {setup:{kind:'database',tls:{mode:'enable',key:'PG_PASSWORD'}}},
    {setup:{kind:'database',auth:{mode:'required',password:'PG_HOST'}}}]) {
    const f = setup(null,{database:'postgres',template});
    assert.match(f.notice,/连接器目录不可用/);
    assert.equal(f.nodes.size,0);
  }
});
test('HTTP database switches preserve the endpoint and reject plaintext with a CA', async () => {
  const f = setup(null,{database:'clickhouse'});
  f.change('field:CH_DATABASE','orders');
  f.change('field:CH_URL','https://db.invalid:9440');
  assert.equal(f.nodes.get('#capMcpEndpointTls').hidden,false);
  assert.equal(f.nodes.get('#capMcpScheme').checked,true);
  f.change('#capMcpScheme',false);
  assert.equal(f.nodes.get('field:CH_URL').value,'http://db.invalid:9440');
  f.change('field:TLS_CA_PEM','fixture-ca');
  await f.click('#capMcpSave');
  assert.equal(f.calls.preflight,0);
  f.change('field:TLS_CA_PEM','');
  await f.click('#capMcpSave');
  assert.equal(f.saved[0].env.CH_URL,'http://db.invalid:9440');
  assert.equal(f.saved[0].env.DISABLE_TLS,undefined);
});
test('a local-only HTTP policy hides the switch for remote endpoints and rejects manual downgrades', async () => {
  const f = setup(null,{database:'s3'});
  f.change('field:S3_REGION','us-east-1');
  f.change('field:S3_ACCESS_KEY_ID','test-key-id');
  f.change('field:S3_SECRET_ACCESS_KEY','test-secret');
  f.change('field:S3_ENDPOINT','https://storage.invalid:9000');
  assert.equal(f.nodes.get('#capMcpEndpointTls').hidden,true);
  f.change('#capMcpScheme',false);
  assert.equal(f.nodes.get('field:S3_ENDPOINT').value,'https://storage.invalid:9000');
  f.change('field:S3_ENDPOINT','http://storage.invalid:9000');
  await f.click('#capMcpSave');
  assert.equal(f.calls.preflight,0);
  f.change('field:S3_ENDPOINT','https://127.0.0.1:9000');
  assert.equal(f.nodes.get('#capMcpEndpointTls').hidden,false);
  f.change('#capMcpScheme',false);
  await f.click('#capMcpSave');
  assert.equal(f.saved[0].env.S3_ENDPOINT,'http://127.0.0.1:9000');
});
