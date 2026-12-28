(() => {
  "use strict";

  const STORAGE_KEY = "shushi.local.v1";
  const MIN_MINUTES = 5;
  const MAX_MINUTES = 180;
  const MODE_LABELS = {
    focus: "专注",
    short: "短休",
    long: "长休"
  };
  const MODE_VERBS = {
    focus: "专注中",
    short: "休息中",
    long: "休息中"
  };

  const $ = (id) => document.getElementById(id);
  const svgNamespace = "http://www.w3.org/2000/svg";

  function createId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return `s-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaultSettings() {
    return {
      durations: { focus: 25, short: 5, long: 15 },
      remindOnFocusEnd: true,
      remindOnBreakEnd: true,
      keepTask: false
    };
  }

  function createTimer(mode = "focus", minutes = 25) {
    const durationMs = minutes * 60 * 1000;
    return {
      id: createId(),
      mode,
      durationMs,
      remainingMs: durationMs,
      running: false,
      startedAt: null,
      endsAt: null,
      recorded: false,
      localReminderArmed: false
    };
  }

  function defaultData() {
    return {
      version: 2,
      settings: defaultSettings(),
      timer: createTimer(),
      task: "",
      history: [],
      cycleCount: 0
    };
  }

  function loadData() {
    const fallback = defaultData();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      const settings = parsed.settings || {};
      const durations = settings.durations || {};
      const timer = parsed.timer || {};

      return {
        version: 2,
        settings: {
          durations: {
            focus: clampNumber(durations.focus, 5, 180, 25),
            short: clampNumber(durations.short, 1, 30, 5),
            long: clampNumber(durations.long, 1, 30, 15)
          },
          remindOnFocusEnd: settings.remindOnFocusEnd !== false,
          remindOnBreakEnd: settings.remindOnBreakEnd !== false,
          keepTask: settings.keepTask === true
        },
        timer: {
          ...fallback.timer,
          ...timer,
          id: timer.id || fallback.timer.id,
          mode: MODE_LABELS[timer.mode] ? timer.mode : "focus",
          durationMs: Number(timer.durationMs) || fallback.timer.durationMs,
          remainingMs: Math.max(0, Number(timer.remainingMs) || 0),
          running: Boolean(timer.running && timer.endsAt),
          startedAt: timer.startedAt || null,
          endsAt: timer.endsAt || null,
          recorded: Boolean(timer.recorded),
          localReminderArmed: Boolean(timer.localReminderArmed)
        },
        task: typeof parsed.task === "string" ? parsed.task : "",
        history: Array.isArray(parsed.history) ? parsed.history : [],
        cycleCount: clampNumber(parsed.cycleCount, 0, 4, 0)
      };
    } catch (error) {
      console.warn("无法读取本地计时数据，将使用初始状态。", error);
      return fallback;
    }
  }

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
  }

  let data = loadData();
  let pendingDurationMinutes = Math.round(data.timer.durationMs / 60000);
  let finishContext = null;
  let toastTimer = null;
  let audioContext = null;
  let lastRenderedSecond = -1;
  let renderedClockMode = null;
  let lastBreathCue = "";
  let localReminderService = { checked: false, available: false };

  const refs = {
    clock: $("tomatoClock"),
    cloudBreather: $("cloudBreather"),
    breathCueTitle: $("breathCueTitle"),
    breathCueHint: $("breathCueHint"),
    timeValue: $("timeValue"),
    roundLabel: $("roundLabel"),
    progressValue: $("progressValue"),
    seedLayer: $("seedLayer"),
    toggleButton: $("toggleButton"),
    toggleText: $("toggleText"),
    toggleIcon: $("toggleIcon"),
    taskInput: $("taskInput"),
    taskLine: $("taskLine"),
    durationLabel: $("durationLabel"),
    durationMinus: $("durationMinus"),
    durationPlus: $("durationPlus"),
    durationDialog: $("durationDialog"),
    durationInput: $("durationInput"),
    durationNote: $("durationNote"),
    applyDuration: $("applyDuration"),
    finishDialog: $("finishDialog"),
    finishTitle: $("finishDialog").querySelector("h2"),
    finishCopy: $("finishCopy"),
    closeFinish: $("closeFinish"),
    startBreak: $("startBreak"),
    devicePopover: $("devicePopover"),
    scrim: $("scrim"),
    reminderButton: $("reminderButton"),
    reminderCopy: $("reminderCopy"),
    armedDot: $("armedDot"),
    popoverPermission: $("popoverPermission"),
    popoverEnable: $("popoverEnableNotification"),
    notificationStatus: $("notificationStatus"),
    notificationDetail: $("notificationDetail"),
    testNotification: $("testNotification"),
    toast: $("toast"),
    timeline: $("timeline"),
    roundCount: $("roundCount"),
    todayFocusTotal: $("todayFocusTotal"),
    todayFootCopy: $("todayFootCopy"),
    dateEyebrow: $("dateEyebrow"),
    dayCount: $("dayCount"),
    dayTomatoes: $("dayTomatoes"),
    dayCountCopy: $("dayCountCopy"),
    todayPanelDate: $("todayPanelDate"),
    weekGrid: $("weekGrid"),
    weekSummaryNumber: $("weekSummaryNumber"),
    weekCompletedCount: $("weekCompletedCount"),
    weekStreak: $("weekStreak"),
    weekAverage: $("weekAverage"),
    recentList: $("recentList")
  };

  function saveData() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch (error) {
      console.warn("无法保存本地状态。", error);
      showToast("本地保存失败，请检查浏览器存储权限");
    }
  }

  function localDateKey(timestamp = Date.now()) {
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function startOfLocalDay(date = new Date()) {
    const copy = new Date(date);
    copy.setHours(0, 0, 0, 0);
    return copy;
  }

  function formatRemaining(totalMilliseconds) {
    const totalSeconds = Math.max(0, Math.ceil(totalMilliseconds / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function formatElapsed(totalMilliseconds) {
    const totalSeconds = Math.max(0, Math.floor(totalMilliseconds / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function formatClock(timestamp) {
    return new Date(timestamp).toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  }

  function formatHoursMinutes(totalMilliseconds) {
    const minutes = Math.max(0, Math.round(totalMilliseconds / 60000));
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  }

  function remainingFor(timer = data.timer, now = Date.now()) {
    if (!timer.running || !timer.endsAt) return Math.max(0, timer.remainingMs);
    return Math.max(0, timer.endsAt - now);
  }

  function elapsedFor(timer = data.timer, now = Date.now()) {
    return Math.max(0, timer.durationMs - remainingFor(timer, now));
  }

  function isActive(timer = data.timer) {
    return timer.running || elapsedFor(timer) >= 1000;
  }

  function historyForToday(mode = null) {
    const today = localDateKey();
    return data.history.filter((entry) => (
      localDateKey(entry.endedAt) === today && (!mode || entry.mode === mode)
    ));
  }

  function buildSeeds() {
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
      refs.seedLayer.appendChild(seed);
    }
  }

  function renderBreathCue() {
    if (data.timer.mode !== "short") return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      refs.breathCueTitle.textContent = "自在地呼吸";
      refs.breathCueHint.textContent = "跟着自己舒服的节奏";
      return;
    }

    const phase = Date.now() % 12000;
    let cue;
    if (phase < 4000) {
      cue = {
        title: "吸气",
        hint: `${Math.ceil((4000 - phase) / 1000)} 秒 · 跟着云朵慢慢变大`
      };
    } else if (phase < 6000) {
      cue = {
        title: "轻轻停住",
        hint: `${Math.ceil((6000 - phase) / 1000)} 秒 · 不用用力`
      };
    } else {
      cue = {
        title: "呼气",
        hint: `${Math.ceil((12000 - phase) / 1000)} 秒 · 跟着云朵慢慢变小`
      };
    }

    const key = `${cue.title}-${cue.hint}`;
    if (key === lastBreathCue) return;
    lastBreathCue = key;
    refs.breathCueTitle.textContent = cue.title;
    refs.breathCueHint.textContent = cue.hint;
  }

  function renderTimer() {
    const timer = data.timer;
    const remaining = remainingFor(timer);
    const progress = timer.durationMs > 0
      ? Math.min(1, Math.max(0, (timer.durationMs - remaining) / timer.durationMs))
      : 0;
    const shownTime = formatRemaining(remaining);
    const totalMinutes = Math.max(1, Math.round(timer.durationMs / 60000));
    const filledSeeds = progress >= 1 ? 25 : Math.floor(progress * 25);
    const activeSeed = progress > 0 && progress < 1 ? filledSeeds : -1;
    const durationProgressRadius = 173;
    const circumference = 2 * Math.PI * durationProgressRadius;

    refs.timeValue.textContent = shownTime;
    refs.clock.dataset.mode = timer.mode;
    if (renderedClockMode !== timer.mode) {
      renderedClockMode = timer.mode;
      lastBreathCue = "";
      if (timer.mode === "short") {
        const offset = Date.now() % 12000;
        refs.cloudBreather.style.animationDelay = `-${offset}ms`;
        refs.clock.querySelector(".breath-aura").style.animationDelay = `-${offset}ms`;
      }
    }
    refs.progressValue.style.strokeDasharray = String(circumference);
    refs.progressValue.style.strokeDashoffset = String(circumference * (1 - progress));
    refs.clock.querySelector("svg").setAttribute("aria-label", `剩余 ${shownTime}`);

    const statusCopy = timer.mode === "short"
      ? "跟着云呼吸"
      : (timer.running ? MODE_VERBS[timer.mode] : (elapsedFor(timer) >= 1000 ? "已暂停" : "准备开始"));
    const roundPrefix = timer.mode === "focus"
      ? `第 ${historyForToday("focus").filter((entry) => entry.completed).length + 1} 轮`
      : MODE_LABELS[timer.mode];
    refs.roundLabel.textContent = `${roundPrefix} · ${statusCopy}`;

    refs.toggleText.textContent = timer.running ? "暂停" : (elapsedFor(timer) >= 1000 ? "继续" : "开始");
    refs.toggleIcon.innerHTML = timer.running
      ? '<path d="M8 5v14M16 5v14"/>'
      : '<path d="m9 6 9 6-9 6V6Z"/>';

    [...refs.seedLayer.children].forEach((seed, index) => {
      seed.classList.toggle("done", index < filledSeeds);
      seed.classList.toggle("now", index === activeSeed);
    });

    refs.durationLabel.textContent = `${totalMinutes} 分钟`;
    refs.durationMinus.disabled = totalMinutes <= MIN_MINUTES;
    refs.durationPlus.disabled = totalMinutes >= MAX_MINUTES;

    document.querySelectorAll(".mode-button").forEach((button) => {
      const active = button.dataset.mode === timer.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      const minutes = active ? totalMinutes : data.settings.durations[button.dataset.mode];
      button.querySelector("span").textContent = String(minutes).padStart(2, "0");
    });

    const taskText = data.task.trim();
    refs.taskLine.textContent = taskText || (timer.mode === "focus" ? "留一段时间给自己" : "慢慢呼吸，什么都不用做");
    refs.taskInput.placeholder = timer.mode === "short" ? "休息时不用填写" : "写下正在做的事";
    if (document.activeElement !== refs.taskInput) {
      refs.taskInput.value = data.task;
    }

    const titlePrefix = timer.running ? `${shownTime} · ` : "";
    document.title = `${titlePrefix}熟时 · 个人番茄钟`;
    renderBreathCue();
  }

  function renderHeader() {
    const now = new Date();
    const hour = now.getHours();
    const greeting = hour < 6 ? "夜深了" : hour < 12 ? "上午好" : hour < 18 ? "下午好" : "晚上好";
    const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(now).toUpperCase();
    const month = new Intl.DateTimeFormat("en-US", { month: "short" }).format(now).toUpperCase();
    const day = String(now.getDate()).padStart(2, "0");
    const completedToday = historyForToday("focus").filter((entry) => entry.completed).length;
    const currentRound = completedToday + 1;
    refs.dateEyebrow.textContent = `${greeting} · ${weekday} ${month} ${day} · 温室里的第 ${currentRound} 轮`;

    refs.dayTomatoes.innerHTML = `<i class="mini-tomato${completedToday > 0 ? " full" : ""}"></i>`;
    refs.dayCountCopy.textContent = `今日已熟 ${completedToday} 颗`;
    refs.dayCount.setAttribute("aria-label", `今天已完成 ${completedToday} 个番茄`);
    refs.roundCount.textContent = `${completedToday} 轮`;
    refs.todayPanelDate.textContent = `TODAY · ${day} ${month}`;
  }

  function renderTodayPanel() {
    const todayEntries = historyForToday("focus").sort((a, b) => a.endedAt - b.endedAt);
    const elapsed = data.timer.mode === "focus" ? elapsedFor(data.timer) : 0;
    const hasLiveFocus = data.timer.mode === "focus" && data.timer.recorded === false && elapsed >= 1000;
    const rows = todayEntries.map((entry) => `
      <div class="timeline-item done">
        <span class="time">${formatClock(entry.startedAt || entry.endedAt)}</span>
        <div class="timeline-card">
          <strong>${escapeHtml(entry.task || "未命名专注")}</strong>
          <span>${entry.completed ? "已完成" : "提前结束"} · ${Math.max(1, Math.round(entry.actualMs / 60000))} 分钟</span>
        </div>
      </div>
    `);

    if (hasLiveFocus) {
      const progress = Math.min(100, (elapsed / data.timer.durationMs) * 100);
      rows.push(`
        <div class="timeline-item current">
          <span class="time">${formatClock(data.timer.startedAt || Date.now())}</span>
          <div class="timeline-card">
            <strong>${escapeHtml(data.task.trim() || "这一轮专注")}</strong>
            <span>${data.timer.running ? "正在专注" : "已暂停"} · 还剩 <b id="liveRemaining">${formatRemaining(remainingFor(data.timer))}</b></span>
            <div class="tiny-progress"><i id="liveProgress" style="width:${progress}%"></i></div>
          </div>
        </div>
      `);
    }

    refs.timeline.innerHTML = rows.length
      ? rows.join("")
      : '<div class="timeline-empty">今天还没有专注记录<br>从第一轮开始。</div>';

    const recordedFocusMs = todayEntries.reduce((sum, entry) => sum + entry.actualMs, 0);
    const liveMs = hasLiveFocus ? elapsed : 0;
    refs.todayFocusTotal.textContent = formatHoursMinutes(recordedFocusMs + liveMs);

    const completedToday = todayEntries.filter((entry) => entry.completed).length;
    if (recordedFocusMs + liveMs === 0) {
      refs.todayFootCopy.innerHTML = "今天还没有专注记录<br>从第一轮开始。";
    } else {
      refs.todayFootCopy.innerHTML = `今天已完整专注 ${completedToday} 轮<br>按自己的节奏继续就好。`;
    }
  }

  function updateLiveTimeline() {
    const liveRemaining = $("liveRemaining");
    const liveProgress = $("liveProgress");
    if (!liveRemaining || !liveProgress || data.timer.mode !== "focus") return;
    const elapsed = elapsedFor(data.timer);
    liveRemaining.textContent = formatRemaining(remainingFor(data.timer));
    liveProgress.style.width = `${Math.min(100, (elapsed / data.timer.durationMs) * 100)}%`;
  }

  function renderSettings() {
    for (const mode of ["focus", "short", "long"]) {
      const output = $(`${mode}Minutes`);
      if (output) output.textContent = `${data.settings.durations[mode]} 分`;
    }
    setToggle("专注结束后提醒休息", data.settings.remindOnFocusEnd);
    setToggle("休息结束后提醒下一轮", data.settings.remindOnBreakEnd);
    setToggle("保留本次任务名称", data.settings.keepTask);
  }

  function setToggle(label, checked) {
    const input = document.querySelector(`[aria-label="${label}"] input`);
    if (input) input.checked = checked;
  }

  function renderReview() {
    const focusHistory = data.history.filter((entry) => entry.mode === "focus");
    const today = startOfLocalDay();
    const days = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(today);
      date.setDate(today.getDate() - offset);
      const key = localDateKey(date.getTime());
      const entries = focusHistory.filter((entry) => localDateKey(entry.endedAt) === key);
      days.push({
        date,
        key,
        completed: entries.filter((entry) => entry.completed).length,
        focusMs: entries.reduce((sum, entry) => sum + entry.actualMs, 0),
        today: offset === 0
      });
    }

    refs.weekGrid.innerHTML = days.map((item) => {
      const weekday = item.today ? "今天" : `周${"日一二三四五六"[item.date.getDay()]}`;
      const visibleSeeds = Math.min(item.completed, 8);
      const overflow = item.completed - visibleSeeds;
      const seeds = Array.from({ length: visibleSeeds }, () => '<i class="week-seed full"></i>').join("");
      const overflowLabel = overflow > 0 ? `<span class="seed-overflow">+${overflow}</span>` : "";
      return `
        <div class="day-column${item.today ? " today" : ""}">
          <div class="seed-stack">${seeds}${overflowLabel}</div>
          <strong>${weekday}</strong>
          <small>${item.completed} 轮</small>
        </div>
      `;
    }).join("");

    const weekEntries = days.flatMap((day) => (
      focusHistory.filter((entry) => localDateKey(entry.endedAt) === day.key)
    ));
    const weekMs = weekEntries.reduce((sum, entry) => sum + entry.actualMs, 0);
    const completedCount = weekEntries.filter((entry) => entry.completed).length;
    const minutes = Math.round(weekMs / 60000);
    if (minutes >= 60) {
      refs.weekSummaryNumber.innerHTML = `${Math.floor(minutes / 60)}<span>小时 ${minutes % 60} 分</span>`;
    } else {
      refs.weekSummaryNumber.innerHTML = `${minutes}<span>分钟</span>`;
    }
    refs.weekCompletedCount.textContent = `${completedCount} 轮`;
    refs.weekStreak.textContent = `${calculateStreak(focusHistory)} 天`;
    refs.weekAverage.textContent = weekEntries.length
      ? `${Math.max(1, Math.round(minutes / weekEntries.length))} 分钟`
      : "0 分钟";

    const todayEntries = historyForToday("focus").sort((a, b) => b.endedAt - a.endedAt);
    refs.recentList.innerHTML = todayEntries.length
      ? todayEntries.map((entry) => `
          <div class="recent-row">
            <span class="recent-time">${formatClock(entry.startedAt || entry.endedAt)}</span>
            <span class="recent-name">${escapeHtml(entry.task || "未命名专注")}</span>
            <span class="recent-duration">${Math.max(1, Math.round(entry.actualMs / 60000))} min</span>
          </div>
        `).join("")
      : '<div class="recent-empty">今天完成一轮后，它会出现在这里。</div>';
  }

  function calculateStreak(entries) {
    const completedDays = new Set(
      entries.filter((entry) => entry.completed).map((entry) => localDateKey(entry.endedAt))
    );
    let cursor = startOfLocalDay();
    if (!completedDays.has(localDateKey(cursor.getTime()))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    let streak = 0;
    while (completedDays.has(localDateKey(cursor.getTime()))) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return streak;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function renderAll() {
    renderHeader();
    renderTimer();
    renderTodayPanel();
    renderSettings();
    renderReview();
    renderNotificationUI();
  }

  function unlockAudio() {
    if (!("AudioContext" in window || "webkitAudioContext" in window)) return;
    if (!audioContext) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioContext = new AudioContextClass();
    }
    if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
  }

  function playChime() {
    if (!audioContext || audioContext.state !== "running") return;
    const now = audioContext.currentTime;
    [0, 0.18, 0.38].forEach((offset, index) => {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime([659.25, 783.99, 987.77][index], now + offset);
      gain.gain.setValueAtTime(0.0001, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.16, now + offset + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.32);
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.start(now + offset);
      oscillator.stop(now + offset + 0.34);
    });
  }

  async function localReminderApi(path, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3_000);
    try {
      const response = await fetch(path, {
        ...options,
        headers: {
          "Content-Type": "application/json",
          ...options.headers
        },
        cache: "no-store",
        signal: controller.signal
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error || `本机提醒服务返回 ${response.status}`);
      }
      return payload;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function detectLocalReminderService() {
    try {
      const health = await localReminderApi("/api/health");
      localReminderService = {
        checked: true,
        available: Boolean(health.capabilities?.localMacNotifications)
      };
    } catch {
      localReminderService = { checked: true, available: false };
    }
    renderNotificationUI();
    if (localReminderService.available && data.timer.running) {
      await syncCurrentReminder();
    }
  }

  function reminderContent(timer = data.timer) {
    if (timer.mode === "focus") {
      return {
        title: "熟时 · 专注结束",
        body: "这一轮专注已经结束，起来休息一下吧。"
      };
    }
    return {
      title: "熟时 · 休息结束",
      body: "休息好了，准备好再开始下一轮。"
    };
  }

  function shouldHaveSystemReminder(timer = data.timer) {
    if (!timer.running) return false;
    return timer.mode === "focus"
      ? data.settings.remindOnFocusEnd
      : data.settings.remindOnBreakEnd;
  }

  async function armTimerReminder(timer = data.timer) {
    if (!localReminderService.available || !shouldHaveSystemReminder(timer)) return false;
    if (!Number.isFinite(timer.endsAt) || timer.endsAt <= Date.now()) return false;
    const content = reminderContent(timer);
    try {
      await localReminderApi(`/api/reminders/${encodeURIComponent(timer.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          dueAt: timer.endsAt,
          ...content
        })
      });
      timer.localReminderArmed = true;
      saveData();
      return true;
    } catch (error) {
      console.warn("无法布置本机系统提醒。", error);
      timer.localReminderArmed = false;
      saveData();
      return false;
    }
  }

  async function cancelTimerReminder(timer = data.timer) {
    if (!timer?.id) return;
    try {
      if (localReminderService.available) {
        await localReminderApi(`/api/reminders/${encodeURIComponent(timer.id)}`, {
          method: "DELETE"
        });
      }
    } catch (error) {
      console.warn("取消本机系统提醒失败。", error);
    }
    timer.localReminderArmed = false;
    saveData();
  }

  async function syncCurrentReminder() {
    if (shouldHaveSystemReminder(data.timer)) return armTimerReminder(data.timer);
    await cancelTimerReminder(data.timer);
    return false;
  }

  async function showSystemNotification(title, body, tag = "shushi-test") {
    if (!("Notification" in window) || Notification.permission !== "granted") return false;
    const options = {
      body,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      tag,
      renotify: true
    };
    try {
      if ("serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.ready;
        await registration.showNotification(title, options);
      } else {
        new Notification(title, options);
      }
      return true;
    } catch (error) {
      console.warn("系统通知发送失败。", error);
      try {
        new Notification(title, options);
        return true;
      } catch {
        return false;
      }
    }
  }

  function notificationState() {
    if (!("Notification" in window)) return "unsupported";
    return Notification.permission;
  }

  function renderNotificationUI() {
    const permission = notificationState();
    refs.armedDot.classList.remove("warn", "off");
    refs.notificationStatus.style.color = "";

    if (localReminderService.available) {
      refs.reminderCopy.innerHTML = "Mac 系统提醒已就绪 · <strong>关闭窗口也会提示</strong>";
      refs.notificationStatus.textContent = "后台可提醒";
      refs.notificationDetail.textContent = "由本机后台服务调度 · 到期显示 macOS 通知并播放声音";
      refs.popoverPermission.textContent = "Mac 系统通知由本机服务接管，不依赖当前窗口保持打开";
      refs.testNotification.textContent = "发送系统测试提醒";
      refs.popoverEnable.textContent = "发送系统测试提醒";
      return;
    }

    if (permission === "granted") {
      refs.reminderCopy.innerHTML = "本机提醒已开启 · <strong>应用打开时有效</strong>";
      refs.notificationStatus.textContent = "可以提醒";
      refs.notificationDetail.textContent = "系统通知已允许 · 应用保持打开时触发";
      refs.popoverPermission.textContent = "通知已允许 · 应用保持打开时有效";
      refs.testNotification.textContent = "发送测试提醒";
      refs.popoverEnable.textContent = "发送测试提醒";
    } else if (permission === "denied") {
      refs.armedDot.classList.add("off");
      refs.reminderCopy.innerHTML = "系统已阻止通知 · <strong>到期仍会响铃</strong>";
      refs.notificationStatus.textContent = "通知已关闭";
      refs.notificationStatus.style.color = "var(--tomato-deep)";
      refs.notificationDetail.textContent = "需要在浏览器或系统设置中重新允许通知";
      refs.popoverPermission.textContent = "通知被浏览器或系统阻止";
      refs.testNotification.textContent = "打开通知权限说明";
      refs.popoverEnable.textContent = "通知设置说明";
    } else if (permission === "unsupported") {
      refs.armedDot.classList.add("off");
      refs.reminderCopy.innerHTML = "此浏览器不支持系统通知 · <strong>到期仍会响铃</strong>";
      refs.notificationStatus.textContent = "仅本机响铃";
      refs.notificationDetail.textContent = "当前浏览器不支持 Notification API";
      refs.popoverPermission.textContent = "当前浏览器不支持系统通知";
      refs.testNotification.textContent = "发送本机响铃测试";
      refs.popoverEnable.textContent = "待接入推送服务";
    } else {
      refs.armedDot.classList.add("warn");
      refs.reminderCopy.innerHTML = "本机提醒尚未开启 · <strong>点此设置</strong>";
      refs.notificationStatus.textContent = "等待授权";
      refs.notificationDetail.textContent = "点击下方按钮，由浏览器确认通知权限";
      refs.popoverPermission.textContent = "尚未请求通知权限";
      refs.testNotification.textContent = "允许通知并发送测试";
      refs.popoverEnable.textContent = "允许通知并发送测试";
    }
  }

  async function requestNotificationAndTest() {
    unlockAudio();
    if (localReminderService.available) {
      try {
        await localReminderApi("/api/reminders/test", { method: "POST" });
        showToast("Mac 系统测试提醒已发送");
      } catch (error) {
        console.warn("本机测试提醒发送失败。", error);
        showToast("系统测试提醒发送失败，请检查本机后台服务");
      }
      return;
    }

    const permission = notificationState();
    if (permission === "unsupported") {
      playChime();
      showToast("当前浏览器不支持系统通知，已播放本机响铃");
      return;
    }
    if (permission === "denied") {
      showToast("通知被系统阻止，请在浏览器或系统设置中重新允许");
      return;
    }

    let result = permission;
    if (permission === "default") {
      try {
        result = await Notification.requestPermission();
      } catch (error) {
        console.warn("通知授权请求失败。", error);
      }
    }
    renderNotificationUI();
    if (result !== "granted") {
      showToast("没有开启通知，但到期时应用内仍会响铃");
      return;
    }

    playChime();
    const sent = await showSystemNotification(
      "熟时提醒测试",
      "通知工作正常。应用保持打开时，这一轮结束会在这里提醒你。",
      "shushi-test"
    );
    showToast(sent ? "测试提醒已发送" : "已授权，但系统通知发送失败");
  }

  function startTimer() {
    const timer = data.timer;
    if (timer.remainingMs <= 0) {
      beginNewMode(timer.mode, true, false);
      return;
    }
    const now = Date.now();
    if (!timer.startedAt) timer.startedAt = now;
    timer.running = true;
    timer.endsAt = now + timer.remainingMs;
    unlockAudio();
    saveData();
    renderAll();
    void armTimerReminder(timer);
  }

  function pauseTimer() {
    if (!data.timer.running) return;
    const now = Date.now();
    data.timer.remainingMs = remainingFor(data.timer, now);
    data.timer.running = false;
    data.timer.endsAt = null;
    saveData();
    renderAll();
    void cancelTimerReminder(data.timer);
  }

  function toggleTimer() {
    if (data.timer.running) pauseTimer();
    else startTimer();
  }

  function resetTimer() {
    const timer = data.timer;
    const minutes = Math.round(timer.durationMs / 60000);
    beginNewMode(timer.mode, false, false, minutes);
    showToast("本轮已回到开始");
  }

  function beginNewMode(mode, autoStart, clearTask, customMinutes) {
    const minutes = customMinutes || data.settings.durations[mode];
    const previousTimer = data.timer;
    if (previousTimer?.id && (previousTimer.running || previousTimer.localReminderArmed)) {
      void cancelTimerReminder(previousTimer);
    }
    if (clearTask) {
      data.task = "";
    }
    data.timer = createTimer(mode, minutes);
    if (autoStart) {
      const now = Date.now();
      data.timer.running = true;
      data.timer.startedAt = now;
      data.timer.endsAt = now + data.timer.remainingMs;
      unlockAudio();
    }
    saveData();
    renderAll();
    if (autoStart) void armTimerReminder(data.timer);
  }

  function switchMode(mode) {
    if (mode === data.timer.mode) return;
    if (isActive(data.timer)) {
      const confirmed = window.confirm("切换模式会丢弃当前这一轮尚未保存的进度，确定切换吗？");
      if (!confirmed) return;
    }
    const clearTask = mode === "focus" && !data.settings.keepTask;
    beginNewMode(mode, false, clearTask);
  }

  function minimumAllowedMinutes() {
    return Math.max(MIN_MINUTES, Math.floor(elapsedFor(data.timer) / 60000) + 1);
  }

  function adjustDuration(targetMinutes) {
    const target = clampNumber(targetMinutes, MIN_MINUTES, MAX_MINUTES, MIN_MINUTES);
    const minimum = minimumAllowedMinutes();
    const elapsed = elapsedFor(data.timer);
    if (target < minimum) {
      showToast(`本轮已进行 ${formatElapsed(elapsed)}，最短只能设为 ${minimum} 分钟`);
      return false;
    }

    const previousMinutes = Math.round(data.timer.durationMs / 60000);
    data.timer.durationMs = target * 60000;
    data.timer.remainingMs = Math.max(1000, data.timer.durationMs - elapsed);
    if (data.timer.running) {
      data.timer.endsAt = Date.now() + data.timer.remainingMs;
    }
    saveData();
    renderAll();
    if (data.timer.running) void armTimerReminder(data.timer);

    if (elapsed < 1000) {
      showToast(`本轮时长已设为 ${target} 分钟`);
    } else if (target > previousMinutes) {
      showToast(`已延长到 ${target} 分钟，结束时间已更新`);
    } else {
      showToast(`已调整为 ${target} 分钟，结束时间已更新`);
    }
    return true;
  }

  function renderDurationDialog(syncInput = true) {
    if (syncInput) refs.durationInput.value = String(pendingDurationMinutes);
    const elapsed = elapsedFor(data.timer);
    const minimum = minimumAllowedMinutes();
    const valid = pendingDurationMinutes >= minimum && pendingDurationMinutes <= MAX_MINUTES;
    const newRemaining = Math.max(1000, pendingDurationMinutes * 60000 - elapsed);
    const finishTime = formatClock(Date.now() + newRemaining);

    document.querySelectorAll(".duration-preset").forEach((button) => {
      const preset = Number(button.dataset.preset);
      button.classList.toggle("active", preset === pendingDurationMinutes);
      button.disabled = preset < minimum;
    });

    if (elapsed < 1000) {
      refs.durationNote.innerHTML = `这一轮尚未开始，将从完整的 <strong>${pendingDurationMinutes} 分钟</strong>开始。`;
    } else if (valid) {
      refs.durationNote.innerHTML = `已经专注的 <strong>${formatElapsed(elapsed)}</strong> 会保留；结束时间改为 <strong>${finishTime}</strong>。`;
    } else {
      refs.durationNote.innerHTML = `本轮已经专注 <strong>${formatElapsed(elapsed)}</strong>，不能缩短到 ${pendingDurationMinutes} 分钟；最低可设为 <strong>${minimum} 分钟</strong>。`;
    }

    refs.applyDuration.disabled = !valid;
    refs.applyDuration.textContent = valid ? `调整到 ${pendingDurationMinutes} 分钟` : "当前时长不可用";
  }

  function openDurationDialog() {
    pendingDurationMinutes = Math.round(data.timer.durationMs / 60000);
    renderDurationDialog();
    refs.durationDialog.showModal();
  }

  function nextBreakMode() {
    return data.cycleCount > 0 && data.cycleCount % 4 === 0 ? "long" : "short";
  }

  function recordCurrent(completed) {
    const timer = data.timer;
    if (data.history.some((entry) => entry.id === timer.id)) return;
    const actualMs = completed ? timer.durationMs : Math.max(1000, elapsedFor(timer));
    data.history.push({
      id: timer.id,
      mode: timer.mode,
      durationMs: timer.durationMs,
      actualMs,
      startedAt: timer.startedAt || Date.now() - actualMs,
      endedAt: Date.now(),
      task: data.task.trim(),
      completed
    });
    if (timer.mode === "focus" && completed) {
      data.cycleCount = Math.min(4, data.cycleCount + 1);
    }
    if (timer.mode === "long" && completed) {
      data.cycleCount = 0;
    }
    timer.running = false;
    timer.remainingMs = 0;
    timer.endsAt = null;
    timer.recorded = true;
    saveData();
  }

  async function notifySessionEnd(mode, completed, localReminderHandled = false) {
    const shouldNotify = mode === "focus"
      ? data.settings.remindOnFocusEnd
      : data.settings.remindOnBreakEnd;
    if (!shouldNotify) return;

    if (localReminderHandled) return;
    playChime();
    const title = mode === "focus" ? "专注结束，休息一下" : "休息结束，可以继续了";
    const body = mode === "focus"
      ? `“${data.task.trim() || "这一轮专注"}”已经完成。`
      : "慢一点也没关系，准备好再开始下一轮。";
    await showSystemNotification(title, body, `shushi-${data.timer.id}`);
  }

  function completeRunningTimer() {
    const completedMode = data.timer.mode;
    if (data.timer.recorded) return;
    const completedTimer = data.timer;
    const localReminderHandled = localReminderService.available && completedTimer.localReminderArmed;
    recordCurrent(true);
    renderAll();
    notifySessionEnd(completedMode, true, localReminderHandled);
    void cancelTimerReminder(completedTimer);
    openCompletedDialog(completedMode);
  }

  function showEarlyFinishDialog() {
    pauseTimer();
    finishContext = { type: "early", mode: data.timer.mode };
    const elapsedMs = elapsedFor(data.timer);
    const elapsedCopy = elapsedMs < 60000 ? "不到 1 分钟" : `${Math.round(elapsedMs / 60000)} 分钟`;
    const task = data.task.trim() || "这件事";
    const isFocus = data.timer.mode === "focus";
    refs.finishTitle.textContent = isFocus ? "这一轮，先到这里。" : "这次休息，先到这里。";
    refs.finishCopy.textContent = isFocus
      ? `你为“${task}”留出了${elapsedCopy}。继续点击会接着计时；结束会保留这段记录。`
      : `你已经休息了${elapsedCopy}。继续点击会接着计时。`;
    refs.closeFinish.textContent = "继续这一轮";
    refs.startBreak.textContent = isFocus ? "结束并休息" : "结束并专注";
    refs.finishDialog.showModal();
  }

  function openCompletedDialog(mode) {
    finishContext = { type: "completed", mode };
    const minutes = Math.round(data.timer.durationMs / 60000);
    if (mode === "focus") {
      refs.finishTitle.textContent = "这一轮，熟了。";
      refs.finishCopy.textContent = `你为“${data.task.trim() || "这一件事"}”留出了完整的 ${minutes} 分钟。`;
      refs.closeFinish.textContent = "先收下";
      const breakMode = nextBreakMode();
      refs.startBreak.textContent = `休息 ${data.settings.durations[breakMode]} 分钟`;
    } else {
      refs.finishTitle.textContent = "休息好了。";
      refs.finishCopy.textContent = `你已经完整休息了 ${minutes} 分钟。准备好后，再选一件值得专注的事。`;
      refs.closeFinish.textContent = "先这样";
      refs.startBreak.textContent = "再专注一轮";
    }
    refs.finishDialog.showModal();
  }

  function handleDialogSecondary() {
    if (!finishContext) {
      refs.finishDialog.close();
      return;
    }
    const context = finishContext;
    refs.finishDialog.close();
    finishContext = null;
    if (context.type === "early") {
      startTimer();
    }
  }

  function handleDialogPrimary() {
    if (!finishContext) {
      refs.finishDialog.close();
      return;
    }
    const context = finishContext;
    refs.finishDialog.close();
    finishContext = null;

    if (context.type === "early") {
      recordCurrent(false);
      if (context.mode === "focus") {
        beginNewMode(nextBreakMode(), true, false);
      } else {
        beginNewMode("focus", true, !data.settings.keepTask);
      }
      return;
    }

    if (context.mode === "focus") {
      beginNewMode(nextBreakMode(), true, false);
    } else {
      beginNewMode("focus", true, !data.settings.keepTask);
    }
  }

  function reconcileTimer() {
    if (!data.timer.running) return;
    const remaining = remainingFor(data.timer);
    if (remaining <= 0) {
      completeRunningTimer();
    } else {
      data.timer.remainingMs = remaining;
      renderTimer();
      updateLiveTimeline();
    }
  }

  function tick() {
    if (data.timer.mode === "short") renderBreathCue();
    if (!data.timer.running) return;
    const remaining = remainingFor(data.timer);
    if (remaining <= 0) {
      completeRunningTimer();
      return;
    }
    data.timer.remainingMs = remaining;
    const currentSecond = Math.ceil(remaining / 1000);
    if (currentSecond !== lastRenderedSecond) {
      lastRenderedSecond = currentSecond;
      renderTimer();
      updateLiveTimeline();
    }
  }

  function showToast(message) {
    refs.toast.textContent = message;
    refs.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => refs.toast.classList.remove("show"), 2400);
  }

  function openDevicePopover() {
    renderNotificationUI();
    refs.devicePopover.classList.add("open");
    refs.devicePopover.setAttribute("aria-hidden", "false");
    refs.scrim.classList.add("open");
  }

  function closeDevicePopover() {
    refs.devicePopover.classList.remove("open");
    refs.devicePopover.setAttribute("aria-hidden", "true");
    refs.scrim.classList.remove("open");
  }

  function bindEvents() {
    refs.toggleButton.addEventListener("click", toggleTimer);
    $("resetButton").addEventListener("click", resetTimer);
    $("finishButton").addEventListener("click", () => {
      if (elapsedFor(data.timer) < 1000) {
        showToast("这一轮还没有开始");
        return;
      }
      showEarlyFinishDialog();
    });

    document.querySelectorAll(".mode-button").forEach((button) => {
      button.addEventListener("click", () => switchMode(button.dataset.mode));
    });

    refs.durationMinus.addEventListener("click", () => {
      adjustDuration(Math.round(data.timer.durationMs / 60000) - 5);
    });
    refs.durationPlus.addEventListener("click", () => {
      adjustDuration(Math.round(data.timer.durationMs / 60000) + 5);
    });
    $("durationButton").addEventListener("click", openDurationDialog);
    $("closeDuration").addEventListener("click", () => refs.durationDialog.close());
    $("cancelDuration").addEventListener("click", () => refs.durationDialog.close());
    $("dialogMinus").addEventListener("click", () => {
      pendingDurationMinutes = Math.max(MIN_MINUTES, pendingDurationMinutes - 5);
      renderDurationDialog();
    });
    $("dialogPlus").addEventListener("click", () => {
      pendingDurationMinutes = Math.min(MAX_MINUTES, pendingDurationMinutes + 5);
      renderDurationDialog();
    });
    document.querySelectorAll(".duration-preset").forEach((button) => {
      button.addEventListener("click", () => {
        pendingDurationMinutes = Number(button.dataset.preset);
        renderDurationDialog();
      });
    });
    refs.durationInput.addEventListener("input", () => {
      const value = Number(refs.durationInput.value);
      pendingDurationMinutes = Number.isFinite(value)
        ? clampNumber(value, MIN_MINUTES, MAX_MINUTES, MIN_MINUTES)
        : MIN_MINUTES;
      renderDurationDialog(false);
    });
    refs.durationInput.addEventListener("blur", () => renderDurationDialog());
    refs.durationInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !refs.applyDuration.disabled) {
        event.preventDefault();
        refs.applyDuration.click();
      }
    });
    refs.applyDuration.addEventListener("click", () => {
      if (adjustDuration(pendingDurationMinutes)) refs.durationDialog.close();
    });
    refs.durationDialog.addEventListener("click", (event) => {
      if (event.target === refs.durationDialog) refs.durationDialog.close();
    });

    refs.taskInput.addEventListener("input", () => {
      data.task = refs.taskInput.value.slice(0, 30);
      saveData();
      refs.taskLine.textContent = data.task.trim() || (data.timer.mode === "focus" ? "留一段时间给自己" : "慢慢呼吸，什么都不用做");
      renderTodayPanel();
    });

    refs.closeFinish.addEventListener("click", handleDialogSecondary);
    refs.startBreak.addEventListener("click", handleDialogPrimary);
    refs.finishDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      handleDialogSecondary();
    });
    refs.finishDialog.addEventListener("click", (event) => {
      if (event.target === refs.finishDialog) handleDialogSecondary();
    });

    document.querySelectorAll("[data-nav]").forEach((button) => {
      button.addEventListener("click", () => {
        const page = button.dataset.nav;
        document.body.dataset.page = page;
        document.querySelectorAll(".view").forEach((view) => {
          view.classList.toggle("active", view.classList.contains(`${page}-view`));
        });
        document.querySelectorAll("[data-nav]").forEach((navButton) => {
          navButton.classList.toggle("active", navButton.dataset.nav === page);
        });
        renderReview();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    refs.reminderButton.addEventListener("click", openDevicePopover);
    $("closePopover").addEventListener("click", closeDevicePopover);
    refs.scrim.addEventListener("click", closeDevicePopover);
    refs.popoverEnable.addEventListener("click", async () => {
      await requestNotificationAndTest();
    });
    refs.testNotification.addEventListener("click", async () => {
      await requestNotificationAndTest();
    });

    document.querySelectorAll("[data-step]").forEach((button) => {
      button.addEventListener("click", () => {
        const [mode, amount] = button.dataset.step.split(":");
        const limits = mode === "focus" ? [5, 180] : [1, 30];
        const nextValue = data.settings.durations[mode] + Number(amount);
        data.settings.durations[mode] = clampNumber(nextValue, limits[0], limits[1], data.settings.durations[mode]);

        if (data.timer.mode === mode && !isActive(data.timer)) {
          data.timer.durationMs = data.settings.durations[mode] * 60000;
          data.timer.remainingMs = data.timer.durationMs;
        }
        saveData();
        renderAll();
      });
    });

    const settingInputs = {
      "专注结束后提醒休息": "remindOnFocusEnd",
      "休息结束后提醒下一轮": "remindOnBreakEnd",
      "保留本次任务名称": "keepTask"
    };
    Object.entries(settingInputs).forEach(([label, key]) => {
      const input = document.querySelector(`[aria-label="${label}"] input`);
      if (!input) return;
      input.addEventListener("change", () => {
        data.settings[key] = input.checked;
        saveData();
        if (key === "remindOnFocusEnd" || key === "remindOnBreakEnd") {
          void syncCurrentReminder();
        }
      });
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDevicePopover();
      const typing = ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName);
      if (event.code === "Space" && !typing && !refs.finishDialog.open && !refs.durationDialog.open) {
        event.preventDefault();
        toggleTimer();
      }
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) reconcileTimer();
    });
    window.addEventListener("focus", reconcileTimer);
    window.addEventListener("pageshow", reconcileTimer);
  }

  async function registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;
    try {
      await navigator.serviceWorker.register("./sw.js");
    } catch (error) {
      console.warn("离线缓存注册失败。", error);
    }
  }

  buildSeeds();
  bindEvents();
  renderAll();
  registerServiceWorker();
  detectLocalReminderService();
  reconcileTimer();
  setInterval(tick, 250);
})();
