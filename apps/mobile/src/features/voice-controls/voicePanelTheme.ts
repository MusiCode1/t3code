import type { VoiceTone } from "@t3tools/client-runtime/voice-controls/voiceState";

export interface VoiceToneColors {
  readonly solid: string;
  readonly bg: string;
}

export interface VoicePanelPalette {
  readonly page: string;
  readonly surface: string;
  readonly text: string;
  readonly muted: string;
  readonly soft: string;
  readonly press: string;
  readonly ink: string;
  readonly onInk: string;
  readonly stop: string;
  readonly track: string;
  readonly pale: string;
  readonly onPale: string;
  readonly callGo: string;
  readonly onSolid: string;
  readonly disabledIcon: string;
  readonly halo: string;
  readonly tones: Record<VoiceTone, VoiceToneColors>;
}

const LIGHT_PALETTE: VoicePanelPalette = {
  page: "#fcfcfc",
  surface: "#ffffff",
  text: "#27272a",
  muted: "#63636c",
  soft: "#efeff1",
  press: "#dfdfe3",
  ink: "#27272a",
  onInk: "#ffffff",
  stop: "#cf2233",
  track: "#dedee3",
  pale: "#f6dfe1",
  onPale: "rgba(207, 34, 51, 0.44)",
  callGo: "#0b7857",
  onSolid: "#ffffff",
  disabledIcon: "rgba(39, 39, 42, 0.26)",
  halo: "rgba(207, 34, 51, 0.26)",
  tones: {
    idle: { solid: "#6b6b75", bg: "#f0f0f2" },
    rec: { solid: "#cf2233", bg: "#fde2e3" },
    work: { solid: "#2a62cc", bg: "#dfe9fe" },
    speak: { solid: "#6243c7", bg: "#e8e0ff" },
    need: { solid: "#a65f00", bg: "#ffe8bf" },
    listen: { solid: "#0b7857", bg: "#d2f2e3" },
  },
};

const DARK_PALETTE: VoicePanelPalette = {
  page: "#0a0a0a",
  surface: "#38383d",
  text: "#f5f5f5",
  muted: "#a6a6ae",
  soft: "#232327",
  press: "#35353b",
  ink: "#f5f5f5",
  onInk: "#1b1b1f",
  stop: "#d93444",
  track: "#3a3a40",
  pale: "#3a1c22",
  onPale: "rgba(255, 141, 149, 0.50)",
  callGo: "#0b7857",
  onSolid: "#1f1b33",
  disabledIcon: "rgba(245, 245, 245, 0.26)",
  halo: "rgba(217, 52, 68, 0.26)",
  tones: {
    idle: { solid: "#b4b4bd", bg: "#1c1c1f" },
    rec: { solid: "#ff8d95", bg: "#642330" },
    work: { solid: "#9cc3ff", bg: "#21427a" },
    speak: { solid: "#cdbcff", bg: "#4b3d86" },
    need: { solid: "#ffcb70", bg: "#64480f" },
    listen: { solid: "#7fe6c2", bg: "#1d5142" },
  },
};

function parseHex(hex: string): readonly [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function mixHex(fg: string, bg: string, ratio: number): string {
  const [r1, g1, b1] = parseHex(fg);
  const [r2, g2, b2] = parseHex(bg);
  const inv = 1 - ratio;
  const r = Math.round(r1 * ratio + r2 * inv);
  const g = Math.round(g1 * ratio + g2 * inv);
  const b = Math.round(b1 * ratio + b2 * inv);
  return `rgb(${r}, ${g}, ${b})`;
}

export function voicePanelPalette(dark: boolean): VoicePanelPalette {
  return dark ? DARK_PALETTE : LIGHT_PALETTE;
}

export function voicePanelSurface(palette: VoicePanelPalette, tone: VoiceTone, tinted: boolean) {
  if (!tinted) {
    return {
      background: palette.page,
      soft: palette.soft,
      track: palette.track,
    };
  }
  const background = mixHex(palette.tones[tone].bg, palette.page, 0.66);
  return {
    background,
    soft: mixHex(palette.surface, palette.tones[tone].bg, 0.84),
    track: mixHex(palette.tones[tone].solid, palette.tones[tone].bg, 0.26),
  };
}
