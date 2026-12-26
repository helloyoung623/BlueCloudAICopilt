import { after, before } from "node:test";
import puppeteer from "puppeteer-core";
import { performance } from "node:perf_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { BROWSER_ARGS, resolveChrome, startApp } from "../harness.mjs";

/** Record per-file setup/teardown separately so reporter timings cannot count browser startup as test time. */
export function createBrowserTimingRecorder() {
  let setupMs = 0;
  let teardownMs = 0;
  return {
    before: (fn) => async (...args) => {
      const started = performance.now();
      try {
        return await fn(...args);
      } finally {
        setupMs += performance.now() - started;
      }
    },
    after: (fn) => async (...args) => {
      const started = performance.now();
      try {
        return await fn(...args);
      } finally {
        teardownMs += performance.now() - started;
        const outputDir = process.env.BROWSER_TIMINGS_DIR;
        if (outputDir) {
          const file = basename(process.argv[1] ?? "");
          if (!file.endsWith(".test.mjs")) throw new Error(`无法从 process.argv[1] 识别浏览器测试文件：${process.argv[1]}`);
          mkdirSync(resolve(outputDir), { recursive: true });
          writeFileSync(join(resolve(outputDir), `${file}.timing.json`), `${JSON.stringify({
            file,
            setup_ms: Number(setupMs.toFixed(3)),
            teardown_ms: Number(teardownMs.toFixed(3)),
          }, null, 2)}\n`);
        }
      }
    },
  };
}

export function setupBrowserFixture(setFixture, { probe = false, extraArgs = [] } = {}) {
  let app;
  let browser;
  const timing = createBrowserTimingRecorder();

  before(timing.before(async () => {
    app = await startApp({ probe });
    browser = await puppeteer.launch({
      executablePath: resolveChrome(),
      headless: "new",
      args: [...BROWSER_ARGS, ...extraArgs],
    });
    setFixture({ app, browser });
  }));

  after(timing.after(async () => {
    await browser?.close();
    await app?.close();
  }));
}
