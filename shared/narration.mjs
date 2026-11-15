function timedWords(segment) {
  return segment.words?.filter(
    (word) =>
      Number.isFinite(word.start) &&
      Number.isFinite(word.end) &&
      word.end > word.start &&
      Number.isInteger(word.from) &&
      Number.isInteger(word.to) &&
      word.from >= 0 &&
      word.to > word.from &&
      word.to <= segment.text.length,
  );
}

export function narrationCue(segment, elapsed) {
  const words = timedWords(segment);
  // Hold the last measured word during pauses, so the page does not jump to the
  // beginning of the excerpt between every pair of words.
  const word =
    words?.find((word) => elapsed >= word.start && elapsed < word.end) ||
    words?.findLast((word) => word.start <= elapsed) ||
    words?.[0];
  return word
    ? {
        start: segment.charStart + word.from,
        end: segment.charStart + word.to,
        timed: true,
      }
    : { start: segment.charStart, end: segment.charEnd, timed: false };
}

// Seek to a measured word boundary. Unaligned audio starts at its excerpt,
// rather than pretending that speech has a constant number of characters/second.
export function narrationTime(segment, charOffset) {
  const words = timedWords(segment);
  const relative = Number.isFinite(charOffset)
    ? charOffset - segment.charStart
    : 0;
  const word =
    words?.find((word) => word.from <= relative && word.to > relative) ||
    words?.findLast((word) => word.from <= relative) ||
    words?.[0];
  return word
    ? { time: word.start, offset: segment.charStart + word.from, timed: true }
    : { time: 0, offset: segment.charStart, timed: false };
}
