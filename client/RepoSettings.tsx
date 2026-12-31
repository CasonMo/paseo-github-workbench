import { useRpc } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  ALL_REPOS,
  externalPrSave,
  externalPrSchema,
  pollNow,
  ghCollaboratorsList,
  ghLabelsList,
  ghReposList,
  repoRemove,
  repoSave,
  repoSchema,
  type AgentSettings,
  type RepoConfig,
  type WorkbenchState,
} from "../shared/contracts";
import { AgentSettingsSection } from "./AgentFields";
import { Btn, Card, Chips, ConfirmBtn, Divider, ErrorNote, Field, Select, Toggle, type Ui } from "./ui";
import { errorText, useI18n } from "./i18n";
import { useAccount } from "./account";

function RepoPicker({ ui, value, onChange }: { ui: Ui; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const { state, scope, identity } = useAccount();
  const list = useRpc(ghReposList);
  const query = useQuery({ queryKey: [...scope, "gh-repos"], queryFn: () => list({ identity }) });
  if (query.isError) return <ErrorNote ui={ui} message={errorText(query.error, "auto.repoError")} onRetry={() => void query.refetch()} />;
  const options = (query.data?.repos ?? [])
    .filter(repo => !state.repos.some(entry => entry.repo.toLowerCase() === repo.toLowerCase()))
    .map(repo => ({ value: repo, label: repo }));
  return <Select ui={ui} value={value} options={options} onChange={onChange} placeholder={t("common.selectRepo")} />;
}

function LabelPicker({ ui, repo, value, onChange }: { ui: Ui; repo: string; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const { scope, identity } = useAccount();
  const list = useRpc(ghLabelsList);
  const query = useQuery({
    queryKey: [...scope, "gh-labels", repo],
    queryFn: () => list({ repo, identity }),
    enabled: repo.includes("/"),
  });
  const options = [
    { value: "", label: t("common.allIssues") },
    ...(query.data?.labels ?? []).map((l) => ({ value: l, label: l })),
  ];
  if (repo === ALL_REPOS || !query.data?.labels.length) {
    return <Field ui={ui} value={value} onChangeText={onChange} placeholder={t("common.allIssues")} />;
  }
  return <Select ui={ui} value={value} options={options} onChange={onChange} placeholder={t("common.selectLabel")} />;
}

function AuthorsField({ ui, repo, value, onChange }: { ui: Ui; repo: string; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  const { scope, identity } = useAccount();
  const list = useRpc(ghCollaboratorsList);
  const query = useQuery({
    queryKey: [...scope, "gh-collaborators", repo],
    queryFn: () => list({ repo, identity }),
    enabled: repo.includes("/"),
  });
  const selected = value.split(",").map((s) => s.trim()).filter(Boolean);
  const toggle = (user: string) => {
    const next = selected.includes(user) ? selected.filter((u) => u !== user) : [...selected, user];
    onChange(next.join(","));
  };
  const users = query.data?.users ?? [];
  return (
    <View style={ui.s.gap6}>
      {users.length > 0 ? (
        <View style={[ui.s.row, ui.s.gap6, { flexWrap: "wrap" }]}>
          {users.map((u) => (
            <Pressable key={u} accessibilityRole="button" onPress={() => toggle(u)} style={({ pressed }) => [ui.s.chip, selected.includes(u) && ui.s.chipActive, pressed && ui.s.pressed]}>
              <Text style={[ui.s.chipText, selected.includes(u) && ui.s.chipTextActive]}>{u}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <Field ui={ui} value={value} onChangeText={onChange} placeholder={t("auto.authorsPlaceholder")} />
    </View>
  );
}

function PipelineEditor({ ui, title, repo, value, onChange, children }: {
  ui: Ui;
  title: string;
  repo: string;
  value: { enabled: boolean; agent: AgentSettings; prompt: string; authors: string; followUpPrompt: string };
  onChange: (patch: Partial<RepoConfig["prReview"] & RepoConfig["issueHandle"]>) => void;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <View style={ui.s.gap12}>
      <Divider ui={ui} />
      <Toggle ui={ui} label={title} value={value.enabled} onChange={(v) => onChange({ enabled: v })} />
      {value.enabled ? (
        <View style={ui.s.gap12}>
          <Field ui={ui} label={t("auto.promptTemplate")} hint={t("auto.promptHint")} value={value.prompt} onChangeText={(v) => onChange({ prompt: v })} multiline />
          <AgentSettingsSection ui={ui} value={value.agent} onChange={(agent) => onChange({ agent })} />
          <View style={ui.s.gap6}>
            <Text style={ui.s.label}>{t("auto.authors")}</Text>
            <AuthorsField ui={ui} repo={repo} value={value.authors} onChange={(v) => onChange({ authors: v })} />
          </View>
          {children}
          <Field ui={ui} label={t("auto.followUpPrompt")} hint={t("auto.followUpHint")} value={value.followUpPrompt} onChangeText={(v) => onChange({ followUpPrompt: v })} multiline />
        </View>
      ) : null}
    </View>
  );
}

function RepoEditor({ ui, repo }: { ui: Ui; repo: RepoConfig }) {
  const { t } = useI18n();
  const toast = useToast();
  const { refresh, identity } = useAccount();
  const [draft, setDraft] = useState<RepoConfig>(repo);
  const [expanded, setExpanded] = useState(repo.repo === ALL_REPOS);
  const save = useRpc(repoSave);
  const remove = useRpc(repoRemove);
  const valid = repoSchema.safeParse(draft).success;
  const name = repo.repo === ALL_REPOS ? t("auto.global") : repo.repo;
  const saveMutation = useMutation({
    mutationFn: () => save({ ...draft, identity }),
    onSuccess: () => { toast.show(t("common.saved")); refresh(); },
    onError: error => toast.error(errorText(error, "auto.saveError")),
  });
  const removeMutation = useMutation({
    mutationFn: () => remove({ repo: repo.repo, identity }),
    onSuccess: () => { toast.show(t("common.deleted")); refresh(); },
    onError: error => toast.error(errorText(error, "auto.saveError")),
  });

  const patchPr = (patch: Partial<RepoConfig["prReview"]>) => setDraft((d) => ({ ...d, prReview: { ...d.prReview, ...patch } }));
  const patchIssue = (patch: Partial<RepoConfig["issueHandle"]>) => setDraft((d) => ({ ...d, issueHandle: { ...d.issueHandle, ...patch } }));
  const pollOption = (minutes: number, group: string) => ({ value: String(minutes), label: t("common.minutes", { n: minutes }), group });
  const pollOptions = [
    ...[5, 15, 60].map((n) => pollOption(n, t("auto.pollCommon"))),
    ...[1, 30].map((n) => pollOption(n, t("auto.pollMore"))),
    ...([1, 5, 15, 30, 60].includes(draft.pollMinutes) ? [] : [pollOption(draft.pollMinutes, t("auto.pollMore"))]),
  ];

  return (
    <Card ui={ui} padded={false}>
      <View style={[ui.s.row, { justifyContent: "space-between", padding: ui.compact ? 12 : 16, gap: 8, flexWrap: "wrap" }]}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
          style={({ pressed }) => [{ flex: 1, minHeight: ui.compact ? 44 : 0, justifyContent: "center", borderRadius: 8 }, pressed && ui.s.pressed]}>
          <Text style={ui.s.h2}>{name} · {t(repo.enabled ? "common.on" : "common.off")}</Text>
          <Text style={ui.s.tiny}>{t("auto.everyMinutes", { n: repo.pollMinutes })} · {t("auto.prSummary", { pr: repo.prReview.enabled ? t("common.on") : t("common.off"), issue: repo.issueHandle.enabled ? t("common.on") : t("common.off") })}</Text>
        </Pressable>
        <Btn ui={ui} icon={expanded ? "ChevronUp" : "ChevronDown"} label={t(expanded ? "auto.collapse" : "auto.edit")} onPress={() => setExpanded(!expanded)} />
      </View>
      {expanded ? (
        <View style={{ paddingHorizontal: ui.compact ? 12 : 16, paddingBottom: 16, gap: 12 }}>
          <Divider ui={ui} />
          <Toggle ui={ui} label={t("common.enable")} value={draft.enabled} onChange={enabled => setDraft(current => ({ ...current, enabled }))} />
          {!draft.enabled ? <Text style={ui.s.tiny}>{t("auto.ruleOffHint")}</Text> : null}
          <View pointerEvents={draft.enabled ? "auto" : "none"} accessibilityElementsHidden={!draft.enabled}
            importantForAccessibility={draft.enabled ? "auto" : "no-hide-descendants"}
            style={[ui.s.gap12, !draft.enabled && { opacity: 0.55 }]}>
            <View style={ui.s.gap6}>
              <Select ui={ui} label={t("auto.pollInterval")} value={String(draft.pollMinutes)}
                onChange={(v) => setDraft((d) => ({ ...d, pollMinutes: Number(v) }))} options={pollOptions} />
            </View>
            <PipelineEditor ui={ui} title={t("auto.prReview")} repo={draft.repo} value={draft.prReview} onChange={patchPr} />
            <PipelineEditor ui={ui} title={t("auto.issueHandle")} repo={draft.repo} value={draft.issueHandle} onChange={patchIssue}>
              <View style={ui.s.gap6}>
                <Text style={ui.s.label}>{t("auto.triggerLabel")}</Text>
                <LabelPicker ui={ui} repo={draft.repo} value={draft.issueHandle.label} onChange={(v) => patchIssue({ label: v })} />
              </View>
            </PipelineEditor>
          </View>
          {!valid ? <Text style={[ui.s.tiny, { color: ui.c.danger }]}>{t("auto.invalid")}</Text> : null}
          <View style={[ui.s.row, ui.s.gap8, { flexWrap: "wrap" }]}>
            <ConfirmBtn ui={ui} disabled={!valid || removeMutation.isPending}
              message={t(!draft.enabled ? "confirm.saveOff" : "confirm.save", { target: name })}
              label={t("common.save")} icon="Check" tone="primary" busy={saveMutation.isPending} onPress={() => saveMutation.mutate()} />
            <ConfirmBtn ui={ui} disabled={saveMutation.isPending} message={t("confirm.delete", { target: name })} label={t("common.delete")} icon="Trash2" tone="danger" busy={removeMutation.isPending} onPress={() => removeMutation.mutate()} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}

function ExternalPrCard({ ui, value }: { ui: Ui; value: WorkbenchState["externalPr"] }) {
  const { t } = useI18n();
  const toast = useToast();
  const { refresh, identity } = useAccount();
  const [draft, setDraft] = useState(value);
  const save = useRpc(externalPrSave);
  const mutation = useMutation({
    mutationFn: () => save({ ...draft, identity }),
    onSuccess: () => { toast.show(t("common.saved")); refresh(); },
    onError: error => toast.error(errorText(error, "auto.saveError")),
  });
  return (
    <Card ui={ui}>
      <View style={ui.s.gap12}>
        <Toggle ui={ui} label={t("external.title")} value={draft.enabled} onChange={(v) => setDraft((d) => ({ ...d, enabled: v }))} />
        <Text style={ui.s.muted}>{t("external.intro")}</Text>
        {draft.enabled ? (
          <View style={ui.s.gap12}>
            <Field ui={ui} label={t("external.promptLabel")} hint={t("auto.followUpHint")} value={draft.prompt} onChangeText={(v) => setDraft((d) => ({ ...d, prompt: v }))} multiline />
            <AgentSettingsSection ui={ui} value={draft.agent} onChange={(agent) => setDraft((d) => ({ ...d, agent }))} />
          </View>
        ) : null}
        <View style={[ui.s.row, { justifyContent: "flex-end" }]}>
          <ConfirmBtn ui={ui} disabled={!externalPrSchema.safeParse(draft).success} message={t("confirm.save", { target: t("external.title") })} label={t("common.save")} icon="Check" tone="primary" busy={mutation.isPending} onPress={() => mutation.mutate()} />
        </View>
      </View>
    </Card>
  );
}

export function RepoSettings({ ui }: { ui: Ui }) {
  const { t } = useI18n();
  const toast = useToast();
  const { state, refresh, identity, savePrefs } = useAccount();
  const [section, setSection] = useState<"global" | "repos" | "external">("global");
  const [newRepo, setNewRepo] = useState("");
  const save = useRpc(repoSave);
  const addMutation = useMutation({
    mutationFn: (repo: string) => save({ ...repoSchema.parse({ repo, enabled: false }), identity }),
    onSuccess: () => { setNewRepo(""); toast.show(t("auto.added")); refresh(); },
    onError: error => toast.error(errorText(error, "auto.saveError")),
  });
  const poll = useRpc(pollNow);
  const check = useMutation({
    mutationFn: () => poll({ identity }),
    onSuccess: () => toast.show(t("auto.checked")),
    onError: error => toast.error(errorText(error, "auto.checkError")),
    onSettled: () => refresh("board", "sessions"),
  });
  const globalRule = state.repos.find(entry => entry.repo === ALL_REPOS);
  const repos = state.repos.filter(entry => entry.repo !== ALL_REPOS);
  const count = state.repos.filter(entry => entry.enabled && (entry.issueHandle.enabled || entry.prReview.enabled)).length
    + Number(state.externalPr.enabled);

  return (
    <ScrollView style={ui.s.grow} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ width: "100%", maxWidth: 880, alignSelf: "center", padding: ui.compact ? 12 : 24, gap: 16 }}>
      <View style={[ui.s.row, ui.s.gap8, { flexWrap: "wrap" }]}>
        <View style={{ flexGrow: 1, flexShrink: 1 }}>
          <Text style={ui.s.h2}>{t("auto.active", { n: count })}</Text>
          <Text style={ui.s.tiny}>{identity.viewer} · {identity.host}</Text>
        </View>
        <View style={{ width: 136 }}>
          <Select ui={ui} value={state.ui.language} onChange={language => savePrefs({ language })}
            placeholder={t("lang.label")} options={[{ value: "auto", label: t("lang.auto"), icon: "Languages" }, { value: "zh", label: t("lang.zh") }, { value: "en", label: t("lang.en") }]} />
        </View>
        <ConfirmBtn ui={ui} label={t("app.pollNow")} message={t("confirm.check")} icon="RefreshCw" busy={check.isPending} onPress={() => check.mutate()} />
      </View>
      <Chips ui={ui} value={section} onChange={setSection} options={[
        { value: "global", label: t("auto.global") },
        { value: "repos", label: t("auto.repos", { n: repos.length }) },
        { value: "external", label: t("group.external") },
      ]} />
      {section === "external" ? <ExternalPrCard ui={ui} value={state.externalPr} /> : (
        <>
          <Text style={ui.s.muted}>{t("auto.intro")}</Text>
          {section === "global" ? globalRule ? <RepoEditor key={globalRule.repo} ui={ui} repo={globalRule} /> : (
            <Btn ui={ui} label={t("auto.addGlobal")} icon="Plus" busy={addMutation.isPending} onPress={() => addMutation.mutate(ALL_REPOS)} />
          ) : (
            <>
              <View style={[ui.s.row, ui.s.gap8]}>
                <View style={ui.s.grow}><RepoPicker ui={ui} value={newRepo} onChange={setNewRepo} /></View>
                <ConfirmBtn ui={ui} label={t("common.add")} message={t("confirm.add", { target: newRepo })} icon="Plus" tone="primary"
                  busy={addMutation.isPending} disabled={!newRepo} onPress={() => addMutation.mutate(newRepo)} />
              </View>
              {repos.map(repo => <RepoEditor key={repo.repo} ui={ui} repo={repo} />)}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}
