import { createCloudNavigationHandler } from "../../server/cloud-navigation.mjs";
import { createCloudWorkbenchesHandler } from "../../server/cloud-workbenches.mjs";
import { createCloudProjectsHandler } from "../../server/cloud-projects.mjs";
import { createCloudProjectFilesHandler } from "../../server/cloud-project-files.mjs";
// 浏览器回归公共设施：本地 Chrome + puppeteer-core + 本地可控 SSE mock 服务。
//
// 为什么不用 page.setRequestInterception + req.respond(ReadableStream)：
// Puppeteer 的 respond() 只接受 string/Buffer，塞 ReadableStream 属于非法参数，
// 「先发一半再挂住」的 hold 语义根本不会生效。这里改成真正的本地 HTTP 服务：
// /api/chat 由 res.write 分批下发 SSE，测试拿到 session 句柄后可以显式追加 chunk、
// 收尾或取消，全程不出网、不访问真实模型。
import { createServer } from "node:http";
import { createCloudAutomationHandler } from "../../server/cloud-automation.mjs";
import { createAgentJobsHandler } from "../../server/agent-jobs.mjs";
import { createCloudGeneratedReportsHandler } from "../../server/cloud-generated-reports.mjs";
import { createCloudMemoryHandler } from '../../server/cloud-memory.mjs';
import { createCloudConversationsHandler } from "../../server/cloud-conversations.mjs";
import { issueModelToken } from "../../server/model-access.mjs";
const CLOUD_TEST_SECRET = "test-only-cloud-history-signing-secret";
export const cloudTestToken = (userId) => issueModelToken({ secret: CLOUD_TEST_SECRET, userId });
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { DEFAULT_CONFIG, buildStamp, ensureBuild } from "./support/build-cache.mjs";

export const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
export const CHAT_TEXTAREA = 'textarea[placeholder="描述任务"]';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

const sseFrame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function resolveChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error("找不到 Chrome：请设置 CHROME_PATH 指向本机 Chrome 可执行文件");
  return found;
}

/**
 * 回归浏览器的启动参数：显式声明「桌面鼠标设备」能力。
 *
 * 无头 Chrome 在某些环境（CI 容器）里会把 (hover: hover) 报成 false。Tailwind 产出的
 * hover / group-hover 规则被包在 @media (hover:hover) 里，这时鼠标事件照常派发、
 * :hover 也命中了那一行，但规则不生效 —— 表现为「行内操作项 hover 后永不显形」，
 * 排查起来非常像产品 bug，实际上是运行环境没有 hover 能力（CI 上真踩过这一条）。
 * 这是桌面 Web 应用，回归按桌面指针设备跑，所以把 hover + fine pointer 固定住。
 */
export const BROWSER_ARGS = [
  "--no-sandbox",
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
];

