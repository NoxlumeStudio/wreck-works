/**
 * インチキ解体業者 / WRECK WORKS
 * PWA Lifecycle, Safe Auto-Update, Install Prompt & Save Data Backup Manager
 *
 * - Registers ./sw.js with relative scope "./" (safe for GitHub Pages subdirectories).
 * - Detects updates automatically without interrupting active gameplay; notifies
 *   and applies updates safely on the title screen or after returning from a stage.
 * - Provides harmonious in-app install UI (native prompt on Chromium/Android/Desktop,
 *   guided steps on iOS Safari and unsupported browsers; hidden when launched as PWA).
 * - Protects all save data (IndexedDB "wreck-works-progress" + game localStorage keys)
 *   and provides Export / Import backup inside Settings for cross-environment migration.
 */

const SAVE_DB_NAME = "wreck-works-progress";
const SAVE_STORE_NAME = "jobs";
const SAVE_LS_PREFIXES = ["wreck-works-", "inchiki_kaitai_"];
const SAVE_BACKUP_SCHEMA = "wreck-works-backup-v1";
const UPDATE_CHECK_COOLDOWN_MS = 60_000;

const ICON_INSTALL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><polyline points="7 10 12 15 17 10"/><path d="M5 20h14"/></svg>`;

function t(key, ...args) {
  return window.__gameI18n ? window.__gameI18n.t(key, ...args) : key;
}

function isStandalone() {
  return Boolean(window.__stageFullscreen?.isStandalone?.());
}

function isIOS() {
  return Boolean(window.__stageFullscreen?.isIOS?.());
}

function isSafeToPromptUpdate() {
  const titleScreen = document.getElementById("title-screen");
  const storyPlayer = document.getElementById("story-player");
  const anyDialogOpen = Boolean(document.querySelector("dialog[open]"));
  if (storyPlayer?.open || anyDialogOpen) return false;
  return Boolean(titleScreen && !titleScreen.hidden);
}

// ---------------------------------------------------------------------------
// Save Data Protection: Export & Import (IndexedDB + Game localStorage Keys)
// ---------------------------------------------------------------------------

function openSaveDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(SAVE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SAVE_STORE_NAME)) {
        db.createObjectStore(SAVE_STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readAllSaveRecords() {
  const db = await openSaveDb().catch(() => null);
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(SAVE_STORE_NAME, "readonly");
      const req = tx.objectStore(SAVE_STORE_NAME).getAll();
      req.onsuccess = () => {
        db.close();
        resolve(Array.isArray(req.result) ? req.result : []);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function writeAllSaveRecords(records) {
  const db = await openSaveDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SAVE_STORE_NAME, "readwrite");
    const store = tx.objectStore(SAVE_STORE_NAME);
    store.clear();
    for (const rec of records) {
      if (rec && typeof rec === "object" && typeof rec.id === "string") {
        store.put(rec);
      }
    }
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onabort = () => {
      db.close();
      reject(tx.error || new Error("IndexedDB transaction aborted"));
    };
  });
}

function collectGameLocalStorage() {
  const data = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (SAVE_LS_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        data[key] = localStorage.getItem(key);
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return data;
}

async function exportSaveBackup() {
  const idbJobs = await readAllSaveRecords();
  const localData = collectGameLocalStorage();
  const payload = {
    schema: SAVE_BACKUP_SCHEMA,
    appId: "wreck-works",
    exportedAt: new Date().toISOString(),
    localStorage: localData,
    indexedDB: {
      [SAVE_DB_NAME]: {
        [SAVE_STORE_NAME]: idbJobs,
      },
    },
  };
  const json = JSON.stringify(payload, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `wreck-works-save-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return payload;
}

async function importSaveBackupText(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || parsed.schema !== SAVE_BACKUP_SCHEMA) {
    throw new Error("Unsupported backup schema");
  }

  // Restore localStorage keys scoped strictly to this game
  if (parsed.localStorage && typeof parsed.localStorage === "object") {
    try {
      // Remove existing game keys first so imported state is clean
      const existing = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && SAVE_LS_PREFIXES.some((p) => key.startsWith(p))) {
          existing.push(key);
        }
      }
      for (const key of existing) localStorage.removeItem(key);

      for (const [key, val] of Object.entries(parsed.localStorage)) {
        if (
          typeof key === "string" &&
          typeof val === "string" &&
          SAVE_LS_PREFIXES.some((p) => key.startsWith(p))
        ) {
          localStorage.setItem(key, val);
        }
      }
    } catch {
      // ignore
    }
  }

  // Restore IndexedDB progress records
  const jobs = parsed.indexedDB?.[SAVE_DB_NAME]?.[SAVE_STORE_NAME];
  if (Array.isArray(jobs)) {
    await writeAllSaveRecords(jobs);
  }
}

