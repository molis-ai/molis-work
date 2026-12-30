import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { transformSync } from 'esbuild';
import { isMainScript } from './script-paths.mjs';

// Each piece comes from one static part of an ordinary template. Tags can observe
// the boundaries, and escapes make cooked and source offsets differ.
function collectFragments(token, fragments) {
  const template = ts.isTemplateSpan(token.parent) ? token.parent.parent : token.parent;
  if (!ts.isTemplateExpression(template) || ts.isTaggedTemplateExpression(template.parent)
    || token.rawText !== token.text) return;
  let start = token.getStart() + 1; // skip the backtick or the closing brace
  for (const piece of token.text.split(/(?=\n|<| [a-z]+[=-])/)) {
    if (piece.length > 5) {
      const positions = fragments.get(piece) ?? [];
      positions.push(start);
      fragments.set(piece, positions);
    }
    start += piece.length;
  }
}

/** Replace repeated values and public property names inside one scope. A computed key
 * leaves the receiver, access order and spelling intact. __proto__ in an object literal
 * is a prototype setter, so it must never become a computed key. */
function poolScope(scope, { byBytes, members, sharePrefixes, names, edits, valueLiteral }) {
  const groups = new Map();
  const packaged = ts.isSourceFile(scope);
  const fragments = new Map();
  function collect(node) {
    // Keep small self-contained IIFEs (including shared controls) independent of their enclosing page.
    if (members && ts.isCallExpression(node) && ts.isParenthesizedExpression(node.expression)
      && ts.isFunctionLike(node.expression.expression) && node.getWidth() < 2048) return;
    if (packaged && ts.isTemplateLiteralToken(node)) collectFragments(node, fragments);
    const access = members && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name);
    const property = members && ts.isPropertyAssignment(node)
      && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text !== '__proto__';
    const value = ts.isStringLiteral(node) && valueLiteral(node);
    if (access || property || value) {
      const token = value ? node : node.name;
      if (token.text.length > (byBytes ? 2 : 10)) {
        // Leave ?. in front of an optional read, including a call or a delete.
        const start = access ? node.questionDotToken?.end ?? node.expression.end : token.getStart();
        const uses = groups.get(token.text) ?? [];
        uses.push({ start, end: token.end, value });
        groups.set(token.text, uses);
      }
    }
    ts.forEachChild(node, collect);
  }
  collect(scope);

  const declarations = [];
  let sequence = 0;
  const binding = value => {
    let name;
    do { name = '_molisTextPool' + sequence++; } while (names.has(name));
    declarations.push(name + '=' + value);
    return name;
  };
  // Packaged modules are installed locally. Price a prefix reference as a
  // two-byte identifier and '+', and its declaration as name, quotes and syntax.
  // Pages keep the larger margin for transfer compression.
  const referenceCost = packaged ? 3 : 5;
  const prefixOverhead = packaged ? 7 : 12;
  const prefixOf = value => {
    const dot = value.lastIndexOf('.');
    const end = dot < 0 && packaged ? value.lastIndexOf('-') : dot;
    return value.slice(0, end + 1);
  };
  // Only value expressions can become a concatenation. Property names and directives stay literal.
  const prefixes = new Map();
  if (byBytes && members && sharePrefixes) {
    for (const [value, uses] of groups) {
      const prefix = prefixOf(value);
      if (prefix.length < 2 * referenceCost || prefix === value || !uses.every(use => use.value)) continue;
      prefixes.set(prefix, (prefixes.get(prefix) ?? 0) + 1);
    }
  }
  const shared = new Map();
  // Adjacent strings with common prefixes also compress together over the wire.
  const ordered = [...groups].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  for (const [value, uses] of ordered) {
    let literal = JSON.stringify(value);
    const prefix = prefixOf(value);
    const count = prefixes.get(prefix) ?? 0;
    let literalCost = Buffer.byteLength(literal);
    if (count * (prefix.length - referenceCost) > prefix.length + prefixOverhead && uses.every(use => use.value)) {
      if (!shared.has(prefix)) shared.set(prefix, binding(JSON.stringify(prefix)));
      const suffix = JSON.stringify(value.slice(prefix.length));
      literal = shared.get(prefix) + '+' + suffix;
      literalCost = packaged ? referenceCost + Buffer.byteLength(suffix) : Buffer.byteLength(literal);
      if (uses.length === 1) {
        edits.push({ start: uses[0].start, end: uses[0].end, text: '(' + literal + ')' });
        continue;
      }
    }
    if (uses.length < (byBytes ? 2 : 3)) continue;
    // Two bytes for the minified binding, and brackets when used as a property.
    const saved = uses.reduce((n, use) => n + use.end - use.start - (use.value ? 2 : 4), -literalCost - 5);
    // Marginal wins add names and usually grow the gzip representation.
    if (byBytes && saved <= (packaged ? 2 : 6)) continue;
    const name = binding(literal);
    for (const use of uses) {
      // A quoted string may have touched an adjacent keyword such as return or in.
      edits.push({ start: use.start, end: use.end, text: use.value ? ' ' + name + ' ' : '[' + name + ']' });
    }
  }
  for (const [piece, positions] of fragments) {
    if (positions.length < 2) continue;
    const literal = JSON.stringify(piece);
    // Price the reference as a two-byte binding inside a template interpolation.
    if (positions.length * (Buffer.byteLength(piece) - 5) <= Buffer.byteLength(literal) + 7) continue;
    const text = '${' + binding(literal) + '}';
    for (const start of positions) edits.push({ start, end: start + piece.length, text });
  }
  if (!declarations.length) return;
  let position = ts.isSourceFile(scope) ? 0 : scope.getStart() + 1;
  for (const statement of scope.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    position = statement.end;
  }
  edits.push({ start: position, end: position, text: ';const ' + declarations.join(',') + ';' });
}

