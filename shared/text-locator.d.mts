export function readingText(node: Node): string;
export function segmentText(
  text: string,
  maxLength?: number,
): { start: number; end: number; text: string }[];
export function readingTextIndex(root: Node): {
  text: string;
  offsetOf: (node: Node, offset: number) => number | null;
  at: (offset: number) => { node: Node; offset: number } | null;
};
