import { RegistryContext } from "@effect/atom-react";
import { UiLanguageProvider } from "./UiLanguageProvider";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppearancePreferencesProvider } from "./features/settings/appearance/AppearancePreferencesProvider";
import { appAtomRegistry } from "./state/atom-registry";
import { AssistantSurface } from "./features/voice-controls/assistant/AssistantSurface";

export function AssistantVoice() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <AppearancePreferencesProvider>
        <UiLanguageProvider>
          <I18nProvider>
            <AssistantSurface />
          </I18nProvider>
        </UiLanguageProvider>
      </AppearancePreferencesProvider>
    </RegistryContext.Provider>
  );
}
