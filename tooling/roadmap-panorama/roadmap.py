"""Read delivery anchors and the prerequisite column of the roadmap at one revision."""
import hashlib
import re
from pathlib import Path

BATCH = r'(?:\d+[A-Za-z]?|(?:SRV|REL)-\d+)'
ITEM = r'\d+[a-z]*(?:-\d+)?'
ANCHOR = re.compile(r'<a id="([a-z0-9-]+-item-(' + ITEM + r'))"></a>')
COMMON = re.compile(r'^- \*\*(?:共同前置|前置(?:／待决)?)(?:（[^\n]*?）)?\*\*(?:（[^\n]*）)?[：:]\s*([^\n]*(?:\n  [^\n]*)*)', re.M)
USES_COMMON = {'共用本批前置', '共用本批全部前置', '本批前置', '本专项共同前置'}
LINK = re.compile(r'\[([^\]]+)\]\(([^)]+)\)')


def clean(text):
    text = re.sub(r'<a id="[^"]*"></a>', '', text)
    text = LINK.sub(r'\1', text)
    text = re.sub(r'\[([^\]]+)\]\[[^\]]*\]', r'\1', text)
    return text.replace('**', '').strip()


def external_receipts(reference, sha):
    """Index the roadmap's reviewed external conditions by delivery anchor and contract."""
    path = reference / 'external-prerequisites.md'
    receipts = {}
    if not path.exists():
        return receipts
    for line_no, line in enumerate(path.read_text().splitlines(), 1):
        if not line.startswith('|') or line.startswith(('| 交付项 |', '| ---')):
            continue
        cells = [cell.strip() for cell in line.strip().strip('|').split('|')]
        if len(cells) != 5:
            raise ValueError(f'{path}:{line_no} 外部前置核对行应有五列')
        delivery, contract, status, summary, sources = cells
        mark = re.match(r'^<a id="([a-z0-9-]+)"></a>', delivery)
        target = LINK.fullmatch(delivery[mark.end():] if mark else delivery)
        anchor = re.fullmatch(r'batches/[^/#]+\.md#([a-z0-9-]+-item-[a-z0-9-]+)', target[2]) if target else None
        statuses = {'待交接', '已交接', '待核实'} if contract == '任务准备声明' else {'待合入', '已合入', '待核实'}
        if not anchor or not contract or status not in statuses or not summary or not LINK.search(sources):
            raise ValueError(f'{path}:{line_no} 请核对交付锚点、前置、状态、结论和来源')
        key = (anchor[1], contract)
        if key in receipts:
            raise ValueError(f'{path}:{line_no} 重复的前置记录 {key}')
        fragment = '#'+mark[1] if mark else f'?plain=1#L{line_no}'
        receipts[key] = dict(contract=contract, status=status, summary=summary,
                             url=f'https://github.com/molis-ai/molis-work/blob/{sha}/specs/post-anticorruption-roadmap/reference/{path.name}'+fragment)
    return receipts


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()[:16]


def owner(node):
    # Lowercase suffixes in 70a…70g are legacy groups in batch 70.
    return re.match(r'(?:SRV|REL)-\d+|\d+[A-Z]?', node).group()