// ---------------------------------------------------------------------------
// 可控 SSE mock：每个页面一份，互不影响；所有异常都进 errors，由 withPage 断言为空。
// ---------------------------------------------------------------------------
function createMockApi() {
  const mock = {
    mode: "normal",
    holdOptions: {},
    calls: [],
    resumeCalls: [],
    nextResumeResponse: null,
    // 刷新恢复用的只读核验 mock：默认返回 pending，可由用例替换，且绝不触发恢复/工具。
    statusCalls: [],
    nextApprovalStatus: null,
    approvalStatus: null,
    // 按 approvalId 指定稳定的核验响应（连续刷新/同页多个待核验审批时不会互相抢占）。
    statusByApproval: new Map(),
    holdStatus: false,
    heldStatusResponse: null,
    sessions: [],
    errors: [],
    // 密码验证接口的响应延迟（毫秒）：回归「验证中途取消」时用它把请求吊在途。
    modelDelayMs: 0,
    // 记录 /api/model 收到的明文密码，供回归「密码支持字母输入」断言。
    modelPasswords: [],
    // 演示凭证接口的响应延迟（毫秒）：回归「发送途中切走任务」时用它把请求吊在途。
    demoModelDelayMs: 0,
    // 演示凭证接口直接失败：回归「发送失败时草稿要留着」时用它模拟拿不到凭证。
    demoModelFail: false,
  };
  const cloudRows = new Map();
  mock.cloudRows = cloudRows;
  mock.handleCloudConversations = createCloudConversationsHandler({
    secret: CLOUD_TEST_SECRET,
    store: {
      async read(owner, after) {
        if (mock.cloudFailRead) throw new Error("test cloud read failure");
        const row = cloudRows.get(owner) ?? { revision: 0, conversations: [] };
        return { revision: row.revision, conversations: row.conversations.filter(c => c.id > after), next: null };
      },
      async write(owner, { revision, upserts, deletes }) {
        if (mock.cloudFailWrite) throw new Error("test cloud write failure");
        const row = cloudRows.get(owner) ?? { revision: 0, conversations: [] };
        if (row.revision !== revision) return null;
        const rows = new Map(row.conversations.map(c => [c.id, c]));
        deletes.forEach(id => rows.delete(id));
        upserts.forEach(c => rows.set(c.id, c));
        const next = { revision: revision + 1, conversations: [...rows.values()] };
        cloudRows.set(owner, next);
        return next.revision;
      },
    }
  });
  const memoryRows = new Map();
  mock.memoryRows = memoryRows;
  mock.handleCloudMemory = createCloudMemoryHandler({ enabled:true, secret:CLOUD_TEST_SECRET, store:{
    async read(owner) { if(mock.memoryFailRead)throw Error('test memory read');return memoryRows.get(owner)??null; },
    async write(owner,revision,state) { if(mock.memoryFailWrite)throw Error('test memory write');if((memoryRows.get(owner)?.revision??0)!==revision)return false;memoryRows.set(owner,structuredClone(state));return true; }
  }});
  const automationRows = new Map();
  mock.automationRows = automationRows;
  mock.handleCloudAutomation = createCloudAutomationHandler({
    secret: CLOUD_TEST_SECRET,
    store: {
      async read(owner, after) {
        if (mock.automationReadDelay) await sleep(mock.automationReadDelay);
        if (mock.automationFailRead) throw new Error("test automation read failure");
        const row = automationRows.get(owner) ?? { revision: 0, tasks: [] };
        return { revision: row.revision, tasks: row.tasks.filter(c => c.id > after), next: null };
      },
      async write(owner, { revision, upserts, deletes }) {
        if (mock.automationFailWrite) throw new Error("test automation write failure");
        const row = automationRows.get(owner) ?? { revision: 0, tasks: [] };
        if (row.revision !== revision) return null;
        const rows = new Map(row.tasks.map(c => [c.id, c]));
        deletes.forEach(id => rows.delete(id));
        upserts.forEach(c => rows.set(c.id, c));
        const next = { revision: revision + 1, tasks: [...rows.values()] };
        automationRows.set(owner, next);
        return next.revision;
      },
    }
  });
  mock.reportJobs = new Map();
  mock.handleReportJobs = (req,res) => createAgentJobsHandler({
    secret: CLOUD_TEST_SECRET,
    productEnabled: mock.reportJobsEnabled === true,
    store: {
      async listProduct(owner,conversationId) {
        if(mock.reportJobsReadDelay) await new Promise(resolve=>setTimeout(resolve,mock.reportJobsReadDelay));
        return [...mock.reportJobs.values()].filter(job=>job.owner===owner&&job.conversationId===conversationId).map(job=>({
          id:job.id,request_key:job.requestKey,state:job.state,title:job.title,formats:job.formats,notified:job.notified,
          completed_formats:job.formats.slice(0,job.fileIds.length),
          ...(job.researchProgress?{research_progress:job.researchProgress}:{}),
          files:job.fileIds.flatMap(id=>{
            const file=mock.cloudReports.get(owner+"/"+id);
            return file&&!file.deleted_at ? [{file_id:id,name:file.name,format:file.format,size_bytes:file.bytes.length}] : [];
          }),
        })).filter(job=>job.state!=="succeeded"||job.files.length);
      },
      async get(owner,id) {
        const job=mock.reportJobs.get(id);
        return job?.owner===owner?{id,state:job.state}:undefined;
      },
      async cancel(owner,id) {
        const job=mock.reportJobs.get(id);
        if(job?.owner!==owner||!['queued','running'].includes(job.state))return;
        job.state='cancelled';return {id,state:job.state};
      },
      async retry(owner,id) {
        const job=mock.reportJobs.get(id);
        if(job?.owner!==owner||job.state!=="failed")return;
        job.state="queued";job.notified=true;return {id,state:job.state};
      },
    },
    async notify(owner,job) {
      const row=mock.reportJobs.get(job.id);
      if(row?.owner!==owner)throw Error("wrong owner");
      row.notified=true;return "accepted";
    },
  })(req,res);
  mock.cloudReports = new Map();
  mock.handleCloudGeneratedReports = createCloudGeneratedReportsHandler({
    secret: CLOUD_TEST_SECRET, store: {
      async put(owner,file) {
        if (mock.cloudReportFail) throw Error("mock upload failed");
        const key = owner + "/" + file.id;
        if (mock.cloudReports.has(key)) return !mock.cloudReports.get(key).deleted_at && mock.cloudReports.get(key).digest === file.digest;
        mock.cloudReports.set(key,file); return true;
      },
      async get(owner,id) { if(mock.cloudReportReadDelay) await sleep(mock.cloudReportReadDelay); if(mock.cloudReportReadFail) throw Error("mock download failed"); const row=mock.cloudReports.get(owner + "/" + id);return row?.deleted_at?null:row; },
      async rename(owner,id,name) {
        if(mock.cloudReportRenameFail) throw Error("mock rename failed");
        const row=mock.cloudReports.get(owner+"/"+id);
        if(!row||row.deleted_at)return {status:404};
        if(!name.endsWith("."+row.format))return {status:400};
        row.name=name;return {status:200,name};
      },
      async remove(owner,id){const row=mock.cloudReports.get(owner+"/"+id);if(!row)return false;row.deleted_at=new Date().toISOString();return true;},
      async list(owner) {
        return { files:[...mock.cloudReports.entries()].filter(([k])=>k.startsWith(owner+"/")).map(([,f])=>({
          file_id:f.id, conversation_id:f.conversationId,name:f.name,format:f.format,size_bytes:f.bytes.length,created_at:new Date().toISOString(),deleted_at:f.deleted_at??null,report_request_key:f.reportRequestKey??null,
        })), next:null };
      },
    },
  });
  mock.cloudWorkbenches=new Map();
  mock.navigationRows=new Map();
  mock.handleCloudNavigation=createCloudNavigationHandler({secret:CLOUD_TEST_SECRET,store:{
    async read(owner){if(mock.navigationFailRead)throw Error("mock navigation read failure");return mock.navigationRows.get(owner)??null},
    async titles(owner,ids){return new Map(ids.flatMap(id=>{const row=mock.cloudWorkbenches.get(owner+"/"+id);return row&&!row.deleted?[[id,row.payload.title]]:[]}))},
    async write(owner,revision,payload){const old=mock.navigationRows.get(owner);if((old?.revision??null)!==revision)return null;const n=revision===null?0:revision+1;mock.navigationRows.set(owner,{revision:n,payload:structuredClone(payload)});return n}
  }});
  mock.handleCloudWorkbenches=createCloudWorkbenchesHandler({secret:CLOUD_TEST_SECRET,store:{
    async get(owner,id){return mock.cloudWorkbenches.get(owner+"/"+id)},
    async list(owner,after){return {rows:[...mock.cloudWorkbenches.entries()].filter(([key,row])=>key.startsWith(owner+"/")&&(!after||row.artifact_id>after)).map(([,row])=>row),next:null}},
    async put(owner,artifact,revision){const key=owner+"/"+artifact.id,old=mock.cloudWorkbenches.get(key);if(old?.deleted||(old?old.revision!==revision:revision!==null))return null;const rev=old?revision+1:0;mock.cloudWorkbenches.set(key,{artifact_id:artifact.id,revision:rev,payload:artifact,deleted:false});return rev},
    async remove(owner,id){const row=mock.cloudWorkbenches.get(owner+"/"+id);if(!row)return false;row.deleted=true;row.payload=null;return true}
  }});
  mock.cloudProjects=new Map();
  mock.cloudProjectFiles=new Map();
  mock.handleCloudProjects=createCloudProjectsHandler({secret:CLOUD_TEST_SECRET,store:{
    async read(owner,after){ if(mock.cloudProjectsReadDelay) await sleep(mock.cloudProjectsReadDelay); if(mock.cloudProjectsFailRead) throw Error("mock project read failure"); const row=mock.cloudProjects.get(owner)??{revision:0,projects:[]}; return {revision:row.revision,projects:row.projects.filter(p=>p.id>after),next:null}; },
    async write(owner,{revision,upserts,deletes}){
      if(mock.cloudProjectFailWrite) throw Error("mock project failure");
      const row=mock.cloudProjects.get(owner)??{revision:0,projects:[]};
      if(row.revision!==revision)return null;
      const projects=new Map(row.projects.map(p=>[p.id,p]));
      for(const p of upserts)for(const f of [...(p.files?.sources??[]),...(p.files?.artifacts??[])]) if(f.kind==="cloud" && mock.cloudProjectFiles.get(owner+"/"+f.id)?.projectId!==p.id)throw Error("missing project file");
      deletes.forEach(id=>projects.delete(id));upserts.forEach(p=>projects.set(p.id,p));
      mock.cloudProjects.set(owner,{revision:revision+1,projects:[...projects.values()]});return revision+1;
    }
  }});
  mock.handleCloudProjectFiles=createCloudProjectFilesHandler({secret:CLOUD_TEST_SECRET,store:{
    async put(owner,file){
      if(mock.cloudProjectFileFail)throw Error("mock project file failure");
      if(!mock.cloudProjects.get(owner)?.projects.some(p=>p.id===file.projectId))return false;
      const key=owner+"/"+file.id;
      if(mock.cloudProjectFiles.has(key))return mock.cloudProjectFiles.get(key).digest===file.digest;
      mock.cloudProjectFiles.set(key,file);return true;
    },
    async get(owner,id){
      const f=mock.cloudProjectFiles.get(owner+"/"+id);
      if(!f)return null;
      const p=mock.cloudProjects.get(owner)?.projects.find(p=>p.id===f.projectId);
      return p && [...(p.files?.sources??[]),...(p.files?.artifacts??[])].some(f=>f.id===id && f.kind==="cloud") ? f:null;
    }
  }});
  const pendingWaiters = [];

  mock.recordError = (message) => {
    mock.errors.push(message);
  };

  // 下一个请求：先进入「执行过程」阶段并保持连接，正文由测试显式开始。
  // options.summary 会随 plan.summary 先下发，用户能看到一条真实的执行摘要。
  mock.hold = (options = {}) => {
    mock.mode = "hold";
    mock.holdOptions = options;
  };
  // 之后的请求：一次性流完（和真实服务端的短回答一致）。
  mock.normal = () => {
    mock.mode = "normal";
  };

  mock.waitForSession = (timeout = 10000) =>
    new Promise((done, fail) => {
      const open = mock.sessions.filter((session) => session.open);
      if (open.length) {
        done(open.at(-1));
        return;
      }
      const timer = setTimeout(() => {
        const index = pendingWaiters.indexOf(waiter);
        if (index !== -1) pendingWaiters.splice(index, 1);
        fail(new Error("等待 hold 会话超时：没有请求被挂住"));
      }, timeout);
      function waiter(session) {
        clearTimeout(timer);
        done(session);
      }
      pendingWaiters.push(waiter);
    });

  mock.handleChat = (req, res) => {
    if (req.method !== "POST") {
      mock.recordError(`/api/chat 收到非 POST 请求：${req.method}`);
      res.writeHead(405, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("error", (error) => mock.recordError(`读取 /api/chat 请求体失败：${error.message}`));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw || "{}");
      } catch (error) {
        mock.recordError(`/api/chat 请求体不是合法 JSON：${error.message}`);
        res.writeHead(400, { "Content-Type": "application/json" }).end("{}");
        return;
      }
      const userText = (body.messages ?? []).filter((m) => m.role === "user").at(-1)?.content ?? "";
      const call = {
        index: mock.calls.length + 1,
        userText,
        body,
        automationSeed: body.automationSeed ?? null,
        at: Date.now(),
      };
      mock.calls.push(call);

      const session = createSession({ res, call, mock });
      mock.sessions.push(session);
      if (mock.mode === "hold") {
        session.startHold(mock.holdOptions);
        pendingWaiters.splice(0).forEach((waiter) => waiter(session));
      } else {
        session.startNormal();
      }
    });
  };

  mock.respondToNextResume = ({ events = [], status = 200, error } = {}) => {
    mock.nextResumeResponse = { events, status, error };
  };
  mock.handleResume = (req, res) => {
    if (req.method !== "POST") {
      mock.recordError(`/api/chat-resume 收到非 POST 请求：${req.method}`);
      res.writeHead(405, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* 保留空 body 交由断言检查 */ }
      mock.resumeCalls.push({ body, at: Date.now() });
      const response = mock.nextResumeResponse ?? { events: [] };
      mock.nextResumeResponse = null;
      if (response.status && response.status !== 200) {
        res.writeHead(response.status, { "Content-Type": "application/json; charset=utf-8" })
          .end(JSON.stringify(response.error ?? { code: "MOCK_ERROR", outcome: "unknown", retryable: false }));
        return;
      }
      res.writeHead(200, SSE_HEADERS);
      for (const event of response.events ?? []) res.write(sseFrame(event.type, event.data ?? {}));
      res.end();
    });
  };

  // 只读核验响应控制：只影响 GET /api/approval-status，绝不写 /api/chat-resume。
  mock.respondToNextApprovalStatus = (result) => { mock.nextApprovalStatus = result };
  mock.setApprovalStatus = (result) => { mock.approvalStatus = result };
  // 为某一条审批固定核验响应（传 null 清除），多次刷新/多个审批同时核验时各拿各的结果。
  mock.setApprovalStatusFor = (approvalId, result) => {
    if (result == null) mock.statusByApproval.delete(approvalId);
    else mock.statusByApproval.set(approvalId, result);
  };
  // 用 500 + 无有效状态的 JSON 模拟"暂时无法确认"；不让浏览器自动重试 GET
  // （直接 destroy 连接会被 Chrome 透明重发，掩盖客户端的 verify_failed 分支）。
  mock.failNextApprovalStatus = () => { mock.nextApprovalStatus = { statusCode: 500, error: "暂时无法确认审批状态" } };
  mock.holdApprovalStatus = () => { mock.holdStatus = true };
  mock.releaseApprovalStatus = (result) => {
    mock.holdStatus = false;
    const held = mock.heldStatusResponse;
    mock.heldStatusResponse = null;
    if (!held) return false;
    try {
      held.res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
        .end(JSON.stringify(result ?? held.result));
      return true;
    } catch {
      return false;
    }
  };
  mock.handleApprovalStatus = (req, res) => {
    if (req.method !== "GET") {
      mock.recordError(`/api/approval-status 收到非 GET 请求：${req.method}`);
      res.writeHead(405, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    let url;
    try { url = new URL(req.url ?? "/", "http://127.0.0.1") } catch {
      res.writeHead(400, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    const call = {
      threadId: url.searchParams.get("threadId"),
      approvalId: url.searchParams.get("approvalId"),
      at: Date.now(),
    };
    mock.statusCalls.push(call);
    const configured = mock.nextApprovalStatus ?? mock.statusByApproval.get(call.approvalId) ?? mock.approvalStatus ?? {
      status: "pending",
      threadId: call.threadId,
      approvalId: call.approvalId,
    };
    mock.nextApprovalStatus = null;
    // 响应回显本次核验的审批 id（与真实 handler 一致）；显式给出的错误 id 保留原值用于校验用例。
    const result = { ...configured };
    if (result.status !== undefined && result.approvalId === undefined) result.approvalId = call.approvalId;
    if (result.status !== undefined && result.threadId === undefined) result.threadId = call.threadId;
    if (result.dropConnection) { res.destroy(); return }
    if (mock.holdStatus) { mock.heldStatusResponse = { res, result }; return }
    res.writeHead(result.statusCode ?? 200, { "Content-Type": "application/json; charset=utf-8" })
      .end(JSON.stringify(result));
  };

  return mock;
}

function createSession({ res, call, mock }) {
  const listeners = [];
  let resolveClosed;
  const closed = new Promise((done) => {
    resolveClosed = done;
  });

  const session = {
    index: call.index,
    userText: call.userText,
    body: call.body,
    sentText: "",
    answerStarted: false,
    answerEnded: false,
    clientClosed: false,
    finished: false,
    closed,
  };

  Object.defineProperty(session, "open", {
    get: () => !session.finished && !session.clientClosed,
  });

  const flush = (raw) => {
    if (!session.open) return false;
    res.write(raw);
    return true;
  };

  session.write = flush;

  session.delta = (text) => {
    if (!session.open) return false;
    // answer.start 之前的 delta 会被前端直接丢弃，写成这样一定是用例顺序错了。
    if (!session.answerStarted) throw new Error("正文还没开始：message.delta 会被前端忽略");
    session.sentText += text;
    res.write(sseFrame("message.delta", { text }));
    return true;
  };

  // 由测试显式把回答从「执行过程」推进到正文，并给出第一段正文。
  session.beginAnswer = (text) => {
    if (!session.open) return false;
    if (session.answerStarted) throw new Error("正文已经开始，不能重复 beginAnswer");
    session.answerStarted = true;
    res.write(sseFrame("answer.start", {}));
    return text ? session.delta(text) : true;
  };

  // 正常收尾：补齐 answer.end / run.end，正文取本连接累计下发的全部内容。
  session.finish = () => {
    if (!session.open) return false;
    res.write(sseFrame("answer.end", {}));
    res.write(
      sseFrame("run.end", {
        text: session.sentText,
        plainText: session.sentText,
        followUps: [],
      }),
    );
    session.finished = true;
    res.end();
    return true;
  };

  // 模拟「模型调 create_automation 并真的建出任务」：tool.call + tool.result（created:true）。
  // 此时还没发 answer.start：会话里还没有正文消息，卡片只在等待缓存里。
  // 覆盖「任务已建出、正文还没开始就停下」这个窗口。
  session.createAutomationTask = (options = {}) => {
    if (!session.open) return false;
    const title = options.title ?? "整理本周竞品动态";
    res.write(sseFrame("tool.call", {
      callId: `call-${call.index}`,
      name: "create_automation",
      label: "创建自动化任务",
      icon: "react-generate",
      running: "正在创建自动化任务",
      round: 0,
      args: {},
    }));
    res.write(sseFrame("tool.result", {
      callId: `call-${call.index}`,
      name: "create_automation",
      label: "创建自动化任务",
      ok: true,
      round: 0,
      output: {
        created: true,
        automation: {
          title,
          goal: options.goal ?? title,
          cycle: options.cycle ?? "每天",
          time: options.time ?? "09:00",
          weekdays: options.weekdays ?? [],
          monthDays: options.monthDays ?? [],
          icon: { name: "mail", url: "" },
        },
      },
    }));
    return true;
  };

  // 与服务端工作台轮次一致，有工具事件才会在正文上方保留执行过程。
  const workbenchStep = { callId: "workbench-0", name: "create_workbench", round: 0 };
  session.startWorkbench = () => flush(sseFrame("tool.call", {
    ...workbenchStep, label: "编排页面结构", icon: "react-generate", running: "正在编排页面结构", args: {},
  }));
  session.finishWorkbench = name => flush(sseFrame("tool.result", {
    ...workbenchStep, label: "已生成页面结构", ok: true, output: { name },
  }));

  session.workbenchPreview = preview => {
    if (!session.open) return false;
    res.write(sseFrame("workbench.preview", preview));
    return true;
  };

  // 模拟服务端在正文之前下发结构化工作台（真实服务端拿到 create_workbench 产出后、
  // 发 answer.start 之前发这个事件），右侧分栏据此把动效换成模块卡片。
  // 第二个参数是 PageSpec：给了就走「模型直接编排组件树」的新路径（G1）。
  session.workbenchBuild = (doc, spec, options = {}) => {
    if (!session.open) return false;
    res.write(sseFrame("workbench.build", { workbench: doc, ...(spec ? { spec } : {}), ...(options.debug ? { debug: options.debug } : {}) }));
    return true;
  };

  // 只发 answer.end：正文结束，推荐追问还在服务端生成，连接保持打开。
  // 用来验证「正文一到 answer.end 就恢复发送按钮」，以及之后旧轮次迟到的 run.end。
  session.answerEnd = () => {
    if (!session.open) return false;
    if (!session.answerStarted) throw new Error("正文还没开始：answer.end 不能早于 answer.start");
    res.write(sseFrame("answer.end", {}));
    session.answerEnded = true;
    return true;
  };

  // 只发 run.end：模拟「正文早就结束、剩下的内容现在才到」的迟到收尾。
  session.runEnd = (options = {}) => {
    if (!session.open) return false;
    const text = options.text ?? session.sentText;
    res.write(sseFrame("run.end", { text, plainText: text, followUps: options.followUps ?? [] }));
    session.finished = true;
    res.end();
    return true;
  };

  // 连接直接结束（EOF），不发任何结束事件：模拟服务端中途断开。
  session.endStream = () => {
    if (!session.open) return false;
    session.finished = true;
    res.end();
    return true;
  };

  // 正文发完后连接直接结束：正文完整、后续内容缺失。
  session.endAfterAnswer = () => {
    if (!session.open) return false;
    session.answerEnd();
    session.finished = true;
    res.end();
    return true;
  };

  // 由测试主动掐断（模拟服务端异常/超时），不再往浏览器写任何东西。
  session.cancel = () => {
    if (!session.open) return false;
    session.finished = true;
    res.destroy();
    return true;
  };

  session.startNormal = () => {
    res.writeHead(200, SSE_HEADERS);
    const echo = `已收到：${String(call.userText).slice(0, 30)}`;
    session.sentText = echo;
    session.answerStarted = true;
    res.write(sseFrame("run.start", { runId: call.index }));
    res.write(sseFrame("answer.start", {}));
    res.write(sseFrame("message.delta", { text: echo }));
    res.write(sseFrame("answer.end", {}));
    res.write(sseFrame("run.end", { text: echo, plainText: echo, followUps: [] }));
    session.finished = true;
    res.end();
  };

  // 挂住：只进入「执行过程」阶段（此时产品才提供暂停入口），正文留给测试推进。
  // tool 会先记一条工具调用：执行过程因此能一路留到正文阶段，
  // 「这一轮被停掉时显示已停止生成」才有东西可断言。
  session.startHold = ({ summary, title, tool, approval } = {}) => {
    res.writeHead(200, SSE_HEADERS);
    res.write(sseFrame("run.start", { runId: call.index }));
    if (summary) {
      res.write(
        sseFrame("plan.summary", {
          text: summary,
          ...(title ? { title } : {}),
          round: 0,
        }),
      );
    }
    if (tool) {
      res.write(
        sseFrame("tool.call", {
          callId: `call-${call.index}`,
          name: "read_mail",
          label: tool,
          icon: "react-read",
          running: `正在${tool}`,
          round: 0,
        }),
      );
    }
    if (approval) {
      const threadId = approval.threadId ?? "thread-test-1";
      const approvalId = approval.approvalId ?? "approval-test-1";
      const targetName = approval.targetName ?? "test-note.txt";
      res.write(sseFrame("approval.required", { threadId, approvalId, tool: "debug_delete_note", label: `删除「${targetName}」`, summary: `删除「${targetName}」前需要您确认`, risk: "dangerous", targetName }));
      res.write(sseFrame("run.paused", { threadId, approvalId }));
      session.finished = true;
      res.end();
    }
  };

  session.waitForClientClose = (timeout = 10000) => {
    if (session.clientClosed) return Promise.resolve(true);
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        fail(new Error("等待连接关闭超时：前端可能没有真正中断这次请求"));
      }, timeout);
      listeners.push(() => {
        clearTimeout(timer);
        done(session.clientClosed);
      });
    });
  };

  res.on("close", () => {
    // 已经由我们收尾的连接属于正常关闭；没写完就关，才是前端取消/页面关闭。
    if (!session.finished) session.clientClosed = true;
    resolveClosed();
    listeners.splice(0).forEach((fn) => fn());
  });

  res.on("error", (error) => {
    // 明确预期的收尾：正常结束，或前端主动取消（暂停/离开/关页面）后再无写入。
    if (session.finished || session.clientClosed) return;
    mock.recordError(`/api/chat 响应异常（第 ${call.index} 个请求）：${error.message}`);
  });

  return session;
}

