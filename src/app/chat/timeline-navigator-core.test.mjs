import assert from "node:assert/strict";
import { test } from "node:test";
import {
  collectUserRounds,
  questionLabel,
  resolveActiveRound,
  resolveTrackScrollTop,
  shouldShowTimeline,
  easeOutCubic,
  TIMELINE_MIN_ROUNDS,
  TIMELINE_MIN_WIDTH,
  TIMELINE_SCROLL_DURATION,
} from "./timeline-navigator-core.ts";

test("collectUserRounds 只取用户提问，按时间正序并过滤空文本", () => {
  const rounds = collectUserRounds([
    { role: "AI", text: "回答" },
    { role: "user", text: "  第一轮\n提问  " },
    { role: "process", text: "执行过程" },
    { role: "user", text: "第二轮" },
    { role: "user", text: "   " },
    { role: "user", text: "意图确认回答", hidden: true },
  ]);
  assert.deepEqual(rounds, [
    { messageIndex: 1, label: "第一轮 提问" },
    { messageIndex: 3, label: "第二轮" },
  ]);
});

test("questionLabel 把换行与连续空白压成单个空格", () => {
  assert.equal(questionLabel("a\n b\t c"), "a b c");
  assert.equal(questionLabel(""), "");
});

test("shouldShowTimeline 三个条件缺一不可", () => {
  const base = { roundCount: 5, hasScrollbar: true, containerWidth: 900 };
  assert.equal(shouldShowTimeline(base), true);
  assert.equal(shouldShowTimeline({ ...base, roundCount: TIMELINE_MIN_ROUNDS }), false);
  assert.equal(shouldShowTimeline({ ...base, roundCount: TIMELINE_MIN_ROUNDS + 1 }), true);
  assert.equal(shouldShowTimeline({ ...base, hasScrollbar: false }), false);
  assert.equal(shouldShowTimeline({ ...base, containerWidth: TIMELINE_MIN_WIDTH - 1 }), false);
  assert.equal(shouldShowTimeline({ ...base, containerWidth: TIMELINE_MIN_WIDTH }), true);
});

test("resolveActiveRound 取最后一个越过判定线的轮次", () => {
  const offsets = [0, 400, 900, 1400];
  // 判定线 = scrollTop + clientHeight * 0.28；clientHeight=100 → 28
  assert.equal(resolveActiveRound(offsets, 0, 100), 0);
  assert.equal(resolveActiveRound(offsets, 1000, 100), 2); // 1028 越过 900，未到 1400
  assert.equal(resolveActiveRound(offsets, 5000, 100), 3); // 滚到底激活最新
});

test("resolveActiveRound 没有提问越过判定线时激活第一条，空数组返回 -1", () => {
  assert.equal(resolveActiveRound([100, 200], 0, 100), 0);
  assert.equal(resolveActiveRound([], 0, 100), -1);
});

test("跳转滚动时长固定为 240ms，缓动 ease-out 单调收敛", () => {
  assert.equal(TIMELINE_SCROLL_DURATION, 240);
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.equal(easeOutCubic(-1), 0); // 入参夹在 [0,1]
  assert.equal(easeOutCubic(2), 1);
  // ease-out：前半程已走过半程以上（0.5 → 0.875），收尾平缓
  assert.equal(easeOutCubic(0.5), 0.875);
  assert.ok(easeOutCubic(0.25) > 0.25);
  let prev = -1;
  for (let i = 0; i <= 20; i += 1) {
    const v = easeOutCubic(i / 20);
    assert.ok(v >= prev, "缓动单调不回退");
    prev = v;
  }
});

test("resolveTrackScrollTop 激活项在可视区内不滚动", () => {
  const input = { activeIndex: 2, rowHeight: 28, trackClientHeight: 140, currentScrollTop: 0, rowCount: 10 };
  assert.equal(resolveTrackScrollTop(input), 0); // itemTop 56、itemBottom 84 都在 0~140 内
});

test("resolveTrackScrollTop 激活项在上方/下方时滚入可视区", () => {
  const base = { rowHeight: 28, trackClientHeight: 140, rowCount: 20 };
  assert.equal(resolveTrackScrollTop({ ...base, activeIndex: 0, currentScrollTop: 200 }), 0);
  assert.equal(resolveTrackScrollTop({ ...base, activeIndex: 10, currentScrollTop: 0 }), 168); // 280+28-140
});

test("resolveTrackScrollTop 夹在轨道合法范围内", () => {
  const base = { activeIndex: 19, rowHeight: 28, trackClientHeight: 140, currentScrollTop: 0, rowCount: 20 };
  // 内容高 560、可视 140 → 最大 scrollTop = 420
  assert.equal(resolveTrackScrollTop(base), 420);
  assert.equal(resolveTrackScrollTop({ ...base, trackClientHeight: 1000 }), 0); // 轨道比内容高，不滚
});
