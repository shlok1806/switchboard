// @vitest-environment happy-dom
// A linked Channel gives an Update's Task number only to readers who may read Tasks. The Task's
// page keeps the Updates that carry its number, so it needs the number and nothing else from the
// server. The Events here have the server's shape: a Person by ID, with no login.

import type { ChannelEvent, ChannelSnapshot, Task } from "@shared/index";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ChannelSource } from "@/data/source";
import { ChannelProvider, ChannelStore } from "@/data/store";
import { TaskDetail } from "@/views/TaskDetail";

const task: Task = {
  number: 7,
  title: "Page the Users API by 50",
  description: "",
  labels: [],
  blockedBy: [],
  subtasks: [],
  subtasksDone: 0,
  steps: [],
  stepsDone: 0,
  url: "https://github.com/ana/app/issues/7",
  status: "open",
  updatedAt: "2026-12-29T09:00:00.000Z",
};
const update = (seq: number, text: string, part: object) => ({
  id: `update-${seq}`,
  seq,
  at: "2026-12-29T09:10:00.000Z",
  actor: { kind: "person", personId: "6a1f0c52-0000-4000-8000-000000000001" },
  type: "update",
  payload: { text },
  ...part,
});

afterEach(cleanup);

describe("Updates on a Task's page, from a linked Channel", () => {
  it("shows an Update that carries the Task's number on the Task's page, and leaves out one without it", async () => {
    const asked: unknown[] = [];
    const events = [
      update(1, "Page size is 50 now.", { task: 7 }),
      update(2, "Something about no Task.", {}),
      update(3, "Something about another Task.", { task: 8 }),
    ] as unknown as ChannelEvent[];
    const source = {
      me: "ana",
      capabilities: { claims: true, takeover: true, directives: true, agents: true },
      snapshot: async () =>
        ({
          channel: { repo: "ana/app" },
          persons: [],
          agents: [],
          tasks: [task],
          events: [],
          verdicts: [],
          relay: { interruptThreshold: 0.6 },
          cursor: 0,
        }) as unknown as ChannelSnapshot,
      hosts: async () => null,
      scopedEvents: async (scope: unknown) => {
        asked.push(scope);
        return { events };
      },
      subscribe: () => () => {},
    } as unknown as ChannelSource;
    render(
      <ChannelProvider store={new ChannelStore(source)}>
        <TaskDetail number={7} />
      </ChannelProvider>,
    );
    const timeline = (await screen.findByRole("heading", { name: "Timeline" })).closest("section");
    if (!timeline) throw new Error("no Timeline");
    expect(await within(timeline).findByText("Page size is 50 now.")).toBeTruthy();
    expect(asked[0]).toEqual({ task: 7 });
    expect(screen.queryByText("Something about no Task.")).toBeNull();
    expect(screen.queryByText("Something about another Task.")).toBeNull();
  });
});
