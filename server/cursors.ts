import type { GitHubIdentity, WorkbenchState } from "../shared/contracts";
import { itemKey } from "./store";

const formal = ":accepted:formal:";

export function acceptedKey(
  identity: GitHubIdentity, repo: string, kind: "pr" | "issue", number: number, sha: string, external: boolean,
): string {
  return itemKey(identity, repo, kind, number) + (external ? ":accepted:draft:" : formal) + sha;
}

export function reviewedItems(seen: WorkbenchState["seen"]): Set<string> {
  const reviewed = new Set<string>();
  for (const key in seen) {
    const start = key.indexOf(formal);
    if (start > 0 && seen[key] === "1") reviewed.add(key.slice(0, start));
  }
  return reviewed;
}

export function commentSecond(at: string): number {
  return Math.floor(Date.parse(at) / 1000);
}

export function saveCursor(
  state: WorkbenchState, identity: GitHubIdentity, repo: string, kind: "pr" | "issue", number: number,
  comments: { id: string; createdAt: string }[],
): void {
  const key = `${itemKey(identity, repo, kind, number)}:comments`;
  const previous = state.seen[key];
  let latest = previous ?? new Date(0).toISOString();
  for (const { id, createdAt } of comments) {
    if (!id.trim() || !Number.isFinite(Date.parse(createdAt))) throw new Error("无法核实评论游标");
    if (Date.parse(createdAt) > Date.parse(latest)) latest = createdAt;
  }
  const second = commentSecond(latest);
  const ids = new Set(previous && commentSecond(previous) === second ? state.commentIds[key] : []);
  for (const { id, createdAt } of comments) {
    if (commentSecond(createdAt) === second) ids.add(id);
  }
  state.seen[key] = latest;
  state.commentIds[key] = [...ids].sort();
}
