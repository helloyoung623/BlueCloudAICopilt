import assert from "node:assert/strict";
import { test } from "node:test";
import { detectOs } from "./os.ts";

const WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Safari/605.1.15";
const IOS_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36";

test("detectOs: Windows", () => {
  assert.equal(detectOs(WIN_UA, "Windows"), "win");
  // uaDataPlatform 缺失时回退 UA
  assert.equal(detectOs(WIN_UA, ""), "win");
});

test("detectOs: macOS", () => {
  assert.equal(detectOs(MAC_UA, "macOS"), "mac");
  assert.equal(detectOs(MAC_UA, ""), "mac");
});

test("detectOs: iOS", () => {
  assert.equal(detectOs(IOS_UA, "iOS"), "ios");
  assert.equal(detectOs(IOS_UA, ""), "ios");
});

test("detectOs: Android", () => {
  assert.equal(detectOs(ANDROID_UA, "Android"), "android");
  assert.equal(detectOs(ANDROID_UA, ""), "android");
});

test("detectOs: Linux", () => {
  assert.equal(detectOs(LINUX_UA, "Linux"), "linux");
  assert.equal(detectOs(LINUX_UA, ""), "linux");
});

test("detectOs: 空值", () => {
  assert.equal(detectOs("", ""), "unknown");
  assert.equal(detectOs(undefined, undefined), "unknown");
  assert.equal(detectOs(null, null), "unknown");
});
