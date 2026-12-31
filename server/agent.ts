import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { matchesIdentity, type AgentSettings, type RunRecord, type Target, type WorkSession } from "../shared/contracts";
import { cloneRepo, currentIdentity, fetchHead, fetchOrigin, worktreeHead } from "./github";
import { stateDirectory } from "./store";

export type PaseoApi = PluginHandlerContext["paseo"];
type Workspace = Awaited<ReturnType<PaseoApi["workspaces"]["create"]>>;
type AgentCreateConfig = Parameters<Workspace["agents"]["create"]>[0]["config"];
export const SESSION_KEY = "github-workbench.session";
export class DispatchRejected extends Error {}
const execute = promisify(execFile);

export function belongsTo(target: Target, record: Pick<Target, "kind" | "number" | "repo"> & Partial<Pick<Target, "identity">>) {
  return matchesIdentity(target.identity, record.identity) && record.repo.toLowerCase() === target.repo.toLowerCase()
    && record.kind === target.kind && record.number === target.number;
}

async function repoPath(paseo: PaseoApi, { identity, repo }: Target, check: () => void) {
  const { projects } = await paseo.projects.list();
  const remote = `remote:${identity.host}/${repo.toLowerCase()}`;
  const project = projects.find(entry => entry.projectKey?.toLowerCase() === remote);
  if (project) return project.projectRootPath;
  const dest = join(stateDirectory(), "repos", identity.host, identity.viewer, repo.toLowerCase());
  if (!existsSync(join(dest, ".git"))) {
    await currentIdentity(identity);
    check();
    await cloneRepo(repo, dest);
  }
  return dest;
}

async function defaultProvider(paseo: PaseoApi): Promise<string> {
  const snapshot = await paseo.providers.snapshot();
  for (const entry of snapshot.entries ?? []) {
    if (entry.enabled === false) continue;
    const models = (entry.models ?? []).filter((m) => m.isSelectable !== false);
    if (models.length === 0) continue;
    const model = models.find((m) => m.isDefault) ?? models[0];
    return `${entry.provider}/${model.id}`;
  }
  throw new Error("PROVIDER_UNAVAILABLE");
}

async function resolveAgentConfig(paseo: PaseoApi, settings: AgentSettings): Promise<AgentCreateConfig> {
  const base = settings.advanced.trim() ? JSON.parse(settings.advanced) : {};
  const provider = settings.provider.trim() || (await defaultProvider(paseo));
  const config = { ...base, provider } as AgentCreateConfig;
  if (settings.thinkingOptionId.trim()) config.thinkingOptionId = settings.thinkingOptionId.trim();
  if (settings.modeId.trim()) config.modeId = settings.modeId.trim();
  return config;
}

async function git(directory: string, ...args: string[]) {
  const result = await execute("git", ["-C", directory, ...args], { timeout: 30_000 });
  return result.stdout.trim();
}

async function advance(directory: string, target: Target, previous: string, next: string) {
  if (!/^[a-f0-9]{40}$/.test(next) || !/^[a-f0-9]{40}$/.test(previous)) return false;
  try {
    if (await git(directory, "status", "--porcelain")) return false;
    await git(directory, "fetch", "--no-tags", "origin", `refs/pull/${target.number}/head`);
    await git(directory, "merge-base", "--is-ancestor", previous, next);
    if (await worktreeHead(directory) !== previous || await git(directory, "status", "--porcelain")) return false;
    await git(directory, "switch", "--detach", next);
    return await worktreeHead(directory) === next;
  } catch {
    return false;
  }
}

export async function sessionAgent(paseo: PaseoApi, session: WorkSession) {
  const agent = paseo.agents.ref(session.agentId);
  const result = await agent.refresh();
  if (!result || result.agent.workspaceId !== session.workspaceId || result.agent.id !== session.agentId
      || result.agent.metadata?.[SESSION_KEY] !== session.id || !result.agent.background || !agent.cwd) {
    throw new Error("SESSION_UNAVAILABLE");
  }
  return agent;
}

export async function cleanHead(directory: string) {
  try {
    if (await git(directory, "status", "--porcelain", "--untracked-files=all", "--ignore-submodules=none")) return "";
    return await worktreeHead(directory);
  } catch {
    return "";
  }
}

async function idleWorkspace(paseo: PaseoApi, session: WorkSession) {
  if (session.archived || session.needsPermission || session.permissionIds?.length) return;
  const agent = await sessionAgent(paseo, session);
  if (agent.archivedAt || (agent.status !== "idle" && agent.status !== "closed") || agent.activeTurn || agent.pendingPermissions?.length) return;
  if ((await agent.queue.list()).items.length) return;
  const workspace = await paseo.workspaces.ref(session.workspaceId).refresh();
  if (workspace?.background && workspace.workspaceDirectory === agent.cwd) return workspace.workspaceDirectory;
}

async function issueBase(directory: string, run: RunRecord, head: string) {
  const history = await git(directory, "reflog", "show", "-100", "--date=unix", "--format=%H %gD %gs", "HEAD");
  const entries = history.split("\n").map(line => {
    const match = /^([0-9a-f]{40}) HEAD@\{(\d+)\}(?: (.*))?$/.exec(line);
    if (!match) throw new Error("SESSION_STALE");
    return { sha: match[1], time: Number(match[2]), action: match[3] ?? "" };
  });
  const start = Math.floor(Date.parse(run.createdAt) / 1000);
  const end = Math.floor(Date.parse(run.updatedAt) / 1000);
  const baseIndex = entries.findIndex(entry => !/^commit(?: \(amend\))?: /.test(entry.action) || entry.sha === run.baseSha);
  if (baseIndex < 1 || entries[0].sha !== head || !Number.isFinite(end) || entries[baseIndex - 1].time > end) return;
  if (!entries.slice(0, baseIndex).every(entry => entry.time >= start)) return;
  const base = entries[baseIndex].sha;
  if (run.baseSha) return base === run.baseSha ? base : undefined;
  const initial = entries.slice(baseIndex).every(entry => entry.sha === base && entry.time >= start &&
    (!entry.action || entry.action === "reset: moving to HEAD" || entry.action.startsWith("commit (initial): ")));
  return initial ? base : undefined;
}

