import { packed } from './deepseek-v4-data.mjs';

const versions = new Map([
  ['molis/deepseek-flash', {
    modelVersion: 'DeepSeek-V4.1-Flash-1214',
    tokenizerVersion: '1589ebaad349c28fa53ee02584ff0b48c1728522',
    tokenizerSha256: 'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
  }],
  ['molis/deepseek-v4-pro', {
    modelVersion: 'DeepSeek-V4-Pro-0813',
    tokenizerVersion: '72e1d3230f6c080a530b0a1d46f8eb4602340597',
    tokenizerSha256: '8f9f37ca37fdc4f5fd36d5cf4d3b0e8392edb4e894fd10cc0d70b4957c8633cf',
  }],
]);

export function validTokenizer(model, evidence) {
  const expected = versions.get(model);
  return !!expected && Object.entries(expected).every(([k, v]) => evidence[k] === v);
}

const width = 131072;
const encoder = new TextEncoder();
let tables;

async function unpack() {
  const bytes = Uint8Array.from(atob(packed), ch => ch.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
    'c7354c9ab565f9fee76a20180dba092968916b054ca3b9c9633a49b9ff25929f') {
    throw new Error('V4 tokenizer data mismatch');
  }
  const ids = new Uint16Array(256);
  for (let i = 0; i < 256; i++) ids[bytes[i]] = i + 3;
  let cursor = 256;
  function nextId() {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const b = bytes[cursor++];
      value |= (b & 127) << shift;
      if (b < 128) return value;
    }
  }
  const ranks = new Map();
  for (let id = 259; id < 128000; id++) ranks.set(nextId() * width + nextId(), id);
  const [patterns, flash, pro] = JSON.parse(new TextDecoder().decode(bytes.subarray(cursor)));
  // Isolated splits preserve both the matches and the intervening substrings.
  const split = patterns.map(pattern => new RegExp('(' + pattern + ')', 'gu'));
  const added = new Map();
  for (const [model, list] of [['molis/deepseek-flash', flash], ['molis/deepseek-v4-pro', pro]]) {
    const tokens = new Set(list);
    const escaped = list.sort((a, b) => b.length - a.length).map(RegExp.escape);
    added.set(model, { tokens, split: new RegExp('(' + escaped.join('|') + ')', 'gu') });
  }
  return { ids, ranks, split, added };
}

// The pinned vocabularies assign each merged pair its rank + 259. Apply
// non-overlapping occurrences of the lowest rank left to right in one pass.
function countPiece(piece, table, budget) {
  const bytes = encoder.encode(piece);
  if (bytes.length < 2) return bytes.length;
  const ids = Uint32Array.from(bytes, b => table.ids[b]);
  let size = ids.length;
  while (size > 1) {
    budget.remaining -= size;
    if (budget.remaining < 0) throw new RangeError('V4 work limit');
    let best = Infinity;
    for (let i = 1; i < size; i++) {
      const rank = table.ranks.get(ids[i - 1] * width + ids[i]);
      if (rank < best) best = rank;
    }
    if (best === Infinity) break;
    let n = 0;
    for (let i = 0; i < size; i++) {
      if (i + 1 < size && table.ranks.get(ids[i] * width + ids[i + 1]) === best) {
        ids[n++] = best;
        i++;
      } else ids[n++] = ids[i];
    }
    size = n;
  }
  return size;
}

function count(text, model, table, budget) {
  if (!text.isWellFormed()) throw new Error('Incomplete Unicode');
  const added = table.added.get(model);
  let total = 0;
  for (const part of text.split(added.split)) {
    if (added.tokens.has(part)) {
      total++;
      continue;
    }
    let pieces = [part];
    for (const pattern of table.split) pieces = pieces.flatMap(p => p.split(pattern).filter(Boolean));
    for (const piece of pieces) total += countPiece(piece, table, budget);
  }
  return total;
}

