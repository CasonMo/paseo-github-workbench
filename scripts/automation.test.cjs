const assert = require("node:assert/strict");
const { beforeEach, mock, test } = require("node:test");
const { stateSchema } = require("../shared/contracts.ts");

const repo = "owner/name";
const identity = { viewer: "owner", host: "example.com" };
const item = { number: 1, author: { login: "author" }, headRefOid: "first", labels: [{ name: "Agent" }] };
const comment = { id: "first", createdAt: "2026-01-01T00:00:00.900Z", author: "author", body: "feedback" };
const { itemKey } = require("../server/store.ts");
const listPullRequests = mock.fn(async () => prs);
let state, version, actor, prs, issues, board, comments, requests, closed, accept;

mock.module("../server/store.ts", { exports: {
  itemKey, policyVersion: () => version, readState: async () => structuredClone(state),
  updateState: async mutate => { mutate(state); return structuredClone(state); },
} });
mock.module("../server/github.ts", { exports: {
  currentIdentity: async () => actor, listRepos: async () => [repo, repo.toUpperCase()],
  listPullRequests, listIssues: async () => issues,
  readBoard: async () => board, fetchComments: async () => comments,
} });
mock.module("../server/engine.ts", { exports: {
  reconcile: async (_paseo, _identity, items) => { closed = items; },
  dispatch: async (_paseo, request) => {
    requests.push(request);
    if (accept instanceof Error) throw accept;
    if (!accept) return null;
    const target = [request.identity, request.repo, request.kind, request.number];
    state.seen[acceptedKey(...target, request.observedSha ?? "", !!request.external)] = "1";
    if (request.comments || !state.commentIds[`${itemKey(...target)}:comments`]) {
      saveCursor(state, ...target, request.comments ?? comments);
    }
    return { messageState: "accepted" };
  },
} });
const { acceptedKey, saveCursor } = require("../server/cursors.ts");
const { pollRepo, tick } = require("../server/automation.ts");
const poll = () => pollRepo({}, state.repos[0], actor);

beforeEach(() => {
  state = stateSchema.parse({ repos: [{ repo, prReview: { enabled: true, authors: " AUTHOR " },
    issueHandle: { enabled: true, authors: "author" } }] });
  actor = identity;
  version = 1;
  accept = true;
  prs = issues = comments = board = [];
  requests = [];
  closed = undefined;
});

test("migration only baselines; accepted heads, identities and repo aliases stay distinct", async () => {
  state.seen[`${repo}:baseline`] = "legacy";
  prs = [item];
  assert.equal(await poll(), 0);
  comments = [comment];
  assert.equal(await poll(), 0);
  prs = [{ ...item, headRefOid: "second" }];
  assert.equal(await poll(), 1);
  assert.equal(requests[0].observedSha, "second");
  state.repos[0].repo = repo.toUpperCase();
  assert.equal(await poll(), 0);
  prs = [item];
  assert.equal(await poll(), 1);
  prs = [{ ...item, headRefOid: "second" }];
  assert.equal(await poll(), 0);
  for (const account of [{ ...identity, host: "other.example" }, { ...identity, viewer: "another" }]) {
    actor = account;
    assert.equal(await poll(), 0);
    prs = [{ ...item, headRefOid: actor.viewer }];
    assert.equal(await poll(), 1);
  }
  assert.equal(requests.length, 4);
});

test("allowlists apply to items and feedback; rejected batches retry without losing same-second IDs", async () => {
  await poll();
  const other = { ...item, number: 2, author: { login: "other" } };
  prs = [other, { ...item, isDraft: true }];
  issues = [item, other, { ...item, number: 3, labels: [] }];
  comments = [comment];
  accept = false;
  assert.equal(await poll(), 0);
  accept = new Error("unconfirmed");
  assert.equal(await poll(), 0);
  accept = true;
  assert.equal(await poll(), 1);
  assert.deepEqual(requests.map(request => [request.kind, request.number]), Array(3).fill(["issue", 1]));
  const late = { ...comment, id: "late", createdAt: "2026-01-01T00:00:00Z" };
  comments = [comment, late, { ...comment, id: "bot", body: "paseo-github-workbench" },
    { ...comment, id: "other", author: "other" }];
  accept = false;
  assert.equal(await poll(), 0);
  accept = true;
  assert.equal(await poll(), 1);
  assert.deepEqual(requests.at(-1).comments, [late]);
  assert.equal(await poll(), 0);
});

