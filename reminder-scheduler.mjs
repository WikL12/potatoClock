import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const FILE_VERSION = 1;
const MAX_ATTEMPTS = 5;

export function createReminderScheduler({
  filePath,
  notify,
  now = () => Date.now(),
  onError = (error) => console.error("提醒发送失败：", error)
}) {
  let reminders = [];
  let loaded = false;
  let ticking = false;
  let writeQueue = Promise.resolve();

  async function load() {
    if (loaded) return;
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      reminders = Array.isArray(parsed.reminders) ? parsed.reminders : [];
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      reminders = [];
    }
    loaded = true;
  }

  function persist() {
    const snapshot = JSON.stringify({ version: FILE_VERSION, reminders }, null, 2);
    writeQueue = writeQueue.then(async () => {
      await mkdir(dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      await writeFile(temporaryPath, snapshot, "utf8");
      await rename(temporaryPath, filePath);
    });
    return writeQueue;
  }

  async function schedule(reminder) {
    await load();
    if (!reminder || typeof reminder.id !== "string" || !reminder.id.trim()) {
      throw new TypeError("提醒缺少有效 ID");
    }
    if (!Number.isFinite(reminder.dueAt)) {
      throw new TypeError("提醒缺少有效结束时间");
    }

    reminders = reminders.filter((item) => item.id !== reminder.id);
    reminders.push({
      id: reminder.id,
      dueAt: reminder.dueAt,
      title: String(reminder.title || "熟时提醒"),
      body: String(reminder.body || ""),
      status: "pending",
      attempts: 0,
      nextAttemptAt: reminder.dueAt,
      createdAt: now(),
      deliveredAt: null,
      lastError: null
    });
    await persist();
  }

  async function cancel(id) {
    await load();
    const next = reminders.filter((item) => item.id !== id);
    if (next.length === reminders.length) return false;
    reminders = next;
    await persist();
    return true;
  }

  async function tick() {
    if (ticking) return;
    await load();
    ticking = true;
    let changed = false;
    try {
      const currentTime = now();
      const due = reminders.filter((item) => (
        item.status === "pending"
        && item.dueAt <= currentTime
        && item.nextAttemptAt <= currentTime
      ));

      for (const reminder of due) {
        try {
          await notify(reminder);
          reminder.status = "sent";
          reminder.deliveredAt = now();
          reminder.lastError = null;
        } catch (error) {
          reminder.attempts += 1;
          reminder.lastError = error instanceof Error ? error.message : String(error);
          reminder.nextAttemptAt = now() + 5_000 * reminder.attempts;
          if (reminder.attempts >= MAX_ATTEMPTS) reminder.status = "failed";
          onError(error);
        }
        changed = true;
      }

      if (changed) await persist();
    } finally {
      ticking = false;
    }
  }

  function list() {
    return reminders.map((item) => ({ ...item }));
  }

  return { load, schedule, cancel, tick, list };
}
