import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";

import type { RecordingFiles } from "./savedRecordings";

const directory = () => new Directory(Paths.document, "voice-recordings");
const manifest = (id: string) => new File(directory(), `${id}.json`);

const keptFile = (id: string, uri: string) =>
  new File(directory(), `${id}${new File(uri).extension}`);

function remove(file: File) {
  if (file.exists) file.delete();
}

export const recordingFiles: RecordingFiles = {
  inboxAssistant(uri) {
    if (!uri.includes("/inbox-")) return undefined;
    try {
      const file = new File(uri);
      if (file.parentDirectory.uri !== directory().uri || !file.name.startsWith("inbox-"))
        return undefined;
      const data: unknown = JSON.parse(manifest(file.name.slice(0, -4)).textSync());
      if (
        data &&
        typeof data === "object" &&
        "wakeWord" in data &&
        typeof data.wakeWord === "string" &&
        data.wakeWord.length > 0 &&
        data.wakeWord.length <= 48
      )
        return { wakeWord: data.wakeWord };
    } catch {
      // Older recordings can lack a readable inbox manifest.
    }
    return {};
  },
  manifests() {
    if (Platform.OS !== "android" || !directory().exists) return [];
    return directory()
      .list()
      .flatMap((entry) =>
        entry instanceof File && !entry.name.startsWith("inbox-") && entry.name.endsWith(".json")
          ? [{ id: entry.name.slice(0, -".json".length), json: entry.textSync() }]
          : [],
      );
  },
  writeManifest(id, json) {
    directory().create({ intermediates: true, idempotent: true });
    const staged = new File(directory(), `${id}.tmp`);
    staged.create({ overwrite: true });
    staged.writeSync(json);
    staged.moveSync(manifest(id), { overwrite: true });
  },
  deleteManifest: (id) => remove(manifest(id)),
  audio(id, uri) {
    const file = [new File(uri), keptFile(id, uri)].find((candidate) => candidate.exists);
    return file ? { uri: file.uri, bytes: file.size, modifiedAt: file.lastModified } : null;
  },
  keepAudio(id, uri) {
    directory().create({ intermediates: true, idempotent: true });
    const source = new File(uri);
    const kept = keptFile(id, uri);
    const pending = source.name.startsWith("inbox-") ? manifest(source.name.slice(0, -4)) : null;
    if (kept.uri !== source.uri) source.moveSync(kept, { overwrite: true });
    if (pending) remove(pending);
    return kept.uri;
  },
  deleteAudio: (uri) => remove(new File(uri)),
};
