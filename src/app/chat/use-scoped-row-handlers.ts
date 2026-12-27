import { useLayoutEffect, useMemo, useRef } from "react";
import { useLatestHandlers } from "./conversation-context";

// A memoized row must see the latest committed handlers, never a stale
// captured message index or a handler belonging to a different conversation.
// Changing scope creates new wrappers and retires old ones even on A→B→A.
export function useScopedRowHandlers<T extends object>(handlers: T, conversationId: number | null, modeKey: string): T {
  const latest = useLatestHandlers(handlers);
  const scope = useMemo(() => ({}), [conversationId, modeKey]);
  const active = useRef<object | null>(scope);
  useLayoutEffect(() => {
    active.current = scope;
    return () => { if (active.current === scope) active.current = null; };
  }, [scope]);
  return useMemo(() => {
    const scoped: Record<string, (...args: unknown[]) => void> = {};
    for (const key of Object.keys(latest)) {
      scoped[key] = (...args: unknown[]) => {
        if (active.current !== scope) return;
        (latest as Record<string, (...args: unknown[]) => void>)[key](...args);
      };
    }
    return scoped as unknown as T;
  }, [latest, scope]);
}
