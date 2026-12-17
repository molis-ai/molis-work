"""Project roadmap data and progress into machine-readable per-delivery status.

Mirrors template.html's applyProgress() and delivery-order.js's deliveryPlan()
so published status.json and local `pnpm roadmap:status` agree with the web UI.
"""

ACTIVE = {'已认领', '定样中', '实施中', '待评审'}
PRIORITY = ['111-1', '91-0c', '127-1', '127-2', '91-2', '91B-0', '129-1', '118-1', '117-1', '122-1', '121-1']


def _missing_parts(consumer, provider):
    provider_code = (provider.get('display') or {}).get('code')
    required = ((consumer.get('display') or {}).get('requires') or {}).get(provider_code)
    if not required:
        return None
    have = set(provider.get('parts') or ())
    return [code for code in required if code not in have]


def _waiting_external(item):
    return any(r.get('status') not in ('已合入', '已交接') for r in (item.get('externalPrereqs') or ()))


def project_status(batches, progress, revision, generated_at, other_prs=(), cutoff=''):
    """Build a standalone status.json payload from batches and computed progress."""
    item_state = {}
    node_map = {}
    batch_map = {b['id']: b for b in batches}
    moved_items = set()

    for b in batches:
        for n in b['nodes']:
            n_copy = dict(n, owner=b['id'])
            node_map[n['id']] = n_copy
            if n.get('moved'):
                for k in n['items']:
                    moved_items.add((b['id'], k))

    for b in batches:
        for idx, item in enumerate(b['items']):
            rec = progress.get(item['anchor'], {})
            s = rec.get('s') or '待核实'
            if (b['id'], idx) in moved_items and s != '已合入':
                s = '无需处理'
            review_node = next((n for n in b['nodes'] if n.get('dependencyReview') and idx in n['items']), None)
            review = review_node.get('dependencyReview') if review_node else None
            parts = rec.get('parts') if (not review and (s == '部分合入' or s in ACTIVE)) else None
            partial_note = rec.get('partialNote')
            progress_text = f'部分合入 · {s}' if partial_note and s in ACTIVE else s
            item_state[item['anchor']] = {
                'item': item,
                'batch': b,
                's': s,
                'who': rec.get('who') or '',
                'note': rec.get('note') or '',
                'prs': list(rec.get('prs') or ()),
                'openPrs': list(rec.get('openPrs') or ()),
                'partialNote': partial_note,
                'progressText': progress_text,
                'source': rec.get('source') or '',
                'dependencyReview': review,
                'parts': list(parts) if parts else [],
            }

    def node_items(node_id):
        n = node_map[node_id]
        b = batch_map[n['owner']]
        return [item_state[b['items'][k]['anchor']] for k in n['items']]

    def node_done(node_id):
        return all(st['s'] in ('已合入', '无需处理') for st in node_items(node_id))

    ready_anchors = set()
    for b in batches:
        for n in b['nodes']:
            nm = node_map[n['id']]
            waiting = []
            consumers = node_items(n['id'])
            for dep_id in nm['hard']:
                providers = node_items(dep_id)
                blocked = False
                for prov in providers:
                    if prov['s'] in ('已合入', '无需处理'):
                        continue
                    for cons in consumers:
                        missing = _missing_parts(cons['item'], {**prov['item'], 'parts': prov['parts']})
                        if missing is None or len(missing) > 0:
                            blocked = True
                            break
                    if blocked:
                        break
                if blocked:
                    waiting.append(dep_id)
            nm['waiting'] = waiting
            if (not nm.get('moved') and not nm.get('dependencyReview')
                    and not any(_waiting_external(st['item']) for st in consumers)
                    and not node_done(n['id']) and not waiting):
                for st in consumers:
                    if st['s'] in ('待认领', '部分合入'):
                        ready_anchors.add(st['item']['anchor'])

    rows = []
    owners_by_node = {}
    for b in batches:
        own = []
        for item in b['items']:
            st = item_state[item['anchor']]
            code = (item.get('display') or {}).get('code') or f"{b['id']}-{item['id']}"
            title = (item.get('display') or {}).get('title') or item['t']
            row = {
                'batch': b,
                'st': st,
                'code': code,
                'title': title,
                'nodes': [],
                'closed': st['s'] in ('已合入', '无需处理'),
            }
            own.append(row)
            rows.append(row)
        for n in b['nodes']:
            nm = node_map[n['id']]
            owners_by_node[n['id']] = [own[k] for k in n['items']]
            for k in n['items']:
                own[k]['nodes'].append(nm)

    def unique_rows(seq):
        seen = set()
        out = []
        for r in seq:
            a = r['st']['item']['anchor']
            if a not in seen:
                seen.add(a)
                out.append(r)
        return out

    for r in rows:
        def related(key):
            found = []
            for nm in r['nodes']:
                for dep_id in nm[key]:
                    found.extend(owners_by_node.get(dep_id, ()))
            return [p for p in unique_rows(found) if p is not r and not p['closed']]

        r['wait'] = related('waiting')
        r['part'] = related('partial')
        r['external'] = [e for e in (r['st']['item'].get('externalPrereqs') or ())
                         if e.get('status') not in ('已合入', '已交接')]
        labels = []
        for p in r['wait']:
            missing = _missing_parts(r['st']['item'], {**p['st']['item'], 'parts': p['st']['parts']})
            labels.append('、'.join(missing) if missing else p['code'])
        labels.extend(e['contract'] for e in r['external'])
        r['waitLabels'] = labels

    def scope(root_id):
        seen = set()
        stack = [root_id]
        while stack:
            cur = stack.pop()
            if cur in seen or cur not in node_map:
                continue
            seen.add(cur)
            stack.extend(node_map[cur]['hard'])
        if root_id in node_map:
            for p_id in node_map[root_id]['partial']:
                stack.append(p_id)
                while stack:
                    cur = stack.pop()
                    if cur in seen or cur not in node_map:
                        continue
                    seen.add(cur)
                    stack.extend(node_map[cur]['hard'])
        return seen

    personal = scope('57')
    proactive = scope('76')
    depth = {}

    def level(node_id):
        if node_id not in depth:
            parents = node_map[node_id]['waiting']
            depth[node_id] = 1 + max((level(p) for p in parents), default=0)
        return depth[node_id]

    def row_group(r):
        b = r['batch']
        st = r['st']
        if r['closed']:
            return 'merged' if st['s'] == '已合入' else 'retired'
        if st['s'] == '待核实' or st['dependencyReview'] or any(e.get('status') == '待核实' for e in r['external']):
            return 'check'
        if st['s'] in ACTIVE:
            return 'active'
        if st['s'] == '暂停':
            return 'paused'
        if b['id'].startswith('REL-'):
            return 'release'
        if b['id'].startswith('SRV-'):
            return 'service'
        if st['item']['anchor'] in ready_anchors:
            return 'design' if st['item'].get('kind') == '定样设计' else 'ready'

        def pending_pr(p):
            return p['st']['s'] in ACTIVE and not p['st']['dependencyReview'] and not p['external']

        if r['wait'] and all(pending_pr(p) for p in r['wait']) and not r['external'] and not r['part']:
            return 'next'
        if any(nm['id'] in personal for nm in r['nodes']):
            return 'personal'
        if any(nm['id'] in proactive for nm in r['nodes']):
            return 'proactive'
        return 'local'

    def condition_for(r, grp):
        st = r['st']
        if r['closed'] or grp == 'paused':
            return ''
        if grp == 'check':
            return '核对前置' if st['dependencyReview'] else ''
        if r['waitLabels']:
            labels = r['waitLabels']
            return '等 ' + '、'.join(labels[:2]) + (f' 等 {len(labels)} 项' if len(labels) > 2 else '')
        if grp == 'active':
            return ''
        if grp in ('release', 'service'):
            return '核对启动条件'
        if grp == 'design':
            return '仅设计'
        if r['part']:
            return '部分可做'
        return '可继续' if st['s'] == '部分合入' else '可开始'

    for r in rows:
        r['group'] = row_group(r)
        r['condition'] = condition_for(r, r['group'])
        r['level'] = max(level(nm['id']) for nm in r['nodes'])
        r['rank'] = PRIORITY.index(r['code']) if r['code'] in PRIORITY else len(PRIORITY)

    rows.sort(key=lambda r: (r['level'], r['rank']))

    deliveries = {}
    groups = {'active': [], 'next': [], 'ready': [], 'design': [], 'check': [], 'paused': []}
    for r in rows:
        st = r['st']
        item = st['item']
        entry = {
            'code': r['code'],
            'anchor': item['anchor'],
            'batch': r['batch']['id'],
            'title': r['title'],
            'kind': item.get('kind') or '',
            'status': st['s'],
            'progressText': st['progressText'],
            'condition': r['condition'],
            'group': r['group'],
            'prs': st['prs'],
            'openPrs': st['openPrs'],
            'parts': st['parts'],
            'who': st['who'],
            'note': st['note'],
            'waiting': [p['code'] for p in r['wait']],
            'partial': [p['code'] for p in r['part']],
            'externalPrereqs': r['external'],
        }
        if st['dependencyReview']:
            entry['dependencyReview'] = st['dependencyReview']
        if (item.get('display') or {}).get('scope'):
            entry['scope'] = item['display']['scope']
        deliveries[r['code']] = entry
        if r['group'] in groups:
            groups[r['group']].append(r['code'])

    return {
        'revision': revision,
        'generatedAt': generated_at,
        'cutoff': cutoff,
        'counts': {k: len(v) for k, v in groups.items()},
        'groups': groups,
        'deliveries': deliveries,
        'otherPrs': list(other_prs),
    }