function identifierNames(file) {
  const names = new Set();
  function visit(node) {
    if (ts.isIdentifier(node)) names.add(node.text);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return names;
}

/** Assemble the original slices once even for the largest page. */
function applyEdits(source, edits) {
  const parts = [];
  let offset = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start || a.end - b.end)) {
    parts.push(source.slice(offset, start), text);
    offset = end;
  }
  parts.push(source.slice(offset));
  return parts.join('');
}

/** The package module has a private scope enclosing all its factories. Preserve its
 * directive prologue and only wrap it if there are keys to share. */
export function poolModuleLiterals(file, result, valueLiteral) {
  const edits = [];
  const names = identifierNames(file);
  poolScope(file, { byBytes: true, members: true, sharePrefixes: true, names, edits, valueLiteral });
  if (!edits.length) return;
  edits.push(result);
  // Local parameters let esbuild shorten repeated references. Keep the module in
  // its own scope so declarations like "const String" can still shadow a builtin.
  const builtins = ['globalThis', 'Math', 'Object', 'JSON', 'Array', 'String', 'Number', 'Promise', 'encodeURIComponent']
    .filter(name => names.has(name)).join(',');
  const factory = '(()=>{' + applyEdits(file.text, edits) + '\n})()';
  return 'export default ' + (builtins ? `((${builtins})=>${factory})(${builtins})` : factory) + ';';
}

function expressionString(node) {
  return node.parent.name !== node && node.parent.propertyName !== node && !ts.isExpressionStatement(node.parent)
    && !(ts.isCallExpression(node.parent) && node.parent.expression.kind === ts.SyntaxKind.ImportKeyword);
}

/** Keep global bindings and function parameter defaults outside the new declarations. */
export function poolClientLiterals(source, { byBytes = false, members = false, sharePrefixes = false } = {}) {
  const file = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = identifierNames(file);
  const edits = [];
  function visit(node) {
    if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body) && node.getWidth() >= (byBytes ? 1000 : 10000)) {
      poolScope(node.body, { byBytes, members, sharePrefixes, names, edits, valueLiteral: expressionString });
    } else {
      ts.forEachChild(node, visit);
    }
  }
  visit(file);
  return applyEdits(source, edits);
}

/** Preinstalled modules share keys across the entire module when they are packaged. */
export function compactClientScript(source, members = true, { sharePrefixes = true } = {}) {
  const minify = script => transformSync(script, {
    loader: 'js', target: 'es2022', charset: 'utf8', minifyWhitespace: true, minifyIdentifiers: true, minifySyntax: true, legalComments: 'none',
  }).code;
  const script = minify(source);
  const pooled = minify(poolClientLiterals(script, { byBytes: true, members, sharePrefixes }));
  return Buffer.byteLength(pooled) < Buffer.byteLength(script) ? pooled : script;
}

/** Compact the body of the factory emitted by the native plugin builds, preserving the Host's callable expression. */
export function compactClientFactory(source) {
  const start = '(host) => {\n', end = '}\n';
  if (!source.startsWith(start) || !source.endsWith(end)) throw new Error('Expected a plugin client factory');
  // Native factories are also inspected for their complete dictionary references.
  return start + compactClientScript(source.slice(start.length, -end.length), true, { sharePrefixes: false }) + end;
}

if (isMainScript(import.meta.url)) {
  const [mode, file] = process.argv.slice(2);
  if (mode === '--factory' && file) writeFileSync(file, compactClientFactory(readFileSync(file, 'utf8')));
  else if ((mode === '--module' || mode === '--script') && file) writeFileSync(file, compactClientScript(readFileSync(file, 'utf8'), mode === '--script'));
  else if (mode === undefined) process.stdout.write(compactClientScript(readFileSync(0, 'utf8')));
  else throw new Error('Usage: client-literals.mjs [--factory|--module|--script <path>]');
}
