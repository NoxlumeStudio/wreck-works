/**
 * インチキ解体業者 / WRECK WORKS — Read-Only Visual FX & Game Juice Engine
 *
 * Strictly decoupled from Planck.js physics, scoring, demolition rate,
 * camera transforms, pointer coordinates, and save data.
 * When vfxLevel === "off", this module performs zero rendering and zero DOM FX,
 * preserving 100% identical behavior to the base game.
 */

const MAX_PARTICLES_FULL = 220;
const MAX_PARTICLES_REDUCED = 95;
const MAX_PARTICLES_MOBILE = 120;

const MATERIAL_COLORS = {
  wood: ["#c28562", "#9f6651", "#d9a982", "#7c4b3a"],
  steel: ["#ffd493", "#ffa85c", "#fff0c8", "#9cb4b0"],
  concrete: ["#9aa39d", "#747e78", "#c2c6be", "#5d6762"],
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function rand(lo, hi) {
  return lo + Math.random() * (hi - lo);
}

function pick(arr) {
  return arr[(Math.random() * arr.length) | 0];
}

function easeOutExpo(t) {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

function easeOutCubic(t) {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

class GameVfxEngine {
  constructor() {
    this.level = "full"; // "full" | "reduced" | "off"
    this.isMobile = typeof matchMedia === "function" && matchMedia("(max-width: 850px)").matches;

    // Pooled / capped visual-only elements (world coordinates in meters unless noted)
    this.particles = [];
    this.rings = [];
    this.flashes = [];
    this.beams = [];
    this.cushions = [];
    this.hazards = [];
    this.goldFlashes = new Map(); // partId -> remaining sec when newly counted
    this.prevCounted = new Set();

    // Screen shake state (applied ONLY as render-time ctx.translate inside draw())
    this.shakeAmp = 0;
    this.shakePhase = 0;
    this.shakeDirX = 0;
    this.shakeDirY = 0;

    // Cascade & dynamic momentum tracker (read-only metrics for VFX & audio rumble)
    this.cascadeEnergy = 0;
    this.recentBreaks = 0;
    this.recentImpacts = 0;
    this.lastRate = 0;
    this.goalReached = false;
    this.nearMissCooldown = 0;
    this.simActive = false;
    this.simPaused = false;
    this.lastFrameTime = performance.now();
    this.fpsSmooth = 60;
    this.clock = 0;

    // Numeric roll-up display state (Phase 2)
    this.displayRate = 0;
    this.targetRate = 0;
    this.rateRaf = 0;
    this.lastBudgetLeft = null;

    // Pre-rendered soft dust sprite for fast Canvas drawImage
    this.dustSprite = null;
    this.dustWarmSprite = null;
    this.initSprites();

    // Title ambient dust motes (Phase 3)
    this.titleCanvas = null;
    this.titleCtx = null;
    this.titleMotes = [];
    this.titleRaf = 0;

    // Sync initial level from GamePreferences if already loaded
    if (window.__gamePrefs?.getVfxLevel) {
      this.setLevel(window.__gamePrefs.getVfxLevel());
    }
  }

  initSprites() {
    if (typeof document === "undefined") return;
    const makeDust = (r, g, b) => {
      const c = document.createElement("canvas");
      c.width = 48;
      c.height = 48;
      const ctx = c.getContext("2d");
      if (!ctx) return null;
      const grad = ctx.createRadialGradient(24, 24, 2, 24, 24, 23);
      grad.addColorStop(0, `rgba(${r},${g},${b},0.65)`);
      grad.addColorStop(0.45, `rgba(${r},${g},${b},0.32)`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 48, 48);
      return c;
    };
    this.dustSprite = makeDust(222, 206, 184);
    this.dustWarmSprite = makeDust(245, 198, 148);
  }

  setLevel(level) {
    const normalized = level === "off" || level === "reduced" ? level : "full";
    this.level = normalized;
    if (typeof document !== "undefined") {
      document.documentElement.dataset.vfx = normalized;
    }
    if (normalized === "off") {
      this.clearScene();
      this.stopTitleAmbient();
    } else if (this.titleCanvas && !document.getElementById("title-screen")?.hidden) {
      this.startTitleAmbient();
    }
  }

  isEnabled() {
    return this.level !== "off";
  }

  isReduced() {
    return this.level === "reduced";
  }

  maxParticles() {
    if (this.level === "off") return 0;
    let cap = this.level === "reduced" ? MAX_PARTICLES_REDUCED : this.isMobile ? MAX_PARTICLES_MOBILE : MAX_PARTICLES_FULL;
    if (this.fpsSmooth < 42) cap = Math.floor(cap * 0.55);
    return cap;
  }

  clearScene() {
    this.particles.length = 0;
    this.rings.length = 0;
    this.flashes.length = 0;
    this.beams.length = 0;
    this.cushions.length = 0;
    this.hazards.length = 0;
    this.goldFlashes.clear();
    this.prevCounted.clear();
    this.shakeAmp = 0;
    this.shakeDirX = 0;
    this.shakeDirY = 0;
    this.cascadeEnergy = 0;
    this.recentBreaks = 0;
    this.recentImpacts = 0;
    this.goalReached = false;
    this.lastRate = 0;
    if (this.rateRaf) {
      cancelAnimationFrame(this.rateRaf);
      this.rateRaf = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Screen Shake (render-only pixel offset; never touches camera or inputs)
  // -------------------------------------------------------------------------

  addShake(amount, dirX = 0, dirY = 0) {
    if (!this.isEnabled() || !this.simActive || this.simPaused) return;
    const scale = this.isReduced() ? 0.28 : 1.0;
    const maxCap = this.isReduced() ? 2.6 : 9.5;
    this.shakeAmp = Math.min(maxCap, Math.max(this.shakeAmp, amount * scale) + amount * scale * 0.28);
    if (dirX || dirY) {
      this.shakeDirX = clamp(this.shakeDirX + dirX * scale, -maxCap, maxCap);
      this.shakeDirY = clamp(this.shakeDirY + dirY * scale, -maxCap, maxCap);
    }
  }

  getShakeOffset() {
    if (!this.isEnabled() || !this.simActive || this.simPaused || this.shakeAmp < 0.12) {
      return [0, 0];
    }
    const sx = Math.sin(this.shakePhase * 37.3) * this.shakeAmp + this.shakeDirX * 0.35;
    const sy = Math.cos(this.shakePhase * 43.1) * this.shakeAmp * 0.85 + this.shakeDirY * 0.35;
    return [sx, sy];
  }

  // -------------------------------------------------------------------------
  // Particle & FX Spawners
  // -------------------------------------------------------------------------

  pushParticle(p) {
    const cap = this.maxParticles();
    if (cap <= 0) return;
    if (this.particles.length >= cap) {
      // Evict oldest dust first, otherwise oldest particle
      const dustIdx = this.particles.findIndex((item) => item.kind === "dust");
      if (dustIdx >= 0) this.particles.splice(dustIdx, 1);
      else this.particles.shift();
    }
    this.particles.push(p);
  }

  spawnDustCloud(x, y, count, spreadX, speedUp, sizeMin, sizeMax, warm = false, lifeMin = 0.55, lifeMax = 1.15) {
    if (!this.isEnabled()) return;
    const n = this.isReduced() ? Math.max(1, Math.round(count * 0.45)) : count;
    for (let i = 0; i < n; i++) {
      this.pushParticle({
        kind: "dust",
        x: x + rand(-spreadX, spreadX),
        y: Math.max(0.06, y + rand(-0.12, 0.22)),
        vx: rand(-spreadX * 2.1, spreadX * 2.1),
        vy: rand(speedUp * 0.35, speedUp),
        gravity: -0.35,
        drag: 2.3,
        size: rand(sizeMin, sizeMax),
        grow: rand(0.8, 1.85),
        alpha: rand(0.14, 0.25),
        life: rand(lifeMin, lifeMax),
        age: 0,
        warm,
      });
    }
  }

  spawnSparks(x, y, count, speedMin, speedMax, colorSet, angleCenter = Math.PI / 2, angleSpread = Math.PI) {
    if (!this.isEnabled()) return;
    const n = this.isReduced() ? Math.max(2, Math.round(count * 0.45)) : count;
    for (let i = 0; i < n; i++) {
      const ang = angleCenter + rand(-angleSpread * 0.5, angleSpread * 0.5);
      const sp = rand(speedMin, speedMax);
      this.pushParticle({
        kind: "spark",
        x,
        y: Math.max(0.04, y),
        vx: Math.cos(ang) * sp,
        vy: Math.sin(ang) * sp,
        gravity: 11.5,
        drag: 1.4,
        len: rand(0.12, 0.34),
        color: pick(colorSet),
        alpha: rand(0.78, 1.0),
        life: rand(0.22, 0.54),
        age: 0,
      });
    }
  }

  spawnDebris(x, y, material, count, speedScale = 1) {
    if (!this.isEnabled()) return;
    const mat = material || "wood";
    const colors = MATERIAL_COLORS[mat] || MATERIAL_COLORS.wood;
    const n = this.isReduced() ? Math.max(1, Math.round(count * 0.45)) : count;
    for (let i = 0; i < n; i++) {
      const ang = rand(0.15, Math.PI - 0.15);
      const sp = rand(1.4, 5.2) * speedScale;
      const isWood = mat === "wood";
      this.pushParticle({
        kind: isWood ? "splinter" : "chunk",
        x: x + rand(-0.18, 0.18),
        y: Math.max(0.08, y + rand(-0.12, 0.16)),
        vx: Math.cos(ang) * sp * (Math.random() < 0.5 ? -1 : 1),
        vy: Math.abs(Math.sin(ang)) * sp + rand(0.5, 1.8),
        gravity: 14.5,
        drag: 0.45,
        w: isWood ? rand(0.16, 0.34) : rand(0.09, 0.2),
        h: isWood ? rand(0.045, 0.085) : rand(0.08, 0.17),
        angle: rand(0, Math.PI * 2),
        spin: rand(-11, 11),
        color: pick(colors),
        alpha: 0.95,
        life: rand(0.55, 1.15),
        age: 0,
      });
    }
  }

  spawnRing(x, y, maxRadius, color, dur = 0.48, lineWidth = 2.6, dashed = false) {
    if (!this.isEnabled()) return;
    if (this.rings.length > 28) this.rings.shift();
    this.rings.push({ x, y, maxRadius, color, dur, age: 0, lineWidth, dashed });
  }

  spawnFlash(x, y, radius, innerColor, outerColor, dur = 0.14) {
    if (!this.isEnabled() || this.isReduced()) return;
    if (this.flashes.length > 10) this.flashes.shift();
    this.flashes.push({ x, y, radius, innerColor, outerColor, dur, age: 0 });
  }

  spawnCutShear(x, y) {
    if (!this.isEnabled()) return;
    const ang = rand(-0.65, 0.65);
    this.beams.push({ x, y, ang, len: 0.65, color: "#fff2c6", dur: 0.18, age: 0 });
    this.spawnSparks(x, y, 11, 2.2, 7.0, ["#fff7d6", "#ffcf73", "#88e7ff"], Math.PI * 0.5, Math.PI * 1.4);
    this.spawnRing(x, y, 0.52, "#ffd990", 0.24, 2);
    this.addShake(1.6);
  }

  spawnBlast(x, y, precise) {
    if (!this.isEnabled()) return;
    if (precise) {
      // Surgical shaped charge: crisp cyan-white flash, tight dual geometric rings, fine hot sparks
      this.spawnFlash(x, y, 1.65, "rgba(232,253,255,0.85)", "rgba(130,232,255,0)", 0.12);
      this.spawnRing(x, y, 1.38, "#c2f6ff", 0.34, 3.2, false);
      this.spawnRing(x, y, 1.12, "#ffffff", 0.22, 1.6, true);
      this.spawnSparks(x, y, 22, 3.5, 10.5, ["#ffffff", "#a6edff", "#ffe59e"], Math.PI * 0.5, Math.PI * 2);
      this.spawnDustCloud(x, y, 6, 0.45, 1.4, 0.35, 0.75, false, 0.4, 0.75);
      this.addShake(4.8);
    } else {
      // Full Dynamite: warm amber flash, wide dual shockwave, embers, billowing soot & dust
      this.spawnFlash(x, y, 3.1, "rgba(255,244,210,0.88)", "rgba(255,142,64,0)", 0.17);
      this.spawnRing(x, y, 2.55, "#ffba75", 0.56, 3.8, false);
      this.spawnRing(x, y, 1.85, "#fff0c4", 0.32, 2.0, false);
      this.spawnSparks(x, y, 30, 3.8, 12.0, ["#fff6d4", "#ffbe63", "#ff7d47"], Math.PI * 0.5, Math.PI * 2);
      this.spawnDebris(x, y, "concrete", 10, 1.35);
      this.spawnDustCloud(x, y, 14, 0.85, 2.2, 0.55, 1.25, true, 0.65, 1.35);
      this.addShake(8.8, rand(-1.5, 1.5), 2.2);
    }
    this.cascadeEnergy = Math.min(1, this.cascadeEnergy + (precise ? 0.35 : 0.65));
  }

  spawnHazardPulse(x, y, kind) {
    if (!this.isEnabled()) return;
    if (this.hazards.length > 8) this.hazards.shift();
    this.hazards.push({ x, y, kind, age: 0, dur: 1.05 });
    this.spawnSparks(x, y, 10, 2.0, 5.5, ["#ff9e80", "#ff6b52", "#ffe0b2"], Math.PI * 0.5, Math.PI * 1.4);
    this.addShake(4.4, rand(-3.5, 3.5), 0.6);
  }

  // -------------------------------------------------------------------------
  // Unified Event Listener (forwarded read-only from window.__gameAudio.emit)
  // -------------------------------------------------------------------------

  onEvent(event, payload = {}) {
    if (event === "stageLoad") {
      this.clearScene();
      this.simActive = false;
      this.simPaused = false;
      this.displayRate = 0;
      this.targetRate = 0;
      this.lastBudgetLeft = null;
      if (this.isEnabled()) this.triggerWipe("site");
      this.triggerPortraitEntrance();
      return;
    }

    if (event === "enterGame") {
      this.stopTitleAmbient();
      if (this.isEnabled()) this.triggerWipe("enter");
      return;
    }

    if (event === "returnTitle") {
      this.clearScene();
      this.simActive = false;
      this.simPaused = false;
      if (this.isEnabled()) this.startTitleAmbient();
      return;
    }

    if (event === "editMode") {
      this.clearScene();
      this.simActive = false;
      this.simPaused = false;
      this.displayRate = 0;
      this.targetRate = 0;
      return;
    }

    if (event === "runStart") {
      this.clearScene();
      this.simActive = true;
      this.simPaused = false;
      this.displayRate = 0;
      this.targetRate = 0;
      // Visual startup rings on placed tools (Phase 3 highlight)
      if (this.isEnabled() && Array.isArray(payload.placedPoints)) {
        for (const pt of payload.placedPoints) {
          this.spawnRing(pt.x, pt.y, pt.isBurst ? 0.85 : 0.55, pt.isBurst ? "#ffbe76" : "#b8ecd7", 0.34, 2.2);
        }
      }
      return;
    }

    if (event === "pauseToggle") {
      this.simPaused = Boolean(payload.paused);
      return;
    }

    if (event === "toolPlace") {
      if (this.isEnabled() && payload.at) {
        const isBurst = payload.tool === "blast" || payload.tool === "precise";
        const col = payload.tool === "precise" ? "#a6edff" : isBurst ? "#ffa66f" : "#ffdb9c";
        this.spawnRing(payload.at.x, payload.at.y, isBurst ? 0.72 : 0.48, col, 0.28, 2.2);
        if (payload.tool === "cut") {
          this.spawnSparks(payload.at.x, payload.at.y, 5, 1.2, 3.0, ["#fff0c2", "#a6edff"], Math.PI / 2, Math.PI * 2);
        } else if (payload.tool === "weight") {
          this.spawnDustCloud(payload.at.x, payload.at.y, 3, 0.25, 0.7, 0.2, 0.38, false, 0.25, 0.48);
        }
      }
      this.pulseBudget("spend");
      return;
    }

    if (event === "toolRemove") {
      if (this.isEnabled() && payload.at) {
        this.spawnRing(payload.at.x, payload.at.y, 0.42, "#9be0c1", 0.22, 1.8, true);
      }
      this.pulseBudget("refund");
      return;
    }

    if (event === "simEvent") {
      if (!this.isEnabled()) return;
      const at = payload.at;
      const kind = payload.kind;
      if (!at) return;

      if (kind === "blast") {
        this.spawnBlast(at.x, at.y, false);
      } else if (kind === "precise") {
        this.spawnBlast(at.x, at.y, true);
      } else if (kind === "cut") {
        this.spawnCutShear(at.x, at.y);
      } else if (kind === "break") {
        this.recentBreaks++;
        const mat = payload.material || "wood";
        this.spawnDebris(at.x, at.y, mat, mat === "steel" ? 3 : 5, 0.85);
        if (mat === "steel") {
          this.spawnSparks(at.x, at.y, 7, 2.0, 5.5, ["#fff4c8", "#ffb35c"], Math.PI * 0.5, Math.PI * 1.6);
        } else {
          this.spawnDustCloud(at.x, at.y, 3, 0.24, 0.85, 0.22, 0.46, false, 0.35, 0.7);
        }
        this.cascadeEnergy = Math.min(1, this.cascadeEnergy + 0.14);
        this.addShake(1.2);
      } else if (kind === "weight") {
        const str = clamp((payload.impact || 100) / 260, 0.4, 1.4);
        this.spawnRing(at.x, at.y, 0.55 + str * 0.35, "#ffd08e", 0.28, 2.2);
        this.spawnDustCloud(at.x, at.y, 5, 0.35, 1.1 * str, 0.25, 0.52, false, 0.4, 0.8);
        this.addShake(2.4 * str, 0, 1.4 * str);
      } else if (kind === "pad") {
        const str = clamp((payload.impact || 100) / 260, 0.35, 1.2);
        this.cushions.push({ x: at.x, y: at.y, age: 0, dur: 0.34, str });
        this.spawnDustCloud(at.x, at.y, 4, 0.45, 0.65, 0.22, 0.44, true, 0.35, 0.7);
      } else if (kind === "jack") {
        this.spawnDustCloud(at.x, at.y, 2, 0.28, 0.6, 0.18, 0.32, false, 0.3, 0.55);
      } else if (kind === "wire") {
        this.spawnSparks(at.x, at.y, 3, 1.2, 3.2, ["#ffe2a6", "#ffaa5c"], Math.PI * 0.5, Math.PI * 1.4);
      } else if (kind === "neighborHit" || kind === "safeHit") {
        this.spawnHazardPulse(at.x, at.y, kind);
        this.pulseClientShock();
      }
      return;
    }

    if (event === "simImpact") {
      const imp = payload.impulse || 120;
      const norm = clamp((imp - 90) / 480, 0.15, 1.25);
      this.recentImpacts += norm;
      this.cascadeEnergy = Math.min(1, this.cascadeEnergy + norm * 0.16);

      if (!this.isEnabled() || !payload.at) return;
      const { x, y } = payload.at;
      const mat = payload.material || "concrete";

      // Ground-hugging dust billows + material debris
      const isGround = y < 0.75;
      const dustCount = isGround ? Math.round(3 + norm * 5) : Math.round(2 + norm * 2);
      this.spawnDustCloud(
        x,
        y,
        dustCount,
        isGround ? 0.48 + norm * 0.35 : 0.25,
        isGround ? 1.1 + norm * 1.2 : 0.7 + norm * 0.6,
        0.26,
        0.55 + norm * 0.45,
        false,
        0.55,
        1.1 + norm * 0.35
      );

      if (norm > 0.35) {
        this.spawnDebris(x, y, mat, Math.round(2 + norm * 4), 0.7 + norm * 0.5);
      }
      if (mat === "steel" && norm > 0.3) {
        this.spawnSparks(x, y, Math.round(3 + norm * 5), 1.8, 5.2, ["#fff5cc", "#ffb763"], Math.PI * 0.5, Math.PI * 1.5);
      }
      if (norm > 0.42) {
        this.addShake(norm * (isGround ? 3.8 : 2.1), 0, isGround ? norm * 1.5 : 0);
      }
      return;
    }

    if (event === "result") {
      this.simActive = false;
      this.simPaused = false;
      this.cascadeEnergy = 0;
      window.__gameAudio?.setRumbleLevel?.(0);
      if (this.isEnabled() && payload.success && payload.stars === 3) {
        this.spawnCelebrationGold();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Per-Frame Simulation State Sampling & Canvas Overlay Rendering
  // -------------------------------------------------------------------------

  stepFrame(stage, sim, renderer) {
    const now = performance.now();
    const rawDt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    const instFps = 1 / rawDt;
    this.fpsSmooth = this.fpsSmooth * 0.92 + instFps * 0.08;
    this.clock += rawDt;

    if (!this.isEnabled()) {
      window.__gameAudio?.setRumbleLevel?.(0);
      return;
    }

    const dt = this.simPaused ? 0 : rawDt;
    if (this.nearMissCooldown > 0) this.nearMissCooldown = Math.max(0, this.nearMissCooldown - dt);

    // Decay screen shake smoothly
    if (this.shakeAmp > 0) {
      this.shakePhase += dt;
      this.shakeAmp *= Math.exp(-10.5 * dt);
      this.shakeDirX *= Math.exp(-12 * dt);
      this.shakeDirY *= Math.exp(-12 * dt);
      if (this.shakeAmp < 0.08) this.shakeAmp = 0;
    }

    // Decay cascade energy & feed dynamic rumble to Audio Engine (Phase 2)
    if (sim && !sim.result && !this.simPaused) {
      const movingFactor = clamp((sim.moving?.length || 0) / 10, 0, 1);
      const targetCascade = Math.min(1, this.cascadeEnergy * Math.exp(-2.1 * dt) + movingFactor * 0.14 * dt);
      this.cascadeEnergy = targetCascade;

      // Track newly counted demolition parts for subtle gold highlight flash (Phase 3)
      let newlyCounted = 0;
      for (const part of sim.parts.values()) {
        if (part.counted && !this.prevCounted.has(part.data.id)) {
          this.prevCounted.add(part.data.id);
          this.goldFlashes.set(part.data.id, 0.38);
          newlyCounted++;
        }
      }
      if (newlyCounted >= 3) {
        this.cascadeEnergy = Math.min(1, this.cascadeEnergy + Math.min(0.45, newlyCounted * 0.09));
        // Wide ground dust billow along the collapsing lot
        this.spawnDustCloud(rand(-stage.width * 0.45, stage.width * 0.45), 0.25, 5, 1.4, 1.4, 0.5, 1.1, false, 0.7, 1.3);
      }

      // Near-miss safe shimmer: if fast debris lands near lot edge while assets remain undamaged
      if (this.nearMissCooldown <= 0 && stage.assets?.length && sim.damage === 0) {
        for (const part of sim.parts.values()) {
          const p = part.body.getPosition();
          const nearEdge = Math.abs(Math.abs(p.x) - stage.width) < 0.85 && p.y < 2.2;
          if (nearEdge && part.body.getLinearVelocity().length() > 1.4) {
            this.nearMissCooldown = 1.6;
            this.spawnRing(Math.sign(p.x) * stage.width, Math.max(0.5, p.y), 1.1, "#9ef0d0", 0.55, 2.2);
            break;
          }
        }
      }

      // Periodic hydraulic steam puffs for active jacks
      if (sim.time <= 2.4 && sim.jacks?.length && Math.random() < dt * 10) {
        for (const j of sim.jacks) {
          const pos = j.body.getPosition();
          this.spawnDustCloud(j.x + rand(-0.28, 0.28), pos.y, 1, 0.14, 0.55, 0.16, 0.28, false, 0.25, 0.48);
        }
      }

      // High-tension wire sparks
      if (sim.wires?.length && Math.random() < dt * 9) {
        for (const w of sim.wires) {
          if (w.tension > 420) {
            const p = w.body.getWorldPoint(w.local);
            this.spawnSparks(p.x, p.y, 2, 1.0, 2.6, ["#ffe3a8", "#ffad5c"], Math.PI * 0.5, Math.PI * 1.6);
          }
        }
      }

      // Feed dynamic rumble intensity to Web Audio engine
      const rumble = this.simPaused ? 0 : clamp(this.cascadeEnergy * 0.75 + movingFactor * 0.3, 0, 1);
      window.__gameAudio?.setRumbleLevel?.(rumble);
    } else {
      this.cascadeEnergy *= Math.exp(-3.5 * dt);
      window.__gameAudio?.setRumbleLevel?.(0);
    }

    // Update particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vx *= damp;
      p.vy = p.vy * damp - p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.kind === "splinter" || p.kind === "chunk") {
        p.angle += p.spin * dt;
        // Visual-only floor bounce at y = 0.04
        if (p.y < 0.04 && p.vy < 0) {
          p.y = 0.04;
          p.vy = -p.vy * 0.34;
          p.vx *= 0.68;
          p.spin *= 0.65;
        }
      } else if (p.kind === "spark" && p.y < 0.02 && p.vy < 0) {
        p.y = 0.02;
        p.vy = -p.vy * 0.4;
        p.vx *= 0.75;
      }
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      this.rings[i].age += dt;
      if (this.rings[i].age >= this.rings[i].dur) this.rings.splice(i, 1);
    }
    for (let i = this.flashes.length - 1; i >= 0; i--) {
      this.flashes[i].age += dt;
      if (this.flashes[i].age >= this.flashes[i].dur) this.flashes.splice(i, 1);
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i].age += dt;
      if (this.beams[i].age >= this.beams[i].dur) this.beams.splice(i, 1);
    }
    for (let i = this.cushions.length - 1; i >= 0; i--) {
      this.cushions[i].age += dt;
      if (this.cushions[i].age >= this.cushions[i].dur) this.cushions.splice(i, 1);
    }
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      this.hazards[i].age += dt;
      if (this.hazards[i].age >= this.hazards[i].dur) this.hazards.splice(i, 1);
    }
    for (const [id, rem] of this.goldFlashes) {
      if (rem - dt <= 0) this.goldFlashes.delete(id);
      else this.goldFlashes.set(id, rem - dt);
    }
  }

  renderOverlay(ctx, renderer, stage, sim, placedTools, activeTool) {
    if (!this.isEnabled()) return;
    const scale = renderer.scale;

    ctx.save();

    // 1. Edit-mode subtle live preview cues (Phase 3: fuse twinkle + animated wire arrows)
    if (!sim && Array.isArray(placedTools) && placedTools.length) {
      for (const item of placedTools) {
        if (item.tool === "blast" || item.tool === "precise") {
          const pt = stage.points.find((p) => p.id === item.target) || stage.joints.find((j) => j.id === item.target);
          if (pt) {
            const sp = renderer.xy(pt);
            const pulse = 0.5 + 0.5 * Math.sin(this.clock * (item.tool === "precise" ? 9 : 6));
            ctx.fillStyle = item.tool === "precise" ? `rgba(166,237,255,${0.25 + pulse * 0.55})` : `rgba(255,180,96,${0.25 + pulse * 0.55})`;
            ctx.beginPath();
            ctx.arc(sp.x, sp.y - 10, 2.2 + pulse * 1.8, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }

    // 2. Simulation live tool overlays (wire twang, jack hydraulic glow, falling air-wake, newly counted gold flash)
    if (sim) {
      // Falling beam subtle air-wake trails
      if (!this.isReduced()) {
        ctx.lineCap = "round";
        for (const part of sim.parts.values()) {
          const vel = part.body.getLinearVelocity();
          const speed = vel.length();
          if (speed > 4.2 && part.data.kind !== "furniture") {
            const pos = part.body.getPosition();
            const p1 = renderer.xy(pos);
            const p2 = renderer.xy({ x: pos.x - vel.x * 0.055, y: pos.y - vel.y * 0.055 });
            const alpha = clamp((speed - 4.2) / 10, 0, 0.24);
            ctx.strokeStyle = `rgba(248,236,214,${alpha})`;
            ctx.lineWidth = Math.max(1.5, Math.min(5, part.data.w * scale * 0.12));
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
          // Brief golden rim flash when a member first transitions to counted
          const flashRem = this.goldFlashes.get(part.data.id);
          if (flashRem) {
            const alpha = (flashRem / 0.38) * 0.55;
            renderer.rectangle(part.data, part.body.getPosition(), part.body.getAngle(), `rgba(255,222,138,${alpha})`, 2.2);
          }
        }
      }

      // Wire tension twang vibration
      for (const w of sim.wires || []) {
        if (w.tension > 90) {
          const a = renderer.xy(w.anchor);
          const b = renderer.xy(w.body.getWorldPoint(w.local));
          const midX = (a.x + b.x) * 0.5;
          const midY = (a.y + b.y) * 0.5;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const nx = -dy / len;
          const ny = dx / len;
          const vib = Math.sin(this.clock * 58) * clamp(w.tension / 650, 0.8, 3.6);
          ctx.strokeStyle = "rgba(255,214,148,0.68)";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.quadraticCurveTo(midX + nx * vib, midY + ny * vib, b.x, b.y);
          ctx.stroke();
        }
      }

      // Jack hydraulic lift highlight pulse
      if (sim.time <= 2.45) {
        for (const j of sim.jacks || []) {
          const top = renderer.xy(j.body.getPosition());
          const pulse = 0.5 + 0.5 * Math.sin(this.clock * 18);
          ctx.strokeStyle = `rgba(255,226,158,${0.45 + pulse * 0.4})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(top.x - 7, top.y - 4 - pulse * 5);
          ctx.lineTo(top.x, top.y - 10 - pulse * 5);
          ctx.lineTo(top.x + 7, top.y - 4 - pulse * 5);
          ctx.stroke();
        }
      }
    }

    // 3. Soft dust clouds (back layer, low opacity to preserve full readability)
    for (const p of this.particles) {
      if (p.kind !== "dust") continue;
      const t = p.age / p.life;
      const fade = t < 0.18 ? t / 0.18 : 1 - (t - 0.18) / 0.82;
      const a = Math.max(0, p.alpha * fade);
      if (a < 0.008) continue;
      const sp = renderer.xy(p);
      const r = (p.size + p.grow * t) * scale;
      const sprite = p.warm ? this.dustWarmSprite : this.dustSprite;
      if (sprite) {
        ctx.globalAlpha = a;
        ctx.drawImage(sprite, sp.x - r, sp.y - r, r * 2, r * 2);
      } else {
        ctx.fillStyle = p.warm ? `rgba(245,198,148,${a})` : `rgba(222,206,184,${a})`;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // 4. Cushion rebound ripples
    for (const c of this.cushions) {
      const t = c.age / c.dur;
      const sp = renderer.xy(c);
      const rx = (0.55 + t * 0.9 * c.str) * scale;
      const ry = (0.16 + t * 0.24) * scale;
      ctx.strokeStyle = `rgba(244,207,140,${(1 - t) * 0.72})`;
      ctx.lineWidth = 2.2 * (1 - t * 0.5);
      ctx.beginPath();
      ctx.ellipse(sp.x, sp.y, rx, ry, 0, Math.PI, Math.PI * 2);
      ctx.stroke();
    }

    // 5. Localized explosive radial flashes
    for (const f of this.flashes) {
      const t = f.age / f.dur;
      const sp = renderer.xy(f);
      const rad = Math.max(8, f.radius * scale * (0.45 + easeOutExpo(t) * 0.7));
      const grad = ctx.createRadialGradient(sp.x, sp.y, 1, sp.x, sp.y, rad);
      grad.addColorStop(0, f.innerColor);
      grad.addColorStop(1, f.outerColor);
      ctx.globalAlpha = 1 - t;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // 6. Shockwave & placement rings
    for (const r of this.rings) {
      const t = r.age / r.dur;
      const sp = renderer.xy(r);
      const rad = Math.max(2, r.maxRadius * scale * easeOutCubic(t));
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(0.8, r.lineWidth * (1 - t * 0.65));
      if (r.dashed) ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, rad, 0, Math.PI * 2);
      ctx.stroke();
      if (r.dashed) ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;

    // 7. Cutter shear lines
    for (const b of this.beams) {
      const t = b.age / b.dur;
      const sp = renderer.xy(b);
      const half = b.len * scale * (0.5 + t * 0.6);
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 3 * (1 - t);
      ctx.beginPath();
      ctx.moveTo(sp.x - Math.cos(b.ang) * half, sp.y - Math.sin(b.ang) * half);
      ctx.lineTo(sp.x + Math.cos(b.ang) * half, sp.y + Math.sin(b.ang) * half);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 8. Foreground visual-only debris chunks, wood splinters, and metallic sparks
    for (const p of this.particles) {
      if (p.kind === "dust") continue;
      const t = p.age / p.life;
      const alpha = p.alpha * (1 - t * t);
      if (alpha < 0.02) continue;
      const sp = renderer.xy(p);
      ctx.globalAlpha = alpha;
      if (p.kind === "spark") {
        const tailX = sp.x - p.vx * 0.025 * scale;
        const tailY = sp.y + p.vy * 0.025 * scale;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y);
        ctx.lineTo(tailX, tailY);
        ctx.stroke();
      } else {
        const w = Math.max(2, p.w * scale);
        const h = Math.max(1.5, p.h * scale);
        ctx.save();
        ctx.translate(sp.x, sp.y);
        ctx.rotate(-p.angle);
        ctx.fillStyle = p.color;
        ctx.fillRect(-w * 0.5, -h * 0.5, w, h);
        ctx.restore();
      }
    }
    ctx.globalAlpha = 1;

    // 9. Industrial hazard beacon pulses on protected asset hits (Phase 3)
    for (const hz of this.hazards) {
      const t = hz.age / hz.dur;
      const sp = renderer.xy(hz);
      const r = (14 + t * 34);
      const alpha = (1 - t) * 0.9;
      ctx.strokeStyle = `rgba(255,112,78,${alpha})`;
      ctx.lineWidth = 2.6;
      // Construction warning corner brackets
      const b = 12 + t * 14;
      const l = 7;
      ctx.beginPath();
      ctx.moveTo(sp.x - b, sp.y - b + l); ctx.lineTo(sp.x - b, sp.y - b); ctx.lineTo(sp.x - b + l, sp.y - b);
      ctx.moveTo(sp.x + b - l, sp.y - b); ctx.lineTo(sp.x + b, sp.y - b); ctx.lineTo(sp.x + b, sp.y - b + l);
      ctx.moveTo(sp.x - b, sp.y + b - l); ctx.lineTo(sp.x - b, sp.y + b); ctx.lineTo(sp.x - b + l, sp.y + b);
      ctx.moveTo(sp.x + b - l, sp.y + b); ctx.lineTo(sp.x + b, sp.y + b); ctx.lineTo(sp.x + b, sp.y + b - l);
      ctx.stroke();
      ctx.strokeStyle = `rgba(255,188,104,${alpha * 0.7})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 10. Subtle cascade edge vignette during peak multi-beam collapse (Phase 3)
    if (!this.isReduced() && this.cascadeEnergy > 0.35 && sim && !sim.result) {
      const intensity = clamp((this.cascadeEnergy - 0.35) / 0.65, 0, 1) * 0.18;
      const cx = renderer.w * 0.5;
      const cy = renderer.h * 0.5;
      const rad = Math.hypot(cx, cy);
      const grad = ctx.createRadialGradient(cx, cy, rad * 0.48, cx, cy, rad);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, `rgba(24,18,12,${intensity})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, renderer.w, renderer.h);
    }

    ctx.restore();
  }

  // Phase 3 Edit-Mode Preview Helpers (called only when vfx is enabled)
  drawHazardBox(ctx, renderer, box) {
    if (!this.isEnabled()) return;
    const p = renderer.xy(box);
    const w = box.w * renderer.scale;
    const h = box.h * renderer.scale;
    const pulse = 0.5 + 0.5 * Math.sin(this.clock * 10);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-("angle" in box ? box.angle : 0));
    // Pulsing industrial warning stripe clip inside protected asset bounds
    ctx.beginPath();
    ctx.rect(-w * 0.5, -h * 0.5, w, h);
    ctx.clip();
    ctx.strokeStyle = `rgba(255, 146, 118, ${0.22 + pulse * 0.28})`;
    ctx.lineWidth = 4;
    const step = 12;
    const shift = (this.clock * 26) % step;
    for (let x = -w - h; x < w + h; x += step) {
      ctx.beginPath();
      ctx.moveTo(x + shift, -h);
      ctx.lineTo(x + shift - h, h);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawLinkMotion(ctx, renderer, anchor, target, tool, highlighted) {
    if (!this.isEnabled() || this.isReduced()) return;
    const a = renderer.xy(anchor);
    const b = renderer.xy(target);
    // Wire pulls target -> anchor; Jack lifts anchor -> target
    const from = tool === "wire" ? b : a;
    const to = tool === "wire" ? a : b;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 18) return;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const t = (this.clock * 0.95) % 1;
    const count = len > 75 ? 2 : 1;

    ctx.save();
    ctx.strokeStyle = highlighted ? "rgba(255,245,190,0.92)" : "rgba(255,205,134,0.72)";
    ctx.lineWidth = highlighted ? 2.2 : 1.7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = 0; i < count; i++) {
      const f = (t + i / count) % 1;
      const cx = from.x + dx * f;
      const cy = from.y + dy * f;
      const sz = highlighted ? 5.5 : 4.2;
      ctx.beginPath();
      ctx.moveTo(cx - ux * sz + nx * sz * 0.78, cy - uy * sz + ny * sz * 0.78);
      ctx.lineTo(cx + ux * sz * 0.4, cy + uy * sz * 0.4);
      ctx.lineTo(cx - ux * sz - nx * sz * 0.78, cy - uy * sz - ny * sz * 0.78);
      ctx.stroke();
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // UI Polish Helpers (Phase 2 & 3 — Strictly non-destructive CSS classes)
  // -------------------------------------------------------------------------

  pulseClass(el, className) {
    if (!el || !this.isEnabled()) return;
    el.classList.remove(className);
    // Force single reflow so animation replays cleanly
    void el.offsetWidth;
    el.classList.add(className);
  }

  pulseBudget(kind) {
    if (!this.isEnabled()) return;
    const cls = kind === "refund" ? "vfx-budget-refund" : "vfx-budget-spend";
    this.pulseClass(document.getElementById("budget"), cls);
    this.pulseClass(document.getElementById("panel-budget"), cls);
  }

  syncRateDisplay(actualRate, goal, mode) {
    const rateEl = document.getElementById("rate");
    const panelRateEl = document.getElementById("panel-rate");
    const rateChip = rateEl?.closest(".chip");
    if (!rateEl || !panelRateEl) return;

    if (!this.isEnabled() || mode !== "running") {
      if (this.rateRaf) {
        cancelAnimationFrame(this.rateRaf);
        this.rateRaf = 0;
      }
      this.displayRate = actualRate;
      this.targetRate = actualRate;
      rateEl.textContent = `${actualRate}%`;
      panelRateEl.innerHTML = `${actualRate}<small>%</small>`;
      if (rateChip) rateChip.dataset.goalMet = String(actualRate >= goal && mode !== "edit");
      return;
    }

    // Detect big rate jump (>= 14% jump in one update) for subtle surge emphasis (no new text!)
    const delta = actualRate - this.lastRate;
    this.lastRate = actualRate;
    if (delta >= 14) {
      this.pulseClass(rateChip, "vfx-rate-surge");
    }

    // Detect crossing goal threshold for celebratory pop
    const metNow = actualRate >= goal;
    if (rateChip) rateChip.dataset.goalMet = String(metNow);
    if (metNow && !this.goalReached) {
      this.goalReached = true;
      this.pulseClass(rateChip, "vfx-goal-pop");
      this.pulseClass(panelRateEl, "vfx-goal-pop");
      window.__gameAudio?.playSE?.("goalMet");
    }

    // Smooth visual count-up toward actualRate (single guarded rAF loop)
    this.targetRate = actualRate;
    if (!this.rateRaf) {
      const step = () => {
        this.rateRaf = 0;
        if (!this.simActive || !this.isEnabled()) return;
        const diff = this.targetRate - this.displayRate;
        if (Math.abs(diff) <= 0.6) {
          this.displayRate = this.targetRate;
        } else {
          this.displayRate += diff * 0.34;
          this.rateRaf = requestAnimationFrame(step);
        }
        const shown = Math.round(this.displayRate);
        rateEl.textContent = `${shown}%`;
        panelRateEl.innerHTML = `${shown}<small>%</small>`;
      };
      step();
    }
  }

  triggerPortraitEntrance() {
    if (!this.isEnabled()) return;
    this.pulseClass(document.getElementById("client-portrait"), "vfx-portrait-in");
    this.pulseClass(document.getElementById("client-line"), "vfx-quote-in");
  }

  pulseClientShock() {
    if (!this.isEnabled()) return;
    this.pulseClass(document.getElementById("client-portrait"), "vfx-portrait-shock");
    this.pulseClass(document.getElementById("hud-protection"), "vfx-alert-flash");
  }

  onStoryLine(speaker, text) {
    if (!this.isEnabled()) return;
    const box = document.querySelector("#story-player .story-box");
    const spEl = document.getElementById("story-speaker");
    const lnEl = document.getElementById("story-line");
    if (!box) return;
    const isGen = speaker.includes("ゲン") || speaker.includes("Gen");
    const isMiki = speaker.includes("ミキ") || speaker.includes("Miki");
    box.dataset.speakerRole = isGen ? "gen" : isMiki ? "miki" : "other";
    this.pulseClass(spEl, "vfx-story-speaker-in");
    this.pulseClass(lnEl, "vfx-story-line-in");
    // Subtle comedic punch bounce on emphatic existing lines (without modifying any text!)
    const emphatic = /[！!？?]{1,}/.test(text || "");
    if (isGen && emphatic && !this.isReduced()) {
      this.pulseClass(box, "vfx-story-punch");
    }
  }

  onGuideStep() {
    if (!this.isEnabled()) return;
    this.pulseClass(document.getElementById("quick-guide"), "vfx-guide-pop");
  }

  triggerWipe(kind = "site") {
    if (!this.isEnabled() || this.isReduced() || typeof document === "undefined") return;
    let el = document.getElementById("vfx-wipe");
    if (!el) {
      el = document.createElement("div");
      el.id = "vfx-wipe";
      el.className = "vfx-wipe";
      el.setAttribute("aria-hidden", "true");
      (document.getElementById("game-stage") || document.body).append(el);
    }
    el.dataset.kind = kind;
    this.pulseClass(el, "vfx-wipe-active");
  }

  spawnCelebrationGold() {
    if (!this.isEnabled() || this.isReduced() || typeof document === "undefined") return;
    let host = document.getElementById("vfx-confetti");
    if (!host) {
      host = document.createElement("div");
      host.id = "vfx-confetti";
      host.className = "vfx-confetti";
      host.setAttribute("aria-hidden", "true");
      (document.getElementById("game-stage") || document.body).append(host);
    }
    host.replaceChildren();
    const colors = ["#ffd37d", "#f7b35f", "#fff2cc", "#7bc9a6", "#e6964c"];
    const count = this.isMobile ? 18 : 30;
    for (let i = 0; i < count; i++) {
      const flake = document.createElement("i");
      flake.style.left = `${rand(18, 82)}%`;
      flake.style.background = pick(colors);
      flake.style.setProperty("--dx", `${rand(-130, 130)}px`);
      flake.style.setProperty("--rot", `${rand(-360, 360)}deg`);
      flake.style.animationDelay = `${rand(0, 0.42)}s`;
      flake.style.animationDuration = `${rand(1.1, 1.8)}s`;
      host.append(flake);
    }
    window.setTimeout(() => {
      if (host.parentNode) host.replaceChildren();
    }, 2300);
  }

  // -------------------------------------------------------------------------
  // Title Screen Subtle Ambient Dust Motes (Phase 3)
  // -------------------------------------------------------------------------

  mountTitleAmbient() {
    if (typeof document === "undefined") return;
    const titleArt = document.querySelector("#title-screen .title-art");
    if (!titleArt || document.getElementById("title-vfx-canvas")) return;
    const canvas = document.createElement("canvas");
    canvas.id = "title-vfx-canvas";
    canvas.className = "title-vfx-canvas";
    canvas.setAttribute("aria-hidden", "true");
    titleArt.append(canvas);
    this.titleCanvas = canvas;
    this.titleCtx = canvas.getContext("2d");

    const count = this.isMobile ? 16 : 26;
    this.titleMotes = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: rand(1.1, 2.8),
      vx: rand(0.008, 0.022),
      vy: rand(-0.012, -0.004),
      phase: rand(0, Math.PI * 2),
      alpha: rand(0.18, 0.48),
    }));

    if (this.isEnabled() && !document.getElementById("title-screen")?.hidden) {
      this.startTitleAmbient();
    }
  }

  startTitleAmbient() {
    if (!this.isEnabled() || this.isReduced() || !this.titleCanvas || this.titleRaf) return;
    const tick = () => {
      const titleScreen = document.getElementById("title-screen");
      if (!this.isEnabled() || this.isReduced() || !titleScreen || titleScreen.hidden) {
        this.stopTitleAmbient();
        return;
      }
      const w = Math.max(1, Math.round(this.titleCanvas.clientWidth || 1216));
      const h = Math.max(1, Math.round(this.titleCanvas.clientHeight || 684));
      if (this.titleCanvas.width !== w || this.titleCanvas.height !== h) {
        this.titleCanvas.width = w;
        this.titleCanvas.height = h;
      }
      const ctx = this.titleCtx;
      if (ctx) {
        ctx.clearRect(0, 0, w, h);
        const t = performance.now() * 0.001;
        for (const m of this.titleMotes) {
          m.x = (m.x + m.vx * 0.016) % 1;
          m.y = (m.y + m.vy * 0.016 + 1) % 1;
          const a = m.alpha * (0.65 + 0.35 * Math.sin(t * 2.1 + m.phase));
          ctx.fillStyle = `rgba(255,232,190,${a})`;
          ctx.beginPath();
          ctx.arc(m.x * w, m.y * h, m.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      this.titleRaf = requestAnimationFrame(tick);
    };
    this.titleRaf = requestAnimationFrame(tick);
  }

  stopTitleAmbient() {
    if (this.titleRaf) {
      cancelAnimationFrame(this.titleRaf);
      this.titleRaf = 0;
    }
    if (this.titleCtx && this.titleCanvas) {
      this.titleCtx.clearRect(0, 0, this.titleCanvas.width, this.titleCanvas.height);
    }
  }
}

const vfx = new GameVfxEngine();
window.__gameVfx = vfx;

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => vfx.mountTitleAmbient());
} else {
  vfx.mountTitleAmbient();
}
