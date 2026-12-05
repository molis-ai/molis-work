#!/bin/bash
# usage: waiter.sh "<run ids>" "<pr numbers to watch for settled checks>" "<queued pr numbers>"
R=molis-ai/molis-work; runs="$1"; prs="$2"; queued="$3"
while true; do
  hit=""
  for r in $runs; do
    s=$(gh run view $r --repo $R --json status,conclusion -q '.status+":"+(.conclusion//"")' 2>/dev/null)
    case "$s" in completed:*) hit="$hit $r=$s";; esac
  done
  for n in $prs; do
    c=$(gh pr view $n --repo $R --json statusCheckRollup -q '[.statusCheckRollup[]|select((.status//"COMPLETED")!="COMPLETED" or (.state//"")=="PENDING")]|length' 2>/dev/null)
    f=$(gh pr view $n --repo $R --json statusCheckRollup -q '[.statusCheckRollup[]|select((.conclusion//"")=="FAILURE" or (.state//"")=="FAILURE")]|length' 2>/dev/null)
    t=$(gh pr view $n --repo $R --json statusCheckRollup -q '.statusCheckRollup|length' 2>/dev/null)
    if { [ "$c" = "0" ] && [ "${t:-0}" -ge 5 ]; } || [ "${f:-0}" != "0" ]; then hit="$hit PR#$n=pending:$c,failed:$f,total:$t"; fi
  done
  for n in $queued; do
    st=$(gh pr view $n --repo $R --json state,mergeStateStatus -q '.state' 2>/dev/null)
    inq=$(gh api graphql -f query='{repository(owner:"molis-ai",name:"molis-work"){mergeQueue(branch:"main"){entries(first:30){nodes{pullRequest{number}}}}}}' -q "[.data.repository.mergeQueue.entries.nodes[]|select(.pullRequest.number==$n)]|length" 2>/dev/null)
    if [ "$st" = "MERGED" ] || [ "$inq" = "0" ]; then hit="$hit Q#$n=$st,inqueue:$inq"; fi
  done
  if [ -n "$hit" ]; then echo "DONE:$hit"; break; fi
  sleep 120
done
for r in $runs; do
  echo -n "$r "; gh run view $r --repo $R --json status,conclusion,headBranch -q '"\(.headBranch) \(.status):\(.conclusion // "")"' | tr '\n' ' '
  gh api "repos/$R/actions/runs/$r/jobs?per_page=100" -q '[.jobs[]|(.conclusion // .status)]|group_by(.)|map("\(.[0]):\(length)")|join(" ")'
done
