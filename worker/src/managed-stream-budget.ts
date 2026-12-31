// How much a live socket of a linked Channel may be sent of agents and Tasks in one window of ten
// seconds (OD-27, OD-29, OD-33). One rule without state, asked before every single send. Events have a
// share of their own (`managed-pump.ts`), so neither can use up the other's.
//
// The rule looks only at sums, so it holds in whatever order the messages come. It promises:
// - A first change of an agent has room while fewer than 50 agents have had one in this window.
// - Each of the first ten Tasks has room, while together they are no longer than 71 KB. The first Task
//   of a window goes whatever its size (OD-29), so that none waits for ever.
// - Never more than 100 messages, and more than 128 KB only with exactly one Task.

const KB = 1024;

/** What a message counts as. "other" is a further change of an agent in one window, or a mere sign of life. */
export type Counted = "first" | "other" | "task";
/** What one window holds so far: messages, and their length as sent, in UTF-8. */
export interface Sent {
  first: number;
  other: number;
  tasks: number;
  firstBytes: number;
  otherBytes: number;
  taskBytes: number;
}
export const NOTHING_SENT: Sent = { first: 0, other: 0, tasks: 0, firstBytes: 0, otherBytes: 0, taskBytes: 0 };

/** The window with this message in it. */
export function plus(sent: Sent, kind: Counted, bytes: number): Sent {
  switch (kind) {
    case "first":
      return { ...sent, first: sent.first + 1, firstBytes: sent.firstBytes + bytes };
    case "other":
      return { ...sent, other: sent.other + 1, otherBytes: sent.otherBytes + bytes };
    case "task":
      return { ...sent, tasks: sent.tasks + 1, taskBytes: sent.taskBytes + bytes };
  }
}

/** Whether this message may still go out in the window. */
export function fits(sent: Sent, kind: Counted, bytes: number): boolean {
  const { first, other, tasks, firstBytes, otherBytes, taskBytes } = plus(sent, kind, bytes);
  const shared = otherBytes + taskBytes;
  return (
    first + other + Math.max(0, tasks - 10) <= 90 && // C1
    other <= 40 && // C2
    tasks + other <= 50 && // C3
    // The first Task of a window goes at any size. What it takes counts against first changes only up to 96 KB.
    ((kind === "task" && tasks === 1) ||
      ((kind === "first" || shared <= 96 * KB) && // B1
        firstBytes + Math.min(shared, 96 * KB) <= 128 * KB)) // B2
  );
}
