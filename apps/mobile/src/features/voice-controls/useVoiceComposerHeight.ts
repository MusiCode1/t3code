import { useRef, useState } from "react";
export function useVoiceComposerHeight(
  maxHeight: number | undefined,
  onHeightChange?: (height: number) => void,
) {
  // Everything around the editor row; the row is the only part that shrinks under maxHeight.
  const layoutHeights = useRef({ root: 0, row: 0 });
  const [chromeHeight, setChromeHeight] = useState(0);
  const measureChrome = (part: "root" | "row", height: number) => {
    layoutHeights.current[part] = height;
    const { root, row } = layoutHeights.current;
    if (maxHeight === undefined || root === 0 || row === 0) return;
    setChromeHeight((current) => (Math.abs(current - (root - row)) < 1 ? current : root - row));
  };

  return {
    maxRowHeight: maxHeight === undefined ? undefined : maxHeight - chromeHeight,
    measureRoot(height: number) {
      onHeightChange?.(height);
      measureChrome("root", height);
    },
    measureRow(height: number) {
      measureChrome("row", height);
    },
  };
}
