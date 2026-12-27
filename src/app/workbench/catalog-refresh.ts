// Coalesce reads within the current scope. A confirmed write is an invalidation,
// not just another reader: an older read may no longer be authoritative.
export function createCatalogRefresh<T>({
  currentScope, load, publish, onError,
}: {
  currentScope: () => string;
  load: () => Promise<T>;
  publish: (scope: string, value: T) => void;
  onError: (scope: string) => void;
}) {
  let scope: string | null = null;
  let pending: { invalidated: boolean } | null = null;
  const isCurrent = (key: string) => scope === key && currentScope() === key;
  function reset(key: string | null) {
    scope = key;
    pending = null;
  }
  function refresh(invalidate = false) {
    const key = scope;
    if (key === null || !isCurrent(key)) return;
    if (pending) {
      if (invalidate) pending.invalidated = true;
      return;
    }
    const ticket = { invalidated: false };
    pending = ticket;
    const authoritative = () => isCurrent(key) && pending === ticket && !ticket.invalidated;
    void load().then(value => {
      if (authoritative()) publish(key, value);
    }).catch(() => {
      if (authoritative()) onError(key);
    }).finally(() => {
      if (pending !== ticket) return;
      pending = null;
      if (ticket.invalidated && isCurrent(key)) refresh();
    });
  }
  return { reset, refresh };
}
