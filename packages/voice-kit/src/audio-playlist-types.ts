import type { OrderKey } from "./tts-queue"

export interface SegmentOwner {
  readonly schedulesTts?: boolean
  preparePending?(segmentId: string): void
  refetch(segmentId: string): void
  /** הפלייליסט זרק את החוצץ / ה-fetch ננטש — המצב שאצלך התיישן. */
  invalidate(segmentId: string): void
}

/**
 * ─── slice playback-skip-telemetry ───
 * **למה סגמנט לא נשמע.** בלי זה `state === "skipped"` אומר *ש*דולג ולא *למה*,
 * ושלושה באגים שונים לגמרי נראים אותו הדבר.
 *
 * 🔴 העיקרון: **השמטה חייבת להיות החלטה, לא היעדר החלטה.** לפני הסלייס הזה
 * יתום מאחורי ה-cursor פשוט נשאר `ready` לנצח — איש לא ויתר עליו, הלולאה רק
 * לא חזרה אליו. אירוע שלא קורה אי-אפשר לתעד, ולכן הוספת שדה לבדה לא הספיקה.
 */
export type SkipReason =
  /** ממוין לפני מה שכבר נוגן, והלולאה חנתה. **הבאג שדווח 23/08.** */
  | "orphan-behind-cursor"
  /** לא חזר מה-TTS בתוך `reserveTimeoutMs`. **הפיך** — `markReady` על `reconsiderable`. */
  | "reserve-timeout"
  /** stop()/cancel קטע אותו. */
  | "cancelled"
  /** invalidate/refetch הפך אותו למיושן. */
  | "invalidated"

export type PlaylistItemState =
  | "reserved"
  | "loading"
  | "ready"
  | "playing"
  | "done"
  | "error"
  | "skipped"

export type PlaylistItem = {
  orderKey: OrderKey
  segmentId: string
  state: PlaylistItemState
  /** A4: מזהה הבועה שממנה נגזר הסגמנט. מאפשר jumpToBubble + on-demand TTS. */
  bubbleId: string
  /**
   * nav-retain: thunk לסינתוז-מחדש.
   * נקרא כש-item נמצא ב-reserved ללא fetch חי (דולג ב-skip-cancel, נכשל).
   * owner מעביר אותו ב-reserve(); מייצר stream→prepareSegment→markReady/markError.
   */
  owner?: SegmentOwner
  /** דור fetch — נקבע לפני refetch; markReady מיושן אם invalidate הקדים. */
  fetchEpoch?: number
  /**
   * nav-retain fix: אמת רק כשה-item **נזרק** (skip-cancel) או נכשל וצריך סינתוז-מחדש.
   * item שנוצר ב-reserve() רגיל (זרם חי) — הדגל כבוי; ה-fetch החי מגיע דרך Speaker.
   * בלי הדגל, ה-#playLoop היה קורא refetch() על כל item רגיל → סופת-fetch → קקפוניה/שקט.
   */
  needsRefetch?: boolean
  /** ─── skip-telemetry ─── למה דולג. `undefined` ⇔ לא דולג. */
  skipReason?: SkipReason
  skippedAt?: number
  /**
   * ‏`reserve-timeout` בלבד: הפריט **מועמד לאיסוף** אם יחזור.
   * זה מה שהופך את קיצור ה-timeout ל-6ש' לזול — דילוג הוא כבר לא סופי.
   */
  reconsiderable?: boolean
}

export type AudioPlaylistTransport = "playing" | "paused" | "stopped"
