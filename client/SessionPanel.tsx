import { useRpc } from "@getpaseo/plugin/client";
import { AgentChat, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { memo, useCallback, useRef, useState } from "react";
import { Text, View } from "react-native";
import { sessionSend, type WorkSession } from "../shared/contracts";
import { useAccount } from "./account";
import { readAttachments } from "./attachments";
import { clearDraft, draftKey, readDraft, writeDraft } from "./drafts";
import { errorText, useI18n } from "./i18n";
import { SessionComposer, type ChatDraft } from "./SessionComposer";
import { Btn, Empty, Select, Tag, type Ui } from "./ui";

const Conversation = memo(AgentChat);
const emptyDraft: ChatDraft = { body: "", files: [] };

export function SessionPanel({ ui, sessions, agentId, onDetails, visible }: {
  ui: Ui; sessions: WorkSession[]; agentId?: string; onDetails: () => void; visible: boolean;
}) {
  const { t } = useI18n();
  const { identity, refresh } = useAccount();
  const toast = useToast();
  const [selectedId, setSelectedId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ChatDraft>>({});
  const session = sessions.find(entry => entry.id === selectedId) ?? sessions[0];
  const current = session && session === sessions[0] && !session.archived;
  const activeId = session?.agentId || agentId;
  const sessionId = session?.id;
  const draft = (sessionId ? drafts[sessionId] ?? readDraft<ChatDraft>(draftKey(identity, "chat", sessionId)) : undefined) ?? emptyDraft;
  const changeDraft = useCallback((patch: Partial<ChatDraft>) => {
    if (!sessionId) return;
    const key = draftKey(identity, "chat", sessionId);
    const next = { ...(drafts[sessionId] ?? readDraft<ChatDraft>(key) ?? emptyDraft), ...patch };
    writeDraft(key, next);
    setDrafts(previous => ({ ...previous, [sessionId]: next }));
  }, [drafts, identity, sessionId]);
  const submitting = useRef(false);
  const send = useRpc(sessionSend);
  const message = useMutation({
    gcTime: 0, retry: false,
    mutationFn: async ({ sessionId, body, files }: ChatDraft & { sessionId: string }) => {
      const attachments = files.length ? await readAttachments(files) : undefined;
      return send({ sessionId, identity, body: body.trim(), attachments });
    },
    onSuccess: (_, { sessionId }) => {
      clearDraft(draftKey(identity, "chat", sessionId));
      setDrafts(previous => {
        const next = { ...previous };
        delete next[sessionId];
        return next;
      });
    },
    onError: error => toast.error(errorText(error, "session.sendError")),
    onSettled: () => {
      submitting.current = false;
      message.reset();
      refresh("sessions");
    },
  });
  if (!visible) return null;
  if (!activeId) return (
    <Empty ui={ui} icon="Bot" title={t("session.empty")}
      action={<Btn ui={ui} label={t("session.details")} onPress={onDetails} />} />
  );
  const busy = message.isPending;
  const gutter = ui.compact ? 8 : 16;
  const label = (entry: WorkSession, index: number) =>
    `${t(!index && !entry.archived ? "session.current" : "session.history")} · ${entry.headSha.slice(0, 8)} ${new Date(entry.updatedAt).toLocaleString()}`;
  return (
    <View style={ui.s.grow}>
      {sessions.length > 1 || !current ? (
        <View style={[ui.s.row, ui.s.gap8, { paddingHorizontal: gutter, paddingVertical: 8 }]}>
          <View style={ui.s.grow}>
            {sessions.length > 1 ? (
              <Select ui={ui} value={session.id} disabled={busy} placeholder={t("session.switch")}
                options={sessions.map((entry, index) => ({ value: entry.id, label: label(entry, index) }))}
                onChange={id => setSelectedId(id === sessions[0].id ? "" : id)} />
            ) : <Text style={ui.s.muted}>{t("session.history")}</Text>}
          </View>
          {!current ? <Tag ui={ui} label={t("session.readOnly")} icon="Lock" /> : null}
        </View>
      ) : null}
      {session?.needsPermission ? (
        <View style={[ui.s.row, ui.s.gap8, { marginHorizontal: gutter, marginTop: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 9, backgroundColor: ui.c.badge.warning }]}>
          <Icon name="ShieldAlert" size={15} color={ui.c.warning} />
          <Text style={[ui.s.h3, { flex: 1, color: ui.c.warning }]}>{t("session.permission")}</Text>
        </View>
      ) : null}
      {session?.archiveBlocked ? (
        <View style={[ui.s.row, ui.s.gap8, { marginHorizontal: gutter, marginTop: 8, paddingHorizontal: 12 }]}>
          <Icon name="Info" size={13} color={ui.c.warning} />
          <Text style={[ui.s.tiny, { flex: 1, color: ui.c.warning }]}>{t("session.archiveBlocked")}</Text>
        </View>
      ) : null}
      <View style={[ui.s.grow, { width: "100%", maxWidth: 820 + 2 * gutter, alignSelf: "center" }]}>
        <View style={ui.s.grow}>
          <Conversation key={activeId} agentId={activeId} composer={false} />
        </View>
        {current ? (
          <SessionComposer key={session.id} ui={ui} draft={draft} gutter={gutter}
            busy={busy} sending={message.isPending}
            onChange={changeDraft} onSend={() => {
              if (submitting.current || busy) return;
              submitting.current = true;
              message.mutate({ sessionId, ...draft });
            }} />
        ) : null}
      </View>
    </View>
  );
}
