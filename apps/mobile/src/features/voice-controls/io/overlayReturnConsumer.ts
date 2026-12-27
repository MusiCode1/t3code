import type { ScopedThreadRef } from "@t3tools/contracts/environment";

type Request = {
  readonly id: string;
  readonly ref: ScopedThreadRef;
  readonly remainingMs: number;
};

interface ReturnPorts {
  readonly active: () => boolean;
  readonly ready: () => boolean;
  readonly whenReady: (wake: () => void) => void;
  readonly peek: () => Promise<Request | null>;
  readonly acknowledge: (id: string) => Promise<void>;
  readonly access: (ref: ScopedThreadRef) => "ready" | "waiting" | "denied";
  readonly watchAccess: (ref: ScopedThreadRef, wake: () => void) => () => void;
  readonly navigate: (ref: ScopedThreadRef) => void;
}

export function createOverlayReturnConsumer(ports: ReturnPorts) {
  let disposed = false;
  let running = false;
  let again = false;
  let revision = 0;
  let queued = false;
  let watchedId: string | null = null;
  let unwatch: (() => void) | undefined;
  let expiration: ReturnType<typeof setTimeout> | undefined;
  let delivered: string | null = null;

  function clearWatch() {
    unwatch?.();
    unwatch = undefined;
    clearTimeout(expiration);
    watchedId = null;
  }

  function wake() {
    if (disposed || !ports.active()) return;
    if (!ports.ready()) {
      if (!queued) {
        queued = true;
        ports.whenReady(() => {
          queued = false;
          wake();
        });
      }
      return;
    }
    if (running) {
      again = true;
      return;
    }
    running = true;
    const callRevision = revision;
    void (async () => {
      const request = await ports.peek();
      if (disposed || !ports.active() || callRevision !== revision) return;
      if (!ports.ready()) {
        wake();
        return;
      }
      if (!request) {
        clearWatch();
        return;
      }
      const access = ports.access(request.ref);
      if (access === "waiting") {
        if (watchedId !== request.id) {
          clearWatch();
          watchedId = request.id;
          unwatch = ports.watchAccess(request.ref, wake);
          expiration = setTimeout(clearWatch, request.remainingMs);
        }
        return;
      }
      clearWatch();
      if (access === "ready" && delivered !== request.id) {
        ports.navigate(request.ref);
        delivered = request.id;
      }
      await ports.acknowledge(request.id);
    })()
      .catch(() => undefined)
      .finally(() => {
        running = false;
        if (!again) return;
        again = false;
        wake();
      });
  }

  return {
    wake,
    changed() {
      revision++;
      wake();
    },
    dispose() {
      disposed = true;
      clearWatch();
    },
  };
}
