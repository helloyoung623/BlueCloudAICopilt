// Release preflight for the existing separate Web checkout / Mac overlay.
// Usage: node scripts/check-platform-shared-ui.mjs <web-root> <mac-root>
// Run before packaging. Never auto-refresh these fingerprints: review the
// actual changed lines, confirm the platform reason, and rerun both entries.
// This compares shared UI, assets, runtime and browser test sources, not
// native system dialogs or generated bundle bytes (different shell/CSP).
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const sha256 = data => createHash("sha256").update(data).digest("hex");
// Approved *delta* fingerprints, not entire old files. Common changes applied
// equally to both checkouts need no fingerprint update.
const overlay = new Map([
  ["src/app/App.tsx", ["669d0901a3bdcc1d6e2f6043d4d7b166ae4f19f4a431b75992ad748fd2b5f25e", "reset native task scope on account/session changes"]],
  ["src/app/chat/ChatInput.tsx", ["9765b2dbd3a879e0ae36a552f5d736be23f1c98e9d9c24394a850e1c5e76f382", "native approval toolbar slot only"]],
  ["src/app/chat/ChatView.tsx", ["a4182a2888c59e9fff2b8d0b7dba1480b50ce7b7d51dde73c8aca4bc8b701135", "export the same message row for the local task"]],
  ["src/app/chat/materials.ts", ["dc35110b898e2686e1669a87ee4609cbf77d61e8b1e0ead2a2cf069dd510b064", "native bounded plain-text reader adapter"]],
  ["src/app/chat/report-file.ts", ["b7c21ac5d6b0052a2433c5ecc9f63d09a21f706e12675abf698b29a2a54f8f4b", "native authorized artifact download"]],
  ["src/app/components/automation/automation-list.tsx", ["437473fe037171760be2939e6d4a6952fc4fb6f499924f950eb605a2f8d37c5d", "native expansion marker"]],
  ["src/app/components/task-artifacts.tsx", ["1d633b0c19bae7f27ab0decc17abac8e0a1d255006247b177a3091fc70bd1f0c", "native artifact origin type"]],
  ["src/app/home/HomeView.tsx", ["6204fe879f86eef99f615254b2e3e7687287542bc10a8933b1aac6291b6f614d", "native execution position, folder/project and local conversation adapter"]],
  ["src/app/preview/provider.tsx", ["8174ed96f5cb46508a0a24ded9d31cb0b154b90b8ac9784d5675b83057256c3e", "native artifact source and cleanup; shared renderer"]],
  ["src/app/projects/ProjectViews.tsx", ["7a85ba8b0f7fa0efc5ecd494637846e29a567e12bd4b0d33ca0dffed3634b4e2", "optional native folder picker"]],
  ["src/app/sidebar/Sidebar.tsx", ["5476d9e8f5c229672d52ab14e2881b256f9b376b89942f28fcb0fcf9b4ca7ec1", "macOS title-bar layout and desktop update control"]],
]);
const nativeOnly = new Set([
  "src/app/chat/desktop-data-artifact.ts", "src/app/home/desktop-composer.tsx",
  "public/assets/desktop-update.svg",
  ...["add-content","check","cloud","computer-muted","computer","folder","hand-muted","hand-trigger","hand","security-trigger","security","warning"]
    .map(name => "public/assets/desktop-input/"+name+".svg"),
]);
const folders = ["src", "public", "server", "tests/browser"];
const configurations = ["package.json","pnpm-lock.yaml","vite.config.ts","vite.figma.config.ts","tsconfig.json","tsconfig.server.json","index.html","scripts/check-platform-shared-ui.mjs"];
function files(root,relative) {
  const path=join(root,relative), s=lstatSync(path);
  if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile()))throw Error("Unsupported shared source entry: "+relative);
  if(s.isFile())return [relative];
  return readdirSync(path).sort().flatMap(name=>files(root,relative+"/"+name));
}
function sourceSet(root){return new Set([...configurations,...folders.flatMap(folder=>files(root,folder))]);}
// Ignore line numbers/context (unrelated identical changes can move a hunk);
// reject any change in the actual differing lines, including stale shared UI.
function deltaFingerprint(web,mac,path){
  const d=spawnSync("git",["diff","--no-index","--no-ext-diff","--no-color","--unified=0","--",join(web,path),join(mac,path)],{encoding:"utf8"});
  if(d.error||d.status!==1)throw Error("Could not inspect approved overlay: "+path);
  const lines=d.stdout.split("\n").filter(line=>/^[+-]/.test(line)&&!/^\+\+\+ |^--- /.test(line));
  return sha256(lines.join("\n"));
}
export function auditPlatforms(webRoot,macRoot) {
  const web=resolve(webRoot),mac=resolve(macRoot);
  if(web===mac)throw Error("Web and Mac checkout must be distinct");
  const webFiles=sourceSet(web),macFiles=sourceSet(mac);
  const errors=[];
  const exact=[],reviewed=[];
  for(const path of [...new Set([...webFiles,...macFiles])].sort()){
    if(nativeOnly.has(path)&&webFiles.has(path)){errors.push("Native-only entry leaked into Web: "+path);continue;}
    if(!webFiles.has(path)) {
      if(!nativeOnly.has(path))errors.push("Unexpected Mac-only shared entry: "+path);
      continue;
    }
    if(!macFiles.has(path)){errors.push("Missing Mac shared entry: "+path);continue;}
    const a=sha256(readFileSync(join(web,path))),b=sha256(readFileSync(join(mac,path)));
    if(a===b){exact.push(path);continue;}
    const approved=overlay.get(path);
    if(!approved){errors.push("Unexpected shared drift: "+path);continue;}
    if(deltaFingerprint(web,mac,path)!==approved[0]){
      errors.push("Platform overlay changed or stale shared code: "+path+" ("+approved[1]+")");
      continue;
    }
    reviewed.push(path);
  }
  for(const path of nativeOnly)if(!macFiles.has(path))errors.push("Missing expected native entry: "+path);
  return {ok:errors.length===0,exact:exact.length,reviewed:reviewed.length,nativeOnly:nativeOnly.size,errors,reviewedPaths:reviewed};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [web,mac]=process.argv.slice(2);
  if(!web||!mac){console.error("Usage: node scripts/check-platform-shared-ui.mjs <web-root> <mac-root>");process.exitCode=2;}
  else {
    try{const result=auditPlatforms(web,mac);console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1;}
    catch(error){console.error(error.message);process.exitCode=1;}
  }
}
