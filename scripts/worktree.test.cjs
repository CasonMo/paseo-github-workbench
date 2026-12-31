const { test, mock, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { promisify } = require("node:util");
const { createHash } = require("node:crypto");
const { tmpdir } = require("node:os");

const initial = "a".repeat(40);
const next = "b".repeat(40);
let current, dirty, unpublished, diverged, background, warnings;
const commands = [];
const archive = mock.fn(async () => ({ archivedAt: warnings ? null : "archived" }));
const execFile = () => assert.fail("No processes expected");
execFile[promisify.custom] = async (program, args) => {
  assert.equal(program, "git");
  assert.equal(args[0], "-C");
  assert.equal(args[1], tmpdir());
  const command = args[2];
  commands.push(command);
  if (command === "merge-base" && diverged) throw new Error("not a fast-forward");
  if (command === "switch") {
    assert.deepEqual(args.slice(3), ["--detach", next]);
    current = next;
  }
  if (command === "rev-list" && unpublished) return { stdout: current };
  return { stdout: command === "status" && dirty ? " M example" : "" };
};
mock.module("node:child_process", { exports: { execFile } });
mock.module("../server/github.ts", { exports: {
  worktreeHead: async () => current, fetchOrigin: async () => {},
  currentIdentity: async identity => identity, fetchHead: async () => next,
  cloneRepo: async () => assert.fail("unexpected clone"),
} });

const { prepareSession, archiveSession, SESSION_KEY } = require("../server/agent.ts");
const settings = { provider: "example/model", thinkingOptionId: "", modeId: "", advanced: "" };
const target = { identity: { host: "github.com", viewer: "owner" }, repo: "owner/name", number: 1, kind: "pr" };
const session = { ...target, id: "current", workspaceId: "workspace", agentId: "agent", headSha: initial,
  archived: false, external: false, configKey: createHash("sha256").update(JSON.stringify(settings)).digest("hex") };
const agent = { id: "agent", workspaceId: "workspace", metadata: { [SESSION_KEY]: "current" }, queue: { list: async () => ({ items: [] }) },
  status: "idle", cwd: tmpdir(), refresh: async () => ({ agent: { ...agent, background: true } }) };
const paseo = {
  projects: { list: async () => ({ projects: [{ projectKey: "remote:github.com/owner/name", projectRootPath: tmpdir() }] }) },
  agents: { ref: () => agent },
  workspaces: {
    ref: () => ({ refresh: async () => ({ background, workspaceDirectory: tmpdir() }) }),
    create: async () => ({ id: "new", current: () => ({ background }), directory: tmpdir() }),
    archive,
  },
};
const prepare = () => prepareSession(paseo, target, next, settings, false, session, () => {});

beforeEach(() => {
  current = initial;
  background = true;
  dirty = unpublished = diverged = warnings = false;
  archive.mock.resetCalls();
  commands.length = 0;
});

test("fast-forward reuses the verified background session with the reviewed head", async () => {
  const result = await prepare();
  assert.equal(result.session.id, session.id);
  assert.equal(result.session.headSha, next);
  assert.ok(commands.includes("merge-base"));
});

test("dirty or diverged workspace is preserved and replaced by a new session", async () => {
  for (const changed of [true, false]) {
    dirty = changed;
    diverged = !changed;
    await assert.rejects(prepare(), /SESSION_STALE/);
    assert.equal(commands.includes("switch"), false);
    assert.ok(archive.mock.calls.every(call => call.arguments[0] !== session.workspaceId));
  }
  current = next;
  const replacement = await prepare();
  assert.notEqual(replacement.session.id, session.id);
  assert.equal(replacement.session.archived, false);
});

test("archive refuses dirty files, unpublished commits, foreground workspaces or host warnings", async () => {
  agent.pendingPermissions = [{}];
  assert.equal(await archiveSession(paseo, session), false);
  agent.pendingPermissions = [];
  agent.queue.list = async () => ({ items: [{}] });
  assert.equal(await archiveSession(paseo, session), false);
  agent.queue.list = async () => ({ items: [] });
  agent.status = "running";
  assert.equal(await archiveSession(paseo, session), false);
  agent.status = "idle";
  dirty = true;
  assert.equal(await archiveSession(paseo, session), false);
  dirty = false;
  current = next;
  unpublished = true;
  assert.equal(await archiveSession(paseo, session), false);
  unpublished = false;
  background = false;
  assert.equal(await archiveSession(paseo, session), false);
  assert.equal(archive.mock.callCount(), 0);
  background = true;
  warnings = true;
  assert.equal(await archiveSession(paseo, session), false);
  warnings = false;
  assert.equal(await archiveSession(paseo, session), true);
  assert.deepEqual(archive.mock.calls.at(-1).arguments, ["workspace"]);
});
