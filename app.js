(() => {
  "use strict";

  const COLORS = {
    red: "#dd5742",
    blue: "#5d83ad",
    gold: "#d6a642",
    plum: "#996d91",
    sage: "#719477",
    teal: "#4f9190",
    olive: "#8a9470"
  };
  const COLOR_KEYS = Object.keys(COLORS);
  const STORAGE_KEY = "shushi.local.v1";
  const DEVICE_KEY = "shushi.device.v1";
  const DEFAULT_SETTINGS = {
    durations: { focus: 25, short: 5, long: 15 },
    remindOnFocusEnd: true,
    remindOnBreakEnd: true,
    keepTask: false
  };

  function makeId(prefix = "id") {
    return globalThis.crypto?.randomUUID
      ? crypto.randomUUID()
      : `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function getDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = makeId("device");
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function loadLocal() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") || {};
    } catch {
      return {};
    }
  }

  const stored = loadLocal();
  const storedTimer = stored.timer || {};
  const storedSettings = stored.settings || {};
  let settings = {
    ...DEFAULT_SETTINGS,
    ...storedSettings,
    durations: {
      ...DEFAULT_SETTINGS.durations,
      ...(storedSettings.durations || {})
    }
  };
  let settingsUpdatedAt = Number(stored.settingsUpdatedAt) || Date.now();
  let timerUpdatedAt = Number(stored.timerUpdatedAt) || 0;
  let tasks = Array.isArray(stored.tasks)
    ? stored.tasks.map((task) => ({
        ...task,
        color: COLORS[task.colorKey] || COLORS.red,
        updatedAt: Number(task.updatedAt) || Number(task.createdAt) || Date.now()
      }))
    : [];
  let history = Array.isArray(stored.history)
    ? stored.history.map((entry) => ({
        ...entry,
        mode: entry.mode || "focus",
        taskId: entry.taskId || null,
        segments: Array.isArray(entry.segments)
          ? entry.segments
          : Array.isArray(entry.taskSegments)
            ? entry.taskSegments
            : [{
                id: `${entry.id || makeId("segment")}-legacy`,
                taskId: entry.taskId || null,
                startedAt: entry.startedAt || entry.endedAt || Date.now(),
                endedAt: entry.endedAt || Date.now(),
                effectiveMs: Number(entry.actualMs) || 0
              }]
      }))
    : [];

  const state = {
    page: "timer",
    selectedTaskId: stored.selectedTaskId || null,
    pickerFilter: "all",
    pickerQuery: "",
    taskStatus: "active",
    taskType: "all",
    newTaskType: "long",
    pickerNewType: "short",
    period: "week",
    statsType: "all",
    timerId: storedTimer.id || makeId("timer"),
    running: Boolean(storedTimer.running && storedTimer.endsAt),
    mode: storedTimer.mode || "focus",
    duration: Math.max(1, Math.round((Number(storedTimer.durationMs) || 25 * 60000) / 1000)),
    remaining: Math.max(0, Math.round((Number(storedTimer.remainingMs) || 25 * 60000) / 1000)),
    endsAt: Number(storedTimer.endsAt) || null,
    startedAt: Number(storedTimer.startedAt) || null,
    recorded: Boolean(storedTimer.recorded),
    localReminderArmed: Boolean(storedTimer.localReminderArmed),
    taskSegments: Array.isArray(storedTimer.taskSegments) ? storedTimer.taskSegments : [],
    currentSegment: storedTimer.currentSegment || null,
    deviceId: getDeviceId(),
    syncStatus: "checking"
  };

  let stats = { day: [], week: [], month: [] };
  let localReminderService = { available: false };
  let syncTimer = null;
  let syncing = false;

  const root = document.createElement("div");
  root.id = "taskPreviewApp";
  document.body.appendChild(root);

  const svgNamespace = "http://www.w3.org/2000/svg";
  const icons = {
    timer: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9v4l2.5 1.7M9 3h6M12 5.5V3"/>',
    tasks: '<path d="M8 6h11M8 12h11M8 18h11"/><path d="m3.5 6 1.3 1.3L7 5M3.5 12l1.3 1.3L7 11M3.5 18l1.3 1.3L7 17"/>',
    review: '<path d="M5 19V9m7 10V5m7 14v-7"/><path d="M3.5 19.5h17"/>'
  };

  function railButton(page, label, icon) {
    return `
      <button class="pv-rail-btn${state.page === page ? " active" : ""}" type="button" data-page="${page}" aria-label="${label}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>
        <span class="pv-tip">${label}</span>
      </button>
    `;
  }

  function mobileButton(page, label, icon) {
    return `
      <button class="${state.page === page ? "active" : ""}" type="button" data-page="${page}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>
        <span>${label}</span>
      </button>
    `;
  }

  root.innerHTML = `
    <div class="pv-shell">
      <aside class="pv-rail" aria-label="预览导航">
        <div class="pv-brand" aria-label="熟时">
          <span class="brand-tomato" aria-hidden="true"></span>
        </div>
        <nav class="pv-nav">
          ${railButton("timer", "计时", icons.timer)}
          ${railButton("tasks", "任务", icons.tasks)}
          ${railButton("review", "统计", icons.review)}
        </nav>
        <span class="rail-foot" aria-hidden="true"></span>
      </aside>

      <main class="pv-main">
        <section class="pv-view active" data-view="timer">
          <div class="pv-page">
            <header class="pv-page-head">
              <div>
                <p class="pv-kicker" id="pvDateKicker">今天 · 准备开始</p>
                <h1><span class="pv-nowrap">把这一段时间，</span><span class="pv-nowrap">交给一件具体的事。</span></h1>
              </div>
              <p><span class="pv-sentence">每次专注只推进一个任务。</span><span class="pv-sentence">到点就休息，完成与否由你自己决定。</span></p>
            </header>

            <div class="pv-timer-layout">
              <div class="pv-timer-stage">
                <div class="mode-switch" role="tablist" aria-label="计时模式">
                  <button class="mode-button active" type="button" data-timer-mode="focus">专注 <span>25</span></button>
                  <button class="mode-button" type="button" data-timer-mode="short">短休 <span>05</span></button>
                  <button class="mode-button" type="button" data-timer-mode="long">长休 <span>15</span></button>
                </div>

                <div class="pv-timer-zone">
                  <div class="timer-halo" aria-hidden="true"></div>
                  <div class="tomato-clock" id="pvClock" data-mode="focus">
                    <svg class="tomato-svg" viewBox="0 0 460 480" role="img" aria-label="剩余时间">
                      <g class="crown">
                        <path d="M226 42C197 29 171 25 150 31c20 16 43 23 74 24Z"/>
                        <path d="M239 43C264 26 286 20 308 24c-17 18-39 28-69 32Z" class="crown-light"/>
                        <path d="M226 42C216 24 227 9 248 3c9 18 4 32-10 44Z"/>
                        <path d="M220 41c-10-9-28-12-42-8 10 11 24 16 44 16Z" class="crown-light"/>
                      </g>
                      <circle class="disc-main" cx="230" cy="255" r="210"/>
                      <path class="disc-lobe" d="M230 84c64-3 126 26 153 84-45-30-97-44-153-38-60-2-112 13-156 44 23-57 88-89 156-90Z"/>
                      <circle class="disc-inner" cx="230" cy="255" r="154"/>
                      <circle class="progress-track" cx="230" cy="255" r="173"/>
                      <circle class="progress-value" id="pvProgress" cx="230" cy="255" r="173" transform="rotate(-90 230 255)"/>
                      <g id="pvSeeds"></g>
                    </svg>
                    <div class="breath-scene" aria-hidden="true">
                      <div class="breath-aura"></div>
                      <svg class="cloud-breather" id="pvCloudBreather" viewBox="0 0 420 290">
                        <g class="cloud-body">
                          <circle cx="145" cy="160" r="66"/>
                          <circle cx="218" cy="119" r="88"/>
                          <circle cx="292" cy="160" r="66"/>
                          <rect x="80" y="142" width="278" height="98" rx="49"/>
                        </g>
                        <ellipse class="cloud-highlight" cx="190" cy="101" rx="46" ry="20"/>
                      </svg>
                    </div>
                    <div class="timer-readout">
                      <span class="round-label" id="pvRoundLabel">第 7 轮 · 专注中</span>
                      <strong class="time-value" id="pvTime">18:42</strong>
                      <span class="task-line" id="pvDialTask">potatoClock 任务系统</span>
                    </div>
                    <div class="breath-cue" id="pvBreathCue">
                      <strong id="pvBreathTitle">吸气</strong>
                      <span id="pvBreathHint">跟随云朵慢慢呼吸</span>
                    </div>
                  </div>
                </div>

                <div class="pv-task-current" id="pvCurrentTask"></div>

                <div class="duration-control" aria-label="本轮时长">
                  <button class="duration-step" id="pvDurationMinus" type="button">−</button>
                  <button class="duration-current" type="button"><span>本轮时长</span><strong id="pvDurationLabel">25 分钟</strong><svg viewBox="0 0 16 16"><path d="m4 6 4 4 4-4"/></svg></button>
                  <button class="duration-step" id="pvDurationPlus" type="button">＋</button>
                </div>

                <div class="controls" aria-label="计时控制">
                  <button class="icon-button" id="pvResetTimer" type="button" aria-label="重置">
                    <svg viewBox="0 0 24 24"><path d="M5.5 8.5A8 8 0 1 1 4 14"/><path d="M5.5 4v4.5H10"/></svg>
                  </button>
                  <button class="primary-control" id="pvToggleTimer" type="button">
                    <svg viewBox="0 0 24 24" id="pvToggleIcon"><path d="M8 5v14M16 5v14"/></svg>
                    <span id="pvToggleText">暂停</span>
                  </button>
                  <button class="icon-button" id="pvFinishTimer" type="button" aria-label="结束本轮">
                    <svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7 7 17"/></svg>
                  </button>
                </div>

                <button class="reminder-button" id="pvReminderButton" type="button">
                  <span class="armed-dot" id="pvArmedDot" aria-hidden="true"></span>
                  <span id="pvReminderCopy">正在检查 Mac 系统提醒…</span>
                  <svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>
                </button>
              </div>

              <aside class="pv-context-panel">
                <div class="pv-context-section" id="pvTaskSummary"></div>
                <div class="pv-context-section">
                  <h2>今天做了什么</h2>
                  <div class="pv-timeline" id="pvTodayTimeline"></div>
                </div>
              </aside>
            </div>
          </div>
        </section>

        <section class="pv-view" data-view="tasks">
          <div class="pv-page">
            <header class="pv-page-head">
              <div>
                <p class="pv-kicker">Tasks · 你的任务田</p>
                <h1><span class="pv-nowrap">有些事今天做完，</span><span class="pv-nowrap">有些事慢慢做成。</span></h1>
              </div>
              <p><span class="pv-sentence">短期任务用于收尾，长期任务承接持续投入。</span><span class="pv-sentence">是否完成始终由你决定。</span></p>
            </header>

            <form class="pv-task-add" id="pvTaskForm">
              <input id="pvTaskTitle" type="text" maxlength="80" placeholder="写下一件想推进的事…" autocomplete="off">
              <div class="pv-type-switch" aria-label="任务类型">
                <button class="active" type="button" data-new-type="long">长期</button>
                <button type="button" data-new-type="short">短期</button>
              </div>
              <button class="pv-add-button" type="submit">添加任务</button>
            </form>

            <div class="pv-task-toolbar">
              <div class="pv-status-tabs" aria-label="任务状态">
                <button class="active" type="button" data-task-status="active">进行中</button>
                <button type="button" data-task-status="completed">已完成</button>
              </div>
              <div class="pv-type-filters" aria-label="筛选任务类型">
                <button class="pv-filter-pill active" type="button" data-task-type="all">全部</button>
                <button class="pv-filter-pill" type="button" data-task-type="long">长期任务</button>
                <button class="pv-filter-pill" type="button" data-task-type="short">短期任务</button>
              </div>
            </div>

            <div id="pvTasksContent"></div>
          </div>
        </section>

        <section class="pv-view" data-view="review">
          <div class="pv-page">
            <header class="pv-page-head">
              <div>
                <p class="pv-kicker">Review · 时间去向</p>
                <h1><span class="pv-nowrap">时间去了哪里，</span><span class="pv-nowrap">一眼就知道。</span></h1>
              </div>
              <p><span class="pv-sentence">每一段颜色都对应一项任务。</span><span class="pv-sentence">无论是否完成，投入过的时间都会保留。</span></p>
            </header>

            <div class="pv-review-toolbar">
              <div class="pv-period-tabs" aria-label="统计周期">
                <button class="pv-period-tab" type="button" data-period="day">每天</button>
                <button class="pv-period-tab active" type="button" data-period="week">每周</button>
                <button class="pv-period-tab" type="button" data-period="month">每月</button>
              </div>
              <div class="pv-type-filters" aria-label="统计任务类型">
                <button class="pv-filter-pill active" type="button" data-stats-type="all">全部任务</button>
                <button class="pv-filter-pill" type="button" data-stats-type="long">长期任务</button>
                <button class="pv-filter-pill" type="button" data-stats-type="short">短期任务</button>
              </div>
            </div>

            <div class="pv-review-layout">
              <article class="pv-chart-card">
                <div class="pv-chart-head">
                  <div>
                    <p class="pv-kicker" id="pvChartKicker">This week</p>
                    <h2 id="pvChartTitle">这一周的时间花束</h2>
                  </div>
                  <div class="pv-chart-total" id="pvChartTotal"></div>
                </div>
                <div class="pv-chart-area" id="pvChartArea"></div>
              </article>

              <aside class="pv-rank-card">
                <h2>任务用时</h2>
                <p id="pvRankSubtitle">颜色越靠前，说明这段时间里投入越多。</p>
                <div id="pvRanking"></div>
              </aside>
            </div>
          </div>
        </section>
      </main>
    </div>

    <nav class="pv-mobile-nav" aria-label="移动端预览导航">
      ${mobileButton("timer", "计时", icons.timer)}
      ${mobileButton("tasks", "任务", icons.tasks)}
      ${mobileButton("review", "统计", icons.review)}
    </nav>

    <div class="pv-modal-scrim" id="pvModalScrim"></div>
    <section class="pv-task-modal" id="pvTaskModal" aria-hidden="true" aria-label="选择本轮任务">
      <header class="pv-modal-head">
        <div>
          <p class="pv-kicker">Choose a task</p>
          <h2>这一轮，做什么？</h2>
          <p>选中一项进行中的任务，本轮专注时间会归入它。</p>
        </div>
        <button class="pv-modal-close" id="pvCloseTaskModal" type="button" aria-label="关闭">×</button>
      </header>
      <div class="pv-chooser-tools">
        <input class="pv-search" id="pvTaskSearch" type="search" placeholder="搜索任务…" autocomplete="off">
        <button class="pv-filter-pill active" type="button" data-chooser-type="all">全部</button>
        <button class="pv-filter-pill" type="button" data-chooser-type="long">长期</button>
        <button class="pv-filter-pill" type="button" data-chooser-type="short">短期</button>
      </div>
      <div class="pv-chooser-list" id="pvChooserList"></div>
      <form class="pv-chooser-create" id="pvChooserCreate">
        <input id="pvChooserNewTitle" type="text" maxlength="80" placeholder="没有合适的？新建并选中…" autocomplete="off">
        <div class="pv-type-switch" aria-label="新任务类型">
          <button type="button" data-picker-new-type="long">长期</button>
          <button class="active" type="button" data-picker-new-type="short">短期</button>
        </div>
        <button class="pv-add-button" type="submit">新建</button>
      </form>
    </section>

    <div class="pv-preview-toast" id="pvToast" role="status" aria-live="polite">
      <span id="pvToastText"></span>
      <button id="pvToastAction" type="button">撤销</button>
    </div>
  `;

  const $id = (id) => document.getElementById(id);
  const progressRadius = 173;
  const progressCircumference = 2 * Math.PI * progressRadius;
  let toastTimer = null;
  let toastAction = null;

  function taskById(id) {
    return tasks.find((task) => task.id === id);
  }

  function selectedTask() {
    return taskById(state.selectedTaskId);
  }

  function serverTask(task) {
    return {
      id: task.id,
      title: task.title,
      type: task.type,
      status: task.status,
      colorKey: task.colorKey || "red",
      completedAt: task.completedAt ?? null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      archivedAt: task.archivedAt ?? null
    };
  }

  function localTimerSnapshot() {
    return {
      id: state.timerId || null,
      mode: state.mode,
      durationMs: Math.round(state.duration * 1000),
      remainingMs: Math.round(state.remaining * 1000),
      running: state.running,
      startedAt: state.startedAt,
      endsAt: state.endsAt,
      recorded: state.recorded,
      localReminderArmed: state.localReminderArmed,
      taskSegments: state.taskSegments,
      currentSegment: state.currentSegment ? { ...state.currentSegment } : null
    };
  }

  function saveLocal({ sync = true } = {}) {
    timerUpdatedAt = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 3,
      settings,
      settingsUpdatedAt,
      tasks: tasks.map(serverTask),
      history,
      selectedTaskId: state.selectedTaskId,
      timer: localTimerSnapshot(),
      timerUpdatedAt
    }));
    if (sync) scheduleSync();
  }

  function scheduleSync(delay = 500) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      void syncNow();
    }, delay);
  }

  async function syncNow() {
    if (syncing || !navigator.onLine) {
      state.syncStatus = navigator.onLine ? state.syncStatus : "offline";
      return;
    }
    syncing = true;
    state.syncStatus = "syncing";
    try {
      const response = await fetch("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          tasks: tasks.map(serverTask),
          sessions: history,
          settings,
          settingsUpdatedAt,
          liveState: {
            timer: localTimerSnapshot(),
            selectedTaskId: state.selectedTaskId,
            updatedAt: timerUpdatedAt,
            deviceId: state.deviceId
          }
        })
      });
      if (!response.ok) throw new Error(`同步失败：${response.status}`);
      const remote = await response.json();
      tasks = (remote.tasks || []).map((task) => ({
        ...task,
        color: COLORS[task.colorKey] || COLORS.red
      }));
      history = Array.isArray(remote.sessions) ? remote.sessions : history;
      if (remote.settings && Object.keys(remote.settings).length) {
        settings = {
          ...settings,
          ...remote.settings,
          durations: {
            ...settings.durations,
            ...(remote.settings.durations || {})
          }
        };
      }
      if (
        remote.liveState?.timer
        && Number(remote.liveState.updatedAt) > timerUpdatedAt
        && !state.running
        && state.duration - state.remaining < 1
      ) {
        const remoteTimer = remote.liveState.timer;
        state.timerId = remoteTimer.id || makeId("timer");
        state.mode = remoteTimer.mode || "focus";
        state.duration = Math.max(1, Math.round((Number(remoteTimer.durationMs) || 25 * 60000) / 1000));
        state.remaining = Math.max(0, Math.round((Number(remoteTimer.remainingMs) || state.duration * 1000) / 1000));
        state.running = Boolean(remoteTimer.running && remoteTimer.endsAt);
        state.startedAt = Number(remoteTimer.startedAt) || null;
        state.endsAt = Number(remoteTimer.endsAt) || null;
        state.recorded = Boolean(remoteTimer.recorded);
        state.localReminderArmed = Boolean(remoteTimer.localReminderArmed);
        state.taskSegments = Array.isArray(remoteTimer.taskSegments) ? remoteTimer.taskSegments : [];
        state.selectedTaskId = remote.liveState.selectedTaskId || state.selectedTaskId;
        timerUpdatedAt = Number(remote.liveState.updatedAt) || timerUpdatedAt;
        saveLocal({ sync: false });
        renderSelectedTask();
        renderTimer();
        renderTodayTimeline();
      }
      state.syncStatus = "synced";
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 3,
        settings,
        settingsUpdatedAt,
        tasks: tasks.map(serverTask),
        history,
        selectedTaskId: state.selectedTaskId,
        timer: localTimerSnapshot(),
        timerUpdatedAt
      }));
      renderTasks();
      renderSelectedTask();
      renderReview();
      renderTodayTimeline();
    } catch (error) {
      console.warn("数据暂时无法同步，会继续保存在本机。", error);
      state.syncStatus = "offline";
    } finally {
      syncing = false;
    }
  }

  function startOfLocalDay(date = new Date()) {
    const copy = new Date(date);
    copy.setHours(0, 0, 0, 0);
    return copy;
  }

  function localDateKey(value) {
    const date = new Date(value);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  function formatClock(value) {
    return new Date(value).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  }

  function taskMetrics(taskId) {
    let totalMs = 0;
    let todayMs = 0;
    let lastAt = null;
    const sessionIds = new Set();
    const today = localDateKey(Date.now());
    for (const entry of history) {
      if (entry.mode !== "focus") continue;
      for (const segment of entry.segments || []) {
        if (segment.taskId !== taskId) continue;
        totalMs += Number(segment.effectiveMs) || 0;
        sessionIds.add(entry.id);
        if (localDateKey(segment.endedAt || entry.endedAt) === today) {
          todayMs += Number(segment.effectiveMs) || 0;
        }
        lastAt = Math.max(lastAt || 0, Number(segment.endedAt) || Number(entry.endedAt) || 0);
      }
    }
    return { totalMin: totalMs / 60000, todayMin: todayMs / 60000, sessions: sessionIds.size, lastAt };
  }

  function relativeLastTime(timestamp) {
    if (!timestamp) return "还没有投入时间";
    const date = new Date(timestamp);
    const today = startOfLocalDay();
    const day = startOfLocalDay(date);
    const difference = Math.round((today - day) / 86400000);
    if (difference === 0) return `今天 ${formatClock(timestamp)}`;
    if (difference === 1) return "昨天";
    return `${difference} 天前`;
  }

  function buildStats() {
    const focusEntries = history.filter((entry) => entry.mode === "focus");
    const today = startOfLocalDay();
    const todayKey = localDateKey(today);
    const dayMap = new Map();
    for (const entry of focusEntries) {
      for (const segment of entry.segments || []) {
        if (!segment.taskId || localDateKey(segment.endedAt || entry.endedAt) !== todayKey) continue;
        dayMap.set(segment.taskId, (dayMap.get(segment.taskId) || 0) + (Number(segment.effectiveMs) || 0));
      }
    }
    const day = [...dayMap.entries()].map(([id, ms]) => ({ id, min: ms / 60000 }));

    const week = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() - offset);
      const key = localDateKey(date);
      const values = {};
      for (const entry of focusEntries) {
        for (const segment of entry.segments || []) {
          if (!segment.taskId || localDateKey(segment.endedAt || entry.endedAt) !== key) continue;
          values[segment.taskId] = (values[segment.taskId] || 0) + (Number(segment.effectiveMs) || 0) / 60000;
        }
      }
      week.push({
        label: offset === 0 ? "今天" : `周${"日一二三四五六"[date.getDay()]}`,
        sub: String(date.getDate()).padStart(2, "0"),
        today: offset === 0,
        values
      });
    }

    const year = today.getFullYear();
    const month = today.getMonth();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const weekCount = Math.ceil(daysInMonth / 7);
    const monthColumns = Array.from({ length: weekCount }, (_, index) => ({
      label: `第 ${index + 1} 周`,
      sub: `${String(index * 7 + 1).padStart(2, "0")}–${String(Math.min((index + 1) * 7, daysInMonth)).padStart(2, "0")}`,
      today: today.getDate() > index * 7 && today.getDate() <= (index + 1) * 7,
      values: {}
    }));
    for (const entry of focusEntries) {
      for (const segment of entry.segments || []) {
        const date = new Date(segment.endedAt || entry.endedAt);
        if (!segment.taskId || date.getFullYear() !== year || date.getMonth() !== month) continue;
        const weekIndex = Math.floor((date.getDate() - 1) / 7);
        const values = monthColumns[weekIndex].values;
        values[segment.taskId] = (values[segment.taskId] || 0) + (Number(segment.effectiveMs) || 0) / 60000;
      }
    }
    return { day, week, month: monthColumns };
  }

  async function localReminderApi(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      cache: "no-store"
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `提醒服务返回 ${response.status}`);
    return payload;
  }

  function reminderCopyText() {
    return state.mode === "focus"
      ? { title: "熟时 · 专注结束", body: "这一轮专注已经结束，起来休息一下吧。" }
      : { title: "熟时 · 休息结束", body: "休息好了，准备好再开始下一轮。" };
  }

  function shouldArmReminder() {
    return state.running && (state.mode === "focus" ? settings.remindOnFocusEnd : settings.remindOnBreakEnd);
  }

  async function armLocalReminder() {
    if (!localReminderService.available || !shouldArmReminder() || !state.endsAt) return false;
    try {
      await localReminderApi(`/api/reminders/${encodeURIComponent(state.timerId)}`, {
        method: "PUT",
        body: JSON.stringify({
          dueAt: state.endsAt,
          ...reminderCopyText()
        })
      });
      state.localReminderArmed = true;
      saveLocal({ sync: false });
      return true;
    } catch (error) {
      console.warn("无法布置 Mac 系统提醒。", error);
      state.localReminderArmed = false;
      saveLocal({ sync: false });
      return false;
    }
  }

  async function cancelLocalReminder() {
    if (!state.timerId) return;
    try {
      if (localReminderService.available) {
        await localReminderApi(`/api/reminders/${encodeURIComponent(state.timerId)}`, { method: "DELETE" });
      }
    } catch (error) {
      console.warn("取消 Mac 系统提醒失败。", error);
    }
    state.localReminderArmed = false;
    saveLocal({ sync: false });
    renderReminderUI();
  }

  async function detectLocalReminderService() {
    try {
      const health = await localReminderApi("/api/health");
      localReminderService.available = Boolean(health.capabilities?.localMacNotifications);
    } catch {
      localReminderService.available = false;
    }
    renderReminderUI();
    if (localReminderService.available && state.running) await armLocalReminder();
  }

  function renderReminderUI() {
    const copy = $id("pvReminderCopy");
    const dot = $id("pvArmedDot");
    if (!copy || !dot) return;
    dot.classList.remove("warn", "off");
    if (localReminderService.available) {
      const suffix = state.running && state.localReminderArmed ? "本轮已安排" : "关闭窗口也会提示";
      copy.innerHTML = `Mac 系统提醒已就绪 · <strong>${suffix}</strong>`;
      dot.classList.toggle("warn", state.running && !state.localReminderArmed);
    } else {
      copy.textContent = "Mac 本机提醒服务暂时不可用";
      dot.classList.add("off");
    }
  }

  async function testLocalReminder() {
    if (!localReminderService.available) {
      showToast("Mac 本机提醒服务暂时不可用", "知道了", () => {});
      return;
    }
    try {
      await localReminderApi("/api/reminders/test", { method: "POST" });
      showToast("Mac 系统测试提醒已发送", "知道了", () => {});
    } catch {
      showToast("Mac 系统测试提醒发送失败", "知道了", () => {});
    }
  }

  function typeLabel(type) {
    return type === "long" ? "长期" : "短期";
  }

  function formatDuration(minutes) {
    const safe = Math.max(0, Math.round(minutes));
    if (safe < 60) return `${safe}m`;
    const hours = Math.floor(safe / 60);
    const remainder = safe % 60;
    return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
  }

  function formatChineseDuration(minutes) {
    const safe = Math.max(0, Math.round(minutes));
    if (safe < 60) return `${safe} 分钟`;
    const hours = Math.floor(safe / 60);
    const remainder = safe % 60;
    return remainder ? `${hours} 小时 ${remainder} 分` : `${hours} 小时`;
  }

  function formatTimer(totalSeconds) {
    const safe = Math.max(0, Math.ceil(totalSeconds));
    return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
  }

  function seedMarkup(color, className = "pv-task-seed") {
    return `<span class="${className}" style="--task-color:${color}"></span>`;
  }

  function chipMarkup(task) {
    return `<span class="pv-type-chip ${task.type}">${typeLabel(task.type)}</span>`;
  }

  function buildSeeds() {
    const layer = $id("pvSeeds");
    for (let index = 0; index < 25; index += 1) {
      const angle = (index / 25) * Math.PI * 2 - Math.PI / 2;
      const x = 230 + 194 * Math.cos(angle);
      const y = 255 + 194 * Math.sin(angle);
      const rotation = (index / 25) * 360;
      const seed = document.createElementNS(svgNamespace, "ellipse");
      seed.setAttribute("class", "seed");
      seed.setAttribute("cx", x.toFixed(2));
      seed.setAttribute("cy", y.toFixed(2));
      seed.setAttribute("rx", "4.7");
      seed.setAttribute("ry", "9.2");
      seed.setAttribute("transform", `rotate(${rotation.toFixed(1)} ${x.toFixed(2)} ${y.toFixed(2)})`);
      layer.appendChild(seed);
    }
  }

  function renderBreathCue() {
    if (state.mode !== "short") return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      $id("pvBreathTitle").textContent = "自在地呼吸";
      $id("pvBreathHint").textContent = "跟随自己舒服的节奏";
      return;
    }
    const phase = Date.now() % 12000;
    if (phase < 4000) {
      $id("pvBreathTitle").textContent = "吸气";
      $id("pvBreathHint").textContent = `${Math.ceil((4000 - phase) / 1000)} 秒 · 跟着云朵慢慢变大`;
    } else if (phase < 6000) {
      $id("pvBreathTitle").textContent = "轻轻停住";
      $id("pvBreathHint").textContent = `${Math.ceil((6000 - phase) / 1000)} 秒 · 不用用力`;
    } else {
      $id("pvBreathTitle").textContent = "呼气";
      $id("pvBreathHint").textContent = `${Math.ceil((12000 - phase) / 1000)} 秒 · 跟着云朵慢慢变小`;
    }
  }

  function renderTimer() {
    const remaining = state.remaining;
    const progress = Math.min(1, Math.max(0, (state.duration - remaining) / state.duration));
    const shown = formatTimer(remaining);
    const task = selectedTask();
    const totalMinutes = Math.round(state.duration / 60);
    const filled = progress >= 1 ? 25 : Math.floor(progress * 25);
    const activeSeed = progress > 0 && progress < 1 ? filled : -1;
    const completedToday = history.filter((entry) => (
      entry.mode === "focus"
      && entry.completed
      && localDateKey(entry.endedAt) === localDateKey(Date.now())
    )).length;

    $id("pvClock").dataset.mode = state.mode;
    $id("pvTime").textContent = shown;
    const elapsed = state.duration - remaining;
    const status = state.running ? (state.mode === "focus" ? "专注中" : "休息中") : elapsed > 1 ? "已暂停" : "准备开始";
    $id("pvRoundLabel").textContent = state.mode === "focus"
      ? `第 ${completedToday + 1} 轮 · ${status}`
      : `${state.mode === "short" ? "短休" : "长休"} · ${status === "准备开始" ? "跟着云呼吸" : status}`;
    $id("pvDialTask").textContent = task ? task.title : "选择一个任务";
    $id("pvDateKicker").textContent = `${new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date()).toUpperCase()} · ${completedToday + 1} 轮`;
    $id("pvDurationLabel").textContent = `${totalMinutes} 分钟`;
    $id("pvProgress").style.strokeDasharray = String(progressCircumference);
    $id("pvProgress").style.strokeDashoffset = String(progressCircumference * (1 - progress));
    $id("pvToggleText").textContent = state.running ? "暂停" : elapsed > 1 ? "继续" : "开始";
    $id("pvToggleIcon").innerHTML = state.running
      ? '<path d="M8 5v14M16 5v14"/>'
      : '<path d="m9 6 9 6-9 6V6Z"/>';

    [...$id("pvSeeds").children].forEach((seed, index) => {
      seed.classList.toggle("done", index < filled);
      seed.classList.toggle("now", index === activeSeed);
    });

    document.querySelectorAll("[data-timer-mode]").forEach((button) => {
      button.classList.toggle("active", button.dataset.timerMode === state.mode);
    });
    document.querySelectorAll("[data-timer-mode] span").forEach((span, index) => {
      const modes = ["focus", "short", "long"];
      const minutes = state.mode === modes[index] ? totalMinutes : settings.durations[modes[index]];
      span.textContent = String(minutes).padStart(2, "0");
    });

    const live = document.querySelector(".pv-timeline-row.current span b");
    if (live) live.textContent = shown;
    renderBreathCue();
    renderReminderUI();
  }

  function renderSelectedTask() {
    const task = selectedTask();
    const card = $id("pvCurrentTask");
    if (!task) {
      card.innerHTML = `
        <span class="pv-task-seed" style="--task-color:var(--tomato)"></span>
        <span class="pv-current-copy"><small>这一轮用于</small><strong>还没有选择任务</strong></span>
        <span></span>
        <button class="pv-change-task" id="pvChooseTask" type="button">选择任务</button>
      `;
    } else {
      card.innerHTML = `
        ${seedMarkup(task.color)}
        <span class="pv-current-copy"><small>这一轮用于</small><strong>${escapeHtml(task.title)}</strong></span>
        ${chipMarkup(task)}
        <button class="pv-change-task" id="pvChooseTask" type="button">更换任务</button>
      `;
    }
    $id("pvChooseTask").addEventListener("click", openTaskModal);
    renderTaskSummary();
  }

  function renderTaskSummary() {
    const task = selectedTask();
    if (!task) {
      $id("pvTaskSummary").innerHTML = "<h2>正在推进</h2><div class='pv-empty-state'>还没有选择任务</div>";
      return;
    }
    const metrics = taskMetrics(task.id);
    $id("pvTaskSummary").innerHTML = `
      <p class="pv-kicker">Current task</p>
      <h2>正在推进</h2>
      <div class="pv-task-summary-title">
        ${seedMarkup(task.color)}
        <span><strong>${escapeHtml(task.title)}</strong><small>${typeLabel(task.type)}任务 · 归属于你的手动目标</small></span>
      </div>
      <div class="pv-metrics">
        <div class="pv-metric"><strong>${formatDuration(metrics.totalMin)}</strong><span>累计投入</span></div>
        <div class="pv-metric"><strong>${metrics.sessions}</strong><span>专注轮数</span></div>
        <div class="pv-metric"><strong>${formatDuration(metrics.todayMin)}</strong><span>今天投入</span></div>
      </div>
    `;
  }

  function renderTodayTimeline() {
    const today = localDateKey(Date.now());
    const rows = [];
    for (const entry of history.filter((item) => item.mode === "focus" && localDateKey(item.endedAt) === today)) {
      for (const segment of entry.segments || []) {
        const task = taskById(segment.taskId);
        rows.push({
          time: formatClock(segment.startedAt || entry.startedAt),
          color: task?.color || COLORS.sage,
          title: task?.title || "未归类专注",
          text: `${entry.completed ? "已完成" : "提前结束"} · ${Math.max(1, Math.round((Number(segment.effectiveMs) || 0) / 60000))} 分钟`
        });
      }
    }
    rows.sort((a, b) => a.time.localeCompare(b.time));
    if (state.mode === "focus" && !state.recorded && state.duration - state.remaining > 1) {
      const task = selectedTask();
      rows.push({
        time: formatClock(state.startedAt || Date.now()),
        color: task?.color || COLORS.sage,
        title: task?.title || "未归类专注",
        current: true,
        text: `${state.running ? "正在专注" : "已暂停"} · 还剩 <b>${formatTimer(state.remaining)}</b>`
      });
    }
    $id("pvTodayTimeline").innerHTML = rows.length ? rows.map((row) => {
      return `
        <div class="pv-timeline-row${row.current ? " current" : ""}" style="--task-color:${row.color}">
          <time>${row.time}</time>
          <div class="pv-timeline-card"><strong>${escapeHtml(row.title)}</strong><span>${row.text}</span></div>
        </div>
      `;
    }).join("") : '<div class="pv-empty-state">今天完成第一轮后，任务会出现在这里。</div>';
  }

  function renderPage() {
    document.querySelectorAll(".pv-view").forEach((view) => {
      view.classList.toggle("active", view.dataset.view === state.page);
    });
    root.querySelectorAll("button[data-page]").forEach((button) => {
      button.classList.toggle("active", button.dataset.page === state.page);
    });
  }

  function renderTaskStats(task) {
    const metrics = taskMetrics(task.id);
    const label = task.status === "completed" && task.completedAt
      ? `完成于 ${formatClock(task.completedAt)}`
      : `最近：${relativeLastTime(metrics.lastAt)}`;
    return `
      <div class="pv-task-meta">
        <span>累计 <b>${formatDuration(metrics.totalMin)}</b></span>
        <span><b>${metrics.sessions}</b> 轮</span>
        <span>${label}</span>
      </div>
    `;
  }

  function taskCardMarkup(task) {
    if (task.status === "completed") {
      return `
        <article class="pv-task-card completed" style="--task-color:${task.color}">
          <span class="pv-done-marker">✓</span>
          <div class="pv-task-body">
            <div class="pv-task-title-row"><strong>${escapeHtml(task.title)}</strong>${chipMarkup(task)}</div>
            ${renderTaskStats(task)}
          </div>
          <button class="pv-task-more" type="button" data-reopen="${task.id}" title="重新打开">↺</button>
        </article>
      `;
    }
    return `
      <article class="pv-task-card" style="--task-color:${task.color}">
        <button class="pv-complete-box" type="button" data-complete="${task.id}" aria-label="将 ${escapeHtml(task.title)} 标记为完成" title="由你确认任务完成"></button>
        <div class="pv-task-body">
          <div class="pv-task-title-row"><strong>${escapeHtml(task.title)}</strong>${chipMarkup(task)}</div>
          ${renderTaskStats(task)}
        </div>
        <button class="pv-task-more" type="button" data-edit="${task.id}" aria-label="修改任务名称" title="修改任务名称">···</button>
      </article>
    `;
  }

  function renderTasks() {
    document.querySelectorAll("[data-task-status]").forEach((button) => {
      button.classList.toggle("active", button.dataset.taskStatus === state.taskStatus);
    });
    document.querySelectorAll("[data-task-type]").forEach((button) => {
      button.classList.toggle("active", button.dataset.taskType === state.taskType);
    });

    const filtered = tasks.filter((task) => (
      task.status === state.taskStatus
      && (state.taskType === "all" || task.type === state.taskType)
    ));
    const container = $id("pvTasksContent");

    if (state.taskStatus === "completed") {
      container.innerHTML = filtered.length
        ? `<div class="pv-completed-list">${filtered.map(taskCardMarkup).join("")}</div>`
        : '<div class="pv-task-column"><div class="pv-empty-state">还没有已完成的任务。<br>完成任务后，它和投入过的时间都会保留在这里。</div></div>';
      bindTaskActions(container);
      return;
    }

    const columns = [
      { type: "long", title: "长期任务", copy: "可以持续投入数周、数月，不急着一次做完。" },
      { type: "short", title: "短期任务", copy: "近期准备收尾的具体事项，仍然由你决定何时完成。" }
    ];
    container.innerHTML = `
      <div class="pv-task-columns">
        ${columns.map((column) => {
          const columnTasks = filtered.filter((task) => task.type === column.type);
          return `
            <section class="pv-task-column ${column.type}">
              <header class="pv-column-head">
                <div><h2>${column.title}</h2><p>${column.copy}</p></div>
                <span class="pv-column-count">${columnTasks.length}</span>
              </header>
              <div class="pv-task-list">
                ${columnTasks.length ? columnTasks.map(taskCardMarkup).join("") : '<div class="pv-empty-state">这里暂时没有任务。</div>'}
              </div>
            </section>
          `;
        }).join("")}
      </div>
    `;
    bindTaskActions(container);
  }

  function bindTaskActions(container) {
    container.querySelectorAll("[data-complete]").forEach((button) => {
      button.addEventListener("click", () => {
        const task = taskById(button.dataset.complete);
        if (!task) return;
        task.status = "completed";
        task.completedAt = Date.now();
        task.updatedAt = Date.now();
        saveLocal();
        renderTasks();
        renderChooser();
        renderTaskSummary();
        showToast(`“${task.title}”已由你标记完成，历史统计仍然保留`, "撤销", () => {
          task.status = "active";
          task.completedAt = null;
          task.updatedAt = Date.now();
          saveLocal();
          renderTasks();
          renderChooser();
          renderTaskSummary();
        });
      });
    });
    container.querySelectorAll("[data-reopen]").forEach((button) => {
      button.addEventListener("click", () => {
        const task = taskById(button.dataset.reopen);
        if (!task) return;
        task.status = "active";
        task.completedAt = null;
        task.updatedAt = Date.now();
        saveLocal();
        renderTasks();
        renderChooser();
        renderTaskSummary();
        showToast("任务已重新打开", "知道了", () => {});
      });
    });
    container.querySelectorAll("[data-edit]").forEach((button) => {
      button.addEventListener("click", () => {
        const task = taskById(button.dataset.edit);
        if (!task) return;
        const nextTitle = window.prompt("修改任务名称", task.title)?.trim();
        if (!nextTitle || nextTitle === task.title) return;
        task.title = nextTitle.slice(0, 120);
        task.updatedAt = Date.now();
        saveLocal();
        renderTasks();
        renderChooser();
        renderSelectedTask();
        renderTodayTimeline();
        renderReview();
        showToast("任务名称已更新", "知道了", () => {});
      });
    });
  }

  function activeChoices() {
    return tasks.filter((task) => {
      if (task.status !== "active") return false;
      if (state.pickerFilter !== "all" && task.type !== state.pickerFilter) return false;
      if (state.pickerQuery && !task.title.toLowerCase().includes(state.pickerQuery.toLowerCase())) return false;
      return true;
    });
  }

  function renderChooser() {
    document.querySelectorAll("[data-chooser-type]").forEach((button) => {
      button.classList.toggle("active", button.dataset.chooserType === state.pickerFilter);
    });
    document.querySelectorAll("[data-picker-new-type]").forEach((button) => {
      button.classList.toggle("active", button.dataset.pickerNewType === state.pickerNewType);
    });
    const choices = activeChoices();
    const list = $id("pvChooserList");
    list.innerHTML = `
      <button class="pv-task-choice${state.selectedTaskId ? "" : " selected"}" type="button" data-choose-task="" style="--task-color:${COLORS.sage}">
        ${seedMarkup(COLORS.sage)}
        <span class="pv-choice-copy">
          <strong>暂不归类</strong>
          <small>直接开始专注，之后可以在统计中补绑任务</small>
        </span>
        <span class="pv-choice-check">✓</span>
      </button>
    ` + (choices.length
      ? choices.map((task) => {
          const metrics = taskMetrics(task.id);
          return `
          <button class="pv-task-choice${task.id === state.selectedTaskId ? " selected" : ""}" type="button" data-choose-task="${task.id}" style="--task-color:${task.color}">
            ${seedMarkup(task.color)}
            <span class="pv-choice-copy">
              <strong>${escapeHtml(task.title)}</strong>
              <small>${chipMarkup(task)}<span>累计 ${formatDuration(metrics.totalMin)} · ${metrics.sessions} 轮 · ${relativeLastTime(metrics.lastAt)}</span></small>
            </span>
            <span class="pv-choice-check">✓</span>
          </button>
        `;
        }).join("")
      : '<div class="pv-empty-state">没有符合条件的进行中任务。<br>可以在下方直接新建。</div>');
    list.querySelectorAll("[data-choose-task]").forEach((button) => {
      button.addEventListener("click", () => {
        selectTaskForTimer(button.dataset.chooseTask || null);
        closeTaskModal();
        showToast(selectedTask() ? `本轮任务已切换为“${selectedTask().title}”` : "这一轮将记为未归类专注", "知道了", () => {});
      });
    });
  }

  function openTaskModal() {
    renderChooser();
    $id("pvModalScrim").classList.add("open");
    $id("pvTaskModal").classList.add("open");
    $id("pvTaskModal").setAttribute("aria-hidden", "false");
    setTimeout(() => $id("pvTaskSearch").focus(), 180);
  }

  function closeTaskModal() {
    $id("pvModalScrim").classList.remove("open");
    $id("pvTaskModal").classList.remove("open");
    $id("pvTaskModal").setAttribute("aria-hidden", "true");
  }

  function addTask(title, type, select = false) {
    const clean = title.trim();
    if (!clean) return null;
    const colorKey = COLOR_KEYS[tasks.length % COLOR_KEYS.length];
    const now = Date.now();
    const task = {
      id: makeId("task"),
      title: clean,
      type,
      status: "active",
      colorKey,
      color: COLORS[colorKey],
      completedAt: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null
    };
    tasks.unshift(task);
    if (select) state.selectedTaskId = task.id;
    saveLocal();
    renderTasks();
    renderChooser();
    renderSelectedTask();
    renderTimer();
    return task;
  }

  function statTaskIds() {
    return tasks.filter((task) => state.statsType === "all" || task.type === state.statsType).map((task) => task.id);
  }

  function rankingFor(values, allowedIds) {
    const totals = new Map();
    const add = (id, minutes) => {
      if (!allowedIds.includes(id)) return;
      totals.set(id, (totals.get(id) || 0) + minutes);
    };
    if (Array.isArray(values) && values.length && values[0].values) {
      values.forEach((column) => Object.entries(column.values).forEach(([id, minutes]) => add(id, minutes)));
    } else {
      values.forEach((item) => add(item.id, item.min));
    }
    return [...totals.entries()]
      .map(([id, minutes]) => ({ task: taskById(id), minutes }))
      .sort((a, b) => b.minutes - a.minutes);
  }

  function renderReview() {
    document.querySelectorAll("[data-period]").forEach((button) => {
      button.classList.toggle("active", button.dataset.period === state.period);
    });
    document.querySelectorAll("[data-stats-type]").forEach((button) => {
      button.classList.toggle("active", button.dataset.statsType === state.statsType);
    });

    stats = buildStats();
    const allowedIds = statTaskIds();
    const now = new Date();
    const monthName = new Intl.DateTimeFormat("en-US", { month: "long" }).format(now).toUpperCase();
    const dayNumber = now.getDate();
    const labels = {
      day: ["今天", "今天的时间花束", `TODAY · ${dayNumber} ${monthName.slice(0, 3)}`],
      week: ["最近七天", "最近七天的时间花束", "LAST 7 DAYS"],
      month: ["本月", "这个月的时间花束", `THIS MONTH · ${monthName}`]
    };
    $id("pvChartTitle").textContent = labels[state.period][1];
    $id("pvChartKicker").textContent = labels[state.period][2];

    const chartArea = $id("pvChartArea");
    let ranking;
    let totalMinutes;

    if (state.period === "day") {
      const items = stats.day.filter((item) => allowedIds.includes(item.id));
      ranking = rankingFor(items, allowedIds);
      totalMinutes = ranking.reduce((sum, item) => sum + item.minutes, 0);
      chartArea.innerHTML = renderDayChart(items, totalMinutes);
    } else {
      const source = stats[state.period];
      ranking = rankingFor(source, allowedIds);
      totalMinutes = ranking.reduce((sum, item) => sum + item.minutes, 0);
      chartArea.innerHTML = renderColumnChart(source, allowedIds);
    }

    if (totalMinutes >= 60) {
      $id("pvChartTotal").innerHTML = `<strong>${Math.floor(totalMinutes / 60)}<small>小时 ${totalMinutes % 60} 分</small></strong><span>${labels[state.period][0]}的有效专注</span>`;
    } else {
      $id("pvChartTotal").innerHTML = `<strong>${totalMinutes}<small>分钟</small></strong><span>${labels[state.period][0]}的有效专注</span>`;
    }

    const rank = $id("pvRanking");
    if (!ranking.length) {
      rank.innerHTML = '<div class="pv-rank-empty">这个周期还没有符合条件的任务记录。</div>';
    } else {
      rank.innerHTML = ranking.map((item) => {
        const percent = totalMinutes ? Math.round((item.minutes / totalMinutes) * 100) : 0;
        return `
          <div class="pv-rank-row" style="--task-color:${item.task.color}">
            ${seedMarkup(item.task.color)}
            <div class="pv-rank-copy">
              <div class="pv-rank-title-row"><strong>${escapeHtml(item.task.title)}</strong>${chipMarkup(item.task)}</div>
              <div class="pv-rank-bar"><i style="width:${percent}%"></i></div>
            </div>
            <div class="pv-rank-time"><strong>${formatDuration(item.minutes)}</strong><span>${percent}%</span></div>
          </div>
        `;
      }).join("");
    }
  }

  function renderDayChart(items, total) {
    const todayKey = localDateKey(Date.now());
    const completedRounds = history.filter((entry) => (
      entry.mode === "focus"
      && entry.completed
      && localDateKey(entry.endedAt) === todayKey
    )).length;
    const segments = items.map((item) => {
      const task = taskById(item.id);
      const percent = total ? (item.min / total) * 100 : 0;
      return `<span class="pv-day-segment" style="width:${percent}%;--segment-color:${task.color}" title="${escapeHtml(task.title)}">${percent >= 12 ? formatDuration(item.min) : ""}</span>`;
    }).join("");
    const top = items.slice().sort((a, b) => b.min - a.min)[0];
    return `
      <div class="pv-day-ribbon-wrap">
        <div class="pv-day-ribbon-label"><strong>今天</strong><span>按有效专注时间计算，不包含休息和暂停</span></div>
        <div class="pv-day-ribbon">${segments}</div>
        <div class="pv-day-axis"><span>09:00</span><span>11:00</span><span>13:00</span><span>15:00</span><span>17:00</span></div>
        <div class="pv-day-detail">
          <div><strong>${completedRounds} 轮</strong><span>完整完成的专注轮次</span></div>
          <div><strong>${items.length} 项</strong><span>今天推进的任务</span></div>
          <div><strong>${top ? formatDuration(top.min) : "0m"}</strong><span>${top ? escapeHtml(taskById(top.id).title) : "今日最长投入"}</span></div>
        </div>
      </div>
    `;
  }

  function renderColumnChart(source, allowedIds) {
    const normalized = source.map((column) => {
      const parts = Object.entries(column.values)
        .filter(([id]) => allowedIds.includes(id))
        .map(([id, min]) => ({ task: taskById(id), min }));
      return { ...column, parts, total: parts.reduce((sum, part) => sum + part.min, 0) };
    });
    const max = Math.max(1, ...normalized.map((column) => column.total));
    return `
      <div class="pv-column-chart" style="--columns:${normalized.length}">
        ${normalized.map((column) => {
          const height = column.total ? Math.max(6, (column.total / max) * 100) : 0;
          const segments = column.parts.map((part) => {
            const segmentHeight = column.total ? (part.min / column.total) * 100 : 0;
            return `<i class="pv-bar-segment" style="height:${segmentHeight}%;--segment-color:${part.task.color}" title="${escapeHtml(part.task.title)} · ${formatDuration(part.min)}"></i>`;
          }).join("");
          return `
            <div class="pv-column${column.today ? " today" : ""}">
              <span class="pv-column-value">${column.total ? formatDuration(column.total) : ""}</span>
              <div class="pv-column-bar-wrap"><div class="pv-column-bar" style="height:${height}%">${segments}</div></div>
              <strong class="pv-column-label">${column.label}</strong>
              <span class="pv-column-sub">${column.sub}</span>
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  function showToast(message, actionLabel = "知道了", action = () => {}) {
    $id("pvToastText").textContent = message;
    $id("pvToastAction").textContent = actionLabel;
    toastAction = action;
    $id("pvToast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $id("pvToast").classList.remove("show"), 4200);
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function flushCurrentSegment(stopAt = Date.now()) {
    if (!state.currentSegment) return;
    const current = state.currentSegment;
    const effectiveMs = Math.max(0, stopAt - current.startedAt);
    if (effectiveMs > 0) {
      const last = state.taskSegments[state.taskSegments.length - 1];
      if (last && last.taskId === current.taskId && last.endedAt === current.startedAt) {
        last.endedAt = stopAt;
        last.effectiveMs += effectiveMs;
      } else {
        state.taskSegments.push({
          id: makeId("segment"),
          taskId: current.taskId,
          startedAt: current.startedAt,
          endedAt: stopAt,
          effectiveMs
        });
      }
    }
    state.currentSegment = null;
  }

  async function startTimer() {
    if (state.recorded || state.remaining <= 0) {
      beginTimer(state.mode, false, Math.round(state.duration / 60));
    }
    const now = Date.now();
    if (!state.startedAt) state.startedAt = now;
    state.running = true;
    state.endsAt = now + state.remaining * 1000;
    state.currentSegment = {
      taskId: state.mode === "focus" ? state.selectedTaskId : null,
      startedAt: now,
      effectiveMs: 0
    };
    saveLocal();
    renderTimer();
    renderTodayTimeline();
    await armLocalReminder();
  }

  function pauseTimer() {
    if (!state.running) return;
    const now = Date.now();
    state.remaining = Math.max(0, Math.ceil((state.endsAt - now) / 1000));
    flushCurrentSegment(now);
    state.running = false;
    state.endsAt = null;
    saveLocal();
    renderTimer();
    renderTodayTimeline();
    void cancelLocalReminder();
  }

  function beginTimer(mode, autoStart = false, customMinutes = null) {
    if (state.localReminderArmed) void cancelLocalReminder();
    const minutes = customMinutes || settings.durations[mode];
    state.timerId = makeId("timer");
    state.mode = mode;
    state.duration = minutes * 60;
    state.remaining = state.duration;
    state.running = false;
    state.endsAt = null;
    state.startedAt = null;
    state.recorded = false;
    state.localReminderArmed = false;
    state.taskSegments = [];
    state.currentSegment = null;
    saveLocal();
    renderTimer();
    renderTodayTimeline();
    if (autoStart) void startTimer();
  }

  function switchTimerMode(mode, autoStart = false) {
    if (mode === state.mode) return;
    if (state.running || state.duration - state.remaining > 1) {
      const confirmed = window.confirm("切换模式会结束当前这一轮尚未记录的时间，确定切换吗？");
      if (!confirmed) return;
    }
    beginTimer(mode, autoStart);
  }

  function selectTaskForTimer(taskId) {
    const now = Date.now();
    if (state.running) {
      state.remaining = Math.max(0, Math.ceil((state.endsAt - now) / 1000));
      flushCurrentSegment(now);
      state.currentSegment = { taskId, startedAt: now, effectiveMs: 0 };
    }
    state.selectedTaskId = taskId;
    saveLocal();
    renderSelectedTask();
    renderTimer();
    renderTodayTimeline();
    if (state.running) void armLocalReminder();
  }

  function adjustTimerDuration(targetMinutes) {
    const target = Math.min(180, Math.max(5, Math.round(targetMinutes)));
    const elapsed = state.duration - state.remaining;
    if (target * 60 <= elapsed) {
      showToast("已经进行的时间比新时长还长，请选择更长的时长", "知道了", () => {});
      return;
    }
    state.duration = target * 60;
    state.remaining = Math.max(1, state.duration - elapsed);
    if (state.running) state.endsAt = Date.now() + state.remaining * 1000;
    saveLocal();
    renderTimer();
    if (state.running) void armLocalReminder();
  }

  async function completeTimer(completed) {
    if (state.recorded) return;
    const now = Date.now();
    const stopAt = completed && state.endsAt ? Math.min(now, state.endsAt) : now;
    if (state.currentSegment) flushCurrentSegment(stopAt);
    const plannedElapsedMs = completed
      ? state.duration * 1000
      : Math.max(0, state.duration - state.remaining) * 1000;
    const trackedMs = state.taskSegments.reduce((sum, segment) => sum + segment.effectiveMs, 0);
    if (plannedElapsedMs - trackedMs > 1000) {
      const missing = plannedElapsedMs - trackedMs;
      state.taskSegments.unshift({
        id: makeId("segment"),
        taskId: state.mode === "focus" ? state.selectedTaskId : null,
        startedAt: (state.startedAt || stopAt - missing),
        endedAt: stopAt,
        effectiveMs: missing
      });
    }
    const actualMs = state.taskSegments.reduce((sum, segment) => sum + segment.effectiveMs, 0);
    history.push({
      id: state.timerId,
      mode: state.mode,
      durationMs: state.duration * 1000,
      actualMs,
      completed,
      startedAt: state.startedAt || stopAt,
      endedAt: stopAt,
      taskId: state.mode === "focus" ? state.selectedTaskId : null,
      segments: state.taskSegments.map((segment) => ({ ...segment })),
      updatedAt: now
    });
    state.running = false;
    state.remaining = 0;
    state.endsAt = null;
    state.recorded = true;
    state.currentSegment = null;
    saveLocal();
    void cancelLocalReminder();
    renderTimer();
    renderTodayTimeline();
    renderTasks();
    renderReview();
    const minutes = Math.max(1, Math.round(actualMs / 60000));
    if (completed && state.mode === "focus") {
      showToast(`专注完成，已记录约 ${minutes} 分钟`, "开始短休", () => beginTimer("short", true));
    } else if (completed) {
      showToast(`休息完成，已记录约 ${minutes} 分钟`, "再专注一轮", () => beginTimer("focus", true));
    } else {
      showToast(`本轮已结束，保留了约 ${minutes} 分钟的有效专注`, "知道了", () => {});
    }
  }

  function reconcileTimer() {
    if (!state.running || !state.endsAt) return;
    const remainingMs = state.endsAt - Date.now();
    if (remainingMs <= 0) {
      state.remaining = 0;
      void completeTimer(true);
    } else {
      state.remaining = Math.ceil(remainingMs / 1000);
      renderTimer();
    }
  }

  function bindEvents() {
    root.querySelectorAll("button[data-page]").forEach((button) => {
      button.addEventListener("click", () => {
        state.page = button.dataset.page;
        renderPage();
        if (state.page === "review") renderReview();
        if (state.page === "tasks") renderTasks();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    $id("pvToggleTimer").addEventListener("click", () => {
      if (state.running) pauseTimer();
      else void startTimer();
    });

    document.querySelectorAll("[data-timer-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        switchTimerMode(button.dataset.timerMode);
        if (state.mode === "short") {
          const offset = Date.now() % 12000;
          $id("pvCloudBreather").style.animationDelay = `-${offset}ms`;
          $id("pvClock").querySelector(".breath-aura").style.animationDelay = `-${offset}ms`;
        }
      });
    });

    $id("pvDurationMinus").addEventListener("click", () => {
      adjustTimerDuration(Math.round(state.duration / 60) - 5);
    });
    $id("pvDurationPlus").addEventListener("click", () => {
      adjustTimerDuration(Math.round(state.duration / 60) + 5);
    });
    $id("pvResetTimer").addEventListener("click", () => {
      beginTimer(state.mode, false, Math.round(state.duration / 60));
      showToast("本轮已回到开始", "知道了", () => {});
    });
    $id("pvFinishTimer").addEventListener("click", () => {
      if (state.duration - state.remaining < 1) {
        showToast("这一轮还没有开始", "知道了", () => {});
        return;
      }
      if (state.running) {
        state.remaining = Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000));
        state.running = false;
        state.endsAt = null;
      }
      void completeTimer(false);
    });
    $id("pvReminderButton").addEventListener("click", testLocalReminder);

    document.querySelectorAll("[data-new-type]").forEach((button) => {
      button.addEventListener("click", () => {
        state.newTaskType = button.dataset.newType;
        document.querySelectorAll("[data-new-type]").forEach((item) => item.classList.toggle("active", item === button));
      });
    });
    $id("pvTaskForm").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $id("pvTaskTitle");
      const added = addTask(input.value, state.newTaskType);
      if (!added) return;
      input.value = "";
      showToast(`已添加${typeLabel(added.type)}任务“${added.title}”`, "知道了", () => {});
    });

    document.querySelectorAll("[data-task-status]").forEach((button) => {
      button.addEventListener("click", () => {
        state.taskStatus = button.dataset.taskStatus;
        renderTasks();
      });
    });
    document.querySelectorAll("[data-task-type]").forEach((button) => {
      button.addEventListener("click", () => {
        state.taskType = button.dataset.taskType;
        renderTasks();
      });
    });

    $id("pvCloseTaskModal").addEventListener("click", closeTaskModal);
    $id("pvModalScrim").addEventListener("click", closeTaskModal);
    $id("pvTaskSearch").addEventListener("input", () => {
      state.pickerQuery = $id("pvTaskSearch").value;
      renderChooser();
    });
    document.querySelectorAll("[data-chooser-type]").forEach((button) => {
      button.addEventListener("click", () => {
        state.pickerFilter = button.dataset.chooserType;
        renderChooser();
      });
    });
    document.querySelectorAll("[data-picker-new-type]").forEach((button) => {
      button.addEventListener("click", () => {
        state.pickerNewType = button.dataset.pickerNewType;
        renderChooser();
      });
    });
    $id("pvChooserCreate").addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $id("pvChooserNewTitle");
      const added = addTask(input.value, state.pickerNewType, false);
      if (!added) return;
      selectTaskForTimer(added.id);
      input.value = "";
      closeTaskModal();
      showToast(`已新建并选中“${added.title}”`, "知道了", () => {});
    });

    document.querySelectorAll("[data-period]").forEach((button) => {
      button.addEventListener("click", () => {
        state.period = button.dataset.period;
        renderReview();
      });
    });
    document.querySelectorAll("[data-stats-type]").forEach((button) => {
      button.addEventListener("click", () => {
        state.statsType = button.dataset.statsType;
        renderReview();
      });
    });

    $id("pvToastAction").addEventListener("click", () => {
      if (typeof toastAction === "function") toastAction();
      $id("pvToast").classList.remove("show");
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeTaskModal();
    });
  }

  buildSeeds();
  bindEvents();
  if (state.running && !state.currentSegment) {
    state.currentSegment = {
      taskId: state.mode === "focus" ? state.selectedTaskId : null,
      startedAt: Date.now(),
      effectiveMs: 0
    };
  }
  if (state.mode === "short") {
    const offset = Date.now() % 12000;
    $id("pvCloudBreather").style.animationDelay = `-${offset}ms`;
    $id("pvClock").querySelector(".breath-aura").style.animationDelay = `-${offset}ms`;
  }
  renderSelectedTask();
  renderTodayTimeline();
  renderTimer();
  renderTasks();
  renderReview();
  detectLocalReminderService();
  reconcileTimer();
  void syncNow();

  setInterval(() => {
    if (state.mode === "short") renderBreathCue();
    if (!state.running || !state.endsAt) return;
    const remainingMs = state.endsAt - Date.now();
    if (remainingMs <= 0) {
      state.remaining = 0;
      void completeTimer(true);
      return;
    }
    const nextRemaining = Math.ceil(remainingMs / 1000);
    if (nextRemaining !== state.remaining) {
      state.remaining = nextRemaining;
      renderTimer();
      renderTodayTimeline();
    }
  }, 250);
  setInterval(() => void syncNow(), 10_000);
  window.addEventListener("online", () => void syncNow());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reconcileTimer();
  });
})();
