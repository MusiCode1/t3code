// Metro can bundle every catalog while evaluating only the requested locale.
const catalogs: Readonly<Record<string, () => Promise<{ default: Record<string, unknown> }>>> = {
  es: () => import("./translations/es.json", { with: { type: "json" } }),
  zh: () => import("./translations/zh.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations/pt-BR.json", { with: { type: "json" } }),
  fr: () => import("./translations/fr.json", { with: { type: "json" } }),
  de: () => import("./translations/de.json", { with: { type: "json" } }),
  ja: () => import("./translations/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations/ko.json", { with: { type: "json" } }),
  ru: () => import("./translations/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations/sv.json", { with: { type: "json" } }),
  pl: () => import("./translations/pl.json", { with: { type: "json" } }),
  he: () => import("./translations/he.json", { with: { type: "json" } }),
  ar: () => import("./translations/ar.json", { with: { type: "json" } }),
  fa: () => import("./translations/fa.json", { with: { type: "json" } }),
};

export async function gatewayAuthCatalog(locale: string) {
  return (await catalogs[locale]?.())?.default ?? {};
}
