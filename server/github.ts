import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { BoardItem, GitHubIdentity, itemDetailSchema } from "../shared/contracts";
import { ghHost, ghWrite, repoName, WriteBlocked } from "./gh";
import {
  currentIdentity, pages, query, targetNumber, verified, verifyItem, type Kind,
} from "./github-query";

export { cloneRepo } from "./gh";
export { authStatus, currentIdentity } from "./github-query";
export type { BoardItem } from "../shared/contracts";
export type ItemDetail = Omit<z.output<typeof itemDetailSchema>, "identity" | "repo" | "kind" | "number">;

const execFileAsync = promisify(execFile);
const commitSha = z.string().regex(/^[0-9a-f]{40}$/i);

export async function fetchOrigin(repoPath: string): Promise<void> {
  try {
    await execFileAsync("git", ["-C", repoPath, "fetch", "origin", "--prune"], { maxBuffer: 8 * 1024 * 1024 });
  } catch {
    console.warn("[paseo-github-workbench] git fetch 失败，使用本地基线继续");
  }
}

export async function worktreeHead(dir: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", dir, "rev-parse", "--verify", "HEAD^{commit}"]);
    return verified(commitSha, stdout.trim());
  } catch {
    return "";
  }
}

export interface GhItem {
  number: number;
  title: string;
  body: string;
  url: string;
  author: { login: string };
  labels: { name: string }[];
  headRefOid?: string;
  isDraft?: boolean;
  state?: string;
}

const summaryFields = `title state author { login }
  labels(first: 100) { nodes { name } pageInfo { hasNextPage } }`;
const author = z.object({ login: z.string().min(1) }).nullable();
const label = z.object({ name: z.string() });
const summary = z.object({
  __typename: z.enum(["PullRequest", "Issue"]), number: targetNumber, title: z.string(), url: z.url(),
  author, state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  labels: z.object({ nodes: z.array(label), pageInfo: z.object({ hasNextPage: z.literal(false) }) }),
});
const issue = summary.extend({ body: z.string() });
const pull = issue.extend({ headRefOid: commitSha, isDraft: z.boolean() });

function itemFields(kind: Kind) {
  return `${summaryFields} body ${kind === "pr" ? "headRefOid isDraft" : ""}`;
}

function normalizeItem(row: z.infer<typeof issue>, kind: Kind, identity: GitHubIdentity): GhItem {
  verifyItem(row, kind, identity.host);
  const { __typename, labels, author, ...item } = row;
  return { ...item, labels: labels.nodes, author: author ?? { login: "" } };
}

async function listOpen(repo: string, kind: Kind, identity: GitHubIdentity): Promise<GhItem[]> {
  const rows = await pages(identity, { repo }, kind === "pr" ? "pullRequests" : "issues",
    `__typename number url ${itemFields(kind)}`, kind === "pr" ? pull : issue);
  return rows.map(row => {
    if (row.state !== "OPEN") throw new WriteBlocked();
    return normalizeItem(row, kind, identity);
  });
}

export function listPullRequests(repo: string, identity: GitHubIdentity): Promise<GhItem[]> {
  return listOpen(repo, "pr", identity);
}

export function listIssues(repo: string, identity: GitHubIdentity): Promise<GhItem[]> {
  return listOpen(repo, "issue", identity);
}

export async function fetchItem(repo: string, kind: Kind, number: number, identity: GitHubIdentity): Promise<GhItem> {
  const row = await query(identity, itemFields(kind), { repo, item: { kind, number } });
  return normalizeItem(verified(kind === "pr" ? pull : issue, row), kind, identity);
}

export async function fetchHead(repo: string, number: number, identity: GitHubIdentity): Promise<string> {
  const row = await query(identity, "headRefOid", { repo, item: { kind: "pr", number } });
  return verified(commitSha, row.headRefOid);
}

const defaultBranch = z.object({ target: z.object({ oid: commitSha, tree: z.object({ oid: commitSha }) }) });

export async function fetchDefaultBranch(repo: string, identity: GitHubIdentity) {
  const row = await query(identity, "defaultBranchRef { target { ... on Commit { oid tree { oid } } } }", { repo });
  return verified(defaultBranch, row.defaultBranchRef).target;
}

const commentFields = "author { login } body createdAt";
const comment = z.object({ author, body: z.string(), createdAt: z.iso.datetime() })
  .transform(row => ({ ...row, author: row.author?.login ?? "" }));

export function fetchComments(repo: string, kind: Kind, number: number, identity: GitHubIdentity) {
  return pages(identity, { repo, item: { kind, number } }, "comments", commentFields,
    comment.and(z.object({ id: z.string().trim().min(1) })));
}

const check = z.union([
  z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable() }),
  z.object({ context: z.string(), state: z.string() }),
]);
const checkContexts = z.object({
  nodes: z.array(check),
  totalCount: z.int().nonnegative().optional(),
  pageInfo: z.object({ hasNextPage: z.boolean() }).optional(),
});
const detail = issue.extend({
  comments: z.object({ nodes: z.array(comment) }),
  isDraft: z.boolean().optional(),
  mergeable: z.string().optional(),
  reviewDecision: z.string().nullish(),
  commits: z.object({ nodes: z.array(z.object({ commit: z.object({
    statusCheckRollup: z.object({ contexts: checkContexts }).nullable(),
  }) })) }).optional(),
});
const prDetailFields = `isDraft mergeable reviewDecision
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) {
    totalCount pageInfo { hasNextPage }
    nodes {
      ... on CheckRun { name status conclusion }
      ... on StatusContext { context state }
    }
  } } } } }`;

