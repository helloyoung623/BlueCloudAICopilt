// Keep initial public entry independent of the authenticated application.
// The active route is checked again after a deferred import: a login route or
// expired session that appeared meanwhile must never mount the protected page.
export function createEntryRoute<T>({
  isLogin, loadApp, renderLogin, renderApp, onLoadError,
}: {
  isLogin: () => boolean;
  loadApp: () => Promise<T>;
  renderLogin: () => void;
  renderApp: (application: T) => void;
  onLoadError: (error: unknown) => void;
}) {
  let application: T | undefined;
  let loading: Promise<T> | undefined;
  function render() {
    if (isLogin()) {
      renderLogin();
      return;
    }
    if (application !== undefined) {
      renderApp(application);
      return;
    }
    if (loading) return;
    const pending = loadApp();
    loading = pending;
    void pending.then(loaded => {
      application = loaded;
      loading = undefined;
      render();
    }, error => {
      loading = undefined;
      onLoadError(error);
    });
  }
  return render;
}
