"""Parse and validate structured delivery receipt blocks in pull request bodies.

A pull request targeting main declares its roadmap delivery outcome once inside
an HTML comment outside fenced or inline code:

    <!-- delivery
    # status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）
    item: 91-3
    status: done
    note: 助理流式回答、任务板与输入合入，CUI-14～23 验收通过
    -->

Use `<!-- delivery\nnone\n-->` for PRs whose title or branch mentions a delivery
code but should not update roadmap progress.
"""

import re

VALID_STATUSES = {'done', 'partial', 'followup'}
ALLOWED_KEYS = {'item', 'status', 'note', 'parts'}
BLOCK_RE = re.compile(r'<!--\s*delivery(?:\s*\r?\n|\s+)(.*?)-->', re.S | re.I)
KEY_LINE_RE = re.compile(r'^([A-Za-z_][A-Za-z0-9_]*)\s*[:：]\s*(.*)$')
INLINE_COMMENT_RE = re.compile(r'\s+#.*$')
PLACEHOLDER_RE = re.compile(r'<[^>\n]+>')
TEMPLATE_NOTE_PREFIX = '一句话说明本次交付'
FENCE_RE = re.compile(r'^\s*(`{3,}|~{3,})')
PARA_BREAK_RE = re.compile(r'\r?\n[ \t]*\r?\n')
BACKTICK_RUN_RE = re.compile(r'`+')


class ReceiptError(ValueError):
    """Raised when a delivery receipt block is malformed or violates schema."""


def strip_fenced_code(text):
    """Return text with Markdown fenced code blocks removed."""
    if not text:
        return ''
    out = []
    fence_char = None
    fence_len = 0
    for line in text.splitlines(keepends=True):
        match = FENCE_RE.match(line)
        if fence_char is None:
            if match:
                token = match.group(1)
                fence_char, fence_len = token[0], len(token)
            else:
                out.append(line)
        else:
            stripped = line.lstrip()
            if stripped.startswith(fence_char * fence_len) and not stripped.strip(fence_char + ' \t\r\n'):
                fence_char, fence_len = None, 0
    return ''.join(out)


def _strip_inline_comment(raw):
    return INLINE_COMMENT_RE.sub('', raw).strip()


def _split_parts(raw):
    cleaned = _strip_inline_comment(raw)
    if cleaned.startswith('[') and cleaned.endswith(']'):
        cleaned = cleaned[1:-1].strip()
    if not cleaned:
        return []
    parts = [token.strip().strip('`"\'') for token in re.split(r'[,，、\s]+', cleaned) if token.strip()]
    return list(dict.fromkeys(p for p in parts if p))


def _parse_section(lines):
    fields = {}
    current_key = None
    for raw in lines:
        if raw.startswith((' ', '\t')) and current_key is not None:
            continuation = raw.strip()
            if continuation:
                fields[current_key] = (fields[current_key] + ' ' + continuation).strip()
            continue
        match = KEY_LINE_RE.match(raw.strip())
        if not match:
            raise ReceiptError(f'无法识别回执行「{raw.strip()}」，应为 key: value 格式')
        key = match.group(1).lower()
        value = match.group(2).strip()
        if key not in ALLOWED_KEYS:
            raise ReceiptError(f'回执不支持字段 {key!r}（仅允许 {sorted(ALLOWED_KEYS)}）')
        if key in fields:
            raise ReceiptError(f'同一条回执重复填写了字段 {key!r}')
        fields[key] = value
        current_key = key

    item = _strip_inline_comment(fields.get('item', '')).strip('`')
    status = _strip_inline_comment(fields.get('status', '')).strip('`').lower()
    note = fields.get('note', '').strip()
    parts_raw = fields.get('parts', '')

    if not item or PLACEHOLDER_RE.search(item):
        raise ReceiptError('回执缺少有效的 item（如 item: 91-3）')
    if not status or PLACEHOLDER_RE.search(status):
        raise ReceiptError(f'交付项 {item} 缺少有效的 status（可选 done / partial / followup）')
    if status not in VALID_STATUSES:
        raise ReceiptError(f'交付项 {item} 的 status {status!r} 无效，仅允许 done / partial / followup')
    if note.startswith(TEMPLATE_NOTE_PREFIX):
        raise ReceiptError(f'交付项 {item} 的 note 仍是模板占位文案，请填写真实说明')

    parts = _split_parts(parts_raw) if parts_raw else []
    if parts and status != 'partial':
        raise ReceiptError(f'交付项 {item} 只有 status: partial 时才可填写 parts')
    if status in ('partial', 'followup') and not note:
        raise ReceiptError(f'交付项 {item} 为 {status} 时必须填写 note（说明已做与剩余，或跟进内容）')

    return {'item': item, 'status': status, 'note': note, 'parts': parts}