export async function fetchDetail(repo: string, kind: Kind, number: number, identity: GitHubIdentity): Promise<ItemDetail> {
  const fields = `${summaryFields} body comments(last: 100) { nodes { ${commentFields} } }
    ${kind === "pr" ? prDetailFields : ""}`;
  const row = verified(detail, await query(identity, fields, { repo, item: { kind, number } }));
  const rollup = row.commits?.nodes[0]?.commit.statusCheckRollup;
  const contexts = rollup?.contexts;
  const checks = (contexts?.nodes ?? []).map(entry => "name" in entry
    ? { ...entry, conclusion: entry.conclusion ?? "" }
    : { name: entry.context, status: entry.state, conclusion: "" });
  if (kind === "pr" && rollup !== null &&
      (!contexts || contexts.pageInfo?.hasNextPage !== false || contexts.totalCount !== contexts.nodes.length)) {
    checks.push({ name: "INCOMPLETE_CHECKS", status: "PENDING", conclusion: "" });
  }
  return {
    title: row.title, body: row.body, url: row.url, author: row.author?.login ?? "", state: row.state,
    labels: row.labels.nodes.map(label => label.name), comments: row.comments.nodes,
    isDraft: row.isDraft ?? false, mergeable: row.mergeable ?? "", reviewDecision: row.reviewDecision ?? "",
    checks,
  };
}

export async function listRepos(identity: GitHubIdentity): Promise<string[]> {
  const rows = await pages(identity, {}, "repositories", "nameWithOwner", z.object({ nameWithOwner: repoName }));
  return rows.map(row => row.nameWithOwner);
}

export async function listLabels(repo: string, identity: GitHubIdentity): Promise<string[]> {
  const rows = await pages(identity, { repo }, "labels", "name", label);
  return rows.map(row => row.name);
}

export async function listCollaborators(repo: string, identity: GitHubIdentity): Promise<string[]> {
  const rows = await pages(identity, { repo }, "collaborators", "login", author.unwrap());
  return rows.map(row => row.login);
}

const boardRow = summary.extend({
  updatedAt: z.iso.datetime(), repository: z.object({ nameWithOwner: repoName }), isDraft: z.boolean().optional(),
});
const boardCache = new Map<string, { expires: number; items: BoardItem[] }>();
type BoardState = "open" | "closed" | "all";

async function search(identity: GitHubIdentity, kind: Kind, state: BoardState, scope: "user" | "author"): Promise<BoardItem[]> {
  const filter = `is:${kind} ${scope}:${identity.viewer}${state === "all" ? "" : ` is:${state}`} sort:updated-desc`;
  const type = kind === "pr" ? "PullRequest" : "Issue";
  const fields = `... on ${type} { __typename number url ${summaryFields}
    updatedAt repository { nameWithOwner } ${kind === "pr" ? "isDraft" : ""} }`;
  const rows = await pages(identity, { filter }, "search", fields, boardRow);
  return rows.map(row => {
    verifyItem(row, kind, identity.host);
    return {
      repo: row.repository.nameWithOwner, kind, number: row.number, title: row.title, url: row.url,
      author: row.author?.login ?? "", updatedAt: row.updatedAt, state: row.state.toLowerCase(),
      isDraft: row.isDraft ?? false, labels: row.labels.nodes.map(label => label.name),
    };
  });
}

export async function readBoard(
  identity: GitHubIdentity, kind: Kind | "all", state: BoardState, readOnly: boolean,
): Promise<BoardItem[]> {
  const key = JSON.stringify([identity.host, identity.viewer, kind, state, readOnly]);
  for (const [cacheKey, entry] of boardCache) {
    if (entry.expires <= Date.now()) boardCache.delete(cacheKey);
  }
  const cached = boardCache.get(key);
  if (cached) {
    await currentIdentity(identity);
    return cached.items;
  }
  const kinds: Kind[] = kind === "all" ? ["pr", "issue"] : [kind];
  const batches = await Promise.all(kinds.flatMap(type => [
    search(identity, type, state, "user"), search(identity, type, state, "author"),
  ]));
  await currentIdentity(identity);
  const unique = new Map<string, BoardItem>();
  for (const row of batches.flat()) unique.set(`${row.repo.toLowerCase()}#${row.number}`, row);
  const items = [...unique.values()].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  boardCache.set(key, { expires: Date.now() + 60_000, items });
  return items;
}

function checkWrite(repo: string, number: number, identity: GitHubIdentity | undefined): asserts identity is GitHubIdentity {
  if (!identity?.viewer || identity.host !== ghHost() ||
      !repoName.safeParse(repo).success || !targetNumber.safeParse(number).success) throw new WriteBlocked();
}

export async function postComment(
  repo: string, kind: Kind, number: number, body: string, identity: GitHubIdentity | undefined,
): Promise<string> {
  checkWrite(repo, number, identity);
  if (kind !== "pr" && kind !== "issue") throw new WriteBlocked();
  await currentIdentity(identity);
  return ghWrite(identity, [kind, "comment", String(number), "--repo", `${identity.host}/${repo}`, "--body", body]);
}