def read_batch(path, reviewed_ids, stages, sha):
    text = path.read_text()
    b = path.stem.upper()
    head = re.fullmatch(r'#\s+(.+?)\s*·\s*(.+)', text.splitlines()[0])
    if not head or head[1].upper() != b:
        raise ValueError(f'{path}: 批次文件名与标题不对应')
    field = re.search(r'^- \*\*阶段／类型\*\*[：:]\s*(?:阶段\s*)?([0-9]+)(?![0-9～~–—/／至])',text,re.M)
    heading = re.search(r'(?:^|[·\n]\s*)阶段\s*([0-9]+)(?![0-9～~–—/／至])',text.split('## ',1)[0])
    explicit = field or heading
    if b.startswith(('SRV','REL')):
        stage = 'S'
    elif explicit:
        stage = explicit[1]
        if stage not in {'0','1','2','3','4'}:
            raise ValueError(f'{b} 的阶段 {stage} 尚未定义')
    else:
        stage = stages.get(b)
        if not stage:
            raise ValueError(f'{b} 缺少可识别的阶段，请核对路线书的阶段或分组')
    intro = re.search(r'^## 给人讲清楚\s*\n(.*?)(?=^## |\Z)', text, re.S | re.M)
    if not intro:
        raise ValueError(f'{b} 缺少「给人讲清楚」')
    intro, _, historical_ask = intro[1].strip().replace('\n', ' ').partition('需要你做的')
    common = COMMON.search(text)
    common_text = common[1].strip() if common else ''
    # Include applicability qualifiers in the review guard (some common conditions only apply to step 2+).
    common_source = common[0] if common else ''
    items = []
    columns = []
    for line in text.splitlines():
        if line.startswith(('| 交付项 |', '| 原交付项 |')):
            columns = line.strip('| ').split(' | ')
            continue
        if not line.startswith('| <a '):
            continue
        heading, _, body = line.strip('| ').partition(' | ')
        anchors = dict(ANCHOR.findall(heading))
        if not anchors:
            continue
        prefix = (b.lower() if b.startswith(('REL-','SRV-')) else 'batch-'+b.lower())+'-item-'
        if not all(a.startswith(prefix) for a in anchors):
            raise ValueError(f'{b} 的交付锚点指向其他批次: {heading}')
        if not columns:
            raise ValueError(f'{b} 的交付项缺少表头: {heading}')
        values = body.rsplit(' | ', len(columns)-2)
        if len(values) != len(columns)-1:
            raise ValueError(f'{b} 的交付项缺少表格单元格: {heading}')
        fields = dict(zip(columns[1:], values))
        anchor = next((a for a, i in anchors.items() if f'{b}.{i}' in reviewed_ids), next(iter(anchors)))
        item = dict(id=anchors[anchor], anchor=anchor, t=clean(heading), d=clean(values[0]),
                    _anchors=list(anchors), _raw=fields.get('该项前置','').strip())
        if '该项前置' in fields:
            item['prereq'] = clean(item['_raw']).replace('`','')
        if '收进的原项' in fields:
            item['origin'] = clean(fields['收进的原项']).replace('`','')
        items.append(item)
    if not items or len({item['id'] for item in items}) != len(items):
        raise ValueError(f'{b} 的交付项缺失或编号重复')
    section = re.search(r'^## 交付与前置\s*\n(.*?)(?=^## |\Z)',text,re.S|re.M)
    # Gate review covers all prose in this section. Only the named metadata fields,
    # delivery table (reviewed separately) and empty link anchors sit outside it.
    metadata = {'阶段／类型', '需求来源', 'UI 要求', '粒度', 'Decision 86 预评估摘要'}
    gate_notes = []
    for line in section[1].splitlines() if section else ():
        line = line.strip()
        if not line or line.startswith('|') or re.fullmatch(r'<a id="[^"]+"></a>', line):
            continue
        field = re.match(r'^- \*\*([^*]+)\*\*', line)
        if field and field[1] in metadata:
            continue
        gate_notes.append(re.sub(r'[\s*`]','',line.removeprefix('- ')))
    return dict(title=clean(head[2]), stage=stage, intro=clean(intro), _gate=fingerprint('\n'.join(gate_notes)),
                historicalAsk=clean(historical_ask.lstrip('：: ')), items=items, _common=common_text, _common_source=common_source,
                url=f'https://github.com/molis-ai/molis-work/blob/{sha}/specs/post-anticorruption-roadmap/reference/batches/{path.name}')


