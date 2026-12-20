// Metro can bundle every catalog while evaluating only the requested locale.
const catalogs: Readonly<Record<string, () => Record<string, unknown>>> = {
  es: () => require("./translations/es.json"),
  zh: () => require("./translations/zh.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  fr: () => require("./translations/fr.json"),
  de: () => require("./translations/de.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
  pl: () => require("./translations/pl.json"),
  he: () => require("./translations/he.json"),
  ar: () => require("./translations/ar.json"),
  fa: () => require("./translations/fa.json"),
};

export function gatewayAuthCatalog(locale: string) {
  return Object.hasOwn(catalogs, locale) ? (catalogs[locale]?.() ?? {}) : {};
}
