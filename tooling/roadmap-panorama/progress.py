"""Attach delivery progress to canonical roadmap deliveries.

Progress comes from structured records only (decision 85 retired the #1743
claim board; decision 90 forbids reading our own prose back with patterns):

- reference/delivery-status.json stores the historical baseline and manual
  overrides (paused, no longer needed);
- merged PRs into main after the receipt cutoff settle progress automatically
  from their structured `<!-- delivery ... -->` receipt block (no per-PR edit
  to delivery-status.json required);
- the merged PR list from GitHub confirms every baseline PR really reached main;
- open PRs whose branch or title names a delivery mark it in progress (unless
  they explicitly declare `<!-- delivery\nnone\n-->`).

A delivery without a record or merged receipt is unclaimed. A baseline record
whose PRs did not reach main, or a merged PR with a malformed receipt block,
is shown as needing verification instead of being trusted.
"""

import json
import re
from collections import defaultdict
from pathlib import Path

from receipts import ReceiptError, parse_receipts, resolve_delivery_item

STATUS_FILE = 'reference/delivery-status.json'
# Recorded states; 实施中/待评审 come from open PRs, 待核实 from a failed check.
RECORDED = {'已合入', '部分合入', '暂停', '无需处理', '待认领'}
NEEDS_PRS = {'已合入', '部分合入'}
NEEDS_NOTE = {'部分合入', '暂停', '无需处理'}
DELIVERY_ID = (
    r'(?:[0-9]+[a-z]?|srv-[0-9]+|rel-[0-9]+)-'
    r'(?:[0-9]+[a-z]?(?:[/-][0-9]+)?|[a-z]+(?:-[0-9]+)?)'
)
SINGLE_ITEM_GATE = r'(?:57|76|90|rel-5|srv-1)'


def evidence(state, note, source, prs=(), who=''):
    return {'s': state, 'note': note, 'source': source, 'prs': [str(n) for n in prs], 'who': who}


def keys_for(batch, item):
    title = item.get('t', '')
    explicit = re.match(r'^`(' + DELIVERY_ID + r')`', title, re.I)
    # The first chosen anchor can be an historical number, e.g. REL-2-FINAL,
    # and 62-4B-1 shares its anchor with the older, broader 62-4B.
    if explicit:
        return {explicit[1].lower()}
    if title.startswith('`') and re.match(r'^`(?:\d+[A-Z]?|REL-\d+|SRV-\d+)-', title, re.I):
        return set()
    return {batch.lower() + '-' + str(item['id']).lower()}


def own_pr_keys(pr):
    title = pr.get('title', '')
    branch = pr.get('branch', '')
    # Branch and PR titles are written by people opening the PR (third-party text
    # for this generator). Only the leading delivery id counts, so a number that
    # names a prerequisite elsewhere in the title never claims the delivery.
    id_or_gate = f'(?:{DELIVERY_ID}|{SINGLE_ITEM_GATE})'
    patterns = (
        (branch, r'^(?:(?:lane|gate|batch|codex|claude|feat|fix)/)+(?:batch-)?(' + id_or_gate + r')(?=$|[-/_])'),
        (title, r'^(?:(?:feat|fix|refactor|chore|perf|test|docs|gate)\(|\[|第?\s*)(?:batch[ /-]+)?('
         + id_or_gate + r')(?=\)|\]|\s|[：:·])'),
    )
    return {match[1].lower() for text, pattern in patterns if (match := re.match(pattern, text, re.I))}


def index_deliveries(batches):
    """Build anchor, canonical owner, display.code, and alias lookup tables across all batches."""
    anchors = {}
    owners = defaultdict(set)
    codes = defaultdict(set)
    aliases = defaultdict(set)
    for batch in batches:
        for item in batch['items']:
            anchor = item['anchor']
            anchors[anchor] = item
            for key in keys_for(batch['id'], item):
                owners[key].add(anchor)
            display = item.get('display') or {}
            if display.get('code'):
                codes[display['code'].lower()].add(anchor)
            for key in display.get('aliases', ()):
                aliases[key.lower()].add(anchor)
    return anchors, owners, aliases, codes


