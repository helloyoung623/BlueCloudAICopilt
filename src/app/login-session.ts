import { flushAccountNavigation, pendingAccountNavigation } from "./workbench/cloud-navigation";
import { cloudProjectsPending, flushCloudProjects } from "./projects/cloud-projects";
import { cloudAutomationPending, flushCloudAutomation } from "./automation/cloud-automation";
import { cloudHistoryPending, flushCloudHistory } from "./chat/cloud-conversations";
import { clearDemoModelAccess, clearModelAccess, hasValidModelAccess } from "./model-store";
import { resetUserProfile, setAccountProfile } from "./user-profile";

const LOGIN = "wb:login-session";

export function loggedIn() {
  try {
    const session = localStorage.getItem(LOGIN);
    const real = localStorage.getItem("wb:demo-mode") === "off";
    return real ? !!session?.startsWith("google:") && hasValidModelAccess() : session === "demo";
  } catch {
    return false;
  }
}

export function enterApp(account?: { id: string; displayName: string }) {
  clearDemoModelAccess();
  if (account) {
    setAccountProfile(account);
  } else {
    clearModelAccess();
    resetUserProfile();
  }
  localStorage.setItem("wb:demo-mode", account ? "off" : "on");
  localStorage.setItem(LOGIN, account ? "google:" + account.id : "demo");
  sessionStorage.setItem("wb:login-success", "1");
  window.location.replace("/");
}

export async function logout() {
  window.dispatchEvent(new Event("bluecloud:flush-conversations"));
  if (cloudHistoryPending() && !(await flushCloudHistory())) return;
  if (cloudAutomationPending() && !(await flushCloudAutomation())) return;
  if (cloudProjectsPending() && !(await flushCloudProjects())) return;
  if (pendingAccountNavigation() && !(await flushAccountNavigation())) return;
  localStorage.removeItem(LOGIN);
  clearModelAccess();
  clearDemoModelAccess();
  localStorage.removeItem("wb:demo-mode");
  sessionStorage.removeItem("wb:login-success");
  resetUserProfile();
  window.location.replace("/login.html");
}

window.addEventListener("storage", event => {
  if (event.key === LOGIN || event.key === null) window.location.reload();
});
window.addEventListener("pageshow", event => {
  if (event.persisted) window.location.reload();
});
