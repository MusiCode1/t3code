import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { INTERFACE_LANGUAGES } from "@t3tools/client-runtime/i18n";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

vi.mock("expo-sqlite", () => ({}));
vi.mock("expo-secure-store", () => ({}));

import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

describe("saved interface language", () => {
  it.effect.each(INTERFACE_LANGUAGES.map((entry) => entry.value))(
    "restores %s after creating a new preferences store",
    (language) =>
      Effect.gen(function* () {
        let saved: MobileDatabase.StoredPreferencesJson | null = {
          payload: JSON.stringify({ interfaceLanguage: language, language: "en" }),
          updatedAt: 1,
        };
        const dependencies = Layer.mergeAll(
          Layer.mock(MobileDatabase.MobileDatabase)({
            readAhead: () => {},
            cacheRevision: () => 0,
            clearCount: () => 0,
            loadPreferencesJson: Effect.sync(() =>
              saved === null ? Option.none() : Option.some(saved),
            ),
            savePreferencesJson: (payload, updatedAt) =>
              Effect.sync(() => {
                saved = { payload, updatedAt };
              }),
          }),
          Layer.mock(MobileSecureStorage.MobileSecureStorage)({
            getItem: () => Effect.succeed(null),
            removeItem: () => Effect.void,
          }),
        );
        yield* Effect.gen(function* () {
          const first = yield* MobilePreferences.MobilePreferencesStore.pipe(
            Effect.provide(MobilePreferences.layer),
          );
          expect(yield* first.load).toMatchObject({ interfaceLanguage: language, language });
          yield* first.savePatch({ language: "en", interfaceDirection: "rtl" });
          expect(yield* first.load).toMatchObject({
            interfaceLanguage: "en",
            language: "en",
            interfaceDirection: "rtl",
          });
          yield* first.update(() => ({ language }));
          expect(yield* first.load).toMatchObject({
            interfaceLanguage: language,
            language,
            interfaceDirection: "rtl",
          });
          yield* first.savePatch({ interfaceLanguage: language, interfaceDirection: "auto" });
          const reopened = yield* MobilePreferences.MobilePreferencesStore.pipe(
            Effect.provide(MobilePreferences.layer),
          );
          expect(yield* reopened.load).toMatchObject({
            interfaceLanguage: language,
            language,
            interfaceDirection: "auto",
          });
        }).pipe(Effect.provide(dependencies));
      }),
  );
});

it.effect("reopens environment grouping with legacy filters and independent shelf state", () =>
  Effect.gen(function* () {
    const filters = { environmentId: null, projectKey: "github.com/example/demo" };
    const installed = {
      primaryVoiceButton: null,
      assistantProject: null,
      assistantQuiet: 1500,
      assistantLocked: false,
      keepScreenOn: true,
      readAloudMusicMode: "pause",
      readAloudPlayback: { speed: 1.25, backgroundPlayback: false, skipCodeBlocks: true },
      voiceCatalogSelections: { host: { provider: "off", voice: "", model: "" } },
    };
    let saved = {
      payload: JSON.stringify({ ...installed, readModeThread: null, threadListFilters: filters }),
      updatedAt: 1,
    };
    const dependencies = Layer.mergeAll(
      Layer.mock(MobileDatabase.MobileDatabase)({
        readAhead: () => {},
        cacheRevision: () => 0,
        clearCount: () => 0,
        loadPreferencesJson: Effect.sync(() => Option.some(saved)),
        savePreferencesJson: (payload, updatedAt) =>
          Effect.sync(() => {
            saved = { payload, updatedAt };
          }),
      }),
      Layer.mock(MobileSecureStorage.MobileSecureStorage)({
        getItem: () => Effect.succeed(null),
        removeItem: () => Effect.void,
      }),
    );
    const loadStore = MobilePreferences.MobilePreferencesStore.pipe(
      Effect.provide(MobilePreferences.layer.pipe(Layer.provide(dependencies))),
    );
    const store = yield* loadStore;
    const initial = yield* store.load;
    expect(initial).toMatchObject({ threadListFilters: filters });
    expect(initial).not.toHaveProperty("readModeThread");
    expect(initial.threadListActiveCollapsedScopes).toBeUndefined();
    const a = EnvironmentId.make("a");
    const b = EnvironmentId.make("b");
    const grouping = { order: [b, a], collapsed: [b], snoozedExpanded: [b], settledExpanded: [a] };
    yield* store.savePatch({
      sidebarEnvironmentGroupingEnabled: false,
      threadListEnvironmentGrouping: grouping,
      threadListActiveCollapsedScopes: [null, a],
    });
    const reopened = yield* loadStore;
    expect(yield* reopened.load).toMatchObject({
      ...installed,
      threadListFilters: filters,
      sidebarEnvironmentGroupingEnabled: false,
      threadListEnvironmentGrouping: grouping,
      threadListActiveCollapsedScopes: [null, a],
    });
  }),
);
