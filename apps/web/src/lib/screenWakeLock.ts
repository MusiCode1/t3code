export function keepScreenAwake(view: Window): () => void {
  const { document, navigator } = view;
  const wakeLock = navigator.wakeLock;
  if (!wakeLock) return () => {};

  let sentinel: WakeLockSentinel | undefined;
  let revision = 0;
  const release = () => {
    if (sentinel && !sentinel.released) void sentinel.release().catch(() => undefined);
    sentinel = undefined;
  };
  const reconcile = () => {
    const request = ++revision;
    if (document.visibilityState !== "visible") {
      release();
      return;
    }
    if (sentinel && !sentinel.released) return;
    void wakeLock.request("screen").then(
      (lock) => {
        // A request may finish after the tab hides or the last reason to stay awake ends.
        if (request === revision && !lock.released) sentinel = lock;
        else if (!lock.released) void lock.release().catch(() => undefined);
      },
      () => undefined,
    );
  };

  document.addEventListener("visibilitychange", reconcile);
  reconcile();
  return () => {
    revision++;
    document.removeEventListener("visibilitychange", reconcile);
    release();
  };
}
