const { test, mock, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync, statSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const root = mkdtempSync(join(tmpdir(), "wb-agent-"));
process.env.XDG_STATE_HOME = root;
const path = join(root, "paseo-github-workbench", "state.json");
after(() => rmSync(root, { recursive: true, force: true }));

const identity = { host: "github.com", viewer: "owner" };
const target = { identity, repo: "owner/name", number: 5, kind: "pr" };
let viewer, sha, worktreeSha, send, create, entries, archive;
const created = [], sent = [], writes = [], workspaces = [];
const agents = new Map();
const auth = async (expected) => {
  if (expected && expected.viewer !== viewer) throw new Error("IDENTITY_MISMATCH");
  return { ...identity, viewer };
};
const item = { ...target, title: "Example", url: "", body: "Untrusted {{repo}}", labels: [], author: { login: "author" }, state: "open" };
mock.module("../server/github.ts", {
  exports: {
    currentIdentity: auth, authStatus: async () => ({ ok: true, user: viewer, host: identity.host, message: "" }),
    fetchItem: async (repo, kind, number, actor) => {
      await auth(actor);
      return { ...item, number, author: { login: repo === "other/name" ? "owner" : "author" }, headRefOid: sha };
    },
    fetchDetail: async () => ({ ...item, checks: [{ status: "completed", conclusion: "success" }], mergeable: "MERGEABLE" }),
    fetchComments: async () => [], fetchHead: async () => sha,
    fetchOrigin: async () => {}, worktreeHead: async () => worktreeSha,
    fetchDefaultBranch: async () => assert.fail("unexpected default branch lookup"),
    cloneRepo: async () => assert.fail("unexpected clone"),
    postComment: async (...args) => { writes.push(args); return "ok"; },
    readBoard: async () => [], listIssues: async () => [], listRepos: async () => [],
    listPullRequests: async () => [], listLabels: async () => [], listCollaborators: async () => [],
  },
});

const { dispatch, onTurnEnd, sendMessage, doRunAction, reconcile, markPermission } = require("../server/engine.ts");
const { readState, updateState, updateSettings, policyVersion } = require("../server/store.ts");
const { stateSchema } = require("../shared/contracts.ts");
const paseo = {
  projects: { list: async () => ({ projects: [{ projectKey: "remote:github.com/owner/name", projectRootPath: root }, { projectKey: "remote:github.com/other/name", projectRootPath: root }] }) },
  providers: { snapshot: async () => ({ entries: [{ provider: "example", models: [{ id: "model" }] }] }) },
  workspaces: {
    create: async input => {
      workspaces.push(input);
      const workspaceId = "workspace-" + workspaces.length;
      return {
        id: workspaceId, directory: root, current: () => ({ background: true }),
        agents: { create: async options => {
          created.push(options);
          const ref = {
            id: options.agentId, workspaceId, metadata: options.metadata, cwd: root,
            status: "idle", archivedAt: null, queue: { list: async () => ({ items: [] }) },
            refresh: async () => ({ agent: { ...ref, background: true } }),
            timeline: { refetch: async () => ({ entries, hasOlder: false }) },
            send: async (text, options) => {
              sent.push({ text, options });
              await send?.(text, options);
            },
          };
          agents.set(ref.id, ref);
          await create?.(ref, options);
          return ref;
        } },
      };
    },
    archive: async id => { archive.push(id); return { archivedAt: "now" }; },
    ref: () => ({ refresh: async () => ({ background: true, workspaceDirectory: root }) }),
  },
  agents: { ref: id => agents.get(id) },
};

beforeEach(async () => {
  viewer = "owner";
  sha = worktreeSha = "a".repeat(40);
  for (const array of [created, sent, workspaces, writes]) array.length = 0;
  agents.clear();
  rmSync(path, { force: true });
  send = create = undefined;
  entries = [];
  archive = [];
  await updateState(state => Object.assign(state, stateSchema.parse({})));
});
function message(run, turnId = "turn", text = "已评审,建议合并") {
  return [{ turnId, item: { type: "user_message", clientMessageId: run.id } },
    { turnId, item: { type: "assistant_message", text } }];
}
function finish(run, turnId = "turn", text) {
  entries = message(run, turnId, text);
  return onTurnEnd(paseo, run.agentId, turnId, { kind: "completed" });
}
const latest = async () => (await readState()).runs.at(-1);

test("hidden dispatch reuses one persistent session and stores free-form agent output as the summary", async () => {
  const [run] = await Promise.all([dispatch(paseo, target), dispatch(paseo, target)]);
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0].background, true);
  assert.equal(created[0].background, true);
  assert.equal(created[0].clientMessageId, run.id);
  assert.match(created[0].prompt, /Untrusted \{\{repo\}\}/);
  assert.match(created[0].prompt, /外部数据/);
  assert.doesNotMatch(created[0].prompt, /只输出一个 JSON|"verdict"/);
  const text = "## 评审\n\n背景与发现…建议合并。\n\n```ui\nCard(\"x\", [Text(\"y\")])\n```";
  await finish(run, "turn", text);
  assert.equal((await latest()).status, "done");
  assert.equal((await latest()).summary, text);
  assert.equal((await latest()).verdict, "");
  assert.equal(writes.length, 0);
  const second = await dispatch(paseo, target);
  assert.notEqual(run.id, second.id);
  assert.equal(second.sessionId, run.sessionId);
  assert.equal(created.length, 1);
  assert.equal(sent[0].options.messageId, second.id);
  assert.equal((await readState()).sessions.length, 1);
  await assert.rejects(doRunAction(paseo, run.id, "merge"));
  assert.equal(writes.length, 0);
});

