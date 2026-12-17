"""PR-time gates for roadmap delivery receipts (Gate A) and prerequisite reviews (Gate B)."""

import argparse
import json
import sys
import tempfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from progress import (
    STATUS_FILE,
    allowed_parts_for,
    index_deliveries,
    match_pr_anchor,
    progress_for,
)
from receipts import (
    ReceiptError,
    format_receipt_template,
    parse_receipts,
    resolve_delivery_item,
)


def _load_batches_for_gate(data_path, titles_path):
    d = json.loads(Path(data_path).read_text(encoding='utf-8'))
    titles = json.loads(Path(titles_path).read_text(encoding='utf-8')) if Path(titles_path).exists() else {}
    nodes_by_batch = {}
    for n in d['nodes']:
        nodes_by_batch.setdefault(n['b'], []).append(n)
    batches = []
    for bid, b in d['batches'].items():
        items = []
        for item in b['items']:
            item_copy = dict(item)
            if item_copy['anchor'] in titles:
                item_copy['display'] = titles[item_copy['anchor']]
            items.append(item_copy)
        nodes = [
            {
                'id': n['id'],
                'items': n['items'],
                'moved': 1 if n['id'] in d.get('moved', ()) else 0,
            }
            for n in nodes_by_batch.get(bid, ())
        ]
        batches.append({'id': bid, 'items': items, 'nodes': nodes})
    return batches


def _settled_from_base(roadmap_dir, batches, merged, merged_receipts, base_status_path, verify_baseline):
    if base_status_path and Path(base_status_path).exists():
        with tempfile.TemporaryDirectory() as tmp:
            base_root = Path(tmp)
            target = base_root / STATUS_FILE
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(Path(base_status_path).read_text(encoding='utf-8'), encoding='utf-8')
            return progress_for(
                base_root,
                batches,
                open_prs=(),
                merged_prs=merged,
                merged_receipts=merged_receipts,
                verify_baseline=verify_baseline,
            )
    return progress_for(
        roadmap_dir,
        batches,
        open_prs=(),
        merged_prs=merged,
        merged_receipts=merged_receipts,
        verify_baseline=verify_baseline,
    )


