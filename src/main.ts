import { invoke } from "@tauri-apps/api/core";
import { join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import {
  readDir,
  stat,
  type DirEntry,
} from "@tauri-apps/plugin-fs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { qs, qsa } from "./lib/dom";
import { formatSettingsSummary, jobStateLabel } from "./lib/format";
import type { FileItem, PrintJobState, PrinterInfo, PrintSettings } from "./lib/types";
import { clamp, formatError, formatSize, isSupportedFile } from "./lib/utils";
type JobState =
  | "idle"
  | "pending"
  | "processing"
  | "completed"
  | "stopped"
  | "canceled"
  | "aborted"
  | "not_found"
  | "unknown";

let jobPollTimer: number | null = null;

const isWindows = () => /windows/i.test(navigator.userAgent);

const preferredPrinterKey = "printstacker.preferredPrinter";
const getPreferredPrinter = () => window.localStorage.getItem(preferredPrinterKey) ?? "";
const setPreferredPrinter = (printer: string) =>
  window.localStorage.setItem(preferredPrinterKey, printer);

const normalizeJobState = (value: string): JobState => {
  switch (value) {
    case "pending":
    case "processing":
    case "completed":
    case "stopped":
    case "canceled":
    case "aborted":
    case "not_found":
      return value;
    default:
      return "unknown";
  }
};

const stopJobPolling = () => {
  if (jobPollTimer !== null) {
    window.clearInterval(jobPollTimer);
    jobPollTimer = null;
  }
};

const startJobPolling = (jobName: string) => {
  stopJobPolling();
  state.job = { name: jobName, state: "pending" };
  jobPollTimer = window.setInterval(async () => {
    if (!state.job.name) {
      stopJobPolling();
      return;
    }
    try {
      const result = await invoke<PrintJobState>("get_print_job_state", {
        jobName: state.job.name,
      });
      const nextState = normalizeJobState(result.state || "unknown");
      state.job.state = nextState;
      renderFiles();
      if (nextState === "completed" || nextState === "not_found") {
        stopJobPolling();
      }
    } catch (error) {
      console.error("读取打印进度失败:", error);
      state.job.state = "unknown";
      renderFiles();
      stopJobPolling();
    }
  }, 900);
};

const state = {
  files: new Map<string, FileItem>(),
  status: "idle" as "idle" | "ready" | "printing" | "paused" | "completed",
  selectedId: "",
  scope: "global" as "global" | "file",
  overrides: new Map<string, PrintSettings>(),
  globalSettings: null as PrintSettings | null,
  job: {
    name: "",
    state: "idle" as JobState,
  },
  progress: {
    total: 0,
    done: 0,
    currentId: "",
  },
};

const rowCache = new Map<string, HTMLLIElement>();


const collectPrintableFromDirs = async (paths: string[]) => {
  const all: string[] = [];

  const walk = async (dir: string) => {
    let entries: DirEntry[] = [];
    try {
      entries = await readDir(dir);
    } catch (error) {
      console.error("读取目录失败:", dir, error);
      return;
    }
    for (const entry of entries) {
      const entryPath = await join(dir, entry.name);
      if (entry.isDirectory) {
        await walk(entryPath);
        continue;
      }
      if (entry.isFile && isSupportedFile(entryPath)) {
        all.push(entryPath);
      }
    }
  };

  for (const dir of paths) {
    await walk(dir);
  }

  return all;
};

const addPaths = (paths: string[]) => {
  let added = 0;
  const needsStat: string[] = [];
  for (const path of paths) {
    if (!isSupportedFile(path) || state.files.has(path)) continue;
    const name = path.split(/[\\/]/).pop() ?? path;
    state.files.set(path, { id: path, name, path, status: "pending" });
    needsStat.push(path);
    added += 1;
  }
  if (added > 0) {
    syncStatusAfterFilesChange();
    renderFiles();
    hydrateFileInfo(needsStat);
  }
};

const renderFiles = () => {
  const listEl = qs<HTMLUListElement>(".filelist .list");
  const filelistEl = qs<HTMLElement>(".filelist");
  const countEl = qs<HTMLElement>(".queue-count");
  const metaEl = qs<HTMLElement>(".queue-meta");
  const startButton = qs<HTMLButtonElement>("#start-print");
  const clearButton = qs<HTMLButtonElement>("#clear-files");
  const pauseButton = qs<HTMLButtonElement>("#pause-print");
  const cancelButton = qs<HTMLButtonElement>("#cancel-print");
  const progressMeta = qs<HTMLElement>(".progress-meta");
  const progressBar = qs<HTMLSpanElement>(".progress-bar span");
  const settingsPanel = qs<HTMLElement>(".settings-panel");
  const pickFiles = qs<HTMLButtonElement>("#pick-files");
  const pickFolder = qs<HTMLButtonElement>("#pick-folder");
  const printerSelect = qs<HTMLSelectElement>("#printer");
  const scopeNote = qs<HTMLElement>("#scope-note");
  const fileScopeRadio = qs<HTMLInputElement>("input[name='scope'][value='file']");
  const clearOverrideButton = qs<HTMLButtonElement>("#clear-file-override");

  if (!listEl || !filelistEl) return;

  syncFileRows(listEl);

  const count = state.files.size;
  filelistEl.dataset.empty = count === 0 ? "true" : "false";
  if (countEl) countEl.textContent = `已选择 ${count} 个文件`;
  if (metaEl) {
    metaEl.textContent = queueMetaText(count);
  }
  if (startButton) {
    startButton.disabled =
      count === 0 ||
      state.status === "printing" ||
      state.status === "paused" ||
      !printerSelect?.value;
  }
  if (clearButton) clearButton.disabled = count === 0 || state.status === "printing";
  if (pauseButton) {
    pauseButton.disabled = state.status !== "printing" && state.status !== "paused";
    pauseButton.textContent = state.status === "paused" ? "继续" : "暂停";
  }
  if (cancelButton) {
    cancelButton.disabled = state.status !== "printing" && state.status !== "paused";
  }
  if (progressMeta) {
    progressMeta.textContent = `队列进度 ${state.progress.done}/${state.progress.total}`;
  }
  if (progressBar) {
    const percent =
      state.progress.total === 0
        ? 0
        : Math.round((state.progress.done / state.progress.total) * 100);
    progressBar.style.width = `${percent}%`;
  }
  if (settingsPanel) {
    const locked = state.status === "printing" || state.status === "paused";
    settingsPanel.classList.toggle("is-locked", locked);
    qsa<HTMLInputElement | HTMLSelectElement>(
      ".settings-panel input, .settings-panel select"
    ).forEach((input) => {
      input.disabled = locked;
    });
  }
  if (pickFiles) pickFiles.disabled = state.status === "printing";
  if (pickFolder) pickFolder.disabled = state.status === "printing";

  if (scopeNote) {
    scopeNote.textContent = state.selectedId
      ? `当前文件：${state.files.get(state.selectedId)?.name ?? "未知文件"}`
      : "当前文件：未选择";
  }
  if (fileScopeRadio) {
    fileScopeRadio.disabled = !state.selectedId || state.status === "printing";
  }
  if (clearOverrideButton) {
    clearOverrideButton.hidden = !state.selectedId || !state.overrides.has(state.selectedId);
  }

  syncScopeForm();
};

const syncFileRows = (listEl: HTMLUListElement) => {
  const fragment = document.createDocumentFragment();
  const seen = new Set<string>();

  for (const item of state.files.values()) {
    seen.add(item.path);
    let row = rowCache.get(item.path);
    if (!row) {
      row = createFileRow(item);
      rowCache.set(item.path, row);
      fragment.appendChild(row);
    } else {
      updateFileRow(row, item);
    }
  }

  if (fragment.childNodes.length > 0) {
    listEl.appendChild(fragment);
  }

  for (const [path, row] of rowCache.entries()) {
    if (!seen.has(path)) {
      row.remove();
      rowCache.delete(path);
    }
  }
};

const createFileRow = (item: FileItem) => {
  const row = document.createElement("li");
  row.className = "file-row";
  row.dataset.path = item.path;

  const name = document.createElement("div");
  name.className = "file-name";
  name.textContent = item.name;

  const size = document.createElement("div");
  size.className = "file-size";
  size.textContent = formatSize(item.size);

  const params = document.createElement("div");
  params.className = "file-params";
  const summary = document.createElement("span");
  summary.className = "file-summary";
  summary.textContent = formatSettingsSummary(getEffectiveSettings(item));
  params.append(summary);

  const status = document.createElement("div");
  status.className = "file-status";
  status.textContent = statusText(item.status, item.error);
  status.title = item.error ?? "";

  const remove = document.createElement("button");
  remove.className = "ghost";
  remove.type = "button";
  remove.dataset.action = "remove";
  remove.dataset.path = item.path;
  remove.textContent = "移除";

  row.append(name, size, params, status, remove);
  updateFileRow(row, item);
  return row;
};

const updateFileRow = (row: HTMLLIElement, item: FileItem) => {
  row.dataset.status = item.status;
  row.classList.toggle("is-active", state.selectedId === item.id);
  const size = row.querySelector<HTMLElement>(".file-size");
  if (size) size.textContent = formatSize(item.size);
  const params = row.querySelector<HTMLElement>(".file-params");
  if (params) {
    const summary = params.querySelector<HTMLElement>(".file-summary");
    if (summary) summary.textContent = formatSettingsSummary(getEffectiveSettings(item));
  }
  const status = row.querySelector<HTMLElement>(".file-status");
  if (status) {
    status.textContent = statusText(item.status, item.error);
    status.title = item.error ?? "";
  }
  const remove = row.querySelector<HTMLButtonElement>("button[data-action='remove']");
  if (remove) {
    remove.disabled = state.status === "printing" || state.status === "paused";
  }
};

const setupDropzone = () => {
  const dropzone = qs<HTMLElement>("#dropzone");
  if (!dropzone) return;

  const setActive = (active: boolean) => {
    dropzone.classList.toggle("is-dragover", active);
  };

  ["dragenter", "dragover"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      setActive(true);
    });
  });

  ["dragleave", "drop"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      setActive(false);
    });
  });
};