// 探针页：同一份 store↔React 桥接，挂在 StrictMode 下由测试驱动。
// 单独构建（不进产品构建），产物落在主构建目录的 probe/ 子目录。
function buildProbe(outDir) {
  const build = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", "vite", "build", "--config", "tests/browser/probe/vite.probe.config.mjs", "--outDir", outDir, "--emptyOutDir"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  if (build.error || build.status !== 0) {
    throw new Error(`探针构建失败：${build.error?.message ?? (build.stderr || "").slice(-1200)}`);
  }
}

function buildApp(outDir, configPath) {
  const build = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", "vite", "build", "--config", configPath ?? "vite.figma.config.ts", "--outDir", outDir, "--emptyOutDir"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  if (build.error || build.status !== 0) {
    throw new Error(`生产构建失败：${build.error?.message ?? (build.stderr || "").slice(-1200)}`);
  }
}

// ---------------------------------------------------------------------------
// 分片内共享构建：一个 CI 分片跑一组文件时，应用只需要构建一次。
//
// 为什么要共享：每个测试文件都在 before() 里 startApp()，各自构建一次（12k 模块），
// 于是「一个分片 = Σ(每个文件的构建 + 测试)」，分片越多、固定开销越多。
// 设了 BROWSER_BUILD_DIR 后，同一分片里第一个起来的文件负责构建，其余文件复用产物。
//
// 缓存正确性（不能静默用旧产物）由 support/build-cache.mjs 保证：
// - 产物目录名 = 构建输入的内容哈希（覆盖未跟踪文件、已改未提交文件、被删文件、configPath、kind）
// - 产物目录不可变：新构建落到新目录，正在读旧目录的进程不会读到新旧混合的版本
// - 目录锁串行化并发构建，抢到锁后二次检查
// 不设 BROWSER_BUILD_DIR 时完全走旧路径：一个文件一份临时产物，close() 时删除。
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 静态站点 + /api/chat 同源服务：这样前端 fetch("/api/chat") 直接命中 mock，
// 不需要再拦截这个请求，也不会碰到真实模型。
// ---------------------------------------------------------------------------
export async function startApp(options = {}) {
  const sharedRoot = process.env.BROWSER_BUILD_DIR ? resolve(process.env.BROWSER_BUILD_DIR) : null;
  const configPath = options.configPath ?? DEFAULT_CONFIG;
  const probeConfig = "tests/browser/probe/vite.probe.config.mjs";
  let outDir;
  let probeDir = null;

  if (sharedRoot) {
    outDir = ensureBuild({
      root: sharedRoot,
      stamp: buildStamp({ repoRoot, configPath }),
      build: (dir) => buildApp(dir, configPath),
    });
    if (options.probe) {
      probeDir = ensureBuild({
        root: join(sharedRoot, "probe"),
        stamp: buildStamp({ repoRoot, configPath: probeConfig, kind: "probe" }),
        build: (dir) => buildProbe(dir),
      });
    }
  } else {
    outDir = mkdtempSync(join(tmpdir(), "bluecloud-browser-"));
    try {
      buildApp(outDir, configPath);
      if (options.probe) {
        probeDir = join(outDir, "probe");
        buildProbe(probeDir);
      }
    } catch (error) {
      rmSync(outDir, { recursive: true, force: true });
      throw error;
    }
  }

  const hub = { mock: null };

  const server = createServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url || "/", "http://127.0.0.1").pathname);
    } catch (error) {
      res.writeHead(400).end();
      hub.mock?.recordError(`无法解析请求路径：${req.url}（${error.message}）`);
      return;
    }

    if (pathname === "/api/automation") {
      if (!hub.mock) { res.writeHead(503).end(); return; }
      void hub.mock.handleCloudAutomation(req, res);
      return;
    }
    if(pathname==="/api/workbenches") {if(!hub.mock){res.writeHead(503).end();return;}void hub.mock.handleCloudWorkbenches(req,res);return;}
    if (pathname === "/api/agent-jobs") {
      if (!hub.mock) { res.writeHead(503).end(); return; }
      void hub.mock.handleReportJobs(req,res);
      return;
    }
    if (pathname === "/api/generated-reports") {
      if (!hub.mock) { res.writeHead(503).end(); return; }
      void hub.mock.handleCloudGeneratedReports(req,res);
      return;
    }
    if (pathname === "/api/projects" || pathname === "/api/project-files") {
      if (!hub.mock) {res.writeHead(503).end();return;}
      void (pathname==="/api/projects"?hub.mock.handleCloudProjects:hub.mock.handleCloudProjectFiles)(req,res);
      return;
    }
    if (pathname === "/api/conversations") {
      if (!hub.mock) { res.writeHead(503).end(); return; }
      const isMemory=new URL(req.url||'/', 'http://127.0.0.1').searchParams.get('__bluecloud_memory')==='1';
      const isNavigation=new URL(req.url||"/", "http://127.0.0.1").searchParams.get("__bluecloud_navigation")==="1";
      void (isMemory?hub.mock.handleCloudMemory:isNavigation?hub.mock.handleCloudNavigation:hub.mock.handleCloudConversations)(req, res);
      return;
    }
    if (pathname === "/api/chat") {
      if (!hub.mock) {
        res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"mock 未就绪"}');
        return;
      }
      hub.mock.handleChat(req, res);
      return;
    }
    if (pathname === "/api/chat-resume") {
      if (!hub.mock) {
        res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"mock 未就绪"}');
        return;
      }
      hub.mock.handleResume(req, res);
      return;
    }
    if (pathname === "/api/approval-status") {
      if (!hub.mock) {
        res.writeHead(503, { "Content-Type": "application/json" }).end('{"error":"mock 未就绪"}');
        return;
      }
      hub.mock.handleApprovalStatus(req, res);
      return;
    }
    if (pathname === "/api/model/demo" && req.method === "POST") {
      // 演示凭证延迟：模拟「拿凭证要等一会儿」，用来复现发送途中切走任务的场景。
      const respond = () => {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ ok: true, token: "browser-demo-token", expiresAt: Date.now() + 3600000, scope: "demo" }));
      };
      const delay = hub.mock?.demoModelDelayMs ?? 0;
      if (hub.mock?.demoModelFail) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" })
          .end(JSON.stringify({ error: "回归模拟：演示凭证签发失败" }));
        return;
      }
      if (delay > 0) {
        const timer = setTimeout(() => { try { respond(); } catch { /* 连接已关，忽略 */ } }, delay);
        res.on("close", () => clearTimeout(timer));
        res.on("error", () => {});
      } else {
        respond();
      }
      return;
    }
    // 模型开关密码接口：回归里固定密码 123456，其余一律 401。
    if (pathname === "/api/model") {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", chunk => { raw += chunk; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
        const respond = () => {
          if (body.action === "google-callback" && body.code === "test-code") {
            res.writeHead(200, { "Content-Type": "application/json" })
              .end(JSON.stringify({ ok: true, token: "browser-test-token", account: { id: "test", displayName: "Google User" }, expiresAt: Date.now() + 3600000 }));
            return;
          }
          hub.mock.modelPasswords.push(String(body.password ?? ""));
          if (String(body.password ?? "") === "123456") {
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
              .end(JSON.stringify({ ok: true, redirect: "https://test.supabase.co/auth/v1/authorize?provider=google" }));
            return;
          }
          res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" })
            .end(JSON.stringify({ ok: false, error: "密码错误，请重新输入" }));
        };
        if (hub.mock?.modelDelayMs > 0) {
          // 客户端可能在中途取消（abort），这时不再回包，避免往已断开的连接写数据。
          const timer = setTimeout(() => { try { respond(); } catch { /* 连接已关，忽略 */ } }, hub.mock.modelDelayMs);
          res.on("close", () => clearTimeout(timer));
          res.on("error", () => {});
        } else {
          respond();
        }
      });
      return;
    }
    // 其余接口本回归不覆盖，明确返回 404（前端对这些调用有本地回退），不算异常。
    if (pathname.startsWith("/api/")) {
      res.writeHead(404, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    // 浏览器会自己请求 favicon，产品也没提供，明确返回 204 而不是记成资源缺失。
    if (pathname === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }
    serveStatic({ outDir, probeDir, pathname, res, mock: hub.mock });
  });

  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("静态服务未拿到端口");

  return {
    url: `http://127.0.0.1:${address.port}/`,
    // 每个页面一份 mock，避免上一个用例的 calls/errors 串到下一个用例。
    mockForPage() {
      hub.mock = createMockApi();
      return hub.mock;
    },
    async close() {
      hub.mock = null;
      // Chrome 关闭后仍可能留一条 keep-alive 连接，server.close() 会一直等它，
      // 表现为「用例全跑完进程不退出」。这里主动掐断残留连接。
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections?.();
      await closed;
      // 共享产物是不可变目录、归分片所有，单个文件收尾时不能删；
      // 本地跑（没设 BROWSER_BUILD_DIR）才清理临时产物。
      if (!sharedRoot) rmSync(outDir, { recursive: true, force: true });
    },
  };
}

