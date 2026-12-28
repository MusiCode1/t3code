export function spokenPlaybackInBackground(
  platform: string,
  kind: "playback" | "recording",
  options: { readonly backgroundPlayback?: boolean; readonly androidReadAloud?: boolean },
) {
  return (
    options.backgroundPlayback ??
    (platform === "android" && kind === "playback" && options.androidReadAloud === true)
  );
}