const setupCopiesStepper = () => {
  const input = qs<HTMLInputElement>("#copies");
  if (!input) return;

  const updateValue = (delta: number) => {
    const current = Number.parseInt(input.value || "1", 10);
    const next = clamp(Number.isNaN(current) ? 1 : current + delta, 1, 99);
    input.value = String(next);
  };

  qsa<HTMLButtonElement>("[data-step]").forEach((button) => {
    button.addEventListener("click", () => {
      const delta = button.dataset.step === "inc" ? 1 : -1;
      updateValue(delta);
    });
  });
};

const setupRangeInput = () => {
  const rangeInput = qs<HTMLInputElement>("#range-input");
  if (!rangeInput) return;

  const sync = () => {
    const mode = qs<HTMLInputElement>("input[name='range']:checked")?.value;
    rangeInput.disabled = mode !== "custom";
  };

  qsa<HTMLInputElement>("input[name='range']").forEach((radio) => {
    radio.addEventListener("change", sync);
  });

  sync();
};

const setupGlobalSettingsListeners = () => {
  qsa<HTMLInputElement | HTMLSelectElement>(
    ".settings-panel input, .settings-panel select"
  )
    .filter((input) => !(input instanceof HTMLInputElement && input.name === "scope"))
    .forEach((input) => {
      input.addEventListener("change", () => {
        if (state.scope === "file") {
          persistCurrentScope();
        } else {
          state.globalSettings = getFormSettings();
        }
        renderFiles();
      });
    });
};