function serveStatic({ outDir, probeDir, pathname, res, mock }) {
  // 探针页住在独立目录里（共享模式下是 <root>/probe/builds/<stamp>），URL 仍是 /probe/…
  if (probeDir && (pathname === "/probe" || pathname.startsWith("/probe/"))) {
    serveFromDir({ dir: probeDir, pathname: pathname.slice("/probe".length) || "/", res, mock });
    return;
  }
  serveFromDir({ dir: outDir, pathname, res, mock });
}

function serveFromDir({ dir, pathname, res, mock }) {
  if (pathname === "/" || pathname === "/login.html") {
    sendFile({ outDir: dir, res, mock, filePath: join(dir, "index.html") });
    return;
  }
  const requested = resolve(dir, `.${pathname}`);
  if (!requested.startsWith(dir + sep)) {
    mock?.recordError(`请求越出构建目录：${pathname}`);
    res.writeHead(403).end();
    return;
  }
  let isDirectory = false;
  try {
    isDirectory = statSync(requested).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (isDirectory) {
    sendFile({ outDir: dir, res, mock, filePath: join(requested, "index.html") });
    return;
  }
  if (!extname(pathname)) {
    // 前端路由路径统一回退到 index.html
    sendFile({ outDir: dir, res, mock, filePath: join(dir, "index.html") });
    return;
  }
  sendFile({ outDir: dir, res, mock, filePath: requested });
}

function sendFile({ outDir, res, mock, filePath }) {
  let body;
  try {
    body = readFileSync(filePath);
  } catch {
    if (extname(filePath) === ".html") {
      mock?.recordError(`构建产物缺失：${filePath}`);
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("build output missing");
      return;
    }
    // 带扩展名却读不到，说明静态资源真的缺了，必须让测试失败而不是静默 404。
    mock?.recordError(`静态资源缺失：${filePath.slice(outDir.length)}`);
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

// 拦截只做一件事：确认请求没出网。回归全程必须离线，任何外部请求都记错并掐断。
// The shared UI embeds only the exact, versioned SVGs in the two explicit
// icon registries. These data images perform no network fetch; keep every
// existing external-origin restriction and verify payload identity rather than
// opening a generic data-URL exception.
const bundledIconPayloads = new Set(["toast-icon.tsx", "system-icon.tsx", "menu-icon.tsx", "file-ui-icon.tsx", "panel-icon.tsx"].flatMap(name => {
  const source = readFileSync(join(repoRoot, "src/app/components/ui", name), "utf8");
  return [...source.matchAll(/from "(\/assets\/[^"?]+\.svg)\?raw"/g)].map(match =>
    readFileSync(join(repoRoot, "public", match[1]), "utf8"));
}));
function isBundledIcon(url) {
  if (!url.startsWith("data:image/svg+xml,")) return false;
  try { return bundledIconPayloads.has(decodeURIComponent(url.slice("data:image/svg+xml,".length))); }
  catch { return false; }
}
export async function attachGuard(page, mock) {
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.isInterceptResolutionHandled()) return;
    if (request.resourceType() === "image" && isBundledIcon(request.url())) {
      void request.continue().catch(error => { if (!page.isClosed()) mock.recordError(error.message); });
      return;
    }
    // Office preview embeds its packaged workers, table icons and decoded images in data URLs.
    // Scope this exception to the preview fixture. Network URLs still go through the host check.
    if (mock.previewAssets && /^data:(?:(?:text\/javascript|image\/svg\+xml);charset=utf-8|image\/(?:png|jpeg|webp);base64),/i.test(request.url())) {
      void request.continue().catch(error => { if (!page.isClosed()) mock.recordError(error.message); });
      return;
    }
    if (mock.googleCallback && request.url() === "https://test.supabase.co/auth/v1/authorize?provider=google") {
      const respond = () => void request.respond({ status: 302, headers: { location: mock.googleCallback } }).catch(error => { if (!page.isClosed()) mock.recordError(error.message); });
      if (mock.googleRedirectDelayMs > 0) setTimeout(respond, mock.googleRedirectDelayMs);
      else respond();
      return;
    }
    // A test using the real offline weather tool can display the genuine
    // source's favicon. Return a local empty fixture for this exact image;
    // every other external request still fails and is blocked as before.
    if (mock.offlineWeatherFavicon === true && request.url() === "https://open-meteo.com/favicon.ico"
        && request.resourceType() === "image") {
      void request.respond({ status: 204 });
      return;
    }
    // Offline real quote fixture: the same genuine source favicon only.
    if (mock.offlineStockFavicon === true && request.url() === "https://gu.qq.com/favicon.ico"
        && request.resourceType() === "image") {
      void request.respond({ status: 204 });
      return;
    }
    // Offline synthetic research source favicon, not a network request.
    if (mock.offlineCompanyFavicon === true && ["https://example.org/favicon.ico", "https://example.net/favicon.ico"].includes(request.url())
        && request.resourceType() === "image") {
      void request.respond({ status: 204 });
      return;
    }
    let host = "";
    try {
      host = new URL(request.url()).hostname;
    } catch {
      host = "";
    }
    if (host !== "127.0.0.1" && host !== "localhost") {
      mock.recordError(`出现外部网络请求（回归要求全程离线）：${request.url()}`);
      request.abort("blockedbyclient").catch(() => {});
      return;
    }
    request.continue().catch((error) => {
      // 页面关闭时未完成的请求会在这里失败，这是唯一允许忽略的收尾场景。
      if (page.isClosed()) return;
      mock.recordError(`放行本地请求失败：${request.url()}（${error.message}）`);
    });
  });
}

