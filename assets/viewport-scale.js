/**
 * インチキ解体業者 / WRECK WORKS
 * Uniform Stage Scaling, Fullscreen & Smartphone PWA Screen Controller
 * Canonical PC Reference Resolution: 1280 x 720 (Aspect Ratio 16:9)
 *
 * - Keeps the exact PC layout, proportions, HUD, dialogs, story, and effects
 *   identical across PC, tablet, and smartphone viewports.
 * - Automatically detects Browser vs Standalone PWA and Smartphone vs PC/Tablet.
 * - Smartphone PWA: defaults to landscape fullscreen, attempts orientation lock,
 *   shows portrait rotation prompt when vertical, and hides redundant fullscreen
 *   toggle buttons cleanly without leaving empty space.
 * - PC Browser, PC PWA, and supported Smartphone Browsers retain fullscreen toggles.
 */

const STAGE_WIDTH = 1280;
const STAGE_HEIGHT = 720;

const viewportState = {
  width: STAGE_WIDTH,
  height: STAGE_HEIGHT,
  aspect: STAGE_WIDTH / STAGE_HEIGHT,
  scale: 1,
  cx: STAGE_WIDTH / 2,
  cy: STAGE_HEIGHT / 2,
  portrait: false,
  standalone: false,
  smartphone: false,
  smartphonePWA: false,
};

window.__stageViewport = viewportState;

let rafPending = 0;
let lastNotifiedScale = 0;
let lastNotifiedDpr = 0;
let portraitOverlayDismissed = false;
let orientationLockAttempted = false;

const ICON_FS_ENTER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const ICON_FS_EXIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function isFullscreenActive() {
  return Boolean(getFullscreenElement());
}

