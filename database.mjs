import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

function asInteger(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Math.round(Number(value)) : fallback;
}

function normalizeTask(task) {
  return {
    id: String(task.id),
    title: String(task.title || "未命名任务").slice(0, 120),
    type: task.type === "short" ? "short" : "long",
    status: task.status === "completed" ? "completed" : "active",
    colorKey: String(task.colorKey || "red").slice(0, 24),
    completedAt: task.completedAt == null ? null : asInteger(task.completedAt),
    createdAt: asInteger(task.createdAt) || Date.now(),
    updatedAt: asInteger(task.updatedAt) || Date.now(),
    archivedAt: task.archivedAt == null ? null : asInteger(task.archivedAt)
  };
}

function normalizeSession(session) {
  return {
    id: String(session.id),
    mode: ["focus", "short", "long"].includes(session.mode) ? session.mode : "focus",
    startedAt: asInteger(session.startedAt) || Date.now(),
    endedAt: asInteger(session.endedAt) || Date.now(),
    plannedMs: Math.max(0, asInteger(session.plannedMs)),
    actualFocusMs: Math.max(0, asInteger(session.actualFocusMs ?? session.actualMs)),
    completed: Boolean(session.completed),
    deviceId: String(session.deviceId || "unknown").slice(0, 120),
    updatedAt: asInteger(session.updatedAt) || Date.now(),
    segments: Array.isArray(session.segments)
      ? session.segments.map((segment, index) => ({
          id: String(segment.id || `${session.id}-segment-${index}`),
          taskId: segment.taskId == null ? null : String(segment.taskId),
          startedAt: asInteger(segment.startedAt) || asInteger(session.startedAt),
          endedAt: asInteger(segment.endedAt) || asInteger(session.endedAt),
          effectiveMs: Math.max(0, asInteger(segment.effectiveMs))
        }))
      : []
  };
}