// Only the one-turn, explicit chat template is reproducible for both versions.
// Thinking effort, server tools and richer templates need a provider receipt.
function chatInput(body) {
  const message = body?.messages?.[0];
  if (body?.thinking?.type !== 'disabled' || body.messages?.length !== 1
    || body.tools || body.response_format || body.reasoning_effort || body.tool_choice
    || message?.role !== 'user' || typeof message.content !== 'string'
    || Object.keys(message).some(k => k !== 'role' && k !== 'content')) return null;
  return '<｜begin▁of▁sentence｜><｜User｜>' + message.content + '<｜Assistant｜></think>';
}

export async function tokenizeReceived(pricing, parts, body, parsed, reportedModel) {
  const model = pricing.logical_model;
  const version = versions.get(model);
  if (!version || pricing.upstream_provider !== 'deepseek' || pricing.upstream_model !== model.slice(6)
    || (reportedModel != null && ![model, pricing.upstream_model, version.modelVersion, version.modelVersion.toLowerCase()].includes(reportedModel))
    || !parts?.some(Boolean) || parsed.status === 'COMPLETE') return null;
  const { promptTokens, cacheHitTokens, cacheMissTokens, completionTokens } = parsed.fields;
  const input = [promptTokens, cacheHitTokens, cacheMissTokens].every(f => f.state === 'MISSING')
    ? chatInput(body) : null;
  const output = completionTokens.state === 'MISSING';
  if (!input && !output) return null;
  try {
    const table = await (tables ??= unpack());
    const budget = { remaining: 4_000_000 };
    const tokens = output ? parts.reduce((n, part) => n + count(part, model, table, budget), 0) : null;
    // Literal control strings in a user message have version-specific escaping.
    const safe = input && input.length <= 131072 && !body.messages[0].content.split(table.added.get(model).split)
      .some(s => table.added.get(model).tokens.has(s));
    const prompt = safe && input.isWellFormed()
      ? count(input, model, table, budget) : null;
    return tokens || prompt ? { ...version, tokens, prompt } : null;
  } catch {
    // Integrity, runtime or resource failures never authorize an estimated debit.
    return null;
  }
}

// Keep only request-local fields, excluding transport envelopes, tool names and
// role markers. Repeated text is meaningful. Only explicit event IDs prove replay.
export function receivedContent() {
  const events = new Set();
  const fields = new Map();
  const ids = new Map();
  let length = 0;
  let invalid = false;
  function add(key, value) {
    if (typeof value !== 'string' || !value) return;
    length += value.length;
    if (length > 262144) { invalid = true; return; }
    fields.set(key, (fields.get(key) ?? '') + value);
  }
  return {
    // False means a duplicate event or no new metered content. An invalid
    // stream cannot be deduplicated reliably, so leave that case unknown.
    observe(message, eventId) {
      if (!message) return false;
      if (invalid) return;
      const before = length;
      if (eventId !== undefined && eventId !== null && eventId !== '') {
        if (events.has(eventId)) return false;
        if (events.size >= 32768 || String(eventId).length > 128) { invalid = true; return; }
        events.add(eventId);
      }
      add('reasoning', message.reasoning_content);
      add('answer', message.content);
      if (!Array.isArray(message.tool_calls)) return length > before;
      for (const [position, tool] of message.tool_calls.entries()) {
        const index = tool?.index ?? ids.get(tool?.id) ?? position;
        if (!Number.isSafeInteger(index) || index < 0 || index >= 256) { invalid = true; return; }
        if (tool?.id) {
          if (typeof tool.id !== 'string' || tool.id.length > 256 || ids.size > 256
            || (ids.has(tool.id) && ids.get(tool.id) !== index)) { invalid = true; return; }
          ids.set(tool.id, index);
        }
        add(index, tool?.function?.arguments);
      }
      return length > before;
    },
    parts() { return invalid ? [] : [...fields.values()]; },
  };
}

export function messageParts(message) {
  const received = receivedContent();
  received.observe(message);
  return received.parts();
}
