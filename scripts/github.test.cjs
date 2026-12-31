const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const child = require("node:child_process");
const { syncBuiltinESMExports } = require("node:module");
const { promisify } = require("node:util");

const original = child.execFile;
const host = process.env.GH_HOST;
process.env.GH_HOST = "github.com";
let replies = [];
let calls = [];
child.execFile = () => assert.fail("unexpected subprocess");
child.execFile[promisify.custom] = async (file, args) => {
  calls.push({ file, args });
  const reply = replies.shift();
  if (reply instanceof Error) throw reply;
  return { stdout: typeof reply === "string" ? reply : JSON.stringify(reply) };
};
syncBuiltinESMExports();
after(() => {
  child.execFile = original;
  syncBuiltinESMExports();
  if (host === undefined) delete process.env.GH_HOST;
  else process.env.GH_HOST = host;
});

const api = require("../server/github.ts");
const { writeEnabled, WriteBlocked } = require("../server/gh.ts");
const identity = { host: "github.com", viewer: "owner" };
const repo = "owner/name";
const sha = "a".repeat(40);
const createdAt = "2026-01-01T00:00:00Z";
const author = { login: "owner" };
const item = {
  id: "item1", __typename: "PullRequest", number: 1, title: "Example", body: "", author,
  url: "https://github.com/owner/name/pull/1", state: "OPEN", headRefOid: sha, isDraft: false,
  labels: { nodes: [{ name: "bug" }], pageInfo: { hasNextPage: false } },
};
const response = (data, login = "owner") => ({
  data: { viewer: { login, url: "https://github.com/" + login }, ...data },
});
const repository = (fields, login) => response({ repository: { nameWithOwner: repo, ...fields } }, login);
const page = (nodes, totalCount = nodes.length, endCursor = null) => ({
  nodes, totalCount, pageInfo: { hasNextPage: endCursor !== null, endCursor },
});
function mock(...values) {
  replies = values;
  calls = [];
}

