import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { attachmentBytes, attachmentCount } from "../shared/contracts";
import { fileError, pickFiles, type SelectedFile } from "./attachments";
import { useI18n } from "./i18n";
import type { Ui } from "./ui";
import { listenForFiles } from "./web";

export type ChatDraft = { body: string; files: SelectedFile[] };

export function SessionComposer({ ui, draft, gutter, busy, sending, onChange, onSend }: {
  ui: Ui; draft: ChatDraft; gutter: number; busy: boolean; sending: boolean;
  onChange(patch: Partial<ChatDraft>): void; onSend(): void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const surface = useRef<View>(null);
  const [picking, setPicking] = useState(false);
  const [focused, setFocused] = useState(false);
  const { body, files } = draft;
  const locked = busy || picking;
  const ready = !locked && (!!body.trim() || files.length > 0);
  const size = ui.compact ? 44 : 32;
  const disc = ui.compact ? 36 : 28;
  const add = useCallback((selected: SelectedFile[]) => {
    if (!selected.length) return;
    const next = [...files, ...selected];
    const error = fileError(next);
    if (error) toast.error(t(error, { count: attachmentCount, size: attachmentBytes / 1024 / 1024 }));
    else onChange({ files: next });
  }, [files, onChange, t, toast]);
  useEffect(() => listenForFiles(surface.current, selected => {
    if (!locked) add(selected);
  }), [add, locked]);
  const choose = async () => {
    if (locked) return;
    setPicking(true);
    try {
      const selected = await pickFiles();
      if (selected) add(selected);
      else toast.error(t(Platform.OS === "web" ? "session.dropHint" : "session.noPicker"));
    } catch {
      toast.error(t("error.ATTACHMENT_FAILED"));
    } finally {
      setPicking(false);
    }
  };
  return (
    <View ref={surface} style={[ui.s.card, {
      marginHorizontal: gutter, marginBottom: ui.compact ? 8 : 16, marginTop: 4, borderRadius: ui.compact ? 22 : 18,
      borderColor: focused ? ui.c.accent : ui.c.border, paddingTop: ui.compact ? 12 : 16,
      paddingHorizontal: 16, paddingBottom: ui.compact ? 4 : 10, gap: 8, maxHeight: "60%",
    }, focused && { outlineWidth: 2, outlineColor: ui.c.accent, outlineOffset: 2, outlineStyle: "solid" }]}>
      {files.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={ui.s.gap6}>
          {files.map((file, index) => (
            <Pressable key={index} accessibilityRole="button" accessibilityLabel={t("session.removeFile", { name: file.name })}
              disabled={locked} onPress={() => onChange({ files: files.filter(entry => entry !== file) })}
              style={({ pressed }) => [ui.s.chip, { maxWidth: 196, minHeight: size }, pressed && ui.s.pressed]}>
              <Icon name={file.mimeType.startsWith("image/") ? "Image" : "File"} size={16} color={ui.c.muted} />
              <Text numberOfLines={1} ellipsizeMode="middle" style={[ui.s.h3, { flexShrink: 1 }]}>{file.name}</Text>
              <Icon name="X" size={14} color={ui.c.muted} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexShrink: 1, minHeight: ui.compact ? 30 : 46, maxHeight: ui.compact ? 160 : undefined, overflow: "hidden" }}>
        <Text aria-hidden importantForAccessibility="no-hide-descendants" style={[ui.s.body, { opacity: 0 }]}>{body + "\u200b"}</Text>
        <TextInput multiline maxLength={65536} editable={!busy} value={body} textAlignVertical="top"
          style={[StyleSheet.absoluteFillObject, ui.s.body, { padding: 0, outlineWidth: 0 }]}
          accessibilityLabel={t("session.private")} placeholder={t("session.input")} placeholderTextColor={ui.c.muted}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onChangeText={value => onChange({ body: value })}
          onKeyPress={event => {
            const key = event.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean };
            if (Platform.OS !== "web" || ui.compact || key.key !== "Enter" || key.shiftKey || key.isComposing || key.keyCode === 229) return;
            event.preventDefault();
            if (ready && !key.repeat) onSend();
          }} />
      </View>
      <View style={[ui.s.row, ui.s.gap8, { marginHorizontal: ui.compact ? -10 : -6 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={t("session.attach")} disabled={locked}
          onPress={choose} style={({ pressed }) => [ui.s.row, { width: size, height: size, justifyContent: "center",
            borderRadius: size / 2, backgroundColor: pressed ? ui.c.fill : "transparent" }, locked && ui.s.btnDisabled]}>
          <Icon name={picking ? "Loader" : "Plus"} size={20} color={ui.c.fg} />
        </Pressable>
        <View style={[ui.s.row, ui.s.grow, ui.s.gap6]}>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={t("session.send")}
          accessibilityState={{ disabled: !ready, busy: sending }} disabled={!ready} onPress={onSend}
          style={({ pressed }) => [ui.s.row, { width: size, height: size, justifyContent: "center" }, pressed && ui.s.pressed]}>
          <View style={[ui.s.row, { width: disc, height: disc, justifyContent: "center", borderRadius: disc / 2,
            backgroundColor: ready ? ui.c.primary : "transparent", borderWidth: ready ? 0 : 1, borderColor: ui.c.border }]}>
            <Icon name={sending ? "Loader" : "ArrowUp"} size={18} color={ready ? ui.c.primaryFg : ui.c.muted} />
          </View>
        </Pressable>
      </View>
    </View>
  );
}