const setupFileActions = () => {
  const pickFiles = qs<HTMLButtonElement>("#pick-files");
  const pickFolder = qs<HTMLButtonElement>("#pick-folder");
  const listEl = qs<HTMLUListElement>(".filelist .list");
  const clearButton = qs<HTMLButtonElement>("#clear-files");

  pickFiles?.addEventListener("click", async () => {
    const result = await open({
      multiple: true,
      filters: [
        {
          name: "可打印文件",
          extensions: ["pdf", "jpg", "jpeg", "png"],
        },
      ],
    });
    if (!result) return;
    const paths = Array.isArray(result) ? result : [result];
    addPaths(paths);
  });

  pickFolder?.addEventListener("click", async () => {
    const result = await open({
      multiple: true,
      directory: true,
      recursive: true,
    });
    if (!result) return;
    const dirs = Array.isArray(result) ? result : [result];
    const paths = await collectPrintableFromDirs(dirs);
    addPaths(paths);
  });

  listEl?.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const action = target?.getAttribute("data-action");
    if (action !== "remove") return;
    const path = target?.getAttribute("data-path");
    if (!path) return;
    state.files.delete(path);
    state.overrides.delete(path);
    if (state.selectedId === path) {
      state.selectedId = "";
      syncScopeForm();
    }
    syncStatusAfterFilesChange();
    renderFiles();
  });

  listEl?.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (target?.getAttribute("data-action") === "remove") return;
    const row = target?.closest<HTMLLIElement>(".file-row");
    if (!row) return;
    const path = row.dataset.path;
    if (!path || !state.files.has(path)) return;
    state.selectedId = path;
    syncScopeForm();
    renderFiles();
  });

  clearButton?.addEventListener("click", () => {
    state.files.clear();
    state.overrides.clear();
    state.selectedId = "";
    if (state.scope === "file") {
      state.scope = "global";
    }
    syncScopeForm();
    syncStatusAfterFilesChange();
    renderFiles();
  });
};