export async function withPage(browser, app, fn, options = {}) {
  // isolated：给用例单独一个浏览器上下文（独立 localStorage），用于需要干净基线的连续刷新测试；
  // 同一上下文内多次 reload 仍共享存储，验证的是真实刷新链路而不是改写本地状态。
  const context = options.isolated ? await browser.createBrowserContext() : null;
  const page = context ? await context.newPage() : await browser.newPage();
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const mock = app.mockForPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  // 模型开关默认全部关闭（打开要先输 6 位密码）。
  // 回归用例重点不在这一步，页面脚本运行前预置成「已解锁」，避免每条用例都先过弹窗；
  // 专门测密码 / 凭证的用例用 options.modelAutostart = false 关掉这个预置。
  // 非登录用例模拟已有会话。登录回归使用独立上下文并明确关闭预置。
  if (options.login !== false) {
    await page.evaluateOnNewDocument(() => {
      // 预览用的 iframe 是 sandbox 的，没有 allow-same-origin，读 localStorage 会抛 SecurityError；
      // 这里只需要顶层页面里的会话，sandbox 里读不到就跳过。
      try {
        localStorage.setItem("wb:login-session", localStorage.getItem("wb:demo-mode") === "off" ? "google:test" : "demo");
      } catch { /* sandbox 帧里没有 localStorage，忽略 */ }
    });
  }
  if (options.modelAutostart !== false) {
    await page.evaluateOnNewDocument(() => { window.__wbModelAutostart = true; });
  }
  // skipSplash：冷启动 logo 动画与本用例无关时跳过，省掉每次约 3.7 秒的等待。
  if (options.skipSplash) {
    await page.evaluateOnNewDocument(() => {
      try { sessionStorage.setItem("wb:logo-splash-done", "1"); } catch { /* 尚未有 origin 时忽略 */ }
    });
  }
  await attachGuard(page, mock);

  // fastPptTimers：仅给「测弹层布局、与定时器时长无关」的用例用。
  // 在页面脚本运行前包装 setTimeout，只把产品演示链路的 15s / 24s 两个定时器缩到 1/50；
  // 其余延时（含 useCountdown 的 1000ms 计数、生成状态/迟到事件）一律原样，避免影响断言语义。
  if (options.fastPptTimers) {
    await page.evaluateOnNewDocument(() => {
      const nativeSetTimeout = window.setTimeout;
      window.setTimeout = function (handler, timeout, ...args) {
        const delay = timeout === 15000 || timeout === 24000 ? timeout / 50 : timeout;
        return nativeSetTimeout.call(window, handler, delay, ...args);
      };
    });
  }

  let result;
  let failure = null;
  try {
    await page.goto(app.url + (options.path ?? ""), { waitUntil: "domcontentloaded" });
    if (options.ready) {
      await options.ready(page);
    } else {
      await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
      await sleep(500);
    }
    result = await fn({ page, mock, errors });
  } catch (error) {
    failure = error;
  }

  await page.close().catch(() => {});
  await context?.close().catch(() => {});

  const diagnostics = [];
  if (errors.length) {
    diagnostics.push(`页面 JavaScript 异常：\n- ${errors.join("\n- ")}`);
  }
  if (mock.errors.length) {
    diagnostics.push(`mock / 拦截记录到的异常：\n- ${mock.errors.join("\n- ")}`);
  }
  if (failure) {
    if (diagnostics.length) {
      failure.message += `\n\n${diagnostics.join("\n\n")}`;
    }
    throw failure;
  }
  if (diagnostics.length) {
    throw new Error(diagnostics.join("\n\n"));
  }
  return result;
}

