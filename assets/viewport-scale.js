/**
 * インチキ解体業者 / WRECK WORKS
 * Uniform Stage Scaling Controller (Canonical PC Reference: 1280 x 720 / 16:9)
 *
 * Computes the largest uniform scale that fits the full 1280x720 stage inside
 * the safe-area-inset visual viewport without cropping or stretching, keeps
 * top-layer <dialog> elements aligned to the exact same scale and center,
 * and shows a non-blocking orientation recommendation in portrait letterbox space.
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
};

window.__stageViewport = viewportState;

let rafPending = 0;
let lastNotifiedScale = 0;
let lastNotifiedDpr = 0;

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

function updateStageScale() {
  rafPending = 0;
  const viewportEl = document.getElementById("stage-viewport");
  const safeBox = document.getElementById("stage-safe-box");
  if (!viewportEl || !safeBox) return;

  syncViewportBox(viewportEl);

  const rect = safeBox.getBoundingClientRect();
  const availW = Math.max(1, rect.width);
  const availH = Math.max(1, rect.height);

  const scale = Math.max(0.05, Math.min(availW / STAGE_WIDTH, availH / STAGE_HEIGHT));
  const cx = rect.left + availW / 2;
  const cy = rect.top + availH / 2;
  const portrait = availH > availW;

  viewportState.scale = scale;
  viewportState.cx = cx;
  viewportState.cy = cy;
  viewportState.portrait = portrait;

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty("--stage-scale", scale.toFixed(6));
  rootStyle.setProperty("--stage-cx", `${cx.toFixed(2)}px`);
  rootStyle.setProperty("--stage-cy", `${cy.toFixed(2)}px`);

  // Show subtle non-blocking landscape recommendation strictly in bottom letterbox space
  const hintEl = document.getElementById("orientation-hint");
  if (hintEl) {
    const scaledH = STAGE_HEIGHT * scale;
    const bottomLetterbox = (availH - scaledH) / 2;
    const showHint = portrait && bottomLetterbox >= 36;
    hintEl.hidden = !showHint;
    if (showHint) {
      const hintTop = cy + scaledH / 2 + Math.min(28, Math.max(10, (bottomLetterbox - 24) / 2));
      hintEl.style.top = `${hintTop.toFixed(1)}px`;
      hintEl.style.left = `${cx.toFixed(1)}px`;
      const i18n = window.__gameI18n;
      hintEl.textContent = i18n ? i18n.t("orientationHint") : "横画面でのプレイをおすすめします";
    }
  }

  // Notify game renderer when visual scale or DPR changes significantly so canvas stays crisp
  const dpr = window.devicePixelRatio || 1;
  if (Math.abs(scale - lastNotifiedScale) > 0.002 || Math.abs(dpr - lastNotifiedDpr) > 0.01) {
    lastNotifiedScale = scale;
    lastNotifiedDpr = dpr;
    window.dispatchEvent(new CustomEvent("stage-scale-change", { detail: { scale, dpr } }));
  }
}

function scheduleUpdate() {
  if (rafPending) return;
  rafPending = requestAnimationFrame(updateStageScale);
}

const ICON_FS_ENTER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
const ICON_FS_EXIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function isFullscreenActive() {
  return Boolean(getFullscreenElement());
}

function isStandaloneApp() {
  if (isFullscreenActive()) return false;
  try {
    return (
      window.matchMedia?.("(display-mode: standalone)").matches ||
      window.matchMedia?.("(display-mode: fullscreen)").matches ||
      window.navigator.standalone === true
    );
  } catch {
    return false;
  }
}

function isIOSDevice() {
  const ua = navigator.userAgent || "";
  return /iPhone|iPod/i.test(ua) || (/iPad/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
}

function isFullscreenSupported() {
  if (isFullscreenActive()) return true;
  if (isStandaloneApp()) return false;
  const root = document.documentElement;
  const enabled = Boolean(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  const canRequest = Boolean(root && (root.requestFullscreen || root.webkitRequestFullscreen));
  return enabled && canRequest;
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
  const i18n = window.__gameI18n;
  const label = active
    ? (i18n ? i18n.t("fullscreenExit") : "全画面解除")
    : (i18n ? i18n.t("fullscreenEnter") : "全画面表示");

  document.documentElement.dataset.fullscreen = active ? "true" : "false";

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
      fn({ supported, active, standalone: isStandaloneApp(), ios: isIOSDevice() });
    } catch {
      // ignore listener errors
    }
  }
}

window.__stageFullscreen = {
  isSupported: isFullscreenSupported,
  isActive: isFullscreenActive,
  isStandalone: isStandaloneApp,
  isIOS: isIOSDevice,
  enter: enterFullscreen,
  exit: exitFullscreen,
  toggle: toggleFullscreen,
  sync: syncFullscreenUI,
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

function initStageScaling() {
  updateStageScale();
  syncFullscreenUI();

  for (const btn of document.querySelectorAll("[data-fullscreen-toggle]")) {
    btn.addEventListener("click", () => {
      toggleFullscreen();
    });
  }

  window.addEventListener("resize", scheduleUpdate, { passive: true });
  window.addEventListener("orientationchange", () => {
    scheduleUpdate();
    setTimeout(scheduleUpdate, 120);
    setTimeout(scheduleUpdate, 320);
  }, { passive: true });
  document.addEventListener("fullscreenchange", handleFullscreenChange, { passive: true });
  document.addEventListener("webkitfullscreenchange", handleFullscreenChange, { passive: true });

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
  document.addEventListener("DOMContentLoaded", initStageScaling);
} else {
  initStageScaling();
}

