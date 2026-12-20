export function firstReadAloudPhrase(text: string, markdown: string): number {
  // A later delta can still close emphasis on the current line.
  const line = markdown.slice(markdown.lastIndexOf("\n") + 1);
  if (
    (line.match(/(?<!\\)\*/gu)?.length ?? 0) % 2 !== 0 ||
    (line.match(/(?<!\\)__/gu)?.length ?? 0) % 2 !== 0
  )
    return 0;

  let words = 0;
  for (const match of text.matchAll(/\S+/gu)) {
    const word = match[0];
    const end = match.index + word.length;
    if (/\p{L}/u.test(word)) words++;
    if (words >= 6 && end >= 32 && /[,،;؛]$/u.test(word) && !/\d[,،]$/u.test(word)) {
      return end;
    }
    if (words >= 13 && end >= 80 && /[\p{L}\p{M}]$/u.test(word) && !/^[\p{L}\p{M}]$/u.test(word))
      return end;
  }
  return 0;
}
