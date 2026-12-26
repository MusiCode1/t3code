import { File, Paths } from "expo-file-system";
import { uuidv4 } from "../../lib/uuid";
import { ReadAloudFailure, validateReadAloudMp3 } from "./readAloudFailure";

import { validateReadAloudWav } from "./voiceCatalogWav";

export function writeReadAloudAudioFile(bytes: Uint8Array, extension: "mp3" | "wav") {
  if (extension === "wav") validateReadAloudWav(bytes);
  else validateReadAloudMp3(bytes);
  const file = new File(Paths.cache, `t3-read-aloud-${uuidv4()}.${extension}`);
  const remove = () => {
    try {
      if (file.exists) file.delete();
    } catch {}
  };
  try {
    file.write(bytes);
  } catch {
    remove();
    throw new ReadAloudFailure("cache");
  }
  return {
    uri: file.uri,
    exists: () => file.exists,
    remove: () => {
      if (file.exists) file.delete();
    },
  };
}
