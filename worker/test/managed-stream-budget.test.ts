// The one rule of how many agents and Tasks a live socket may be sent in ten seconds (OD-33). U1 and U2
// visit every state that any order of messages can reach, and check in each one every promise made to
// Pranay (OD-27, OD-29). The promises are written here with numbers of their own, not the product's.
import { describe, expect, it } from "vitest";
import { type Counted, fits, NOTHING_SENT, plus, type Sent } from "../src/managed-stream-budget";

const KINDS: readonly Counted[] = ["first", "other", "task"];
/** The length of the next message of each kind. A window's first Task may have another than the rest. */
type Size = (kind: Counted, sent: Sent) => number;
/**
 * Adds one message of each kind wherever the rule allows it, until no new state appears. The lengths
 * depend on the counts alone, so the counts name a state. Gives the first broken promises, if any.
 */
function broken(size: Size, promises: (sent: Sent, allowed: Record<Counted, boolean>) => string[]) {
  const seen = new Set<number>([0]);
  const open: Sent[] = [NOTHING_SENT];
  const found: string[] = [];
  let states = 0;
  for (let sent = open.pop(); sent; sent = open.pop()) {
    states++;
    const allowed = { first: false, other: false, task: false };
    for (const kind of KINDS) {
      const bytes = size(kind, sent);
      allowed[kind] = fits(sent, kind, bytes);
      if (!allowed[kind]) continue;
      const next = plus(sent, kind, bytes);
      const key = next.first + 1000 * (next.other + 1000 * next.tasks);
      if (seen.has(key)) continue;
      seen.add(key);
      // Without a rule at all this would never end.
      if (next.first + next.other + next.tasks <= 200) open.push(next);
    }
    if (found.length < 5) found.push(...promises(sent, allowed).map((what) => `${what}: ${JSON.stringify(sent)}`));
  }
  return { states, found };
}
const messages = ({ first, other, tasks }: Sent) => first + other + tasks;
const bytes = ({ firstBytes, otherBytes, taskBytes }: Sent) => firstBytes + otherBytes + taskBytes;

it("U1 keeps every promise about messages, in every state that any order can reach", () => {
  const { states, found } = broken(
    () => 1,
    (sent, allowed) => [
      ...(sent.first < 50 && !allowed.first ? ["no room for a first change"] : []),
      ...(sent.tasks < 10 && !allowed.task ? ["no room for a Task"] : []),
      ...(messages(sent) > 100 ? ["more than 100 messages"] : []),
      // What the times told to Pranay rest on.
      ...(sent.tasks === 0 && sent.other === 0 && sent.first < 90 && !allowed.first ? ["fewer than 90 agents"] : []),
      ...(sent.other === 0 && sent.first <= 50 && sent.tasks < 50 && !allowed.task ? ["fewer than 50 Tasks"] : []),
    ],
  );
  expect(found).toEqual([]);
  // As many as the plan calculates by hand: so none is left out.
  expect(states).toBe(84_501);
});

describe("U2 keeps every promise about bytes, in every state that any order can reach", () => {
  const KB = 1024;
  const AGENT = 640;
  const SIZES: [first: number, further: number][] = [
    [1, 1],
    [1, 7270],
    [1, 96 * KB],
    [1945, 1945],
    [3 * KB, 3 * KB],
    [7270, 7270],
    [7270, 7271],
    [9830, 9830],
    [10 * KB, 10 * KB],
    [48 * KB, 48 * KB],
    [48 * KB + 1, 48 * KB + 1],
    [48 * KB, 48 * KB + 1],
    [72_704, 1],
    [72_695, 1],
    [73_472, 1],
    [73_473, 1],
    [73_472, 3 * KB],
    [96 * KB, 1],
    [96 * KB + 1, 1],
    [300 * KB, 1],
    [300 * KB, 300 * KB],
  ];
  it.each(SIZES)("with a first Task of %i bytes and further ones of %i", (first, further) => {
    const { found } = broken(
      (kind, sent) => (kind !== "task" ? AGENT : sent.tasks === 0 ? first : further),
      (sent, allowed) => {
        const beside = sent.firstBytes + sent.otherBytes;
        const next = sent.taskBytes + (sent.tasks === 0 ? first : further);
        return [
          ...(sent.first < 50 && !allowed.first ? ["no room for a first change"] : []),
          ...(sent.tasks === 0 && !allowed.task ? ["no room for the first Task"] : []),
          ...(sent.tasks < 10 && next <= 72_704 && !allowed.task ? ["no room for one of the first ten Tasks"] : []),
          ...(bytes(sent) > 131_072 && !(sent.tasks === 1 && beside <= 57_600) ? ["more than 128 KB"] : []),
        ];
      },
    );
    expect(found).toEqual([]);
  });
});

it("U3 gives the figures that Pranay was told", () => {
  /** How many messages of this kind and length still go out in the window. */
  const count = (from: Sent, kind: Counted, length: number) => {
    let sent = from;
    let gone = 0;
    while (gone < 1000 && fits(sent, kind, length)) {
      sent = plus(sent, kind, length);
      gone++;
    }
    return { gone, sent };
  };
  const after = (agents: number) => {
    let sent = NOTHING_SENT;
    for (let i = 0; i < agents; i++) {
      expect(fits(sent, "first", 640)).toBe(true);
      sent = plus(sent, "first", 640);
    }
    return sent;
  };
  const alone = KINDS.map((kind) => count(NOTHING_SENT, kind, kind === "task" ? 1945 : 640).gone);
  expect(alone).toEqual([90, 40, 50]);
  // After 50 agents: about 200 Tasks take 30 to 40 s, 60 to 70 s, 4 minutes and 33 minutes.
  const sizes = [1945, 3 * 1024, 10 * 1024, 48 * 1024 + 1];
  expect(sizes.map((size) => count(after(50), "task", size).gone)).toEqual([50, 32, 9, 1]);
  expect(count(after(60), "other", 640).gone).toBe(30);
  expect(count(after(60), "task", 1945).gone).toBe(40);
  expect(count(after(90), "task", 1945).gone).toBe(10);
  expect(count(after(90), "other", 640).gone).toBe(0);
});