/**
 * 等演示模式的翻页动画（2000ms 透视 + rotateY 700ms）真正结束。
 *
 * 翻页到 rotateY 90° 附近时页面被压成一条线，元素虽然有 DOM、有 textContent，
 * 但 getBoundingClientRect 面积为 0，Puppeteer 会直接判成「Node is either not
 * clickable or not an Element」。所以任何切模式的用例在点页面里的东西之前，
 * 都必须先等这次动画收尾，而不是只等 localStorage 的开关值。
 */
export async function waitForDemoFlipDone(page, timeout = 4000) {
  await page.waitForFunction(
    () => {
      const stage = document.querySelector(".demo-mode-page");
      if (!stage) return true;
      const transform = getComputedStyle(stage).transform;
      return transform === "none" || transform === "matrix(1, 0, 0, 1, 0, 0)";
    },
    { timeout },
  );
}

/** 顶边演示条：先移到顶部中央把它唤出，再等按钮落到原位（否则点在位移动画中途会失败）。 */
// 模拟另一标签页完成模式选择，保留模式切换期间的文件与会话回归覆盖。
export async function switchFixtureMode(page, demo) {
  await page.evaluate(demo => {
    const update = (key, newValue) => {
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage }));
    };
    if (!demo) update("wb:model-access", JSON.stringify({ token: "browser-test-token", expiresAt: Date.now() + 3600000 }));
    localStorage.setItem("wb:login-session", demo ? "demo" : "google:test");
    update("wb:demo-mode", demo ? "on" : "off");
  }, demo);
  await page.waitForFunction(demo => localStorage.getItem("wb:demo-mode") === (demo ? "on" : "off"), {}, demo);
  await waitForDemoFlipDone(page);
}

