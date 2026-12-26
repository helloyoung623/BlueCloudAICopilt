import { useRef, useEffect, useCallback } from "react";
import type { Message } from "./types";
import { checkApprovalStatus } from "../agent-client";
import type { ConversationState } from "./conversation-state";

export function useApprovalVerification({
    applyToConversation, conversationState
}: {
  applyToConversation: (id: number, update: (messages: Message[]) => Message[]) => void;
  conversationState: ConversationState;
}) {
  // 刷新后需要核验的审批先处于 verifying：向服务端只读核验后决定如何呈现。
  // 核验只查状态，绝不批准 / 恢复 / 执行工具；每次状态需要核验时至多发起一次查询
  // （按 approvalId 同步去重 + 序号防过期响应覆盖），不轮询、不自动重试/恢复；
  // 网络或响应校验失败展示可手动重新查询，不误判成过期。
  const verificationInFlight = useRef(new Set<string>());
  const verificationSeq = useRef(new Map<string, number>());
  const verificationAbort = useRef(new Map<string, AbortController>());
  const applyVerificationResult = useCallback((convId: number, approvalId: string, update: (approval: import("./types").ApprovalMessage) => import("./types").ApprovalMessage) => {
    applyToConversation(convId, prev => prev.map(message => (
      message.approval?.approvalId === approvalId && message.approval.status === "verifying"
        ? { ...message, approval: { ...update(message.approval), submitting: false } }
        : message
    )));
  }, [applyToConversation]);
  const startApprovalVerification = useCallback((convId: number, threadId: string, approvalId: string) => {
    if (verificationInFlight.current.has(approvalId)) return;
    const seq = (verificationSeq.current.get(approvalId) ?? 0) + 1;
    verificationSeq.current.set(approvalId, seq);
    verificationInFlight.current.add(approvalId);
    const controller = new AbortController();
    verificationAbort.current.set(approvalId, controller);
    const isCurrent = () => verificationSeq.current.get(approvalId) === seq;
    void checkApprovalStatus({ threadId, approvalId, signal: controller.signal })
      .then(result => {
        if (!isCurrent()) return;
        if (result.status === "pending") {
          applyVerificationResult(convId, approvalId, approval => ({
            ...approval,
            status: "pending",
            outcome: undefined,
            // 仍待审批时用服务端返回的目标刷新，确保是同一条审批、不伪造新目标。
            ...(result.targetName ? { targetName: result.targetName } : {}),
            ...(result.label ? { label: result.label } : {}),
            ...(result.summary ? { summary: result.summary } : {}),
            ...(result.conversationKey ? { conversationKey: result.conversationKey } : {}),
          }));
        } else if (result.status === "submitted") {
          // 决定已提交、同批危险工具尚未执行：既不能恢复成可点击审批，也不能说成结果未知。
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "submitted", outcome: undefined }));
        } else if (result.status === "consumed") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "consumed", outcome: result.outcome ?? "unknown" }));
        } else if (result.status === "expired") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "expired", outcome: "not_executed" }));
        } else if (result.status === "in_progress") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "in_progress", outcome: undefined }));
        } else if (result.status === "unavailable") {
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "unavailable", outcome: undefined }));
        } else {
          // 200 却返回 invalid：不能当作"记录丢失"这类终态，按核验失败处理供用户重新查询。
          applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "verify_failed" }));
        }
      })
      .catch(() => {
        if (!isCurrent() || controller.signal.aborted) return;
        applyVerificationResult(convId, approvalId, approval => ({ ...approval, status: "verify_failed" }));
      })
      .finally(() => {
        if (!isCurrent()) return;
        verificationInFlight.current.delete(approvalId);
        if (verificationAbort.current.get(approvalId) === controller) verificationAbort.current.delete(approvalId);
      });
  }, [applyVerificationResult]);
  const retryApprovalVerification = useCallback((convId: number, approvalId: string) => {
    // 只把同一审批重新置为 verifying，由下面的 effect 发起一次新的只读查询；
    // 若还有上一次在途请求先取消，序号 + 去重保证不会并发重复查询或让旧响应覆盖新结果。
    const active = verificationAbort.current.get(approvalId);
    if (active) {
      active.abort();
      verificationAbort.current.delete(approvalId);
      verificationInFlight.current.delete(approvalId);
    }
    applyToConversation(convId, prev => prev.map(message =>
      message.approval?.approvalId === approvalId
        ? { ...message, approval: { ...message.approval, status: "verifying" as const, submitting: false } }
        : message,
    ));
  }, [applyToConversation]);
  useEffect(() => {
    const pending: Array<{ convId: number; threadId: string; approvalId: string }> = [];
    conversationState.conversations.forEach(item => item.messages.forEach(message => {
      if (message.approval?.status === "verifying" && message.approval.threadId && message.approval.approvalId) {
        pending.push({ convId: item.id, threadId: message.approval.threadId, approvalId: message.approval.approvalId });
      }
    }));
    // 有界：本轮只对当前 verifying 且不在途的审批各查一次；不轮询、不自动恢复执行。
    for (const entry of pending) startApprovalVerification(entry.convId, entry.threadId, entry.approvalId);
  }, [conversationState.conversations, startApprovalVerification]);

  return {
    retryApprovalVerification,
  };
}
