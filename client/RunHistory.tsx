import type { RpcInput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { runAction, type RunRecord } from "../shared/contracts";
import { canComplete, taskStatus } from "../shared/inbox";
import { useAccount } from "./account";
import { errorText, useI18n } from "./i18n";
import { RunContent } from "./MarkdownContent";
import { Card, ConfirmBtn, Empty, Tag, type Tone, type Ui } from "./ui";

const statusStyles: Record<ReturnType<typeof taskStatus>, { tone: Tone; icon: string }> = {
  running: { tone: "accent", icon: "Activity" },
  held: { tone: "warning", icon: "Pause" },
  blocked: { tone: "muted", icon: "HardDrive" },
  failed: { tone: "danger", icon: "CircleAlert" },
  awaiting_merge: { tone: "warning", icon: "Clock" },
  confirm: { tone: "warning", icon: "Clock" },
  done: { tone: "success", icon: "Check" },
};

export function RunStatus({ ui, run }: { ui: Ui; run: RunRecord }) {
  const { t } = useI18n();
  const status = taskStatus(run);
  const permission = run.needsPermission && status !== "done";
  const pending = run.status === "running" && (run.messageState === "preparing" || run.messageState === "creating" || run.messageState === "sending");
  const label = permission ? t("runs.permission") : run.writePending ? t("runs.writing") : run.merged ? t("runs.merged")
    : run.status === "running" && run.resultPending ? t("runs.status.verifying") : pending ? t("runs.status.pending")
    : status === "confirm" ? t("group.confirm") : t(`runs.status.${status}`);
  const style = statusStyles[status];
  const icon = permission ? "ShieldAlert" : run.writePending || pending ? "Clock"
    : run.merged ? "GitMerge" : style.icon;
  return <Tag ui={ui} icon={icon} label={label} tone={permission ? "warning" : style.tone} />;
}

type RunBadge = { label: string; icon?: string };

function RunCard({ ui, run, isLatest, badges, actions }: {
  ui: Ui; run: RunRecord; isLatest: boolean; badges: RunBadge[]; actions?: ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(isLatest);
  const shown = badges.slice(0, 3);
  const hidden = badges.length - shown.length;
  return (
    <Card ui={ui} style={ui.s.gap12}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(value => !value)}
        style={({ pressed }) => [{ gap: 6, borderRadius: 8 }, pressed && ui.s.pressed]}>
        <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap" }]}>
          <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={ui.c.muted} />
          <RunStatus ui={ui} run={run} />
          {isLatest ? <Tag ui={ui} label={t("runs.latest")} tone="accent" /> : null}
          {shown.map((badge, index) => <Tag ui={ui} key={index} label={badge.label} icon={badge.icon} />)}
          {hidden > 0 ? <Tag ui={ui} label={`+${hidden}`} /> : null}
        </View>
        <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap", paddingLeft: 20 }]}>
          <Text style={ui.s.tiny}>{new Date(run.createdAt).toLocaleString()}  {run.headSha.slice(0, 10)}</Text>
        </View>
      </Pressable>
      {open ? (
        <>
          {run.summary ? <RunContent ui={ui} text={run.summary} /> : null}
          {run.findings ? <RunContent ui={ui} text={run.findings} /> : null}
          {run.error === "WRITE_BLOCKED" || (run.status === "blocked" && !run.error) ? <Text style={ui.s.muted}>{t("runs.writeBlocked")}</Text>
            : run.error ? <Text selectable style={[ui.s.body, { color: ui.c.danger }]}>{errorText(run.error, "runs.actionError")}</Text> : null}
          {actions}
        </>
      ) : null}
    </Card>
  );
}

export function RunHistory({ ui, runs, latest }: {
  ui: Ui; runs: RunRecord[]; latest?: RunRecord;
}) {
  const { t } = useI18n();
  const { refresh, writeEnabled, identity, state } = useAccount();
  const toast = useToast();
  const act = useRpc(runAction);
  const mutation = useMutation({
    mutationFn: act,
    onSuccess: ({ outcome }) => {
      toast.show(t(`outcome.${outcome}`));
      refresh("sessions", "detail", "board");
    },
    onError: error => { toast.error(errorText(error, "runs.actionError")); refresh("sessions"); },
  });
  if (!runs.length) return <Empty ui={ui} icon="Activity" title={t("runs.emptyTitle")} description={t("runs.emptyDesc")} />;
  return runs.map((run, index) => {
    const target = `${run.repo}#${run.number}`;
    const session = state.sessions.find(entry => entry.id === run.sessionId);
    const current = latest?.id === run.id && !session?.needsPermission && !run.needsPermission && !run.writePending;
    const isLatest = latest ? run.id === latest.id : index === 0;
    const complete = current && canComplete(run);
    const unverified = run.status === "running" && run.resultPending;
    const action = (name: RpcInput<typeof runAction>["action"], label: string, icon: string) => (
      <ConfirmBtn ui={ui} label={label} icon={icon} tone={name === "complete" && !writeEnabled ? "primary" : "ghost"}
        message={t(`confirm.${name}`, { target, sha: run.headSha.slice(0, 10) || t("runs.verifyHead") })}
        disabled={mutation.isPending} onPress={() => mutation.mutate({ runId: run.id, action: name, identity })} />
    );
    const badges: RunBadge[] = [];
    if (run.completion) badges.push({ label: t(`runs.completion.${run.completion}`, { sha: run.landedSha?.slice(0, 10) ?? "" }) });
    if (run.dismissed) badges.push({ label: t("runs.dismissed") });
    if (session?.archived) badges.push({ label: t("session.archived") });
    if (session?.archiveBlocked) badges.push({ label: t("session.retained") });
    if (run.external) badges.push({ label: t("detail.draftOnly") });
    const actions = complete || (current && unverified) ? (
      <View style={[ui.s.row, ui.s.gap8, { flexWrap: "wrap" }]}>
        {unverified ? action("skip", t("common.skip"), "SkipForward") : null}
        {complete && run.status === "failed" ? action("retry", t("common.retry"), "RotateCcw") : null}
        {complete ? action("complete", t("runs.complete"), "Check") : null}
      </View>
    ) : undefined;
    return <RunCard key={run.id} ui={ui} run={run} isLatest={isLatest} badges={badges} actions={actions} />;
  });
}
