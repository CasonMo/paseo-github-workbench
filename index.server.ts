import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  attentionBadge, boardList, dispatchItem, externalPrSave, ghCollaboratorsList, ghLabelsList, ghReposList,
  itemComment, itemDetail, pollNow, providerCatalog, repoRemove, repoSave, runAction, sessionGet,
  sessionSend, stateChanged, stateGet, uiPrefsSave,
} from "./shared/contracts";
import { groupItems, needsAttention } from "./shared/inbox";
import { SESSION_KEY } from "./server/agent";
import { tick } from "./server/automation";
import { reconcileCompletions } from "./server/completion";
import { dispatch, doRunAction, markPermission, onTurnEnd, sendMessage, sessionsFor, type PaseoApi } from "./server/engine";
import { writeEnabled } from "./server/gh";
import { authStatus, currentIdentity, fetchDetail, listCollaborators, listLabels, listRepos, postComment, readBoard } from "./server/github";
import { readState, screenState, subscribeState, updateSettings } from "./server/store";

export default function contribute(server: PluginServerContext) {
  let host: PaseoApi | undefined;

  server.handle(stateChanged, (_, { paseo, push }) => {
    host = paseo;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribeState(revision => {
      clearTimeout(timer);
      timer = setTimeout(() => void push({ revision }).catch(() => {}), 100);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  });

  server.handle(stateGet, async (_, { paseo }) => {
    host = paseo;
    const state = await readState();
    const gh = await authStatus();
    const identity = gh.ok ? { host: gh.host, viewer: gh.user.toLowerCase() } : undefined;
    return { state: screenState(state, identity), gh, writeEnabled };
  });

  server.handle(boardList, async ({ kind, state, identity: expected }, { paseo }) => {
    host = paseo;
    const identity = await currentIdentity(expected);
    const items = await readBoard(identity, kind, state, false);
    if (kind === "all" && state === "all") {
      void reconcileCompletions(paseo, identity, items).catch(() => console.warn("[github-workbench] COMPLETION_CHECK_FAILED"));
    }
    return { items, user: identity.viewer, identity };
  });

  server.handle(attentionBadge, async (_, { paseo }) => {
    host = paseo;
    const identity = await currentIdentity();
    const items = await readBoard(identity, "all", "all", false);
    const state = await readState();
    return { count: groupItems(items, state.runs, identity).filter(needsAttention).length };
  });

  server.handle(itemDetail, async target => ({
    ...target, ...await fetchDetail(target.repo, target.kind, target.number, target.identity),
  }));

  // Plugin-side GitHub writes stay disabled; the agent comments with its own gh CLI after approval in the session.
  server.handle(itemComment, async ({ repo, kind, number, body, identity }) => {
    if (!writeEnabled || repo.split("/")[0].toLowerCase() !== identity.viewer) throw new Error("WRITE_BLOCKED");
    await currentIdentity(identity);
    await postComment(repo, kind, number, body, identity);
    return { ok: true };
  });

  server.handle(dispatchItem, async (input, { paseo }) => {
    host = paseo;
    const run = await dispatch(paseo, input);
    if (!run) throw new Error("DISPATCH_PENDING");
    return { state: screenState(await readState(), input.identity), message: run.id };
  });

  server.handle(sessionGet, async target => ({ sessions: await sessionsFor(target) }));
  server.handle(sessionSend, async (input, { paseo }) => {
    host = paseo;
    await sendMessage(paseo, input);
    return { ok: true as const };
  });
  server.handle(runAction, async ({ runId, action, identity }, { paseo }) => {
    host = paseo;
    const outcome = await doRunAction(paseo, runId, action, identity);
    return { state: screenState(await readState(), identity), message: outcome, outcome };
  });

  server.handle(pollNow, async ({ identity }, { paseo }) => {
    host = paseo;
    const message = await tick(paseo, true, identity);
    return { state: screenState(await readState(), await currentIdentity(identity)), message };
  });

  server.handle(repoSave, async ({ identity, ...input }) => ({
    state: screenState(await updateSettings(await currentIdentity(identity), state => {
      const existing = state.repos.find(config => config.repo.toLowerCase() === input.repo.toLowerCase());
      if (existing) Object.assign(existing, input);
      else state.repos.push(input);
    }), identity),
  }));

  server.handle(repoRemove, async ({ repo, identity }) => ({
    state: screenState(await updateSettings(await currentIdentity(identity), state => {
      state.repos = state.repos.filter(config => config.repo.toLowerCase() !== repo.toLowerCase());
    }), identity),
  }));

  server.handle(uiPrefsSave, async ({ identity, ...input }) => {
    await updateSettings(await currentIdentity(identity), state => { Object.assign(state.ui, input); });
    return { ok: true };
  });

  server.handle(externalPrSave, async ({ identity, ...input }) => ({
    state: screenState(await updateSettings(await currentIdentity(identity), state => { state.externalPr = input; }), identity),
  }));

  server.handle(providerCatalog, async (_input, { paseo }) => {
    const snapshot = await paseo.providers.snapshot();
    const providers = (snapshot.entries ?? [])
      .filter((entry) => entry.enabled !== false)
      .map((entry) => ({
        id: entry.provider,
        label: entry.label ?? entry.provider,
        models: (entry.models ?? [])
          .filter((m) => m.isSelectable !== false)
          .map((m) => ({
            id: m.id,
            label: m.label,
            isDefault: m.isDefault === true,
            thinkingOptions: (m.thinkingOptions ?? []).map((o) => ({ id: o.id, label: o.label })),
          })),
        modes: (entry.modes ?? []).map((m) => ({ id: m.id, label: m.label })),
        defaultModeId: entry.defaultModeId ?? "",
      }))
      .filter((entry) => entry.models.length > 0);
    return { providers };
  });

  server.handle(ghReposList, async ({ identity }) => ({ repos: await listRepos(await currentIdentity(identity)) }));
  server.handle(ghLabelsList, async ({ repo, identity }) => ({ labels: await listLabels(repo, await currentIdentity(identity)) }));
  server.handle(ghCollaboratorsList, async ({ repo, identity }) => ({ users: await listCollaborators(repo, await currentIdentity(identity)) }));

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    host = paseo;
    if (agent.metadata[SESSION_KEY]) await onTurnEnd(paseo, agent.id, turnId, outcome);
  });
  server.addHook("agent.permission.before", async ({ agent, request }) => {
    if (agent.metadata[SESSION_KEY]) await markPermission(agent.id, request.id, true);
  });
  server.addHook("agent.permission.after", async ({ agent, requestId }) => {
    if (agent.metadata[SESSION_KEY]) await markPermission(agent.id, requestId, false);
  });

  const timer = setInterval(() => {
    if (host) void tick(host).catch(() => console.warn("[github-workbench] POLL_FAILED"));
  }, 30_000);
  return () => clearInterval(timer);
}