const setupFileDropListener = async () => {
  const dropzone = qs<HTMLElement>("#dropzone");
  await getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "drop") {
      addPaths(event.payload.paths);
    }
    if (dropzone) {
      const active = event.payload.type === "enter" || event.payload.type === "over";
      dropzone.classList.toggle("is-dragover", active);
    }
  });
};

window.addEventListener("DOMContentLoaded", () => {
  setupDropzone();
  setupCopiesStepper();
  setupRangeInput();
  setupGlobalSettingsListeners();
  setupFileActions();
  setupFileDropListener();
  setupPrinterActions();
  setupScopeControls();
  loadPrinters();
  setupQueueControls();
  state.globalSettings = getFormSettings();
  renderFiles();
});

const statusText = (status: FileItem["status"], error?: string) => {
  switch (status) {
    case "printing":
      return "打印中";
    case "success":
      return "已完成";
    case "failed":
      return error ? `失败：${error}` : "失败";
    default:
      return "待打印";
  }
};


const queueMetaText = (count: number) => {
  if (state.status === "printing") {
    const current = state.files.get(state.progress.currentId)?.name;
    const jobState =
      state.job.name && state.job.state !== "idle"
        ? `系统：${jobStateLabel(state.job.state)}`
        : "";
    const suffix = [jobState, `队列 ${state.progress.done}/${state.progress.total}`]
      .filter(Boolean)
      .join(" · ");
    return current ? `正在打印：${current}（${suffix}）` : `正在打印中（${suffix}）`;
  }
  if (state.status === "paused") return "已暂停，等待继续";
  if (state.status === "completed") {
    return `队列完成：${state.progress.done}/${state.progress.total}`;
  }
  return count === 0 ? "准备就绪，等待开始" : "已准备，可开始打印";
};

const syncStatusAfterFilesChange = () => {
  if (state.files.size === 0) {
    state.status = "idle";
    state.progress = { total: 0, done: 0, currentId: "" };
    return;
  }
  if (state.status === "idle" || state.status === "completed") {
    state.status = "ready";
  }
};

let queue: FileItem[] = [];
let currentIndex = 0;
let isProcessing = false;
let cancelRequested = false;

const setupQueueControls = () => {
  const startButton = qs<HTMLButtonElement>("#start-print");
  const pauseButton = qs<HTMLButtonElement>("#pause-print");
  const cancelButton = qs<HTMLButtonElement>("#cancel-print");

  startButton?.addEventListener("click", () => {
    if (state.files.size === 0) return;
    queue = Array.from(state.files.values()).map((item) => ({
      ...item,
      status: "pending",
    }));
    currentIndex = 0;
    cancelRequested = false;
    state.progress.total = queue.reduce((sum, item) => {
      const copies = getEffectiveSettings(item).copies;
      return sum + (Number.isFinite(copies) ? Math.max(1, copies) : 1);
    }, 0);
    state.progress.done = 0;
    state.progress.currentId = "";
    for (const item of queue) {
      const stored = state.files.get(item.id);
      if (stored) {
        stored.status = "pending";
        stored.error = undefined;
      }
    }
    state.status = "printing";
    renderFiles();
    void processQueue();
  });

  pauseButton?.addEventListener("click", () => {
    if (state.status === "printing") {
      state.status = "paused";
      renderFiles();
      return;
    }
    if (state.status === "paused") {
      state.status = "printing";
      renderFiles();
      void processQueue();
    }
  });

  cancelButton?.addEventListener("click", () => {
    cancelRequested = true;
    if (state.status === "printing" || state.status === "paused") {
      state.status = state.files.size > 0 ? "ready" : "idle";
    }
    state.progress.currentId = "";
    state.job = { name: "", state: "idle" };
    stopJobPolling();
    for (const item of state.files.values()) {
      if (item.status === "printing") continue;
      item.status = "pending";
    }
    renderFiles();
  });
};

