import * as PhoneSharing from "@t3tools/client-runtime/voice-controls/PhoneSharing";
import { sameThread } from "@t3tools/client-runtime/voice-controls/phoneShare";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PhoneDelivery, PhoneExchange } from "@t3tools/contracts/phoneControl";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Layer from "effect/Layer";
import * as Context from "effect/Context";
import type {
  androidVoiceOverlay,
  OverlayPhoneShareState,
  PhoneShareNativeState,
} from "./androidVoiceOverlay";

export interface AssistantLabels {
  title: string;
  stop: string;
  phrase: string;
  namedPhrase: string;
  failed: () => void;
}

interface PhoneShareSnapshot {
  readonly phase: OverlayPhoneShareState;
  readonly threadRef: ScopedThreadRef | null;
  readonly singleApp: boolean;
  readonly appPackage: string | null;
  readonly appLabel: string | null;
}

export const IDLE_SNAPSHOT: PhoneShareSnapshot = {
  phase: "off",
  threadRef: null,
  singleApp: false,
  appPackage: null,
  appLabel: null,
};

interface Ports<R, E> {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly runtime: Atom.AtomRuntime<R, E>;
  readonly id: () => string;
  readonly native: Pick<
    NonNullable<typeof androidVoiceOverlay>,
    | "startPhoneShare"
    | "stopPhoneShare"
    | "shareAssistant"
    | "phoneShared"
    | "phoneAction"
    | "invalidateReplies"
    | "pickPhoneShareApp"
    | "phoneShareState"
    | "openAccessibilitySettings"
    | "setAnnouncementDucking"
  > | null;
  readonly access: (ref: ScopedThreadRef) => ReturnType<PhoneSharing.Lease["access"]>;
  readonly listen: (
    listener: (event: PhoneShareNativeState) => void,
  ) => { remove(): void } | undefined;
  readonly exchange: (ref: ScopedThreadRef, input: PhoneExchange) => Promise<PhoneDelivery | null>;
  readonly duck: () => boolean;
  readonly watchDuck: (listener: (duck: boolean) => void) => () => void;
}