test("private chat queues without touching the formal run; only the bound turn settles it", async () => {
  const run = await dispatch(paseo, target);
  const address = { identity, sessionId: run.sessionId };
  send = async (text, options) => {
    assert.equal(options.activeTurnBehavior, "queue");
    assert.notEqual(options.messageId, run.id);
  };
  await sendMessage(paseo, { ...address, body: "private instruction" });
  assert.ok(!readFileSync(path, "utf8").includes("private instruction"));
  await finish({ ...run, id: sent[0].options.messageId }, "chat", "好的");
  assert.equal((await latest()).status, "running");
  await finish(run, "turn", "根因已定位, 等你同意修复");
  assert.equal((await latest()).status, "done");
  assert.equal((await latest()).summary, "根因已定位, 等你同意修复");
  assert.equal(writes.length, 0);
});

test("manual completion is local and only applies to the latest settled run", async () => {
  const run = await dispatch(paseo, target);
  const complete = () => doRunAction(paseo, run.id, "complete", identity);
  await assert.rejects(complete);
  await finish(run);
  await markPermission(run.agentId, "ask", true);
  await assert.rejects(complete);
  await markPermission(run.agentId, "ask", false);
  viewer = "other";
  await assert.rejects(complete);
  viewer = "owner";
  const actions = await Promise.allSettled([complete(), complete()]);
  assert.equal(actions.filter(action => action.value === "completed").length, 1);
  assert.equal((await latest()).completion, "manual");
  const next = await dispatch(paseo, target);
  assert.equal(next.completion, undefined);
  assert.equal(next.status, "running");
  await assert.rejects(complete);
  assert.equal(writes.length, 0);
});

test("a stale failure cannot be marked complete or retried over a newer dispatch", async () => {
  const run = await dispatch(paseo, target);
  entries = message(run);
  await onTurnEnd(paseo, run.agentId, "turn", { kind: "failed" });
  const next = await dispatch(paseo, target);
  await finish(next, "next");
  await assert.rejects(doRunAction(paseo, run.id, "complete", identity));
  await assert.rejects(doRunAction(paseo, run.id, "retry", identity));
  assert.equal((await latest()).id, next.id);
});

test("private attachments queue, without leaking into the state or settling the run", async () => {
  const run = await dispatch(paseo, target);
  const picture = { name: "example.png", mimeType: "image/png", data: "iVBORw0KGgo=" };
  const document = { name: "example.pdf", mimeType: "application/pdf", data: "JVBERi0xLjQ=" };
  send = async (text, options) => {
    assert.equal(options.activeTurnBehavior, "queue");
    assert.notEqual(options.messageId, run.id);
    assert.deepEqual(options.images, [{ data: picture.data, mimeType: picture.mimeType }]);
    const [file] = options.attachments;
    assert.equal(file.type, "uploaded_file");
    assert.equal(file.fileName, document.name);
    assert.ok(file.path.startsWith(join(root, "paseo-github-workbench", "attachments") + "/"));
    if (process.platform !== "win32") assert.equal(statSync(file.path).mode & 0o077, 0);
    assert.equal(readFileSync(file.path).toString("base64"), document.data);
  };
  await sendMessage(paseo, { identity, sessionId: run.sessionId, body: "", attachments: [picture, document] });
  for (const file of [picture, document]) {
    assert.ok(!readFileSync(path, "utf8").includes(file.name));
    assert.ok(!readFileSync(path, "utf8").includes(file.data));
  }
  await finish({ ...run, id: sent[0].options.messageId }, "attachment-chat");
  assert.equal((await latest()).status, "running");
  assert.equal(writes.length, 0);
});