const processQueue = async () => {
  if (isProcessing || state.status !== "printing") return;
  isProcessing = true;
  try {
    while (state.status === "printing" && currentIndex < queue.length) {
      const current = queue[currentIndex];
      const stored = state.files.get(current.id);
      if (stored) stored.status = "printing";
      state.progress.currentId = current.id;
      renderFiles();

      const printer = qs<HTMLSelectElement>("#printer")?.value ?? "";
      const settings = getEffectiveSettings(current);
      let printPath = current.path;
      const jobName = isWindows()
        ? current.name
        : `pdf-printer-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 8)}`;
      startJobPolling(jobName);
      try {
        await invoke("print_pdf", {
          path: printPath,
          printer,
          jobName,
          settings,
        });
        if (stored) {
          stored.status = "success";
          stored.error = undefined;
        }
        state.job.state = "completed";
      } catch (error) {
        console.error("打印失败:", error);
        if (stored) {
          stored.status = "failed";
          stored.error = formatError(error);
        }
        state.job.state = "aborted";
      } finally {
        // No additional cleanup required.
      }
      stopJobPolling();
      state.job = { name: "", state: "idle" };

      state.progress.done += Math.max(1, settings.copies);
      currentIndex += 1;

      if (cancelRequested || state.status !== "printing") {
        state.progress.currentId = "";
        break;
      }
    }

    if (state.status === "printing" && currentIndex >= queue.length) {
      state.status = "completed";
      state.progress.currentId = "";
    }
  } finally {
    isProcessing = false;
    renderFiles();
  }
};

const hydrateFileInfo = async (paths: string[]) => {
  await Promise.all(
    paths.map(async (path) => {
      try {
        const info = await stat(path);
        const item = state.files.get(path);
        if (item) item.size = info.size;
      } catch (error) {
        console.error("读取文件信息失败:", path, error);
      }
    })
  );
  renderFiles();
};

const getFormSettings = (): PrintSettings => {
  const copies = Number(qs<HTMLInputElement>("#copies")?.value ?? 1);
  const duplex =
    (qs<HTMLInputElement>("input[name='duplex']:checked")?.value as
      | "single"
      | "double") ?? "single";
  const paper = qs<HTMLSelectElement>("#paper")?.value ?? "";
  const color =
    (qs<HTMLInputElement>("input[name='color']:checked")?.value as
      | "color"
      | "bw") ?? "color";
  const rangeMode =
    (qs<HTMLInputElement>("input[name='range']:checked")?.value as
      | "all"
      | "custom") ?? "all";
  const scale =
    (qs<HTMLInputElement>("input[name='scale']:checked")?.value as
      | "fit"
      | "actual"
      | "shrink") ?? "fit";
  const range = qs<HTMLInputElement>("#range-input")?.value ?? "";

  return {
    copies: Number.isNaN(copies) ? 1 : Math.max(1, copies),
    duplex,
    paper,
    color,
    scale,
    rangeMode,
    range,
  };
};

const syncScopeForm = () => {
  const fileScopeRadio = qs<HTMLInputElement>("input[name='scope'][value='file']");
  if (state.scope === "file" && !state.selectedId) {
    state.scope = "global";
    if (fileScopeRadio) fileScopeRadio.checked = false;
  }

  const source =
    state.scope === "file" && state.selectedId
      ? state.overrides.get(state.selectedId) ?? getGlobalSettings()
      : getGlobalSettings();

  applySettingsForm(source);

  const rangeInput = qs<HTMLInputElement>("#range-input");
  const mode = qs<HTMLInputElement>("input[name='range']:checked")?.value;
  if (rangeInput) rangeInput.disabled = mode !== "custom";
};

const setupScopeControls = () => {
  qsa<HTMLInputElement>("input[name='scope']").forEach((radio) => {
    radio.addEventListener("change", () => {
      const value = radio.value as "global" | "file";
      if (value === "file" && !state.selectedId) {
        radio.checked = false;
        state.scope = "global";
      } else {
        state.scope = value;
        if (state.scope === "file" && state.selectedId) {
          if (!state.overrides.has(state.selectedId)) {
            applySettingsForm(getGlobalSettings());
          } else {
            applySettingsForm(
              state.overrides.get(state.selectedId) ?? getGlobalSettings()
            );
          }
        } else if (state.scope === "global") {
          applySettingsForm(getGlobalSettings());
        }
      }
      syncScopeForm();
      renderFiles();
    });
  });

  const clearOverrideButton = qs<HTMLButtonElement>("#clear-file-override");
  clearOverrideButton?.addEventListener("click", () => {
    if (!state.selectedId) return;
    state.overrides.delete(state.selectedId);
    if (state.scope === "file") {
      applySettingsForm(getGlobalSettings());
    }
    renderFiles();
  });
};

