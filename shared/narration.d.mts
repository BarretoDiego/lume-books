export type TimedWord = {
  start: number;
  end: number;
  from: number;
  to: number;
};
export function narrationCue(
  segment: {
    charStart: number;
    charEnd: number;
    text: string;
    words?: TimedWord[];
  },
  elapsed: number,
): { start: number; end: number; timed: boolean };

export function narrationTime(
  segment: {
    charStart: number;
    charEnd: number;
    text: string;
    words?: TimedWord[];
  },
  charOffset: number,
): { time: number; offset: number; timed: boolean };
