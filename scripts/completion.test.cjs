const assert = require("node:assert/strict");
const { beforeEach, after, mock, test } = require("node:test");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const root = mkdtempSync(join(tmpdir(), "wb-completion-"));
process.env.XDG_STATE_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));
const directory = join(root, "workspace");
const env = { PATH: process.env.PATH, HOME: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
const git = (...args) => execFileSync("git", ["-C", directory, "-c", "user.name=Example",
  "-c", "user.email=user@example.com", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
  { encoding: "utf8", env }).trim();
const head = () => git("rev-parse", "HEAD");
const tree = () => git("rev-parse", "HEAD^{tree}");
const change = text => {
  writeFileSync(join(directory, "example"), text);
  git("add", "example");
  git("commit", "-qm", "example");
};
const identity = { host: "github.com", viewer: "owner" };
const target = { repo: "owner/name", number: 1, kind: "issue", identity };
let remote, viewer, itemState, beforeRead;
const fetchDefaultBranch = mock.fn(async () => {
  await beforeRead?.();
  return remote;
});
mock.module("../server/github.ts", { exports: {
  fetchDefaultBranch,
  cloneRepo: assert.fail, fetchHead: assert.fail, fetchDetail: assert.fail,
  currentIdentity: async expected => {
    if (expected.viewer !== viewer) throw new Error("IDENTITY_MISMATCH");
    return identity;
  },
  fetchItem: async () => ({ state: itemState, title: "Example", author: { login: "author" }, body: "", url: "", labels: [] }),
  worktreeHead: async () => head(), fetchOrigin: async () => {}, fetchComments: async () => [],
  postComment: async () => { throw new WriteBlocked("WRITE_BLOCKED"); },
} });
const { WriteBlocked } = require("../server/gh.ts");
const { readState, updateState, stateDirectory } = require("../server/store.ts");
const { dispatch, reconcile, onTurnEnd, markPermission } = require("../server/engine.ts");
let run, agent;
const archive = mock.fn(async () => ({ archivedAt: null, warnings: [{}] }));
const paseo = {
  projects: { list: async () => ({ projects: [{ projectKey: "remote:github.com/owner/name", projectRootPath: directory }] }) },
  agents: { ref: () => agent },
  workspaces: {
    create: async () => ({ id: "workspace", directory, current: () => ({ background: true }),
      agents: { create: async options => {
        agent = {
          id: options.agentId, workspaceId: "workspace", metadata: options.metadata, cwd: directory, background: true,
          status: "idle", queue: { list: async () => ({ items: [] }) }, refresh: async () => ({ agent }), send: async () => {},
          timeline: { refetch: async () => ({ entries: [
            { turnId: "turn", item: { type: "user_message", clientMessageId: run.id } },
            { turnId: "turn", item: { type: "assistant_message", text: "Already merged" } },
          ] }) },
        };
        return agent;
      } },
    }),
    ref: () => ({ refresh: async () => ({ background: true, workspaceDirectory: directory }) }),
    archive,
  },
};
const send = () => dispatch(paseo, { ...target, agent: { provider: "example/model", modeId: "", thinkingOptionId: "", advanced: "" } });
const finish = () => onTurnEnd(paseo, run.agentId, "turn", { kind: "completed" });
const check = () => reconcile(paseo, identity, []);
const latest = async () => (await readState()).runs.at(-1);

beforeEach(async () => {
  rmSync(stateDirectory(), { recursive: true, force: true });
  rmSync(directory, { recursive: true, force: true });
  execFileSync("git", ["init", "-q", directory], { env });
  change("base");
  archive.mock.resetCalls();
  fetchDefaultBranch.mock.resetCalls();
  beforeRead = undefined;
  itemState = "OPEN";
  viewer = identity.viewer;
  remote = { oid: head(), tree: { oid: tree() } };
  run = await send();
});

test("a legacy issue with equivalent remote content completes, but retains unpublished commits", async () => {
  change("fix");
  await finish();
  await updateState(state => {
    delete state.runs[0].baseSha;
    state.runs[0].createdAt = new Date(Number(git("show", "-s", "--format=%ct", "HEAD~1")) * 1000).toISOString();
  });
  change("follow-up");
  agent.status = "closed";
  remote = { oid: "b".repeat(40), tree: { oid: tree() } };
  await check();
  await check();
  const state = await readState();
  assert.equal(state.runs[0].completion, "landed");
  assert.equal(state.runs[0].landedSha, remote.oid);
  assert.equal(state.sessions[0].archived, false);
  assert.equal(state.sessions[0].archiveBlocked, true);
  assert.equal(archive.mock.callCount(), 0);
  assert.equal(fetchDefaultBranch.mock.callCount(), 1);
});

test("no local change, dirty files, and an unmatched remote never satisfy completion", async () => {
  assert.equal(run.baseSha, remote.oid);
  await finish();
  await check();
  assert.equal((await latest()).completion, undefined);
  run = await send();
  change("fix");
  await finish();
  await check();
  assert.equal((await latest()).completion, undefined);
  remote = { oid: head(), tree: { oid: tree() } };
  writeFileSync(join(directory, "unsaved"), "changes");
  await check();
  assert.equal((await latest()).completion, undefined);
  rmSync(join(directory, "unsaved"));
  await check();
  assert.equal((await latest()).completion, "landed");
  run = await send();
  assert.equal(run.baseSha, remote.oid);
  await finish();
  await check();
  assert.equal((await latest()).completion, undefined);
  assert.equal((await readState()).sessions[0].archiveBlocked, false);
});

test("the remote commit can advance beyond the fix; a host warning does not reopen a completed task", async () => {
  change("fix");
  await finish();
  git("update-ref", "refs/remotes/origin/main", head());
  const tip = git("commit-tree", git("rev-parse", "HEAD~1^{tree}"), "-p", head(), "-m", "other");
  remote = { oid: tip, tree: { oid: git("rev-parse", tip + "^{tree}") } };
  await check();
  assert.equal((await latest()).completion, undefined);
  writeFileSync(join(directory, "other"), "more");
  git("add", "other");
  const newTree = git("write-tree");
  git("restore", "--staged", "other");
  rmSync(join(directory, "other"));
  remote = { oid: git("commit-tree", newTree, "-p", head(), "-m", "next"), tree: { oid: newTree } };
  await check();
  assert.equal((await latest()).completion, "landed");
  assert.equal((await readState()).sessions[0].archiveBlocked, true);
  assert.equal(archive.mock.callCount(), 1);
  archive.mock.mockImplementationOnce(async () => ({ archivedAt: "now" }));
  await check();
  const session = (await readState()).sessions[0];
  assert.equal(session.archiveBlocked, false);
  assert.equal(session.archived, true);
  assert.equal((await latest()).completion, "landed");
});

test("a checkout of unrelated remote changes cannot stand in for a fix made by this run", async () => {
  change("upstream");
  const upstream = head();
  git("switch", "--detach", "--quiet", "HEAD~1");
  git("switch", "--detach", "--quiet", upstream);
  await finish();
  remote = { oid: head(), tree: { oid: tree() } };
  await check();
  assert.equal((await latest()).completion, undefined);
  assert.equal(fetchDefaultBranch.mock.callCount(), 0);
});

test("an identity change, new permission or mismatched session during proof cannot complete another task", async () => {
  change("fix");
  await finish();
  remote = { oid: head(), tree: { oid: tree() } };
  beforeRead = () => { viewer = "other"; };
  await check();
  assert.equal((await latest()).completion, undefined);
  viewer = identity.viewer;
  beforeRead = () => markPermission(agent.id, "question", true);
  await check();
  assert.equal((await latest()).completion, undefined);
  await markPermission(agent.id, "question", false);
  beforeRead = undefined;
  agent.workspaceId = "different";
  await check();
  assert.equal((await latest()).completion, undefined);
  assert.equal(archive.mock.callCount(), 0);
});

test("closed items are confirmed on GitHub before completing even a failure; busy workspaces stay put", async () => {
  await onTurnEnd(paseo, run.agentId, "turn", { kind: "failed" });
  const closed = [{ ...target, state: "closed" }];
  await reconcile(paseo, identity, closed);
  assert.equal((await latest()).completion, undefined);
  itemState = "CLOSED";
  agent.status = "running";
  await reconcile(paseo, identity, closed);
  assert.equal((await latest()).completion, "closed");
  assert.equal((await latest()).error, "AGENT_FAILED");
  assert.equal((await readState()).sessions[0].archiveBlocked, true);
  assert.equal(archive.mock.callCount(), 0);
});