export async function startInRealMode(page) {
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem("wb:model-access", JSON.stringify({ token: "browser-test-token", expiresAt: Date.now() + 3600000 }));
    localStorage.setItem("wb:login-session", "google:test");
    localStorage.setItem("wb:demo-mode", "off");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
}

export const bodyText = (page) => page.evaluate(() => document.body.innerText.replace(/\n+/g, " | "));
export const chatText = (page) =>
  page.$eval("[data-chat-scroll]", (el) => el.innerText).catch(() => "");
export const waitForText = (page, text, timeout = 10000) =>
  page.waitForFunction((needle) => document.body.innerText.includes(needle), { timeout }, text);

// 「回到新任务页」的稳定判定：不依赖会被设计稿改掉的文案（例如首页推荐问题标题）
export const waitForHome = (page, timeout = 8000) =>
  page.waitForSelector("[data-home-view]", { timeout });

export async function clickText(page, text, retries = 8) {
  for (let i = 0; i < retries; i += 1) {
    const hit = await page.evaluate((needle) => {
      const nodes = [...document.querySelectorAll("button,[role=button]")];
      const exact = nodes.find((n) => (n.textContent || "").trim() === needle);
      const loose = nodes.find((n) => (n.textContent || "").includes(needle));
      const el = exact || loose;
      if (el) {
        el.click();
        return true;
      }
      return false;
    }, text);
    if (hit) {
      await sleep(400);
      return true;
    }
    await sleep(100);
  }
  return false;
}

