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

function initStageScaling() {
  updateStageScale();
  window.addEventListener("resize", scheduleUpdate, { passive: true });
  window.addEventListener("orientationchange", () => {
    scheduleUpdate();
    setTimeout(scheduleUpdate, 120);
    setTimeout(scheduleUpdate, 320);
  }, { passive: true });
  document.addEventListener("fullscreenchange", scheduleUpdate, { passive: true });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleUpdate, { passive: true });
    window.visualViewport.addEventListener("scroll", scheduleUpdate, { passive: true });
  }

  window.__gameI18n?.onChange(() => scheduleUpdate());
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initStageScaling);
} else {
  initStageScaling();
}