const persistCurrentScope = () => {
  if (state.scope !== "file" || !state.selectedId) return;
  state.overrides.set(state.selectedId, getFormSettings());
};

const applySettingsForm = (settings: PrintSettings) => {
  const copies = qs<HTMLInputElement>("#copies");
  if (copies) copies.value = String(settings.copies);

  qsa<HTMLInputElement>("input[name='duplex']").forEach((radio) => {
    radio.checked = radio.value === settings.duplex;
  });

  const paper = qs<HTMLSelectElement>("#paper");
  if (paper) paper.value = settings.paper || "A4";

  qsa<HTMLInputElement>("input[name='color']").forEach((radio) => {
    radio.checked = radio.value === settings.color;
  });

  qsa<HTMLInputElement>("input[name='scale']").forEach((radio) => {
    radio.checked = radio.value === settings.scale;
  });

  qsa<HTMLInputElement>("input[name='range']").forEach((radio) => {
    radio.checked = radio.value === settings.rangeMode;
  });

  const range = qs<HTMLInputElement>("#range-input");
  if (range) range.value = settings.range ?? "";
};

const getGlobalSettings = (): PrintSettings =>
  state.globalSettings ?? getFormSettings();

const getEffectiveSettings = (item: FileItem): PrintSettings =>
  state.overrides.get(item.id) ?? getGlobalSettings();

const loadPrinters = async () => {
  const select = qs<HTMLSelectElement>("#printer");
  if (!select) return;

  try {
    const printers = await invoke<PrinterInfo[]>("list_printers");
    select.innerHTML = "";
    if (!printers || printers.length === 0) {
      const option = document.createElement("option");
      option.textContent = "未检测到可用打印机";
      option.value = "";
      select.appendChild(option);
      renderFiles();
      return;
    }

    const preferred = getPreferredPrinter();
    const sorted = [...printers].sort((a, b) => {
      if (a.isDefault) return -1;
      if (b.isDefault) return 1;
      return a.name.localeCompare(b.name);
    });

    const preferredExists = preferred && sorted.some((p) => p.name === preferred);
    const selection =
      (preferredExists ? preferred : "") ||
      (sorted.find((p) => p.isDefault)?.name ?? "") ||
      (sorted[0]?.name ?? "");

    for (const printer of sorted) {
      const option = document.createElement("option");
      const tags: string[] = [];
      if (printer.isDefault) tags.push("系统默认");
      if (preferred && printer.name === preferred) tags.push("本应用默认");
      option.textContent = printer.name + (tags.length ? `（${tags.join("，")}）` : "");
      option.value = printer.name;
      if (printer.name === selection) option.selected = true;
      select.appendChild(option);
    }
  } catch (error) {
    console.error("读取打印机失败:", error);
    select.innerHTML = "";
    const option = document.createElement("option");
    option.textContent =
      error instanceof Error ? error.message : "无法读取打印机";
    option.value = "";
    select.appendChild(option);
  } finally {
    select.onchange = () => renderFiles();
    renderFiles();
  }
};

const setupPrinterActions = () => {
  const refresh = qs<HTMLButtonElement>("#refresh-printers");
  const repair = qs<HTMLButtonElement>("#repair-cups");
  const setDefault = qs<HTMLButtonElement>("#set-default-printer");
  const select = qs<HTMLSelectElement>("#printer");
  refresh?.addEventListener("click", () => {
    loadPrinters();
  });

  repair?.addEventListener("click", async () => {
    try {
      await invoke("repair_print_system");
      await loadPrinters();
      window.alert("打印服务已启动（或已在运行）。");
    } catch (error) {
      console.warn("修复打印服务失败:", error);
      try {
        await openUrl("x-apple.systempreferences:com.apple.preference.printers");
      } catch (openError) {
        console.warn("打开打印机设置失败:", openError);
        window.alert(`${formatError(error)}\n\n也可以打开：系统设置 → 打印机与扫描仪`);
      }
    }
  });

  setDefault?.addEventListener("click", async () => {
    const printer = select?.value ?? "";
    if (!printer) {
      window.alert("请先选择一个打印机");
      return;
    }
    setPreferredPrinter(printer);
    await loadPrinters();
    window.alert(`已设为本应用默认打印机：${printer}`);
  });
};
