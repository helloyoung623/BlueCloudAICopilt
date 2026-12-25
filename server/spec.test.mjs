// PageSpec 校验与转换的单元测试（纯逻辑，不碰网络/浏览器）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { fallbackSpec, normalizeSpec, SPEC_MAX_NODES, specCatalogText } from "./spec.mjs";

const base = (nodes, extra = {}) => ({ title: "测试页", root: "root", nodes, ...extra });

const OK_SPEC = base([
  { id: "root", component: "Page", props: { density: "normal" }, slots: { children: ["sec1", "sec2"] } },
  { id: "sec1", component: "Section", props: { title: "主从区" }, slots: { children: ["sp1"] } },
  { id: "sp1", component: "Split", props: { ratio: "1:2" }, slots: { left: "t1", right: "t2" } },
  { id: "sec2", component: "Section", props: { title: "网格区" }, slots: { children: ["g1"] } },
  { id: "g1", component: "GridRow", props: { cols: 2 }, slots: { children: ["t3", "t4"] } },
  { id: "t1", component: "TableBlock", props: { columns: ["字段", "值"], rows: [["a", "1"]] } },
  { id: "t2", component: "ListBlock", props: { entries: [{ title: "条目" }] } },
  { id: "t3", component: "TableBlock", span: 2, props: { columns: ["列"], rows: [["x"]] } },
  { id: "t4", component: "ListBlock", props: { entries: [{ title: "y" }] } },
]);

test("合法 spec：任意嵌套通过，深度与顺序按根展开", () => {
  const result = normalizeSpec(OK_SPEC);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.equal(result.spec.nodes[0].id, "root", "根节点排在最前");
  assert.equal(result.spec.depth, 4, "Page > Section > Split > TableBlock");
  assert.equal(result.spec.nodes.length, 9);
  assert.equal(result.spec.nodes.find(node => node.id === "t3").span, 2);
});

test("未登记的组件直接判错（否则 createSurface 会被整页拒掉）", () => {
  const bad = base([
    { id: "root", component: "Page", slots: { children: ["x"] } },
    { id: "x", component: "KanbanBoard" },
  ]);
  const result = normalizeSpec(bad);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /未登记的组件/);
});

test("节点上出现未声明的 prop 判错（这是整页空白最常见的原因）", () => {
  const bad = base([
    { id: "root", component: "Page", slots: { children: ["t1"] } },
    { id: "t1", component: "TableBlock", props: { columns: ["a"], rows: [["1"]], span: 2 } },
  ]);
  const result = normalizeSpec(bad);
  assert.equal(result.ok, false);
  assert.match(result.errors.join(" "), /未声明的 prop「span」/);
});

test("槽位不存在、single 槽给数组、id 引用断了都判错", () => {
  const wrongSlot = normalizeSpec(base([
    { id: "root", component: "Page", slots: { body: ["t1"] } },
    { id: "t1", component: "ListBlock", props: { entries: [{ title: "a" }] } },
  ]));
  assert.equal(wrongSlot.ok, false);
  assert.match(wrongSlot.errors.join(" "), /没有槽「body」/);

  const wrongArity = normalizeSpec(base([
    { id: "root", component: "Page", slots: { children: ["sp1"] } },
    { id: "sp1", component: "Split", slots: { left: ["t1"] } },
    { id: "t1", component: "ListBlock", props: { entries: [{ title: "a" }] } },
  ]));
  assert.equal(wrongArity.ok, false);
  assert.match(wrongArity.errors.join(" "), /需要单个节点 id/);

  const dangling = normalizeSpec(base([
    { id: "root", component: "Page", slots: { children: ["nope"] } },
  ]));
  assert.equal(dangling.ok, false);
  assert.match(dangling.errors.join(" "), /引用了不存在的节点/);
});

