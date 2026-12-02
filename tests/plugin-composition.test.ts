import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePluginPresentation } from '@molis-ai/molis-work-design-system';
import { readingContract, readingNodes, readingPresentation } from './fixtures/plugin-composition.js';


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