// ---------------------------------------------------------------------------
// PWA State & Controller
// ---------------------------------------------------------------------------

class PWAManager {
  constructor() {
    this.deferredPrompt = null;
    this.registration = null;
    this.waitingWorker = null;
    this.updateDismissed = false;
    this.applyingUpdate = false;
    this.currentVersion = "";
    this.latestVersion = "";
    this.lastUpdateCheck = 0;
    this.isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;
    this.offlineReady = false;
    this.cacheProgress = null;
    this.listeners = new Set();
    this.toastTimer = 0;
    this.toastKey = "";
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    const state = this.getState();
    for (const fn of this.listeners) {
      try {
        fn(state);
      } catch {
        // ignore listener errors
      }
    }
    this.syncUI();
  }

  getState() {
    return {
      standalone: isStandalone(),
      ios: isIOS(),
      canDirectInstall: Boolean(this.deferredPrompt),
      hasWaitingUpdate: Boolean(this.waitingWorker),
      applyingUpdate: this.applyingUpdate,
      currentVersion: this.currentVersion,
      latestVersion: this.latestVersion,
      isOnline: this.isOnline,
      offlineReady: this.offlineReady,
      cacheProgress: this.cacheProgress,
    };
  }

  init() {
    this.bindInstallEvents();
    this.bindConnectivityEvents();
    this.bindTitleAndDialogUI();
    this.mountSettingsSection();
    this.registerServiceWorker();
    this.observeSafeTiming();

    window.__gameI18n?.onChange(() => this.syncUI());
    window.__stageFullscreen?.onChange(() => this.syncUI());
    this.syncUI();
  }

