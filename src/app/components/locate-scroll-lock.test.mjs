import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LOCATE_SCROLL_LOCK_MS,
  isLocateScrollLocked,
  lockLocateScroll,
  releaseLocateScroll,
} from "./locate-scroll-lock.ts";

// 定位锁是纯时间窗：只回答「现在要不要让出滚动条」，不保存会话/模式状态。
// 断言用显式 now 计算到期点，不依赖真实时钟推进。

test("默认时长内锁定，到期后自动解除", () => {
  releaseLocateScroll();
  lockLocateScroll();
  assert.equal(isLocateScrollLocked(), true, "刚上锁应处于锁定状态");
  assert.equal(isLocateScrollLocked(Date.now() + LOCATE_SCROLL_LOCK_MS), false, "到期后应不再锁定");
  releaseLocateScroll();
  assert.equal(isLocateScrollLocked(), false, "释放后应立刻解除");
});

test("连点定位时取更晚的到期时间，不会提前失效", () => {
  releaseLocateScroll();
  lockLocateScroll(1000);
  const firstEnd = Date.now() + 1000;
  lockLocateScroll(3000);
  assert.equal(isLocateScrollLocked(firstEnd + 1), true, "第二次定位应把锁延长");
  releaseLocateScroll();
});

test("提前释放后立即不再锁定", () => {
  lockLocateScroll(6000);
  assert.equal(isLocateScrollLocked(), true);
  releaseLocateScroll();
  assert.equal(isLocateScrollLocked(), false);
});