def match_pr_anchor(pr, owners, aliases, codes=None):
    """Return the unique canonical anchor owned by pr's branch/title, or None."""
    keys = own_pr_keys(pr)
    if len(keys) != 1:
        return None
    key = next(iter(keys))
    candidates = owners.get(key) or (codes.get(key) if codes else None) or aliases.get(key, ())
    return next(iter(candidates)) if len(candidates) == 1 else None


def allowed_parts_for(item):
    display = item.get('display', {})
    return set(display.get('aliases', [])) - {display.get('code')}


def load_records(roadmap_dir, items):
    path = Path(roadmap_dir) / STATUS_FILE
    records = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}
    problems = []
    for anchor, record in records.items():
        state = record.get('s')
        if anchor not in items:
            problems.append(f'{anchor}: 路线书没有这个交付锚点')
        if state not in RECORDED:
            problems.append(f'{anchor}: 状态 {state!r} 不在 {sorted(RECORDED)}')
        if state in NEEDS_PRS and not record.get('prs'):
            problems.append(f'{anchor}: {state} 需要列出合入 main 的 PR')
        if state in NEEDS_NOTE and not record.get('note'):
            problems.append(f'{anchor}: {state} 需要写明说明')
        if not all(type(n) is int and n > 0 for n in record.get('prs', [])):
            problems.append(f'{anchor}: prs 只能是 PR 编号')
        parts = record.get('parts', [])
        aliases = allowed_parts_for(items.get(anchor, {}))
        if not isinstance(parts, list) or any(not isinstance(code, str) or code not in aliases for code in parts):
            problems.append(f'{anchor}: parts 只能列出本行已完成的分片编号')
        extra = set(record) - {'s', 'prs', 'note', 'parts'}
        if extra:
            problems.append(f'{anchor}: 不认识的字段 {sorted(extra)}')
    if problems:
        raise ValueError(f'{STATUS_FILE} 有 {len(problems)} 处问题：\n' + '\n'.join(problems))
    return records


def _append_pr(prs, number):
    s = str(number)
    if s not in prs:
        prs.append(s)


def _join_distinct_note(existing, addition):
    base = (existing or '').strip()
    extra = (addition or '').strip()
    if not extra:
        return base
    if not base:
        return extra
    segments = [segment.strip() for segment in base.split('；') if segment.strip()]
    if extra in segments or extra == base:
        return base
    return f'{base}；{extra}'


def _is_open_pr_opted_out(pr):
    body = pr.get('body') or ''
    if not body:
        return False
    try:
        return parse_receipts(body)['opt_out']
    except ReceiptError:
        return False


