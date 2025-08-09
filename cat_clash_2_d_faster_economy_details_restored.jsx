import React, { useEffect, useMemo, useRef, useState } from "react";
import { Play, Pause, RotateCcw, Zap } from "lucide-react";

// ------------------------------------------------------------
// Cat Clash 2D — faster income + per‑unit visual details
// ------------------------------------------------------------
// • Money trickle increased for a snappier economy.
// • Each unit now has a small, readable visual detail:
//   - Basic Cat: whiskers
//   - Ninja Cat: headband + ribbon
//   - Healer Cat: nurse cap with cross
//   - Doggo: floppy ear + eye spot
//   - Snake: forked tongue + scales dots
//   - Hippo: two square teeth + tiny ears
// ------------------------------------------------------------

type Side = "cats" | "enemies";

type UnitKind = "basic" | "ninja" | "healer" | "doggo" | "snake" | "hippo";

interface UnitConfig {
  kind: UnitKind;
  maxHp: number;
  atk: number;
  speed: number; // world px per second
  range: number; // starts hitting within this distance
  atkCd: number; // attack cooldown (ms)
  heal?: number; // healer amount (optional)
  radius: number; // for collision/size in px
}

interface Actor extends UnitConfig {
  id: string;
  side: Side;
  lane: number; // 0..2
  x: number; // world position
  y: number; // render y (from lane)
  hp: number;
  cd: number; // current attack cd (ms)
  stunnedMs: number; // remaining stun time
}

const RNG = () => Math.random().toString(36).slice(2, 8);

// --- World constants -------------------------------------------------
const LANES_Y = [110, 195, 280];
const WORLD_W = 960; // canvas logical width
const WORLD_H = 360; // canvas logical height
const LEFT_BASE_X = 60;
const RIGHT_BASE_X = WORLD_W - 60;
const BASE_HP_MAX = 120;

const CATS: Record<Exclude<UnitKind, "doggo" | "snake" | "hippo">, UnitConfig> = {
  basic: { kind: "basic", maxHp: 50, atk: 8, speed: 42, range: 20, atkCd: 750, radius: 16 },
  ninja: { kind: "ninja", maxHp: 36, atk: 11, speed: 56, range: 20, atkCd: 650, radius: 16 },
  healer: { kind: "healer", maxHp: 34, atk: 0, speed: 46, range: 36, atkCd: 900, heal: 7, radius: 16 },
};

const ENEMIES: Record<"doggo" | "snake" | "hippo", UnitConfig> = {
  doggo: { kind: "doggo", maxHp: 46, atk: 7, speed: 44, range: 18, atkCd: 780, radius: 16 },
  snake: { kind: "snake", maxHp: 32, atk: 10, speed: 60, range: 18, atkCd: 700, radius: 14 },
  hippo: { kind: "hippo", maxHp: 80, atk: 8, speed: 32, range: 22, atkCd: 820, radius: 18 },
};

const COSTS: Record<keyof typeof CATS, number> = { basic: 30, ninja: 40, healer: 35 };
const MONEY_MAX = 200;
// ★ Faster economy
const MONEY_TRICKLE_PER_SEC = 14; // was 6

// Cannon
const CANNON_COOLDOWN_MS = 9000;
const CANNON_DMG = 10;
const CANNON_STUN_MS = 900;

// Enemy wave timings
const WAVE_MIN_GAP_MS = 1400;
const WAVE_MAX_GAP_MS = 2800;

// Utility
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function makeActor(side: Side, kind: UnitKind, lane: number, x: number): Actor {
  const cfg = (side === "cats" ? CATS[kind as keyof typeof CATS] : ENEMIES[kind as keyof typeof ENEMIES]) as UnitConfig;
  return {
    id: `${side}-${kind}-${RNG()}`,
    side,
    lane,
    x,
    y: LANES_Y[lane],
    hp: cfg.maxHp,
    cd: 0,
    stunnedMs: 0,
    ...cfg,
  };
}