def _find_closing_backticks(text, start, count, limit):
    """Return end index of the matching backtick run of exact length `count`, or -1."""
    for match in BACKTICK_RUN_RE.finditer(text, start, limit):
        if match.end() - match.start() == count:
            return match.end()
    return -1


def extract_receipt_blocks(text):
    """Extract raw delivery receipt bodies outside fenced blocks and inline code spans."""
    cleaned = strip_fenced_code(text or '')
    blocks = []
    pos = 0
    length = len(cleaned)
    while pos < length:
        next_tick = cleaned.find('`', pos)
        next_comment = cleaned.find('<!--', pos)
        if next_comment == -1:
            break
        if next_tick != -1 and next_tick < next_comment:
            end_tick = next_tick
            while end_tick < length and cleaned[end_tick] == '`':
                end_tick += 1
            count = end_tick - next_tick
            para = PARA_BREAK_RE.search(cleaned, end_tick)
            limit = para.start() if para else length
            close_end = _find_closing_backticks(cleaned, end_tick, count, limit)
            pos = close_end if close_end != -1 else end_tick
            continue
        match = BLOCK_RE.match(cleaned, next_comment)
        if match:
            blocks.append(match.group(1))
            pos = match.end()
        else:
            pos = next_comment + 4
    return blocks


def parse_receipts(body):
    """Parse delivery receipts from a PR body.

    Returns {'present': bool, 'opt_out': bool, 'entries': list[dict]}.
    Raises ReceiptError if a block exists but is malformed.
    """
    blocks = extract_receipt_blocks(body or '')
    if not blocks:
        return {'present': False, 'opt_out': False, 'entries': []}

    opt_out = False
    entries = []
    seen_items = set()

    for block in blocks:
        lines = [line.rstrip() for line in block.splitlines()
                 if line.strip() and not line.lstrip().startswith('#')]
        if not lines:
            raise ReceiptError('交付回执块不能为空，请填写 item/status 或写 none')
        if len(lines) == 1 and lines[0].strip().lower() == 'none':
            opt_out = True
            continue
        sections = [[]]
        for line in lines:
            if line.strip() == '---':
                sections.append([])
            else:
                sections[-1].append(line)
        non_empty = [section for section in sections if section]
        if not non_empty:
            raise ReceiptError('交付回执块缺少有效条目')
        for section in non_empty:
            entry = _parse_section(section)
            norm = entry['item'].lower()
            if norm in seen_items:
                raise ReceiptError(f'同一个 PR 的回执重复声明了交付项 {entry["item"]}')
            seen_items.add(norm)
            entries.append(entry)

    if opt_out and entries:
        raise ReceiptError('交付回执不能同时包含 none 与交付记录')

    return {'present': True, 'opt_out': opt_out, 'entries': entries}


def resolve_delivery_item(raw_item, anchors, owners, aliases, codes=None):
    """Resolve a delivery code, display.code, alias, or anchor to a single canonical anchor."""
    key = raw_item.strip().lower()
    if key in anchors:
        return key
    if codes and key in codes:
        candidates = codes[key]
        if len(candidates) == 1:
            return next(iter(candidates))
        if len(candidates) > 1:
            raise ReceiptError(f'交付项 {raw_item!r} 对应多个锚点 {sorted(candidates)}，请改写精确编号或锚点')
    candidates = owners.get(key) or aliases.get(key) or ()
    if len(candidates) == 1:
        return next(iter(candidates))
    if len(candidates) > 1:
        raise ReceiptError(f'交付项 {raw_item!r} 对应多个锚点 {sorted(candidates)}，请改写精确编号或锚点')
    raise ReceiptError(f'路线书中不存在交付项 {raw_item!r}')


def format_receipt_template(item_code, parts=()):
    """Render a copyable delivery receipt block for prompts and gate errors."""
    lines = [
        '<!-- delivery',
        '# status 可选：done（已合入）| partial（部分合入）| followup（已合入后的小修/文档）',
        f'item: {item_code}',
        'status: done',
    ]
    if parts:
        lines.append(f'# 仅 status: partial 且下游只等指定分片时取消下一行注释（可选：{", ".join(parts)}）')
        lines.append(f'# parts: {", ".join(parts)}')
    lines.extend([
        'note: 本次完成内容（partial 时写清剩余项）',
        '-->',
    ])
    return '\n'.join(lines)
