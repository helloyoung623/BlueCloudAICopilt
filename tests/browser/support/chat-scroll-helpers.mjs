// chat-auto-scroll 拆分后的共用辅助（原 chat-auto-scroll.test.mjs 顶层定义，逐字搬运）。
import { sleep } from "../harness.mjs";

export const metrics = (page) => page.$eval("[data-chat-scroll]", (el) => ({
  scrollTop: el.scrollTop,
  scrollHeight: el.scrollHeight,
  clientHeight: el.clientHeight,
  distanceToBottom: el.scrollHeight - el.scrollTop - el.clientHeight,
}));

export const scrollToBottom = (page) => page.$eval("[data-chat-scroll]", (el) => { el.scrollTop = el.scrollHeight; });
// 真实用户上滚一定伴随输入事件（滚轮/触摸/方向键）。产品靠「输入意图 + scrollTop 变小」
// 两个条件一起判断，所以这里补一个向上的 wheel，再改滚动位置。
export const scrollUpBy = (page, delta) => page.$eval("[data-chat-scroll]", (el, value) => {
  el.dispatchEvent(new WheelEvent("wheel", { deltaY: -Math.abs(value), bubbles: true, cancelable: true }));
  el.scrollTop = Math.max(0, el.scrollTop - value);
}, delta);

// 一行一条的正文：打字机逐字揭示时会一行行把内容撑高
// （纯长句在 800px 宽的内容区里一行塞五六十个字，撑不到一屏；列表行更快）。
export const PARAGRAPH = Array.from({ length: 8 }, (_, i) => `- 补充说明第${i + 1}条`).join("\n") + "\n\n";

// 等「内容不再长高」（打字机追上流式文本），再断言滚动是否收敛到底
export async function waitForSettled(page, timeout = 15000) {
  const started = Date.now();
  let prev = -1;
  while (Date.now() - started < timeout) {
    const m = await metrics(page);
    if (m.scrollHeight === prev) return m;
    prev = m.scrollHeight;
    await sleep(500);
  }
  return metrics(page);
}
