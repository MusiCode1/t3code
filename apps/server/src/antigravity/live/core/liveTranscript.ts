/**
 * Pure parsers for Antigravity Live's transcript.jsonl handoffs and voice_chats/<id>.json.
 * No I/O, clocks, or provider wiring — everything enters and leaves as plain values.
 */

export interface VoiceHandoffTurn {
  readonly stepIndex: number;
  readonly userText: string;
  readonly startedAt: string | undefined;
  readonly bodyJsonl: string;
  readonly status: "running" | "completed" | "interrupted";
}

export interface VoiceChatSegment {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

interface RawTranscriptStep {
  readonly step_index?: unknown;
  readonly type?: unknown;
  readonly status?: unknown;
  readonly created_at?: unknown;
  readonly content?: unknown;
  readonly tool_calls?: unknown;
}

const NON_TOOL_RESULT_TYPES = new Set([
  "USER_INPUT",
  "SYSTEM_MESSAGE",
  "PLANNER_RESPONSE",
  "ERROR_MESSAGE",
  "CHECKPOINT",
]);

const RUNNING_STATUSES = new Set(["RUNNING", "PENDING", "IN_PROGRESS"]);

function parseStepLine(line: string): RawTranscriptStep | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as RawTranscriptStep)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Highest `step_index` already present before a voice call starts, or -1 if none. */
export function maxTranscriptStepIndex(jsonl: string): number {
  let max = -1;
  for (const line of jsonl.split("\n")) {
    const step = parseStepLine(line);
    if (typeof step?.step_index === "number" && Number.isFinite(step.step_index)) {
      if (step.step_index > max) max = step.step_index;
    }
  }
  return max;
}

/**
 * Extracts the user's spoken request from a voice handoff `USER_INPUT` envelope.
 * Prefers the latest `user: "..."` line inside `<talker_agent_context>`.
 */
export function extractHandoffUserText(content: string): string {
  const openTag = "<talker_agent_context>";
  const closeTag = "</talker_agent_context>";
  const open = content.indexOf(openTag);
  if (open !== -1) {
    const start = open + openTag.length;
    const close = content.indexOf(closeTag, start);
    const body = content.slice(start, close === -1 ? undefined : close);
    let latestUser: string | undefined;
    for (const rawLine of body.split(/\r?\n/u)) {
      const match = /^\[[^\]]+\]\s+user:\s+"([\s\S]*)"\s*$/u.exec(rawLine.trim());
      if (match !== null) {
        const text = match[1]!.replace(/\\"/gu, '"').replace(/\\\\/gu, "\\").trim();
        if (text.length > 0) latestUser = text;
      }
    }
    if (latestUser !== undefined) return latestUser;
  }
  const stripped = content
    .replace(/<voice_instructions>[\s\S]*?<\/voice_instructions>/gu, "")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gu, "")
    .replace(/<\/?USER_REQUEST>/gu, "")
    .trim();
  return stripped.length > 0 ? stripped : "Voice request";
}

function classifyTurnStatus(
  bodySteps: ReadonlyArray<RawTranscriptStep>,
  closedByNextTurn: boolean,
  finalize: boolean,
): VoiceHandoffTurn["status"] {
  let pendingTools = 0;
  let lastMeaningful: RawTranscriptStep | undefined;
  let hasRunningStep = false;

  for (const step of bodySteps) {
    const type = typeof step.type === "string" ? step.type : "";
    if (type === "CHECKPOINT" || type === "SYSTEM_MESSAGE") continue;
    const status = typeof step.status === "string" ? step.status.trim().toUpperCase() : "";
    if (type === "PLANNER_RESPONSE") {
      const toolCalls = Array.isArray(step.tool_calls) ? step.tool_calls.length : 0;
      pendingTools = toolCalls;
      hasRunningStep = RUNNING_STATUSES.has(status);
      lastMeaningful = step;
      continue;
    }
    if (type === "ERROR_MESSAGE") {
      pendingTools = 0;
      hasRunningStep = RUNNING_STATUSES.has(status);
      lastMeaningful = step;
      continue;
    }
    if (!NON_TOOL_RESULT_TYPES.has(type)) {
      if (pendingTools > 0 && !RUNNING_STATUSES.has(status)) {
        pendingTools -= 1;
      }
      hasRunningStep = RUNNING_STATUSES.has(status);
      lastMeaningful = step;
    }
  }

  const lastType = typeof lastMeaningful?.type === "string" ? lastMeaningful.type : "";
  const lastStatus =
    typeof lastMeaningful?.status === "string" ? lastMeaningful.status.trim().toUpperCase() : "";
  const lastToolCalls = Array.isArray(lastMeaningful?.tool_calls)
    ? lastMeaningful.tool_calls.length
    : 0;

  const naturallyComplete =
    pendingTools === 0 &&
    !hasRunningStep &&
    ((lastType === "PLANNER_RESPONSE" && lastStatus === "DONE" && lastToolCalls === 0) ||
      (lastType === "ERROR_MESSAGE" && lastStatus === "DONE"));

  if (naturallyComplete) return "completed";
  if (closedByNextTurn || finalize) {
    return pendingTools > 0 || hasRunningStep ? "interrupted" : "completed";
  }
  return "running";
}

