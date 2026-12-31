import { randomUUID } from "node:crypto";
import {
  ALL_REPOS, DEFAULT_FIX_PROMPT, DEFAULT_ISSUE_PROMPT, DEFAULT_PR_REVIEW_PROMPT, agentSettingsSchema, repoConfigFor, runSchema,
  type AgentSettings, type RunRecord, type Target, type WorkbenchState,
} from "../shared/contracts";
import { canComplete } from "../shared/inbox";
import { belongsTo, cleanHead, DispatchRejected, prepareSession, type PaseoApi } from "./agent";
import { acceptedKey } from "./cursors";
import { currentIdentity, fetchComments, fetchHead, fetchItem, worktreeHead, type GhItem } from "./github";
import { agentPrompt } from "./results";
import { itemKey, policyVersion, readState, updateState } from "./store";
import { accept, patchRun, withItem } from "./tasks";

type Dispatch = Target & {
  prompt?: string;
  agent?: AgentSettings;
  purpose?: "fix";
  automatic?: boolean;
  policyVersion?: number;
  observedSha?: string;
  external?: boolean;
  comments?: { id: string; createdAt: string; author: string; body: string }[];
  retryId?: string;
};

function pipelineFor(state: WorkbenchState, input: Dispatch, item: GhItem) {
  const { repo, kind, identity, automatic } = input;
  const external = repo.split("/")[0].toLowerCase() !== identity.viewer;
  const config = repoConfigFor(state.repos, repo);
  const pipeline = kind === "pr" ? config?.prReview : config?.issueHandle;
  if (item.state?.toLowerCase() !== "open" || (automatic && item.isDraft)) return;
  if (automatic) {
    if (external) {
      if (!input.external || !state.externalPr.enabled || config?.repo !== ALL_REPOS && config?.enabled === false ||
          item.author.login.toLowerCase() !== identity.viewer) return;
    } else {
      if (!config?.enabled || !pipeline?.enabled || input.external) return;
      const author = item.author.login.toLowerCase();
      if (!author || (pipeline.authors.trim() && !pipeline.authors.toLowerCase().split(",").some(name => name.trim() === author))) return;
      const label = config.issueHandle.label.trim().toLowerCase();
      if (kind === "issue" && label && !item.labels.some(entry => entry.name.toLowerCase() === label)) return;
    }
  }
  const fallback = kind === "pr" ? DEFAULT_PR_REVIEW_PROMPT : DEFAULT_ISSUE_PROMPT;
  const settings = external ? state.externalPr : pipeline;
  const template = input.prompt?.trim() || (input.purpose === "fix" ? DEFAULT_FIX_PROMPT : "") ||
    (input.comments && !external ? pipeline?.followUpPrompt : settings?.prompt) || fallback;
  return { template, external, agent: input.agent ?? settings?.agent ?? agentSettingsSchema.parse({}) };
}

export function dispatch(paseo: PaseoApi, input: Dispatch): Promise<RunRecord | null> {
  return withItem(input, () => start(paseo, input));
}

