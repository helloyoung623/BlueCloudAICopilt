import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_TARGET_SECONDS,
  MAX_SHARDS,
  assertValidFileName,
  buildItems,
  buildShards,
  collectTestFiles,
  estimateWeight,
  packShards,
} from "./browser-shards.mjs";

const items = (weights) => weights.map((weight, index) => ({ name: `f${String(index).padStart(2, "0")}.test.mjs`, weight }));

const withTempDir = (files, fn) => {
  const dir = mkdtempSync(join(tmpdir(), "browser-shards-"));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test("装箱：每个文件只出现一次，分片按耗时尽量均衡", () => {
  const weights = [78, 74, 72, 67, 64, 62, 57, 55, 48, 40, 38, 34, 28, 22, 18, 18, 15, 11, 1, 0];
  const shards = packShards(items(weights), { target: 75, maxShards: 14 });
  const files = shards.flatMap((shard) => shard.files.split(" ").filter(Boolean));
  assert.equal(files.length, weights.length, "所有文件都要被装进分片");
  assert.equal(new Set(files).size, weights.length, "同一个文件不能出现在两个分片里");
  assert.deepEqual(
    files.slice().sort(),
    items(weights).map((item) => item.name).sort(),
    "分片合起来必须正好是全部文件",
  );
  const loads = shards.map((shard) => shard.weight);
  assert.equal(loads.reduce((sum, load) => sum + load, 0), weights.reduce((sum, weight) => sum + weight, 0));
  // 最轻的分片也不能太闲：总耗时均分下去，最轻的不应低于均值的 60%
  const average = loads.reduce((sum, load) => sum + load, 0) / loads.length;
  assert.ok(Math.min(...loads) >= average * 0.6, `最轻分片 ${Math.min(...loads)} 明显低于均值 ${average}`);
});

test("装箱：最重分片不超过「目标 + 最重单文件」的下界附近", () => {
  const weights = [78, 74, 72, 67, 64, 62, 57, 55, 48, 40, 38, 34, 28, 22, 18, 18, 15, 11, 1, 0];
  const shards = packShards(items(weights), { target: 75, maxShards: MAX_SHARDS });
  const heaviest = Math.max(...shards.map((shard) => shard.weight));
  const naive = Math.max(...weights);
  assert.ok(heaviest <= naive * 1.15, `最重分片 ${heaviest} 与最重单文件 ${naive} 差太多，说明没装箱`);
});

test("装箱：最长优先超出目标时，尝试按目标容量填入相同数量的分片", () => {
  const shards = packShards(items([8, 7, 6, 5, 4]), { target: 15, maxShards: 2 });
  assert.deepEqual(shards.map((shard) => shard.weight), [15, 15]);
});

test("装箱：同一份输入永远得到同一份结果（与输入顺序无关）", () => {
  const weights = [78, 74, 72, 67, 64, 62, 57, 55, 48, 40, 38, 34, 28, 22, 18, 18, 15, 11, 1, 0];
  const first = packShards(items(weights), { target: 75, maxShards: 14 });
  const second = packShards(items(weights), { target: 75, maxShards: 14 });
  const shuffled = packShards([...items(weights)].reverse(), { target: 75, maxShards: 14 });
  assert.deepEqual(first, second, "两次运行结果必须一致");
  assert.deepEqual(first, shuffled, "输入顺序不同也必须得到同一份分片");
});

test("装箱：分片数不超过上限", () => {
  const many = items(Array.from({ length: 40 }, () => 60));
  const shards = packShards(many, { target: 1, maxShards: MAX_SHARDS });
  assert.equal(shards.length, MAX_SHARDS, `分片数应被压在上限 ${MAX_SHARDS}`);
});

test("装箱：任何有效输入都不会产出空分片", () => {
  const combos = [
    [86, 0, 0],
    [0, 0, 86],
    [86, 0, 0, 0, 0],
    [86, 1, 0, 0, 0, 0],
    [0, 0, 0],
    [86],
    [0],
    [100, 10],
    [1, 1, 1],
    [200, 0],
    [86, 74, 72, 0, 0, 0, 0],
    [80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80, 80],
  ];
  for (const weights of combos) {
    const shards = packShards(items(weights), { target: 75, maxShards: MAX_SHARDS });
    assert.ok(shards.length >= 1, `权重 ${JSON.stringify(weights)} 至少要有一个分片`);
    shards.forEach((shard, index) => {
      assert.ok(
        shard.files.split(" ").filter(Boolean).length > 0,
        `权重 ${JSON.stringify(weights)} 产出了空分片 ${shard.name}`,
      );
      assert.equal(shard.name, `shard-${index + 1}`, "分片序号必须连续");
    });
    assert.deepEqual(
      shards.flatMap((shard) => shard.files.split(" ")).sort(),
      items(weights).map((item) => item.name).sort(),
      `权重 ${JSON.stringify(weights)} 的分片必须正好覆盖全部文件`,
    );
  }
});

test("装箱：分片名与 files 字段格式固定", () => {
  const shards = packShards(items([10, 10]), { target: 75, maxShards: 14 });
  assert.deepEqual(shards.map((shard) => shard.name), ["shard-1"]);
  assert.equal(shards[0].files, "f00.test.mjs f01.test.mjs");
});

test("默认权重：15 + 8 × 用例数", () => {
  const source = ['test("a", () => {});', 'test("b", () => {});', 'test("c", () => {});'].join("\n");
  assert.equal(estimateWeight(source), 15 + 8 * 3);
  assert.equal(estimateWeight("// 一个用例都没有\n"), 15);
});

test("默认权重：整份文件被 test.skip 的按 0 计", () => {
  const source = ['test.skip("a", () => {});', 'test.skip("b", () => {});'].join("\n");
  assert.equal(estimateWeight(source), 0);
});

test("默认权重：test.skip 与 test 混用时按仍然生效的用例算", () => {
  const source = ['test("a", () => {});', 'test.skip("b", () => {});'].join("\n");
  assert.equal(estimateWeight(source), 15 + 8);
});

test("权重来源：timings 里有记录就用记录值，没有才用默认估算", () => {
  withTempDir(
    {
      "known.test.mjs": 'test("a", () => {});',
      "unknown.test.mjs": ['test("a", () => {});', 'test("b", () => {});'].join("\n"),
    },
    (dir) => {
      const built = buildItems(dir, { "known.test.mjs": 3 });
      assert.deepEqual(
        built.map((item) => [item.name, item.weight, item.source]),
        [
          ["known.test.mjs", 3, "timings"],
          ["unknown.test.mjs", 15 + 8 * 2, "default"],
        ],
      );
    },
  );
});

test("权重：整份 test.skip 的文件即使 timings 里有旧记录也记 0", () => {
  withTempDir(
    {
      "skipped.test.mjs": ['test.skip("a", () => {});', 'test.skip("b", () => {});'].join("\n"),
      "mixed.test.mjs": ['test("a", () => {});', 'test.skip("b", () => {});'].join("\n"),
      "plain.test.mjs": 'test("a", () => {});',
    },
    (dir) => {
      const built = buildItems(dir, { "skipped.test.mjs": 55, "mixed.test.mjs": 33 });
      assert.deepEqual(
        built.map((item) => [item.name, item.weight, item.source]),
        [
          ["mixed.test.mjs", 33, "timings"],
          ["plain.test.mjs", 15 + 8, "default"],
          ["skipped.test.mjs", 0, "skipped"],
        ],
      );
    },
  );
});

test("文件名校验：只放行 /^[A-Za-z0-9._-]+\\.test\\.mjs$/", () => {
  assert.equal(assertValidFileName("sidebar-row-drag.test.mjs"), "sidebar-row-drag.test.mjs");
  for (const bad of ["a b.test.mjs", "．test.mjs", "index.test.js", "支持/中文.test.mjs", "../evil.test.mjs"]) {
    assert.throws(() => assertValidFileName(bad), /非法测试文件名/, `${bad} 应被拒绝`);
  }
});

test("文件名校验：目录里混进非法文件名时直接报错", () => {
  withTempDir({ "ok.test.mjs": "", "bad name.test.mjs": "" }, (dir) => {
    assert.throws(() => collectTestFiles(dir), /非法测试文件名/);
  });
});

test("收集：只看第一层，忽略子目录里的测试文件", () => {
  withTempDir({ "a.test.mjs": "", "harness.mjs": "" }, (dir) => {
    mkdirSync(join(dir, "support"));
    writeFileSync(join(dir, "support", "nested.test.mjs"), "");
    assert.deepEqual(collectTestFiles(dir), ["a.test.mjs"]);
  });
});

test("端到端：真实仓库的分片结果满足任务数上限且覆盖全部文件", () => {
  const { items: built, shards } = buildShards();
  assert.ok(shards.length <= MAX_SHARDS, `分片数 ${shards.length} 超过上限`);
  assert.deepEqual(
    shards.flatMap((shard) => shard.files.split(" ")).sort(),
    built.map((item) => item.name).sort(),
  );
  // CI 任务还要付约 55 秒固定开销。
  const heaviest = Math.max(...shards.map((shard) => shard.weight));
  // Decimal measured weights are stored in binary floats (95.0 can sum to 95.00000000000001).
  // Allow only one floating-point rounding unit, not any additional real test budget.
  const machineRounding = Number.EPSILON * DEFAULT_TARGET_SECONDS;
  assert.ok(heaviest - DEFAULT_TARGET_SECONDS <= machineRounding, `最重分片 ${heaviest} 秒超过校准后的 ${DEFAULT_TARGET_SECONDS} 秒测试预算`);

  // 单文件分片的时间就是它自己的测试时间，多文件分片是加总
  for (const shard of shards) {
    const names = shard.files.split(" ");
    const expected = names.reduce((sum, name) => sum + built.find((item) => item.name === name).weight, 0);
    assert.equal(shard.weight, expected);
  }
});

test("probe 检测：含 `probe: true` 的文件会标记，所在分片标记 probe", () => {
  withTempDir(
    {
      "plain.test.mjs": 'test("a", () => {});',
      "store.test.mjs": 'setupBrowserFixture(() => {}, { probe: true });\ntest("b", () => {});',
    },
    (dir) => {
      const items = buildItems(dir, {});
      const store = items.find((item) => item.name === "store.test.mjs");
      const plain = items.find((item) => item.name === "plain.test.mjs");
      assert.equal(store.probe, true, "probe: true 的文件要被标记");
      assert.equal(plain.probe, false, "没有 probe: true 的文件不能被标记");

      const shards = packShards(items, { target: 75, maxShards: 14 });
      const probeShard = shards.find((shard) => shard.files.includes("store.test.mjs"));
      assert.equal(probeShard.probe, true, "含 probe 文件的分片要标记 probe");
    },
  );
});