test("policy changes invalidate both the first scan and later dispatches", async () => {
  state.repos[0].issueHandle.enabled = false;
  const changePolicy = async () => { version++; return prs; };
  listPullRequests.mock.mockImplementationOnce(changePolicy);
  await poll();
  assert.deepEqual(state.seen, {});
  await poll();
  prs = [item];
  listPullRequests.mock.mockImplementationOnce(changePolicy);
  assert.equal(await poll(), 0);
  assert.equal(await poll(), 1);
  assert.equal(requests[0].policyVersion, version);
});

test("timestamp-only cursor baselines visible IDs, never advances over invalid or rejected comments", async () => {
  await poll();
  prs = [item];
  await poll();
  const key = `${itemKey(identity, repo, "pr", 1)}:comments`;
  state.seen[key] = comment.createdAt;
  delete state.commentIds[key];
  const next = { ...comment, id: "next", createdAt: "2026-01-01T00:00:01Z" };
  comments = [next, { ...comment, id: "" }];
  assert.equal(await poll(), 0);
  assert.equal(state.commentIds[key], undefined);
  comments = [next, comment];
  accept = false;
  assert.equal(await poll(), 0);
  assert.deepEqual(state.commentIds[key], ["first"]);
  assert.equal(state.seen[key], comment.createdAt);
  accept = true;
  const late = { ...comment, id: "late" };
  comments = [late, next, comment];
  assert.equal(await poll(), 1);
  assert.deepEqual(requests.at(-1).comments, [late, next]);
  assert.deepEqual(state.commentIds[key], ["next"]);
  assert.equal(await poll(), 0);
});

test("single repo overrides global, forced ticks bypass intervals but never overlap", async () => {
  const single = state.repos[0];
  state.repos.unshift({ ...single, repo: "*", prReview: { enabled: true, authors: "" } });
  single.enabled = false;
  await tick({}, true);
  assert.deepEqual(state.seen, {});
  single.enabled = true;
  single.issueHandle.enabled = false;
  await tick({}, true);
  issues = [item];
  prs = [item, { ...item, number: 2, author: { login: "other" } }];
  await tick({});
  assert.equal(requests.length, 0);
  const scans = listPullRequests.mock.callCount();
  await Promise.all([tick({}, true), tick({}, true)]);
  assert.equal(listPullRequests.mock.callCount() - scans, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].policyVersion, version);
  assert.equal(requests[0].automatic, true);
});

test("external follow-up is draft-only, ignores self and disabled repos, reconciles closed items", async () => {
  actor = { ...identity, viewer: "author" };
  state.externalPr.enabled = true;
  state.repos[0].enabled = false;
  prs = [item];
  const open = { repo, kind: "pr", number: 1, author: "Author", state: "open" };
  board = [open, { ...open, state: "merged", number: 2 }, { ...open, kind: "issue", state: "closed", number: 3 }];
  await tick({}, true);
  assert.deepEqual(closed, board.slice(1));
  assert.deepEqual(state.seen, {});
  state.repos[0].enabled = true;
  await tick({}, true);
  const feedback = { ...comment, id: "reply", author: "reviewer" };
  comments = [comment, feedback];
  await tick({}, true);
  await tick({}, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].external, true);
  assert.equal(requests[0].observedSha, item.headRefOid);
  assert.deepEqual(requests[0].comments, [feedback]);
});

test("comments authored by the signed-in viewer never trigger follow-ups", async () => {
  state.repos[0].prReview.authors = "";
  state.seen[`${itemKey(identity, repo, "pr", 0)}:baseline`] = "1";
  prs = [item];
  state.seen[acceptedKey(identity, repo, "pr", 1, item.headRefOid, false)] = "1";
  state.seen[`${itemKey(identity, repo, "pr", 1)}:comments`] = comment.createdAt;
  comments = [{ ...comment, id: "mine", author: identity.viewer, createdAt: "2026-01-02T00:00:00Z" }];
  assert.equal(await poll(), 0);
  assert.equal(requests.length, 0);
});

test("PRs authored by the signed-in viewer are never auto-reviewed", async () => {
  await poll();
  prs = [{ ...item, author: { login: identity.viewer } }];
  assert.equal(await poll(), 0);
  assert.equal(requests.length, 0);
});