export async function landedRevision(
  paseo: PaseoApi, session: WorkSession, run: RunRecord,
  defaultBranch: () => Promise<{ oid: string; tree: { oid: string } }>,
) {
  if (run.baseSha === "") return;
  const directory = await idleWorkspace(paseo, session);
  if (!directory) return;
  const head = await cleanHead(directory);
  if (!head || head === run.baseSha) return;
  const base = await issueBase(directory, run, head);
  if (!base) return;
  await git(directory, "merge-base", "--is-ancestor", base, head);
  const baseTree = await git(directory, "rev-parse", "--verify", base + "^{tree}");
  const tree = await git(directory, "rev-parse", "--verify", head + "^{tree}");
  if (tree === baseTree) return;
  const remote = await defaultBranch();
  if (remote.tree.oid === baseTree) return;
  if (remote.tree.oid !== tree) await git(directory, "merge-base", "--is-ancestor", head, remote.oid);
  if (await idleWorkspace(paseo, session) === directory && await cleanHead(directory) === head) return remote.oid;
}

export async function archiveSession(paseo: PaseoApi, session: WorkSession) {
  try {
    const directory = await idleWorkspace(paseo, session);
    if (!directory) return false;
    const head = await cleanHead(directory);
    if (!head || await git(directory, "rev-list", "--max-count=1", "HEAD", "--not", "--remotes=origin")) return false;
    await currentIdentity(session.identity);
    if (await cleanHead(directory) !== head || await idleWorkspace(paseo, session) !== directory) return false;
    const result = await paseo.workspaces.archive(session.workspaceId);
    return !!result.archivedAt && !result.error && !result.warnings?.length;
  } catch {
    return false;
  }
}

export async function prepareSession(
  paseo: PaseoApi, target: Target, headSha: string, settings: AgentSettings,
  external: boolean, previous: WorkSession | undefined, check: () => void,
) {
  const configKey = createHash("sha256").update(JSON.stringify(settings)).digest("hex");
  if (previous && !previous.archived && previous.external === external && previous.configKey === configKey) {
    const agent = await sessionAgent(paseo, previous);
    if (!agent.archivedAt && agent.cwd) {
      if (agent.status === "running" || agent.activeTurn || agent.pendingPermissions?.length) throw new Error("AGENT_BUSY");
      const actual = target.kind === "pr" ? await worktreeHead(agent.cwd) : "";
      check();
      if (target.kind === "pr" && !actual) throw new Error("SESSION_UNAVAILABLE");
      const same = actual === previous.headSha && (actual === headSha || await advance(agent.cwd, target, actual, headSha));
      if (same) return {
        session: { ...previous, headSha },
        directory: agent.cwd,
        creating: false,
        deliver: (messageId: string, prompt: string) => agent.send(prompt, { messageId, activeTurnBehavior: "queue" }),
      };
    }
  }
  const config = await resolveAgentConfig(paseo, settings);
  const cwd = await repoPath(paseo, target, check);
  check();
  await fetchOrigin(cwd);
  check();
  const { repo, kind, number, identity } = target;
  const title = `${repo}#${number} · ${kind === "pr" ? "PR" : "Issue"}`;
  const workspace = await paseo.workspaces.create({
    background: true,
    title,
    source: kind === "pr"
      ? { kind: "worktree", cwd, action: "checkout", checkoutSource: { kind: "change_request", forge: "github", number } }
      : { kind: "worktree", cwd, action: "branch-off", worktreeSlug: `issue-${number}` },
  });
  try {
    check();
    if (!workspace.directory || workspace.current()?.background !== true) throw new Error("SESSION_UNAVAILABLE");
    if (kind === "pr") {
      const actual = await worktreeHead(workspace.directory);
      if (!actual || (actual !== headSha && actual !== await fetchHead(repo, number, identity))) throw new Error("SESSION_STALE");
      headSha = actual;
    }
    const session: WorkSession = {
      repo, kind, number, identity, id: randomUUID(), agentId: randomUUID(), workspaceId: workspace.id,
      configKey, headSha, archived: false, external, updatedAt: new Date().toISOString(),
    };
    return {
      session, directory: workspace.directory, creating: true,
      deliver: async (messageId: string, prompt: string) => {
        let rejected = false;
        try {
          const agent = await workspace.agents.create({
            config, title, prompt, background: true, agentId: session.agentId,
            clientMessageId: messageId, idempotencyKey: messageId, metadata: { [SESSION_KEY]: session.id },
            onEvent: event => {
              rejected = event.phase === "failed" && !!event.failedStage && !event.outcomeUnknown;
            },
          });
          if (agent.id !== session.agentId) throw new Error("DELIVERY_PENDING");
        } catch (error) {
          if (rejected) throw new DispatchRejected();
          throw error;
        }
      },
    };
  } catch (error) {
    if (workspace.current()?.background) await paseo.workspaces.archive(workspace.id).catch(() => {});
    throw error;
  }
}