export function createDatabase(filename) {
  if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
  const database = new DatabaseSync(filename);
  database.exec("PRAGMA foreign_keys = ON");
  if (filename !== ":memory:") database.exec("PRAGMA journal_mode = WAL");
  database.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('long', 'short')),
      status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
      color_key TEXT NOT NULL,
      completed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      archived_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS focus_sessions (
      id TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'focus',
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      planned_ms INTEGER NOT NULL,
      actual_focus_ms INTEGER NOT NULL,
      completed INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS focus_segments (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES focus_sessions(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      effective_ms INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS focus_segments_session_idx
      ON focus_segments(session_id);
    CREATE INDEX IF NOT EXISTS focus_segments_task_idx
      ON focus_segments(task_id);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS live_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      device_id TEXT
    );
  `);

  const sessionColumns = database.prepare("PRAGMA table_info(focus_sessions)").all();
  if (!sessionColumns.some((column) => column.name === "mode")) {
    database.exec("ALTER TABLE focus_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'focus'");
  }

  const upsertTask = database.prepare(`
    INSERT INTO tasks (
      id, title, type, status, color_key, completed_at,
      created_at, updated_at, archived_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      type = excluded.type,
      status = excluded.status,
      color_key = excluded.color_key,
      completed_at = excluded.completed_at,
      updated_at = excluded.updated_at,
      archived_at = excluded.archived_at
    WHERE excluded.updated_at >= tasks.updated_at
  `);

  const upsertSession = database.prepare(`
    INSERT INTO focus_sessions (
      id, mode, started_at, ended_at, planned_ms, actual_focus_ms,
      completed, device_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      mode = excluded.mode,
      started_at = excluded.started_at,
      ended_at = excluded.ended_at,
      planned_ms = excluded.planned_ms,
      actual_focus_ms = excluded.actual_focus_ms,
      completed = excluded.completed,
      device_id = excluded.device_id,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= focus_sessions.updated_at
  `);

  const taskExists = database.prepare("SELECT 1 FROM tasks WHERE id = ?");
  const upsertSegment = database.prepare(`
    INSERT INTO focus_segments (
      id, session_id, task_id, started_at, ended_at, effective_ms, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      session_id = excluded.session_id,
      task_id = excluded.task_id,
      started_at = excluded.started_at,
      ended_at = excluded.ended_at,
      effective_ms = excluded.effective_ms,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= focus_segments.updated_at
  `);

  const upsertSetting = database.prepare(`
    INSERT INTO settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
    WHERE excluded.updated_at >= settings.updated_at
  `);

  const upsertLiveState = database.prepare(`
    INSERT INTO live_state (key, value_json, updated_at, device_id)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at,
      device_id = excluded.device_id
    WHERE excluded.updated_at >= live_state.updated_at
  `);

  function sync(snapshot = {}) {
    const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks.map(normalizeTask) : [];
    const sessions = Array.isArray(snapshot.sessions) ? snapshot.sessions.map(normalizeSession) : [];
    const settings = snapshot.settings && typeof snapshot.settings === "object" ? snapshot.settings : {};
    const settingsUpdatedAt = asInteger(snapshot.settingsUpdatedAt) || Date.now();
    const liveState = snapshot.liveState && typeof snapshot.liveState === "object"
      ? snapshot.liveState
      : null;

    database.exec("BEGIN IMMEDIATE");
    try {
      for (const task of tasks) {
        upsertTask.run(
          task.id,
          task.title,
          task.type,
          task.status,
          task.colorKey,
          task.completedAt,
          task.createdAt,
          task.updatedAt,
          task.archivedAt
        );
      }

      for (const session of sessions) {
        upsertSession.run(
          session.id,
          session.mode,
          session.startedAt,
          session.endedAt,
          session.plannedMs,
          session.actualFocusMs,
          session.completed ? 1 : 0,
          session.deviceId,
          session.updatedAt
        );
        for (const segment of session.segments) {
          const safeTaskId = segment.taskId && taskExists.get(segment.taskId) ? segment.taskId : null;
          upsertSegment.run(
            segment.id,
            session.id,
            safeTaskId,
            segment.startedAt,
            segment.endedAt,
            segment.effectiveMs,
            session.updatedAt
          );
        }
      }

      for (const [key, value] of Object.entries(settings)) {
        upsertSetting.run(key, JSON.stringify(value), settingsUpdatedAt);
      }
      if (liveState) {
        const liveUpdatedAt = liveState.updatedAt == null
          ? Date.now()
          : asInteger(liveState.updatedAt);
        upsertLiveState.run(
          "current",
          JSON.stringify(liveState),
          liveUpdatedAt,
          liveState.deviceId || null
        );
      }

      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    return getState();
  }

  function getState() {
    const tasks = database.prepare(`
      SELECT * FROM tasks
      ORDER BY created_at DESC, id
    `).all().map((row) => ({
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      colorKey: row.color_key,
      completedAt: row.completed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      archivedAt: row.archived_at
    }));

    const segmentStatement = database.prepare(`
      SELECT * FROM focus_segments
      WHERE session_id = ?
      ORDER BY started_at, id
    `);
    const sessions = database.prepare(`
      SELECT * FROM focus_sessions
      ORDER BY ended_at DESC, id
    `).all().map((row) => ({
      id: row.id,
      mode: row.mode || "focus",
      startedAt: row.started_at,
      endedAt: row.ended_at,
      plannedMs: row.planned_ms,
      actualFocusMs: row.actual_focus_ms,
      completed: Boolean(row.completed),
      deviceId: row.device_id,
      updatedAt: row.updated_at,
      segments: segmentStatement.all(row.id).map((segment) => ({
        id: segment.id,
        taskId: segment.task_id,
        startedAt: segment.started_at,
        endedAt: segment.ended_at,
        effectiveMs: segment.effective_ms
      }))
    }));

    const settings = {};
    for (const row of database.prepare("SELECT key, value_json FROM settings ORDER BY key").all()) {
      try {
        settings[row.key] = JSON.parse(row.value_json);
      } catch {
        settings[row.key] = null;
      }
    }

    const liveRow = database.prepare("SELECT * FROM live_state WHERE key = 'current'").get();
    let liveState = null;
    if (liveRow) {
      try {
        liveState = JSON.parse(liveRow.value_json);
      } catch {
        liveState = null;
      }
    }

    return { tasks, sessions, settings, liveState };
  }

  return {
    sync,
    getState,
    close: () => database.close()
  };
}
