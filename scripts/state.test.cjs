const assert = require("node:assert/strict");
const { test, after } = require("node:test");
const { mkdtempSync, rmSync, writeFileSync, readFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const root = mkdtempSync(join(tmpdir(), "workbench-test-"));
process.env.XDG_STATE_HOME = root;
after(() => rmSync(root, { recursive: true, force: true }));

const { stateSchema, repoSchema, runSchema, boardItemSchema, sessionSend, repoConfigFor, dispatchItem, uiPrefsSave, inboxGroups } = require("../shared/contracts.ts");
const { groupItems, needsAttention } = require("../shared/inbox.ts");
const { readState, updateSettings, updateState, subscribeState, screenState } = require("../server/store.ts");
const path = join(root, "paseo-github-workbench", "state.json");
const identity = { viewer: "owner", host: "github.com" };
const other = { viewer: "other", host: "github.com" };
const item = boardItemSchema.parse({ repo: "owner/name", number: 1, kind: "pr", author: "author", title: "Example", url: "", updatedAt: "" });
const run = runSchema.parse({ ...item, id: "example", identity, status: "running", createdAt: "" });

test("RPC rejects unscoped requests, invalid settings and unsafe repo paths", () => {
  assert.equal(sessionSend.input.safeParse({ sessionId: "id", identity, body: "  " }).success, false);
  assert.equal(sessionSend.input.safeParse({ sessionId: "id", body: "text" }).success, false);
  for (const repo of ["../name", "owner/..", "-opt/name", "x/y/z", "*"]) {
    assert.equal(dispatchItem.input.safeParse({ ...item, identity, repo }).success, false);
  }
  assert.equal(repoSchema.parse({ repo: "*", pollMinutes: -1 }).pollMinutes, 1);
  assert.equal(repoSchema.safeParse({ repo: "*", prReview: { agent: { advanced: "[]" } } }).success, false);
  const settings = [repoSchema.parse({ repo: "*" }), repoSchema.parse({ repo: "OWNER/name", enabled: false })];
  assert.equal(repoConfigFor(settings, item.repo).enabled, false);
  assert.equal(uiPrefsSave.input.safeParse({ identity, boardDate: "year" }).success, false);
  assert.equal(uiPrefsSave.input.safeParse({ identity, boardDate: "custom", boardSince: "2026-01-01", boardUntil: "2026-01-31" }).success, true);
  assert.equal(uiPrefsSave.input.safeParse({ identity, boardSince: "2026-01-01-extra" }).success, false);
  assert.equal(uiPrefsSave.input.safeParse({ identity, boardCollapsed: ["done", "ready"] }).success, true);
  assert.equal(uiPrefsSave.input.safeParse({ identity, boardCollapsed: ["unknown"] }).success, false);
});

test("date filter defaults to the past month and old preferences migrate", () => {
  assert.equal(stateSchema.parse({}).ui.boardDate, "30d");
  const migrated = stateSchema.parse({ ui: { boardKind: "pr", boardState: "open", boardRepo: "owner/name", language: "en" } }).ui;
  assert.equal(migrated.boardDate, "30d");
  assert.equal(migrated.boardSince, "");
  assert.equal(migrated.boardUntil, "");
  assert.deepEqual(migrated.boardCollapsed, ["done"]);
  assert.equal(stateSchema.parse({ ui: { boardCollapsed: [] } }).ui.boardCollapsed.length, 0);
  assert.equal(stateSchema.safeParse({ ui: { boardDate: "year" } }).success, false);
});

test("private messages accept files alone but reject unsafe names, paths and oversized batches", () => {
  const request = { sessionId: "id", identity, body: "" };
  const file = { name: "example.txt", mimeType: "text/plain", data: "YWJj" };
  const accepts = attachments => sessionSend.input.safeParse({ ...request, attachments }).success;
  assert.equal(accepts([file]), true);
  assert.equal(accepts([]), false);
  for (const change of [{ name: "../data" }, { name: ".." }, { name: "a\\b" }, { name: "a\nb" },
    { path: "/etc/example" }, { mimeType: "bad\ntype" }, { data: "" }, { data: "not-base64!" }]) {
    assert.equal(accepts([{ ...file, ...change }]), false);
  }
  assert.equal(accepts(Array(9).fill(file)), false);
  const large = { ...file, data: "YWJj".repeat(2 * 1024 * 1024) };
  assert.equal(accepts([large, large]), false);
});

test("inbox and badge deduplicate by item and show only the active identity", () => {
  assert.ok(inboxGroups.indexOf("external") > inboxGroups.indexOf("ready"));
  assert.ok(inboxGroups.indexOf("external") < inboxGroups.indexOf("done"));
  const visible = groupItems([item, { ...item, number: 2 }, { ...item, repo: "other/name" }], [
    { ...run, status: "failed" }, run, { ...run, identity: other, number: 3 },
    { ...run, number: 4, status: "held" }, { ...run, number: 5, resultPending: true },
  ], identity);
  assert.equal(visible.length, 5);
  assert.equal(visible.find(row => row.item.number === 1).group, "running");
  assert.equal(visible.filter(row => row.group === "attention").length, 2);
  assert.equal(visible.filter(row => row.group === "external").length, 1);
  assert.equal(visible.filter(row => row.group === "ready").length, 1);
});

test("only the latest task counts; completion, write restrictions and GitHub state are independent", () => {
  const issue = { ...item, kind: "issue" };
  const local = { ...run, kind: "issue", purpose: "issue", status: "blocked", error: "WRITE_BLOCKED" };
  const rows = groupItems([issue, { ...item, number: 6, state: "closed" }], [
    local, { ...local, completion: "landed" },
    { ...local, number: 2 }, { ...local, number: 3, status: "done", commentPosted: true },
    { ...run, number: 4, status: "done", purpose: "fix" },
    { ...run, number: 5, status: "failed" }, { ...run, number: 6, status: "failed" },
    { ...local, number: 7, dismissed: true }, { ...run, number: 8, status: "awaiting_merge" },
  ], identity);
  assert.deepEqual(rows.filter(needsAttention).map(row => row.item.number), [2, 3, 4, 5, 8]);
  assert.deepEqual(rows.filter(row => row.group === "confirm").map(row => row.item.number), [2, 3, 4, 8]);
  assert.deepEqual(rows.filter(row => row.group === "done").map(row => row.item.number), [1, 6, 7]);
});

test("commits serialize, notify after success, preserve active and 200 latest finished runs", async () => {
  const versions = [];
  const unsubscribe = subscribeState(revision => versions.push(revision));
  await Promise.all([updateState(state => { state.ui.language = "en"; }), updateState(state => {
    state.seen.private = "hidden";
    state.runs = Array.from({ length: 205 }, (_, index) => ({
      ...run, id: String(index), status: "done", updatedAt: String(index).padStart(3, "0")
    }));
    state.runs.push(run, { ...run, status: "held", id: "held" }, { ...run, identity: other, id: "alien" });
  })]);
  unsubscribe();
  assert.equal(versions.length, 2);
  const saved = await readState();
  assert.equal(saved.ui.language, "en");
  assert.equal(saved.runs.length, 203);
  assert.equal(saved.runs[0].id, "5");
  assert.equal(screenState(saved, identity).runs.length, 202);
  assert.deepEqual(screenState(saved, identity).seen, {});
  assert.equal(screenState(saved).runs.length, 0);
  const bytes = readFileSync(path, "utf8");
  await assert.rejects(updateState(state => { state.ui.language = "invalid"; }));
  assert.equal(readFileSync(path, "utf8"), bytes);
  await updateState(state => { state.ui.language = "zh"; });
  assert.equal(versions.length, 2);
});

test("rules are opt-in and are never activated by an account switch", async () => {
  assert.equal((await readState(identity)).repos[0].enabled, false);
  await updateSettings(identity, profile => {
    profile.repos[0].enabled = true;
    profile.externalPr.enabled = true;
  });
  assert.equal((await readState(identity)).repos[0].enabled, true);
  assert.equal((await readState(other)).repos[0].enabled, false);
  assert.equal(screenState(await readState(), other).externalPr.enabled, false);
  await updateSettings(other, profile => { profile.repos = []; });
  assert.equal((await readState(identity)).repos.length, 1);
  assert.equal((await readState(other)).repos.length, 0);
});

test("old settings migrate without re-enabling removed watches, corrupt file is not overwritten", async () => {
  writeFileSync(path, JSON.stringify({ repos: [], seen: { previous: "1" }, runs: [run] }));
  assert.deepEqual((await readState()).repos, []);
  await updateState(state => { state.ui.language = "en"; });
  assert.equal((await readState()).seen.previous, "1");
  for (const broken of ["{bad", "{}", '{"repos":"bad"}']) {
    writeFileSync(path, broken);
    await assert.rejects(updateState(() => {}));
    assert.equal(readFileSync(path, "utf8"), broken);
  }
  assert.ok(stateSchema.parse({}).sessions);
});

test("stored prompts that still demand JSON migrate to the free-form defaults; custom prompts stay", async () => {
  writeFileSync(path, JSON.stringify({ repos: [{
    repo: "owner/name",
    prReview: { prompt: "旧提示词: 最后只输出一个 JSON 对象", followUpPrompt: "自定义跟进, 不用 JSON" },
    issueHandle: { prompt: "旧 issue 提示词: 只输出一个 JSON", followUpPrompt: "旧跟进: 只输出一个 JSON" },
  }], externalPr: { prompt: "旧外部: 只输出一个 JSON" } }));
  const state = await readState();
  assert.match(state.repos[0].prReview.prompt, /先致谢/);
  assert.equal(state.repos[0].prReview.followUpPrompt, "自定义跟进, 不用 JSON");
  assert.match(state.repos[0].issueHandle.prompt, /先致谢/);
  assert.match(state.repos[0].issueHandle.followUpPrompt, /跟进/);
  assert.match(state.externalPr.prompt, /建议回复草稿/);
});