function isIOSDevice() {
  const ua = navigator.userAgent || "";
  return (
    /iPhone|iPod/i.test(ua) ||
    /iPad/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function isAndroidDevice() {
  return /Android/i.test(navigator.userAgent || "");
}

function isSmartphoneDevice() {
  const ua = navigator.userAgent || "";
  const coarse = Boolean(window.matchMedia?.("(pointer: coarse)").matches);
  const shortSide = Math.min(window.screen?.width || window.innerWidth, window.screen?.height || window.innerHeight);
  if (/iPhone|iPod/i.test(ua)) return true;
  if (/Android/i.test(ua) && /Mobile/i.test(ua)) return true;
  if (/iPad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return false;
  return coarse && shortSide <= 600;
}

function isStandaloneApp() {
  // Never confuse an active desktop browser Fullscreen API session with an installed PWA
  if (isFullscreenActive()) {
    try {
      if (window.navigator.standalone === true) return true;
      if (document.referrer && document.referrer.startsWith("android-app://")) return true;
      if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
    } catch {
      // ignore
    }
    return false;
  }
  try {
    return (
      window.matchMedia?.("(display-mode: standalone)").matches ||
      window.matchMedia?.("(display-mode: fullscreen)").matches ||
      window.matchMedia?.("(display-mode: minimal-ui)").matches ||
      window.navigator.standalone === true ||
      Boolean(document.referrer && document.referrer.startsWith("android-app://"))
    );
  } catch {
    return false;
  }
}

function isSmartphonePWA() {
  return isStandaloneApp() && isSmartphoneDevice();
}

function isFullscreenSupported() {
  if (isFullscreenActive()) return true;
  // Smartphone PWA runs fullscreen/standalone by default — hide redundant fullscreen toggle
  if (isSmartphonePWA()) return false;
  const root = document.documentElement;
  const enabled = Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  const canRequest = Boolean(root && (root.requestFullscreen || root.webkitRequestFullscreen));
  return enabled && canRequest;
}

function tryLockLandscape() {
  if (!isSmartphonePWA()) return;
  try {
    const orientation = window.screen?.orientation;
    if (orientation && typeof orientation.lock === "function") {
      const p = orientation.lock("landscape");
      if (p && typeof p.catch === "function") {
        p.catch(() => {
          // Silently ignore browsers/OS that disallow orientation lock outside fullscreen/gesture
        });
      }
    }
  } catch {
    // Gracefully ignore unsupported orientation APIs (e.g., iOS Safari)
  }
}

function syncViewportBox(viewportEl) {
  if (!viewportEl) return;
  const vv = window.visualViewport;
  if (vv) {
    viewportEl.style.left = `${vv.offsetLeft}px`;
    viewportEl.style.top = `${vv.offsetTop}px`;
    viewportEl.style.width = `${vv.width}px`;
    viewportEl.style.height = `${vv.height}px`;
  } else {
    viewportEl.style.left = "0px";
    viewportEl.style.top = "0px";
    viewportEl.style.width = `${window.innerWidth}px`;
    viewportEl.style.height = `${window.innerHeight}px`;
  }
}

function syncPortraitGuidance(availW, availH, scale, safeRect) {
  const isPortrait = availH > availW * 1.05;
  const isPhonePwa = isSmartphonePWA();
  const i18n = window.__gameI18n;

  // Reset dismissal whenever device rotates back to landscape
  if (!isPortrait) {
    portraitOverlayDismissed = false;
  }

  // 1. Smartphone PWA portrait guidance overlay ("端末を横向きにしてください")
  const overlay = document.getElementById("pwa-portrait-overlay");
  if (overlay) {
    const showOverlay = isPhonePwa && isPortrait && !portraitOverlayDismissed;
    overlay.hidden = !showOverlay;
    if (showOverlay) {
      const titleEl = overlay.querySelector("#pwa-rotate-title");
      const descEl = overlay.querySelector("#pwa-rotate-desc");
      const dismissBtn = overlay.querySelector("#pwa-rotate-dismiss");
      if (titleEl) titleEl.textContent = i18n ? i18n.t("pwaRotateTitle") : "端末を横向きにしてください";
      if (descEl) descEl.textContent = i18n ? i18n.t("pwaRotateDesc") : "スマホのアプリ版は横画面・全画面でのプレイを標準としています。";
      if (dismissBtn) dismissBtn.textContent = i18n ? i18n.t("pwaRotateDismiss") : "このまま続ける";
    }
  }

  // 2. Subtle non-blocking orientation hint in portrait letterbox (normal browser or dismissed overlay)
  const hint = document.getElementById("orientation-hint");
  if (hint) {
    const stageH = STAGE_HEIGHT * scale;
    const freeVertical = availH - stageH;
    const isNarrow = Math.min(availW, availH) <= 700;
    const overlayVisible = Boolean(overlay && !overlay.hidden);
    const showHint = !overlayVisible && isPortrait && isNarrow && freeVertical >= 88;
    hint.hidden = !showHint;
    if (showHint) {
      hint.textContent = isPhonePwa
        ? (i18n ? i18n.t("pwaRotateTitle") : "端末を横向きにしてください")
        : (i18n ? i18n.t("orientationHint") : "横画面でのプレイをおすすめします");
      const bottomEdge = safeRect.top + availH / 2 + stageH / 2;
      const spaceBelow = safeRect.top + availH - bottomEdge;
      hint.style.top = `${Math.round(bottomEdge + Math.max(12, Math.min(28, spaceBelow * 0.25)))}px`;
      hint.style.left = `${Math.round(safeRect.left + availW / 2)}px`;
    }
  }
}

function updateStageScale() {
  rafPending = 0;
  const viewportEl = document.getElementById("stage-viewport");
  const safeBox = document.getElementById("stage-safe-box");
  if (!viewportEl || !safeBox) return;

  syncViewportBox(viewportEl);

  const rect = safeBox.getBoundingClientRect();
  const availW = Math.max(1, rect.width);
  const availH = Math.max(1, rect.height);
  const scale = Math.min(availW / STAGE_WIDTH, availH / STAGE_HEIGHT);
  const cx = rect.left + availW / 2;
  const cy = rect.top + availH / 2;

  const standalone = isStandaloneApp();
  const smartphone = isSmartphoneDevice();
  const phonePwa = standalone && smartphone;

  viewportState.scale = scale;
  viewportState.cx = cx;
  viewportState.cy = cy;
  viewportState.portrait = availH > availW;
  viewportState.standalone = standalone;
  viewportState.smartphone = smartphone;
  viewportState.smartphonePWA = phonePwa;

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--stage-scale", scale.toFixed(6));
  rootStyle.setProperty("--stage-cx", `${cx.toFixed(2)}px`);
  rootStyle.setProperty("--stage-cy", `${cy.toFixed(2)}px`);

  document.documentElement.dataset.pwa = standalone ? "true" : "false";
  document.documentElement.dataset.mobilePwa = phonePwa ? "true" : "false";
  document.documentElement.dataset.orientation = availH > availW ? "portrait" : "landscape";

  syncPortraitGuidance(availW, availH, scale, rect);

  const dpr = window.devicePixelRatio || 1;
  if (Math.abs(scale - lastNotifiedScale) > 0.0005 || dpr !== lastNotifiedDpr) {
    lastNotifiedScale = scale;
    lastNotifiedDpr = dpr;
    window.dispatchEvent(new CustomEvent("stage-scale-change", { detail: { scale, dpr } }));
  }
}

function scheduleUpdate() {
  if (rafPending) return;
  rafPending = requestAnimationFrame(updateStageScale);
}

async function enterFullscreen() {
  if (!isFullscreenSupported()) return false;
  const root = document.documentElement;
  try {
    if (root.requestFullscreen) {
      try {
        await root.requestFullscreen({ navigationUI: "hide" });
      } catch {
        await root.requestFullscreen();
      }
      if (isSmartphoneDevice()) {
        tryLockLandscape();
      }
      return true;
    }
    if (root.webkitRequestFullscreen) {
      root.webkitRequestFullscreen();
      return true;
    }
  } catch {
    // Gracefully keep current viewport mode if browser/iframe blocks fullscreen
  }
  return false;
}

async function exitFullscreen() {
  if (!isFullscreenActive()) return false;
  try {
    if (document.exitFullscreen) {
      await document.exitFullscreen();
      return true;
    }
    if (document.webkitExitFullscreen) {
      document.webkitExitFullscreen();
      return true;
    }
  } catch {
    // Ignore exit errors
  }
  return false;
}

async function toggleFullscreen() {
  const ok = isFullscreenActive() ? await exitFullscreen() : await enterFullscreen();
  syncFullscreenUI();
  scheduleUpdate();
  return ok;
}

const fsListeners = new Set();

function syncFullscreenUI() {
  const supported = isFullscreenSupported();
  const active = isFullscreenActive();
  const standalone = isStandaloneApp();
  const phonePwa = isSmartphonePWA();
  const i18n = window.__gameI18n;
  const label = active
    ? (i18n ? i18n.t("fullscreenExit") : "全画面解除")
    : (i18n ? i18n.t("fullscreenEnter") : "全画面表示");

  document.documentElement.dataset.fullscreen = active ? "true" : "false";
  document.documentElement.dataset.pwa = standalone ? "true" : "false";
  document.documentElement.dataset.mobilePwa = phonePwa ? "true" : "false";

  for (const btn of document.querySelectorAll("[data-fullscreen-toggle]")) {
    btn.hidden = !supported;
    if (!supported) continue;
    btn.setAttribute("aria-pressed", String(active));
    btn.setAttribute("aria-label", label);
    btn.title = label;
    const nextState = active ? "exit" : "enter";
    if (btn.dataset.fsState !== nextState) {
      btn.dataset.fsState = nextState;
      const icon = active ? ICON_FS_EXIT : ICON_FS_ENTER;
      if (btn.id === "title-fullscreen-toggle") {
        const text = active ? "EXIT FULLSCREEN" : "FULLSCREEN";
        btn.innerHTML = `${icon}<span class="fullscreen-btn-label">${text}</span>`;
      } else {
        btn.innerHTML = icon;
      }
    }
  }

  for (const fn of fsListeners) {
    try {
      fn({
        supported,
        active,
        standalone,
        smartphone: isSmartphoneDevice(),
        smartphonePWA: phonePwa,
        ios: isIOSDevice(),
        android: isAndroidDevice(),
      });
    } catch {
      // ignore listener errors
    }
  }
}

window.__stageFullscreen = {
  isSupported: isFullscreenSupported,
  isActive: isFullscreenActive,
  isStandalone: isStandaloneApp,
  isSmartphone: isSmartphoneDevice,
  isSmartphonePWA,
  isIOS: isIOSDevice,
  isAndroid: isAndroidDevice,
  enter: enterFullscreen,
  exit: exitFullscreen,
  toggle: toggleFullscreen,
  sync: syncFullscreenUI,
  tryLockLandscape,
  onChange(fn) {
    fsListeners.add(fn);
    return () => fsListeners.delete(fn);
  },
};

function handleFullscreenChange() {
  syncFullscreenUI();
  scheduleUpdate();
  setTimeout(scheduleUpdate, 120);
  setTimeout(scheduleUpdate, 320);
}

function bindTouchAndLifecycleGuards() {
  // Prevent accidental Safari pinch-zoom / gesture bounce on game UI
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
  document.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });

  // Prevent unintended double-tap zoom on non-input game elements
  let lastTouchEnd = 0;
  document.addEventListener(
    "touchend",
    (e) => {
      const target = e.target;
      if (target instanceof Element && target.closest("input, select, textarea, a")) return;
      const now = Date.now();
      if (now - lastTouchEnd <= 280 && e.touches.length === 0) {
        // Only suppress rapid double-tap zoom on background canvas/body, keep normal button clicks working
        if (target instanceof Element && !target.closest("button, summary, label")) {
          e.preventDefault();
        }
      }
      lastTouchEnd = now;
    },
    { passive: false }
  );

  // Portrait overlay dismiss button
  document.getElementById("pwa-rotate-dismiss")?.addEventListener("click", () => {
    portraitOverlayDismissed = true;
    scheduleUpdate();
  });

  // Attempt landscape lock once in Smartphone PWA on startup and first user interaction
  if (isSmartphonePWA()) {
    tryLockLandscape();
    const lockOnce = () => {
      if (orientationLockAttempted) return;
      orientationLockAttempted = true;
      tryLockLandscape();
    };
    window.addEventListener("pointerdown", lockOnce, { passive: true, once: true });
    window.addEventListener("touchend", lockOnce, { passive: true, once: true });
  }

  // Smoothly recover stage scaling, fullscreen state, and audio when returning from background / app-switcher
  const handleAppResume = () => {
    syncFullscreenUI();
    scheduleUpdate();
    setTimeout(scheduleUpdate, 150);
    if (isSmartphonePWA()) {
      tryLockLandscape();
    }
  };

  window.addEventListener("pageshow", handleAppResume);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      // Auto-pause active demolition simulation when app goes to background on mobile
      const pauseBtn = document.getElementById("pause");
      const playback = document.getElementById("playback");
      if (
        pauseBtn &&
        playback &&
        !playback.hidden &&
        pauseBtn.getAttribute("aria-pressed") !== "true"
      ) {
        pauseBtn.click();
      }
    } else {
      handleAppResume();
    }
  });
}