def _apply_merged_receipts(states, baseline_prs, anchors, owners, aliases, codes, merged_receipts, merged, verify_baseline):
    ordered = sorted(merged_receipts, key=lambda pr: (pr.get('mergedAt') or '', int(pr['number'])))
    for pr in ordered:
        number = int(pr['number'])
        if verify_baseline and number not in merged:
            continue
        if not verify_baseline and not pr.get('mergedAt'):
            continue
        fallback = match_pr_anchor(pr, owners, aliases, codes)
        try:
            parsed = parse_receipts(pr.get('body') or '')
        except ReceiptError as err:
            if fallback and fallback in states:
                cur = states[fallback]
                _append_pr(cur['prs'], number)
                cur['s'] = '待核实'
                cur['parts'] = []
                cur['note'] = f'已合入 PR #{number} 的交付回执有误：{err}。用 gh pr edit {number} 修正即可，无需重开 PR。'
            continue

        if parsed['opt_out']:
            continue

        if parsed['entries']:
            resolved_entries = []
            seen_anchors = set()
            dup_error = None
            for entry in parsed['entries']:
                try:
                    anchor = resolve_delivery_item(entry['item'], anchors, owners, aliases, codes)
                except ReceiptError as err:
                    if fallback and fallback in states:
                        cur = states[fallback]
                        _append_pr(cur['prs'], number)
                        cur['s'] = '待核实'
                        cur['parts'] = []
                        cur['note'] = f'已合入 PR #{number} 的交付回执有误：{err}。用 gh pr edit {number} 修正即可，无需重开 PR。'
                    resolved_entries = None
                    break
                if anchor in seen_anchors:
                    dup_error = f'同一个 PR 的回执重复指向同一交付锚点 {anchor}'
                    break
                seen_anchors.add(anchor)
                resolved_entries.append((anchor, entry))

            if dup_error:
                target = fallback if (fallback and fallback in states) else (resolved_entries[0][0] if resolved_entries else None)
                if target:
                    cur = states[target]
                    _append_pr(cur['prs'], number)
                    cur['s'] = '待核实'
                    cur['parts'] = []
                    cur['note'] = f'已合入 PR #{number} 的交付回执有误：{dup_error}。用 gh pr edit {number} 修正即可，无需重开 PR。'
                continue
            if resolved_entries is None:
                continue

            for anchor, entry in resolved_entries:
                if number in baseline_prs[anchor]:
                    continue

                cur = states[anchor]
                allowed = allowed_parts_for(anchors[anchor])
                invalid_parts = [p for p in entry['parts'] if p not in allowed]
                if invalid_parts:
                    _append_pr(cur['prs'], number)
                    cur['s'] = '待核实'
                    cur['parts'] = []
                    bad = '、'.join(invalid_parts)
                    cur['note'] = f'已合入 PR #{number} 的交付回执 parts 含未知分片 {bad}。用 gh pr edit {number} 修正即可。'
                    continue

                _append_pr(cur['prs'], number)
                action = entry['status']
                note = entry['note']

                # Preserve 待核实 until the broken baseline / earlier receipt is fixed.
                if cur['s'] == '待核实':
                    suffix = f'#{number} {note}' if note else f'#{number} 已合入'
                    cur['note'] = (cur['note'] + '；' if cur['note'] else '') + suffix
                    continue

                if cur['s'] in ('暂停', '无需处理'):
                    if note:
                        cur['note'] = (cur['note'] + '；' if cur['note'] else '') + f'#{number} {note}'
                    continue

                if action == 'done':
                    cur['s'] = '已合入'
                    cur['note'] = note or cur['note'] or f'随 #{number} 合入 main'
                    cur['parts'] = []
                elif action == 'partial':
                    if cur['s'] == '已合入':
                        cur['note'] = (cur['note'] + '；' if cur['note'] else '') + f'#{number} 后续：{note}'
                    else:
                        cur['s'] = '部分合入'
                        cur['note'] = _join_distinct_note(cur['note'], note)
                        cur['parts'] = list(dict.fromkeys([*cur['parts'], *entry['parts']]))
                elif action == 'followup':
                    if cur['s'] == '待认领':
                        cur['s'] = '部分合入'
                        cur['note'] = f'#{number} {note}'
                    else:
                        cur['note'] = (cur['note'] + '；' if cur['note'] else '') + f'#{number} {note}'
        elif fallback and fallback in states:
            cur = states[fallback]
            if number in baseline_prs[fallback] or str(number) in cur['prs']:
                continue
            _append_pr(cur['prs'], number)
            title = (pr.get('title') or '').strip()
            if cur['s'] == '待认领':
                cur['s'] = '部分合入'
                cur['note'] = f'#{number} {title}（未附交付回执，可 gh pr edit {number} 补回执确认是否整项完成）'
            elif cur['s'] == '部分合入':
                cur['note'] = (cur['note'] + '；' if cur['note'] else '') + f'#{number} {title}（未附交付回执）'
            elif cur['s'] == '已合入':
                cur['note'] = (cur['note'] + '；' if cur['note'] else '') + f'#{number} {title}'


