import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transformSync } from 'esbuild';
import { compactClientFactory, compactClientScript, poolClientLiterals } from '../scripts/client-literals.mjs';
import { compactPluginModule } from '../scripts/compact-plugin-module.mjs';

test('independent client modules preserve public methods, optional chains, writes and exact text', async () => {
  const message = '  文件「原文」 / "改行"\nそのまま 🙂  ';
  const literal = JSON.stringify(message);
  const source = transformSync(`
    "use strict";
    function update(target, _molisKey0) {
      const labels = { ${literal}: ${literal} };
      const old = target?.readCurrentSelection?.(${literal});
      if (target) {
        target.currentSelectionTitle = _molisKey0;
        target.readCurrentSelection(labels[${literal}]);
        target.currentSelectionTitle += target.readCurrentSelection(${literal});
      }
      return [old, target?.readCurrentSelection(${literal}), target?.currentSelectionTitle, _molisKey0];
    }
    const api = { update, read: value => value?.readCurrentSelection?.(${literal}) };
    export { api as default };
  `, { format: 'esm', minifyWhitespace: true, charset: 'utf8' }).code;
  const code = compactPluginModule(source);
  const minified = transformSync(source, { format: 'esm', target: 'es2022', charset: 'utf8', minify: true }).code;
  assert.ok(Buffer.byteLength(code) < Buffer.byteLength(minified));
  const { default: client } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const seen = [];
  const host = {
    currentSelectionTitle: 'A',
    readCurrentSelection(label) {
      assert.equal(this, host);
      seen.push(label);
      return this.currentSelectionTitle;
    },
  };
  assert.equal(client.read({}), undefined);
  assert.deepEqual(client.update(null, 'B'), [undefined, undefined, undefined, 'B']);
  assert.deepEqual(client.update(host, 'B'), ['A', 'BB', 'BB', 'B']);
  assert.equal(client.read(host), 'BB');
  assert.deepEqual(seen, Array(5).fill(message));
  assert.equal(compactPluginModule('export default 42;'), 'export default 42;');
  const withNamedExport = 'export const debug = true;' + source;
  assert.equal(compactPluginModule(withNamedExport), withNamedExport);
});

test('packaged local initializers keep each data attribute intact', async () => {
  const attributes = Array.from({ length: 32 }, (_, i) => 'data-calendar-recurrence-option-' + i);
  const locals = attributes.map((key, i) => 'const field' + i + '=' + JSON.stringify(key) + ';');
  const reads = attributes.map((_, i) => 'row.getAttribute(field' + i + ')');
  const source = locals.join('') + 'export default row=>[' + reads.join(',') + '];';
  const code = compactPluginModule(source);
  const baseline = transformSync(source, { format: 'esm', minify: true, target: 'es2022' }).code;
  assert.ok(Buffer.byteLength(code) < Buffer.byteLength(baseline));
  const { default: read } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const values = new Map(attributes.map((name, index) => [name, index]));
  assert.deepEqual(read({ getAttribute: name => values.get(name) }), [...values.values()]);
});

test('packaged switch labels and repeated values keep exact keys, including the default branch', async () => {
  const keys = Array.from({ length: 32 }, (_, i) => 'filter-' + i);
  const cases = keys.map((key, i) => `case "${key}":return [${i},"${key}"];`).join('');
  const source = `export default key=>{switch(key){${cases}default:return null;}}`;
  const code = compactPluginModule(source);
  assert.ok(code.length < transformSync(source, { format: 'esm', minify: true }).code.length);
  const { default: lookup } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  keys.forEach((key, i) => assert.deepEqual(lookup(key), [i, key]));
  assert.equal(lookup('filter-00'), null);
});

test('a packaged page preserves markup, interpolation order, escapes and tagged template boundaries', async () => {
  const opening = '<button type="button" class="mw-btn mw-btn--ghost" data-group="技能">';
  const row = '`' + opening + '${next()}\n  <span class="hint">${next()}</span></button>`';
  const list = '[' + Array(12).fill(row).join(',') + ',tag' + row + ',`\\`' + opening + '${next()}`]';
  const source = 'export default (next, tag) => ' + list;
  const code = compactPluginModule(source);
  assert.ok(Buffer.byteLength(code) < Buffer.byteLength(source));
  const client = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  let calls = 0;
  const rows = client.default(() => ++calls, (strings, ...values) => [strings.raw, values]);
  assert.equal(rows.pop(), '`' + opening + '27');
  assert.deepEqual(rows.pop(), [[opening, '\n  <span class="hint">', '</span></button>'], [25, 26]]);
  assert.deepEqual(rows, Array.from({ length: 12 }, (_, i) =>
    opening + (2 * i + 1) + '\n  <span class="hint">' + (2 * i + 2) + '</span></button>'));
  const page = 'globalThis.draw = function(next, tag) { return ' + list + ' }';
  const compact = compactClientScript(page);
  const render = script => vm.runInNewContext(script + ';let i=0;JSON.stringify(draw(()=>++i,(s,...v)=>[s.raw,v]))');
  assert.equal(render(compact), render(page));
  assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(transformSync(page, { minify: true, charset: 'utf8' }).code));
});

