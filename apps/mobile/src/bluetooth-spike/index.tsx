import "../i18n/intl-polyfills";
import { resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import { registerRootComponent } from "expo";
import { GTProvider, initializeGT } from "gt-react-native";

import { readSystemLocales } from "../i18n/systemLocales";
import { BluetoothSpikeScreen } from "./BluetoothSpikeScreen.tsx";

const locales = ["en", "he"] as const;
initializeGT({
  defaultLocale: "en",
  locales: [...locales],
  loadTranslations: async (locale: string) =>
    locale === "he" ? require("../i18n/translations/he.json") : {},
});

function BluetoothSpikeApp() {
  const { catalogLocale } = resolveLocaleSelection("system", readSystemLocales(), locales, "en");
  return (
    <GTProvider locale={catalogLocale}>
      <BluetoothSpikeScreen />
    </GTProvider>
  );
}

registerRootComponent(BluetoothSpikeApp);