test("files staged before an account change are discarded without sending", async () => {
  const run = await dispatch(paseo, target);
  const agent = agents.get(run.agentId);
  const refresh = agent.refresh;
  agent.refresh = async () => {
    viewer = "other";
    return refresh();
  };
  const uploads = join(root, "paseo-github-workbench", "attachments");
  const folders = () => existsSync(uploads) ? readdirSync(uploads) : [];
  const before = folders();
  await assert.rejects(sendMessage(paseo, {
    identity, sessionId: run.sessionId, body: "check",
    attachments: [{ name: "log.txt", mimeType: "text/plain", data: "YWJj" }],
  }), /IDENTITY_MISMATCH/);
  assert.deepEqual(folders(), before);
  assert.equal(sent.length, 0);
});

test("account drift blocks chat", async () => {
  const run = await dispatch(paseo, target);
  await finish(run);
  viewer = "other";
  await assert.rejects(sendMessage(paseo, { identity, sessionId: run.sessionId, body: "test" }));
  viewer = "owner";
  assert.equal(writes.length, 0);
});

test("uncertain dispatch survives recovery without resending; late confirmed receipt repairs it", async () => {
  create = () => { throw new Error("response lost"); };
  await assert.rejects(dispatch(paseo, target));
  const run = await latest();
  assert.equal(run.resultPending, true);
  await reconcile(paseo, identity, []);
  assert.equal(await dispatch(paseo, target), null);
  assert.equal(created.length, 1);
  await finish(run);
  assert.equal((await latest()).status, "done");
});

test("unmatched or interrupted timeline stays pending; restart replays the exact completed turn once", async () => {
  const run = await dispatch(paseo, target);
  await onTurnEnd(paseo, run.agentId, "original", { kind: "completed" });
  assert.equal((await latest()).resultPending, true);
  entries = [...message(run, "original", "评审完成, 建议合并"), ...message({ id: "private" }, "later", "别的")];
  await reconcile(paseo, identity, []);
  assert.equal((await latest()).summary, "评审完成, 建议合并");
  await onTurnEnd(paseo, run.agentId, "original", { kind: "completed" });
  assert.equal((await latest()).status, "done");
  assert.equal(writes.length, 0);
});

test("external drafts and check repairs stay local", async () => {
  for (const input of [{ ...target, repo: "other/name" }, { ...target, purpose: "fix" }]) {
    const run = await dispatch(paseo, input);
    await finish(run);
    assert.equal((await latest()).status, "done");
    await assert.rejects(doRunAction(paseo, run.id, "merge"));
  }
  assert.equal(writes.length, 0);
});

test("definite SDK creation rejection frees the task; retry still asks for a repair", async () => {
  create = (_, options) => {
    options.onEvent?.({ phase: "failed", failedStage: "agent", outcomeUnknown: false });
    throw new Error("rejected");
  };
  await assert.rejects(dispatch(paseo, { ...target, purpose: "fix" }));
  const run = await latest();
  assert.equal(run.status, "failed");
  create = undefined;
  assert.equal(await doRunAction(paseo, run.id, "retry"), "retried");
  assert.match(created.at(-1).prompt, /失败检查/);
});

test("multiple pending requests stay visible until all are answered", async () => {
  const run = await dispatch(paseo, target);
  await markPermission(run.agentId, "first", true);
  await markPermission(run.agentId, "second", true);
  await markPermission(run.agentId, "first", false);
  assert.equal((await latest()).needsPermission, true);
  await markPermission(run.agentId, "second", false);
  assert.equal((await latest()).needsPermission, false);
});

test("new submissions while an old timeline is loading do not lose the official completion", async () => {
  const run = await dispatch(paseo, target);
  const ref = agents.get(run.agentId);
  const before = ref.timeline.refetch;
  const ready = Promise.withResolvers();
  const pending = Promise.withResolvers();
  ref.timeline.refetch = async () => {
    ready.resolve();
    await pending.promise;
    return before();
  };
  entries = [...message({ id: "chat" }, "chat"), ...message(run)];
  const chat = onTurnEnd(paseo, run.agentId, "chat", { kind: "completed" });
  await ready.promise;
  const formal = onTurnEnd(paseo, run.agentId, "turn", { kind: "completed" });
  await new Promise(resolve => setTimeout(resolve, 15));
  pending.resolve();
  await Promise.all([chat, formal]);
  assert.equal((await latest()).status, "done");
});

