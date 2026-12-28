import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createReminderScheduler } from "../reminder-scheduler.mjs";

async function withScheduler(options, run) {
  const directory = await mkdtemp(join(tmpdir(), "shushi-reminder-"));
  const filePath = join(directory, "reminders.json");
  try {
    await run(filePath, options);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("delivers a due reminder exactly once", async () => {
  await withScheduler({}, async (filePath) => {
    let now = 1_000;
    const delivered = [];
    const scheduler = createReminderScheduler({
      filePath,
      now: () => now,
      notify: async (reminder) => delivered.push(reminder)
    });
    await scheduler.load();
    await scheduler.schedule({
      id: "timer-1",
      dueAt: 1_000,
      title: "专注结束",
      body: "休息一下"
    });

    await scheduler.tick();
    await scheduler.tick();

    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].id, "timer-1");
  });
});

test("does not deliver a reminder after it has been cancelled", async () => {
  await withScheduler({}, async (filePath) => {
    let now = 1_000;
    const delivered = [];
    const scheduler = createReminderScheduler({
      filePath,
      now: () => now,
      notify: async (reminder) => delivered.push(reminder)
    });
    await scheduler.load();
    await scheduler.schedule({
      id: "timer-2",
      dueAt: 2_000,
      title: "专注结束",
      body: "休息一下"
    });
    await scheduler.cancel("timer-2");

    now = 3_000;
    await scheduler.tick();

    assert.deepEqual(delivered, []);
  });
});

test("uses the latest schedule when the same timer is moved", async () => {
  await withScheduler({}, async (filePath) => {
    let now = 1_000;
    const delivered = [];
    const scheduler = createReminderScheduler({
      filePath,
      now: () => now,
      notify: async (reminder) => delivered.push(reminder)
    });
    await scheduler.load();
    await scheduler.schedule({
      id: "timer-3",
      dueAt: 2_000,
      title: "旧提醒",
      body: "旧时间"
    });
    await scheduler.schedule({
      id: "timer-3",
      dueAt: 3_000,
      title: "新提醒",
      body: "新时间"
    });

    now = 2_000;
    await scheduler.tick();
    assert.deepEqual(delivered, []);

    now = 3_000;
    await scheduler.tick();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].title, "新提醒");
  });
});

test("restores a pending reminder after the service restarts", async () => {
  await withScheduler({}, async (filePath) => {
    let now = 1_000;
    const first = createReminderScheduler({
      filePath,
      now: () => now,
      notify: async () => {}
    });
    await first.load();
    await first.schedule({
      id: "timer-4",
      dueAt: 2_000,
      title: "重启后的提醒",
      body: "仍然应该送达"
    });

    const delivered = [];
    now = 2_000;
    const restarted = createReminderScheduler({
      filePath,
      now: () => now,
      notify: async (reminder) => delivered.push(reminder)
    });
    await restarted.load();
    await restarted.tick();

    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].id, "timer-4");
  });
});
