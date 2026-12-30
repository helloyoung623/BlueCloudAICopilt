// 演示合成文件的统一名单：文件名、条目 id、来源场景。
// 生成器与内容一致性单测共用，避免两处名单漂移；顺序与既有 Mock 数据完全一致。
import { EXAMPLE_FILE_NAMES, EXTRA_ARTIFACT_SEEDS, EXTRA_SOURCE_SEEDS } from "../src/app/components/project-demo-seeds.ts";
import { exampleFileSeeds } from "../src/app/components/library-example-seeds.ts";

export const demoLibraryEntries = exampleFileSeeds.map(([name, source]) => ({ name, source }));

const EXAMPLE_FILES_COUNT = EXAMPLE_FILE_NAMES.length;

export const projectDemoEntries = [
  { id: "source-folder-child-0", name: "星河项目方案.docx", source: "文件夹名称" },
  { id: "source-folder-child-1", name: "季度经营数据.xlsx", source: "文件夹名称" },
  ...EXAMPLE_FILE_NAMES.map((name, index) => ({ id: `source-${index}`, name, source: "来源样例" })),
  ...EXAMPLE_FILE_NAMES.map((name, index) => ({ id: `artifact-${index}`, name, source: "产物样例" })),
  ...EXTRA_SOURCE_SEEDS.map(([name], index) => ({ id: `source-${EXAMPLE_FILES_COUNT + index}`, name, source: "来源样例" })),
  ...EXTRA_ARTIFACT_SEEDS.map(([name], index) => ({ id: `artifact-${EXAMPLE_FILES_COUNT + index}`, name, source: "产物样例" })),
  { id: "demo-artifact-weekly-review", name: "本周经营复盘.xlsx", source: "每周经营复盘" },
];