  bindInstallEvents() {
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      this.notify();
    });

    window.addEventListener("appinstalled", () => {
      this.deferredPrompt = null;
      this.notify();
    });
  }

  bindConnectivityEvents() {
    const updateOnline = () => {
      const wasOffline = !this.isOnline;
      this.isOnline = navigator.onLine;
      this.notify();
      if (!this.isOnline) {
        this.showToastKey("pwaOfflineMode", { persist: true });
      } else {
        this.hideToast();
        if (wasOffline) {
          this.checkForUpdates(true);
        }
      }
    };
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    if (!this.isOnline) {
      this.showToastKey("pwaOfflineMode", { persist: true });
    }
  }

  async promptInstall() {
    if (isStandalone()) return false;
    if (this.deferredPrompt) {
      try {
        await this.deferredPrompt.prompt();
        const choice = await this.deferredPrompt.userChoice;
        if (choice?.outcome === "accepted") {
          this.deferredPrompt = null;
          this.notify();
          return true;
        }
      } catch {
        // Fallback to manual install guide if prompt fails
        this.openInstallDialog();
      }
      return false;
    }
    this.openInstallDialog();
    return false;
  }

  openInstallDialog() {
    const dlg = document.getElementById("pwa-install-dialog");
    if (!dlg) return;
    this.renderInstallDialogContent();
    if (!dlg.open) {
      window.__gameAudio?.playSE?.("uiOpen");
      dlg.showModal();
    }
  }

  renderInstallDialogContent() {
    const dlg = document.getElementById("pwa-install-dialog");
    if (!dlg) return;
    const heading = dlg.querySelector("#pwa-install-heading");
    const desc = dlg.querySelector("#pwa-install-desc");
    const stepsEl = dlg.querySelector("#pwa-install-steps");
    const noteEl = dlg.querySelector("#pwa-install-note");
    const closeBtn = dlg.querySelector("#pwa-install-close");

    if (heading) heading.textContent = t("pwaInstallTitle");
    if (desc) desc.textContent = t("pwaInstallDirectDesc");

    const steps = isIOS() ? t("pwaInstallIosSteps") : t("pwaInstallGenericSteps");
    if (stepsEl && Array.isArray(steps)) {
      stepsEl.innerHTML = steps.map((s) => `<li>${s}</li>`).join("");
    }
    if (noteEl) {
      noteEl.hidden = !isIOS();
      noteEl.textContent = t("pwaInstallNoteIosSave");
    }
    if (closeBtn) closeBtn.textContent = t("pwaInstallClose");
  }

  bindTitleAndDialogUI() {
    const installBtn = document.getElementById("title-install-btn");
    if (installBtn) {
      installBtn.addEventListener("click", () => {
        window.__gameAudio?.unlock?.();
        this.promptInstall();
      });
    }

    const updateApplyBtn = document.getElementById("pwa-update-apply");
    const updateLaterBtn = document.getElementById("pwa-update-later");
    updateApplyBtn?.addEventListener("click", () => {
      window.__gameAudio?.unlock?.();
      this.applyWaitingUpdate();
    });
    updateLaterBtn?.addEventListener("click", () => {
      this.updateDismissed = true;
      this.syncUI();
    });

    const installDlg = document.getElementById("pwa-install-dialog");
    installDlg?.addEventListener("close", () => {
      window.__gameAudio?.playSE?.("uiClose");
    });
  }

  async registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;

    // Listen to Service Worker messages (cache progress & activation)
    navigator.serviceWorker.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "PWA_CACHE_PROGRESS") {
        this.cacheProgress = { loaded: msg.loaded, total: msg.total, version: msg.version };
        if (msg.loaded >= msg.total) {
          this.offlineReady = true;
          this.cacheProgress = null;
          // Show subtle offline-ready confirmation only on first-time cache completion
          if (!this.waitingWorker && !this.currentVersion) {
            this.currentVersion = msg.version || this.currentVersion;
            this.showToastKey("pwaOfflineReady", { duration: 2800 });
          }
        }
        this.notify();
      } else if (msg.type === "PWA_ACTIVATED") {
        if (msg.version) this.currentVersion = msg.version;
        this.offlineReady = true;
        this.notify();
      }
    });

    // Reload cleanly ONLY when we intentionally activated a waiting update
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!this.applyingUpdate || refreshing) return;
      refreshing = true;
      window.location.reload();
    });

    try {
      const reg = await navigator.serviceWorker.register("./sw.js", {
        scope: "./",
        updateViaCache: "none",
      });
      this.registration = reg;

      // Query active SW version
      this.queryActiveVersion();

      // If an update is already waiting when the app opens on the title screen
      if (reg.waiting && navigator.serviceWorker.controller) {
        this.onWaitingWorkerFound(reg.waiting);
      }

      reg.addEventListener("updatefound", () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener("statechange", () => {
          if (installing.state === "installed") {
            if (navigator.serviceWorker.controller) {
              // New version fully precached and ready to swap safely
              this.onWaitingWorkerFound(installing);
            } else {
              // First-ever install finished
              this.offlineReady = true;
              this.queryActiveVersion();
              this.notify();
            }
          }
        });
      });

      // Check for updates on launch (after initial render settles)
      setTimeout(() => this.checkForUpdates(false), 1500);

      // Check for updates when returning from background
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden && navigator.onLine) {
          this.checkForUpdates(false);
        }
      });
    } catch {
      // Service Worker unavailable (e.g., unsupported context) — browser play continues unaffected
    }
  }

  queryActiveVersion() {
    const ctrl = navigator.serviceWorker?.controller || this.registration?.active;
    if (!ctrl) return;
    try {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => {
        if (e.data?.version) {
          this.currentVersion = e.data.version;
          this.offlineReady = true;
          this.notify();
        }
      };
      ctrl.postMessage({ type: "GET_VERSION" }, [ch.port2]);
    } catch {
      // ignore
    }
  }

  onWaitingWorkerFound(worker) {
    this.waitingWorker = worker;
    this.updateDismissed = false;
    this.notify();
  }

  async checkForUpdates(force = false) {
    if (!this.registration || !navigator.onLine) return { checked: false, hasUpdate: Boolean(this.waitingWorker) };
    const now = Date.now();
    if (!force && now - this.lastUpdateCheck < UPDATE_CHECK_COOLDOWN_MS) {
      return { checked: false, hasUpdate: Boolean(this.waitingWorker) };
    }
    this.lastUpdateCheck = now;

    try {
      // Probe latest version metadata (no-store) + trigger browser SW byte-check
      const [probeRes] = await Promise.allSettled([
        fetch(`./pwa-version.json?ts=${now}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
        this.registration.update(),
      ]);

      if (probeRes.status === "fulfilled" && probeRes.value?.version) {
        this.latestVersion = probeRes.value.version;
      }

      if (this.registration.waiting && navigator.serviceWorker.controller) {
        this.onWaitingWorkerFound(this.registration.waiting);
      }
      this.notify();
      return {
        checked: true,
        hasUpdate: Boolean(this.waitingWorker) || Boolean(this.latestVersion && this.currentVersion && this.latestVersion !== this.currentVersion),
      };
    } catch {
      return { checked: false, hasUpdate: Boolean(this.waitingWorker) };
    }
  }

  applyWaitingUpdate() {
    if (!this.waitingWorker || this.applyingUpdate) return;
    this.applyingUpdate = true;
    this.notify();
    this.showToastKey("pwaUpdating", { persist: true });
    try {
      this.waitingWorker.postMessage({ type: "SKIP_WAITING" });
    } catch {
      this.applyingUpdate = false;
      this.hideToast();
      this.notify();
    }
  }

  observeSafeTiming() {
    // Re-evaluate update banner visibility whenever title screen appears/hides
    const titleScreen = document.getElementById("title-screen");
    if (!titleScreen || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      if (!titleScreen.hidden && this.waitingWorker) {
        // Returning to title screen is a safe moment to surface any pending update
        this.updateDismissed = false;
        this.syncUI();
      } else {
        this.syncUI();
      }
    });
    observer.observe(titleScreen, { attributes: true, attributeFilter: ["hidden"] });
  }

  showToastKey(key, opts = {}) {
    this.toastKey = key;
    this.showToast(t(key), opts);
  }

  showToast(message, { duration = 3000, persist = false } = {}) {
    const el = document.getElementById("pwa-status-toast");
    if (!el) return;
    clearTimeout(this.toastTimer);
    el.textContent = message;
    el.hidden = false;
    if (!persist && duration > 0) {
      this.toastTimer = setTimeout(() => {
        if (this.isOnline && !this.applyingUpdate) {
          el.hidden = true;
          this.toastKey = "";
        }
      }, duration);
    }
  }

  hideToast() {
    const el = document.getElementById("pwa-status-toast");
    if (!el) return;
    clearTimeout(this.toastTimer);
    this.toastKey = "";
    el.hidden = true;
  }

  mountSettingsSection() {
    const tryMount = () => {
      const settingsContainer = document.querySelector("#title-options-dialog .audio-settings");
      if (!settingsContainer || settingsContainer.querySelector("#pwa-settings-card")) return false;

      const toolsFooter = settingsContainer.querySelector(".audio-settings-tools:last-of-type");
      const sectionTitle = document.createElement("p");
      sectionTitle.className = "settings-section-title";
      sectionTitle.id = "pwa-settings-heading";
      sectionTitle.dataset.i18n = "secAppData";
      sectionTitle.textContent = t("secAppData");

      const card = document.createElement("div");
      card.className = "audio-settings-card";
      card.id = "pwa-settings-card";
      card.setAttribute("role", "group");
      card.dataset.i18nAria = "ariaSetAppData";
      card.setAttribute("aria-label", t("ariaSetAppData"));
      card.innerHTML = `
        <div class="pref-row" id="pwa-settings-install-row">
          <div class="pref-copy">
            <span class="pref-title" data-i18n="prefPwaInstallTitle">アプリとしてインストール</span>
            <span class="pref-desc" id="pwa-settings-install-desc">ホーム画面に追加して、ブラウザバーなしのアプリとして起動できます</span>
          </div>
          <button type="button" class="audio-mini-btn" id="pwa-settings-install-btn">インストール</button>
        </div>

        <div class="pref-row" id="pwa-settings-update-row">
          <div class="pref-copy">
            <span class="pref-title" data-i18n="prefPwaUpdateTitle">バージョン・アップデート</span>
            <span class="pref-desc" id="pwa-settings-version-desc"></span>
          </div>
          <button type="button" class="audio-mini-btn" id="pwa-settings-update-btn">更新を確認</button>
        </div>

        <div class="pref-row" id="pwa-settings-backup-row">
          <div class="pref-copy">
            <span class="pref-title" data-i18n="prefSaveBackupTitle">セーブデータ引き継ぎ</span>
            <span class="pref-desc" id="pwa-settings-backup-desc" data-i18n="prefSaveBackupDesc">進行状況・星・設定をファイルに書き出し／読み込みできます</span>
          </div>
          <div class="pwa-backup-actions">
            <button type="button" class="audio-mini-btn" id="pwa-save-export-btn" data-i18n="prefSaveExportBtn">書き出し</button>
            <button type="button" class="audio-mini-btn" id="pwa-save-import-btn" data-i18n="prefSaveImportBtn">読み込み</button>
            <input type="file" id="pwa-save-import-input" accept="application/json,.json" hidden>
          </div>
        </div>
      `;

      if (toolsFooter) {
        toolsFooter.insertAdjacentElement("beforebegin", sectionTitle);
        toolsFooter.insertAdjacentElement("beforebegin", card);
      } else {
        settingsContainer.append(sectionTitle, card);
      }

      // Bind Settings PWA controls
      card.querySelector("#pwa-settings-install-btn")?.addEventListener("click", () => {
        window.__gameAudio?.unlock?.();
        const optDlg = document.getElementById("title-options-dialog");
        if (!this.deferredPrompt && optDlg?.open) {
          optDlg.close();
        }
        this.promptInstall();
      });

      card.querySelector("#pwa-settings-update-btn")?.addEventListener("click", async () => {
        window.__gameAudio?.unlock?.();
        if (this.waitingWorker) {
          this.applyWaitingUpdate();
          return;
        }
        const desc = card.querySelector("#pwa-settings-version-desc");
        if (desc) desc.textContent = t("prefPwaChecking");
        const res = await this.checkForUpdates(true);
        if (!res.hasUpdate && desc) {
          const ver = this.currentVersion ? `v${this.currentVersion}` : "";
          desc.textContent = this.isOnline
            ? `${ver ? `${ver} · ` : ""}${t("prefPwaUpToDate")}`
            : t("prefPwaOfflineStatus");
        }
      });

      card.querySelector("#pwa-save-export-btn")?.addEventListener("click", async () => {
        window.__gameAudio?.unlock?.();
        await exportSaveBackup();
        const desc = card.querySelector("#pwa-settings-backup-desc");
        if (desc) {
          desc.textContent = t("prefSaveExportDone");
          setTimeout(() => {
            desc.textContent = t("prefSaveBackupDesc");
          }, 3000);
        }
        window.__gameAudio?.playSE?.("uiConfirm");
      });

      const importInput = card.querySelector("#pwa-save-import-input");
      card.querySelector("#pwa-save-import-btn")?.addEventListener("click", () => {
        window.__gameAudio?.unlock?.();
        if (importInput) {
          importInput.value = "";
          importInput.click();
        }
      });

      importInput?.addEventListener("change", async () => {
        const file = importInput.files?.[0];
        if (!file) return;
        const desc = card.querySelector("#pwa-settings-backup-desc");
        try {
          const text = await file.text();
          await importSaveBackupText(text);
          if (desc) desc.textContent = t("prefSaveImportDone");
          window.__gameAudio?.playSE?.("uiConfirm");
          setTimeout(() => window.location.reload(), 650);
        } catch {
          if (desc) desc.textContent = t("prefSaveImportErr");
        }
      });

      this.syncUI();
      return true;
    };

    if (!tryMount()) {
      // Wait for audio-engine.js to mount #title-options-dialog content
      let attempts = 0;
      const timer = setInterval(() => {
        attempts++;
        if (tryMount() || attempts > 30) clearInterval(timer);
      }, 100);
    }
  }

  syncUI() {
    const standalone = isStandalone();

    // 1. Title screen install button (hidden when already launched as PWA)
    const titleInstallBtn = document.getElementById("title-install-btn");
    if (titleInstallBtn) {
      titleInstallBtn.hidden = standalone;
      if (!standalone) {
        const label = t("pwaInstallBtn");
        titleInstallBtn.setAttribute("aria-label", label);
        titleInstallBtn.innerHTML = `${ICON_INSTALL}<span>${label}</span>`;
      }
    }

    // 2. Safe non-disruptive update banner (shown only when update is ready and on safe screen)
    const banner = document.getElementById("pwa-update-banner");
    if (banner) {
      const showBanner = Boolean(this.waitingWorker) && !this.updateDismissed && isSafeToPromptUpdate();
      banner.hidden = !showBanner;
      if (showBanner) {
        const msgEl = banner.querySelector("#pwa-update-msg");
        const applyBtn = banner.querySelector("#pwa-update-apply");
        const laterBtn = banner.querySelector("#pwa-update-later");
        if (msgEl) msgEl.textContent = this.applyingUpdate ? t("pwaUpdating") : t("pwaUpdateReady");
        if (applyBtn) {
          applyBtn.textContent = t("pwaUpdateApply");
          applyBtn.disabled = this.applyingUpdate;
        }
        if (laterBtn) {
          laterBtn.textContent = t("pwaUpdateLater");
          laterBtn.disabled = this.applyingUpdate;
        }
      }
    }

    // 3. Install guide dialog strings if open
    const installDlg = document.getElementById("pwa-install-dialog");
    if (installDlg?.open) {
      this.renderInstallDialogContent();
    }

    // 4. Settings PWA section
    const heading = document.getElementById("pwa-settings-heading");
    if (heading) heading.textContent = t("secAppData");

    const installDesc = document.getElementById("pwa-settings-install-desc");
    const installBtn = document.getElementById("pwa-settings-install-btn");
    if (installDesc && installBtn) {
      if (standalone) {
        installDesc.textContent = t("prefPwaInstalledDesc");
        installBtn.hidden = true;
      } else {
        installDesc.textContent = t("prefPwaInstallDesc");
        installBtn.hidden = false;
        installBtn.textContent = this.deferredPrompt ? t("pwaInstallBtn") : t("prefPwaInstallGuideBtn");
      }
    }

    const versionDesc = document.getElementById("pwa-settings-version-desc");
    const updateBtn = document.getElementById("pwa-settings-update-btn");
    if (versionDesc && updateBtn) {
      const verLabel = this.currentVersion ? `v${this.currentVersion}` : "";
      if (this.waitingWorker) {
        versionDesc.textContent = `${verLabel ? `${verLabel} · ` : ""}${t("pwaUpdateReady")}`;
        updateBtn.textContent = t("pwaUpdateApply");
        updateBtn.disabled = this.applyingUpdate;
      } else if (!this.isOnline) {
        versionDesc.textContent = `${verLabel ? `${verLabel} · ` : ""}${t("prefPwaOfflineStatus")}`;
        updateBtn.textContent = t("prefPwaCheckBtn");
        updateBtn.disabled = true;
      } else if (this.cacheProgress) {
        versionDesc.textContent = t("pwaCachingProgress", this.cacheProgress.loaded, this.cacheProgress.total);
        updateBtn.textContent = t("prefPwaCheckBtn");
        updateBtn.disabled = true;
      } else {
        versionDesc.textContent = `${verLabel ? `${verLabel} · ` : ""}${t("prefPwaUpToDate")}`;
        updateBtn.textContent = t("prefPwaCheckBtn");
        updateBtn.disabled = false;
      }
    }

    // 5. Refresh visible toast text on language switch
    const toast = document.getElementById("pwa-status-toast");
    if (toast && !toast.hidden && this.toastKey) {
      toast.textContent = t(this.toastKey);
    }
  }
}

const pwaManager = new PWAManager();
window.__gamePWA = {
  getState: () => pwaManager.getState(),
  promptInstall: () => pwaManager.promptInstall(),
  openInstallGuide: () => pwaManager.openInstallDialog(),
  checkForUpdates: (force = true) => pwaManager.checkForUpdates(force),
  applyUpdate: () => pwaManager.applyWaitingUpdate(),
  exportSave: () => exportSaveBackup(),
  importSaveText: (txt) => importSaveBackupText(txt),
  onChange: (fn) => pwaManager.onChange(fn),
};

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => pwaManager.init(), { once: true });
} else {
  pwaManager.init();
}
