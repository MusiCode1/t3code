import { resolveLocaleSelection } from "@t3tools/client-runtime/locales";
import { readSystemLocales } from "./systemLocales";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

/** The catalog and number format for the saved `language`; unset means English. */
export const savedLanguageLocales = (language: string | undefined) =>
  resolveLocaleSelection(
    language ?? DEFAULT_LOCALE,
    readSystemLocales(),
    SUPPORTED_LOCALES,
    DEFAULT_LOCALE,
  );