/** Splits steps added after `baselineStepIndex` into ordered voice-handoff turns. */
export function splitVoiceHandoffTurns(
  jsonl: string,
  baselineStepIndex: number,
  finalize: boolean,
): ReadonlyArray<VoiceHandoffTurn> {
  const rawTurns: Array<{
    readonly stepIndex: number;
    readonly userText: string;
    readonly startedAt: string | undefined;
    readonly bodyLines: Array<string>;
    readonly bodySteps: Array<RawTranscriptStep>;
  }> = [];

  for (const line of jsonl.split("\n")) {
    const step = parseStepLine(line);
    if (step === undefined) continue;
    if (typeof step.step_index !== "number" || step.step_index <= baselineStepIndex) continue;
    const type = typeof step.type === "string" ? step.type : "";
    if (type === "USER_INPUT") {
      const content = typeof step.content === "string" ? step.content : "";
      rawTurns.push({
        stepIndex: step.step_index,
        userText: extractHandoffUserText(content),
        startedAt: typeof step.created_at === "string" ? step.created_at : undefined,
        bodyLines: [],
        bodySteps: [],
      });
      continue;
    }
    const current = rawTurns[rawTurns.length - 1];
    if (current === undefined) continue;
    current.bodyLines.push(line);
    current.bodySteps.push(step);
  }

  return rawTurns.map((turn, index) => ({
    stepIndex: turn.stepIndex,
    userText: turn.userText,
    startedAt: turn.startedAt,
    bodyJsonl: turn.bodyLines.join("\n"),
    status: classifyTurnStatus(turn.bodySteps, index < rawTurns.length - 1, finalize),
  }));
}

interface RawVoiceChatFile {
  readonly chats?: ReadonlyArray<{
    readonly lines?: ReadonlyArray<{
      readonly role?: unknown;
      readonly text?: unknown;
      readonly spokenChars?: unknown;
    }>;
  }>;
}

function parseVoiceChatFile(
  raw: string,
): ReadonlyArray<NonNullable<RawVoiceChatFile["chats"]>[number]> {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return [];
    const chats = (parsed as RawVoiceChatFile).chats;
    return Array.isArray(chats) ? chats : [];
  } catch {
    return [];
  }
}

/** Number of completed/open voice chats already recorded before this call starts. */
export function countVoiceChats(raw: string): number {
  return parseVoiceChatFile(raw).length;
}

// Matches VoiceTranscript.ts normalization so adopted handoffs never double-post as chat lines.
function normalizeSpokenKey(text: string): string {
  return text
    .trim()
    .slice(0, 8_000)
    .replace(/[,،.!?…;:。！？]+(?=\s|$)/gu, "")
    .replace(/\s+/gu, " ");
}

/**
 * Extracts spoken transcript segments added since `priorChatCount`, skipping user lines
 * already adopted as handoff runs so chat history has no duplicates.
 */
export function voiceChatSegments(input: {
  readonly raw: string;
  readonly priorChatCount: number;
  readonly adoptedUserTexts: ReadonlyArray<string>;
}): ReadonlyArray<VoiceChatSegment> {
  const chats = parseVoiceChatFile(input.raw);
  const start = Math.max(0, input.priorChatCount);
  const remainingAdopted = input.adoptedUserTexts.map(normalizeSpokenKey);
  const segments: Array<VoiceChatSegment> = [];

  for (let chatIndex = start; chatIndex < chats.length; chatIndex += 1) {
    const lines = chats[chatIndex]?.lines;
    if (!Array.isArray(lines)) continue;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      const role = typeof line?.role === "string" ? line.role : "";
      const rawText = typeof line?.text === "string" ? line.text.trim() : "";
      if (rawText.length === 0) continue;

      if (role === "ROLE_USER") {
        const key = normalizeSpokenKey(rawText);
        const adoptedIndex = remainingAdopted.indexOf(key);
        if (adoptedIndex !== -1) {
          remainingAdopted.splice(adoptedIndex, 1);
          continue;
        }
        segments.push({ id: `chat:${chatIndex}:${lineIndex}`, role: "user", text: rawText });
        continue;
      }

      if (role === "ROLE_VOICE") {
        let text = rawText;
        if (typeof line?.spokenChars === "number" && Number.isFinite(line.spokenChars)) {
          const spoken = Math.trunc(line.spokenChars);
          if (spoken <= 0) continue;
          if (spoken < text.length) {
            text = `${text.slice(0, spoken).trimEnd()}…`;
          }
        }
        segments.push({ id: `chat:${chatIndex}:${lineIndex}`, role: "assistant", text });
      }
    }
  }

  return segments;
}
