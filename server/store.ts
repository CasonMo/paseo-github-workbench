import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { matchesIdentity, runSchema, stateSchema, type GitHubIdentity, type RunRecord, type WorkbenchState } from "../shared/contracts";
import { taskStatus } from "../shared/inbox";
import {
  DEFAULT_EXTERNAL_PR_PROMPT, DEFAULT_ISSUE_FOLLOWUP_PROMPT, DEFAULT_ISSUE_PROMPT,
  DEFAULT_PR_FOLLOWUP_PROMPT, DEFAULT_PR_REVIEW_PROMPT,
} from "../shared/prompts";

const preferences = stateSchema.pick({ repos: true, externalPr: true, ui: true });
type Preferences = z.output<typeof preferences>;
const persisted = stateSchema.extend({
  repos: stateSchema.shape.repos.unwrap(),
  runs: runSchema.loose().array().default([]),
  accounts: z.record(z.string(), preferences).optional(),
}).loose();
type StoredState = WorkbenchState & { accounts?: Record<string, Preferences> };

export function stateDirectory() {
  return join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state"), "paseo-github-workbench");
}

export function itemKey(identity: GitHubIdentity, repo: string, kind: RunRecord["kind"], number: number) {
  return JSON.stringify([identity.host, identity.viewer, repo.toLowerCase(), kind, number]);
}

let changes = 0;
let version = 0;
let writing: Promise<void> = Promise.resolve();
const listeners = new Set<(revision: number) => void>();

export function policyVersion() {
  return version;
}

export function subscribeState(listener: (revision: number) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function profile(state: StoredState, identity?: GitHubIdentity): Preferences {
  if (!identity) return preferences.parse({});
  const saved = state.accounts?.[JSON.stringify([identity.host, identity.viewer])];
  if (saved) return saved;
  if (state.accounts) return preferences.parse({});
  return {
    repos: state.repos.map(repo => ({ ...repo, enabled: false })),
    externalPr: { ...state.externalPr, enabled: false },
    ui: state.ui,
  };
}

function migratePrompts(repos: StoredState["repos"], externalPr: { prompt: string }) {
  const legacy = (prompt: string) => prompt.includes("只输出一个 JSON");
  for (const config of repos) {
    if (legacy(config.prReview.prompt)) config.prReview.prompt = DEFAULT_PR_REVIEW_PROMPT;
    if (legacy(config.prReview.followUpPrompt)) config.prReview.followUpPrompt = DEFAULT_PR_FOLLOWUP_PROMPT;
    if (legacy(config.issueHandle.prompt)) config.issueHandle.prompt = DEFAULT_ISSUE_PROMPT;
    if (legacy(config.issueHandle.followUpPrompt)) config.issueHandle.followUpPrompt = DEFAULT_ISSUE_FOLLOWUP_PROMPT;
  }
  if (legacy(externalPr.prompt)) externalPr.prompt = DEFAULT_EXTERNAL_PR_PROMPT;
}

export function updateSettings(identity: GitHubIdentity, change: (settings: Preferences) => void) {
  return updateState(state => {
    const settings = profile(state, identity);
    change(settings);
    (state.accounts ??= {})[JSON.stringify([identity.host, identity.viewer])] = settings;
  });
}

export function screenState(state: StoredState, identity?: GitHubIdentity): WorkbenchState {
  return stateSchema.parse({
    ...profile(state, identity),
    seen: {},
    commentIds: {},
    runs: identity ? state.runs.filter(run => matchesIdentity(identity, run.identity)) : [],
    sessions: identity ? state.sessions.filter(session => matchesIdentity(identity, session.identity)) : [],
  });
}

async function load(): Promise<StoredState> {
  let raw: string;
  try {
    raw = await readFile(join(stateDirectory(), "state.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return stateSchema.parse({});
    throw new Error("STATE_UNREADABLE");
  }
  try {
    const state = persisted.parse(JSON.parse(raw));
    const configs = new Map<string, WorkbenchState["repos"][number]>();
    for (const config of state.repos) {
      const key = config.repo.toLowerCase();
      if (!configs.has(key) || !config.enabled) configs.set(key, config);
    }
    state.repos = [...configs.values()];
    state.externalPr.prompt = state.externalPr.prompt.replace("（不要 push，除非评论明确要求）", "（仅本地，永不 push）");
    migratePrompts(state.repos, state.externalPr);
    for (const settings of Object.values(state.accounts ?? {})) migratePrompts(settings.repos, settings.externalPr);
    return state;
  } catch {
    throw new Error("STATE_INVALID");
  }
}

export async function readState(identity?: GitHubIdentity): Promise<StoredState> {
  await writing;
  const state = await load();
  return identity ? { ...state, ...profile(state, identity) } : state;
}

function policies(state: StoredState) {
  return JSON.stringify(Object.entries(state.accounts ?? {}).map(([key, settings]) => [key, settings.repos, settings.externalPr]));
}

async function commit(mutate: (state: StoredState) => void): Promise<StoredState> {
  const state = await load();
  const before = policies(state);
  mutate(state);
  const latest = new Map<string, RunRecord>();
  for (const run of state.runs) {
    if (run.identity) latest.set(itemKey(run.identity, run.repo, run.kind, run.number), run);
  }
  const pending = new Set([...latest.values()].filter(run => taskStatus(run) === "confirm"));
  const expired = new Set(state.runs
    .filter(run => ["done", "failed", "blocked"].includes(run.status) && !run.resultPending && !run.writePending &&
      !run.needsPermission && !pending.has(run))
    .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
    .slice(0, -200));
  state.runs = state.runs.filter(run => !expired.has(run));
  const latestSessions = new Set(state.runs.map(run => run.sessionId));
  state.sessions = state.sessions.filter(session => !session.archived || latestSessions.has(session.id));
  const snapshot = persisted.parse(state);
  const path = join(stateDirectory(), "state.json");
  const temp = `${path}.${process.pid}.tmp`;
  try {
    await mkdir(stateDirectory(), { recursive: true, mode: 0o700 });
    await writeFile(temp, JSON.stringify(snapshot, null, 2), { mode: 0o600 });
    await rename(temp, path);
  } catch {
    await unlink(temp).catch(() => {});
    throw new Error("STATE_SAVE_FAILED");
  }
  if (before !== policies(snapshot)) version++;
  changes++;
  for (const listener of listeners) listener(changes);
  return snapshot;
}

export function updateState(mutate: (state: StoredState) => void) {
  const result = writing.then(() => commit(mutate));
  writing = result.then(() => {}, () => {});
  return result;
}
