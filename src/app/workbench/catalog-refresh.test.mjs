import { test } from "node:test";
import assert from "node:assert/strict";
import { createCatalogRefresh } from "./catalog-refresh.ts";
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let scope = "A";
  const reads = [], published = [], errors = [];
  const catalog = createCatalogRefresh({
    currentScope: () => scope,
    load: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    publish: (key, value) => published.push([key, value]),
    onError: key => errors.push(key),
  });
  catalog.reset(scope);
  return { catalog, reads, published, errors, switchTo: key => { scope = key; catalog.reset(key); } };
}
test("Concurrent same-scope readers share one listing; explicit later refresh still reloads", async () => {
  const { catalog, reads, published } = fixture();
  catalog.refresh(); catalog.refresh(); catalog.refresh();
  assert.equal(reads.length, 1);
  reads[0].resolve("initial"); await tick();
  catalog.refresh(); assert.equal(reads.length, 2);
  reads[1].resolve("remote update"); await tick();
  assert.deepEqual(published, [["A", "initial"], ["A", "remote update"]]);
});
test("Confirmed mutations invalidate a pending list and only one fresh list follows", async () => {
  const { catalog, reads, published, errors } = fixture();
  catalog.refresh(); catalog.refresh(true); catalog.refresh(true);
  assert.equal(reads.length, 1);
  reads[0].resolve("deleted or old name"); await tick();
  assert.equal(reads.length, 2);
  assert.deepEqual(published, []);
  reads[1].resolve("actual renamed rows"); await tick();
  assert.deepEqual(published, [["A", "actual renamed rows"]]); assert.deepEqual(errors, []);
});
test("Switching scope and returning before old response cannot publish stale results or errors", async () => {
  const { catalog, reads, published, errors, switchTo } = fixture();
  catalog.refresh(); switchTo("demo"); catalog.refresh(); switchTo("A"); catalog.refresh();
  reads[2].resolve("current"); reads[0].resolve("stale"); reads[1].reject(Error("stale")); await tick();
  assert.equal(reads.length, 3);
  assert.deepEqual(published, [["A", "current"]]); assert.deepEqual(errors, []);
});
test("The current scope reports a failed list and permits retry", async () => {
  const { catalog, reads, published, errors } = fixture();
  catalog.refresh(); reads[0].reject(Error("network")); await tick();
  assert.deepEqual(errors, ["A"]);
  catalog.refresh(); reads[1].resolve("retry"); await tick();
  assert.deepEqual(published, [["A", "retry"]]);
});