def catalog(reference, reviewed_ids, stages, sha):
    result = {}
    for path in sorted((Path(reference) / 'batches').glob('*.md')):
        if not re.fullmatch(BATCH, path.stem, re.I):
            raise ValueError(f'待核对路线书批次文件名 {path.name}')
        b = path.stem.upper()
        if b in result:
            raise ValueError(f'批次号重复: {b}')
        result[b] = read_batch(path, reviewed_ids, stages, sha)
    return result


def assign_nodes(batches, reviewed_rows, groups, special_items):
    """Keep historic receipt groupings. Give a newly discovered anchor its own node."""
    nodes = {}
    claimed = {b:set() for b in batches}
    for u, name, lane, deps, ext in reviewed_rows:
        b = owner(u)
        if b not in batches:
            continue
        ids = {i['id'] for i in batches[b]['items']}
        members = special_items.get(u, groups.get(u, [u.split('.',1)[1]] if '.' in u else []))
        members = [i for i in members if i in ids]
        if members:
            if claimed[b].intersection(members):
                raise ValueError(f'{u} 的交付项被多个节点占用')
            nodes[u] = dict(b=b, members=members, name=name, lane=lane, legacy=deps, ext=ext)
            claimed[b].update(members)
    for b, batch in batches.items():
        for item in batch['items']:
            i = item['id']
            if i in claimed[b]:
                continue
            u = f'{b}.{i}'
            if u in nodes:
                u = f'{b}.item-{i}'
            nodes[u] = dict(b=b, members=[i], name=item['t'], lane=None, legacy=[], ext='')
    return nodes


def indexes(batches, nodes):
    by_anchor, by_batch = {}, {}
    for u, n in nodes.items():
        b = n['b']
        by_batch.setdefault(b, []).append(u)
        for item in batches[b]['items']:
            if item['id'] in n['members']:
                for a in item['_anchors']:
                    if a in by_anchor:
                        raise ValueError(f'交付项锚点重复: {a}')
                    by_anchor[a] = (u, len(n['members']) == 1 and a == item['anchor'])
    return by_anchor, by_batch


class Unresolved(ValueError):
    pass


def parse_prereq(raw, b, anchors, by_batch, common='', moved=(), external=()):
    """Only consume a complete list. Never scrape positive edges from arbitrary prose."""
    raw = raw.strip().rstrip('。').replace('**','').replace('`','')
    if raw in ('无','无前置','无批次前置','可独立实施与验收'):
        return []
    if not raw:
        raise Unresolved('路线书未列出可判定的前置')
    # Protect links as a unit, including their target. Validate text and target independently.
    links = []
    def stash(match):
        links.append((match[1], match[2]))
        return f'@{len(links)-1}'
    raw = LINK.sub(stash, raw)
    edges = []
    for part in re.split(r'\s*(?:、|，|,|；|;|\s+和\s+)\s*', raw):
        part = part.strip()
        if part in external:
            continue  # The current delivery tracks this named condition separately.
        if part in USES_COMMON:
            if not common:
                raise Unresolved('缺少适用的共同前置')
            edges.extend(parse_prereq(common, b, anchors, by_batch, moved=moved))
            continue
        kind = ''
        for word, prefix in (('部分等','?'),('合入前等','^'),('核出缺口才等','~'),('等','')):
            if part.startswith(word):
                kind, part = prefix, part[len(word):].strip()
                break
        if re.fullmatch(r'@\d+', part):
            label, href = links[int(part[1:])]
            filename, mark, anchor = href.partition('#')
            target_batch = Path(filename).stem.upper() if filename else b
            if filename and not re.fullmatch(BATCH+r'\.md', filename, re.I):
                raise Unresolved('前置引用不是批次文件')
            if mark:
                if anchor not in anchors or owner(anchors[anchor][0]) != target_batch:
                    raise Unresolved(f'未识别前置锚点 {href}')
                # A range or sub-slice label can deliberately link to one larger row.
                # Keep that interpretation in the reviewed rules. A single syntactic item is unambiguous.
                if not re.fullmatch(re.escape(target_batch)+r'-'+ITEM, label, re.I):
                    raise Unresolved(f'需要核对分片 {label}')
                expected = label[len(target_batch)+1:].lower()
                if not anchor.endswith('-item-'+expected):
                    raise Unresolved(f'需要核对分片 {label}')
                if not anchors[anchor][1]:
                    raise Unresolved(f'前置只消费合并行中的分片 {label}')
                targets = [anchors[anchor][0]]
            elif label.upper() == target_batch and target_batch in by_batch:
                targets = [u for u in by_batch[target_batch] if u not in moved]
            else:
                raise Unresolved(f'需要核对批次引用 {label}')
        elif part.upper() in by_batch:
            targets = [u for u in by_batch[part.upper()] if u not in moved]
        else:
            match = re.fullmatch(f'({BATCH})-({ITEM})', part, re.I)
            if not match:
                raise Unresolved(f'需核对路线书前置「{part}」')
            tb, number = match[1].lower(), match[2].lower()
            anchor = ('' if tb.startswith(('rel-', 'srv-')) else 'batch-')+f'{tb}-item-{number}'
            if anchor not in anchors:
                raise Unresolved(f'未找到交付项 {part}')
            if not anchors[anchor][1]:
                raise Unresolved(f'前置只消费合并行中的分片 {part}')
            targets = [anchors[anchor][0]]
        edges.extend(kind + t for t in targets)
    return list(dict.fromkeys(edges))


