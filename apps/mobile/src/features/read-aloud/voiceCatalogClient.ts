import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts/readAloud";
import { readAloudController } from "./playback";
import { playbackSettings, type VoiceCatalogSelection } from "./voiceCatalogSelection";

export { loadVoiceCatalog, setVoiceCatalogKey } from "./voiceCatalogTransport";

export function readVoiceCatalogSample(
  prepared: PreparedConnection,
  selection: VoiceCatalogSelection,
  text: string,
  speed: number,
  locale?: string,
) {
  void readAloudController.start("preview", text, {
    ...playbackSettings(
      prepared.environmentId,
      {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        speed,
        backgroundPlayback: false,
        ...(locale ? { language: locale } : {}),
      },
      selection,
    ),
    previewConnection: prepared,
  });
}
