# T3 Code — הפורק הקהילתי (MusiCode1)

פורק מודולרי של [T3 Code](https://github.com/pingdotgg/t3code), בנוי מעל בסיס ה־RTL והתרגומים של [ttv20/t3code](https://github.com/ttv20/t3code) (עברית, ערבית ופרסית).

- [הורדות וגרסאות (GitHub Releases)](https://github.com/MusiCode1/t3code/releases)
- [קטלוג המודולים הטכני (FEATURES.md)](../docs/fork/FEATURES.md)
- [ה־README של בסיס ה־RTL ושל T3 Code המקורי](../README.md)

כל פיצ'ר בפורק מנוהל כמודול עצמאי עם מניפסט בעלות ב־`fork/registry/`, בדיקות גבולות ב־CI ותקרות שינוי מול upstream כדי לשמור על שדרוגים נקיים.

## פיצ'רים ומודולים יציבים (`fork/main`)

### קול והקראה

- **שיחה קולית חיה** ([`realtime-voice`](../fork/registry/realtime-voice.json)) — שיחות קול דו־כיווניות בזמן אמת דרך WebRTC (ל־Codex) ו־PCM WebSocket (ל־Antigravity), כולל העברת תור וניתוב אודיו בשרת.
- **הקראה רציפה בענן** ([`read-aloud-tts`](../fork/registry/read-aloud-tts.json)) — קטלוג קולות בענן, סינתזת דיבור ב־Gemini, הזרמת MP3/WAV, התאמת פרומפטים והקראה רציפה בשיהוי נמוך.
- **עוזר קולי באנדרואיד** ([`android-assistant`](../fork/registry/android-assistant.json)) — פקדי קול צפים באנדרואיד, שילוב כ־Digital Assistant, התאוששות הקלטות ושליטה מכפתורי מדיה.
- **השארת מסך ער** ([`screen-wake-lock`](../fork/registry/screen-wake-lock.json)) — מניעת כיבוי מסך בזמן הקראה, שיחה קולית חיה או לפי העדפת המשתמש.

### גישה מאובטחת, שערים וריבוי סביבות

- **אימות מאחורי שער (Gateway Auth)** ([`gateway-auth`](../fork/registry/gateway-auth.json)) — התחברות דרך Cloudflare Access, תעודות לקוח mTLS ותעבורת HTTP/WebSocket/WebView מאומתת בשרת, בווב, בדסקטופ ובאנדרואיד.
- **גישת MCP Apps מאחורי שער** ([`mcp-apps-access`](../fork/registry/mcp-apps-access.json)) — מכונת מצבים משותפת והודעות ממשק לטעינת MCP Apps ו־WebViews דרך שערים מאומתים בווב, במובייל וב־mobile-nitro.
- **קישור סביבות דרך שער** ([`peer-link-gateway`](../fork/registry/peer-link-gateway.json)) — מאפשר לקישורי סביבה־לסביבה (peer links), אישורי CLI ובחירת סביבות לעבור דרך נתיבים מוגני שער.
- **דפדפן מרוחק (CDP)** ([`remote-browser`](../fork/registry/remote-browser.json)) — חיבור תצוגת Preview ורינדור HTML ל־Chrome מרוחק דרך CDP, כולל גילוי לשוניות ותפריט לשוניות בלקוח.

### חוויית שימוש, ארגון ושליטה

- **קיבוץ שיחות לפי סביבה** ([`environment-grouping`](../fork/registry/environment-grouping.json)) — ארגון רשימות השיחות בווב ובמובייל לפי סביבה, עם מדפים מתקפלים וסידור מותאם אישית.
- **שליטה במכשיר אנדרואיד** ([`phone-control`](../fork/registry/phone-control.json)) — ערכת כלי MCP לפעולות במכשיר אנדרואיד (התראות, אפליקציות, מדיה והודעות), עם שער בטיחות בצד השרת שדורש תור אנושי חדש לפני שליחת תגובה.
- **כותרות ותקצירי כלים** ([`tool-titles`](../fork/registry/tool-titles.json)) — סיכום קריא של פעילות כלי Claude ביומן העבודה.
- **הקרנת אירועי שיחה** ([`thread-applications`](../fork/registry/thread-applications.json)) — הקרנת אירועי שיחה ודלתאות טקסט לעובדות יישום משותפות לצרכנים כמו מנוע ההקראה.

### הפצה ותשתית הפורק

- **בניית Bun AOT ל־Linux** ([`bun-aot`](../fork/registry/bun-aot.json)) — בנייה, אימות, התקנה ועדכון של ארכיוני CLI עצמאיים ל־Linux x64 עם Bun AOT.
- **בסיס העברית** ([`rtl-base`](../fork/registry/rtl-base.json)) — עברית, תצוגה מימין לשמאל, התראות במובייל והתאמות להפצה שמקורן בפורק העברית.
- **תשתית הפורק וסנכרון** ([`fork-infra`](../fork/registry/fork-infra.json)) — היסטוריית מיגרציות, רישום RPC, אריזה, סנכרון אוטומטי מ־upstream, מרשם מודולים ובדיקות CI.

## מודולים ניסיוניים

פיצ'רים לא בשלים נשארים בענפי `feature/*` נפרדים ולא ממוזגים ל־`fork/main` עד להבשלה מלאה:

- **בידוד סנדבוקס (OpenShell)** ([`openshell-sandbox`](../fork/registry/openshell-sandbox.json)) — מפותח בענף `feature/openshell-sandbox`. ב־`fork/main` נשמרת רק מיגרציית ההיסטוריה `001_SandboxPermissions.ts` לתאימות בסיסי נתונים קיימים.

## התקנה מהירה (CLI ושרת)

התקנת גרסת nightly מהפורק (Linux / macOS):

```sh
curl -fsSL https://raw.githubusercontent.com/MusiCode1/t3code/fork/main/scripts/install.sh | T3CODE_CHANNEL=nightly sh
```

להתקנת ארכיון **Bun AOT** ב־Linux x64:

```sh
curl -fsSL https://raw.githubusercontent.com/MusiCode1/t3code/fork/main/scripts/install.sh | T3CODE_RUNTIME=bun-aot T3CODE_CHANNEL=nightly sh
```

להתקנות דסקטופ ואנדרואיד ראו [GitHub Releases](https://github.com/MusiCode1/t3code/releases).

## מבנה הענפים

| ענף              | תפקיד                                                                 |
| ---------------- | --------------------------------------------------------------------- |
| `upstream/main`  | מראה לקריאה בלבד של `pingdotgg/t3code:main`                           |
| `upstream/rtl`   | מראה לקריאה בלבד של `ttv20/t3code:patched` (בסיס ה־RTL)               |
| `fork/main`      | ענף הפורק הראשי — מודולים יציבים ומאומתים בלבד                        |
| `sync/auto`      | ענף הכנה לסנכרון אוטומטי מ־`upstream/rtl` (מקודם רק אחרי מעבר CI מלא) |
| `feature/<name>` | פיצ'רים ניסיוניים מחוץ ל־`fork/main`                                  |

לפירוט המלא על מדיניות המודולים, כתיבת קוד חדש ותרומה לפורק ראו [docs/fork/FEATURES.md](../docs/fork/FEATURES.md).
