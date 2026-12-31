import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  DEFAULT_FIX_PROMPT, DEFAULT_ISSUE_PROMPT, DEFAULT_PR_REVIEW_PROMPT, dispatchItem, itemComment, itemDetail,
  matchesIdentity, repoConfigFor, sessionGet, type BoardItem, type RunRecord,
} from "../shared/contracts";
import { itemKey, useAccount } from "./account";
import { DispatchPanel } from "./DispatchPanel";
import { clearDraft, draftKey, readDraft, writeDraft } from "./drafts";
import { useHotkeys } from "./hotkeys";
import { errorKey, errorText, statusText, useI18n } from "./i18n";
import { MarkdownContent } from "./MarkdownContent";
import { RunHistory, RunStatus } from "./RunHistory";
import { SessionPanel } from "./SessionPanel";
import { Avatar, Btn, Card, Chips, ConfirmBtn, Divider, ErrorNote, Field, IconBtn, LoadingRow, Tag, relTime, type Ui } from "./ui";

type Tab = "chat" | "details" | "discussion" | "runs";

function failed(check: { conclusion: string; status: string }) {
  return ["failure", "timed_out", "error", "action_required", "startup_failure"].includes((check.conclusion || check.status).toLowerCase());
}

export function ItemDetail({ ui, hotkeys, item, latest, external, onBack }: {
  ui: Ui; hotkeys: boolean; item: BoardItem; latest?: RunRecord; external: boolean; onBack: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { identity, state, scope, writeEnabled, refresh } = useAccount();
  const { repo, kind, number } = item;
  const target = { repo, kind, number, identity };
  const key = itemKey(item);
  const name = `${repo}#${number}`;
  const [chosen, setChosen] = useState<Tab>();
  const [panel, setPanel] = useState<"dispatch" | "fix">();
  const [allLabels, setAllLabels] = useState(false);
  const commentKey = draftKey(identity, "comment", key);
  const dispatchDraftKey = draftKey(identity, "dispatch", key, panel ?? "dispatch");
  const [comment, setComment] = useState(() => readDraft<string>(commentKey) ?? "");
  const runs = state.runs.filter(run => matchesIdentity(identity, run.identity) && itemKey(run) === key).reverse();
  const getSessions = useRpc(sessionGet);
  const sessions = useQuery({
    queryKey: [...scope, "sessions", key],
    queryFn: async () => {
      const result = await getSessions(target);
      if (result.sessions.some(entry => !matchesIdentity(identity, entry.identity) || itemKey(entry) !== key)) {
        throw new Error("IDENTITY_MISMATCH");
      }
      return result.sessions;
    },
    retry: false, gcTime: 0,
  });
  const active = sessions.data?.[0];
  const permission = latest?.needsPermission || active?.needsPermission;
  const tab = chosen ?? (latest?.agentId || latest?.sessionId || active ? "chat" : "details");
  const tabKeys: Tab[] = ["chat", "details", "discussion", "runs"];
  useHotkeys(hotkeys && !ui.compact, event => {
    const index = "1234".indexOf(event.key);
    if (index < 0) return;
    event.preventDefault();
    setChosen(tabKeys[index]);
  });
  const detail = useRpc(itemDetail);
  const query = useQuery({
    queryKey: [...scope, "detail", key],
    queryFn: async () => {
      const result = await detail(target);
      if (!matchesIdentity(identity, result.identity) || itemKey(result) !== key) throw new Error("IDENTITY_MISMATCH");
      return result;
    },
    enabled: tab === "details" || tab === "discussion", retry: false, gcTime: 0,
  });
  const mismatch = [sessions.error, query.error].some(error => errorKey(error) === "error.IDENTITY_MISMATCH");
  useEffect(() => {
    if (mismatch) refresh();
  }, [mismatch]);
  const data = query.isError ? undefined : query.data;
  const draftOnly = external || repo.split("/")[0].toLowerCase() !== identity.viewer || !!latest?.external || !!active?.external;
  const config = repoConfigFor(state.repos, repo);
  const pipeline = draftOnly ? state.externalPr : kind === "pr" ? config?.prReview : config?.issueHandle;
  const dispatch = useRpc(dispatchItem);
  const dispatchMutation = useMutation({
    mutationFn: dispatch,
    onSuccess: () => {
      setPanel(undefined);
      setChosen("chat");
      toast.show(t("runs.dispatched", { target: name }));
    },
    onError: error => toast.error(errorText(error, "error.DISPATCH_FAILED")),
    onSettled: () => refresh("sessions"),
  });
  const post = useRpc(itemComment);
  const postMutation = useMutation({
    mutationFn: async () => {
      const result = await post({ ...target, body: comment.trim() });
      if (!result.ok) throw new Error();
    },
    onSuccess: () => {
      setComment("");
      clearDraft(commentKey);
      toast.show(t("detail.commentSent"));
    },
    onError: error => toast.error(errorText(error, "detail.commentFailed")),
    onSettled: () => refresh("detail"),
  });
  if (mismatch) {
    return <ErrorNote ui={ui} message={t("error.IDENTITY_MISMATCH")} onRetry={() => refresh("board", "detail", "sessions")} />;
  }
  const broken = data?.checks.filter(failed) ?? [];
  const closed = (data?.state ?? item.state).toLowerCase() !== "open";
  const canDispatch = data && !closed && !permission && !latest?.writePending && !latest?.resultPending && latest?.status !== "running" && latest?.status !== "held";
  const dispatchPanel = panel && canDispatch ? (
    <DispatchPanel key={panel} ui={ui} initialAgent={pipeline?.agent} busy={dispatchMutation.isPending} draftKey={dispatchDraftKey}
      initialPrompt={panel === "fix" ? DEFAULT_FIX_PROMPT : pipeline?.prompt ?? (kind === "pr" ? DEFAULT_PR_REVIEW_PROMPT : DEFAULT_ISSUE_PROMPT)}
      confirmation={t(draftOnly ? "confirm.draft" : panel === "fix" ? "confirm.fix" : "confirm.dispatch", { target: name })}
      onDispatch={(prompt, agent) => dispatchMutation.mutate(
        { ...target, prompt, agent, ...(panel === "fix" ? { purpose: "fix" } : {}) },
        { onSuccess: () => clearDraft(dispatchDraftKey) },
      )}
      onCancel={() => setPanel(undefined)} />
  ) : null;
  return (
    <View style={ui.s.grow}>
      <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: ui.compact ? 8 : 24, paddingTop: ui.compact ? 8 : 16, paddingBottom: 8 }]}>
        {ui.compact ? <IconBtn ui={ui} label={t("detail.back")} icon="ArrowLeft" onPress={onBack} /> : null}
        <View style={[ui.s.grow, ui.s.gap4]}>
          <View style={[ui.s.row, ui.s.gap6]}>
            <Icon name={kind === "pr" ? "GitPullRequest" : "CircleDot"} size={14} color={ui.c.muted} />
            <Text style={[ui.s.muted, { flexShrink: 1 }]} numberOfLines={1}>{repo} #{number}</Text>
          </View>
          <Text selectable style={ui.compact ? ui.s.h2 : ui.s.title} numberOfLines={tab === "details" ? undefined : 2}>{data?.title ?? item.title}</Text>
        </View>
        {closed ? <Tag ui={ui} label={statusText(data?.state ?? item.state)} /> : latest ? <RunStatus ui={ui} run={latest} /> : null}
        {data?.url.startsWith(`https://${identity.host}/`) ? (
          <IconBtn ui={ui} label={t("common.openGitHub")} icon="ExternalLink"
            onPress={() => void openExternalUrl(data.url).catch(() => toast.error(t("detail.openFailed")))} />
        ) : null}
      </View>
      <ScrollView horizontal style={{ flexGrow: 0, flexShrink: 0 }} showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: ui.compact ? 12 : 24 }}>
        <Chips ui={ui} variant="tab" value={tab} onChange={setChosen} options={[
          { value: "chat", label: t(permission ? "runs.permission" : "tab.chat"), icon: "Bot" },
          { value: "details", label: t(kind === "pr" ? "tab.pr" : "tab.issue"), icon: "FileText" },
          { value: "discussion", label: t(ui.compact ? "tab.public" : "tab.discussion"), icon: "MessageSquare" },
          { value: "runs", label: t("tab.runs"), icon: "Activity" },
        ]} />
      </ScrollView>
      <Divider ui={ui} />
      {draftOnly ? (
        <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: ui.compact ? 12 : 24, paddingVertical: 7, backgroundColor: ui.c.badge.warning }]}>
          <Icon name="Info" size={13} color={ui.c.warning} />
          <Text style={[ui.s.tiny, { flex: 1, color: ui.c.warning }]}>{t("detail.draftOnly")}</Text>
        </View>
      ) : null}
      {tab === "chat" && sessions.isError ? <View style={{ padding: ui.compact ? 12 : 16 }}><ErrorNote ui={ui} message={errorText(sessions.error, "error.SESSION_UNAVAILABLE")} onRetry={() => void sessions.refetch()} /></View> : null}
      {tab === "chat" && sessions.isLoading ? <LoadingRow ui={ui} /> : null}
      <SessionPanel ui={ui} visible={tab === "chat" && sessions.isSuccess} sessions={sessions.data ?? []}
        agentId={latest?.agentId} onDetails={() => setChosen("details")} />
      {tab !== "chat" ? (
        <ScrollView key={tab} style={ui.s.grow} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: ui.compact ? 12 : 24 }}>
          <View style={{ width: "100%", maxWidth: 920, alignSelf: "center", gap: 12 }}>
            {tab === "runs" ? (
              <RunHistory ui={ui} runs={runs} latest={closed ? undefined : latest} />
            ) : query.isError ? <ErrorNote ui={ui} message={errorText(query.error, "detail.readError")} onRetry={() => void query.refetch()} />
              : !data ? <LoadingRow ui={ui} /> : tab === "discussion" ? (
                <>
                  <Text style={ui.s.h2}>{t("detail.activity", { n: data.comments.length })}</Text>
                  {!data.comments.length ? <Card ui={ui}><Text style={ui.s.muted}>{t("detail.noComments")}</Text></Card> : null}
                  {data.comments.map((entry, index) => (
                    <Card key={index} ui={ui} style={ui.s.gap8}>
                      <View style={[ui.s.row, ui.s.gap8]}>
                        <Avatar ui={ui} name={entry.author} size={22} />
                        <Text numberOfLines={1} style={[ui.s.label, ui.s.grow]}>{entry.author}</Text>
                        <Text style={ui.s.tiny}>{relTime(entry.createdAt)}</Text>
                      </View>
                      <MarkdownContent>{entry.body}</MarkdownContent>
                    </Card>
                  ))}
                  {/* writeEnabled is false: plugin-side public comments stay disabled; the agent posts via gh after approval. */}
                  {!draftOnly && writeEnabled ? (
                    <Card ui={ui} style={ui.s.gap12}>
                      <Field ui={ui} label={t("detail.commentTitle")} multiline maxLength={65536} value={comment} placeholder={t("detail.commentPlaceholder")}
                        onChangeText={value => { if (!postMutation.isPending) { setComment(value); writeDraft(commentKey, value); } }} />
                      <View style={ui.s.row}>
                        <ConfirmBtn ui={ui} label={t("detail.publish")} icon="Globe" tone="primary" busy={postMutation.isPending}
                          message={t("confirm.publish", { target: name, body: comment.trim() })} disabled={!comment.trim() || comment.length > 65536}
                          onPress={() => postMutation.mutate()} />
                      </View>
                    </Card>
                  ) : null}
                </>
              ) : (
                <>
                  <Card ui={ui} style={ui.s.gap12}>
                    <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap" }]}>
                      <Text style={[ui.s.muted, { marginRight: 2 }]}>{data.author}</Text>
                      {[statusText(data.state), data.isDraft && t("board.draft"), statusText(data.mergeable), statusText(data.reviewDecision)]
                        .map((label, index) => label ? <Tag ui={ui} key={index} label={label} /> : null)}
                    </View>
                    {data.labels.length ? (
                      <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap" }]}>
                        {(allLabels ? data.labels : data.labels.slice(0, 3)).map((label, index) => <Tag ui={ui} key={index} label={label} />)}
                        {data.labels.length > 3 ? (
                          <Pressable accessibilityRole="button" accessibilityState={{ expanded: allLabels }}
                            accessibilityLabel={allLabels ? t("common.showLess") : t("common.showMore", { n: data.labels.length - 3 })}
                            onPress={() => setAllLabels(value => !value)}>
                            <Tag ui={ui} label={allLabels ? t("common.showLess") : `+${data.labels.length - 3}`} />
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                    {canDispatch && !panel ? (
                      <View style={[ui.s.row, ui.s.gap8, { flexWrap: "wrap" }]}>
                        <Btn ui={ui} label={t(latest ? "common.redispatch" : "common.dispatch")} icon="Bot" tone="primary" onPress={() => setPanel("dispatch")} />
                        {kind === "pr" && broken.length ? <Btn ui={ui} label={t("detail.fixChecks", { n: broken.length })} icon="Wrench" onPress={() => setPanel("fix")} /> : null}
                      </View>
                    ) : dispatchPanel}
                  </Card>
                  {kind === "pr" ? (
                    <Card ui={ui} style={ui.s.gap12}>
                      <Text style={ui.s.h3}>{t("detail.checks", { n: data.checks.length })}</Text>
                      {data.checks.map((check, index) => (
                        <View key={index} style={[ui.s.row, ui.s.gap8]}>
                          <Icon name={failed(check) ? "CircleX" : check.conclusion === "SUCCESS" ? "CircleCheck" : "CircleDot"}
                            size={15} color={failed(check) ? ui.c.danger : check.conclusion === "SUCCESS" ? ui.c.success : ui.c.muted} />
                          <Text numberOfLines={2} style={[ui.s.grow, ui.s.muted]}>{check.name === "INCOMPLETE_CHECKS" ? statusText(check.name) : check.name}</Text>
                          <Text style={[ui.s.tiny, { color: failed(check) ? ui.c.danger : check.conclusion === "SUCCESS" ? ui.c.success : ui.c.muted }]}>
                            {statusText(check.conclusion || check.status)}
                          </Text>
                        </View>
                      ))}
                    </Card>
                  ) : null}
                  <Card ui={ui} style={ui.s.gap12}>
                    <Text style={ui.s.h3}>{t("detail.description")}</Text>
                    <MarkdownContent>{data.body || t("detail.noBody")}</MarkdownContent>
                  </Card>
                </>
              )}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}