function initStageScaling() {
  updateStageScale();
  syncFullscreenUI();
  bindTouchAndLifecycleGuards();

  for (const btn of document.querySelectorAll("[data-fullscreen-toggle]")) {
    btn.addEventListener("click", () => {
      toggleFullscreen();
    });
  }

  window.addEventListener("resize", () => {
    syncFullscreenUI();
    scheduleUpdate();
  }, { passive: true });

  window.addEventListener("orientationchange", () => {
    syncFullscreenUI();
    scheduleUpdate();
    setTimeout(() => {
      syncFullscreenUI();
      scheduleUpdate();
    }, 140);
    setTimeout(() => {
      syncFullscreenUI();
      scheduleUpdate();
    }, 340);
  }, { passive: true });

  document.addEventListener("fullscreenchange", handleFullscreenChange, { passive: true });
  document.addEventListener("webkitfullscreenchange", handleFullscreenChange, { passive: true });

  try {
    const mqStandalone = window.matchMedia?.("(display-mode: standalone)");
    mqStandalone?.addEventListener?.("change", handleFullscreenChange);
  } catch {
    // ignore older Safari
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleUpdate, { passive: true });
    window.visualViewport.addEventListener("scroll", scheduleUpdate, { passive: true });
  }

  window.__gameI18n?.onChange(() => {
    scheduleUpdate();
    syncFullscreenUI();
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initStageScaling, { once: true });
} else {
  initStageScaling();
}