function drawFace(ctx: CanvasRenderingContext2D, side: Side, r: number) {
  ctx.save();
  // eyes
  ctx.fillStyle = "#000";
  ctx.beginPath();
  ctx.arc(-r * 0.35, -r * 0.1, r * 0.12, 0, Math.PI * 2);
  ctx.arc(r * 0.35, -r * 0.1, r * 0.12, 0, Math.PI * 2);
  ctx.fill();
  // mouth/nose
  if (side === "cats") {
    ctx.fillRect(-r * 0.3, r * 0.15, r * 0.6, r * 0.1);
    // ears
    ctx.lineWidth = 4;
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#000";
    ctx.beginPath();
    ctx.moveTo(-r * 0.6, -r * 0.9);
    ctx.lineTo(-r * 0.3, -r * 0.4);
    ctx.lineTo(-r * 0.1, -r * 0.9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(r * 0.6, -r * 0.9);
    ctx.lineTo(r * 0.3, -r * 0.4);
    ctx.lineTo(r * 0.1, -r * 0.9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.fillRect(-r * 0.08, r * 0.0, r * 0.16, r * 0.28);
  }
  ctx.restore();
}

function drawBlob(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawHpBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, pct: number) {
  ctx.save();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#000";
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  // @ts-ignore - roundRect supported on modern canvases
  ctx.roundRect(x, y, w, h, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#000";
  ctx.beginPath();
  // @ts-ignore
  ctx.roundRect(x + 2, y + 2, (w - 4) * pct, h - 4, 4);
  ctx.fill();
  ctx.restore();
}

// New: tiny per‑unit visuals
function drawUnitDetails(ctx: CanvasRenderingContext2D, u: Actor) {
  const r = u.radius;
  ctx.save();
  ctx.translate(u.x, u.y);
  ctx.fillStyle = "#000";
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 3;
  switch (u.kind) {
    case "basic": {
      // whiskers
      ctx.beginPath();
      ctx.moveTo(-r * 0.55, r * 0.15); ctx.lineTo(-r * 0.85, r * 0.1);
      ctx.moveTo(-r * 0.55, r * 0.25); ctx.lineTo(-r * 0.85, r * 0.25);
      ctx.moveTo(r * 0.55, r * 0.15); ctx.lineTo(r * 0.85, r * 0.1);
      ctx.moveTo(r * 0.55, r * 0.25); ctx.lineTo(r * 0.85, r * 0.25);
      ctx.stroke();
      break;
    }
    case "ninja": {
      // headband
      ctx.fillRect(-r * 0.9, -r * 0.2, r * 1.8, r * 0.18);
      // ribbon tails
      ctx.beginPath();
      ctx.moveTo(r * 0.4, -r * 0.25);
      ctx.lineTo(r * 0.95, -r * 0.55);
      ctx.lineTo(r * 0.6, -r * 0.2);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "healer": {
      // nurse cap
      ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000";
      // @ts-ignore
      ctx.roundRect(-r * 0.5, -r * 1.05, r * 1.0, r * 0.35, 6);
      ctx.fill(); ctx.stroke();
      // cross
      ctx.fillStyle = "#000";
      ctx.fillRect(-r * 0.08, -r * 0.98, r * 0.16, r * 0.22);
      ctx.fillRect(-r * 0.22, -r * 0.90, r * 0.44, r * 0.12);
      break;
    }
    case "doggo": {
      // floppy ear
      ctx.beginPath();
      ctx.moveTo(-r * 0.7, -r * 0.7);
      ctx.quadraticCurveTo(-r, -r * 0.2, -r * 0.5, 0);
      ctx.lineWidth = 4; ctx.stroke();
      // eye spot
      ctx.fillStyle = "#000";
      ctx.globalAlpha = 0.15;
      ctx.beginPath(); ctx.arc(-r * 0.35, -r * 0.1, r * 0.32, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
      break;
    }
    case "snake": {
      // forked tongue
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, r * 0.25); ctx.lineTo(0, r * 0.6);
      ctx.moveTo(0, r * 0.6); ctx.lineTo(-r * 0.1, r * 0.7);
      ctx.moveTo(0, r * 0.6); ctx.lineTo(r * 0.1, r * 0.7);
      ctx.stroke();
      // little "scales" dots
      ctx.globalAlpha = 0.25; for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.arc(i * r * 0.18, 0, r * 0.06, 0, Math.PI * 2); ctx.fill(); } ctx.globalAlpha = 1;
      break;
    }
    case "hippo": {
      // ears
      ctx.beginPath();
      ctx.arc(-r * 0.6, -r * 0.9, r * 0.15, 0, Math.PI * 2);
      ctx.arc(r * 0.6, -r * 0.9, r * 0.15, 0, Math.PI * 2);
      ctx.fill();
      // teeth
      ctx.fillRect(-r * 0.15, r * 0.28, r * 0.12, r * 0.18);
      ctx.fillRect(r * 0.03, r * 0.28, r * 0.12, r * 0.18);
      break;
    }
  }
  ctx.restore();
}

function useRaf(callback: (dtMs: number) => void, running: boolean) {
  const last = useRef<number | null>(null);
  const rafId = useRef<number | null>(null);
  useEffect(() => {
    if (!running) { last.current = null; if (rafId.current) cancelAnimationFrame(rafId.current); return; }
    const loop = (t: number) => {
      const prev = last.current ?? t;
      last.current = t;
      callback(t - prev);
      rafId.current = requestAnimationFrame(loop);
    };
    rafId.current = requestAnimationFrame(loop);
    return () => { if (rafId.current) cancelAnimationFrame(rafId.current); };
  }, [running, callback]);
}

export default function CatClash2D_FastDetails() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState<1 | 2 | 4>(1);
  const [lane, setLane] = useState(1);
  const [money, setMoney] = useState(60);
  const [catsBase, setCatsBase] = useState(BASE_HP_MAX);
  const [enemiesBase, setEnemiesBase] = useState(BASE_HP_MAX);
  const [log, setLog] = useState<string[]>([]);
  const [cannonAt, setCannonAt] = useState(0);

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

  const unitsRef = useRef<Actor[]>([]);
  const enemyTimerRef = useRef<number>(randRange(WAVE_MIN_GAP_MS, WAVE_MAX_GAP_MS));

  function resetGame() {
    unitsRef.current = [];
    setMoney(60);
    setCatsBase(BASE_HP_MAX);
    setEnemiesBase(BASE_HP_MAX);
    setLog([]);
    setCannonAt(0);
    enemyTimerRef.current = randRange(WAVE_MIN_GAP_MS, WAVE_MAX_GAP_MS);
  }

  // --- Spawning ------------------------------------------------------
  function spawnCat(kind: keyof typeof CATS) {
    const cost = COSTS[kind];
    if (money < cost) { pushLog(`Not enough money for ${kind.toUpperCase()} ($${Math.floor(money)}/${cost})`); return; }
    setMoney((m) => m - cost);
    const x = LEFT_BASE_X + 28;
    const a = makeActor("cats", kind, lane, x);
    unitsRef.current.push(a);
    pushLog(`Spawned ${kind.toUpperCase()} in lane ${lane + 1}`);
  }

  function enemyAutoSpawn() {
    // simple weighted pick
    const roll = Math.random();
    const kind: UnitKind = roll < 0.5 ? "doggo" : roll < 0.8 ? "snake" : "hippo";
    const laneIdx = Math.floor(Math.random() * 3);
    const x = RIGHT_BASE_X - 28;
    const a = makeActor("enemies", kind, laneIdx, x);
    unitsRef.current.push(a);
  }

  // --- Helpers -------------------------------------------------------
  function pushLog(s: string) { setLog((prev) => [s, ...prev].slice(0, 24)); }

  const cannonReady = useMemo(() => Date.now() - cannonAt >= CANNON_COOLDOWN_MS, [cannonAt]);
  const cannonPct = useMemo(() => clamp(((Date.now() - cannonAt) / CANNON_COOLDOWN_MS), 0, 1), [cannonAt]);
  useEffect(() => { const t = setInterval(() => { /* force re-render for cannon bar */ setMoney((m) => m); }, 150); return () => clearInterval(t); }, []);

  function fireCannon() {
    if (!cannonReady) return;
    setCannonAt(Date.now());
    pushLog("Cat Cannon: ZAP!");
    unitsRef.current.forEach((u) => {
      if (u.side === "enemies") {
        u.hp -= CANNON_DMG;
        u.stunnedMs = Math.max(u.stunnedMs, CANNON_STUN_MS);
        u.x += 8; // tiny knockback
      }
    });
  }

  // --- Game update loop ---------------------------------------------
  useRaf((dtMs) => {
    const dt = (dtMs / 1000) * speed; // seconds scaled by speed

    // income (faster)
    setMoney((m) => clamp(m + MONEY_TRICKLE_PER_SEC * dt, 0, MONEY_MAX));

    // enemy wave timer
    enemyTimerRef.current -= dtMs;
    if (enemyTimerRef.current <= 0) {
      enemyAutoSpawn();
      enemyTimerRef.current = randRange(WAVE_MIN_GAP_MS, WAVE_MAX_GAP_MS);
    }

    // update actors
    const us = unitsRef.current;
    // sort by lane then x for stable combat resolution
    us.sort((a, b) => a.lane - b.lane || a.x - b.x);

    for (const u of us) {
      // reduce stun/attack cooldown
      u.stunnedMs = Math.max(0, u.stunnedMs - dtMs);
      u.cd = Math.max(0, u.cd - dtMs);

      // find nearest opponent in same lane
      const opps = us.filter((o) => o.side !== u.side && o.lane === u.lane);
      let blocker: Actor | undefined = undefined;
      if (opps.length) {
        if (u.side === "cats") blocker = opps.find((o) => o.x > u.x - 1);
        else blocker = [...opps].reverse().find((o) => o.x < u.x + 1);
        // ensure actually closest ahead
        if (blocker) {
          const dir = u.side === "cats" ? 1 : -1;
          if (dir === 1 && blocker.x < u.x) blocker = undefined;
          if (dir === -1 && blocker.x > u.x) blocker = undefined;
        }
      }

      const dir = u.side === "cats" ? 1 : -1;
      let moving = true;

      // attack base if in range
      if (u.side === "cats") {
        const distBase = RIGHT_BASE_X - u.x;
        if (distBase <= u.range + 10) {
          moving = false;
          if (u.cd === 0 && u.stunnedMs === 0) {
            setEnemiesBase((hp) => Math.max(0, hp - u.atk));
            u.cd = u.atkCd;
          }
        }
      } else {
        const distBase = u.x - LEFT_BASE_X;
        if (distBase <= u.range + 10) {
          moving = false;
          if (u.cd === 0 && u.stunnedMs === 0) {
            setCatsBase((hp) => Math.max(0, hp - u.atk));
            u.cd = u.atkCd;
          }
        }
      }

      // attack enemies if close
      if (blocker) {
        const gap = Math.abs(blocker.x - u.x) - (u.radius + blocker.radius);
        if (gap <= u.range) {
          moving = false;
          if (u.cd === 0 && u.stunnedMs === 0) {
            if (u.heal && u.side === "cats") {
              // healer heals lowest friendly in lane
              const friends = us.filter((f) => f.side === "cats" && f.lane === u.lane);
              const target = friends.sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp)[0];
              if (target) target.hp = Math.min(target.maxHp, target.hp + u.heal);
            } else {
              blocker.hp -= u.atk;
            }
            // ninja 15% extra strike
            if (u.kind === "ninja" && Math.random() < 0.15) blocker.hp -= Math.ceil(u.atk * 0.7);
            u.cd = u.atkCd;
          }
        }
      }

      if (moving && u.stunnedMs === 0) u.x += u.speed * dt * dir;
    }

    // clean up dead units
    for (let i = us.length - 1; i >= 0; i--) {
      if (us[i].hp <= 0) us.splice(i, 1);
    }

    // draw
    const c = canvasRef.current; if (!c) return;
    const ctx = c.getContext("2d"); if (!ctx) return;
    // Hi-DPI
    const cssW = c.clientWidth || WORLD_W; const cssH = c.clientHeight || WORLD_H;
    c.width = Math.floor(cssW * dpr); c.height = Math.floor(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // background
    ctx.fillStyle = "#fff7dc"; ctx.fillRect(0, 0, cssW, cssH);
    // light scribble
    ctx.globalAlpha = 0.08; ctx.strokeStyle = "#000"; ctx.lineWidth = 1;
    for (let x = 0; x < cssW; x += 16) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 8, cssH); ctx.stroke(); }
    ctx.globalAlpha = 1;

    // ground
    ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 4;
    ctx.fillRect(0, cssH - 60, cssW, 60); ctx.strokeRect(0, cssH - 60, cssW, 60);

    // lanes dotted
    ctx.setLineDash([6, 8]); ctx.beginPath();
    LANES_Y.forEach((y) => { ctx.moveTo(0, y); ctx.lineTo(cssW, y); });
    ctx.stroke(); ctx.setLineDash([]);

    // bases
    const drawBase = (x: number, cat: boolean) => {
      ctx.save(); ctx.translate(x - 24, cssH - 60 - 80);
      ctx.fillStyle = "#fff"; ctx.strokeStyle = "#000"; ctx.lineWidth = 4; ctx.beginPath();
      // @ts-ignore
      ctx.roundRect(0, 0, 48, 80, 16); ctx.fill(); ctx.stroke();
      ctx.translate(24, 28); drawFace(ctx, cat ? "cats" : "enemies", 12); ctx.restore();
    };
    drawBase(LEFT_BASE_X, true); drawBase(RIGHT_BASE_X, false);

    // units
    for (const u of us) {
      drawBlob(ctx, u.x, u.y, u.radius);
      drawFace(ctx, u.side, u.radius);
      drawUnitDetails(ctx, u);
      const pct = clamp(u.hp / u.maxHp, 0, 1);
      drawHpBar(ctx, u.x - 22, u.y + u.radius + 6, 44, 8, pct);
    }

    // victory/defeat check
    if (enemiesBase <= 0 || catsBase <= 0) {
      setRunning(false);
    }
  }, running);

  // --- UI helpers ----------------------------------------------------
  function moneyPct() { return Math.round((money / MONEY_MAX) * 100); }
  function randRange(a: number, b: number) { return Math.floor(Math.random() * (b - a + 1)) + a; }

  // reset on mount
  useEffect(() => { resetGame(); }, []);

  return (
    <div className="mx-auto max-w-5xl p-4">
      {/* Header */}
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-full border-4 border-black bg-white shadow-[4px_4px_0_0_rgba(0,0,0,1)]">
            <span className="h-3 w-3 rounded-full bg-black" />
          </div>
          <div>
            <h1 className="-mb-0.5 text-2xl font-black uppercase tracking-wider">Cat Clash 2D</h1>
            <div className="text-[11px] font-extrabold uppercase tracking-widest">faster economy + details</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setRunning((r) => !r)} className="rounded-xl border-4 border-black bg-white px-3 py-1 font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] active:translate-x-0.5 active:translate-y-0.5 active:shadow-[2px_2px_0_0_rgba(0,0,0,1)]">
            {running ? <Pause className="inline h-4 w-4" /> : <Play className="inline h-4 w-4" />} {running ? "Pause" : "Play"}
          </button>
          <button onClick={() => { resetGame(); setRunning(true); }} className="rounded-xl border-4 border-black bg-white px-3 py-1 font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] active:translate-x-0.5 active:translate-y-0.5 active:shadow-[2px_2px_0_0_rgba(0,0,0,1)]">
            <RotateCcw className="inline h-4 w-4" /> Reset
          </button>
        </div>
      </div>

      {/* Canvas */}
      <div className="relative mb-2 rounded-2xl border-4 border-black bg-[#fff7dc] shadow-[10px_10px_0_0_rgba(0,0,0,1)]">
        <canvas ref={canvasRef} style={{ width: "100%", height: 360 }} />
        {/* Bases HP */}
        <div className="pointer-events-none absolute left-2 top-2 flex gap-2">
          <div className="rounded-xl border-4 border-black bg-white px-2 py-1 text-xs font-black">Base HP {Math.ceil(catsBase)}/{BASE_HP_MAX}</div>
        </div>
        <div className="pointer-events-none absolute right-2 top-2 flex gap-2">
          <div className="rounded-xl border-4 border-black bg-white px-2 py-1 text-xs font-black">Enemy HP {Math.ceil(enemiesBase)}/{BASE_HP_MAX}</div>
        </div>
      </div>

      {/* Wallet + Speed + Lane + Cannon */}
      <div className="mb-3 grid grid-cols-1 gap-2 md:grid-cols-4">
        <div className="flex items-center gap-2">
          <div className="rounded-xl border-4 border-black bg-white px-3 py-1 text-sm font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)]">$ {Math.floor(money)}</div>
          <div className="h-4 w-full max-w-[220px] rounded-full border-2 border-black bg-white">
            <div className="h-full rounded-full bg-black" style={{ width: `${moneyPct()}%` }} />
          </div>
        </div>
        <div className="flex items-center gap-2 md:justify-center">
          <span className="text-xs font-black">Speed</span>
          {[1,2,4].map((s) => (
            <button key={s} onClick={() => setSpeed(s as 1|2|4)} className={`rounded-xl border-4 border-black px-3 py-1 text-xs font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] ${speed===s?"bg-[#ffe489]":"bg-white"}`}>x{s}</button>
          ))}
        </div>
        <div className="flex items-center gap-2 md:justify-center">
          <span className="text-xs font-black">Lane</span>
          {[0,1,2].map((i) => (
            <button key={i} onClick={() => setLane(i)} className={`rounded-xl border-4 border-black px-3 py-1 text-xs font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] ${lane===i?"bg-[#ffe489]":"bg-white"}`}>{i+1}</button>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2">
          <button onClick={fireCannon} className="relative flex h-10 w-10 items-center justify-center rounded-xl border-4 border-black bg-white font-black shadow-[4px_4px_0_0_rgba(0,0,0,1)] active:translate-x-0.5 active:translate-y-0.5 active:shadow-[2px_2px_0_0_rgba(0,0,0,1)]">
            <div className="absolute inset-0 rounded-xl" style={{ background: `conic-gradient(#000 ${cannonPct*360}deg, transparent 0)`, WebkitMask: "radial-gradient(transparent 45%, black 46%)", mask: "radial-gradient(transparent 45%, black 46%)", opacity: 0.2 }} />
            <Zap className="h-4 w-4" />
          </button>
          <span className="text-xs font-black">Cannon</span>
        </div>
      </div>

      {/* Capsules */}
      <div className="mb-3 grid grid-cols-3 gap-2">
        {([
          { key: "basic", label: "Basic", cost: COSTS.basic },
          { key: "healer", label: "Healer", cost: COSTS.healer },
          { key: "ninja", label: "Ninja", cost: COSTS.ninja },
        ] as const).map(({ key, label, cost }) => (
          <button key={key}
            onClick={() => spawnCat(key)}
            className="group flex h-16 items-center gap-2 rounded-2xl border-4 border-black bg-white px-3 shadow-[6px_6px_0_0_rgba(0,0,0,1)] active:translate-x-1 active:translate-y-1 active:shadow-[2px_2px_0_0_rgba(0,0,0,1)]"
          >
            <div className="relative h-12 w-12">
              <div className="absolute inset-0 rounded-full border-4 border-black bg-[#fff7dc]" />
              <div className="absolute inset-0 flex items-center justify-center">
                {/* tiny icon gets a hint of each class */}
                {key === "basic" && (
                  <div className="relative h-6 w-6">
                    <div className="absolute inset-0 rounded-full border-2 border-black bg-white" />
                    <div className="absolute left-1/2 top-[55%] h-0.5 w-4 -translate-x-1/2 bg-black" />
                  </div>
                )}
                {key === "healer" && (
                  <div className="relative h-6 w-6">
                    <div className="absolute inset-0 rounded-full border-2 border-black bg-white" />
                    <div className="absolute left-1/2 top-0 h-1.5 w-4 -translate-x-1/2 rounded bg-white ring-2 ring-black" />
                    <div className="absolute left-1/2 top-1 h-0.5 w-3 -translate-x-1/2 bg-black" />
                    <div className="absolute left-1/2 top-2 h-0.5 w-2 -translate-x-1/2 bg-black" />
                  </div>
                )}
                {key === "ninja" && (
                  <div className="relative h-6 w-6">
                    <div className="absolute inset-0 rounded-full border-2 border-black bg-white" />
                    <div className="absolute left-0 right-0 top-[35%] h-1 bg-black" />
                    <div className="absolute right-0 top-[25%] h-2 w-2 rotate-45 bg-black" />
                  </div>
                )}
              </div>
            </div>
            <div className="flex-1">
              <div className="text-sm font-black uppercase">{label}</div>
              <div className="text-[10px] font-extrabold opacity-70">Cost {cost}</div>
            </div>
          </button>
        ))}
      </div>

      {/* Log */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-2xl border-4 border-black bg-white p-3 shadow-[8px_8px_0_0_rgba(0,0,0,1)]">
          <div className="mb-2 text-sm font-black uppercase tracking-wide">Tips</div>
          <ul className="list-disc pl-5 text-sm text-slate-800">
            <li>Economy is faster now. Spend to keep lanes flowing.</li>
            <li>Healer prioritizes the weakest friendly in its lane.</li>
            <li>Cat Cannon damages + briefly stuns all enemies.</li>
            <li>Win by breaking the enemy base. Lose if they break yours.</li>
          </ul>
        </div>
        <div className="rounded-2xl border-4 border-black bg-white p-3 shadow-[8px_8px_0_0_rgba(0,0,0,1)]">
          <div className="mb-2 text-sm font-black uppercase tracking-wide">Battle Log</div>
          <ul className="max-h-48 space-y-1 overflow-auto pr-2 text-sm">
            {log.length === 0 && <li className="text-slate-700">Ready when you are! Spawn cats and watch them march.</li>}
            {log.map((e, i) => (<li key={i} className="font-mono">• {e}</li>))}
          </ul>
        </div>
      </div>

      <footer className="mt-6 text-center text-[11px] font-semibold text-slate-700">
        Homage to the lane‑pushing vibe — entirely original art & code. Want unit upgrades or stage scrolling next?
      </footer>
    </div>
  );
}
