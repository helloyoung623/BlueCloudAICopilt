import { useEffect, useRef, useState } from "react";
import { cloudConversationAccount, currentCloudSession } from "../chat/cloud-conversations";
import { currentCloudProjectSession } from "../projects/cloud-projects";
import { getDemoMode, loadJSON, saveJSON } from "../mode-data";
import { type PinnedSortPreference } from "./pinned-group";

const BASE = "bluecloud.sidebar.pinned-sort";
const DEFAULT: PinnedSortPreference = { mode: "recent", order: [] };
function keyFor(demo: boolean) {
  if (demo) return "bluecloud.demo." + BASE;
  const owner = cloudConversationAccount();
  return owner && currentCloudSession()?.owner === owner && currentCloudProjectSession()?.owner === owner
    ? BASE + "." + encodeURIComponent(owner) : null;
}
function read(key: string | null): PinnedSortPreference {
  const value = key && loadJSON<PinnedSortPreference>(key);
  if (!value || !Array.isArray(value.order) || !["recent","manual"].includes(value.mode)) return DEFAULT;
  return { mode: value.mode, order: [...new Set(value.order.filter(key => typeof key === "string" && /^(task|project):\d+$/.test(key)))] };
}
export function usePinnedSortPreference(demo: boolean, keys: readonly string[]) {
  const key = keyFor(demo);
  const [state, setState] = useState(() => ({ key, preference: read(key) }));
  const preference = state.key === key ? state.preference : read(key);
  const update = (next: PinnedSortPreference) => {
    if (getDemoMode() !== demo || keyFor(demo) !== key) return;
    setState({ key, preference: next });
    if (key) saveJSON(key, next);
  };
  const membership = JSON.stringify(keys);
  const observed = useRef<{ key: string | null; ids: string[] }>({key, ids: []});
  useEffect(() => {
    // Do not prune saved manual order against a partially hydrated cloud list.
    if (!demo && !key) return;
    if (observed.current.key !== key) observed.current = {key, ids: []};
    if (state.key !== key) { setState({ key, preference: read(key) }); return; }
    const prior = new Set(observed.current.ids);
    observed.current = {key, ids: [...keys]};
    if (preference.mode === "recent" && preference.order.length === 0) return;
    // A partial startup projection must never erase a saved order. Remove only
    // memberships that actually disappeared during this account's mounted session.
    const current = new Set(keys);
    const order = [...new Set([...preference.order.filter(id => !prior.has(id) || current.has(id)), ...keys])];
    if (order.length !== preference.order.length || order.some((id,index) => id !== preference.order[index])) {
      update({ ...preference, order });
    }
  }, [key, demo, state.key, preference, membership]);
  return { preference, update };
}
