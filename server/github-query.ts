import { z } from "zod";
import { matchesIdentity, type GitHubIdentity } from "../shared/contracts";
import { ghHost, ghQuery, repoName, WriteBlocked } from "./gh";

export type Kind = "pr" | "issue";
export const targetNumber = z.int().positive().max(2147483647);
const viewer = z.looseObject({ login: z.string().regex(/^\w[\w.-]*$/), url: z.url() });
const envelope = z.object({
  errors: z.array(z.unknown()).max(0).optional(),
  data: z.looseObject({ viewer }),
});
const repository = z.looseObject({ nameWithOwner: repoName });
const target = z.looseObject({ __typename: z.string(), number: targetNumber, url: z.url() });

export function verified<Result>(schema: z.ZodType<Result>, value: unknown): Result {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("无法核实 GitHub 查询结果。");
  return parsed.data;
}

function verifyUrl(url: string, host: string) {
  if (!url.startsWith(`https://${host}/`)) throw new WriteBlocked();
}

async function request(host: string, selection: string, args: Record<string, string | number>) {
  const { data } = verified(envelope, await ghQuery(host, selection, args));
  verifyUrl(data.viewer.url, host);
  if (host !== ghHost()) throw new WriteBlocked();
  return data;
}

const viewerFields = "viewer { login url }";

export async function authStatus() {
  let host = "";
  try {
    host = ghHost();
    const { viewer } = await request(host, `{ ${viewerFields} }`, {});
    return { ok: true, user: viewer.login, host, message: "" };
  } catch {
    return { ok: false, user: "", host, message: "无法核实 GitHub 账号，请检查 gh 安装和登录状态。" };
  }
}

export async function currentIdentity(expected?: GitHubIdentity): Promise<GitHubIdentity> {
  const auth = await authStatus();
  const identity = { host: auth.host, viewer: auth.user.toLowerCase() };
  if (!auth.ok || (expected && !matchesIdentity(expected, identity))) throw new WriteBlocked();
  return identity;
}

export function verifyItem(row: z.infer<typeof target>, kind: Kind, host: string, number?: number) {
  verifyUrl(row.url, host);
  if (row.__typename !== (kind === "pr" ? "PullRequest" : "Issue") ||
      (number !== undefined && row.number !== number)) throw new WriteBlocked();
}

type Variables = {
  repo?: string;
  item?: { kind: Kind; number: number };
  filter?: string;
  cursor?: string | null;
};

export async function query(identity: GitHubIdentity, fields: string, variables: Variables) {
  const { repo, item, filter, cursor } = variables;
  const declarations: string[] = [];
  const args: Record<string, string | number> = {};
  if (cursor !== undefined) {
    declarations.push("$cursor: String");
    if (cursor !== null) args.cursor = cursor;
  }
  if (filter !== undefined) {
    declarations.push("$filter: String!");
    args.filter = filter;
  }
  if (item) {
    declarations.push("$number: Int!");
    args.number = verified(targetNumber, item.number);
    const field = item.kind === "pr" ? "pullRequest" : "issue";
    fields = `item: ${field}(number: $number) { __typename number url ${fields} }`;
  }
  if (repo !== undefined) {
    [args.owner, args.name] = verified(repoName, repo).split("/");
    declarations.push("$owner: String!", "$name: String!");
    fields = `repository(owner: $owner, name: $name) { nameWithOwner ${fields} }`;
  }
  const document = `Workbench(${declarations.join(", ")}) { ${viewerFields} ${fields} }`;
  const data = await request(identity.host, document, args);
  const actual = { host: ghHost(), viewer: data.viewer.login.toLowerCase() };
  if (!matchesIdentity(identity, actual)) throw new WriteBlocked();
  if (repo === undefined) return data;
  const result = verified(repository, data.repository);
  if (result.nameWithOwner.toLowerCase() !== repo.toLowerCase()) throw new WriteBlocked();
  if (!item) return result;
  const row = verified(target, result.item);
  verifyItem(row, item.kind, identity.host, item.number);
  return row;
}

const pageSchema = z.object({
  totalCount: z.int().nonnegative(),
  pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().min(1).nullable() }),
  nodes: z.array(z.looseObject({ id: z.string().trim().min(1) })),
});

const connectionArgs = {
  pullRequests: "states: [OPEN], orderBy: {field: CREATED_AT, direction: ASC}",
  issues: "states: [OPEN], orderBy: {field: CREATED_AT, direction: ASC}",
  comments: "",
  repositories: "affiliations: [OWNER]",
  labels: "",
  collaborators: "",
  search: "type: ISSUE, query: $filter",
};

export async function pages<Result>(
  identity: GitHubIdentity, variables: Variables, connection: keyof typeof connectionArgs,
  fields: string, schema: z.ZodType<Result>,
): Promise<Result[]> {
  const count = connection === "search" ? "totalCount: issueCount" : "totalCount";
  const selection = `${connection}(first: 100, after: $cursor, ${connectionArgs[connection]}) {
    ${count} pageInfo { hasNextPage endCursor }
    nodes { ... on Node { id } ${fields} }
  }`;
  const owned = connection === "repositories";
  const document = owned ? `viewer { ${selection} }` : selection;
  const rows: Result[] = [];
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let total: number | undefined;
  while (true) {
    const result = await query(identity, document, { ...variables, cursor });
    const source = owned ? verified(viewer, result.viewer) : result;
    const page = verified(pageSchema, source[connection]);
    total ??= page.totalCount;
    if (total !== page.totalCount) break;
    for (const node of page.nodes) {
      ids.add(node.id);
      rows.push(verified(schema, node));
    }
    if (ids.size !== rows.length) break;
    if (!page.pageInfo.hasNextPage) {
      if (rows.length === total) return rows;
      break;
    }
    cursor = page.pageInfo.endCursor;
    if (!cursor || cursors.has(cursor) || !page.nodes.length || rows.length >= total) break;
    cursors.add(cursor);
  }
  throw new Error("GitHub 分页不完整，请稍后重试。");
}