test('an installed client shares dictionary prefixes and passes each complete key and value', async () => {
  const keys = Array.from({ length: 16 }, (_, i) => `documents.confirmation.action-${i}`);
  const calls = keys.map(key => `words?.t("${key}", text)`).join(',');
  const source = transformSync(`export default (words, text) => {
    const labels = [${calls}];
    return { "documents.confirmation.first": labels[0], labels };
  };`, { format: 'esm', target: 'es2022', minify: true }).code;
  const code = compactPluginModule(source);
  assert.ok(Buffer.byteLength(code) < Buffer.byteLength(source));
  const { default: draw } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const text = '  文件 / 記録 🙂\nnext.line  ';
  const seen = [];
  const words = { t(key, value) { assert.equal(this, words); seen.push([key, value]); return key; } };
  assert.deepEqual(draw(null, text).labels, keys.map(() => undefined));
  assert.deepEqual(draw(words, text), { "documents.confirmation.first": keys[0], labels: keys });
  assert.deepEqual(seen, keys.map(key => [key, text]));
});

test('a packaged client keeps local bindings and receiver methods that share builtin names', async () => {
  const calls = Array(16).fill('host.encodeURIComponent(String(value))').join(',');
  const source = `const String = n => "标签 " + n;
    export default (host, value) => [[${calls}], encodeURIComponent(String(value)), Number(value)];`;
  const code = compactPluginModule(source);
  assert.ok(code.length < source.length);
  const { default: run } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const host = { prefix: '#', encodeURIComponent(text) { return this.prefix + text; } };
  assert.deepEqual(run(host, '05'), [Array(16).fill('#标签 05'), encodeURIComponent('标签 05'), 5]);
});

test('an already minified client shares a public key while reading the getter once per access', async () => {
  const source = 'export default e=>[e?.currentConversationTitle,e.currentConversationTitle,e.currentConversationTitle,e.currentConversationTitle,e.currentConversationTitle];';
  const code = compactPluginModule(source);
  assert.ok(code.length < source.length);
  const client = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  let reads = 0;
  assert.deepEqual(client.default({ get currentConversationTitle() { return ++reads; } }), [1, 2, 3, 4, 5]);
});

test('PCSYNC-27 pooling preserves directives, literal values, object keys, defaults and nested closures',()=>{
  const literal='repeated selector with Unicode 🙂 and quotes "';
  const quoted=JSON.stringify(literal);
  const script=`(()=>{'use strict';const padding=${JSON.stringify('x'.repeat(16000))};const _molisTextPool0=1;let result=[];for(let i=0;i<2;i++){result.push(${quoted});result.push(${quoted});}const object={${quoted}:1};function nested(value=${quoted}){return [${quoted},value,object[${quoted}]];}result.push(nested(),(function(){return this;})()===undefined,padding.length,_molisTextPool0);return result;})()`;
  const pooled=poolClientLiterals(script);
  assert.ok(pooled.includes('_molisTextPool1='));assert.ok(pooled.includes(`{${quoted}:1}`));
  assert.equal(JSON.stringify(vm.runInNewContext(pooled)),JSON.stringify(vm.runInNewContext(script)));
  assert.equal(poolClientLiterals(`(()=>{return ${quoted};})()`),`(()=>{return ${quoted};})()`,'small scopes stay untouched');
});

test('byte-based pooling preserves adjacent in and return tokens', () => {
  const padding = 'x'.repeat(10000);
  const source = `globalThis.result=(()=>{
    const padding=${JSON.stringify(padding)};
    function read(){return"message";}
    return ["message"in {message:1},"message"in {},read(),padding.length];
  })()`;
  const pooled = poolClientLiterals(source, { byBytes: true });
  assert.notEqual(pooled, source, 'the short repeated string is pooled');
  const expected = JSON.stringify([true, false, 'message', padding.length]);
  const result = script => vm.runInNewContext(script + ';\nJSON.stringify(globalThis.result)');
  for (const script of [source, pooled]) {
    assert.equal(result(script), expected);
    assert.equal(result(transformSync(script, { target: 'es2022', minify: true, charset: 'utf8' }).code), expected);
  }
  const compactor = fileURLToPath(new URL('../scripts/client-literals.mjs', import.meta.url));
  assert.equal(result(execFileSync(process.execPath, [compactor], { input: source, encoding: 'utf8' })), expected);
});