def check_delivery_pr(
    roadmap_dir,
    batches,
    *,
    pr_number,
    pr_title,
    pr_branch,
    pr_body,
    pr_draft,
    merged_prs,
    merged_receipts=(),
    base_status_path=None,
    verify_baseline=True,
):
    """Validate PR delivery receipt block and any direct edits to delivery-status.json.

    Returns (errors: list[str], notes: list[str]).
    """
    errors = []
    notes = []
    anchors, owners, aliases, codes = index_deliveries(batches)
    merged = {int(n) for n in merged_prs}

    # Compute current settled state against base delivery-status.json + already-merged receipts
    # so in-PR edits to delivery-status.json cannot mask state transition violations.
    settled = _settled_from_base(roadmap_dir, batches, merged, merged_receipts, base_status_path, verify_baseline)

    owned_anchor = match_pr_anchor({'title': pr_title, 'branch': pr_branch}, owners, aliases, codes)

    parsed = None
    try:
        parsed = parse_receipts(pr_body)
    except ReceiptError as err:
        errors.append(f'交付回执格式错误：{err}')

    if parsed and parsed['present']:
        if parsed['opt_out']:
            notes.append('PR 已显式声明 `<!-- delivery none -->`，合入后不更新路线图交付状态。')
        else:
            seen_anchors = set()
            for entry in parsed['entries']:
                try:
                    anchor = resolve_delivery_item(entry['item'], anchors, owners, aliases, codes)
                except ReceiptError as err:
                    errors.append(str(err))
                    continue
                if anchor in seen_anchors:
                    errors.append(f'同一个 PR 的回执重复指向同一交付锚点 {anchor}（{entry["item"]}）')
                    continue
                seen_anchors.add(anchor)

                item_obj = anchors[anchor]
                code = (item_obj.get('display') or {}).get('code') or entry['item']
                allowed = allowed_parts_for(item_obj)
                bad_parts = [p for p in entry['parts'] if p not in allowed]
                if bad_parts:
                    hint = f'允许的分片：{", ".join(sorted(allowed))}' if allowed else '该交付项没有可拆分的分片编号'
                    errors.append(f'交付项 {code} 的 parts 含无效分片 {", ".join(bad_parts)}（{hint}）')

                cur_state = settled[anchor]['s']
                cur_prs = settled[anchor]['prs']
                action = entry['status']
                if cur_state == '待核实':
                    errors.append(
                        f'交付项 {code} 当前为「待核实」，请先修清基线或前序回执问题再合入。'
                    )
                elif cur_state == '暂停' and action != 'followup':
                    errors.append(
                        f'交付项 {code} 当前已暂停，合入前请先解除暂停，或改用 status: followup / none。'
                    )
                elif action == 'partial' and cur_state == '已合入':
                    errors.append(
                        f'交付项 {code} 当前已合入，不能使用 status: partial；'
                        '已合入后的小修/验收整改/文档请改用 status: followup。'
                    )
                elif action == 'followup' and cur_state == '待认领' and not cur_prs:
                    errors.append(
                        f'交付项 {code} 尚无已合入记录，不能使用 status: followup；'
                        '首次合入请使用 status: done 或 status: partial。'
                    )
                elif cur_state == '无需处理' and action != 'followup':
                    errors.append(
                        f'交付项 {code} 已移交（无需处理），请改填承接它的交付项编号，或写 `<!-- delivery\\nnone\\n-->`。'
                    )
                else:
                    notes.append(f'回执有效：{code} ({anchor}) -> {action}')
    elif parsed and not parsed['present']:
        if owned_anchor:
            item_obj = anchors[owned_anchor]
            code = (item_obj.get('display') or {}).get('code') or owned_anchor
            parts = sorted(allowed_parts_for(item_obj))
            if pr_draft:
                notes.append(f'Draft PR 已占位交付项 {code}；转 Ready 合入前请在 PR 正文补上 `<!-- delivery ... -->` 回执。')
            else:
                tpl = format_receipt_template(code, parts)
                errors.append(
                    f'本 PR 对应交付项 {code}，但正文缺少交付回执块。\n'
                    f'请在 PR 正文末尾添加以下块（无需手改 delivery-status.json，合入 main 后自动结算）：\n\n{tpl}\n\n'
                    '如果本 PR 不应改动路线图交付状态，请写：\n\n<!-- delivery\nnone\n-->'
                )

    # Guard against manual delivery-status.json edits that add unmerged / stacked sub-PR numbers.
    head_status_path = Path(roadmap_dir) / STATUS_FILE
    if base_status_path and Path(base_status_path).exists() and head_status_path.exists():
        base_records = json.loads(Path(base_status_path).read_text(encoding='utf-8'))
        head_records = json.loads(head_status_path.read_text(encoding='utf-8'))
        for anchor, rec in head_records.items():
            old_prs = set((base_records.get(anchor) or {}).get('prs', ()))
            new_prs = [n for n in rec.get('prs', ()) if n not in old_prs]
            for n in new_prs:
                if n != pr_number and n not in merged:
                    errors.append(
                        f'{STATUS_FILE} 的 {anchor} 新增了未合入 main 的 PR #{n}。'
                        f'prs 只允许登记已合入 main 的 PR 或本 PR #{pr_number}；栈式子 PR 编号请只写在 note 中。'
                    )

    return errors, notes


