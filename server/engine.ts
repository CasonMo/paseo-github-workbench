import { randomUUID } from "node:crypto";
import type { RpcInput } from "@getpaseo/plugin";
import { matchesIdentity, type runAction, type sessionSend, type BoardItem, type GitHubIdentity, type RunRecord, type Target } from "../shared/contracts";
import { belongsTo, sessionAgent, type PaseoApi } from "./agent";
import { prepareAttachments } from "./attachments";
import { completeRun, reconcileCompletions } from "./completion";
import { dispatch } from "./dispatch";
import { currentIdentity } from "./github";
import { readTurn, resultFor } from "./results";
import { itemKey, readState, updateState } from "./store";
import { accept, currentSession, ownedRun, patchRun, withItem } from "./tasks";

export { dispatch, type PaseoApi };

type Turn = NonNullable<RunRecord["pendingTurns"]>[number];
type BoundRun = RunRecord & Target;

export async function sessionsFor(target: Target) {
  await currentIdentity(target.identity);
  return (await readState()).sessions.filter(session => belongsTo(target, session)).reverse();
}

export async function sendMessage(paseo: PaseoApi, input: RpcInput<typeof sessionSend>) {
  const session = currentSession(await readState(), input.sessionId, input.identity);
  await withItem(session, async () => {
    const agent = await sessionAgent(paseo, session);
    if (agent.archivedAt) throw new Error("SESSION_UNAVAILABLE");
    const messageId = randomUUID();
    const files = input.attachments?.length ? await prepareAttachments(input.attachments, messageId) : undefined;
    try {
      await currentIdentity(session.identity);
      currentSession(await readState(), session.id, session.identity);
    } catch (error) {
      await files?.discard();
      throw error;
    }
    try {
      await agent.send(input.body, { messageId, activeTurnBehavior: "queue", ...files?.options });
    } catch {
      throw new Error("DELIVERY_PENDING");
    }
  });
}

async function processTurn(paseo: PaseoApi, record: BoundRun) {
  const { id, identity, sessionId } = record;
  if (!sessionId || record.status !== "running" || record.writePending) return;
  const current = await readState();
  const session = currentSession(current, sessionId, identity);
  if (session.agentId !== record.agentId || session.workspaceId !== record.workspaceId) return;
  const unresolved: Turn[] = [];
  for (const notice of record.pendingTurns ?? []) {
    if (!notice.turnId) {
      unresolved.push(notice);
      continue;
    }
    const turn = await readTurn(paseo, record, notice.turnId).catch(() => undefined);
    if (turn?.other) continue;
    if (!turn || (notice.kind === "completed" && !turn.text)) {
      unresolved.push(notice);
      continue;
    }
    if (record.messageState !== "accepted") await sessionAgent(paseo, session);
    const result = notice.kind === "completed" ? parseResult(record, turn.text) : null;
    await updateState(state => {
      const run = state.runs.find(entry => entry.id === id)!;
      const live = currentSession(state, sessionId, identity);
      const latest = run.pendingTurns?.find(entry => entry.turnId === notice.turnId);
      if (run.status !== "running" || latest?.kind !== notice.kind) return;
      if (run.messageState !== "accepted") accept(state, run, live);
      run.pendingTurns = undefined;
      run.turnId = notice.turnId!;
      run.resultPending = false;
      run.needsPermission = false;
      run.updatedAt = new Date().toISOString();
      if (!result) {
        run.status = "failed";
        run.error = notice.kind === "completed" ? "REVIEW_INVALID" : "AGENT_FAILED";
        return;
      }
      run.summary = result.summary;
      run.status = "done";
      run.error = "";
    });
    return;
  }
  await updateState(state => {
    const run = state.runs.find(entry => entry.id === id);
    if (!run || run.status !== "running") return;
    const consumed = record.pendingTurns?.filter(entry => !unresolved.includes(entry));
    run.pendingTurns = run.pendingTurns?.filter(entry => !consumed?.some(processed =>
      processed.turnId === entry.turnId && processed.kind === entry.kind));
    run.resultPending = !!run.pendingTurns?.length || run.messageState !== "accepted";
  });
}

function parseResult(run: RunRecord, text: string) {
  try {
    return resultFor(run, text);
  } catch {
    return null;
  }
}

export async function onTurnEnd(paseo: PaseoApi, agentId: string, turnId: string | null, outcome: { kind: Turn["kind"] }) {
  const match = (await readState()).runs.findLast(run => run.agentId === agentId && run.identity && run.sessionId && run.status === "running");
  if (!match?.identity) return;
  const identity = match.identity;
  const notice = { turnId, kind: outcome.kind };
  await updateState(state => {
    const run = state.runs.find(entry => entry.id === match.id);
    if (!run || run.writePending || run.status !== "running") return;
    const turns = run.pendingTurns ??= [];
    const existing = turns.find(entry => entry.turnId === turnId);
    if (!existing) turns.push(notice);
    else if (notice.kind !== "completed") existing.kind = notice.kind;
  });
  const target = ownedRun(await readState(), match.id, identity);
  await withItem(target, async () => {
    const record = ownedRun(await readState(), match.id, identity);
    if (!record.pendingTurns?.length) return;
    await processTurn(paseo, record);
  });
}

