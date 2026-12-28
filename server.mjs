import { spawn } from "node:child_process";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createReminderScheduler } from "./reminder-scheduler.mjs";
import { createDatabase } from "./database.mjs";

const appRoot = resolve(fileURLToPath(new URL(".", import.meta.url)));
const host = process.env.SHUSHI_HOST || "127.0.0.1";
const port = Number(process.env.SHUSHI_PORT || 4173);
const dataRoot = process.env.SHUSHI_DATA_DIR
  ? resolve(process.env.SHUSHI_DATA_DIR)
  : join(appRoot, ".data");

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8"
};

function safePath(pathname) {
  const requested = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  const candidate = resolve(appRoot, `.${normalize(requested)}`);
  return candidate.startsWith(appRoot) ? candidate : null;
}

function runProcess(command, args, timeoutMs = 10_000) {
  return new Promise((resolveProcess, rejectProcess) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      rejectProcess(new Error(`${command} 执行超时`));
    }, timeoutMs);

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      rejectProcess(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolveProcess();
      else rejectProcess(new Error(stderr.trim() || `${command} 退出码 ${code}`));
    });
  });
}

async function showMacNotification({ title, body }) {
  if (process.platform !== "darwin") {
    throw new Error("本机系统通知目前只支持 macOS");
  }
  const script = [
    "on run argv",
    '  display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"',
    "end run"
  ].join("\n");
  await runProcess("/usr/bin/osascript", ["-e", script, "--", title, body]);
}

const scheduler = createReminderScheduler({
  filePath: join(dataRoot, "reminders.json"),
  notify: showMacNotification
});
await scheduler.load();
const database = createDatabase(join(dataRoot, "shushi.sqlite"));

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 16_384) throw new Error("请求内容过大");
  }
  if (!raw) return {};
  return JSON.parse(raw);
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, {
      ok: true,
      capabilities: {
        localMacNotifications: process.platform === "darwin",
        persistentScheduling: true,
        database: true
      }
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/bootstrap") {
    sendJson(response, 200, { ok: true, ...database.getState() });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/sync") {
    const snapshot = await readJson(request);
    sendJson(response, 200, { ok: true, ...database.sync(snapshot) });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/reminders") {
    sendJson(response, 200, { reminders: scheduler.list() });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/reminders/test") {
    await showMacNotification({
      title: "熟时提醒测试",
      body: "Mac 系统提醒工作正常，关闭窗口后的番茄结束也会在这里提示你。"
    });
    sendJson(response, 200, { ok: true });
    return;
  }

  const reminderMatch = url.pathname.match(/^\/api\/reminders\/([^/]+)$/);
  if (reminderMatch && request.method === "PUT") {
    const id = decodeURIComponent(reminderMatch[1]);
    const body = await readJson(request);
    if (!Number.isFinite(body.dueAt)) {
      sendJson(response, 400, { ok: false, error: "dueAt 必须是毫秒时间戳" });
      return;
    }
    await scheduler.schedule({
      id,
      dueAt: body.dueAt,
      title: body.title,
      body: body.body
    });
    sendJson(response, 200, { ok: true, reminder: scheduler.list().find((item) => item.id === id) });
    return;
  }

  if (reminderMatch && request.method === "DELETE") {
    const id = decodeURIComponent(reminderMatch[1]);
    const cancelled = await scheduler.cancel(id);
    sendJson(response, 200, { ok: true, cancelled });
    return;
  }

  sendJson(response, 404, { ok: false, error: "接口不存在" });
}

async function handleStatic(request, response, url) {
  try {
    let filePath = safePath(url.pathname);
    if (!filePath) {
      response.writeHead(403).end("Forbidden");
      return;
    }
    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      filePath = join(filePath, "index.html");
    }
    if (!existsSync(filePath)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }

    const extension = extname(filePath).toLowerCase();
    const fileName = filePath.split("/").pop();
    const noCache = [".css", ".html", ".js", ".mjs", ".webmanifest"].includes(extension) || fileName === "sw.js";
    response.writeHead(200, {
      "Content-Type": contentTypes[extension] || "application/octet-stream",
      "Cache-Control": noCache ? "no-cache" : "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer"
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    createReadStream(filePath).pipe(response);
  } catch (error) {
    console.error(error);
    response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("Server error");
  }
}

const server = createServer((request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  if (url.pathname.startsWith("/api/")) {
    handleApi(request, response, url).catch((error) => {
      console.error("API 请求失败：", error);
      if (!response.headersSent) sendJson(response, 500, { ok: false, error: error.message });
      else response.end();
    });
    return;
  }
  handleStatic(request, response, url);
});

const reminderTimer = setInterval(() => {
  scheduler.tick().catch((error) => console.error("提醒调度器失败：", error));
}, 500);

server.listen(port, host, () => {
  console.log(`熟时已在 http://localhost:${port}/ 启动`);
});

function shutdown() {
  clearInterval(reminderTimer);
  database.close();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

