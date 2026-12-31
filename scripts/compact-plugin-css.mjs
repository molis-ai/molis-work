import { parse, rule } from 'postcss';

// Only factor an identical ancestor from every selector in adjacent rules.
// One compound per parent keeps nesting specificity equal to the original.
function ancestor(node) {
  if (node.type !== 'rule' || node.selector.includes('&') || node.selector.includes('\\')) return;
  const selectors = node.selectors;
  const prefix = /^>?[\w-]*(?:[.#][\w-]+|\[[\w-]+(?:=[\w-]+)?\])+(?=[ >])/.exec(selectors[0])?.[0];
  if (!prefix || !selectors.every(s => s.startsWith(prefix + ' ') || s.startsWith(prefix + '>'))) return;
  return prefix;
}

function groupRules(parent) {
  const rows = [...parent.nodes];
  for (let i = 0; i < rows.length;) {
    const first = rows[i++];
    if (first.type === 'atrule' && first.nodes && ['media', 'container', 'supports', 'layer'].includes(first.name)) {
      groupRules(first);
      continue;
    }
    const prefix = ancestor(first);
    if (!prefix) continue;
    const group = [first];
    while (i < rows.length && ancestor(rows[i]) === prefix) group.push(rows[i++]);
    if (group.length === 1 && first.selectors.length === 1) continue;
    const wrapper = rule({ selector: prefix, raws: { before: '', between: '', after: '' } });
    first.before(wrapper);
    for (const child of group) {
      child.selector = child.selectors.map(s => s.slice(prefix.length).trimStart()).join(',');
      wrapper.append(child);
    }
    groupRules(wrapper);
  }
}

/** Already whitespace-minified styles, only when packaging a native plugin. */
export function compactPluginCss(css) {
  const sheet = parse(css, { from: undefined });
  groupRules(sheet);
  const nested = sheet.toString();
  return nested.length < css.length ? nested : css;
}