test("automation reads every page with viewer, refuses partial results and changed viewers", async () => {
  const first = repository({ pullRequests: page([item], 2, "next") });
  const second = { pullRequests: page([{ ...item, id: "item2", number: 2, url: item.url.slice(0, -1) + "2" }], 2) };
  mock(first, repository(second));
  const rows = await api.listPullRequests(repo, identity);
  assert.deepEqual(rows.map(row => row.number), [1, 2]);
  assert.deepEqual(rows[0].labels, [{ name: "bug" }]);
  assert.ok(calls[1].args.includes("cursor=next"));
  for (const { file, args } of calls) {
    assert.equal(file, "gh");
    assert.deepEqual(args.slice(0, 4), ["api", "graphql", "--hostname", identity.host]);
    assert.match(args[5], /^query=query Workbench\(/);
    assert.match(args.join(" "), /viewer\s*\{\s*login url/);
  }
  mock(first, repository(second, "other"));
  await assert.rejects(api.listPullRequests(repo, identity), WriteBlocked);
  mock(repository({ pullRequests: page([item], 2) }));
  await assert.rejects(api.listPullRequests(repo, identity));
  mock(first, first);
  await assert.rejects(api.listPullRequests(repo, identity));
  mock({ ...repository({ issues: page([]) }), errors: [{ message: "private" }] });
  await assert.rejects(api.listIssues(repo, identity), error => !error.message.includes("private"));
});

test("single item verifies target and retains actual state and head", async () => {
  mock(repository({ item: { ...item, state: "MERGED" } }), repository({ item }), repository({ item }));
  assert.equal((await api.fetchItem(repo, "pr", 1, identity)).state, "MERGED");
  assert.equal(await api.fetchHead(repo, 1, identity), sha);
  await assert.rejects(api.fetchItem(repo, "issue", 1, identity), WriteBlocked);
  mock(repository({ item: { ...item, url: "https://example.com/owner/name/pull/1" } }));
  await assert.rejects(api.fetchHead(repo, 1, identity), WriteBlocked);
});

test("default branch proof requires the requested repository, viewer and valid commit and tree IDs", async () => {
  const target = { oid: sha, tree: { oid: "b".repeat(40) } };
  const branch = { defaultBranchRef: { target } };
  mock(repository(branch), repository(branch, "other"), repository({ ...branch, nameWithOwner: "other/name" }),
    repository({ defaultBranchRef: null }), repository({ defaultBranchRef: { target: { ...target, tree: { oid: "invalid" } } } }));
  assert.deepEqual(await api.fetchDefaultBranch(repo, identity), target);
  assert.match(calls[0].args[5], /defaultBranchRef.*tree/);
  for (let attempt = 0; attempt < 4; attempt++) await assert.rejects(api.fetchDefaultBranch(repo, identity));
});

test("repo, label, collaborator and issue lists bind the same viewer and repository", async () => {
  const owned = response({});
  owned.data.viewer.repositories = page([{ id: "repo1", nameWithOwner: repo }]);
  const issue = { ...item, __typename: "Issue", url: "https://github.com/owner/name/issues/1" };
  mock(owned, repository({ labels: page([{ id: "label1", name: "bug" }]) }),
    repository({ collaborators: page([{ id: "user1", ...author }]) }), repository({ issues: page([issue]) }));
  assert.deepEqual(await api.listRepos(identity), [repo]);
  assert.deepEqual(await api.listLabels(repo, identity), ["bug"]);
  assert.deepEqual(await api.listCollaborators(repo, identity), ["owner"]);
  assert.equal((await api.listIssues(repo, identity))[0].state, "OPEN");
  mock(repository({ nameWithOwner: "other/name", labels: page([]) }));
  await assert.rejects(api.listLabels(repo, identity), WriteBlocked);
  const wrongHost = response({});
  wrongHost.data.viewer.url = "https://example.com/owner";
  mock(wrongHost);
  await assert.rejects(api.currentIdentity(identity), WriteBlocked);
});

test("comments require stable IDs; detail normalizes both check types", async () => {
  const comment = { id: "comment1", author, createdAt, body: "Example" };
  const comments = page([comment]);
  const contexts = page([{ context: "build", state: "SUCCESS" }, { name: "test", status: "IN_PROGRESS", conclusion: null }]);
  const commits = { nodes: [{ commit: { statusCheckRollup: { contexts } } }] };
  const next = { ...comment, id: "comment2" };
  mock(repository({ item: { ...item, comments: page([comment], 2, "next") } }),
    repository({ item: { ...item, comments: page([next], 2) } }),
    repository({ item: { ...item, comments, commits, mergeable: "UNKNOWN", reviewDecision: null } }));
  assert.deepEqual(await api.fetchComments(repo, "pr", 1, identity),
    [{ ...comment, author: "owner" }, { ...next, author: "owner" }]);
  const detail = await api.fetchDetail(repo, "pr", 1, identity);
  assert.deepEqual(detail.comments, [{ author: "owner", createdAt, body: "Example" }]);
  assert.deepEqual(detail.checks.map(check => check.status), ["SUCCESS", "IN_PROGRESS"]);
  mock(repository({ item: { ...item, comments: page([{ ...comment, id: "" }]) } }));
  await assert.rejects(api.fetchComments(repo, "pr", 1, identity));
});

test("a green first page cannot stand in for incomplete PR checks", async () => {
  const green = Array.from({ length: 100 }, (_, index) => ({ name: String(index), status: "COMPLETED", conclusion: "SUCCESS" }));
  for (const contexts of [page(green, 101, "next"), page(green, 101), { nodes: green }, page(green)]) {
    const commits = { nodes: [{ commit: { statusCheckRollup: { contexts } } }] };
    mock(repository({ item: { ...item, comments: page([]), commits, mergeable: "MERGEABLE", reviewDecision: null } }));
    const { checks } = await api.fetchDetail(repo, "pr", 1, identity);
    assert.match(calls[0].args[5], /contexts\(first: 100\)\s*\{\s*totalCount pageInfo \{ hasNextPage \}/);
    assert.deepEqual(checks.slice(0, 100), green);
    assert.equal(checks.some(check => check.status === "PENDING"), contexts.totalCount !== 100);
  }
});

test("board caches complete searches only, per viewer, and verifies cached reads", async () => {
  const search = page([{ ...item, updatedAt: createdAt, repository: { nameWithOwner: repo } }]);
  const board = response({ search });
  mock(board, response({ search }, "other"));
  await assert.rejects(api.readBoard(identity, "pr", "open", false), WriteBlocked);
  mock(board, board, response({}));
  assert.equal((await api.readBoard(identity, "pr", "open", false)).length, 1);
  mock(response({}));
  assert.equal((await api.readBoard(identity, "pr", "open", false)).length, 1);
  mock(response({}, "other"));
  await assert.rejects(api.readBoard(identity, "pr", "open", false), WriteBlocked);
  const empty = response({ search: page([]) }, "other");
  mock(empty, empty, response({}, "other"));
  assert.deepEqual(await api.readBoard({ ...identity, viewer: "other" }, "pr", "open", false), []);
});

test("writes stay limited to validated comments on the configured host", async () => {
  mock();
  assert.equal(writeEnabled, true);
  await assert.rejects(api.postComment(repo, "pr", 1, "Example", { ...identity, host: "ghe.example.com" }), WriteBlocked);
  await assert.rejects(api.postComment("owner/..", "pr", 1, "Example", identity), WriteBlocked);
  await assert.rejects(api.cloneRepo(repo, "--help"), WriteBlocked);
  await assert.rejects(api.listLabels("owner/..", identity));
  assert.equal(calls.length, 0);
  mock(new Error("private"), "private not JSON");
  assert.doesNotMatch((await api.authStatus()).message, /private/);
  await assert.rejects(api.listCollaborators(repo, identity), error => !error.message.includes("private"));
});

test("a comment posts only after verifying the matching viewer and host", async () => {
  mock(response({}), "posted");
  assert.equal(await api.postComment(repo, "issue", 1, "Example reply", identity), "posted");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].file, "gh");
  assert.ok(calls[0].args.includes("graphql"));
  assert.deepEqual(calls[1].args.slice(0, 3), ["issue", "comment", "1"]);
  assert.ok(calls[1].args.includes("--repo") && calls[1].args.includes("github.com/owner/name"));
  assert.ok(calls[1].args.includes("--body") && calls[1].args.includes("Example reply"));
  mock(response({}, "other"));
  await assert.rejects(api.postComment(repo, "pr", 1, "Example", identity), WriteBlocked);
  assert.equal(calls.length, 1);
});