def source_key(node, batch, moved):
    parts = []
    for item in batch['items']:
        if item['id'] in node['members']:
            parts.extend((item['anchor'], item['_raw']))
            if moved:
                parts.extend((item['t'], item.get('origin','')))
    return fingerprint('\n'.join(parts))


def independent_parts(raw):
    """Keep commas in Markdown URLs and parenthetical conditions inside their clause."""
    parts, start, depth = [], 0, 0
    for pos, char in enumerate(raw):
        if char in '（([':
            depth += 1
        elif char in '）)]':
            depth = max(depth-1, 0)
        elif char in '、，,；;' and not depth:
            parts.append(raw[start:pos].strip())
            start = pos + 1
    return parts + [raw[start:].strip()]


def extract_clauses(raw, b, anchors, by_batch, moved, fixed=()):
    edges, narrative = [], []
    for part in independent_parts(raw):
        try:
            if narrative or fingerprint(part) in fixed:
                raise Unresolved()
            edges.extend(parse_prereq(part, b, anchors, by_batch, moved=moved))
        except Unresolved:
            narrative.append(part)
    return list(dict.fromkeys(edges)), fingerprint('\n'.join(narrative))


def resolve_nodes(batches, nodes, review, moved, cross_changed):
    anchors, by_batch = indexes(batches, nodes)
    for u, n in nodes.items():
        b, legacy = n['b'], n['legacy']
        batch = batches[b]
        items = [i for i in batch['items'] if i['id'] in n['members']]
        external = {r['contract'] for item in items for r in item.get('externalPrereqs', ())}
        exceptions = review['exceptions']
        approved = u in exceptions and exceptions[u] == source_key(n, batch, u in moved)
        notes = []
        changes = sorted(cross_changed.get(b,set()) | cross_changed.get('*',set()))
        gate_changed = u in review.get('gates',{}) and review['gates'][u] != batch['_gate']
        if gate_changed:
            notes.append('阶段关口的排期说明已更新，需核对原汇总范围')
        if changes:
            n['cross'] = changes
            notes.append('跨批排期有改动，核对 dependencies.md'+(' #'+changes[0] if changes[0] else ''))
        common_hash = review['common'].get(b)
        changed_common = common_hash != (fingerprint(batch['_common_source']) if batch['_common_source'] else None)
        # Shared conditions with qualifiers can apply to only some work. Never flatten them into a batch gate.
        if changed_common and batch['_common_source']:
            try:
                parse_prereq(batch['_common'], b, anchors, by_batch, moved=moved)
                # New unconditional common conditions can be used when the item actually inherits them.
                if common_hash and not all(i['_raw'].strip() in USES_COMMON for i in items):
                    raise Unresolved()
            except Unresolved:
                notes.append('共同前置有未核实的变化，请核对批次文件')
        elif changed_common and common_hash:
            notes.append('原共同前置已移除，请核对受影响的步骤')
        n['reviewedSource'] = approved and not changed_common and not changes and not gate_changed
        if approved and not changed_common and u not in review['clauses']:
            ds = list(legacy)
        else:
            try:
                if len(items) != 1 or u in moved:
                    raise Unresolved()
                raw = items[0]['_raw']
                if u in exceptions:
                    rule = review['clauses'].get(u)
                    if rule is None:
                        raise Unresolved()
                    explicit, shape = extract_clauses(raw,b,anchors,by_batch,moved,rule.get('fixed',[]))
                    if shape != rule['shape']:
                        raise Unresolved()
                    ds = list(dict.fromkeys(rule['also']+explicit))
                    if set(ds) == set(legacy):
                        ds = list(legacy)
                else:
                    ds = parse_prereq(raw,b,anchors,by_batch,batch['_common'],moved,external)
                    if set(ds) == set(legacy):
                        ds = list(legacy)
            except Unresolved:
                # Old edges cannot validate a changed sentence. Keep only still identifiable edges
                # for navigation and block readiness until the affected interpretation is reviewed.
                notes.append('逐项前置含未核实的分片、条件或引用，请核对路线书')
                if len(items)==1:
                    # A changed exception can still contain unambiguous new references.
                    # Keep these for navigation. Readiness still needs review of any lost slice contract.
                    ds,_ = extract_clauses(items[0]['_raw'],b,anchors,by_batch,moved)
                else:
                    ds = []
        if changes or gate_changed:
            # Hide superseded curated edges. Show only the current row's independent claims.
            try:
                ds = parse_prereq(items[0]['_raw'],b,anchors,by_batch,batch['_common'],moved,external) if len(items)==1 else []
            except Unresolved:
                ds = []
        if any(d.lstrip('~?^').rstrip('*') not in nodes for d in ds):
            notes.append('前置交付项已从路线书移除，请核对当前依赖')
        n['deps'] = [d for d in ds if d.lstrip('~?^').rstrip('*') in nodes]
        if changed_common and not notes and batch['_common_source'] and u not in exceptions:
            # A new batch can declare an unconditional common hard/soft list once.
            n['deps'] = list(dict.fromkeys(n['deps']+parse_prereq(batch['_common'], b, anchors, by_batch, moved=moved)))
        if notes:
            n['review'] = '。'.join(filter(None, [n.get('review'), *notes]))