export const clickAria = (page, aria) =>
  page.evaluate((needle) => {
    const matches = [...document.querySelectorAll("button")].filter(
      (n) => n.getAttribute("aria-label") === needle,
    );
    const el = matches.find((n) => !!n.offsetParent) || matches[0];
    if (!el) return false;
    el.click();
    return true;
  }, aria);

// 窄屏/宽屏各渲染一份同名输入框，只给真正可见的那份输入。
export async function typeVisible(page, selector, text) {
  const handles = await page.$$(selector);
  for (const handle of handles) {
    if (await handle.evaluate((el) => !!el.offsetParent && el.getBoundingClientRect().width > 0)) {
      await handle.click();
      await page.keyboard.type(text);
      return true;
    }
  }
  return false;
}

export async function waitForPause(page, timeout = 8000) {
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "暂停生成"),
    { timeout },
  );
}

// 可见的「暂停生成」/「发送消息」按钮。
// 生成中只有暂停入口，正文结束后才恢复发送：这两个断言用来区分这两种状态，
// 只看按钮是否存在会被隐藏的同名按钮骗过去，所以额外要求 offsetParent（可见）。
export const hasVisibleButton = (page, aria) =>
  page.evaluate(
    (label) =>
      [...document.querySelectorAll("button")].some(
        (b) => b.getAttribute("aria-label") === label && !!b.offsetParent,
      ),
    aria,
  );

export async function waitForIdle(page, timeout = 8000) {
  await page.waitForFunction(
    () => ![...document.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "暂停生成"),
    { timeout },
  );
}

// 回答下方的操作项（复制 / 来源 / 时间）。
// 自动化卡片还没到时（消息上挂着 automationPending）这些操作项不会出现，
// 所以「操作项恢复」这样断言：看 AI 回答这一行的按钮真的挂到了 DOM 上。
// 注意用户消息也有一个「复制」按钮，所以这里必须限定在 .ac-actions 这一行里。
export const hasVisibleActions = (page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll(".ac-actions button")].some(
        (b) => b.getAttribute("aria-label") === "复制" && !!b.offsetParent,
      ),
  );

export async function waitForActions(page, timeout = 8000) {
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".ac-actions button")].some(
        (b) => b.getAttribute("aria-label") === "复制" && !!b.offsetParent,
      ),
    { timeout },
  );
}

export async function waitForCalls(mock, count, timeout = 10000) {
  // 旧连接可能一直没关（正文结束但追问还在生成），所以要按「第几个请求」等，
  // 不能只看「当前还开着的最后一个会话」。
  const started = Date.now();
  while (mock.calls.length < count) {
    if (Date.now() - started > timeout) {
      throw new Error(`等待第 ${count} 个请求超时：目前只收到 ${mock.calls.length} 个`);
    }
    await sleep(50);
  }
  return mock.sessions.at(-1);
}

export async function sendMessage(page, text) {
  await page.waitForSelector(CHAT_TEXTAREA, { timeout: 10000 });
  await page.click(CHAT_TEXTAREA);
  await page.keyboard.type(text);
  return clickAria(page, "发送消息");
}

export async function clickSidebarTask(page, title) {
  return page.evaluate((needle) => {
    const leaf = [...document.querySelectorAll("*")].find(
      (node) => node.children.length === 0 && (node.textContent || "").trim() === needle,
    );
    if (!leaf) return false;
    (leaf.closest('[role="button"]') || leaf).click();
    return true;
  }, title);
}

// 在可控临时目录里造几个真实文件，供「上传 → 筛选 → 看结果」链路使用。
export function makeFixtureFiles(names) {
  const dir = mkdtempSync(join(tmpdir(), "bluecloud-files-"));
  const paths = names.map((name) => {
    const path = join(dir, name);
    writeFileSync(path, `fixture ${basename(name)}`);
    return path;
  });
  return { dir, paths };
}
