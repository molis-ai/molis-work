# L2 platform-limit backlog (coordinator, 12-05) — one lane, one branch, after X1/L1 merge

From L1/U1/pl-* Codex reports. Each item: remove the platform-imposed business cap (AGENTS 严禁静默截断) and give the shared contract a cursor/next page; list each as 由拒变放 (decision 70).
1. storage overview-index `readLibrary`/`replace` stream instead of whole read (L1 report); `page_size` has no max (decide: plugin's own).
2. local-host `apps/local-host/src/plugin-directory-read.ts` `MAX_ENTRIES=1000` (U plan §5-6).
3. Shared local JSON body 256,000 bytes (`web-http.ts LOCAL_WEB_BODY_BYTES`, work-terminal-http.ts) — judge: physical/DoS bound (keep, C-class) vs business cap.
4. presentation contract `subjects` count cap, no next page (`packages/contracts/src/platform/presentation.ts:165`) — Risk home shows max 5 (pl-ai gap 1).
5. search-sources / file-sources: paged out but source must read full set for collection version; file index path depth 32 segments (`file-sources.ts:65,119`); workflow-content start list whole array (`workflow-content.ts:58`) (pl-ai gap 2).
6. project search 50 per page / 50 kinds filter (`packages/contracts/src/services/search.ts:157`) (pl-ai gap 3).
7. SDK manifest `SUMMARY_LIMIT=120` → assigned to X lane after the 5 manifest.ts PRs merge (x-line-pending-summary-limit.md).
