import { expect, type Mock } from "vite-plus/test";
import {
  acquireAudioSession,
  activateAudioSession,
  isAudioSessionOwner,
  releaseAudioSession,
} from "../../lib/audioSession";

export async function verifyBackgroundAudioOwnership(setMode: Mock) {
  const readAloud = acquireAudioSession("playback");
  expect(await activateAudioSession(readAloud, { androidReadAloud: true })).toBe(true);
  expect(setMode).toHaveBeenLastCalledWith(
    expect.objectContaining({ shouldPlayInBackground: true, interruptionMode: "doNotMix" }),
  );
  const recording = acquireAudioSession("recording");
  await activateAudioSession(recording);
  expect(setMode).toHaveBeenLastCalledWith(
    expect.objectContaining({ shouldPlayInBackground: false, allowsRecording: true }),
  );
  setMode.mockClear();
  await releaseAudioSession(readAloud);
  expect(setMode).not.toHaveBeenCalled();
  expect(isAudioSessionOwner(recording)).toBe(true);
  await releaseAudioSession(recording);
  const another = acquireAudioSession("playback");
  await activateAudioSession(another, { androidReadAloud: true });
  const video = acquireAudioSession("playback");
  await activateAudioSession(video, { nativePlayback: true });
  expect(setMode).toHaveBeenLastCalledWith({ shouldPlayInBackground: false });
  await releaseAudioSession(another);
  expect(isAudioSessionOwner(video)).toBe(true);
  await releaseAudioSession(video);
}