test("必填 props 缺失、id 重复、环、超上限都判错", () => {
  const missing = normalizeSpec(base([
    { id: "root", component: "Page", slots: { children: ["t1"] } },
    { id: "t1", component: "TableBlock", props: { columns: ["a"] } },
  ]));
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join(" "), /缺少必填 prop「rows」/);

  const dup = normalizeSpec(base([
    { id: "root", component: "Page", slots: { children: ["a"] } },
    { id: "a", component: "Section" },
    { id: "a", component: "Section" },
  ]));
  assert.equal(dup.ok, false);
  assert.match(dup.errors.join(" "), /id 重复/);

  const cycle = normalizeSpec(base([
    { id: "root", component: "Page", slots: { children: ["a"] } },
    { id: "a", component: "Section", slots: { children: ["root"] } },
  ]));
  assert.equal(cycle.ok, false);
  assert.match(cycle.errors.join(" "), /有环/);

  const deep = base([{ id: "root", component: "Page", slots: { children: ["s1"] } }]);
  for (let i = 1; i <= 8; i++) {
    deep.nodes.push({ id: `s${i}`, component: "Section", slots: i < 8 ? { children: [`s${i + 1}`] } : {} });
  }
  const tooDeep = normalizeSpec(deep);
  assert.equal(tooDeep.ok, false);
  assert.match(tooDeep.errors.join(" "), /嵌套超过/);

  const many = base([{ id: "root", component: "Page", slots: { children: [] } }]);
  for (let i = 0; i < SPEC_MAX_NODES; i++) many.nodes.push({ id: `t${i}`, component: "Section" });
  const tooMany = normalizeSpec(many);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.errors.join(" "), /超过上限/);
});

test("不可达节点只记 warning 并丢弃，不算失败", () => {
  const spec = base([
    { id: "root", component: "Page", slots: { children: ["a"] } },
    { id: "a", component: "Section" },
    { id: "orphan", component: "Section", props: { title: "没人引用我" } },
  ]);
  const result = normalizeSpec(spec);
  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.spec.nodes.some(node => node.id === "orphan"), false);
});

test("内联嵌套的 slots 会摊平，而不是直接判错", () => {
  const nested = base([
    {
      id: "root",
      component: "Page",
      slots: {
        children: [
          {
            id: "sec1",
            component: "Section",
            slots: { children: [{ id: "t1", component: "ListBlock", props: { entries: [{ title: "a" }] } }] },
          },
        ],
      },
    },
  ]);
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.equal(result.spec.nodes.length, 3, "内联对象要变成独立节点");
  assert.deepEqual(result.spec.nodes.find(node => node.id === "root").slots.children, ["sec1"]);
  assert.deepEqual(result.spec.nodes.find(node => node.id === "sec1").slots.children, ["t1"]);
});

test("根节点没有子节点判错：那不是「不够复杂」，是空白页", () => {
  const empty = normalizeSpec(base([{ id: "root", component: "Page", props: { title: "空页" } }]));
  assert.equal(empty.ok, false);
  assert.match(empty.errors.join(" "), /没有任何子节点/);
});

test("嵌套 tree 会被转成 nodes/slots（模型更好写这种）", () => {
  const treeSpec = {
    title: "审批处理",
    intent: "主管先看队列，再点开一单看详情",
    tree: {
      component: "Page",
      children: [
        {
          component: "Section",
          props: { title: "待我审批" },
          children: [
            {
              component: "Split",
              props: { ratio: "1:2" },
              left: { component: "ListBlock", props: { entries: [{ title: "报销单 A" }] } },
              right: { component: "TableBlock", props: { columns: ["字段"], rows: [["申请人"]] } },
            },
          ],
        },
      ],
    },
  };
  const result = normalizeSpec(treeSpec);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.equal(result.spec.root, "root");
  const split = result.spec.nodes.find(node => node.component === "Split");
  assert.ok(split.slots.left && split.slots.right, "left/right 要变成两个单槽");
  assert.equal(result.spec.depth, 4, "Page > Section > Split > TableBlock");
});

test("失败兜底页本身必须是合法 spec", () => {
  const fallback = fallbackSpec("模型没有给出 nodes");
  const result = normalizeSpec(fallback);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.equal(result.spec.nodes.some(node => node.component === "FieldsBlock"), true);
});

test("组件清单文本来自同一张表（提示词不会和校验打架）", () => {
  const text = specCatalogText();
  for (const name of ["Page", "Section", "GridRow", "Split", "TableBlock", "ListBlock", "FieldsBlock"]) {
    assert.ok(text.includes(`- ${name}`), `清单应包含 ${name}`);
  }
});

