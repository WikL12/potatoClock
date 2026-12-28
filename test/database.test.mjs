import assert from "node:assert/strict";
import test from "node:test";

import { createDatabase } from "../database.mjs";

function sampleTask(overrides = {}) {
  return {
    id: "task-potato",
    title: "potatoClock 开发",
    type: "long",
    status: "active",
    colorKey: "red",
    completedAt: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    archivedAt: null,
    ...overrides
  };
}

test("stores tasks and only changes completion when the user updates it", () => {
  const database = createDatabase(":memory:");

  let state = database.sync({
    tasks: [sampleTask()],
    sessions: [],
    settings: {}
  });
  assert.equal(state.tasks[0].status, "active");
  assert.equal(state.tasks[0].completedAt, null);

  state = database.sync({
    tasks: [sampleTask({
      status: "completed",
      completedAt: 5_000,
      updatedAt: 5_000
    })],
    sessions: [],
    settings: {}
  });
  assert.equal(state.tasks[0].status, "completed");
  assert.equal(state.tasks[0].completedAt, 5_000);
});

test("merges focus sessions and their task time segments across devices", () => {
  const database = createDatabase(":memory:");
  database.sync({
    tasks: [
      sampleTask(),
      sampleTask({
        id: "task-reading",
        title: "阅读",
        colorKey: "blue",
        createdAt: 1_100,
        updatedAt: 1_100
      })
    ],
    sessions: [{
      id: "session-1",
      startedAt: 10_000,
      endedAt: 25_000,
      plannedMs: 15_000,
      actualFocusMs: 12_000,
      completed: true,
      deviceId: "mac",
      updatedAt: 25_000,
      segments: [
        {
          id: "segment-1",
          taskId: "task-potato",
          startedAt: 10_000,
          endedAt: 14_000,
          effectiveMs: 4_000
        },
        {
          id: "segment-2",
          taskId: "task-reading",
          startedAt: 15_000,
          endedAt: 23_000,
          effectiveMs: 8_000
        }
      ]
    }],
    settings: {}
  });

  const state = database.sync({ tasks: [], sessions: [], settings: {} });
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].segments.length, 2);
  assert.deepEqual(
    state.sessions[0].segments.map((segment) => [segment.taskId, segment.effectiveMs]),
    [["task-potato", 4_000], ["task-reading", 8_000]]
  );
});

test("keeps completed task history and accepts newer task edits", () => {
  const database = createDatabase(":memory:");
  database.sync({
    tasks: [sampleTask({ status: "completed", completedAt: 5_000, updatedAt: 5_000 })],
    sessions: [{
      id: "session-2",
      startedAt: 10_000,
      endedAt: 20_000,
      plannedMs: 10_000,
      actualFocusMs: 10_000,
      completed: true,
      deviceId: "mac",
      updatedAt: 20_000,
      segments: [{
        id: "segment-3",
        taskId: "task-potato",
        startedAt: 10_000,
        endedAt: 20_000,
        effectiveMs: 10_000
      }]
    }],
    settings: {}
  });

  const state = database.sync({
    tasks: [sampleTask({
      title: "potatoClock 任务版",
      status: "completed",
      completedAt: 5_000,
      updatedAt: 6_000
    })],
    sessions: [],
    settings: {}
  });
  assert.equal(state.tasks[0].title, "potatoClock 任务版");
  assert.equal(state.tasks[0].status, "completed");
  assert.equal(state.sessions[0].segments[0].taskId, "task-potato");
});

test("accepts the app's actualMs field for effective focus time", () => {
  const database = createDatabase(":memory:");
  const state = database.sync({
    tasks: [sampleTask()],
    sessions: [{
      id: "session-actual-ms",
      startedAt: 10_000,
      endedAt: 20_000,
      plannedMs: 10_000,
      actualMs: 8_000,
      completed: false,
      deviceId: "mac",
      updatedAt: 20_000,
      segments: [{
        id: "segment-actual-ms",
        taskId: "task-potato",
        startedAt: 10_000,
        endedAt: 18_000,
        effectiveMs: 8_000
      }]
    }],
    settings: {}
  });

  assert.equal(state.sessions[0].actualFocusMs, 8_000);
});

test("preserves whether a session was focus, short break, or long break", () => {
  const database = createDatabase(":memory:");
  const state = database.sync({
    tasks: [],
    sessions: [{
      id: "session-break",
      mode: "short",
      startedAt: 1_000,
      endedAt: 2_000,
      plannedMs: 1_000,
      actualFocusMs: 1_000,
      completed: true,
      deviceId: "mac",
      updatedAt: 2_000,
      segments: []
    }],
    settings: {}
  });

  assert.equal(state.sessions[0].mode, "short");
});

test("does not let a fresh client overwrite a newer live timer", () => {
  const database = createDatabase(":memory:");
  database.sync({
    tasks: [],
    sessions: [],
    settings: {},
    liveState: {
      timer: { id: "running-timer", running: true, remainingMs: 60_000 },
      updatedAt: 5_000,
      deviceId: "mac"
    }
  });

  const state = database.sync({
    tasks: [],
    sessions: [],
    settings: {},
    liveState: {
      timer: { id: "fresh-device", running: false, remainingMs: 1_500_000 },
      updatedAt: 0,
      deviceId: "phone"
    }
  });

  assert.equal(state.liveState.timer.id, "running-timer");
  assert.equal(state.liveState.timer.running, true);
});