def apply_step_common(batches, nodes, review, table, moved):
    """Add a special batch's reviewed common prerequisites to every step after its first.

    Returns the anchors that now carry them. A common text that no longer matches
    its reviewed fingerprint gets no edges; resolve_nodes already flags it.
    """
    _, by_batch = indexes(batches, nodes)
    anchors = set()
    for b, labels in table.items():
        batch = batches.get(b)
        if not batch or not batch['_common_source'] or review['common'].get(b) != fingerprint(batch['_common_source']):
            continue
        targets = []
        for label in labels:
            if '.' in label or label not in by_batch:
                targets.append(label)  # An unknown batch stays visible as a missing node.
            else:
                targets.extend(u for u in by_batch[label] if u not in moved)
        for u in by_batch.get(b, []):
            if u == b+'.1':
                continue
            deps = nodes[u]['deps']
            for t in targets:
                # A reviewed edge of the step itself wins, so "partial" stays partial.
                if t not in (d.lstrip('~?^').rstrip('*') for d in deps):
                    deps.append(t)
            anchors.update(i['anchor'] for i in batch['items'] if i['id'] in nodes[u]['members'])
    return anchors


def cross_sections(text):
    """Index prose and table rows by stable Markdown section and batches named there.

    Segment keys carry the *old and new* scopes across edits and deletions.
    A symbolic Mermaid diagram (or a rule without identifiable batches) needs
    document-level review. It cannot establish an item edge by itself.
    """
    blocks = {}
    section, paragraph, diagram = '', [], False

    def collect(raw, global_scope=False):
        line = re.sub(r'[`*]', '', raw)
        line = re.sub(r'\s+', '', line)
        if not line or re.fullmatch(r'[|:=-]+', line):
            return
        # Hide dates, GitHub issue numbers and decision IDs before extracting roadmap IDs.
        refs = re.sub(r'\d{4}-\d\d-\d\d|#\d+|(?:决定|decision-)\d+(?:[/／]\d+)*', ' ', line, flags=re.I)
        labels = set()
        pattern = r'(?<![a-zA-Z0-9#])((?:SRV|REL)-\d+|\d{2,3}[A-Z]?)(?![a-zA-Z0-9])'
        for m in re.finditer(pattern, refs, re.I):
            labels.add(m[1].upper())
        for a, z in re.findall(r'(?<!\d)(\d{2,3})[～~至](\d{2,3})(?!\d)',refs):
            labels.update(str(i).zfill(len(a)) for i in range(int(a), int(z)+1))
        if re.search(r'全图|所有批次|每个批次|每批开工|所有专项|其余各批|全部批次',line):
            global_scope = True
        scope = '*' if global_scope or not labels else ','.join(sorted(labels))
        blocks.setdefault(section+'|'+scope, []).append(line)

    def flush():
        if paragraph:
            collect(''.join(paragraph),diagram)
            paragraph.clear()

    for raw in text.splitlines():
        line = raw.strip()
        if diagram:
            if line.startswith('```'):
                flush()
                diagram = False
            else:
                paragraph.append(line)
            continue
        if line.startswith('```'):
            flush()
            diagram = True
            continue
        anchor = re.fullmatch(r'<a id="([^"]+)"></a>', line)
        if anchor:
            flush()
            section = anchor[1]
        elif not line:
            flush()
        elif line.startswith(('|','#','- ','* ')) or re.match(r'^\d+[.、] ',line):
            flush()
            if line.startswith('|'):
                collect(line)
            else:
                paragraph.append(line)
        else:
            paragraph.append(line)
    flush()
    return {k:fingerprint('\n'.join(v)) for k,v in blocks.items()}


def changed_sections(old, current):
    result = {}
    for key in sorted(set(old) | set(current)):
        if old.get(key) == current.get(key):
            continue
        anchor, scope = key.split('|',1)
        for b in scope.split(','):
            result.setdefault(b, set()).add(anchor)
    return result


def review_rule(u, node, batch, anchors, by_batch, moved):
    """Describe the source binding after a person verifies the node's interpretation."""
    items = [i for i in batch['items'] if i['id'] in node['members']]
    key = source_key(node,batch,u in moved)
    if len(items)!=1 or u in moved:
        return key,None
    raw, b = items[0]['_raw'], node['b']
    fixed = []
    for part in independent_parts(raw):
        try:
            targets = parse_prereq(part,b,anchors,by_batch,moved=moved)
            if any(d not in node['legacy'] for d in targets):
                fixed.append(fingerprint(part))
        except Unresolved:
            pass
    explicit, shape = extract_clauses(raw,b,anchors,by_batch,moved,fixed)
    if not explicit:
        return key,None
    clause = {'shape':shape, 'also':[d for d in node['legacy'] if d not in explicit]}
    if fixed:
        clause['fixed'] = fixed
    return key,clause