export function createPhoneSharing<R, E>(ports: Ports<R, E>) {
  const service = ports.runtime
    .atom(
      Effect.gen(function* () {
        const context = yield* Layer.build(PhoneSharing.layer);
        return Context.get(context, PhoneSharing.PhoneSharing);
      }),
    )
    .pipe(Atom.keepAlive);

  const events = Atom.make((get) => {
    const listener = ports.listen((event) => {
      screen.applyNativeState(event);
      media.applyNativeState(event);
    });
    get.addFinalizer(() => listener?.remove());
    return true;
  }).pipe(Atom.keepAlive);
  function ensureNativeSubscription() {
    ports.registry.get(events);
  }
  function createShareChannel(isAssistant: boolean) {
    let currentState: PhoneShareSnapshot = IDLE_SNAPSHOT;
    let activeLease: string | null = null;
    let activeRun = 0;
    let connectionEpoch = 0;
    let unmount: (() => void) | undefined;
    const listeners = new Set<() => void>();

    function publish(next: PhoneShareSnapshot) {
      if (
        currentState.phase === next.phase &&
        sameThread(currentState.threadRef, next.threadRef) &&
        (currentState.threadRef === null) === (next.threadRef === null) &&
        currentState.singleApp === next.singleApp &&
        currentState.appPackage === next.appPackage &&
        currentState.appLabel === next.appLabel
      ) {
        return;
      }
      currentState = next;
      for (const listener of listeners) listener();
    }

    function readChannel(state: PhoneShareNativeState) {
      return isAssistant
        ? {
            ...state,
            sharing: !!state.assistantLease,
            lease: state.assistantLease,
            singleApp: false,
            appPackage: null,
            appLabel: null,
          }
        : state;
    }

    function applyNativeState(event: PhoneShareNativeState) {
      const nativeState = readChannel(event);
      if (currentState.phase === "needsAccessibility") {
        if (nativeState.accessibilityEnabled) {
          publish(IDLE_SNAPSHOT);
        }
        return;
      }
      if (!activeLease) return;
      if (!nativeState.sharing || nativeState.lease !== activeLease) {
        void stopPhoneShareInternal();
        return;
      }
      if (currentState.phase === "reconnecting") return;
      publish({
        ...currentState,
        phase: nativeState.singleApp && !nativeState.appPackage ? "pickingApp" : "active",
        threadRef: currentState.threadRef,
        singleApp: nativeState.singleApp,
        appPackage: nativeState.appPackage,
        appLabel: nativeState.appLabel,
      });
    }

    async function stopPhoneShareInternal(ref?: ScopedThreadRef) {
      if (ref && currentState.threadRef && !sameThread(currentState.threadRef, ref)) return;
      const lease = activeLease;
      const owner = currentState.threadRef;
      activeRun++;
      activeLease = null;
      unmount?.();
      unmount = undefined;
      publish(IDLE_SNAPSHOT);
      if (lease) {
        await ports.native?.stopPhoneShare?.(lease).catch(() => undefined);
        if (owner) {
          await ports
            .exchange(owner, {
              kind: "stop",
              threadId: owner.threadId,
              lease,
              ...(isAssistant ? { assistant: true } : {}),
            })
            .catch(() => undefined);
        }
      }
    }

    async function startPhoneShareInternal(
      ref: ScopedThreadRef,
      singleApp = false,
      assistant?: AssistantLabels,
      automatic = false,
    ): Promise<void> {
      if (automatic && activeLease && sameThread(currentState.threadRef, ref)) return;
      ensureNativeSubscription();
      const native = ports.native;
      if (!native?.startPhoneShare || !native.phoneShared || !native.phoneAction) return;
      const initial = ports.access(ref);
      if (!initial.connected || !initial.authorized || !initial.connection) return;

      const other = isAssistant ? screen : media;
      const previous = other.getSnapshot().threadRef;
      const stopping = Promise.all([
        stopPhoneShareInternal(),
        previous && !sameThread(previous, ref) ? other.stop() : undefined,
      ]);
      const run = activeRun;
      await stopping;
      if (run !== activeRun) return;
      const lease = ports.id();
      let duck = ports.duck();
      const outcome = assistant
        ? (await native
            .shareAssistant?.(
              lease,
              assistant.title,
              assistant.stop,
              assistant.phrase,
              assistant.namedPhrase,
              duck,
            )
            .catch(() => false))
          ? "started"
          : "unavailable"
        : await native.startPhoneShare(lease, singleApp).catch(() => "unavailable");
      if (run !== activeRun) {
        if (outcome === "started") await native.stopPhoneShare?.(lease).catch(() => undefined);
        return;
      }
      if (outcome === "needs_accessibility") {
        publish({
          phase: "needsAccessibility",
          threadRef: ref,
          singleApp,
          appPackage: null,
          appLabel: null,
        });
        if (!automatic) await openAccessibilitySettingsInternal();
        return;
      }
      if (outcome !== "started") {
        assistant?.failed();
        return;
      }

      activeLease = lease;
      publish({
        phase: "reconnecting",
        threadRef: ref,
        singleApp,
        appPackage: null,
        appLabel: null,
      });

      const valid = () => run === activeRun && activeLease === lease;
      const poll: PhoneSharing.Lease = {
        target: ref,
        assistant: !!assistant,
        valid,
        epoch: () => connectionEpoch,
        access: () => ports.access(ref),
        owner: () => currentState.threadRef,
        shared: () => native.phoneShared!(lease).catch(() => false),
        invalidate: async () =>
          native.invalidateReplies
            ? native.invalidateReplies(lease).then(
                () => true,
                () => false,
              )
            : false,
        exchange: (kind, reply) =>
          ports.exchange(ref, {
            kind,
            threadId: ref.threadId,
            lease,
            ...(assistant ? { assistant: true } : {}),
            ...(reply ? { reply } : {}),
          }),
        action: (request) =>
          Effect.tryPromise({
            try: () => native.phoneAction!(lease, request),
            catch: (cause) => new PhoneSharing.PhoneActionFailed({ cause }),
          }).pipe(
            Effect.catchTags({ PhoneActionFailed: () => Effect.succeed("Stopped") }),
            Effect.map((result) => (typeof result === "string" ? { message: result } : result)),
          ),
        reconnecting: () => currentState.phase === "reconnecting",
        reconnect: () => publish({ ...currentState, phase: "reconnecting" }),
        async readActivation() {
          const event = await native.phoneShareState?.().catch(() => null);
          const state = event && readChannel(event);
          if (!state?.sharing || state.lease !== lease) return null;
          return () =>
            publish({
              ...currentState,
              phase: state.singleApp && !state.appPackage ? "pickingApp" : "active",
              appPackage: state.appPackage,
              appLabel: state.appLabel,
            });
        },
        watchMusic: () =>
          assistant
            ? ports.watchDuck((updated) => {
                if (!valid() || updated === duck) return;
                duck = updated;
                void native.setAnnouncementDucking?.(lease, updated).catch(() => undefined);
              })
            : () => {},
      };
      const leaseAtom = Atom.make((get) =>
        get.resultOnce(service).pipe(
          Effect.flatMap((service) => service.poll(poll)),
          Effect.ensuring(
            Effect.sync(() => {
              if (valid()) void stopPhoneShareInternal();
            }),
          ),
        ),
      ).pipe(Atom.setIdleTTL(0));
      const detach = ports.registry.mount(leaseAtom);
      if (valid()) unmount = detach;
      else detach();
    }

    function disconnected(ref: ScopedThreadRef) {
      if (!activeLease || !sameThread(currentState.threadRef, ref)) return;
      connectionEpoch++;
      if (isAssistant) void ports.native?.invalidateReplies?.(activeLease).catch(() => undefined);
      publish({ ...currentState, phase: "reconnecting" });
    }

    async function pickPhoneShareAppInternal(ref: ScopedThreadRef) {
      const lease = activeLease;
      if (!lease || !sameThread(currentState.threadRef, ref)) return;
      const picked = await ports.native?.pickPhoneShareApp?.(lease).catch(() => false);
      if (picked) {
        const state = await ports.native?.phoneShareState?.().catch(() => null);
        if (state) applyNativeState(state);
      }
    }

    async function openAccessibilitySettingsInternal() {
      ensureNativeSubscription();
      await ports.native?.openAccessibilitySettings?.().catch(() => false);
    }

    function subscribe(listener: () => void) {
      ensureNativeSubscription();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    function getSnapshot(): PhoneShareSnapshot {
      return currentState;
    }

    return {
      applyNativeState,
      subscribe,
      getSnapshot,
      disconnected,
      start: startPhoneShareInternal,
      stop: stopPhoneShareInternal,
      pick: pickPhoneShareAppInternal,
      open: openAccessibilitySettingsInternal,
    };
  }

  const screen = createShareChannel(false);
  const media = createShareChannel(true);

  return { screen, media };
}
