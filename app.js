/**
 * Campus Manager - Main Application Controller
 * Offline-first localStorage state + optional Supabase Cloud Sync + Gemini AI.
 */
(function (global) {
  'use strict';

  const STORAGE_KEYS = {
    SETTINGS: 'cm_settings_v1',
    DATA: 'cm_data_v1'
  };

  const DAYS = [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday'
  ];

  const PRIORITY_OPTIONS = [
    'High - Exam Soon',
    'Medium - Low Attendance',
    'Revision'
  ];

  const state = {
    activeTab: 'upload',
    activeDataSubtab: 'attendance',
    attendanceFilter: 'all',
    todoFilter: 'all',
    selectedDay: getTodayDayName(),
    settings: {
      geminiApiKey: '',
      geminiModel: 'gemini-3.5-flash-lite',
      supabaseUrl: '',
      supabaseAnonKey: '',
      workspaceId: 'default_student'
    },
    data: {
      attendance: [],
      timetable: [],
      syllabus: [],
      exams: [],
      todos: [],
      aiSummaryNote: ''
    },
    editing: null,
    clearArmed: false,
    clearTimer: null
  };

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  function uid(prefix = 'id') {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return `${prefix}_${global.crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getTodayDayName() {
    const jsDay = new Date().getDay(); // 0=Sun..6=Sat
    return DAYS[jsDay === 0 ? 6 : jsDay - 1];
  }

  function formatDateISO(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDaysISO(daysOffset) {
    const dt = new Date();
    dt.setDate(dt.getDate() + daysOffset);
    return formatDateISO(dt);
  }

  function timeToMinutes(hhmm) {
    if (!hhmm || typeof hhmm !== 'string') return null;
    const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h < 0 || h > 23 || m < 0 || m > 59) return null;
    return h * 60 + m;
  }

  function minutesToHHMM(totalMins) {
    const clamped = ((totalMins % 1440) + 1440) % 1440;
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function formatTime12h(hhmm) {
    const mins = timeToMinutes(hhmm);
    if (mins === null) return hhmm || '--';
    const h24 = Math.floor(mins / 60);
    const m = mins % 60;
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${String(m).padStart(2, '0')} ${period}`;
  }

  function formatDurationLabel(mins) {
    const abs = Math.max(0, Math.round(mins));
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  function calcAttendanceStats(attended, total) {
    const a = Math.max(0, Number(attended) || 0);
    const t = Math.max(0, Number(total) || 0);
    if (t === 0) {
      return {
        pct: 0,
        pctLabel: '0%',
        isSafe: true,
        needed: 0,
        canMiss: 0,
        messageHtml: 'No classes held yet. Use <strong>+1 Present</strong> or <strong>+1 Absent</strong> to start tracking.'
      };
    }

    const ratio = a / t;
    const pct = Number((ratio * 100).toFixed(2));
    const pctLabel = `${pct}%`;

    if (ratio < 0.75) {
      const needed = Math.max(1, 3 * t - 4 * a);
      return {
        pct,
        pctLabel,
        isSafe: false,
        needed,
        canMiss: 0,
        messageHtml: `Attend next <strong>${needed}</strong> consecutive ${needed === 1 ? 'class' : 'classes'} to reach 75%.`
      };
    }

    const canMiss = Math.max(0, Math.floor((4 * a - 3 * t) / 3));
    return {
      pct,
      pctLabel,
      isSafe: true,
      needed: 0,
      canMiss,
      messageHtml: `You can safely miss <strong>${canMiss}</strong> ${canMiss === 1 ? 'class' : 'classes'} and stay ≥ 75%.`
    };
  }

  // ---------------------------------------------------------------------------
  // Persistence (localStorage + Optional Supabase Sync)
  // ---------------------------------------------------------------------------

  function loadFromStorage() {
    try {
      const rawSettings = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (rawSettings) {
        const parsed = JSON.parse(rawSettings);
        state.settings = { ...state.settings, ...parsed };
        if (!state.settings.geminiModel || state.settings.geminiModel === 'gemini-2.5-flash') {
          state.settings.geminiModel = 'gemini-3.5-flash-lite';
          localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(state.settings));
        }
      }
    } catch (_) {
      // Ignore corrupt localStorage settings
    }

    try {
      const rawData = localStorage.getItem(STORAGE_KEYS.DATA);
      if (rawData) {
        const parsed = JSON.parse(rawData);
        state.data = {
          attendance: Array.isArray(parsed.attendance) ? parsed.attendance : [],
          timetable: Array.isArray(parsed.timetable) ? parsed.timetable : [],
          syllabus: Array.isArray(parsed.syllabus) ? parsed.syllabus : [],
          exams: Array.isArray(parsed.exams) ? parsed.exams : [],
          todos: Array.isArray(parsed.todos) ? parsed.todos : [],
          aiSummaryNote: typeof parsed.aiSummaryNote === 'string' ? parsed.aiSummaryNote : ''
        };
      }
    } catch (_) {
      // Ignore corrupt localStorage data
    }
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(state.settings));
    updateStatusIndicators();
  }

  function saveData(tablesToSync = null) {
    localStorage.setItem(STORAGE_KEYS.DATA, JSON.stringify(state.data));
    if (global.SupabaseSync && global.SupabaseSync.isConfigured(state.settings)) {
      const list = Array.isArray(tablesToSync)
        ? tablesToSync
        : global.SupabaseSync.TABLES;
      Promise.all(
        list.map((t) => global.SupabaseSync.syncTable(t, state.data[t], state.settings))
      ).catch((err) => {
        showToast(`Cloud sync warning: ${err.message}`, 'warning');
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Toast Notifications
  // ---------------------------------------------------------------------------

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const palette = {
      success: 'border-emerald-500/40 bg-slate-900/95 text-emerald-200',
      error: 'border-rose-500/40 bg-slate-900/95 text-rose-200',
      warning: 'border-amber-500/40 bg-slate-900/95 text-amber-200',
      info: 'border-indigo-500/40 bg-slate-900/95 text-slate-100'
    };

    const toast = document.createElement('div');
    toast.className = `pointer-events-auto rounded-xl border px-4 py-3 text-xs sm:text-sm font-medium shadow-xl backdrop-blur-md transition-all duration-300 ${palette[type] || palette.info}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(8px)';
      setTimeout(() => toast.remove(), 300);
    }, 3800);
  }

  // ---------------------------------------------------------------------------
  // Header Clock & Status Indicators
  // ---------------------------------------------------------------------------

  function updateClock() {
    const now = new Date();
    const dateStr = now.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
    const timeStr = now.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit'
    });

    const headerClock = document.getElementById('header-clock');
    if (headerClock) {
      headerClock.textContent = `${dateStr} • ${timeStr}`;
    }

    const ttClock = document.getElementById('timetable-live-clock');
    if (ttClock) {
      ttClock.textContent = `${getTodayDayName()}, ${timeStr}`;
    }
  }

  function updateStatusIndicators() {
    const hasGemini = Boolean(state.settings.geminiApiKey && state.settings.geminiApiKey.trim());
    const geminiDot = document.getElementById('gemini-status-dot');
    const geminiText = document.getElementById('gemini-status-text');
    if (geminiDot && geminiText) {
      geminiDot.className = `w-2 h-2 rounded-full ${hasGemini ? 'bg-emerald-400' : 'bg-amber-400'}`;
      geminiText.textContent = hasGemini ? 'Gemini: Connected' : 'Gemini: Key Needed';
    }

    const hasSupabase =
      global.SupabaseSync && global.SupabaseSync.isConfigured(state.settings);
    const syncDot = document.getElementById('sync-status-dot');
    const syncText = document.getElementById('sync-status-text');
    if (syncDot && syncText) {
      syncDot.className = `w-2 h-2 rounded-full ${hasSupabase ? 'bg-emerald-400' : 'bg-cyan-400'}`;
      syncText.textContent = hasSupabase ? 'Supabase Sync' : 'Local Storage';
    }

    const modelBadge = document.getElementById('active-model-badge');
    if (modelBadge) {
      modelBadge.textContent = state.settings.geminiModel || 'gemini-3.5-flash-lite';
    }
  }

  // ---------------------------------------------------------------------------
  // KPI Overview Strip
  // ---------------------------------------------------------------------------

  function renderKPIs() {
    const att = state.data.attendance;
    const totalHeld = att.reduce((sum, s) => sum + (Number(s.totalClasses) || 0), 0);
    const totalAtt = att.reduce((sum, s) => sum + (Number(s.attendedClasses) || 0), 0);
    const overallPct = totalHeld > 0 ? `${Number(((totalAtt / totalHeld) * 100).toFixed(1))}%` : '--%';

    const pctEl = document.getElementById('kpi-attendance-pct');
    const subEl = document.getElementById('kpi-attendance-sub');
    if (pctEl) pctEl.textContent = overallPct;
    if (subEl) subEl.textContent = `${totalAtt} / ${totalHeld} classes`;

    const atRisk = att.filter((s) => Number(s.totalClasses) > 0 && s.attendedClasses / s.totalClasses < 0.75);
    const riskCountEl = document.getElementById('kpi-risk-count');
    const riskSubEl = document.getElementById('kpi-risk-sub');
    if (riskCountEl) {
      riskCountEl.textContent = String(atRisk.length);
      riskCountEl.className = `text-2xl font-bold ${atRisk.length > 0 ? 'text-rose-400' : 'text-emerald-400'}`;
    }
    if (riskSubEl) {
      riskSubEl.textContent =
        att.length === 0
          ? 'No subjects loaded'
          : atRisk.length === 0
            ? 'All subjects ≥ 75%'
            : atRisk.map((s) => s.subjectCode || s.subjectName).slice(0, 2).join(', ');
    }

    const today = getTodayDayName();
    const todayClasses = getSortedClassesForDay(today);
    const todayNameEl = document.getElementById('kpi-today-name');
    const todayCountEl = document.getElementById('kpi-today-classes');
    const lastClassEl = document.getElementById('kpi-last-class');
    if (todayNameEl) todayNameEl.textContent = today.slice(0, 3);
    if (todayCountEl) todayCountEl.textContent = String(todayClasses.length);
    if (lastClassEl) {
      if (todayClasses.length > 0) {
        const lastEnd = getLastClassEndHHMM(todayClasses);
        lastClassEl.textContent = `Ends ${formatTime12h(lastEnd)}`;
      } else {
        lastClassEl.textContent = 'No classes today';
      }
    }

    const totalTodos = state.data.todos.length;
    const doneTodos = state.data.todos.filter((t) => t.completed).length;
    const todoDoneEl = document.getElementById('kpi-todo-done');
    const examsEl = document.getElementById('kpi-upcoming-exams');
    if (todoDoneEl) todoDoneEl.textContent = `${doneTodos} / ${totalTodos}`;
    if (examsEl) {
      const upcoming = getUpcomingExams().length;
      examsEl.textContent = `${upcoming} upcoming ${upcoming === 1 ? 'exam' : 'exams'}`;
    }
  }

  // ---------------------------------------------------------------------------
  // Tab Switching
  // ---------------------------------------------------------------------------

  function switchTab(tabName) {
    state.activeTab = tabName;

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.className = isActive
        ? 'tab-btn flex-1 min-w-[155px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
        : 'tab-btn flex-1 min-w-[155px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition text-slate-400 hover:text-white hover:bg-slate-800/70';
    });

    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('hidden', panel.id !== `panel-${tabName}`);
    });

    if (tabName === 'timetable') {
      renderTimetableTab();
    } else if (tabName === 'study') {
      renderStudyTab();
    } else if (tabName === 'attendance') {
      renderAttendanceTab();
    } else {
      renderUploadTab();
    }
  }

  // ---------------------------------------------------------------------------
  // Tab 1: Upload & Extracted Data Inspector
  // ---------------------------------------------------------------------------

  function renderUploadTab() {
    document.getElementById('badge-count-attendance').textContent = `${state.data.attendance.length} rows`;
    document.getElementById('badge-count-timetable').textContent = `${state.data.timetable.length} slots`;
    document.getElementById('badge-count-syllabus').textContent = `${state.data.syllabus.length} units`;
    document.getElementById('badge-count-exams').textContent = `${state.data.exams.length} exams`;

    document.querySelectorAll('.subtab-btn').forEach((btn) => {
      const isActive = btn.dataset.subtab === state.activeDataSubtab;
      btn.className = isActive
        ? 'subtab-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-indigo-600 text-white'
        : 'subtab-btn px-3 py-1.5 rounded-lg text-xs font-semibold transition bg-slate-800 text-slate-400 hover:text-white';
    });

    renderExtractedDataTable();
  }

  function renderExtractedDataTable() {
    const container = document.getElementById('extracted-data-table-container');
    if (!container) return;
    const type = state.activeDataSubtab;
    const rows = state.data[type] || [];

    if (rows.length === 0) {
      container.innerHTML = `
        <div class="rounded-xl border border-dashed border-slate-800 py-10 px-4 text-center">
          <p class="text-sm text-slate-400">No ${escapeHtml(type)} records yet.</p>
          <p class="text-xs text-slate-500 mt-1">Upload a document above, click <strong>+ Add Manual</strong>, or click <strong>Load Demo Sample Data</strong>.</p>
        </div>
      `;
      return;
    }

    if (type === 'attendance') {
      container.innerHTML = `
        <table class="w-full text-left text-xs sm:text-sm">
          <thead>
            <tr class="border-b border-slate-800 text-slate-400 text-xs uppercase">
              <th class="py-2.5 pr-3">Subject</th>
              <th class="py-2.5 px-3">Code</th>
              <th class="py-2.5 px-3">Attended</th>
              <th class="py-2.5 px-3">Total</th>
              <th class="py-2.5 px-3">%</th>
              <th class="py-2.5 pl-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/70">
            ${rows.map((r) => {
              const stats = calcAttendanceStats(r.attendedClasses, r.totalClasses);
              return `
                <tr class="hover:bg-slate-800/30">
                  <td class="py-2.5 pr-3 font-medium text-white">${escapeHtml(r.subjectName)}</td>
                  <td class="py-2.5 px-3 font-mono text-slate-400">${escapeHtml(r.subjectCode || '-')}</td>
                  <td class="py-2.5 px-3 font-mono text-slate-200">${Number(r.attendedClasses)}</td>
                  <td class="py-2.5 px-3 font-mono text-slate-200">${Number(r.totalClasses)}</td>
                  <td class="py-2.5 px-3 font-mono font-semibold ${stats.isSafe ? 'text-emerald-400' : 'text-rose-400'}">${stats.pctLabel}</td>
                  <td class="py-2.5 pl-3 text-right space-x-2 whitespace-nowrap">
                    <button type="button" onclick="window.App.openEditor('attendance', '${escapeHtml(r.id)}')" class="text-indigo-400 hover:text-indigo-300 font-medium">Edit</button>
                    <button type="button" onclick="window.App.deleteRecord('attendance', '${escapeHtml(r.id)}')" class="text-rose-400 hover:text-rose-300 font-medium">Delete</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } else if (type === 'timetable') {
      container.innerHTML = `
        <table class="w-full text-left text-xs sm:text-sm">
          <thead>
            <tr class="border-b border-slate-800 text-slate-400 text-xs uppercase">
              <th class="py-2.5 pr-3">Day</th>
              <th class="py-2.5 px-3">Time</th>
              <th class="py-2.5 px-3">Subject</th>
              <th class="py-2.5 px-3">Room / Type</th>
              <th class="py-2.5 pl-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/70">
            ${rows.map((r) => `
              <tr class="hover:bg-slate-800/30">
                <td class="py-2.5 pr-3 font-medium text-cyan-300">${escapeHtml(r.day)}</td>
                <td class="py-2.5 px-3 font-mono text-slate-200 whitespace-nowrap">${escapeHtml(formatTime12h(r.startTime))} – ${escapeHtml(formatTime12h(r.endTime))}</td>
                <td class="py-2.5 px-3 font-medium text-white">${escapeHtml(r.subjectName)}</td>
                <td class="py-2.5 px-3 text-slate-400">${escapeHtml([r.room, r.classType].filter(Boolean).join(' • ') || '-')}</td>
                <td class="py-2.5 pl-3 text-right space-x-2 whitespace-nowrap">
                  <button type="button" onclick="window.App.openEditor('timetable', '${escapeHtml(r.id)}')" class="text-indigo-400 hover:text-indigo-300 font-medium">Edit</button>
                  <button type="button" onclick="window.App.deleteRecord('timetable', '${escapeHtml(r.id)}')" class="text-rose-400 hover:text-rose-300 font-medium">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (type === 'syllabus') {
      container.innerHTML = `
        <table class="w-full text-left text-xs sm:text-sm">
          <thead>
            <tr class="border-b border-slate-800 text-slate-400 text-xs uppercase">
              <th class="py-2.5 pr-3">Subject</th>
              <th class="py-2.5 px-3">Unit</th>
              <th class="py-2.5 px-3">Active Topics</th>
              <th class="py-2.5 px-3">Excluded (Omitted)</th>
              <th class="py-2.5 pl-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/70">
            ${rows.map((r) => `
              <tr class="hover:bg-slate-800/30 align-top">
                <td class="py-2.5 pr-3 font-medium text-white">${escapeHtml(r.subjectName)}</td>
                <td class="py-2.5 px-3 text-violet-300 font-medium">${escapeHtml(r.unitTitle)}</td>
                <td class="py-2.5 px-3 text-slate-300">${(r.topics || []).map((t) => `<span class="inline-block mr-1 mb-1 px-2 py-0.5 rounded bg-slate-800 text-[11px]">${escapeHtml(t)}</span>`).join('') || '-'}</td>
                <td class="py-2.5 px-3 text-rose-300/80">${(r.excludedTopics || []).map((t) => `<span class="inline-block mr-1 mb-1 px-2 py-0.5 rounded bg-rose-950/60 border border-rose-500/20 text-[11px] line-through">${escapeHtml(t)}</span>`).join('') || '<span class="text-slate-500">None</span>'}</td>
                <td class="py-2.5 pl-3 text-right space-x-2 whitespace-nowrap">
                  <button type="button" onclick="window.App.openEditor('syllabus', '${escapeHtml(r.id)}')" class="text-indigo-400 hover:text-indigo-300 font-medium">Edit</button>
                  <button type="button" onclick="window.App.deleteRecord('syllabus', '${escapeHtml(r.id)}')" class="text-rose-400 hover:text-rose-300 font-medium">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (type === 'exams') {
      container.innerHTML = `
        <table class="w-full text-left text-xs sm:text-sm">
          <thead>
            <tr class="border-b border-slate-800 text-slate-400 text-xs uppercase">
              <th class="py-2.5 pr-3">Date</th>
              <th class="py-2.5 px-3">Time</th>
              <th class="py-2.5 px-3">Subject</th>
              <th class="py-2.5 px-3">Type</th>
              <th class="py-2.5 pl-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800/70">
            ${rows.map((r) => `
              <tr class="hover:bg-slate-800/30">
                <td class="py-2.5 pr-3 font-mono text-amber-300">${escapeHtml(r.examDate)}</td>
                <td class="py-2.5 px-3 text-slate-300">${escapeHtml(r.examTime || '-')}</td>
                <td class="py-2.5 px-3 font-medium text-white">${escapeHtml(r.subjectName)}</td>
                <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300 border border-amber-500/25">${escapeHtml(r.examType)}</span></td>
                <td class="py-2.5 pl-3 text-right space-x-2 whitespace-nowrap">
                  <button type="button" onclick="window.App.openEditor('exams', '${escapeHtml(r.id)}')" class="text-indigo-400 hover:text-indigo-300 font-medium">Edit</button>
                  <button type="button" onclick="window.App.deleteRecord('exams', '${escapeHtml(r.id)}')" class="text-rose-400 hover:text-rose-300 font-medium">Delete</button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }
  }

  async function handleDocumentUpload(docType, file) {
    if (!file) return;
    const statusEl = document.getElementById(`status-upload-${docType}`);

    if (!state.settings.geminiApiKey || !state.settings.geminiApiKey.trim()) {
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-amber-400">Gemini API Key required. Click Settings (gear icon) to add it.</span>`;
      }
      showToast('Add your Google Gemini API Key in Settings to parse uploaded files.', 'warning');
      return;
    }

    if (statusEl) {
      statusEl.innerHTML = `<span class="text-indigo-300 animate-pulse">Analyzing "${escapeHtml(file.name)}" with ${escapeHtml(state.settings.geminiModel || 'gemini-3.5-flash-lite')}...</span>`;
    }

    try {
      const extracted = await global.GeminiService.extractDocument(
        docType,
        file,
        state.settings.geminiApiKey,
        state.settings.geminiModel,
        (msg) => {
          if (statusEl) {
            statusEl.innerHTML = `<span class="text-amber-300 animate-pulse">${escapeHtml(msg)}</span>`;
          }
        }
      );

      if (!extracted.length) {
        if (statusEl) {
          statusEl.innerHTML = `<span class="text-amber-300">No ${escapeHtml(docType)} rows found in "${escapeHtml(file.name)}".</span>`;
        }
        showToast('Gemini could not find matching records in that file.', 'warning');
        return;
      }

      const normalized = extracted.map((item) => normalizeExtractedItem(docType, item));
      state.data[docType] = [...state.data[docType], ...normalized];
      state.activeDataSubtab = docType;
      saveData([docType]);
      renderAll();

      if (statusEl) {
        statusEl.innerHTML = `<span class="text-emerald-400">Extracted ${normalized.length} ${docType} records from "${escapeHtml(file.name)}".</span>`;
      }
      showToast(`Extracted ${normalized.length} ${docType} records!`, 'success');
    } catch (err) {
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-rose-400">${escapeHtml(err.message)}</span>`;
      }
      showToast(err.message, 'error');
    }
  }

  function normalizeExtractedItem(docType, item) {
    switch (docType) {
      case 'attendance': {
        const total = Math.max(0, parseInt(item.totalClasses, 10) || 0);
        const attended = Math.min(total || 9999, Math.max(0, parseInt(item.attendedClasses, 10) || 0));
        return {
          id: uid('att'),
          subjectName: String(item.subjectName || 'Untitled Subject').trim(),
          subjectCode: String(item.subjectCode || '').trim(),
          totalClasses: total,
          attendedClasses: attended
        };
      }
      case 'timetable':
        return {
          id: uid('tt'),
          day: DAYS.includes(item.day) ? item.day : 'Monday',
          startTime: timeToMinutes(item.startTime) !== null ? item.startTime.trim() : '09:00',
          endTime: timeToMinutes(item.endTime) !== null ? item.endTime.trim() : '10:00',
          subjectName: String(item.subjectName || 'Untitled Class').trim(),
          room: String(item.room || '').trim(),
          classType: String(item.classType || 'Lecture').trim()
        };
      case 'syllabus':
        return {
          id: uid('syl'),
          subjectName: String(item.subjectName || 'Subject').trim(),
          unitTitle: String(item.unitTitle || 'Unit 1').trim(),
          topics: Array.isArray(item.topics) ? item.topics.map((t) => String(t).trim()).filter(Boolean) : [],
          excludedTopics: Array.isArray(item.excludedTopics)
            ? item.excludedTopics.map((t) => String(t).trim()).filter(Boolean)
            : []
        };
      case 'exams':
        return {
          id: uid('ex'),
          examDate: String(item.examDate || formatDateISO(new Date())).trim(),
          examTime: String(item.examTime || '').trim(),
          subjectName: String(item.subjectName || 'Subject').trim(),
          examType: String(item.examType || 'End-Term').trim()
        };
      default:
        return { id: uid('rec'), ...item };
    }
  }

  // ---------------------------------------------------------------------------
  // Tab 2: Live Attendance Tracker
  // ---------------------------------------------------------------------------

  function renderAttendanceTab() {
    document.querySelectorAll('.att-filter-btn').forEach((btn) => {
      const isActive = btn.dataset.attFilter === state.attendanceFilter;
      btn.className = isActive
        ? 'att-filter-btn px-3 py-1 rounded-lg text-xs font-semibold transition bg-indigo-600 text-white'
        : 'att-filter-btn px-3 py-1 rounded-lg text-xs font-semibold transition text-slate-400 hover:text-white';
    });

    const grid = document.getElementById('attendance-cards-grid');
    if (!grid) return;

    const filtered = state.data.attendance.filter((item) => {
      const stats = calcAttendanceStats(item.attendedClasses, item.totalClasses);
      if (state.attendanceFilter === 'risk') return !stats.isSafe;
      if (state.attendanceFilter === 'safe') return stats.isSafe;
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = `
        <div class="col-span-full rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
          <p class="text-sm text-slate-300 font-medium">No attendance subjects match this view.</p>
          <p class="text-xs text-slate-500 mt-1">Upload an attendance sheet in Tab 1, add a subject manually, or load Demo Sample Data.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = filtered
      .map((item) => {
        const stats = calcAttendanceStats(item.attendedClasses, item.totalClasses);
        const isDanger = Number(item.totalClasses) > 0 && stats.pct < 70;
        const borderClass = stats.isSafe
          ? 'border-emerald-500/30 hover:border-emerald-500/50'
          : isDanger
            ? 'border-rose-500/40 hover:border-rose-500/60'
            : 'border-amber-500/40 hover:border-amber-500/60';
        const badgeClass = stats.isSafe
          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          : isDanger
            ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
            : 'bg-amber-500/15 text-amber-300 border-amber-500/30';
        const barColor = stats.isSafe
          ? 'bg-emerald-500'
          : isDanger
            ? 'bg-rose-500'
            : 'bg-amber-500';
        const insightBox = stats.isSafe
          ? 'bg-emerald-950/35 border-emerald-500/20 text-emerald-200'
          : isDanger
            ? 'bg-rose-950/40 border-rose-500/25 text-rose-200'
            : 'bg-amber-950/40 border-amber-500/25 text-amber-200';

        return `
          <article class="rounded-2xl border ${borderClass} bg-slate-900/75 p-5 flex flex-col justify-between gap-4 transition">
            <div>
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <span class="inline-block font-mono text-[11px] text-slate-400 mb-0.5">${escapeHtml(item.subjectCode || 'COURSE')}</span>
                  <h3 class="font-bold text-white text-base leading-snug truncate" title="${escapeHtml(item.subjectName)}">${escapeHtml(item.subjectName)}</h3>
                </div>
                <span class="shrink-0 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${badgeClass}">
                  ${stats.isSafe ? 'SAFE ≥ 75%' : 'BELOW 75%'}
                </span>
              </div>

              <div class="mt-4 flex items-baseline justify-between">
                <span class="text-3xl font-extrabold font-mono ${stats.isSafe ? 'text-emerald-400' : isDanger ? 'text-rose-400' : 'text-amber-400'}">${stats.pctLabel}</span>
                <span class="text-sm font-mono text-slate-300">${Number(item.attendedClasses)} / ${Number(item.totalClasses)} classes</span>
              </div>

              <!-- Progress bar with 75% marker -->
              <div class="relative mt-2.5 h-2.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div class="h-full ${barColor} transition-all duration-300" style="width: ${Math.min(100, stats.pct)}%"></div>
                <div class="absolute top-0 bottom-0 w-0.5 bg-white/70" style="left: 75%" title="75% Threshold"></div>
              </div>

              <div class="mt-3 rounded-xl border px-3 py-2 text-xs leading-relaxed ${insightBox}">
                ${stats.messageHtml}
              </div>
            </div>

            <div class="grid grid-cols-3 gap-2 pt-1">
              <button
                type="button"
                onclick="window.App.markAttendance('${escapeHtml(item.id)}', true)"
                class="px-2.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600/20 hover:bg-emerald-600/35 text-emerald-300 border border-emerald-500/30 transition"
              >
                +1 Present
              </button>
              <button
                type="button"
                onclick="window.App.markAttendance('${escapeHtml(item.id)}', false)"
                class="px-2.5 py-2 rounded-xl text-xs font-semibold bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/30 transition"
              >
                +1 Absent
              </button>
              <button
                type="button"
                onclick="window.App.openEditor('attendance', '${escapeHtml(item.id)}')"
                class="px-2.5 py-2 rounded-xl text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition"
              >
                Edit / DL
              </button>
            </div>
          </article>
        `;
      })
      .join('');
  }

  function markAttendance(id, isPresent) {
    const idx = state.data.attendance.findIndex((a) => a.id === id);
    if (idx === -1) return;

    const record = state.data.attendance[idx];
    record.totalClasses = (Number(record.totalClasses) || 0) + 1;
    if (isPresent) {
      record.attendedClasses = (Number(record.attendedClasses) || 0) + 1;
    }

    saveData(['attendance']);
    renderAll();
    showToast(
      `${record.subjectName}: marked ${isPresent ? '+1 Present' : '+1 Absent'} (${record.attendedClasses}/${record.totalClasses})`,
      isPresent ? 'success' : 'info'
    );
  }

  // ---------------------------------------------------------------------------
  // Tab 3: Everyday Timetable & Live Class Tracker
  // ---------------------------------------------------------------------------

  function getSortedClassesForDay(dayName) {
    return state.data.timetable
      .filter((c) => c.day === dayName)
      .slice()
      .sort((a, b) => (timeToMinutes(a.startTime) ?? 0) - (timeToMinutes(b.startTime) ?? 0));
  }

  function getLastClassEndHHMM(classes) {
    if (!classes || classes.length === 0) return null;
    let maxMins = -1;
    let maxStr = null;
    for (const c of classes) {
      const m = timeToMinutes(c.endTime);
      if (m !== null && m > maxMins) {
        maxMins = m;
        maxStr = c.endTime;
      }
    }
    return maxStr;
  }

  function renderTimetableTab() {
    updateClock();
    const todayName = getTodayDayName();
    const isViewingToday = state.selectedDay === todayName;
    const classes = getSortedClassesForDay(state.selectedDay);

    const headingEl = document.getElementById('timetable-selected-heading');
    const summaryEl = document.getElementById('timetable-end-summary');
    if (headingEl) {
      headingEl.textContent = isViewingToday
        ? `Today's Schedule (${state.selectedDay})`
        : `${state.selectedDay}'s Schedule`;
    }

    if (summaryEl) {
      const todayClasses = getSortedClassesForDay(todayName);
      const todayLast = getLastClassEndHHMM(todayClasses);
      if (isViewingToday) {
        summaryEl.innerHTML =
          classes.length > 0
            ? `You have <strong>${classes.length}</strong> ${classes.length === 1 ? 'class' : 'classes'} today. Your last class ends today at <strong class="text-cyan-300 font-mono">${escapeHtml(formatTime12h(todayLast))}</strong>.`
            : 'No classes scheduled today. Enjoy your free day or catch up on study goals!';
      } else {
        const lastSelected = getLastClassEndHHMM(classes);
        const todayNote = todayLast
          ? `Today (${todayName}) ends at <strong class="text-cyan-300 font-mono">${escapeHtml(formatTime12h(todayLast))}</strong>.`
          : `No classes today (${todayName}).`;
        summaryEl.innerHTML =
          classes.length > 0
            ? `${classes.length} classes on ${state.selectedDay} (last ends ${escapeHtml(formatTime12h(lastSelected))}). ${todayNote}`
            : `No classes scheduled on ${state.selectedDay}. ${todayNote}`;
      }
    }

    // Day selector bar
    const dayBar = document.getElementById('day-selector-bar');
    if (dayBar) {
      dayBar.innerHTML = DAYS.map((day) => {
        const isSelected = day === state.selectedDay;
        const isToday = day === todayName;
        const count = getSortedClassesForDay(day).length;
        return `
          <button
            type="button"
            onclick="window.App.selectDay('${day}')"
            class="relative flex flex-col items-center justify-center py-2 px-1 rounded-xl border text-xs font-semibold transition ${
              isSelected
                ? 'bg-indigo-600 border-indigo-400 text-white shadow-md shadow-indigo-600/20'
                : 'bg-slate-950/60 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
            }"
          >
            <span>${day.slice(0, 3)}</span>
            <span class="text-[10px] font-mono opacity-80 mt-0.5">${count} cls</span>
            ${isToday ? '<span class="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400" title="Today"></span>' : ''}
          </button>
        `;
      }).join('');
    }

    const listEl = document.getElementById('timetable-list-container');
    if (!listEl) return;

    if (classes.length === 0) {
      listEl.innerHTML = `
        <div class="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center">
          <p class="text-sm text-slate-300 font-medium">No classes scheduled for ${escapeHtml(state.selectedDay)}.</p>
          <p class="text-xs text-slate-500 mt-1">Upload a timetable in Tab 1 or click <strong>+ Add Class Slot</strong>.</p>
        </div>
      `;
      return;
    }

    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();

    // Identify first upcoming class if viewing today
    let nextClassId = null;
    if (isViewingToday) {
      const next = classes.find((c) => (timeToMinutes(c.startTime) ?? 0) > nowMins);
      if (next) nextClassId = next.id;
    }

    listEl.innerHTML = classes
      .map((slot) => {
        const startMins = timeToMinutes(slot.startTime) ?? 0;
        const endMins = timeToMinutes(slot.endTime) ?? 0;

        let status = 'scheduled';
        let statusBadge = '';
        let cardStyle = 'border-slate-800 bg-slate-900/70';

        if (isViewingToday) {
          if (nowMins >= startMins && nowMins < endMins) {
            status = 'ongoing';
            const rem = endMins - nowMins;
            statusBadge = `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping"></span>LIVE NOW • ${rem}m left</span>`;
            cardStyle = 'border-emerald-500/60 bg-emerald-950/20 live-glow';
          } else if (slot.id === nextClassId) {
            status = 'next';
            const inMins = startMins - nowMins;
            statusBadge = `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40">UP NEXT • in ${formatDurationLabel(inMins)}</span>`;
            cardStyle = 'border-cyan-500/50 bg-cyan-950/15';
          } else if (nowMins >= endMins) {
            status = 'done';
            statusBadge = `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-800 text-slate-400">Completed</span>`;
            cardStyle = 'border-slate-800/60 bg-slate-900/40 opacity-75';
          }
        }

        return `
          <div class="rounded-2xl border ${cardStyle} p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition">
            <div class="flex items-start sm:items-center gap-4">
              <div class="min-w-[125px] font-mono">
                <div class="text-sm font-bold text-white">${escapeHtml(formatTime12h(slot.startTime))}</div>
                <div class="text-xs text-slate-400">to ${escapeHtml(formatTime12h(slot.endTime))}</div>
              </div>

              <div class="h-9 w-px bg-slate-800 hidden sm:block"></div>

              <div>
                <div class="flex flex-wrap items-center gap-2">
                  <h3 class="font-bold text-white text-base">${escapeHtml(slot.subjectName)}</h3>
                  ${statusBadge}
                </div>
                <div class="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span class="px-2 py-0.5 rounded-md bg-slate-800/90 text-slate-300">${escapeHtml(slot.classType || 'Lecture')}</span>
                  ${slot.room ? `<span class="font-mono">Room: ${escapeHtml(slot.room)}</span>` : ''}
                </div>
              </div>
            </div>

            <div class="flex items-center gap-2 self-end sm:self-center">
              <button type="button" onclick="window.App.openEditor('timetable', '${escapeHtml(slot.id)}')" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-300 transition">Edit</button>
              <button type="button" onclick="window.App.deleteRecord('timetable', '${escapeHtml(slot.id)}')" class="px-3 py-1.5 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-950/50 transition">Delete</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function selectDay(dayName) {
    if (!DAYS.includes(dayName)) return;
    state.selectedDay = dayName;
    renderTimetableTab();
  }

  // ---------------------------------------------------------------------------
  // Tab 4: Post-Class Study Plan & Smart To-Do List
  // ---------------------------------------------------------------------------

  function getUpcomingExams() {
    const todayISO = formatDateISO(new Date());
    return state.data.exams
      .filter((e) => !e.examDate || e.examDate >= todayISO)
      .slice()
      .sort((a, b) => String(a.examDate).localeCompare(String(b.examDate)));
  }

  function computeStudyWindow() {
    const todayName = getTodayDayName();
    const todayClasses = getSortedClassesForDay(todayName);
    const lastClassEnd = getLastClassEndHHMM(todayClasses);
    const bufferInput = document.getElementById('input-buffer-mins');
    const sleepInput = document.getElementById('input-sleep-time');

    const bufferMinutes = Math.max(0, parseInt(bufferInput ? bufferInput.value : '60', 10) || 60);
    const targetSleepHHMM = (sleepInput && sleepInput.value) || '23:30';

    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();

    let startMins;
    if (lastClassEnd) {
      const endMins = timeToMinutes(lastClassEnd) ?? nowMins;
      startMins = Math.max(endMins + bufferMinutes, nowMins);
    } else {
      startMins = nowMins + 15;
    }

    // Round up to nearest 5 minutes for neat display
    startMins = Math.ceil(startMins / 5) * 5;
    const sleepMins = timeToMinutes(targetSleepHHMM) ?? 23 * 60 + 30;

    return {
      todayName,
      todayDate: formatDateISO(now),
      currentTime: formatTime12h(minutesToHHMM(nowMins)),
      lastClassEndDisplay: lastClassEnd ? formatTime12h(lastClassEnd) : 'No classes today',
      bufferMinutes,
      studyStartDisplay: formatTime12h(minutesToHHMM(startMins)),
      targetSleepDisplay: formatTime12h(targetSleepHHMM),
      startMins,
      sleepMins
    };
  }

  function renderStudyTab() {
    const win = computeStudyWindow();
    const lowAtt = state.data.attendance.filter(
      (s) => Number(s.totalClasses) > 0 && s.attendedClasses / s.totalClasses < 0.75
    );
    const upcomingExams = getUpcomingExams();
    const activeTopicCount = state.data.syllabus.reduce(
      (acc, u) => acc + (Array.isArray(u.topics) ? u.topics.length : 0),
      0
    );

    const pillsEl = document.getElementById('study-context-pills');
    if (pillsEl) {
      pillsEl.innerHTML = `
        <span class="px-2.5 py-1 rounded-lg text-xs bg-slate-950/80 border border-slate-800 text-slate-300">Last class: <strong class="text-cyan-300">${escapeHtml(win.lastClassEndDisplay)}</strong></span>
        <span class="px-2.5 py-1 rounded-lg text-xs bg-slate-950/80 border border-slate-800 text-slate-300">Window: <strong class="text-indigo-300">${escapeHtml(win.studyStartDisplay)} – ${escapeHtml(win.targetSleepDisplay)}</strong></span>
        <span class="px-2.5 py-1 rounded-lg text-xs bg-slate-950/80 border border-slate-800 text-slate-300">Low Attendance: <strong class="${lowAtt.length ? 'text-rose-300' : 'text-emerald-300'}">${lowAtt.length}</strong></span>
        <span class="px-2.5 py-1 rounded-lg text-xs bg-slate-950/80 border border-slate-800 text-slate-300">Upcoming Exams: <strong class="text-amber-300">${upcomingExams.length}</strong></span>
        <span class="px-2.5 py-1 rounded-lg text-xs bg-slate-950/80 border border-slate-800 text-slate-300">Syllabus Topics: <strong class="text-violet-300">${activeTopicCount}</strong></span>
      `;
    }

    const bannerEl = document.getElementById('ai-plan-banner');
    if (bannerEl) {
      if (state.data.aiSummaryNote) {
        bannerEl.classList.remove('hidden');
        bannerEl.textContent = state.data.aiSummaryNote;
      } else {
        bannerEl.classList.add('hidden');
      }
    }

    renderTodoList();
  }

  function renderTodoList() {
    document.querySelectorAll('.todo-filter-btn').forEach((btn) => {
      const isActive = btn.dataset.todoFilter === state.todoFilter;
      btn.className = isActive
        ? 'todo-filter-btn px-2.5 py-1 rounded-lg text-xs font-semibold transition bg-indigo-600 text-white'
        : 'todo-filter-btn px-2.5 py-1 rounded-lg text-xs font-semibold transition text-slate-400 hover:text-white';
    });

    const total = state.data.todos.length;
    const done = state.data.todos.filter((t) => t.completed).length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    const labelEl = document.getElementById('todo-progress-label');
    const barEl = document.getElementById('todo-progress-bar');
    if (labelEl) labelEl.textContent = `${done} of ${total} completed (${pct}%)`;
    if (barEl) barEl.style.width = `${pct}%`;

    const listEl = document.getElementById('todo-list-container');
    if (!listEl) return;

    const filtered = state.data.todos.filter((t) => {
      if (state.todoFilter === 'pending') return !t.completed;
      if (state.todoFilter === 'completed') return t.completed;
      return true;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="rounded-xl border border-dashed border-slate-800 py-10 px-4 text-center">
          <p class="text-sm text-slate-400">No tasks in this view.</p>
          <p class="text-xs text-slate-500 mt-1">Click <strong>Generate Post-Class Study Plan</strong> above or add a custom task on the left.</p>
        </div>
      `;
      return;
    }

    const priorityStyle = {
      'High - Exam Soon': 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      'Medium - Low Attendance': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      Revision: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
    };

    listEl.innerHTML = filtered
      .map((todo) => {
        const badgeCls = priorityStyle[todo.priority] || priorityStyle.Revision;
        return `
          <div class="group rounded-xl border ${todo.completed ? 'border-slate-800/60 bg-slate-950/40 opacity-70' : 'border-slate-800 bg-slate-950/80 hover:border-slate-700'} p-3.5 flex items-start gap-3 transition">
            <input
              type="checkbox"
              ${todo.completed ? 'checked' : ''}
              onchange="window.App.toggleTodo('${escapeHtml(todo.id)}')"
              aria-label="Toggle task ${escapeHtml(todo.title)}"
              class="mt-1 h-4 w-4 rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500 cursor-pointer shrink-0"
            />
            <div class="flex-1 min-w-0">
              <div class="flex flex-wrap items-center gap-2">
                <span class="text-sm font-semibold ${todo.completed ? 'line-through text-slate-500' : 'text-white'}">${escapeHtml(todo.title)}</span>
                <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badgeCls}">${escapeHtml(todo.priority)}</span>
              </div>
              <div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                ${todo.timeSlot ? `<span class="font-mono text-indigo-300 bg-indigo-500/10 px-2 py-0.5 rounded">${escapeHtml(todo.timeSlot)}</span>` : ''}
                ${todo.subjectName ? `<span class="text-slate-300 font-medium">${escapeHtml(todo.subjectName)}</span>` : ''}
                ${todo.notes ? `<span class="text-slate-500">• ${escapeHtml(todo.notes)}</span>` : ''}
              </div>
            </div>
            <button
              type="button"
              onclick="window.App.deleteTodo('${escapeHtml(todo.id)}')"
              aria-label="Delete task"
              class="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-950/40 transition shrink-0"
            >
              <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
            </button>
          </div>
        `;
      })
      .join('');
  }

  async function generateStudyPlan() {
    const win = computeStudyWindow();
    const btn = document.getElementById('btn-generate-study-plan');

    const lowAttendanceSubjects = state.data.attendance
      .filter((s) => Number(s.totalClasses) > 0 && s.attendedClasses / s.totalClasses < 0.75)
      .map((s) => ({
        subjectName: s.subjectName,
        pct: calcAttendanceStats(s.attendedClasses, s.totalClasses).pctLabel,
        classesNeededFor75: calcAttendanceStats(s.attendedClasses, s.totalClasses).needed
      }));

    const upcomingExams = getUpcomingExams();

    if (!state.settings.geminiApiKey || !state.settings.geminiApiKey.trim()) {
      showToast('Add your Gemini API Key in Settings to generate an AI study plan.', 'warning');
      const bannerEl = document.getElementById('ai-plan-banner');
      if (bannerEl) {
        bannerEl.classList.remove('hidden');
        bannerEl.innerHTML = `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span><strong>Gemini API Key not set yet.</strong> Add your key in Settings for personalized AI scheduling, or preview a rule-based offline plan.</span>
            <div class="flex gap-2 shrink-0">
              <button type="button" onclick="window.App.openSettings()" class="px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold">Open Settings</button>
              <button type="button" onclick="window.App.generateOfflineFallbackPlan()" class="px-3 py-1 rounded-lg bg-slate-800 text-slate-200 text-xs font-semibold">Offline Preview</button>
            </div>
          </div>
        `;
      }
      return;
    }

    const originalText = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="animate-pulse">Generating AI Plan...</span>`;
    }

    try {
      const result = await global.GeminiService.generateStudyPlan(
        {
          ...win,
          attendance: state.data.attendance,
          lowAttendanceSubjects,
          syllabus: state.data.syllabus,
          upcomingExams
        },
        state.settings.geminiApiKey,
        state.settings.geminiModel,
        (msg) => {
          if (btn) btn.innerHTML = `<span class="animate-pulse">${escapeHtml(msg)}</span>`;
        }
      );

      const newTasks = (result.tasks || []).map((t) => ({
        id: uid('todo'),
        title: String(t.title || 'Study session').trim(),
        timeSlot: String(t.timeSlot || '').trim(),
        priority: PRIORITY_OPTIONS.includes(t.priority) ? t.priority : 'Revision',
        subjectName: String(t.subjectName || '').trim(),
        notes: String(t.notes || '').trim(),
        completed: false,
        createdAt: new Date().toISOString()
      }));

      state.data.aiSummaryNote = result.summaryNote;
      state.data.todos = [...newTasks, ...state.data.todos];
      saveData(['todos']);
      renderAll();
      showToast(`Generated ${newTasks.length} prioritized study tasks with Gemini!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    }
  }

  function generateOfflineFallbackPlan() {
    const win = computeStudyWindow();
    const upcoming = getUpcomingExams();
    const lowAtt = state.data.attendance.filter(
      (s) => Number(s.totalClasses) > 0 && s.attendedClasses / s.totalClasses < 0.75
    );

    const tasks = [];
    let cursor = win.startMins;
    const cap = win.sleepMins > cursor ? win.sleepMins : cursor + 180;

    function pushSlot(title, priority, subjectName, notes, durationMins = 50) {
      if (cursor + 20 > cap) return;
      const end = Math.min(cap, cursor + durationMins);
      tasks.push({
        id: uid('todo'),
        title,
        timeSlot: `${formatTime12h(minutesToHHMM(cursor))} - ${formatTime12h(minutesToHHMM(end))}`,
        priority,
        subjectName,
        notes,
        completed: false,
        createdAt: new Date().toISOString()
      });
      cursor = end + 10;
    }

    if (upcoming[0]) {
      const syl = state.data.syllabus.find((u) => u.subjectName === upcoming[0].subjectName);
      const topic = syl && syl.topics && syl.topics[0] ? syl.topics[0] : 'Core Past-Paper Problems';
      pushSlot(
        `Exam Prep: ${topic}`,
        'High - Exam Soon',
        upcoming[0].subjectName,
        `${upcoming[0].examType} on ${upcoming[0].examDate}`
      );
    }

    if (lowAtt[0]) {
      const stats = calcAttendanceStats(lowAtt[0].attendedClasses, lowAtt[0].totalClasses);
      pushSlot(
        `Catch-up & Lab Notes Review (${stats.pctLabel})`,
        'Medium - Low Attendance',
        lowAtt[0].subjectName,
        `Need ${stats.needed} consecutive classes for 75%`
      );
    }

    const revSyl = state.data.syllabus[0];
    pushSlot(
      revSyl ? `Active Recall: ${revSyl.unitTitle}` : 'Daily Lecture Notes & Flashcards',
      'Revision',
      revSyl ? revSyl.subjectName : 'General',
      revSyl && revSyl.topics ? `Focus on: ${revSyl.topics.slice(0, 2).join(', ')}` : '20-min summary sheet'
    );

    state.data.aiSummaryNote = `Offline Preview Plan (${win.studyStartDisplay} – ${win.targetSleepDisplay}). Add your Gemini API Key in Settings for full AI personalization.`;
    state.data.todos = [...tasks, ...state.data.todos];
    saveData(['todos']);
    renderAll();
    showToast(`Added ${tasks.length} offline study plan tasks.`, 'info');
  }

  function toggleTodo(id) {
    const todo = state.data.todos.find((t) => t.id === id);
    if (!todo) return;
    todo.completed = !todo.completed;
    saveData(['todos']);
    renderKPIs();
    renderTodoList();
  }

  function deleteTodo(id) {
    state.data.todos = state.data.todos.filter((t) => t.id !== id);
    saveData(['todos']);
    renderKPIs();
    renderTodoList();
  }

  function clearCompletedTodos() {
    const before = state.data.todos.length;
    state.data.todos = state.data.todos.filter((t) => !t.completed);
    if (state.data.todos.length !== before) {
      saveData(['todos']);
      renderKPIs();
      renderTodoList();
      showToast('Cleared completed tasks.', 'info');
    }
  }

  // ---------------------------------------------------------------------------
  // Universal Record Editor Modal (Manual Edits / Duty Leave / Add Row)
  // ---------------------------------------------------------------------------

  function openEditor(type, id = null) {
    const modal = document.getElementById('editor-modal');
    const titleEl = document.getElementById('editor-modal-title');
    const fieldsEl = document.getElementById('editor-modal-fields');
    if (!modal || !titleEl || !fieldsEl) return;

    const existing = id ? state.data[type].find((r) => r.id === id) : null;
    state.editing = { type, id };

    const labels = {
      attendance: existing ? 'Edit Subject / Duty Leave' : 'Add Attendance Subject',
      timetable: existing ? 'Edit Timetable Slot' : 'Add Timetable Slot',
      syllabus: existing ? 'Edit Syllabus Unit' : 'Add Syllabus Unit',
      exams: existing ? 'Edit Exam Entry' : 'Add Exam Entry'
    };
    titleEl.textContent = labels[type] || 'Edit Record';

    if (type === 'attendance') {
      const r = existing || { subjectName: '', subjectCode: '', attendedClasses: 0, totalClasses: 0 };
      fieldsEl.innerHTML = `
        <div>
          <label class="block text-xs text-slate-400 mb-1">Subject Name</label>
          <input name="subjectName" required value="${escapeHtml(r.subjectName)}" placeholder="e.g., Operating Systems" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Subject Code</label>
          <input name="subjectCode" value="${escapeHtml(r.subjectCode)}" placeholder="e.g., CS301" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white font-mono" />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">Classes Attended</label>
            <input name="attendedClasses" type="number" min="0" required value="${Number(r.attendedClasses)}" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white font-mono" />
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">Total Classes Held</label>
            <input name="totalClasses" type="number" min="0" required value="${Number(r.totalClasses)}" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white font-mono" />
          </div>
        </div>
        ${existing ? `
          <div class="pt-1 flex items-center justify-between rounded-xl bg-indigo-950/40 border border-indigo-500/25 px-3 py-2">
            <span class="text-xs text-indigo-200">Got a Duty Leave or bonus attendance?</span>
            <button type="button" onclick="window.App.applyDutyLeaveInModal()" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold">+1 Duty Leave</button>
          </div>
        ` : ''}
      `;
    } else if (type === 'timetable') {
      const r = existing || { day: state.selectedDay, startTime: '09:00', endTime: '10:00', subjectName: '', room: '', classType: 'Lecture' };
      fieldsEl.innerHTML = `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">Day of Week</label>
            <select name="day" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white">
              ${DAYS.map((d) => `<option value="${d}" ${r.day === d ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">Type</label>
            <input name="classType" value="${escapeHtml(r.classType)}" placeholder="Lecture / Lab" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
          </div>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">Start Time</label>
            <input name="startTime" type="time" required value="${escapeHtml(r.startTime)}" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">End Time</label>
            <input name="endTime" type="time" required value="${escapeHtml(r.endTime)}" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
          </div>
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Subject Name</label>
          <input name="subjectName" required value="${escapeHtml(r.subjectName)}" placeholder="e.g., Computer Networks" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Room / Lab</label>
          <input name="room" value="${escapeHtml(r.room)}" placeholder="e.g., AB-204" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
      `;
    } else if (type === 'syllabus') {
      const r = existing || { subjectName: '', unitTitle: '', topics: [], excludedTopics: [] };
      fieldsEl.innerHTML = `
        <div>
          <label class="block text-xs text-slate-400 mb-1">Subject Name</label>
          <input name="subjectName" required value="${escapeHtml(r.subjectName)}" placeholder="e.g., Operating Systems" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Unit Title</label>
          <input name="unitTitle" required value="${escapeHtml(r.unitTitle)}" placeholder="e.g., Unit 3: Memory Management" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Active Topics (comma-separated)</label>
          <textarea name="topics" rows="3" placeholder="Paging, Segmentation, Virtual Memory" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white">${escapeHtml((r.topics || []).join(', '))}</textarea>
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Excluded / Omitted Topics (comma-separated)</label>
          <textarea name="excludedTopics" rows="2" placeholder="Optional topics omitted from exam" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white">${escapeHtml((r.excludedTopics || []).join(', '))}</textarea>
        </div>
      `;
    } else if (type === 'exams') {
      const r = existing || { examDate: addDaysISO(5), examTime: '09:30 AM - 12:30 PM', subjectName: '', examType: 'Mid-Term' };
      fieldsEl.innerHTML = `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs text-slate-400 mb-1">Exam Date</label>
            <input name="examDate" type="date" required value="${escapeHtml(r.examDate)}" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
          </div>
          <div>
            <label class="block text-xs text-slate-400 mb-1">Exam Type</label>
            <input name="examType" required value="${escapeHtml(r.examType)}" placeholder="Mid-Term / End-Term" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
          </div>
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Subject Name</label>
          <input name="subjectName" required value="${escapeHtml(r.subjectName)}" placeholder="e.g., Operating Systems" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
        <div>
          <label class="block text-xs text-slate-400 mb-1">Time Window</label>
          <input name="examTime" value="${escapeHtml(r.examTime)}" placeholder="09:30 AM - 12:30 PM" class="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white" />
        </div>
      `;
    }

    modal.classList.remove('hidden');
  }

  function applyDutyLeaveInModal() {
    const form = document.getElementById('editor-modal-form');
    if (!form) return;
    const attInput = form.querySelector('input[name="attendedClasses"]');
    const totInput = form.querySelector('input[name="totalClasses"]');
    if (!attInput || !totInput) return;

    const currentAtt = parseInt(attInput.value, 10) || 0;
    const currentTot = parseInt(totInput.value, 10) || 0;
    if (currentAtt < currentTot) {
      attInput.value = String(currentAtt + 1);
      showToast('Increased attended classes by +1 for Duty Leave. Click Save Row to apply.', 'info');
    } else {
      totInput.value = String(currentTot + 1);
      attInput.value = String(currentAtt + 1);
      showToast('Added +1 bonus class (+1 Attended & +1 Total). Click Save Row to apply.', 'info');
    }
  }

  function closeEditor() {
    const modal = document.getElementById('editor-modal');
    if (modal) modal.classList.add('hidden');
    state.editing = null;
  }

  function deleteRecord(type, id) {
    if (!Array.isArray(state.data[type])) return;
    state.data[type] = state.data[type].filter((r) => r.id !== id);
    saveData([type]);
    renderAll();
    showToast('Record removed.', 'info');
  }

  // ---------------------------------------------------------------------------
  // Settings Modal & Cloud Sync Actions
  // ---------------------------------------------------------------------------

  function openSettings() {
    document.getElementById('setting-gemini-key').value = state.settings.geminiApiKey || '';
    document.getElementById('setting-gemini-model').value = state.settings.geminiModel || 'gemini-3.5-flash-lite';
    document.getElementById('setting-supabase-url').value = state.settings.supabaseUrl || '';
    document.getElementById('setting-supabase-key').value = state.settings.supabaseAnonKey || '';
    document.getElementById('setting-workspace-id').value = state.settings.workspaceId || 'default_student';

    const statusEl = document.getElementById('supabase-modal-status');
    if (statusEl) statusEl.textContent = '';

    resetClearArmed();
    document.getElementById('settings-modal').classList.remove('hidden');
  }

  function closeSettings() {
    resetClearArmed();
    document.getElementById('settings-modal').classList.add('hidden');
  }

  function toggleKeyVisibility(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
  }

  function readModalSettings() {
    return {
      geminiApiKey: document.getElementById('setting-gemini-key').value.trim(),
      geminiModel: document.getElementById('setting-gemini-model').value.trim() || 'gemini-3.5-flash-lite',
      supabaseUrl: document.getElementById('setting-supabase-url').value.trim(),
      supabaseAnonKey: document.getElementById('setting-supabase-key').value.trim(),
      workspaceId: document.getElementById('setting-workspace-id').value.trim() || 'default_student'
    };
  }

  function saveSettingsFromModal() {
    state.settings = readModalSettings();
    saveSettings();
    closeSettings();
    showToast('Settings saved to browser localStorage.', 'success');
  }

  async function testAndPullSupabase() {
    const nextSettings = readModalSettings();
    const statusEl = document.getElementById('supabase-modal-status');

    if (!nextSettings.supabaseUrl || !nextSettings.supabaseAnonKey) {
      if (statusEl) statusEl.innerHTML = '<span class="text-amber-400">Enter both Supabase URL and Anon Key first.</span>';
      return;
    }

    if (statusEl) statusEl.innerHTML = '<span class="text-cyan-300">Testing Supabase connection & pulling data...</span>';

    try {
      await global.SupabaseSync.testConnection(nextSettings.supabaseUrl, nextSettings.supabaseAnonKey);
      const pulled = await global.SupabaseSync.pullAll(nextSettings);

      state.settings = nextSettings;
      saveSettings();

      const totalPulled = Object.values(pulled).reduce((s, arr) => s + arr.length, 0);
      if (totalPulled > 0) {
        state.data.attendance = pulled.attendance;
        state.data.timetable = pulled.timetable;
        state.data.syllabus = pulled.syllabus;
        state.data.exams = pulled.exams;
        state.data.todos = pulled.todos;
        localStorage.setItem(STORAGE_KEYS.DATA, JSON.stringify(state.data));
        renderAll();
      }

      if (statusEl) {
        statusEl.innerHTML = `<span class="text-emerald-400">Connected! Synced ${totalPulled} cloud records for "${escapeHtml(nextSettings.workspaceId)}".</span>`;
      }
      showToast('Supabase connected and synced!', 'success');
    } catch (err) {
      if (statusEl) statusEl.innerHTML = `<span class="text-rose-400">${escapeHtml(err.message)}</span>`;
      showToast(err.message, 'error');
    }
  }

  async function pushAllToSupabase() {
    const nextSettings = readModalSettings();
    const statusEl = document.getElementById('supabase-modal-status');

    if (!nextSettings.supabaseUrl || !nextSettings.supabaseAnonKey) {
      if (statusEl) statusEl.innerHTML = '<span class="text-amber-400">Enter both Supabase URL and Anon Key first.</span>';
      return;
    }

    if (statusEl) statusEl.innerHTML = '<span class="text-cyan-300">Pushing local data to Supabase...</span>';

    try {
      state.settings = nextSettings;
      saveSettings();
      await global.SupabaseSync.syncAll(state.data, state.settings);
      if (statusEl) {
        statusEl.innerHTML = `<span class="text-emerald-400">All local tables pushed to Supabase workspace "${escapeHtml(nextSettings.workspaceId)}".</span>`;
      }
      showToast('Local data pushed to Supabase!', 'success');
    } catch (err) {
      if (statusEl) statusEl.innerHTML = `<span class="text-rose-400">${escapeHtml(err.message)}</span>`;
      showToast(err.message, 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // Demo Sample Data & Clear All Data
  // ---------------------------------------------------------------------------

  function loadDemoData(fromModal = false) {
    const today = getTodayDayName();
    const nowMins = new Date().getHours() * 60 + new Date().getMinutes();

    const timetable = [
      { id: uid('tt'), day: 'Monday', startTime: '09:00', endTime: '10:00', subjectName: 'Operating Systems', room: 'AB-201', classType: 'Lecture' },
      { id: uid('tt'), day: 'Monday', startTime: '10:15', endTime: '11:15', subjectName: 'Database Management Systems', room: 'AB-204', classType: 'Lecture' },
      { id: uid('tt'), day: 'Monday', startTime: '14:00', endTime: '16:00', subjectName: 'Computer Networks Lab', room: 'Lab-3', classType: 'Lab' },

      { id: uid('tt'), day: 'Tuesday', startTime: '09:00', endTime: '10:00', subjectName: 'Software Engineering', room: 'AB-105', classType: 'Lecture' },
      { id: uid('tt'), day: 'Tuesday', startTime: '11:30', endTime: '12:30', subjectName: 'Discrete Mathematics', room: 'LH-2', classType: 'Tutorial' },
      { id: uid('tt'), day: 'Tuesday', startTime: '15:00', endTime: '16:30', subjectName: 'Operating Systems Lab', room: 'Lab-1', classType: 'Lab' },

      { id: uid('tt'), day: 'Wednesday', startTime: '10:00', endTime: '11:00', subjectName: 'Computer Networks', room: 'AB-302', classType: 'Lecture' },
      { id: uid('tt'), day: 'Wednesday', startTime: '11:15', endTime: '12:15', subjectName: 'Operating Systems', room: 'AB-201', classType: 'Lecture' },
      { id: uid('tt'), day: 'Wednesday', startTime: '14:30', endTime: '16:30', subjectName: 'DBMS Project Studio', room: 'Lab-2', classType: 'Lab' },

      { id: uid('tt'), day: 'Thursday', startTime: '09:00', endTime: '10:00', subjectName: 'Database Management Systems', room: 'AB-204', classType: 'Lecture' },
      { id: uid('tt'), day: 'Thursday', startTime: '10:15', endTime: '11:15', subjectName: 'Discrete Mathematics', room: 'LH-2', classType: 'Lecture' },
      { id: uid('tt'), day: 'Thursday', startTime: '13:30', endTime: '14:30', subjectName: 'Software Engineering', room: 'AB-105', classType: 'Lecture' },
      { id: uid('tt'), day: 'Thursday', startTime: '15:00', endTime: '16:30', subjectName: 'Computer Networks', room: 'AB-302', classType: 'Lecture' },

      { id: uid('tt'), day: 'Friday', startTime: '09:30', endTime: '10:30', subjectName: 'Operating Systems', room: 'AB-201', classType: 'Lecture' },
      { id: uid('tt'), day: 'Friday', startTime: '11:00', endTime: '12:00', subjectName: 'Database Management Systems', room: 'AB-204', classType: 'Lecture' },
      { id: uid('tt'), day: 'Friday', startTime: '14:00', endTime: '15:30', subjectName: 'Software Engineering Seminar', room: 'Sem-1', classType: 'Seminar' },

      { id: uid('tt'), day: 'Saturday', startTime: '10:00', endTime: '11:30', subjectName: 'Competitive Coding & Algorithms', room: 'LH-1', classType: 'Workshop' }
    ];

    // Ensure today's schedule feels alive regardless of weekday or evening test hour
    const hasToday = timetable.some((t) => t.day === today);
    if (!hasToday) {
      timetable.push(
        { id: uid('tt'), day: today, startTime: '10:00', endTime: '11:30', subjectName: 'Operating Systems Doubt Clinic', room: 'LH-1', classType: 'Tutorial' },
        { id: uid('tt'), day: today, startTime: '14:00', endTime: '15:30', subjectName: 'DBMS Revision Lab', room: 'Lab-2', classType: 'Lab' }
      );
    }
    if (nowMins >= 16 * 60 + 30 && nowMins <= 21 * 60) {
      const liveStart = minutesToHHMM(Math.max(16 * 60 + 35, nowMins - 15));
      const liveEnd = minutesToHHMM(Math.min(22 * 60, nowMins + 35));
      const nextStart = minutesToHHMM(Math.min(22 * 60 + 10, nowMins + 45));
      const nextEnd = minutesToHHMM(Math.min(23 * 60, nowMins + 90));
      timetable.push(
        { id: uid('tt'), day: today, startTime: liveStart, endTime: liveEnd, subjectName: 'Operating Systems Evening Lab', room: 'Lab-4', classType: 'Lab' },
        { id: uid('tt'), day: today, startTime: nextStart, endTime: nextEnd, subjectName: 'DBMS Extra Tutorial', room: 'AB-204', classType: 'Tutorial' }
      );
    }

    state.data = {
      attendance: [
        { id: uid('att'), subjectName: 'Operating Systems', subjectCode: 'CS301', totalClasses: 32, attendedClasses: 22 },
        { id: uid('att'), subjectName: 'Database Management Systems', subjectCode: 'CS302', totalClasses: 38, attendedClasses: 27 },
        { id: uid('att'), subjectName: 'Computer Networks', subjectCode: 'CS303', totalClasses: 34, attendedClasses: 28 },
        { id: uid('att'), subjectName: 'Software Engineering', subjectCode: 'CS304', totalClasses: 40, attendedClasses: 30 },
        { id: uid('att'), subjectName: 'Discrete Mathematics', subjectCode: 'MA201', totalClasses: 33, attendedClasses: 29 }
      ],
      timetable,
      syllabus: [
        {
          id: uid('syl'),
          subjectName: 'Operating Systems',
          unitTitle: 'Unit 3: Deadlocks & Memory Management',
          topics: ["Banker's Algorithm", 'Resource Allocation Graph', 'Paging & Page Tables', 'Virtual Memory & Demand Paging'],
          excludedTopics: ['Segmented Paging Hardware (Omitted)', 'Thrashing Case Study (Deleted)']
        },
        {
          id: uid('syl'),
          subjectName: 'Database Management Systems',
          unitTitle: 'Unit 4: Transactions & Concurrency',
          topics: ['ACID Properties', 'Conflict Serializability', 'Two-Phase Locking (2PL)', 'B+ Tree Indexing'],
          excludedTopics: ['Timestamp Ordering Proofs (Not in Exam)']
        },
        {
          id: uid('syl'),
          subjectName: 'Computer Networks',
          unitTitle: 'Unit 2: Network Layer & Routing',
          topics: ['IPv4 Subnetting & CIDR', 'Dijkstra Link-State Routing', 'OSPF & BGP Basics'],
          excludedTopics: ['IPv6 Transition Tunneling (Omitted)']
        }
      ],
      exams: [
        { id: uid('ex'), examDate: addDaysISO(3), examTime: '09:30 AM - 12:30 PM', subjectName: 'Operating Systems', examType: 'Mid-Term' },
        { id: uid('ex'), examDate: addDaysISO(6), examTime: '09:30 AM - 12:30 PM', subjectName: 'Database Management Systems', examType: 'Mid-Term' },
        { id: uid('ex'), examDate: addDaysISO(9), examTime: '02:00 PM - 03:30 PM', subjectName: 'Computer Networks', examType: 'Quiz' },
        { id: uid('ex'), examDate: addDaysISO(14), examTime: '09:30 AM - 12:30 PM', subjectName: 'Discrete Mathematics', examType: 'End-Term' }
      ],
      todos: [
        {
          id: uid('todo'),
          title: "Solve 4 Banker's Algorithm safety sequence numericals",
          timeSlot: '07:30 PM - 08:20 PM',
          priority: 'High - Exam Soon',
          subjectName: 'Operating Systems',
          notes: 'Skipped excluded Segmented Paging Hardware topic',
          completed: false,
          createdAt: new Date().toISOString()
        },
        {
          id: uid('todo'),
          title: 'Review Conflict Serializability & 2PL precedence graphs',
          timeSlot: '08:35 PM - 09:25 PM',
          priority: 'Medium - Low Attendance',
          subjectName: 'Database Management Systems',
          notes: 'Catch up on missed Tuesday lecture notes',
          completed: false,
          createdAt: new Date().toISOString()
        },
        {
          id: uid('todo'),
          title: 'Practice 5 IPv4 CIDR subnetting masks',
          timeSlot: '09:40 PM - 10:20 PM',
          priority: 'Revision',
          subjectName: 'Computer Networks',
          notes: 'Unit 2 active recall flashcards',
          completed: true,
          createdAt: new Date().toISOString()
        }
      ],
      aiSummaryNote: 'Demo dataset loaded: Operating Systems & DBMS are below 75% attendance with Mid-Terms approaching soon.'
    };

    state.selectedDay = today;
    saveData();
    renderAll();
    if (fromModal) closeSettings();
    showToast('Demo Sample Data loaded across all 4 tabs!', 'success');
  }

  function resetClearArmed() {
    state.clearArmed = false;
    if (state.clearTimer) {
      clearTimeout(state.clearTimer);
      state.clearTimer = null;
    }
    const btn = document.getElementById('btn-clear-all-data');
    if (btn) {
      btn.textContent = 'Clear All Data';
      btn.className = 'px-3.5 py-2 rounded-xl text-xs font-semibold bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 transition';
    }
  }

  function clearAllData() {
    const btn = document.getElementById('btn-clear-all-data');
    if (!state.clearArmed) {
      state.clearArmed = true;
      if (btn) {
        btn.textContent = 'Click Again to Confirm Wipe';
        btn.className = 'px-3.5 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white border border-rose-400 transition';
      }
      state.clearTimer = setTimeout(resetClearArmed, 4500);
      return;
    }

    resetClearArmed();
    state.data = {
      attendance: [],
      timetable: [],
      syllabus: [],
      exams: [],
      todos: [],
      aiSummaryNote: ''
    };
    saveData();
    renderAll();
    closeSettings();
    showToast('All local academic data cleared.', 'info');
  }

  // ---------------------------------------------------------------------------
  // Master Render & Event Wiring
  // ---------------------------------------------------------------------------

  function renderAll() {
    updateClock();
    updateStatusIndicators();
    renderKPIs();
    renderUploadTab();
    renderAttendanceTab();
    renderTimetableTab();
    renderStudyTab();
  }

  function bindEvents() {
    // Primary Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Data Editor Sub-tabs
    document.querySelectorAll('.subtab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeDataSubtab = btn.dataset.subtab;
        renderUploadTab();
      });
    });

    // Attendance Filter Pills
    document.querySelectorAll('.att-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.attendanceFilter = btn.dataset.attFilter;
        renderAttendanceTab();
      });
    });

    // Todo Filter Pills
    document.querySelectorAll('.todo-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.todoFilter = btn.dataset.todoFilter;
        renderTodoList();
      });
    });

    // Dropzones + File Inputs
    ['attendance', 'timetable', 'syllabus', 'exams'].forEach((docType) => {
      const input = document.getElementById(`file-${docType}`);
      const zone = document.querySelector(`[data-dropzone="${docType}"]`);

      if (input) {
        input.addEventListener('change', (e) => {
          const file = e.target.files && e.target.files[0];
          if (file) handleDocumentUpload(docType, file);
          input.value = '';
        });
      }

      if (zone) {
        zone.addEventListener('dragover', (e) => {
          e.preventDefault();
          zone.classList.add('dropzone-active');
        });
        zone.addEventListener('dragleave', () => {
          zone.classList.remove('dropzone-active');
        });
        zone.addEventListener('drop', (e) => {
          e.preventDefault();
          zone.classList.remove('dropzone-active');
          const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
          if (file) handleDocumentUpload(docType, file);
        });
      }
    });

    // Study Window Live Recalc
    ['input-sleep-time', 'input-buffer-mins'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', renderStudyTab);
    });

    // Custom To-Do Form
    const todoForm = document.getElementById('form-add-todo');
    if (todoForm) {
      todoForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const title = document.getElementById('todo-title').value.trim();
        if (!title) return;

        state.data.todos.unshift({
          id: uid('todo'),
          title,
          timeSlot: document.getElementById('todo-timeslot').value.trim(),
          subjectName: document.getElementById('todo-subject').value.trim(),
          priority: document.getElementById('todo-priority').value,
          notes: document.getElementById('todo-notes').value.trim(),
          completed: false,
          createdAt: new Date().toISOString()
        });

        todoForm.reset();
        saveData(['todos']);
        renderKPIs();
        renderTodoList();
        showToast('Task added to your study checklist.', 'success');
      });
    }

    // Editor Modal Save
    const editorForm = document.getElementById('editor-modal-form');
    if (editorForm) {
      editorForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!state.editing) return;

        const { type, id } = state.editing;
        const fd = new FormData(editorForm);
        let record;

        if (type === 'attendance') {
          const total = Math.max(0, parseInt(fd.get('totalClasses'), 10) || 0);
          const attended = Math.min(total, Math.max(0, parseInt(fd.get('attendedClasses'), 10) || 0));
          record = {
            id: id || uid('att'),
            subjectName: String(fd.get('subjectName') || '').trim(),
            subjectCode: String(fd.get('subjectCode') || '').trim(),
            attendedClasses: attended,
            totalClasses: total
          };
        } else if (type === 'timetable') {
          record = {
            id: id || uid('tt'),
            day: String(fd.get('day') || 'Monday'),
            startTime: String(fd.get('startTime') || '09:00'),
            endTime: String(fd.get('endTime') || '10:00'),
            subjectName: String(fd.get('subjectName') || '').trim(),
            room: String(fd.get('room') || '').trim(),
            classType: String(fd.get('classType') || 'Lecture').trim()
          };
        } else if (type === 'syllabus') {
          const splitCsv = (s) =>
            String(s || '')
              .split(',')
              .map((x) => x.trim())
              .filter(Boolean);
          record = {
            id: id || uid('syl'),
            subjectName: String(fd.get('subjectName') || '').trim(),
            unitTitle: String(fd.get('unitTitle') || '').trim(),
            topics: splitCsv(fd.get('topics')),
            excludedTopics: splitCsv(fd.get('excludedTopics'))
          };
        } else if (type === 'exams') {
          record = {
            id: id || uid('ex'),
            examDate: String(fd.get('examDate') || '').trim(),
            examTime: String(fd.get('examTime') || '').trim(),
            subjectName: String(fd.get('subjectName') || '').trim(),
            examType: String(fd.get('examType') || 'End-Term').trim()
          };
        }

        if (id) {
          const idx = state.data[type].findIndex((r) => r.id === id);
          if (idx !== -1) state.data[type][idx] = record;
        } else {
          state.data[type].push(record);
        }

        saveData([type]);
        closeEditor();
        renderAll();
        showToast('Saved changes.', 'success');
      });
    }

    // Close modals on Escape or backdrop click
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSettings();
        closeEditor();
      }
    });
  }

  function init() {
    loadFromStorage();
    bindEvents();
    switchTab('upload');
    renderAll();

    // Update live clock & ongoing/next class highlights every 30 seconds
    setInterval(() => {
      updateClock();
      if (state.activeTab === 'timetable') {
        renderTimetableTab();
      }
    }, 30000);
  }

  global.App = {
    openSettings,
    closeSettings,
    saveSettingsFromModal,
    toggleKeyVisibility,
    testAndPullSupabase,
    pushAllToSupabase,
    loadDemoData,
    clearAllData,
    switchTab,
    openEditor,
    closeEditor,
    applyDutyLeaveInModal,
    deleteRecord,
    markAttendance,
    selectDay,
    generateStudyPlan,
    generateOfflineFallbackPlan,
    toggleTodo,
    deleteTodo,
    clearCompletedTodos
  };

  document.addEventListener('DOMContentLoaded', init);
})(window);
