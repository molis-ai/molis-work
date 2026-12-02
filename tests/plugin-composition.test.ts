import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePluginPresentation } from '@molis-ai/molis-work-design-system';
import { readingContract, readingNodes, readingPresentation } from './fixtures/plugin-composition.js';
import { chinesePagePacks, withPagePacks } from "./fixtures/page-text-packs.js";

test('presentation references all parts exactly once and cannot acquire operations or scripts', () => {
  assert.equal(validatePluginPresentation(readingPresentation, readingNodes, readingContract), readingPresentation);
  const invalid = (change: (value: any) => void, reason: RegExp) => { const copy = structuredClone(readingPresentation); change(copy); assert.throws(() => validatePluginPresentation(copy, readingNodes, readingContract), reason); };
  invalid(p => p.pages[0].layout.children.pop(), /遗漏/);
  invalid(p => p.pages[0].layout.children.push({ part: 'notes' }), /重复/);
  invalid(p => p.pages[0].layout.children[0] = { part: 'other-page' }, /跨页/);
  invalid(p => p.parts.editor.kind = 'table', /不支持组件/);
  invalid(p => p.parts.editor.detail = true, /详情/);
  invalid(p => p.parts.notes.onclick = 'fetch("/secret")', /不支持属性/);
  invalid(p => p.version = 99, /版本/);
  invalid(p => p.parts.remove.emphasis = 'primary', /最多一个主操作/);
});

test('UI composition cannot hide a selected record action behind a second reading mode, wherever the layout is read', () => withPagePacks("zh", chinesePagePacks(), () => {
  const contract = structuredClone(readingContract), parts = readingNodes.map(({ kind: _kind, ...plan }) => structuredClone(plan));
  contract.operations.push({ id: 'notes.read', kind: 'query', input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    output: { type: 'object', properties: { title: { type: 'string' }, text: { type: 'string' } } }, effects: {}, examples: [], errors: [] });
  contract.pages[0]!.regions[0]!.operationIds.push('notes.read');
  parts.push({ id: 'reader', pageId: 'home', regionId: 'main', intent: 'description', purpose: '读取选中摘记的全文', props: { titleField: 'title', textField: 'text' },
    read: { operationId: 'notes.read', input: { id: { source: 'selection', componentId: 'notes', field: 'id' } } } });
  const presentation = structuredClone(readingPresentation);
  presentation.pages[0]!.layout = { layout: 'stack', children: parts.map(part => ({ part: part.id })) };
  assert.throws(() => validatePluginPresentation(presentation, parts, contract), /已有独立正文 reader/, 'the shared reader refuses it: an installed package is read by the same rule (N38)');
  presentation.parts.notes!.detail = false;
  assert.doesNotThrow(() => validatePluginPresentation(presentation, parts, contract), 'without collection detail the separate reader is the only reading mode');
}));