test("Split 把两栏写成 children:[左, 右] 时映射成 left/right，不为此判错", () => {
  // 实测模型十有八九这么写（Split 在它眼里就是「两栏的 children」）。
  // 这不是结构错，映射即可；否则每个任务都要白跑一次「修复」。
  const nested = {
    title: "审批处理",
    intent: "左队列右详情",
    tree: {
      component: "Page",
      children: [{
        component: "Split",
        props: { ratio: "1:2" },
        children: [
          { component: "Section", props: { title: "待办" }, children: [{ component: "ListBlock", props: { entries: [{ title: "报销单" }] } }] },
          { component: "Section", props: { title: "详情" }, children: [{ component: "FieldsBlock", props: { items: ["申请人"] } }] },
        ],
      }],
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  const split = result.spec.nodes.find(node => node.component === "Split");
  assert.ok(split.slots.left && split.slots.right, "children 的两项要变成 left/right");
  assert.equal(split.slots.children, undefined, "Split 不该有 children 槽");
});

test("Split 写了三栏时前两栏生效，第三栏按不可达节点丢弃并给 warning", () => {
  const nested = {
    title: "三栏",
    tree: {
      component: "Page",
      children: [{
        component: "Split",
        children: [
          { component: "Section", props: { title: "左" }, children: [{ component: "FieldsBlock", props: { items: ["a"] } }] },
          { component: "Section", props: { title: "右" }, children: [{ component: "FieldsBlock", props: { items: ["b"] } }] },
          { component: "Section", props: { title: "多出来的" }, children: [{ component: "FieldsBlock", props: { items: ["c"] } }] },
        ],
      }],
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.match(result.warnings.join(" "), /不可达/);
});

test("内容块的「差一点」参数就地归一，不让整页渲染失败", () => {
  // 实测模型会写：中文状态、{name,value} 的字段、行列对不齐的表格、gap:"medium"
  const nested = {
    title: "归一大考",
    tree: {
      component: "Page",
      children: [{
        component: "Section",
        props: { title: "详情" },
        children: [
          { component: "ListBlock", props: { entries: [{ id: 1, title: "报销单", status: "待审批" }, { title: "采购单", status: "风险" }] } },
          { component: "FieldsBlock", props: { items: [{ name: "申请部门", value: "财务部" }, "负责人"] } },
          { component: "TableBlock", props: { columns: ["项目", "状态"], rows: [["A"], ["B", "进行中", "多余"]] } },
          { component: "ProgressBlock", props: { bars: [{ label: "完成度", value: 130 }] } },
        ],
      }],
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  const byComponent = name => result.spec.nodes.find(node => node.component === name).props;
  assert.deepEqual(byComponent("ListBlock").entries, [
    { title: "报销单", status: "todo" },
    { title: "采购单", status: "risk" },
  ], "中文状态映射成前端枚举，多余 id 丢掉");
  assert.deepEqual(byComponent("FieldsBlock").items, ["申请部门 · 财务部", "负责人"]);
  assert.deepEqual(byComponent("TableBlock").rows, [["A", ""], ["B", "进行中"]], "行按表头补齐/截断");
  assert.deepEqual(byComponent("ProgressBlock").bars, [{ label: "完成度", value: 100 }], "数值夹在 0~100");
});

test("tree 用 slots:{children/left/right} 写也能认（A2UI 写法）", () => {
  const nested = {
    title: "A2UI 味",
    tree: {
      component: "Page",
      slots: {
        children: [{
          component: "Split",
          slots: {
            left: { component: "Section", props: { title: "左" }, slots: { children: [{ component: "FieldsBlock", props: { items: ["a"] } }] } },
            right: { component: "Section", props: { title: "右" }, slots: { children: [{ component: "FieldsBlock", props: { items: ["b"] } }] } },
          },
        }],
      },
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  const split = result.spec.nodes.find(node => node.component === "Split");
  assert.ok(split.slots.left && split.slots.right);
});

test("gap 写成 \"medium\" 时丢掉、用默认值，不当成结构错误", () => {
  const nested = {
    title: "间距",
    tree: {
      component: "Page",
      children: [{
        component: "GridRow",
        props: { cols: 2, gap: "medium", spans: [2, 1] },
        children: [
          { component: "Section", props: { title: "通栏" }, children: [{ component: "FieldsBlock", props: { items: ["a"] } }] },
          { component: "Section", props: { title: "半栏" }, children: [{ component: "FieldsBlock", props: { items: ["b"] } }] },
        ],
      }],
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  const grid = result.spec.nodes.find(node => node.component === "GridRow");
  assert.equal(grid.props.gap, undefined, "看不懂的间距丢掉，前端用默认值");
  assert.equal(grid.props.cols, 2);
});

test("tree 写成数组（tree:[{component:Page,…}]）也能拆出来", () => {
  const page = {
    title: "数组根",
    tree: [{ component: "Page", children: [{ component: "Section", props: { title: "a" }, children: [{ component: "FieldsBlock", props: { items: ["x"] } }] }] }],
  };
  const result = normalizeSpec(page);
  assert.equal(result.ok, true, result.errors.join("；"));
  assert.equal(result.spec.nodes[0].component, "Page");

  // 数组里没有 Page：当成多个内容块，外面补一层 Page
  const loose = {
    title: "散块",
    tree: [{ component: "Section", props: { title: "a" }, children: [{ component: "FieldsBlock", props: { items: ["x"] } }] }],
  };
  const wrapped = normalizeSpec(loose);
  assert.equal(wrapped.ok, true, wrapped.errors.join("；"));
  assert.equal(wrapped.spec.nodes[0].component, "Page");
});

test("表格用「列定义 + 按字段取值」写也能画出来", () => {
  const nested = {
    title: "列定义",
    tree: {
      component: "Page",
      children: [{
        component: "Section",
        props: { title: "业绩" },
        children: [{
          component: "TableBlock",
          props: {
            columns: [{ label: "区域", field: "region" }, { label: "业绩", field: "performance" }],
            rows: [{ region: "上海", performance: "100万" }, { region: "江苏", performance: "80万" }],
          },
        }],
      }],
    },
  };
  const result = normalizeSpec(nested);
  assert.equal(result.ok, true, result.errors.join("；"));
  const table = result.spec.nodes.find(node => node.component === "TableBlock").props;
  assert.deepEqual(table.columns, ["区域", "业绩"]);
  assert.deepEqual(table.rows, [["上海", "100万"], ["江苏", "80万"]]);
});

test("工作台图表校验类型、标签、周数据长度和目标范围", () => {
  const chart = (kind, values, labels = ["一", "二"]) => normalizeSpec({
    title: "交付看板",
    tree: { component: "Page", children: [
      { component: "ChartBlock", props: { title: "交付情况", labels, kind, values } },
    ] },
  });
  for (const kind of ["donut", "rings", "trend", "area", "line", "bars", "funnel"]) {
    const result = chart(kind, [80, 62]);
    assert.ok(result.ok);
    assert.equal(result.spec.nodes[1].props.sample, true);
  }
  assert.ok(chart("heatmap", Array(14).fill(1)).ok);
  assert.equal(chart("heatmap", [1, 2]).ok, false);
  assert.equal(chart("trend", [10]).ok, false);
  assert.equal(chart("unknown", [10, 20]).ok, false);
  assert.equal(chart("radar", [30, 60]).ok, false);

  // 自动修复：负数归零、rings 超 100 截断、funnel 按值降序连同标签对齐、字符串数值与长度差归一
  const neg = chart("donut", [5, -1]);
  assert.equal(neg.ok, true);
  assert.deepEqual(neg.spec.nodes[1].props.values, [5, 0]);

  const over = chart("rings", [110, 20]);
  assert.equal(over.ok, true);
  assert.deepEqual(over.spec.nodes[1].props.values, [100, 20]);

  const funnel = chart("funnel", [10, 20]);
  assert.equal(funnel.ok, true);
  assert.deepEqual(funnel.spec.nodes[1].props.labels, ["二", "一"]);
  assert.deepEqual(funnel.spec.nodes[1].props.values, [20, 10]);

  const strAligned = chart("bars", ["85%", "1,200", "30"], ["Amazon", "Shopee"]);
  assert.equal(strAligned.ok, true);
  assert.deepEqual(strAligned.spec.nodes[1].props.labels, ["Amazon", "Shopee"]);
  assert.deepEqual(strAligned.spec.nodes[1].props.values, [85, 1200]);
});

test("布局体检：Split 内含多图表/GridRow 自动改为纵向堆叠，大图表列数收敛", () => {
  const cramped = normalizeSpec({
    title: "项目管理台",
    tree: {
      component: "Page",
      children: [{
        component: "Split",
        props: { ratio: "1:2" },
        left: {
          component: "GridRow",
          props: { cols: 3 },
          children: [
            { component: "ChartBlock", props: { title: "项目进度", kind: "area", labels: ["1月", "2月"], values: [60, 80] } },
            { component: "ChartBlock", props: { title: "完成率", kind: "bars", labels: ["1月", "2月"], values: [50, 90] } },
            { component: "ChartBlock", props: { title: "风险评估", kind: "radar", labels: ["进度", "成本", "质量"], values: [70, 80, 60] } },
          ],
        },
        right: {
          component: "Section",
          props: { title: "项目详情" },
          children: [{ component: "TableBlock", props: { columns: ["任务", "状态"], rows: [["需求", "进行中"]] } }],
        },
      }],
    },
  });
  assert.equal(cramped.ok, true, cramped.errors.join("；"));
  const top = cramped.spec.nodes.find(node => node.id === "n1");
  assert.equal(top.component, "GridRow", "拥挤的 Split 应改为纵向 GridRow");
  assert.equal(top.props.cols, 1);
  const innerGrid = cramped.spec.nodes.find(node => node.id === "n2");
  assert.equal(innerGrid.props.cols, 2, "含 radar 大图表的 3 列网格应收敛为 2 列");
});
