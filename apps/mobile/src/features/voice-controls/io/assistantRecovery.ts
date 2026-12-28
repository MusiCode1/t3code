import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import type { AssistantAudio, SavedRecordings } from "./savedRecordings";

interface Inbox {
  recoverAssistantAudio(project: string | null): Promise<AssistantAudio[]>;
  finishAssistantAudio(id: string, token: string, adopted: boolean): boolean;
}

export interface ProjectRecovery {
  readonly key: string;
  readonly ready: () => boolean;
  readonly target: () => Promise<ScopedThreadRef | null>;
}

export function createAssistantRecovery(inbox: Inbox, store: SavedRecordings) {
  let project: ProjectRecovery | null = null;
  const assigned = new Map<string, ScopedThreadRef>();

  function accept(file: AssistantAudio, target: ScopedThreadRef | null) {
    let adopted = false;
    try {
      if (target) {
        if (file.project) assigned.set(file.id, target);
        adopted = store.adopt(target, file);
      }
    } catch {
      // The inbox still owns the receipt, even if the move succeeded.
    }
    try {
      if (!inbox.finishAssistantAudio(file.id, file.token, adopted) || !adopted) return false;
      assigned.delete(file.id);
      return true;
    } catch {
      // The native bridge releases its outstanding claims on teardown.
      return false;
    }
  }

  const known = (file: AssistantAudio) => store.get(file.id) ?? assigned.get(file.id);

  async function scan(destination: ProjectRecovery | null) {
    const ready = () => !destination || (project === destination && destination.ready());
    if (!ready()) return true;
    const files = await inbox.recoverAssistantAudio(destination?.key ?? null);
    if (!files.length) return true;
    let target: ScopedThreadRef | null = null;
    let complete = true;
    try {
      if (destination && ready() && files.some((file) => !known(file))) {
        target = await destination.target();
      }
    } finally {
      for (const file of files) {
        const ref = destination
          ? ready() && file.project === destination.key
            ? (known(file) ?? target)
            : null
          : (file.target ?? null);
        if (!accept(file, ref)) complete = false;
      }
    }
    return complete;
  }

  // Coalesce mount, foreground and native notifications. A failed batch gets one local retry.
  function scanner(destination: () => ProjectRecovery | null, local: boolean) {
    let active: Promise<void> | null = null;
    let requested = false;
    return function request() {
      requested = true;
      active ??= Promise.resolve().then(async () => {
        try {
          while (requested) {
            requested = false;
            const current = destination();
            if (!local && !current) continue;
            if (!(await scan(current).catch(() => false)) && !requested) {
              await scan(current).catch(() => false);
            }
          }
        } finally {
          active = null;
        }
      });
      return active;
    };
  }
  const threads = scanner(() => null, true);
  const projects = scanner(() => project, false);
  return {
    threads,
    projects,
    attach(next: ProjectRecovery) {
      project = next;
      void projects();
      return () => {
        if (project === next) project = null;
      };
    },
    retain(file: AssistantAudio, target: ScopedThreadRef | null) {
      const adopted = accept(file, target);
      if (!adopted) void (file.target ? threads() : projects());
      return adopted;
    },
  };
}