def progress_for(roadmap_dir, batches, open_prs, merged_prs, merged_receipts=(), verify_baseline=True):
    """Return canonical anchor -> {s, note, source, prs, who}.

    merged_prs is the set of PR numbers GitHub reports as merged into main.
    merged_receipts is a list of post-cutoff merged PRs ({number, title, branch, body, mergedAt}).
    source is relative to roadmap_dir and points to the delivery itself.
    """
    merged = {int(n) for n in merged_prs}
    anchors, owners, aliases, codes = index_deliveries(batches)
    records = load_records(roadmap_dir, anchors)

    open_by_anchor = defaultdict(list)
    for pr in open_prs:
        if _is_open_pr_opted_out(pr):
            continue
        anchor = match_pr_anchor(pr, owners, aliases, codes)
        if anchor:
            open_by_anchor[anchor].append(pr)

    # Phase 1: initialize per-anchor state from baseline delivery-status.json.
    states = {}
    baseline_prs = defaultdict(set)
    source_by_anchor = {}
    moved_anchors = set()
    for batch in batches:
        batch_id, items = batch['id'], batch['items']
        path = 'reference/batches/' + batch_id.lower() + '.md'
        moved = {items[index]['anchor'] for node in batch.get('nodes', []) if node.get('moved')
                 for index in node['items']}
        moved_anchors.update(moved)
        for item in items:
            anchor = item['anchor']
            source_by_anchor[anchor] = f'{path}#{anchor}'
            if item.get('moved'):
                moved_anchors.add(anchor)
            record = records.get(anchor)
            if record:
                prs = record.get('prs', [])
                baseline_prs[anchor].update(prs)
                missing = [n for n in prs if n not in merged] if verify_baseline else []
                if missing:
                    listed = '、'.join(f'#{n}' for n in missing)
                    states[anchor] = {
                        's': '待核实',
                        'note': f'记录为{record["s"]}，但 {listed} 没有合入 main。' + record.get('note', ''),
                        'prs': [str(n) for n in prs],
                        'parts': [],
                    }
                else:
                    states[anchor] = {
                        's': record['s'],
                        'note': record.get('note', ''),
                        'prs': [str(n) for n in prs],
                        'parts': list(record.get('parts', [])),
                    }
            else:
                states[anchor] = {'s': '待认领', 'note': '', 'prs': [], 'parts': []}

    # Phase 2: replay post-cutoff merged PR receipts in chronological order.
    if merged_receipts:
        _apply_merged_receipts(states, baseline_prs, anchors, owners, aliases, codes, merged_receipts, merged, verify_baseline)

    # Phase 3: apply moved-item retirement and live open PR overlay.
    result = {}
    for anchor, cur in states.items():
        source = source_by_anchor[anchor]
        status = evidence(cur['s'], cur['note'], source, cur['prs'])
        if anchor in moved_anchors and status['s'] not in ('已合入', '待核实'):
            note = cur['note'] or '交付已移交，去向见批次正文。'
            status = evidence('无需处理', note, source, cur['prs'])

        partial = status['s'] == '部分合入'
        partial_note = status['note'] if partial else ''
        partial_parts = cur['parts'] if partial else []

        active = sorted(open_by_anchor[anchor], key=lambda pr: pr['number'])
        if active and status['s'] in ('部分合入', '待认领'):
            nums = [str(pr['number']) for pr in active if str(pr['number']) not in status['prs']]
            who = '、'.join(dict.fromkeys(pr['login'] for pr in active if pr.get('login')))
            scope = '、'.join(f"#{pr['number']} {pr['branch']}" for pr in active)
            state = '实施中' if all(pr.get('isDraft', False) for pr in active) else '待评审'
            note = '开放 PR：' + scope + (f'。此前{status["note"]}' if status['s'] == '部分合入' else '')
            status = evidence(state, note, source, status['prs'] + nums, who)
        elif active:
            nums = [str(pr['number']) for pr in active if str(pr['number']) not in status['prs']]
            status = dict(status, note=(status['note'] + ' 另有对应的开放 PR。').strip(),
                          prs=status['prs'] + nums)
        if active:
            status['openPrs'] = [str(pr['number']) for pr in active]
            recorded = baseline_prs.get(anchor, set())
            missing = [str(pr['number']) for pr in active if pr['number'] not in recorded]
            if missing and status['s'] in ('实施中', '待评审'):
                status['unrecordedPrs'] = missing
        if partial:
            status['partialNote'] = partial_note
            if partial_parts:
                status['parts'] = [key for key in partial_parts if not owners.get(key.lower())]
        result[anchor] = status
    return result