// Minified keywords may touch a string quote; replacing it with an identifier needs a token boundary.
test('pooling preserves adjacent return and typeof tokens in minified code',()=>{
  const quoted=JSON.stringify('shared repeated selector');
  const script=`(()=>{const padding=${JSON.stringify('x'.repeat(16000))};function value(){return${quoted}}return [value(),typeof${quoted},${quoted},padding.length]})()`;
  const pooled=poolClientLiterals(script);
  assert.equal(JSON.stringify(vm.runInNewContext(pooled)),JSON.stringify(vm.runInNewContext(script)));
});

test('a native plugin factory keeps its host parameter and behavior when compacted', () => {
  const key = JSON.stringify('[data-inbox-entry-results]');
  const padding = JSON.stringify('x'.repeat(1100));
  const source = `(host) => {\n(() => {const padding = ${padding}; host.receive(${key}, ${key}, ${key}, padding.length);})();\n}\n`;
  const compact = compactClientFactory(source);
  assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(source));
  const seen = [];
  vm.runInNewContext(compact)({ receive: (...args) => seen.push(...args) });
  assert.deepEqual(seen, ['[data-inbox-entry-results]', '[data-inbox-entry-results]', '[data-inbox-entry-results]', 1100]);
});

test('page bundles share long public keys without changing receivers, short circuits, writes or the prototype', () => {
  const writes = Array.from({ length: 32 }, (_, i) =>
    `result.push(value?.readCurrentSelection(${i}), value?.currentSelectionTitle, missing?.readCurrentSelection(count++));`).join('\n');
  const source = `globalThis.draw = function (_molisTextPool0, missing) {
    "use strict";
    const result = [], parent = { key: _molisTextPool0 };
    let count = 0;
    const value = {
      __proto__: parent, currentSelectionTitle: _molisTextPool0,
      readCurrentSelection(i) { return this.key + i; }
    };
    ${writes}
    value.currentSelectionTitle += '!';
    return [...result, count, value.currentSelectionTitle, delete value?.currentSelectionTitle, value.currentSelectionTitle, this];
  };`;
  const minified = transformSync(source, { target: 'es2022', minify: true, charset: 'utf8' }).code;
  const compact = compactClientScript(source);
  assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(minified));
  const context = {};
  vm.runInNewContext(compact, context);
  const draw = context.draw;
  const label = '  a.原文🙂  ';
  assert.deepEqual(Array.from(draw(label, null)), [
    ...Array.from({ length: 32 }, (_, i) => [label + i, label, undefined]).flat(), 0, label + '!', true, undefined, undefined,
  ]);
});

test('a packaged page keeps public object keys and prototype setters even when only its object literals repeat', async () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    `{ __proto__: parent, savedDocumentSelectionTitle: ${i}, "savedDocumentSelectionIndex": ${20 - i} }`);
  const source = `export default parent => [${rows.join(',')}];`;
  const baseline = transformSync(source, { format: 'esm', minify: true, target: 'es2022' }).code;
  const compact = compactPluginModule(source);
  assert.ok(Buffer.byteLength(compact) < Buffer.byteLength(baseline));
  const client = await import('data:text/javascript;base64,' + Buffer.from(compact).toString('base64'));
  const parent = { saved: true };
  const result = client.default(parent);
  assert.equal(result.length, rows.length);
  for (const [i, row] of result.entries()) {
    assert.equal(Object.getPrototypeOf(row), parent);
    assert.deepEqual({ ...row }, { savedDocumentSelectionTitle: i, savedDocumentSelectionIndex: 20 - i });
  }
});

test('compacting installed and page selectors preserves attribute names and values', async () => {
  // Installed modules also pool hyphenated attributes. Pages share dotted namespaces, leaving other selectors intact.
  const selectors = Array.from({ length: 36 }, (_, i) => `[data-workspace-picked-document-row="${i}"]`);
  selectors.push(...Array.from({ length: 48 }, (_, i) => `[data-key="example.recurrence.display.option-${i}"]`));
  const lookups = selectors.map(s => `find?.(${JSON.stringify(s)})`).join(',');
  const page = `globalThis.draw = function(find) { return [${lookups}]; };`;
  const plugin = `export default find => [${lookups}];`;
  const script = compactClientScript(page), module = compactPluginModule(plugin);
  const context = {};
  vm.runInNewContext(script, context);
  const installed = await import('data:text/javascript;base64,' + Buffer.from(module).toString('base64'));
  const elements = new Map(selectors.map((selector, index) => [selector, { index }]));
  for (const read of [context.draw, installed.default]) {
    assert.deepEqual(Array.from(read(s => elements.get(s))), [...elements.values()]);
    assert.deepEqual(Array.from(read(null)), selectors.map(() => undefined));
  }
  for (const [source, built] of [[page, script], [plugin, module]]) {
    const baseline = transformSync(source, { minify: true, target: 'es2022' }).code;
    assert.ok(Buffer.byteLength(built) < Buffer.byteLength(baseline));
  }
});
