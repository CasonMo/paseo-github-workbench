import { inboxGroups, matchesIdentity, type BoardItem, type GitHubIdentity, type InboxGroup, type RunRecord } from "./contracts";

export { inboxGroups, type InboxGroup };
export type InboxRow = { item: BoardItem; latest?: RunRecord; group: InboxGroup };

export function taskStatus(run: RunRecord) {
  if (run.completion || run.dismissed || run.merged) return "done";
  if (run.status === "done" && run.error === "REVIEW_REQUIRED") return "blocked";
  if (run.status === "done") return "confirm";
  if (run.status === "blocked" && run.error === "WRITE_BLOCKED") return "confirm";
  return run.status;
}

export function canComplete(run: RunRecord) {
  return !run.needsPermission && !run.writePending && !run.resultPending &&
    run.status !== "running" && taskStatus(run) !== "done";
}

function group(item: BoardItem, run: RunRecord | undefined, identity: GitHubIdentity): InboxGroup {
  if (item.state === "closed" || item.state === "merged" || run?.completion || run?.merged || run?.dismissed) return "done";
  if (run?.external || item.repo.split("/")[0].toLowerCase() !== identity.viewer) return "external";
  if (!run) return "ready";
  if (run.needsPermission || run.resultPending) return "attention";
  if (run.writePending) return "running";
  const status = taskStatus(run);
  if (status === "awaiting_merge" || status === "confirm") return "confirm";
  return status === "done" || status === "running" ? status : "attention";
}

export function groupItems(items: BoardItem[], runs: RunRecord[], identity: GitHubIdentity): InboxRow[] {
  const key = (item: BoardItem | RunRecord) => `${item.repo.toLowerCase()}:${item.kind}:${item.number}`;
  const rows = new Map(items.map(item => [key(item), item]));
  const latest = new Map<string, RunRecord>();
  for (const run of runs) {
    if (matchesIdentity(identity, run.identity)) latest.set(key(run), run);
  }
  for (const [id, run] of latest) {
    if (rows.has(id)) continue;
    const { repo, kind, number, title, author, url, updatedAt } = run;
    const state = run.merged || run.completion === "merged" ? "merged" : run.completion === "closed" ? "closed" : "open";
    rows.set(id, { repo, kind, number, title, author, url, updatedAt, state, isDraft: false, labels: [] });
  }
  return Array.from(rows.values(), item => {
    const run = latest.get(key(item));
    return { item, latest: run, group: group(item, run, identity) };
  });
}

export function needsAttention(row: InboxRow) {
  return row.group === "attention" || row.group === "confirm" || row.group === "ready";
}