export async function doRunAction(paseo: PaseoApi, runId: string, action: RpcInput<typeof runAction>["action"], expected?: GitHubIdentity) {
  const identity = await currentIdentity(expected);
  const target = ownedRun(await readState(), runId, identity);
  if (action === "retry") {
    if (target.status !== "failed") throw new Error("REVIEW_REQUIRED");
    const { repo, kind, number } = target;
    const run = await dispatch(paseo, { repo, kind, number, identity, retryId: runId, purpose: target.purpose === "fix" ? "fix" : undefined });
    if (!run) throw new Error("DISPATCH_PENDING");
    return "retried" as const;
  }
  return withItem(target, async () => {
    const state = await readState();
    const run = ownedRun(state, runId, identity);
    if (state.runs.findLast(entry => belongsTo(run, entry))?.id !== run.id || run.completion || run.dismissed || run.needsPermission) {
      throw new Error("REVIEW_REQUIRED");
    }
    if (action === "complete") {
      await completeRun(run, runId, "manual");
      return "completed" as const;
    }
    if (action === "skip" && run.status === "running" && run.resultPending && !run.writePending) {
      const agent = await paseo.agents.ref(run.agentId).refresh();
      if (agent?.agent.status === "running" || agent?.agent.activeTurn || agent?.agent.pendingPermissions?.length) throw new Error("AGENT_BUSY");
      await updateState(state => {
        const record = state.runs.find(entry => entry.id === runId)!;
        record.status = "done";
        record.pendingTurns = undefined;
        record.resultPending = false;
        record.error = "";
        record.updatedAt = new Date().toISOString();
        if (run.kind === "pr" && run.headSha) {
          state.seen[`${itemKey(identity, run.repo, run.kind, run.number)}:unverified`] = run.headSha;
        }
      });
      return "skipped" as const;
    }
    throw new Error("REVIEW_REQUIRED");
  });
}

export async function markPermission(agentId: string, requestId: string, pending: boolean) {
  await updateState(state => {
    const session = state.sessions.find(entry => entry.agentId === agentId);
    if (!session) return;
    const ids = new Set(session.permissionIds);
    if (pending) ids.add(requestId);
    else ids.delete(requestId);
    session.permissionIds = [...ids];
    session.needsPermission = ids.size > 0;
    const run = state.runs.findLast(entry => entry.sessionId === session.id);
    if (run) run.needsPermission = session.needsPermission;
  });
}

async function recover(paseo: PaseoApi, target: BoundRun) {
  await withItem(target, async () => {
    const run = ownedRun(await readState(), target.id, target.identity);
    if (run.writePending) {
      await patchRun(run.id, { status: "blocked", writePending: false, error: "DELIVERY_PENDING" });
      return;
    }
    if (run.status !== "running") return;
    if (run.messageState === "preparing") {
      await patchRun(run.id, { status: "failed", error: "DISPATCH_FAILED" });
      return;
    }
    if (!run.sessionId) return;
    const session = currentSession(await readState(), run.sessionId, run.identity);
    const agent = await sessionAgent(paseo, session);
    if (run.messageState !== "accepted" && await readTurn(paseo, run)) {
      await updateState(state => {
        const record = state.runs.find(entry => entry.id === run.id)!;
        accept(state, record, currentSession(state, session.id, session.identity));
        record.resultPending = true;
      });
    }
    if (run.pendingTurns?.some(notice => notice.turnId)) {
      await processTurn(paseo, ownedRun(await readState(), run.id, target.identity));
      return;
    }
    if (agent.archivedAt) {
      await patchRun(run.id, { status: "failed", error: "SESSION_UNAVAILABLE", resultPending: false });
    } else if ((run.messageState !== "accepted" || agent.status === "idle") && !run.resultPending) {
      await patchRun(run.id, { resultPending: true });
    }
  });
}

export async function reconcile(paseo: PaseoApi, identity: GitHubIdentity, closed: BoardItem[], checkOpen = true) {
  const state = await readState();
  for (const run of state.runs) {
    if (!matchesIdentity(identity, run.identity) || (!run.writePending && run.status !== "running")) continue;
    await recover(paseo, { ...run, identity }).catch(() => undefined);
  }
  await reconcileCompletions(paseo, identity, closed, checkOpen);
}
