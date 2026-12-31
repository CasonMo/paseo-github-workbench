import { useState } from "react";
import { View } from "react-native";
import { agentSettingsSchema, type AgentSettings } from "../shared/contracts";
import { AgentSettingsSection } from "./AgentFields";
import { readDraft, writeDraft } from "./drafts";
import { Btn, ConfirmBtn, Field, type Ui } from "./ui";
import { useI18n } from "./i18n";

type DispatchDraft = { prompt: string; agent: AgentSettings };

export function DispatchPanel({ ui, initialPrompt, initialAgent, draftKey, busy, confirmation, onDispatch, onCancel }: {
  ui: Ui;
  initialPrompt: string;
  initialAgent?: AgentSettings;
  draftKey: string;
  confirmation: string;
  busy?: boolean;
  onDispatch: (prompt: string, agent: AgentSettings) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const stored = readDraft<DispatchDraft>(draftKey);
  const [prompt, setPrompt] = useState(typeof stored?.prompt === "string" ? stored.prompt : initialPrompt);
  const [agent, setAgent] = useState<AgentSettings>(() => {
    const parsed = stored?.agent ? agentSettingsSchema.safeParse(stored.agent) : undefined;
    return parsed?.success ? parsed.data : initialAgent ?? agentSettingsSchema.parse({});
  });
  const changePrompt = (value: string) => { setPrompt(value); writeDraft(draftKey, { prompt: value, agent }); };
  const changeAgent = (value: AgentSettings) => { setAgent(value); writeDraft(draftKey, { prompt, agent: value }); };
  return (
    <View style={ui.s.gap12}>
      <Field ui={ui} label={t("dispatch.promptLabel")} hint={t("auto.promptHint")} value={prompt} maxLength={65536} onChangeText={changePrompt} multiline />
      <AgentSettingsSection ui={ui} value={agent} onChange={changeAgent} />
      <View style={[ui.s.row, ui.s.gap8]}>
        <ConfirmBtn ui={ui} message={confirmation} label={t("common.dispatch")} icon="Bot" tone="primary" busy={busy} disabled={!prompt.trim() || prompt.length > 65536 || !agentSettingsSchema.safeParse(agent).success} onPress={() => onDispatch(prompt, agent)} />
        <Btn ui={ui} label={t("common.cancel")} icon="X" disabled={busy} onPress={onCancel} />
      </View>
    </View>
  );
}
