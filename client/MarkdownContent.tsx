import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useI18n } from "./i18n";
import { displayMarkdown, reportParts } from "./report";
import type { Ui } from "./ui";

export function MarkdownContent({ children }: { children: string }) {
  return <View style={{ minWidth: 0 }}><Markdown>{displayMarkdown(children)}</Markdown></View>;
}

function OriginalBlock({ ui, source, rendered }: { ui: Ui; source: string; rendered: boolean }) {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  const label = t(open ? "runs.hideSource" : rendered ? "runs.showSource" : "runs.staticOnly");
  return (
    <View style={ui.s.gap4}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)} style={[ui.s.row, ui.s.gap4, { minHeight: ui.compact ? 44 : 30 }]}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={ui.c.muted} />
        <Text style={[ui.s.tiny, { flexShrink: 1 }]}>{label}</Text>
      </Pressable>
      {open ? <Text selectable style={[ui.s.body, { padding: 12, borderRadius: 8, backgroundColor: ui.c.canvas }]}>{source}</Text> : null}
    </View>
  );
}

export function RunContent({ ui, text }: { ui: Ui; text: string }) {
  const { t } = useI18n();
  const parts = useMemo(() => reportParts(text, t), [text, t]);
  return parts.map(({ markdown, source }, index) => (
    <View key={index} style={ui.s.gap4}>
      {markdown ? <MarkdownContent>{markdown}</MarkdownContent> : null}
      {source ? <OriginalBlock ui={ui} source={source} rendered={!!markdown} /> : null}
    </View>
  ));
}
