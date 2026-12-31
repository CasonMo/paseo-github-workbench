import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { agentSettingsSchema, providerCatalog, type AgentSettings } from "../shared/contracts";
import { ErrorNote, Field, Select, type Ui } from "./ui";
import { useAccount } from "./account";
import { useI18n } from "./i18n";

export function AgentFields({ ui, value, onChange }: { ui: Ui; value: AgentSettings; onChange: (v: AgentSettings) => void }) {
  const { t } = useI18n();
  const { scope } = useAccount();
  const catalog = useRpc(providerCatalog);
  const query = useQuery({ queryKey: [...scope, "providers"], queryFn: () => catalog({}) });
  const providers = query.data?.providers ?? [];
  // provider/model 中 model id 可能含 "/"（如 pi/gateway/group/model），只按第一个 "/" 切分
  const slash = value.provider.indexOf("/");
  const providerId = slash < 0 ? value.provider : value.provider.slice(0, slash);
  const modelId = slash < 0 ? "" : value.provider.slice(slash + 1);
  const entry = providers.find((p) => p.id === providerId);
  const model = entry?.models.find((m) => m.id === modelId);
  const defaultMode = entry?.modes.find((m) => m.id === entry.defaultModeId);
  const agentOptions = [
    { value: "", label: t("auto.agentModelDefault") },
    ...providers.map((p) => ({ value: p.id, label: p.label })),
  ];
  const modelOptions = [
    ...(entry?.models ?? []).map((m) => ({ value: m.id, label: `${m.label}${m.isDefault ? " ★" : ""}` })),
    ...(entry && modelId && !model ? [{ value: modelId, label: modelId }] : []),
  ];
  const thinkingOptions = [
    { value: "", label: t("auto.agentOptionDefault") },
    ...(model?.thinkingOptions ?? []).map((o) => ({ value: o.id, label: o.label })),
  ];
  const modeOptions = [
    { value: "", label: entry ? t("auto.agentModeDefault", { mode: defaultMode?.label ?? (entry.defaultModeId || "-") }) : t("auto.agentOptionDefault") },
    ...(entry?.modes ?? []).map((m) => ({ value: m.id, label: m.label })),
  ];
  const changeAgent = (id: string) => {
    if (!id) { onChange({ ...value, provider: "", thinkingOptionId: "", modeId: "" }); return; }
    const next = providers.find((p) => p.id === id);
    const fallback = next?.models.find((m) => m.isDefault) ?? next?.models[0];
    onChange({ ...value, provider: fallback ? `${id}/${fallback.id}` : id, thinkingOptionId: "", modeId: "" });
  };
  const changeModel = (id: string) => onChange({ ...value, provider: `${providerId}/${id}`, thinkingOptionId: "" });
  return (
    <View style={ui.s.gap6}>
      {query.isError ? <ErrorNote ui={ui} message={t("auto.providerError")} onRetry={() => void query.refetch()} /> : null}
      <Text style={ui.s.label}>{t("auto.agentProvider")}</Text>
      <Select ui={ui} value={providerId} options={agentOptions} onChange={changeAgent} placeholder={t("auto.agentModelDefault")} />
      <Text style={ui.s.label}>{t("auto.agentModel")}</Text>
      <Select ui={ui} value={modelId} options={modelOptions} onChange={changeModel} disabled={!entry} placeholder={entry ? t("auto.agentOptionDefault") : t("auto.agentPickModelFirst")} />
      <Text style={ui.s.label}>{t("auto.agentThinking")}</Text>
      <Select ui={ui} value={value.thinkingOptionId} options={thinkingOptions} onChange={(v) => onChange({ ...value, thinkingOptionId: v })} disabled={!model} placeholder={model ? t("auto.agentOptionDefault") : t("auto.agentPickModelFirst")} />
      <Text style={ui.s.label}>{t("auto.agentMode")}</Text>
      <Select ui={ui} value={value.modeId} options={modeOptions} onChange={(v) => onChange({ ...value, modeId: v })} disabled={!entry} placeholder={entry ? t("auto.agentOptionDefault") : t("auto.agentPickModelFirst")} />
      <Field ui={ui} label={t("auto.agentAdvanced")} hint={t("auto.agentAdvancedHint")} value={value.advanced} onChangeText={(v) => onChange({ ...value, advanced: v })} multiline placeholder={t("auto.json")} />
      {!agentSettingsSchema.safeParse(value).success ? <Text style={[ui.s.tiny, { color: ui.c.danger }]}>{t("auto.invalid")}</Text> : null}
    </View>
  );
}

export function AgentSettingsSection({ ui, value, onChange }: { ui: Ui; value: AgentSettings; onChange: (v: AgentSettings) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <View style={ui.s.gap8}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(v => !v)}
        style={({ pressed }) => [ui.s.row, ui.s.gap8, { minHeight: ui.compact ? 44 : 32, borderRadius: 8 }, pressed && ui.s.pressed]}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={ui.c.muted} />
        <Text style={ui.s.label}>{t("dispatch.agentSettings")}</Text>
        <Text numberOfLines={1} style={[ui.s.tiny, ui.s.grow]}>{value.provider || t("auto.agentOptionDefault")}</Text>
      </Pressable>
      {open ? <AgentFields ui={ui} value={value} onChange={onChange} /> : null}
    </View>
  );
}
