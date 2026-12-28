import type { CloudTtsCatalogVoice } from "@t3tools/contracts/cloudTtsCatalog";

const studioVoices = [
  ["Zephyr", "זפיר", "צליל בהיר"],
  ["Puck", "פאק", "נמרץ ועליז"],
  ["Charon", "כארון", "ענייני ומסביר"],
  ["Kore", "קורה", "יציב והחלטי"],
  ["Fenrir", "פנריר", "נלהב"],
  ["Leda", "לדה", "צעיר ורענן"],
  ["Orus", "אורוס", "יציב והחלטי"],
  ["Aoede", "אאודה", "קליל"],
  ["Callirrhoe", "קלירואה", "רגוע ונינוח"],
  ["Autonoe", "אוטונואה", "צליל בהיר"],
  ["Enceladus", "אנקלדוס", "אוורירי"],
  ["Iapetus", "יאפטוס", "צלול"],
  ["Umbriel", "אומבריאל", "רגוע ונינוח"],
  ["Algieba", "אלג׳יבה", "חלק וזורם"],
  ["Despina", "דספינה", "חלק וזורם"],
  ["Erinome", "ארינומה", "צלול"],
  ["Algenib", "אלג׳ניב", "מחוספס"],
  ["Rasalgethi", "רסאלגתי", "ענייני ומסביר"],
  ["Laomedeia", "לאומדיאה", "נמרץ ועליז"],
  ["Achernar", "אכרנר", "רך"],
  ["Alnilam", "אלנילאם", "יציב והחלטי"],
  ["Schedar", "שדר", "אחיד ומאוזן"],
  ["Gacrux", "גאקרוקס", "בוגר"],
  ["Pulcherrima", "פולכרימה", "ישיר"],
  ["Achird", "אכירד", "ידידותי"],
  ["Zubenelgenubi", "זובנלגנובי", "נינוח ולא רשמי"],
  ["Vindemiatrix", "וינדמיאטריקס", "עדין"],
  ["Sadachbia", "סאדכביה", "תוסס"],
  ["Sadaltager", "סאדאלטאגר", "משדר בקיאות"],
  ["Sulafat", "סולאפאט", "חם"],
] as const;

export const geminiVoices: ReadonlyArray<CloudTtsCatalogVoice> = studioVoices.map(
  ([id, name, description]) => ({ id, name, description }),
);
