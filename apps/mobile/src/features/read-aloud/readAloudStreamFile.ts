import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";
import { ReadAloudFailure } from "./readAloudFailure";
import type { ReadAloudStreamFile } from "./readAloudPlayback";

type AudioStreams = {
  hasReadAloudStream(uri: string): boolean;
  openReadAloudStream(): Promise<string>;
  appendReadAloudStream(uri: string, bytes: Uint8Array): Promise<void>;
  finishReadAloudStream(uri: string): Promise<void>;
  removeReadAloudStream(uri: string): Promise<void>;
};

export function readAloudStreamFileFactory(): (() => Promise<ReadAloudStreamFile>) | undefined {
  if (Platform.OS !== "android") return;
  const audio = requireOptionalNativeModule<Partial<AudioStreams>>("ExpoAudio");
  if (typeof audio?.openReadAloudStream !== "function") return;
  return async () => {
    try {
      const uri = await audio.openReadAloudStream!();
      return {
        uri,
        exists: () => audio.hasReadAloudStream?.(uri) ?? true,
        append: (bytes) => audio.appendReadAloudStream!(uri, bytes),
        finish: () => audio.finishReadAloudStream!(uri),
        remove: () => audio.removeReadAloudStream!(uri),
      };
    } catch {
      throw new ReadAloudFailure("cache");
    }
  };
}