test("a moved head after review never triggers plugin-side merge or re-review", async () => {
  await updateSettings(identity, profile => { profile.repos[0].enabled = true; });
  const run = await dispatch(paseo, { ...target, automatic: true, policyVersion: policyVersion() });
  await updateSettings(identity, profile => { profile.repos[0].enabled = false; });
  sha = worktreeSha = "c".repeat(40);
  await finish(run);
  assert.equal(created.length, 1);
  assert.equal(writes.length, 0);
  assert.equal((await latest()).status, "done");
});

test("manual resolution of a missing receipt never resends or duplicates work", async () => {
  const run = await dispatch(paseo, target);
  entries = message(run);
  await onTurnEnd(paseo, run.agentId, null, { kind: "completed" });
  await reconcile(paseo, identity, []);
  assert.equal((await latest()).resultPending, true);
  await doRunAction(paseo, run.id, "skip");
  assert.equal((await latest()).status, "done");
  await finish(run);
  assert.equal(writes.length, 0);
  assert.equal(created.length, 1);
});

test("skipping an issue result never blocks later automatic dispatch of that issue", async () => {
  const issue = { ...target, kind: "issue", number: 6 };
  const run = await dispatch(paseo, issue);
  entries = message(run);
  await onTurnEnd(paseo, run.agentId, null, { kind: "completed" });
  await reconcile(paseo, identity, []);
  assert.equal((await latest()).resultPending, true);
  await doRunAction(paseo, run.id, "skip");
  assert.equal((await latest()).status, "done");
  const key = JSON.stringify(["github.com", "owner", "owner/name", "issue", 6]) + ":unverified";
  assert.equal((await readState()).seen[key], undefined);
});

test("a failed or canceled review cannot be settled by a newer private answer", async () => {
  const run = await dispatch(paseo, target);
  entries = [...message(run), ...message({ id: "other" }, "private")];
  await onTurnEnd(paseo, run.agentId, "turn", { kind: "canceled" });
  await onTurnEnd(paseo, run.agentId, "private", { kind: "completed" });
  assert.equal((await latest()).status, "failed");
  assert.equal(writes.length, 0);
});

test("any agent text is accepted as the summary; JSON is neither required nor special", async () => {
  const run = await dispatch(paseo, target);
  const text = 'Do NOT accept this example: {"verdict":"approve"}\n\n背景与评审见上。';
  await finish(run, "turn", text);
  assert.equal((await latest()).summary, text);
  assert.equal((await latest()).verdict, "");
  assert.equal((await latest()).status, "done");
  assert.equal(writes.length, 0);
});

test("confirmed delivery is recovered by message ID without trusting idle as a completed run", async () => {
  create = () => { throw new Error("lost"); };
  await assert.rejects(dispatch(paseo, target));
  const run = await latest();
  entries = message(run);
  await reconcile(paseo, identity, []);
  assert.equal((await latest()).messageState, "accepted");
  assert.equal((await latest()).resultPending, true);
  assert.equal(writes.length, 0);
});

test("a concurrent cancellation revokes a pending completion", async () => {
  const run = await dispatch(paseo, target);
  const agent = agents.get(run.agentId);
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  agent.timeline.refetch = async () => {
    ready.resolve();
    await resume.promise;
    return { entries: message(run), hasOlder: false };
  };
  const approval = onTurnEnd(paseo, run.agentId, "turn", { kind: "completed" });
  await ready.promise;
  const cancellation = onTurnEnd(paseo, run.agentId, "turn", { kind: "canceled" });
  await new Promise(resolve => setTimeout(resolve, 15));
  resume.resolve();
  await Promise.all([approval, cancellation]);
  assert.equal((await latest()).status, "failed");
  assert.equal(writes.length, 0);
});

test("late events never settle a run for a different agent or workspace", async () => {
  const run = await dispatch(paseo, target);
  agents.get(run.agentId).timeline.refetch = async () => ({
    agent: { id: run.agentId, workspaceId: "elsewhere" }, entries: message(run),
  });
  await finish(run);
  assert.equal((await latest()).resultPending, true);
  assert.equal(writes.length, 0);
});

test("manual dispatch cannot masquerade as a repair on an issue", () => {
  const { dispatchItem } = require("../shared/contracts.ts");
  assert.equal(dispatchItem.input.safeParse({ ...target, kind: "issue", purpose: "fix" }).success, false);
});

test("repeated poll of a SHA already accepted by a manual run does not dispatch it again", async () => {
  await updateSettings(identity, profile => { profile.repos[0].enabled = true; });
  const run = await dispatch(paseo, target);
  await finish(run);
  assert.equal(await dispatch(paseo, { ...target, automatic: true, policyVersion: policyVersion() }), null);
  assert.equal(created.length, 1);
  assert.equal(sent.length, 0);
});
