import assert from "node:assert/strict";
import { test } from "node:test";
import { newPptRequirement, completePptRequirement, pendingPptRequirement } from "./requirement-intent.ts";
import { derivePendingApprovalTaskIds } from "../chat/conversation-state.ts";

test("PPT 需求待确认沿用侧栏意图状态，确认后回显实际选择而非默认值", () => {
  const pending = newPptRequirement(7, "5～8页");
  assert.equal(pending.pptRequirement.pages, "5～8页");
  const actual = { ...pending, pptRequirement: {
    style: "简约清新", scenes: ["其他", "内部汇报"], audience: ["客户", "团队成员"], pages: "12～18页", notes: "强调留存"
  }};
  const messages = [{ role: "ai", text: "请确认", runId: 7, intentConfirmation: actual }];
  assert.equal(pendingPptRequirement(messages)?.runId, 7);
  assert.deepEqual([...derivePendingApprovalTaskIds([{ id: 13, messages }])], [13]);
  const completed = completePptRequirement(actual);
  assert.equal(completed.id, pending.id);
  assert.equal(completed.status, "completed");
  assert.deepEqual(completed.questions.map(q => completed.answers[q.id].text), [
    "简约清新", "其他；内部汇报", "客户；团队成员", "12～18页", "强调留存",
  ]);
  const done = [{ ...messages[0], intentConfirmation: completed }];
  assert.equal(pendingPptRequirement(done), undefined);
  assert.deepEqual([...derivePendingApprovalTaskIds([{ id: 13, messages: done }])], []);
});
