// Google 资料库只显示已由该账号会话明确引用的工作台。浏览器来源表不提供所有权证明。
type MessageRef = { role: string; workbench?: { artifactId?: string; deleted?: boolean } };
type ConversationRef = { id: number; title: string; messages: readonly MessageRef[] };
export type CloudWorkbenchReference = { conversationId: number; taskTitle: string; messageIndex: number };

export function cloudWorkbenchReferences(
  history: readonly ConversationRef[],
  activeId: number | null,
  activeMessages: readonly MessageRef[],
): ReadonlyMap<string, CloudWorkbenchReference> {
  const references = new Map<string, CloudWorkbenchReference>();
  for (const conversation of history) {
    // 活动消息比历史回写早时，以活动消息为准（已删除的卡片不能被旧快照复活）。
    const messages = conversation.id === activeId ? activeMessages : conversation.messages;
    messages.forEach((message, messageIndex) => {
      const card=message.workbench;
      if (message.role !== "ai" && message.role !== "result") return;
      if (!card || card.deleted || typeof card.artifactId !== "string" || !card.artifactId || references.has(card.artifactId)) return;
      references.set(card.artifactId,{conversationId:conversation.id,taskTitle:conversation.title,messageIndex});
    });
  }
  return references;
}

// Migration cares only about the confirmed artifact-to-task association, not
// message text, position or streaming object identity.
export function cloudWorkbenchReferenceKey(refs: ReadonlyMap<string, CloudWorkbenchReference>): string {
  return JSON.stringify([...refs].map(([id, link]) => [id, link.conversationId, link.taskTitle]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}
