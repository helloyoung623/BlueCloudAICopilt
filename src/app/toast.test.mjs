import assert from "node:assert/strict";
import { test } from "node:test";
import { toast as sonnerToast } from "sonner";
import { SINGLE_TOAST_ID, toast } from "./toast.ts";

test("连续触发状态提示时共用同一个 id，只保留最后一条", () => {
  const firstId = toast.success("操作成功");
  // 即使调用方自己带了分组 id，也必须被收敛到唯一的那条提示上。
  const secondId = toast.error("模型调用超时", { id: "some-other-group" });

  assert.equal(firstId, SINGLE_TOAST_ID);
  assert.equal(secondId, SINGLE_TOAST_ID);

  const active = sonnerToast.getToasts().filter(item => !item.delete);
  assert.equal(active.length, 1, "页面上最多只存在一条状态 toast");
  assert.equal(active[0].title, "模型调用超时");
  assert.equal(active[0].type, "error");
});

test("保存恢复提示不保留上一条错误的重试操作", () => {
  toast.error("保存失败", { action: { label: "重试保存", onClick() {} } });
  toast.success("已重新保存");
  const current = sonnerToast.getToasts().find(item => item.id === SINGLE_TOAST_ID);
  assert.equal(current.title, "已重新保存");
  assert.equal(current.action, undefined);
});
