"""Print only the source records requested by a human reviewer. Does not edit the manifest."""
import argparse
import json
from pathlib import Path
import sys

tools = Path(__file__).resolve().parent
sys.path.insert(0,str(tools))
from data import N, MAP, STAGE, MOVED, M1, FINAL
from roadmap import assign_nodes, catalog, cross_sections, fingerprint, indexes, owner, review_rule

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('reference',type=Path)
group = parser.add_mutually_exclusive_group(required=True)
group.add_argument('--node')
group.add_argument('--common', metavar='BATCH')
group.add_argument('--section', metavar='ANCHOR')
args = parser.parse_args()
saved = json.loads((tools/'reviewed-inputs.json').read_text())
if args.section is not None:
    index = cross_sections((args.reference/'dependencies.md').read_text())
    keys = sorted(k for k in set(saved['cross_batch'])|set(index) if k.split('|')[0]==args.section)
    result = {'cross_batch':{key:index.get(key) for key in keys}}
else:
    batches = catalog(args.reference,{n[0] for n in N},STAGE,'preview')
    if args.common:
        value = batches[args.common]['_common_source']
        result = {'common':{args.common:fingerprint(value) if value else None}}
    else:
        nodes = assign_nodes(batches,N,saved['groups'],MAP)
        anchors,by_batch = indexes(batches,nodes)
        u = args.node
        record, clause = review_rule(u,nodes[u],batches[owner(u)],anchors,by_batch,set(MOVED))
        result = {'exceptions':{u:record},'clauses':{u:clause}}
        if u in (M1,FINAL):
            result['gates'] = {u:batches[u]['_gate']}
print(json.dumps(result,ensure_ascii=False,indent=2))