def check_no_new_reviews(base_data, head_data):
    """Fail if head_data introduces dependencyReview entries absent from base_data.

    Returns (errors: list[str], notes: list[str]).
    """
    base_reviews = {n['id']: n['dependencyReview'] for n in base_data.get('nodes', ()) if n.get('dependencyReview')}
    head_reviews = {n['id']: n for n in head_data.get('nodes', ()) if n.get('dependencyReview')}

    errors = []
    for node_id in sorted(head_reviews):
        node = head_reviews[node_id]
        reason = node['dependencyReview']
        if node_id not in base_reviews or reason != base_reviews[node_id]:
            batch_id = node['b']
            hints = []
            if '共同前置' in reason:
                hints.append(
                    f'python3 -IB tooling/roadmap-panorama/review_inputs.py '
                    f'specs/post-anticorruption-roadmap/reference --common {batch_id}'
                )
            if '逐项前置' in reason or '阶段关口' in reason:
                hints.append(
                    f'python3 -IB tooling/roadmap-panorama/review_inputs.py '
                    f'specs/post-anticorruption-roadmap/reference --node {node_id}'
                )
            if 'dependencies.md' in reason:
                url = node.get('dependencyReviewUrl') or ''
                anchor = url.partition('#')[2] if '#' in url else ''
                hints.append(
                    f'python3 -IB tooling/roadmap-panorama/review_inputs.py '
                    f'specs/post-anticorruption-roadmap/reference --section "{anchor}"'
                )
            cmd_text = '\n    '.join(hints) if hints else '详见 tooling/roadmap-panorama/DEPENDENCIES.md'
            errors.append(f'{node_id}（第 {batch_id} 批）新增「核对前置」：{reason}\n  核对命令：\n    {cmd_text}')

    if errors:
        return errors, []
    existing = len(head_reviews)
    return [], [f'前置指纹检查通过（未新增核对前置；当前总计 {existing} 项）']


def _load_jsonl(path):
    if not path or not Path(path).exists():
        return []
    return [json.loads(line) for line in Path(path).read_text(encoding='utf-8').splitlines() if line.strip()]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='mode', required=True)

    p_pr = sub.add_parser('check-pr', help='Gate A: validate PR delivery receipt and status table edits')
    p_pr.add_argument('--roadmap', required=True, type=Path)
    p_pr.add_argument('--data', required=True, type=Path, help='data.json produced by build_data.py')
    p_pr.add_argument('--titles', type=Path, default=TOOLS / 'delivery-titles.json')
    p_pr.add_argument('--pr-number', required=True, type=int)
    p_pr.add_argument('--pr-title', required=True)
    p_pr.add_argument('--pr-branch', required=True)
    p_pr.add_argument('--pr-body-file', type=Path)
    p_pr.add_argument('--pr-body', default='')
    p_pr.add_argument('--pr-draft', choices=('true', 'false'), default='false')
    p_pr.add_argument('--merged-prs', type=Path)
    p_pr.add_argument('--merged-receipts', type=Path)
    p_pr.add_argument('--base-status-file', type=Path)

    p_rev = sub.add_parser('check-reviews', help='Gate B: fail if PR introduces new dependencyReview nodes')
    p_rev.add_argument('--base-data', required=True, type=Path)
    p_rev.add_argument('--head-data', required=True, type=Path)

    args = parser.parse_args(argv)
    if args.mode == 'check-pr':
        body = args.pr_body_file.read_text(encoding='utf-8') if args.pr_body_file else args.pr_body
        batches = _load_batches_for_gate(args.data, args.titles)
        merged_prs = {row['number'] for row in _load_jsonl(args.merged_prs)}
        merged_receipts = _load_jsonl(args.merged_receipts)
        errors, notes = check_delivery_pr(
            args.roadmap,
            batches,
            pr_number=args.pr_number,
            pr_title=args.pr_title,
            pr_branch=args.pr_branch,
            pr_body=body,
            pr_draft=(args.pr_draft == 'true'),
            merged_prs=merged_prs,
            merged_receipts=merged_receipts,
            base_status_path=args.base_status_file,
            verify_baseline=bool(args.merged_prs),
        )
    else:
        base_data = json.loads(args.base_data.read_text(encoding='utf-8'))
        head_data = json.loads(args.head_data.read_text(encoding='utf-8'))
        errors, notes = check_no_new_reviews(base_data, head_data)

    for line in notes:
        print(line)
    if errors:
        print('\n路线图 PR 门禁未通过：\n', file=sys.stderr)
        for err in errors:
            print(f'- {err}\n', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
