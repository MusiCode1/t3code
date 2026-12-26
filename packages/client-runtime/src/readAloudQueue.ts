export function segmentNavigation(
  cursor: number,
  count: number,
  attached: number,
  blocked: boolean,
) {
  return {
    previous: !blocked && cursor > 0 && cursor <= attached,
    next: !blocked && cursor < attached && cursor + 1 < count,
  };
}

export function evictReadAloudHead(cursor: number, bytes: number, count: number) {
  return cursor > 0 && (cursor > 64 || bytes > 32 * 1024 * 1024 || count > 1024);
}
