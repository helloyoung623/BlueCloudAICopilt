import { after, before } from "node:test";
import puppeteer from "puppeteer-core";
import { resolveChrome, startApp } from "../harness.mjs";

export function setupBrowserFixture(setFixture, { probe = false } = {}) {
  let app;
  let browser;

  before(async () => {
    app = await startApp({ probe });
    browser = await puppeteer.launch({
      executablePath: resolveChrome(),
      headless: "new",
      args: ["--no-sandbox"],
    });
    setFixture({ app, browser });
  });

  after(async () => {
    await browser?.close();
    await app?.close();
  });
}