async function start(paseo: PaseoApi, input: Dispatch): Promise<RunRecord | null> {
  const { repo, kind, number, identity, comments } = input;
  const state = await readState(identity);
  if (input.retryId) {
    const latest = state.runs.findLast(run => belongsTo(input, run));
    if (latest?.id !== input.retryId || latest.status !== "failed" || !canComplete(latest)) return null;
  }
  if (state.runs.some(run => belongsTo(input, run) && (run.status === "running" || run.writePending))) return null;
  const check = () => {
    if (input.automatic && input.policyVersion !== policyVersion()) throw new Error("WATCH_CHANGED");
  };
  check();
  const item = await fetchItem(repo, kind, number, identity);
  const settings = pipelineFor(state, input, item);
  if (!settings) return null;
  const { external, agent, template } = settings;
  const sha = kind === "pr" ? item.headRefOid : "";
  if (sha === undefined || (kind === "pr" && !sha) || (input.observedSha && input.observedSha !== sha)) return null;
  if (input.automatic && sha && state.seen[`${itemKey(identity, repo, kind, number)}:unverified`] === sha) return null;
  const duplicate = (snapshot: WorkbenchState, head: string) => input.automatic && !comments &&
    snapshot.seen[acceptedKey(identity, repo, kind, number, head, external)] === "1";
  if (duplicate(state, sha)) return null;
  const cursor = `${itemKey(identity, repo, kind, number)}:comments`;
  const baseline = comments ?? (!input.purpose && !state.seen[cursor] ? await fetchComments(repo, kind, number, identity) : undefined);
  const previous = state.sessions.findLast(session => belongsTo(input, session));
  const now = new Date().toISOString();
  const run = runSchema.parse({
    id: randomUUID(), repo, kind, number, identity, external, automatic: !!input.automatic,
    title: item.title, author: item.author.login, url: item.url, headSha: sha,
    status: "running", messageState: "preparing", createdAt: now, updatedAt: now,
    purpose: external ? "draft" : input.purpose ?? (kind === "pr" ? "review" : "issue"),
    pendingCommentRefs: baseline?.map(({ id, createdAt }) => ({ id, createdAt })),
  });
  check();
  await updateState(current => { check(); current.runs.push(run); });
  let prepared: Awaited<ReturnType<typeof prepareSession>> | undefined;
  let sending = false;
  try {
    prepared = await prepareSession(paseo, input, sha, agent, external, previous, check);
    const { session, creating, directory, deliver } = prepared;
    if (comments && session.headSha !== sha) throw new Error("SESSION_STALE");
    if (kind === "pr" && (await fetchHead(repo, number, identity) !== session.headSha ||
        await worktreeHead(directory) !== session.headSha)) throw new Error("SESSION_STALE");
    const baseSha = run.purpose === "issue" ? await cleanHead(directory) : undefined;
    const prompt = agentPrompt(run, item, template, comments);
    await updateState(current => {
      check();
      if (duplicate(current, session.headSha)) throw new Error("DUPLICATE");
      const record = current.runs.find(entry => entry.id === run.id)!;
      Object.assign(record, {
        sessionId: session.id, agentId: session.agentId, workspaceId: session.workspaceId,
        headSha: session.headSha, baseSha, messageState: creating ? "creating" : "sending",
      });
      const existing = current.sessions.find(entry => entry.id === session.id);
      if (existing) existing.headSha = session.headSha;
      else current.sessions.push(session);
    });
    await currentIdentity(identity);
    if (kind === "pr" && await worktreeHead(directory) !== session.headSha) throw new Error("SESSION_STALE");
    check();
    sending = true;
    await deliver(run.id, prompt);
    const saved = await updateState(current => {
      const record = current.runs.find(entry => entry.id === run.id)!;
      accept(current, record, current.sessions.find(entry => entry.id === session.id)!);
    });
    return saved.runs.find(entry => entry.id === run.id)!;
  } catch (error) {
    if (sending && !(error instanceof DispatchRejected) && !(error instanceof Error && "accepted" in error && error.accepted === false)) {
      await patchRun(run.id, { resultPending: true, error: "DISPATCH_PENDING" });
      throw new Error("DISPATCH_PENDING");
    }
    const canceled = error instanceof Error && ["DUPLICATE", "WATCH_CHANGED", "AGENT_BUSY"].includes(error.message);
    await updateState(current => {
      if (canceled) current.runs = current.runs.filter(entry => entry.id !== run.id);
      else {
        const record = current.runs.find(entry => entry.id === run.id)!;
        Object.assign(record, { status: "failed", error: "DISPATCH_FAILED", agentId: "", sessionId: undefined, messageState: undefined });
      }
      if (prepared?.creating) current.sessions = current.sessions.filter(session => session.id !== prepared?.session.id);
    });
    if (prepared?.creating) await paseo.workspaces.archive(prepared.session.workspaceId).catch(() => {});
    if (canceled) return null;
    throw new Error("DISPATCH_FAILED");
  }
}
