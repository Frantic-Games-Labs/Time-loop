import { useCallback, useEffect, useRef, useState } from "react";
import { gameAudio } from "./audio";
import { LOOP_TICKS, WORLD_HEIGHT, WORLD_WIDTH } from "./levels";
import type {
  GameSettings,
  HazardDef,
  InputState,
  LevelDef,
  LevelResult,
  PlatformDef,
  RecordedFrame,
  Recording,
  Rect,
  CrateDef,
} from "./types";

type GameProps = {
  level: LevelDef;
  settings: GameSettings;
  onExit: () => void;
  onComplete: (result: LevelResult) => void;
  onNextLevel?: () => void;
};

type Actor = {
  x: number;
  y: number;
  px: number;
  py: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  facing: -1 | 1;
  grounded: boolean;
  wasGrounded: boolean;
  coyote: number;
  jumpBuffer: number;
  standingOn: string | null;
  carrying: string | null;
  squash: number;
};

type CrateState = CrateDef & {
  px: number;
  py: number;
  vx: number;
  vy: number;
  grounded: boolean;
  carriedByPlayer: boolean;
};

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
};

type Runtime = {
  player: Actor;
  recordings: Recording[];
  currentFrames: RecordedFrame[];
  loopTick: number;
  totalTicks: number;
  deaths: number;
  switchExpiry: Record<string, number>;
  plates: Record<string, boolean>;
  doors: Record<string, number>;
  doorWasOpen: Record<string, boolean>;
  particles: Particle[];
  shake: number;
  flash: number;
  paused: boolean;
  gameOver: boolean;
  completed: boolean;
  result: LevelResult | null;
  prevJump: boolean;
  prevInteract: boolean;
  lastStep: number;
  hintStage: number;
  camera: number;
  cameraVelocity: number;
  crates: CrateState[];
};

type HudState = {
  timer: number;
  loop: number;
  clones: number;
  score: number;
  activeSignals: string[];
  objective: string;
  carrying: boolean;
};

const PLAYER_W = 28;
const PLAYER_H = 42;
const FIXED_STEP = 1000 / 60;
// Slightly tighter than the world width, so puzzles stay readable while the
// player remains large enough to track at a glance.
const VIEW_W = 1420;
const VIEW_H = (VIEW_W * WORLD_HEIGHT) / WORLD_WIDTH;
const VIEW_OFFSET_Y = -(VIEW_H - WORLD_HEIGHT) / 2;
const GHOST_COLORS = ["#b67cff", "#ff68ca", "#6f9dff", "#54e5dd", "#d899ff", "#ff9edc"];

const emptyInput = (): InputState => ({ left: false, right: false, jump: false, interact: false });

function makeActor(level: LevelDef): Actor {
  return {
    x: level.spawn.x,
    y: level.spawn.y,
    px: level.spawn.x,
    py: level.spawn.y,
    w: PLAYER_W,
    h: PLAYER_H,
    vx: 0,
    vy: 0,
    facing: 1,
    grounded: true,
    wasGrounded: true,
    coyote: 7,
    jumpBuffer: 0,
    standingOn: null,
    carrying: null,
    squash: 0,
  };
}

function makeRuntime(level: LevelDef): Runtime {
  const doors = Object.fromEntries(level.doors.map((door) => [door.id, 0]));
  return {
    player: makeActor(level),
    recordings: [],
    currentFrames: [],
    loopTick: 0,
    totalTicks: 0,
    deaths: 0,
    switchExpiry: {},
    plates: {},
    doors,
    doorWasOpen: Object.fromEntries(level.doors.map((door) => [door.id, false])),
    particles: [],
    shake: 0,
    flash: 0,
    paused: false,
    gameOver: false,
    completed: false,
    result: null,
    prevJump: false,
    prevInteract: false,
    lastStep: 0,
    hintStage: 0,
    camera: 0,
    cameraVelocity: 0,
    crates: resetCrates(level),
  };
}

function resetCrates(level: LevelDef): CrateState[] {
  return (level.crates ?? []).map((crate) => ({
    ...crate,
    px: crate.x,
    py: crate.y,
    vx: 0,
    vy: 0,
    grounded: false,
    carriedByPlayer: false,
  }));
}

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function overlap(a: Rect, b: Rect) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function approach(value: number, target: number, amount: number) {
  if (value < target) return Math.min(value + amount, target);
  return Math.max(value - amount, target);
}

function platformAt(platform: PlatformDef, tick: number): PlatformDef {
  if (!platform.moving) return platform;
  const phase = ((tick + (platform.moving.phase ?? 0)) / platform.moving.period) * Math.PI * 2;
  const offset = Math.sin(phase) * platform.moving.distance;
  return {
    ...platform,
    x: platform.x + (platform.moving.axis === "x" ? offset : 0),
    y: platform.y + (platform.moving.axis === "y" ? offset : 0),
  };
}

function hazardAt(hazard: HazardDef, tick: number): HazardDef {
  if (!hazard.moving) return hazard;
  const phase = ((tick + (hazard.moving.phase ?? 0)) / hazard.moving.period) * Math.PI * 2;
  const offset = Math.sin(phase) * hazard.moving.distance;
  return {
    ...hazard,
    x: hazard.x + (hazard.moving.axis === "x" ? offset : 0),
    y: hazard.y + (hazard.moving.axis === "y" ? offset : 0),
  };
}

function frameRect(frame: RecordedFrame): Rect {
  return { x: frame.x, y: frame.y, w: PLAYER_W, h: PLAYER_H };
}

function getFrame(recording: Recording, tick: number) {
  if (!recording.frames.length) return null;
  return recording.frames[Math.min(tick, recording.frames.length - 1)];
}

function triggerActive(id: string, runtime: Runtime) {
  return Boolean(runtime.plates[id]) || (runtime.switchExpiry[id] ?? 0) > runtime.loopTick;
}

function scoreFor(runtime: Runtime, level: LevelDef) {
  const loopPenalty = Math.max(0, runtime.recordings.length + 1 - level.parLoops) * 850;
  const timePenalty = Math.floor(runtime.totalTicks / 60) * 18;
  return Math.max(500, 12000 + level.id * 1200 - loopPenalty - runtime.deaths * 500 - timePenalty);
}

function spawnParticles(runtime: Runtime, x: number, y: number, color: string, count: number, force = 2.5) {
  for (let i = 0; i < count; i += 1) {
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.5;
    const speed = force * (0.45 + Math.random() * 0.8);
    runtime.particles.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 0.5,
      life: 22 + Math.random() * 22,
      maxLife: 44,
      size: 1.5 + Math.random() * 3.5,
      color,
    });
  }
  if (runtime.particles.length > 180) runtime.particles.splice(0, runtime.particles.length - 180);
}

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds % 1) * 100);
  return `${minutes}:${secs.toString().padStart(2, "0")}.${hundredths.toString().padStart(2, "0")}`;
}

export default function Game({ level, settings, onExit, onComplete, onNextLevel }: GameProps) {
  const levelWidth = level.width ?? WORLD_WIDTH;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<Runtime>(makeRuntime(level));
  const inputRef = useRef<InputState>(emptyInput());
  const requestRef = useRef({ commit: false, retry: false });
  const [paused, setPaused] = useState(false);
  const [gameOver, setGameOver] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [showHint, setShowHint] = useState(false);
  const [hud, setHud] = useState<HudState>({
    timer: 20,
    loop: 1,
    clones: 0,
    score: 12000 + level.id * 1200,
    activeSignals: [],
    objective: level.objective,
    carrying: false,
  });

  const syncHud = useCallback(() => {
    const runtime = runtimeRef.current;
    const activeSignals = [
      ...level.plates.filter((plate) => runtime.plates[plate.id]).map((plate) => plate.label),
      ...level.switches.filter((node) => triggerActive(node.id, runtime)).map((node) => node.label),
    ];
    setHud({
      timer: Math.max(0, (LOOP_TICKS - runtime.loopTick) / 60),
      loop: runtime.recordings.length + 1,
      clones: runtime.recordings.length,
      score: scoreFor(runtime, level),
      activeSignals,
      objective: level.objective,
      carrying: Boolean(runtime.player.carrying),
    });
  }, [level]);

  const resetEnvironment = useCallback((runtime: Runtime) => {
    runtime.switchExpiry = {};
    runtime.plates = {};
    runtime.doors = Object.fromEntries(level.doors.map((door) => [door.id, 0]));
    runtime.doorWasOpen = Object.fromEntries(level.doors.map((door) => [door.id, false]));
    runtime.player = makeActor(level);
    runtime.loopTick = 0;
    runtime.currentFrames = [];
    runtime.prevJump = false;
    runtime.prevInteract = false;
    runtime.camera = Math.max(
      0,
      Math.min(Math.max(0, levelWidth - VIEW_W), level.spawn.x + PLAYER_W / 2 - VIEW_W / 2 + 78),
    );
    runtime.cameraVelocity = 0;
    runtime.crates = resetCrates(level);
    inputRef.current = emptyInput();
  }, [level, levelWidth]);

  const commitLoop = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime.paused || runtime.gameOver || runtime.completed || runtime.currentFrames.length < 2) return;
    const recording: Recording = { id: Date.now() + runtime.totalTicks, frames: [...runtime.currentFrames] };
    runtime.recordings.push(recording);
    if (runtime.recordings.length > level.maxClones) runtime.recordings.shift();
    spawnParticles(runtime, runtime.player.x + PLAYER_W / 2, runtime.player.y + PLAYER_H / 2, "#ae79ff", 28, 4.2);
    runtime.flash = 1;
    runtime.shake = settings.shake ? 8 : 0;
    resetEnvironment(runtime);
    gameAudio.play("loop");
    syncHud();
  }, [level.maxClones, resetEnvironment, settings.shake, syncHud]);

  const retryLoop = useCallback(() => {
    const runtime = runtimeRef.current;
    runtime.deaths += runtime.gameOver ? 1 : 0;
    runtime.gameOver = false;
    runtime.paused = false;
    setGameOver(false);
    setPaused(false);
    resetEnvironment(runtime);
    runtime.flash = 0.45;
    gameAudio.play("ui");
    syncHud();
  }, [resetEnvironment, syncHud]);

  const restartLevel = useCallback(() => {
    runtimeRef.current = makeRuntime(level);
    inputRef.current = emptyInput();
    setGameOver(false);
    setPaused(false);
    setCompleted(false);
    setShowHint(false);
    gameAudio.play("ui");
    syncHud();
  }, [level, syncHud]);

  const togglePause = useCallback(() => {
    const runtime = runtimeRef.current;
    if (runtime.gameOver || runtime.completed) return;
    runtime.paused = !runtime.paused;
    setPaused(runtime.paused);
    gameAudio.play("ui");
  }, []);

  useEffect(() => {
    gameAudio.start(settings);
    gameAudio.configure(settings);
  }, [settings]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (["arrowleft", "arrowright", "arrowup", " "].includes(key)) event.preventDefault();
      if (key === "a" || key === "arrowleft") inputRef.current.left = true;
      if (key === "d" || key === "arrowright") inputRef.current.right = true;
      if (key === "w" || key === "arrowup" || key === " ") inputRef.current.jump = true;
      if (key === "e" || key === "f") inputRef.current.interact = true;
      if (key === "q" && !event.repeat) requestRef.current.commit = true;
      if (key === "r" && !event.repeat) requestRef.current.retry = true;
      if (key === "escape" && !event.repeat) togglePause();
      if (key === "enter" && runtimeRef.current.gameOver) retryLoop();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === "a" || key === "arrowleft") inputRef.current.left = false;
      if (key === "d" || key === "arrowright") inputRef.current.right = false;
      if (key === "w" || key === "arrowup" || key === " ") inputRef.current.jump = false;
      if (key === "e" || key === "f") inputRef.current.interact = false;
    };
    window.addEventListener("keydown", onKeyDown, { passive: false });
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [retryLoop, togglePause]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let animationFrame = 0;
    let last = performance.now();
    let accumulator = 0;

    const getPlatformRects = (runtime: Runtime) => level.platforms.map((platform) => platformAt(platform, runtime.loopTick));

    const interactWithSwitches = (runtime: Runtime, frame: Rect) => {
      level.switches.forEach((node) => {
        const centerX = frame.x + frame.w / 2;
        const nodeX = node.x + node.w / 2;
        const near = Math.abs(centerX - nodeX) < 70 && frame.y + frame.h > node.y - 34 && frame.y < node.y + node.h + 30;
        if (!near) return;
        const wasActive = triggerActive(node.id, runtime);
        runtime.switchExpiry[node.id] = node.timedTicks ? runtime.loopTick + node.timedTicks : Number.POSITIVE_INFINITY;
        if (!wasActive) {
          spawnParticles(runtime, node.x + node.w / 2, node.y + node.h / 2, "#5ff5ea", 20, 3.1);
          runtime.shake = settings.shake ? Math.max(runtime.shake, 2.5) : 0;
          gameAudio.play("switch");
        }
      });
    };

    const updateCrates = (runtime: Runtime) => {
      const solids: Rect[] = [
        ...getPlatformRects(runtime),
        ...level.doors.filter((door) => (runtime.doors[door.id] ?? 0) < 0.78),
      ];
      const temporalSupports: Rect[] = [
        ...runtime.recordings
          .map((recording) => getFrame(recording, runtime.loopTick))
          .filter(Boolean)
          .map((frame) => frameRect(frame as RecordedFrame)),
        ...runtime.recordings.flatMap((recording) =>
          getFrame(recording, runtime.loopTick)?.crates.filter((crate) => !crate.carried) ?? [],
        ),
      ];
      runtime.crates.forEach((crate) => {
        if (crate.carriedByPlayer) {
          crate.x = runtime.player.x + runtime.player.w / 2 + runtime.player.facing * 23 - crate.w / 2;
          crate.y = runtime.player.y + 5;
          crate.vx = runtime.player.vx;
          crate.vy = runtime.player.vy;
          return;
        }
        const previousY = crate.y;
        crate.vy = Math.min(14, crate.vy + 0.58);
        crate.x += crate.vx;
        crate.vx *= crate.grounded ? 0.82 : 0.985;
        solids.forEach((solid) => {
          if (!overlap(crate, solid)) return;
          if (crate.vx > 0) crate.x = solid.x - crate.w;
          else if (crate.vx < 0) crate.x = solid.x + solid.w;
          crate.vx *= -0.15;
        });
        crate.y += crate.vy;
        crate.grounded = false;
        solids.forEach((solid) => {
          if (!overlap(crate, solid)) return;
          if (crate.vy >= 0 && previousY + crate.h <= solid.y + Math.max(3, crate.vy)) {
            crate.y = solid.y - crate.h;
            if (crate.vy > 5) {
              spawnParticles(runtime, crate.x + crate.w / 2, crate.y + crate.h, "#e4b868", 6, 1.3);
              gameAudio.play("land");
            }
            crate.vy = 0;
            crate.grounded = true;
          } else if (crate.vy < 0) {
            crate.y = solid.y + solid.h;
            crate.vy *= -0.2;
          }
        });
        temporalSupports.forEach((support) => {
          const horizontalOverlap = crate.x + 4 < support.x + support.w && crate.x + crate.w - 4 > support.x;
          const previousBottom = previousY + crate.h;
          if (horizontalOverlap && crate.vy >= 0 && previousBottom <= support.y + Math.max(8, crate.vy + 2)
            && crate.y + crate.h >= support.y - 2) {
            crate.y = support.y - crate.h;
            crate.vy = 0;
            crate.grounded = true;
          }
        });
        if (Math.abs(crate.vx) + Math.abs(crate.vy) > 3) {
          level.switches.forEach((node) => {
            if (!overlap(crate, node)) return;
            const wasActive = triggerActive(node.id, runtime);
            runtime.switchExpiry[node.id] = node.timedTicks ? runtime.loopTick + node.timedTicks : Number.POSITIVE_INFINITY;
            crate.vx *= -0.35;
            crate.vy = -2.5;
            if (!wasActive) {
              spawnParticles(runtime, node.x + node.w / 2, node.y + node.h / 2, "#f7c76e", 18, 3);
              gameAudio.play("switch");
            }
          });
        }
        if (crate.y > WORLD_HEIGHT + 80) {
          const origin = level.crates?.find((entry) => entry.id === crate.id);
          if (origin) Object.assign(crate, origin, { vx: 0, vy: 0, grounded: false, carriedByPlayer: false });
        }
      });
    };

    const useCrate = (runtime: Runtime) => {
      const player = runtime.player;
      if (player.carrying) {
        const crate = runtime.crates.find((entry) => entry.id === player.carrying);
        if (crate) {
          crate.carriedByPlayer = false;
          crate.x = player.x + player.w / 2 + player.facing * 28 - crate.w / 2;
          crate.y = player.y + 4;
          crate.vx = player.facing * 9.5 + player.vx * 0.5;
          crate.vy = -7.4;
          spawnParticles(runtime, crate.x + crate.w / 2, crate.y + crate.h / 2, "#f5c772", 10, 2);
          gameAudio.play("throw");
        }
        player.carrying = null;
        return true;
      }
      const nearest = runtime.crates
        .filter((crate) => !crate.carriedByPlayer)
        .map((crate) => ({
          crate,
          distance: Math.hypot(
            crate.x + crate.w / 2 - (player.x + player.w / 2),
            crate.y + crate.h / 2 - (player.y + player.h / 2),
          ),
        }))
        .filter((entry) => entry.distance < 62)
        .sort((a, b) => a.distance - b.distance)[0]?.crate;
      if (!nearest) return false;
      nearest.carriedByPlayer = true;
      nearest.vx = 0;
      nearest.vy = 0;
      player.carrying = nearest.id;
      spawnParticles(runtime, nearest.x + nearest.w / 2, nearest.y + nearest.h / 2, "#f5c772", 10, 1.8);
      gameAudio.play("pickup");
      return true;
    };

    const resolvePlayerPhysics = (runtime: Runtime) => {
      const player = runtime.player;
      const input = inputRef.current;
      const currentPlatforms = getPlatformRects(runtime);
      const previousPlatforms = level.platforms.map((platform) => platformAt(platform, Math.max(0, runtime.loopTick - 1)));
      const ghostSurfaces = runtime.recordings
        .map((recording) => ({
          id: `ghost-${recording.id}`,
          previous: getFrame(recording, Math.max(0, runtime.loopTick - 1)),
          current: getFrame(recording, runtime.loopTick),
        }))
        .filter((surface): surface is typeof surface & { previous: RecordedFrame; current: RecordedFrame } =>
          Boolean(surface.previous && surface.current),
        );

      if (player.standingOn) {
        if (player.standingOn.startsWith("ghost-")) {
          const surface = ghostSurfaces.find((candidate) => candidate.id === player.standingOn);
          if (surface) {
            player.x += surface.current.x - surface.previous.x;
            player.y += surface.current.y - surface.previous.y;
          }
        } else {
          const index = level.platforms.findIndex((platform, platformIndex) => (platform.id ?? `platform-${platformIndex}`) === player.standingOn);
          if (index >= 0) {
            player.x += currentPlatforms[index].x - previousPlatforms[index].x;
            player.y += currentPlatforms[index].y - previousPlatforms[index].y;
          }
        }
      }

      const direction = Number(input.right) - Number(input.left);
      // Turning is faster than accelerating from rest, which is what makes
      // platformers feel responsive rather than slippery.
      const turning = direction !== 0 && Math.sign(player.vx) !== 0 && Math.sign(player.vx) !== direction;
      const acceleration = (player.grounded ? 1.42 : 0.88) * (turning ? 1.9 : 1);
      const deceleration = player.grounded ? 1.7 : 0.34;
      const carrySpeed = player.carrying ? 5.4 : 6.35;
      player.vx = approach(player.vx, direction * carrySpeed, direction ? acceleration : deceleration);
      if (direction) player.facing = direction < 0 ? -1 : 1;

      const jumpPressed = input.jump && !runtime.prevJump;
      if (jumpPressed) player.jumpBuffer = 8;
      else player.jumpBuffer = Math.max(0, player.jumpBuffer - 1);
      player.coyote = player.grounded ? 7 : Math.max(0, player.coyote - 1);

      if (player.jumpBuffer > 0 && player.coyote > 0) {
        player.vy = player.carrying ? -11.45 : -12.4;
        player.grounded = false;
        player.coyote = 0;
        player.jumpBuffer = 0;
        player.standingOn = null;
        player.squash = -0.5;
        spawnParticles(runtime, player.x + player.w / 2, player.y + player.h, "#65eee5", 9, 1.8);
        gameAudio.play("jump");
      }
      // Variable jump height
      if (!input.jump && player.vy < -4.4) player.vy += 0.68;
      // Reduced gravity at the apex gives precise air control and a readable arc.
      const atApex = Math.abs(player.vy) < 2.6 && !player.grounded;
      const gravity = atApex ? 0.46 : player.vy > 0 ? 0.7 : 0.62;
      player.vy = Math.min(15.5, player.vy + gravity);
      player.squash *= 0.82;

      const colliders: Array<PlatformDef & { collisionId: string }> = currentPlatforms.map((platform, index) => ({
        ...platform,
        collisionId: platform.id ?? `platform-${index}`,
      }));
      level.doors.forEach((door) => {
        if ((runtime.doors[door.id] ?? 0) < 0.78) colliders.push({ ...door, collisionId: door.id });
      });

      player.x += player.vx;
      colliders.forEach((rect) => {
        if (!overlap(player, rect)) return;
        if (player.vx > 0) player.x = rect.x - player.w;
        else if (player.vx < 0) player.x = rect.x + rect.w;
        player.vx = 0;
      });
      player.x = Math.max(0, Math.min(levelWidth - player.w, player.x));

      player.wasGrounded = player.grounded;
      const priorStanding = player.standingOn;
      const landingSpeed = player.vy;
      player.grounded = false;
      player.standingOn = null;
      const previousY = player.y;
      player.y += player.vy;
      colliders.forEach((rect) => {
        if (!overlap(player, rect)) return;
        const previousBottom = previousY + player.h;
        const previousTop = previousY;
        if (player.vy >= 0 && previousBottom <= rect.y + Math.max(2, player.vy)) {
          player.y = rect.y - player.h;
          player.vy = 0;
          player.grounded = true;
          player.standingOn = rect.collisionId.startsWith("platform") || level.platforms.some((platform) => platform.id === rect.collisionId)
            ? rect.collisionId
            : null;
        } else if (player.vy < 0 && previousTop >= rect.y + rect.h - 2) {
          player.y = rect.y + rect.h;
          player.vy = 0;
        }
      });

      // Echoes are one-way temporal platforms: the present player can land on
      // and ride their shoulders/heads, including during a recorded jump.
      // They never block horizontal movement, so the player can pass through
      // an echo from the side and choose to leap from it at the apex.
      ghostSurfaces.forEach((surface) => {
        const ghost = surface.current;
        const horizontalOverlap = player.x + 6 < ghost.x + PLAYER_W && player.x + player.w - 6 > ghost.x;
        const previousBottom = previousY + player.h;
        const wasRiding = priorStanding === surface.id;
        const fallingOnto = player.vy >= -1.5
          && previousBottom <= ghost.y + Math.max(12, player.vy + 4)
          && player.y + player.h >= ghost.y - 8;
        if (horizontalOverlap && (wasRiding || fallingOnto)) {
          player.y = ghost.y - player.h;
          player.vy = 0;
          player.grounded = true;
          player.standingOn = surface.id;
        }
      });

      const crateSurfaces = [
        ...runtime.crates.filter((crate) => !crate.carriedByPlayer),
        ...runtime.recordings.flatMap((recording) => getFrame(recording, runtime.loopTick)?.crates.filter((crate) => !crate.carried) ?? []),
      ];
      crateSurfaces.forEach((crate) => {
        const horizontalOverlap = player.x + 5 < crate.x + crate.w && player.x + player.w - 5 > crate.x;
        const previousBottom = previousY + player.h;
        const fallingOnto = player.vy >= 0 && previousBottom <= crate.y + Math.max(7, player.vy + 2);
        if (horizontalOverlap && fallingOnto && player.y + player.h >= crate.y - 2) {
          player.y = crate.y - player.h;
          player.vy = 0;
          player.grounded = true;
          player.standingOn = `crate-${crate.id}`;
        }
      });

      if (!player.wasGrounded && player.grounded) {
        const fallSpeed = Math.abs(landingSpeed);
        const impact = Math.min(5, fallSpeed * 0.2 + 1.2);
        player.squash = Math.min(0.85, fallSpeed * 0.055);
        spawnParticles(
          runtime,
          player.x + player.w / 2,
          player.y + player.h,
          "#9dc4c2",
          Math.round(5 + fallSpeed * 0.7),
          1.2 + fallSpeed * 0.1,
        );
        runtime.shake = settings.shake ? Math.max(runtime.shake, impact) : 0;
        gameAudio.play("land");
      }
      if (player.grounded && Math.abs(player.vx) > 2.2 && runtime.totalTicks - runtime.lastStep > 15) {
        runtime.lastStep = runtime.totalTicks;
        gameAudio.play("step");
      }
      runtime.prevJump = input.jump;
    };

    const step = () => {
      const runtime = runtimeRef.current;
      if (runtime.paused || runtime.gameOver || runtime.completed) return;
      if (requestRef.current.retry) {
        requestRef.current.retry = false;
        retryLoop();
        return;
      }
      if (requestRef.current.commit) {
        requestRef.current.commit = false;
        commitLoop();
        return;
      }

      runtime.player.px = runtime.player.x;
      runtime.player.py = runtime.player.y;
      runtime.crates.forEach((crate) => {
        crate.px = crate.x;
        crate.py = crate.y;
      });

      updateCrates(runtime);
      resolvePlayerPhysics(runtime);
      runtime.crates.forEach((crate) => {
        if (!crate.carriedByPlayer) return;
        crate.x = runtime.player.x + runtime.player.w / 2 + runtime.player.facing * 23 - crate.w / 2;
        crate.y = runtime.player.y + 5;
      });

      const ghosts = runtime.recordings.map((recording) => getFrame(recording, runtime.loopTick)).filter(Boolean) as RecordedFrame[];
      const ghostCrates = runtime.recordings.flatMap((recording) => getFrame(recording, runtime.loopTick)?.crates ?? []);
      ghostCrates.forEach((crate) => {
        if (Math.abs(crate.vx) + Math.abs(crate.vy) <= 3) return;
        level.switches.forEach((node) => {
          if (!overlap(crate, node)) return;
          const wasActive = triggerActive(node.id, runtime);
          runtime.switchExpiry[node.id] = node.timedTicks ? runtime.loopTick + node.timedTicks : Number.POSITIVE_INFINITY;
          if (!wasActive) {
            spawnParticles(runtime, node.x + node.w / 2, node.y + node.h / 2, "#c899ff", 14, 2.4);
            gameAudio.play("switch");
          }
        });
      });
      runtime.plates = {};
      level.plates.forEach((plate) => {
        runtime.plates[plate.id] = overlap(runtime.player, plate)
          || ghosts.some((frame) => overlap(frameRect(frame), plate))
          || runtime.crates.some((crate) => !crate.carriedByPlayer && overlap(crate, plate))
          || ghostCrates.some((crate) => !crate.carried && overlap(crate, plate));
      });

      const interactPressed = inputRef.current.interact && !runtime.prevInteract;
      const crateUsed = interactPressed ? useCrate(runtime) : false;
      if (interactPressed && !crateUsed) interactWithSwitches(runtime, runtime.player);
      runtime.recordings.forEach((recording) => {
        const frame = getFrame(recording, runtime.loopTick);
        if (frame?.interact) interactWithSwitches(runtime, frameRect(frame));
      });
      runtime.prevInteract = inputRef.current.interact;

      level.doors.forEach((door) => {
        const meetsRequires = door.requires && door.requires.length > 0
          ? door.requires.every((id) => triggerActive(id, runtime))
          : true;
        const isBlocked = door.blockedBy && door.blockedBy.length > 0
          ? door.blockedBy.some((id) => triggerActive(id, runtime))
          : false;
        const shouldOpen = meetsRequires && !isBlocked;
        const occupied = overlap(runtime.player, door) || ghosts.some((frame) => overlap(frameRect(frame), door));
        const target = shouldOpen || occupied ? 1 : 0;
        runtime.doors[door.id] = approach(runtime.doors[door.id] ?? 0, target, 0.075);
        const isOpen = runtime.doors[door.id] > 0.1;
        if (isOpen && !runtime.doorWasOpen[door.id]) {
          gameAudio.play("door");
          spawnParticles(runtime, door.x + door.w / 2, door.y + door.h, "#f4bb5f", 14, 2.1);
        }
        runtime.doorWasOpen[door.id] = isOpen;
      });

      const hazardHit = level.hazards.some((definition) => {
        const hazard = hazardAt(definition, runtime.loopTick);
        const powered = hazard.requires ? hazard.requires.every((id) => triggerActive(id, runtime)) : true;
        const disabled = hazard.disabledBy?.some((id) => triggerActive(id, runtime)) ?? false;
        return powered && !disabled && overlap(runtime.player, hazard);
      });
      if (hazardHit || runtime.player.y > WORLD_HEIGHT + 60) {
        runtime.gameOver = true;
        runtime.shake = settings.shake ? 12 : 0;
        spawnParticles(runtime, runtime.player.x + PLAYER_W / 2, runtime.player.y + PLAYER_H / 2, "#ff4f68", 44, 6);
        gameAudio.play("death");
        setGameOver(true);
      }

      if (!runtime.gameOver && overlap(runtime.player, level.exit)) {
        runtime.completed = true;
        const result: LevelResult = {
          levelId: level.id,
          score: scoreFor(runtime, level),
          loops: runtime.recordings.length + 1,
          deaths: runtime.deaths,
          timeSeconds: runtime.totalTicks / 60,
        };
        runtime.result = result;
        runtime.flash = 1;
        spawnParticles(runtime, level.exit.x + level.exit.w / 2, level.exit.y + level.exit.h / 2, "#72ffe1", 60, 6);
        gameAudio.play("win");
        setCompleted(true);
        onComplete(result);
      }

      runtime.currentFrames.push({
        x: runtime.player.x,
        y: runtime.player.y,
        vx: runtime.player.vx,
        vy: runtime.player.vy,
        facing: runtime.player.facing,
        grounded: runtime.player.grounded,
        interact: interactPressed && !crateUsed,
        crates: runtime.crates.map((crate) => ({
          id: crate.id,
          x: crate.x,
          y: crate.y,
          w: crate.w,
          h: crate.h,
          vx: crate.vx,
          vy: crate.vy,
          carried: crate.carriedByPlayer,
        })),
      });
      runtime.loopTick += 1;
      runtime.totalTicks += 1;

      runtime.particles.forEach((particle) => {
        particle.x += particle.vx;
        particle.y += particle.vy;
        particle.vy += 0.08;
        particle.vx *= 0.985;
        particle.life -= 1;
      });
      runtime.particles = runtime.particles.filter((particle) => particle.life > 0);
      runtime.shake *= 0.84;
      runtime.flash *= settings.reducedMotion ? 0.55 : 0.88;

      // Critically damped camera spring with velocity lookahead. Keeps framing
      // ahead of the player without the snap/jitter of a raw lerp.
      const maxCamera = Math.max(0, levelWidth - VIEW_W);
      const lookahead = runtime.player.facing * 78 + runtime.player.vx * 13;
      const targetCamera = Math.max(
        0,
        Math.min(maxCamera, runtime.player.x + PLAYER_W / 2 - VIEW_W / 2 + lookahead),
      );
      if (settings.reducedMotion) {
        runtime.camera = targetCamera;
        runtime.cameraVelocity = 0;
      } else {
        const stiffness = 0.055;
        const damping = 0.72;
        runtime.cameraVelocity = (runtime.cameraVelocity + (targetCamera - runtime.camera) * stiffness) * damping;
        runtime.camera += runtime.cameraVelocity;
        if (Math.abs(targetCamera - runtime.camera) < 0.12 && Math.abs(runtime.cameraVelocity) < 0.12) {
          runtime.camera = targetCamera;
          runtime.cameraVelocity = 0;
        }
        runtime.camera = Math.max(0, Math.min(maxCamera, runtime.camera));
      }

      if (runtime.loopTick >= LOOP_TICKS) commitLoop();
      if (runtime.totalTicks % 6 === 0) syncHud();
    };

    // Deterministic pseudo-random so the backdrop never shimmers between frames.
    const hash = (n: number) => {
      const s = Math.sin(n * 127.1) * 43758.5453;
      return s - Math.floor(s);
    };

    const renderBackground = (ctx: CanvasRenderingContext2D, cam: number, time: number) => {
      const top = VIEW_OFFSET_Y;
      const bottom = VIEW_H + VIEW_OFFSET_Y;

      // Deep atmosphere
      const sky = ctx.createLinearGradient(0, top, 0, bottom);
      sky.addColorStop(0, "#04090b");
      sky.addColorStop(0.35, "#081418");
      sky.addColorStop(0.72, "#0a1a1d");
      sky.addColorStop(1, "#040a0b");
      ctx.fillStyle = sky;
      ctx.fillRect(cam - 20, top, VIEW_W + 40, VIEW_H);

      // Layer 1 — distant reactor haze (slowest parallax)
      const far = cam * 0.12;
      for (let i = 0; i < 7; i += 1) {
        const bx = i * 620 - (far % 620) + Math.floor(cam / 620) * 620 - 620;
        const glow = ctx.createRadialGradient(bx + 200, 300, 20, bx + 200, 300, 400);
        glow.addColorStop(0, "rgba(39, 122, 121, 0.10)");
        glow.addColorStop(0.5, "rgba(28, 86, 92, 0.04)");
        glow.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = glow;
        ctx.fillRect(bx - 200, top, 800, VIEW_H);
      }

      // Layer 2 — far structural towers
      ctx.save();
      ctx.translate(-cam * 0.72, 0);
      const farStart = Math.floor((cam * 0.72 - 200) / 240) * 240;
      for (let x = farStart; x < cam * 0.72 + VIEW_W + 240; x += 240) {
        const seed = hash(x * 0.013);
        const h = 240 + seed * 210;
        const w = 96 + hash(x * 0.021) * 70;
        ctx.fillStyle = "rgba(10, 24, 27, 0.92)";
        ctx.fillRect(x, 650 - h, w, h);
        ctx.fillStyle = "rgba(58, 121, 120, 0.10)";
        ctx.fillRect(x, 650 - h, w, 2);
        for (let wy = 650 - h + 22; wy < 630; wy += 34) {
          const lit = hash(x * 0.37 + wy * 0.11);
          if (lit > 0.74) {
            ctx.fillStyle = `rgba(96, 214, 206, ${0.06 + lit * 0.07})`;
            ctx.fillRect(x + 12, wy, w - 24, 5);
          }
        }
      }
      ctx.restore();

      // Layer 3 — mid pipes and trusses
      ctx.save();
      ctx.translate(-cam * 0.45, 0);
      const midStart = Math.floor((cam * 0.45 - 200) / 320) * 320;
      for (let x = midStart; x < cam * 0.45 + VIEW_W + 320; x += 320) {
        ctx.fillStyle = "rgba(13, 31, 34, 0.95)";
        ctx.fillRect(x, 96, 26, 520);
        ctx.fillStyle = "rgba(76, 158, 154, 0.09)";
        ctx.fillRect(x + 5, 96, 3, 520);
        ctx.fillStyle = "rgba(13, 31, 34, 0.8)";
        ctx.fillRect(x - 60, 150, 320, 12);
        ctx.fillRect(x - 60, 430, 320, 9);
        ctx.strokeStyle = "rgba(70, 146, 143, 0.07)";
        ctx.lineWidth = 1;
        for (let d = 0; d < 320; d += 40) {
          ctx.beginPath();
          ctx.moveTo(x - 60 + d, 162);
          ctx.lineTo(x - 60 + d + 40, 430);
          ctx.stroke();
        }
      }
      ctx.restore();

      // Layer 4 — near wall panels (fastest, darkest, frames the play space)
      ctx.save();
      ctx.translate(-cam * 0.18, 0);
      const nearStart = Math.floor((cam * 0.18 - 200) / 200) * 200;
      for (let x = nearStart; x < cam * 0.18 + VIEW_W + 200; x += 200) {
        ctx.fillStyle = "rgba(9, 20, 22, 0.55)";
        ctx.fillRect(x, 120, 150, 440);
        ctx.strokeStyle = "rgba(96, 178, 174, 0.05)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, 120.5, 150, 440);
        ctx.fillStyle = "rgba(96, 178, 174, 0.035)";
        ctx.fillRect(x + 16, 140, 118, 1);
        ctx.fillRect(x + 16, 540, 118, 1);
        const pulse = 0.5 + Math.sin(time * 0.02 + x * 0.01) * 0.5;
        ctx.fillStyle = `rgba(93, 219, 209, ${0.05 + pulse * 0.07})`;
        ctx.fillRect(x + 140, 200, 3, 46);
      }
      ctx.restore();

      // Ceiling rail
      const ceil = ctx.createLinearGradient(0, 56, 0, 104);
      ceil.addColorStop(0, "#0c1c1f");
      ceil.addColorStop(1, "rgba(12, 28, 31, 0)");
      ctx.fillStyle = ceil;
      ctx.fillRect(cam - 20, 56, VIEW_W + 40, 48);
      ctx.fillStyle = "#132a2d";
      ctx.fillRect(cam - 20, 70, VIEW_W + 40, 6);

      // Volumetric ceiling lamps (world-anchored, so they track properly)
      const lampSpacing = 420;
      const firstLamp = Math.floor((cam - lampSpacing) / lampSpacing) * lampSpacing;
      for (let x = firstLamp; x < cam + VIEW_W + lampSpacing; x += lampSpacing) {
        const flicker = 0.86 + Math.sin(time * 0.05 + x) * 0.05;
        ctx.fillStyle = `rgba(122, 236, 224, ${0.5 * flicker})`;
        ctx.fillRect(x - 26, 76, 52, 4);
        const cone = ctx.createLinearGradient(x, 80, x, 470);
        cone.addColorStop(0, `rgba(104, 226, 214, ${0.075 * flicker})`);
        cone.addColorStop(1, "rgba(104, 226, 214, 0)");
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(x - 24, 80);
        ctx.lineTo(x + 24, 80);
        ctx.lineTo(x + 150, 470);
        ctx.lineTo(x - 150, 470);
        ctx.closePath();
        ctx.fill();
      }

      // Drifting temporal motes
      if (!settings.reducedMotion) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (let i = 0; i < 34; i += 1) {
          const seed = hash(i * 3.77);
          const driftX = ((seed * levelWidth + time * (0.2 + seed * 0.5)) % (VIEW_W + 200)) - 100;
          const wobble = Math.sin(time * 0.012 + i) * 22;
          const py = 120 + hash(i * 9.13) * 460 + wobble;
          ctx.fillStyle = `rgba(122, 233, 224, ${0.05 + seed * 0.09})`;
          ctx.beginPath();
          ctx.arc(cam + driftX, py, 0.9 + seed * 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Sector stencil text
      ctx.font = "600 11px 'IBM Plex Mono', monospace";
      ctx.fillStyle = "rgba(158, 197, 194, 0.13)";
      ctx.letterSpacing = "3px";
      const textStep = 1200;
      const firstText = Math.floor(cam / textStep) * textStep;
      for (let x = firstText; x < cam + VIEW_W + textStep; x += textStep) {
        ctx.fillText(`TEMPORAL CONTAINMENT / SECTOR 0${level.id}`, x + 54, 128);
      }
      ctx.letterSpacing = "0px";
    };

    const renderPlatforms = (ctx: CanvasRenderingContext2D, subTick: number, time: number) => {
      level.platforms.forEach((definition) => {
        const platform = platformAt(definition, subTick);
        const { x, y, w, h } = platform;

        // Contact shadow beneath the slab grounds it in the scene.
        // (Gradient instead of ctx.filter — filters are costly per-object.)
        const drop = ctx.createLinearGradient(0, y + h - 2, 0, y + h + 12);
        drop.addColorStop(0, "rgba(0, 0, 0, 0.42)");
        drop.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = drop;
        ctx.fillRect(x + 3, y + h - 2, w - 6, 14);

        // Body with vertical falloff
        const body = ctx.createLinearGradient(0, y, 0, y + h);
        if (platform.style === "floor") {
          body.addColorStop(0, "#1b3336");
          body.addColorStop(0.18, "#152a2c");
          body.addColorStop(1, "#0a1719");
        } else {
          body.addColorStop(0, "#1e383a");
          body.addColorStop(0.22, "#172e30");
          body.addColorStop(1, "#0d1e20");
        }
        ctx.fillStyle = body;
        ctx.fillRect(x, y, w, h);

        // Inner panel seams
        ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
        for (let sx = x + 34; sx < x + w - 10; sx += 56) ctx.fillRect(sx, y + 6, 1, h - 10);
        ctx.fillStyle = "rgba(122, 196, 191, 0.05)";
        for (let sx = x + 35; sx < x + w - 10; sx += 56) ctx.fillRect(sx, y + 6, 1, h - 10);

        // Top surface: bright lip + emissive edge strip
        const accent = platform.moving ? "#6ff0e4" : "#4d8a86";
        ctx.fillStyle = "rgba(168, 232, 227, 0.16)";
        ctx.fillRect(x, y, w, 1);
        ctx.save();
        ctx.shadowBlur = platform.moving ? 16 : 8;
        ctx.shadowColor = accent;
        ctx.fillStyle = accent;
        ctx.fillRect(x + 2, y + 1, w - 4, platform.moving ? 3 : 2);
        ctx.restore();

        // Side bevels
        ctx.fillStyle = "rgba(0, 0, 0, 0.35)";
        ctx.fillRect(x, y + 3, 2, h - 3);
        ctx.fillRect(x + w - 2, y + 3, 2, h - 3);

        // Grating detail on thick slabs
        if (h > 40) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.022)";
          for (let gx = x + 12; gx < x + w - 10; gx += 26) ctx.fillRect(gx, y + 14, 14, 3);
          ctx.fillStyle = "rgba(0, 0, 0, 0.16)";
          for (let gx = x + 12; gx < x + w - 10; gx += 26) ctx.fillRect(gx, y + 17, 14, 1);
        }

        // Moving platforms get rails + energy underglow
        if (platform.moving) {
          const pulse = 0.55 + Math.sin(time * 0.06) * 0.25;
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.shadowBlur = 20;
          ctx.shadowColor = "#4fd6cd";
          ctx.fillStyle = `rgba(79, 214, 205, ${pulse})`;
          ctx.fillRect(x + 10, y + h - 3, w - 20, 2);
          ctx.restore();
          ctx.fillStyle = "rgba(111, 240, 228, 0.3)";
          ctx.fillRect(x - 4, y + 2, 3, h - 4);
          ctx.fillRect(x + w + 1, y + 2, 3, h - 4);
        }

        if (platform.label) {
          ctx.save();
          ctx.font = "700 8px 'IBM Plex Mono', monospace";
          ctx.textAlign = "center";
          ctx.shadowBlur = 8;
          ctx.shadowColor = "rgba(170, 130, 255, 0.5)";
          ctx.fillStyle = "rgba(205, 176, 255, 0.72)";
          ctx.fillText(platform.label, x + w / 2, y - 11);
          ctx.restore();
        }
      });
      ctx.textAlign = "left";
    };

    const renderExit = (ctx: CanvasRenderingContext2D, time: number) => {
      const exit = level.exit;
      const pulse = 0.6 + Math.sin(time * 0.055) * 0.22;
      const cx = exit.x + exit.w / 2;

      // Room-scale bloom so the goal is readable from across the level.
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const halo = ctx.createRadialGradient(cx, exit.y + exit.h / 2, 8, cx, exit.y + exit.h / 2, 210);
      halo.addColorStop(0, `rgba(84, 244, 214, ${0.16 * pulse})`);
      halo.addColorStop(0.45, `rgba(70, 214, 200, ${0.06 * pulse})`);
      halo.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = halo;
      ctx.fillRect(cx - 220, exit.y - 150, 440, exit.h + 300);
      ctx.restore();

      // Recessed housing
      ctx.fillStyle = "#0a1b1d";
      ctx.fillRect(exit.x - 6, exit.y - 6, exit.w + 12, exit.h + 6);
      ctx.fillStyle = "#132e30";
      ctx.fillRect(exit.x - 6, exit.y - 6, exit.w + 12, 4);

      // Portal field
      const field = ctx.createLinearGradient(exit.x, exit.y, exit.x, exit.y + exit.h);
      field.addColorStop(0, `rgba(126, 255, 235, ${0.30 * pulse})`);
      field.addColorStop(0.5, `rgba(63, 226, 205, ${0.16 * pulse})`);
      field.addColorStop(1, `rgba(126, 255, 235, ${0.26 * pulse})`);
      ctx.fillStyle = field;
      ctx.fillRect(exit.x + 4, exit.y + 2, exit.w - 8, exit.h - 2);

      // Rising energy scanlines
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = "rgba(174, 255, 242, 0.24)";
      for (let i = 0; i < 6; i += 1) {
        const ly = exit.y + exit.h - (((time * 1.6 + i * 22) % (exit.h + 12)));
        if (ly > exit.y && ly < exit.y + exit.h - 2) ctx.fillRect(exit.x + 6, ly, exit.w - 12, 2);
      }
      ctx.restore();

      // Frame
      ctx.save();
      ctx.shadowBlur = 26;
      ctx.shadowColor = "rgba(74, 255, 218, 0.85)";
      ctx.strokeStyle = `rgba(139, 255, 235, ${0.55 + pulse * 0.4})`;
      ctx.lineWidth = 3;
      ctx.strokeRect(exit.x + 3, exit.y + 2, exit.w - 6, exit.h - 2);
      ctx.restore();

      ctx.save();
      ctx.shadowBlur = 10;
      ctx.shadowColor = "rgba(74, 255, 218, 0.9)";
      ctx.fillStyle = "rgba(196, 255, 245, 0.92)";
      ctx.font = "700 9px 'IBM Plex Mono', monospace";
      ctx.textAlign = "center";
      ctx.letterSpacing = "2px";
      ctx.fillText("EXIT", cx, exit.y - 14);
      ctx.restore();
      ctx.textAlign = "left";
      ctx.letterSpacing = "0px";
    };

    const renderMechanisms = (ctx: CanvasRenderingContext2D, runtime: Runtime, time: number) => {
      level.plates.forEach((plate) => {
        const active = runtime.plates[plate.id];
        const depress = active ? 5 : 0;
        const cx = plate.x + plate.w / 2;

        // Floor socket
        ctx.fillStyle = "#0b1618";
        ctx.fillRect(plate.x - 4, plate.y - 1, plate.w + 8, plate.h + 5);

        if (active) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const spill = ctx.createRadialGradient(cx, plate.y, 4, cx, plate.y, 120);
          spill.addColorStop(0, "rgba(247, 190, 97, 0.22)");
          spill.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = spill;
          ctx.fillRect(cx - 130, plate.y - 120, 260, 180);
          ctx.restore();
        }

        const pad = ctx.createLinearGradient(0, plate.y + depress, 0, plate.y + plate.h);
        if (active) {
          pad.addColorStop(0, "#ffd98c");
          pad.addColorStop(1, "#c98c33");
        } else {
          pad.addColorStop(0, "#6a5636");
          pad.addColorStop(1, "#3b3020");
        }
        ctx.save();
        if (active) {
          ctx.shadowBlur = 20;
          ctx.shadowColor = "#f7bc61";
        }
        ctx.fillStyle = pad;
        ctx.beginPath();
        ctx.roundRect(plate.x, plate.y + depress, plate.w, active ? 7 : plate.h, 2);
        ctx.fill();
        ctx.restore();

        ctx.fillStyle = active ? "rgba(255, 240, 200, 0.85)" : "rgba(223, 183, 103, 0.28)";
        ctx.fillRect(plate.x + 7, plate.y + depress + 1, plate.w - 14, 1.5);

        ctx.save();
        ctx.font = "700 9px 'IBM Plex Mono', monospace";
        ctx.textAlign = "center";
        if (active) {
          ctx.shadowBlur = 10;
          ctx.shadowColor = "rgba(255, 200, 110, 0.8)";
        }
        ctx.fillStyle = active ? "#ffe0a4" : "rgba(233, 192, 112, 0.45)";
        ctx.fillText(plate.label, cx, plate.y - 9);
        ctx.restore();
      });

      level.switches.forEach((node) => {
        const active = triggerActive(node.id, runtime);
        const nearby = Math.abs(runtime.player.x + PLAYER_W / 2 - (node.x + node.w / 2)) < 72;
        const cx = node.x + node.w / 2;

        if (active) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const spill = ctx.createRadialGradient(cx, node.y + 20, 4, cx, node.y + 20, 150);
          spill.addColorStop(0, "rgba(96, 240, 228, 0.20)");
          spill.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = spill;
          ctx.fillRect(cx - 160, node.y - 140, 320, 320);
          ctx.restore();
        }

        // Pedestal
        ctx.fillStyle = "#0d1f21";
        ctx.fillRect(node.x - 5, node.y + node.h - 6, node.w + 10, 8);

        // Housing
        const housing = ctx.createLinearGradient(node.x, node.y, node.x + node.w, node.y);
        housing.addColorStop(0, "#13282a");
        housing.addColorStop(0.5, "#1e3a3c");
        housing.addColorStop(1, "#0f2224");
        ctx.fillStyle = housing;
        ctx.beginPath();
        ctx.roundRect(node.x, node.y, node.w, node.h, 4);
        ctx.fill();
        ctx.strokeStyle = active ? "rgba(126, 255, 241, 0.55)" : "rgba(102, 168, 163, 0.2)";
        ctx.lineWidth = 1;
        ctx.stroke();

        // Screen
        ctx.fillStyle = "#07191b";
        ctx.fillRect(node.x + 5, node.y + 7, node.w - 10, 26);
        ctx.save();
        ctx.shadowBlur = active ? 22 : 6;
        ctx.shadowColor = "#58f0e6";
        const lampPulse = active ? 0.82 + Math.sin(time * 0.14) * 0.18 : 1;
        ctx.fillStyle = active ? `rgba(126, 255, 241, ${lampPulse})` : "#2b5f5d";
        ctx.fillRect(node.x + 9, node.y + 11, node.w - 18, 16);
        ctx.restore();
        ctx.fillStyle = active ? "rgba(224, 255, 252, 0.8)" : "rgba(120, 180, 176, 0.35)";
        ctx.fillRect(node.x + 9, node.y + 11, node.w - 18, 2);

        ctx.save();
        ctx.font = "700 8px 'IBM Plex Mono', monospace";
        ctx.textAlign = "center";
        if (active) {
          ctx.shadowBlur = 10;
          ctx.shadowColor = "rgba(96, 240, 228, 0.85)";
        }
        ctx.fillStyle = active ? "#b4fff8" : "rgba(140, 205, 199, 0.5)";
        ctx.fillText(node.label, cx, node.y - 10);
        ctx.restore();

        if (nearby && !active) {
          const bob = Math.sin(time * 0.1) * 3;
          ctx.save();
          ctx.shadowBlur = 12;
          ctx.shadowColor = "rgba(190, 255, 250, 0.9)";
          ctx.fillStyle = "rgba(230, 255, 253, 0.95)";
          ctx.font = "700 10px 'IBM Plex Mono', monospace";
          ctx.textAlign = "center";
          ctx.fillText("E", cx, node.y - 28 - bob);
          ctx.restore();
        }
      });

      level.doors.forEach((door) => {
        const progress = runtime.doors[door.id] ?? 0;
        const isBlocked = door.blockedBy && door.blockedBy.some((id) => triggerActive(id, runtime));
        const halfHeight = door.h / 2;
        const segmentHeight = halfHeight * (1 - progress);
        ctx.fillStyle = isBlocked ? "#3a1d22" : "#233739";
        ctx.fillRect(door.x, door.y, door.w, segmentHeight);
        ctx.fillRect(door.x, door.y + door.h - segmentHeight, door.w, segmentHeight);
        ctx.fillStyle = isBlocked ? "#ff4965" : progress > 0.2 ? "#f3b65b" : "#6e5630";
        ctx.fillRect(door.x - 3, door.y, 3, door.h);
        ctx.fillRect(door.x + door.w, door.y, 3, door.h);
        if (progress < 0.95) {
          ctx.fillStyle = isBlocked ? "rgba(255, 75, 100, 0.7)" : "rgba(244,183,91,.52)";
          for (let y = door.y + 18; y < door.y + door.h - 10; y += 32) {
            ctx.fillRect(door.x + 6, y, door.w - 12, 2);
          }
          if (isBlocked) {
            ctx.save();
            ctx.shadowBlur = 8;
            ctx.shadowColor = "#ff3b5c";
            ctx.fillStyle = "#ff5577";
            ctx.font = "700 8px 'IBM Plex Mono', monospace";
            ctx.textAlign = "center";
            ctx.fillText("LOCK", door.x + door.w / 2, door.y + door.h / 2 + 3);
            ctx.restore();
          }
        }
        if (door.label) {
          ctx.fillStyle = isBlocked ? "rgba(255, 95, 121, 0.8)" : progress > 0.8 ? "rgba(119,255,231,.75)" : "rgba(235, 190, 108, 0.62)";
          ctx.font = "700 8px 'IBM Plex Mono', monospace";
          ctx.textAlign = "center";
          ctx.fillText(door.label, door.x + door.w / 2, door.y - 9);
        }
      });
      ctx.textAlign = "left";
    };

    const renderHazards = (ctx: CanvasRenderingContext2D, runtime: Runtime, subTick: number, time: number) => {
      level.hazards.forEach((definition) => {
        const hazard = hazardAt(definition, subTick);
        const powered = hazard.requires ? hazard.requires.every((id) => triggerActive(id, runtime)) : true;
        const disabled = hazard.disabledBy?.some((id) => triggerActive(id, runtime)) ?? false;
        const active = powered && !disabled;

        if (hazard.kind === "void") {
          // Deep shaft with a hot plasma line at the lip.
          const gradient = ctx.createLinearGradient(0, hazard.y - 12, 0, hazard.y + hazard.h);
          gradient.addColorStop(0, "rgba(255, 60, 95, 0.20)");
          gradient.addColorStop(0.28, "rgba(74, 12, 26, 0.86)");
          gradient.addColorStop(1, "rgba(4, 0, 2, 1)");
          ctx.fillStyle = gradient;
          ctx.fillRect(hazard.x, hazard.y - 10, hazard.w, hazard.h + 10);

          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const heat = 0.5 + Math.sin(time * 0.045) * 0.16;
          ctx.shadowBlur = 20;
          ctx.shadowColor = "#ff3f63";
          ctx.fillStyle = `rgba(255, 74, 104, ${heat})`;
          ctx.fillRect(hazard.x, hazard.y - 1, hazard.w, 2);
          for (let x = hazard.x + 10; x < hazard.x + hazard.w - 6; x += 26) {
            const rise = (time * 0.9 + x * 3) % 90;
            ctx.globalAlpha = Math.max(0, 0.35 - rise / 260);
            ctx.fillStyle = "#ff6f8c";
            ctx.fillRect(x, hazard.y + 40 - rise * 0.45, 2, 7);
          }
          ctx.restore();

          // Edge caution markers
          ctx.fillStyle = "rgba(255, 105, 130, 0.35)";
          ctx.fillRect(hazard.x - 8, hazard.y - 4, 8, 4);
          ctx.fillRect(hazard.x + hazard.w, hazard.y - 4, 8, 4);
          return;
        }

        if (hazard.kind === "spikes") {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const spillGrad = ctx.createLinearGradient(0, hazard.y - 40, 0, hazard.y + 8);
          spillGrad.addColorStop(0, "rgba(0,0,0,0)");
          spillGrad.addColorStop(1, "rgba(255, 60, 90, 0.10)");
          ctx.fillStyle = spillGrad;
          ctx.fillRect(hazard.x, hazard.y - 40, hazard.w, 48);
          ctx.restore();

          // Base rail
          ctx.fillStyle = "#1d1014";
          ctx.fillRect(hazard.x, hazard.y + hazard.h - 7, hazard.w, 7);
          ctx.fillStyle = "rgba(255, 90, 115, 0.25)";
          ctx.fillRect(hazard.x, hazard.y + hazard.h - 7, hazard.w, 1);

          const spikeCount = Math.max(2, Math.floor(hazard.w / 14));
          const stepW = hazard.w / spikeCount;

          // Metal teeth with a lit facing edge
          const metal = ctx.createLinearGradient(0, hazard.y, 0, hazard.y + hazard.h);
          metal.addColorStop(0, "#ff7d93");
          metal.addColorStop(0.45, "#e33452");
          metal.addColorStop(1, "#7d1830");
          ctx.fillStyle = metal;
          ctx.beginPath();
          for (let i = 0; i < spikeCount; i += 1) {
            const sx = hazard.x + i * stepW;
            ctx.moveTo(sx, hazard.y + hazard.h);
            ctx.lineTo(sx + stepW / 2, hazard.y);
            ctx.lineTo(sx + stepW, hazard.y + hazard.h);
          }
          ctx.fill();

          ctx.save();
          ctx.shadowBlur = 9;
          ctx.shadowColor = "#ff5f7d";
          ctx.strokeStyle = "rgba(255, 205, 214, 0.9)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          for (let i = 0; i < spikeCount; i += 1) {
            const sx = hazard.x + i * stepW;
            ctx.moveTo(sx + stepW / 2, hazard.y);
            ctx.lineTo(sx + stepW * 0.78, hazard.y + hazard.h * 0.7);
          }
          ctx.stroke();
          ctx.restore();
          return;
        }

        if (hazard.kind === "laser") {
          const isVertical = hazard.h >= hazard.w;
          const cx = hazard.x + hazard.w / 2;
          const cy = hazard.y + hazard.h / 2;

          const drawEmitter = (ex: number, ey: number) => {
            ctx.fillStyle = "#2a161c";
            ctx.beginPath();
            ctx.roundRect(ex - 11, ey - 7, 22, 14, 3);
            ctx.fill();
            ctx.fillStyle = active ? "#ff5c7c" : "#5c3138";
            ctx.beginPath();
            ctx.roundRect(ex - 5, ey - 3, 10, 6, 2);
            ctx.fill();
          };

          if (isVertical) {
            drawEmitter(cx, hazard.y - 5);
            drawEmitter(cx, hazard.y + hazard.h + 5);
            if (!active) {
              ctx.fillStyle = "rgba(255, 93, 119, 0.12)";
              ctx.fillRect(cx - 1, hazard.y, 2, hazard.h);
              ctx.setLineDash([5, 9]);
              ctx.strokeStyle = "rgba(255, 110, 135, 0.18)";
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(cx, hazard.y);
              ctx.lineTo(cx, hazard.y + hazard.h);
              ctx.stroke();
              ctx.setLineDash([]);
              return;
            }
            const flicker = 0.8 + Math.sin(time * 0.47) * 0.16;
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            // Wide volumetric bloom
            const bloom = ctx.createLinearGradient(cx - 26, 0, cx + 26, 0);
            bloom.addColorStop(0, "rgba(255, 45, 82, 0)");
            bloom.addColorStop(0.5, `rgba(255, 60, 95, ${0.22 * flicker})`);
            bloom.addColorStop(1, "rgba(255, 45, 82, 0)");
            ctx.fillStyle = bloom;
            ctx.fillRect(cx - 26, hazard.y, 52, hazard.h);
            ctx.shadowBlur = 26;
            ctx.shadowColor = "#ff2e56";
            ctx.fillStyle = `rgba(255, 52, 88, ${flicker})`;
            ctx.fillRect(cx - 3, hazard.y, 6, hazard.h);
            ctx.fillStyle = "rgba(255, 224, 232, 0.96)";
            ctx.fillRect(cx - 1, hazard.y, 2, hazard.h);
            ctx.restore();
          } else {
            drawEmitter(hazard.x - 5, cy);
            drawEmitter(hazard.x + hazard.w + 5, cy);
            if (!active) {
              ctx.fillStyle = "rgba(255, 93, 119, 0.12)";
              ctx.fillRect(hazard.x, cy - 1, hazard.w, 2);
              return;
            }
            const flicker = 0.8 + Math.sin(time * 0.47) * 0.16;
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            const bloom = ctx.createLinearGradient(0, cy - 26, 0, cy + 26);
            bloom.addColorStop(0, "rgba(255, 45, 82, 0)");
            bloom.addColorStop(0.5, `rgba(255, 60, 95, ${0.22 * flicker})`);
            bloom.addColorStop(1, "rgba(255, 45, 82, 0)");
            ctx.fillStyle = bloom;
            ctx.fillRect(hazard.x, cy - 26, hazard.w, 52);
            ctx.shadowBlur = 26;
            ctx.shadowColor = "#ff2e56";
            ctx.fillStyle = `rgba(255, 52, 88, ${flicker})`;
            ctx.fillRect(hazard.x, cy - 3, hazard.w, 6);
            ctx.fillStyle = "rgba(255, 224, 232, 0.96)";
            ctx.fillRect(hazard.x, cy - 1, hazard.w, 2);
            ctx.restore();
          }
        }
      });
    };

    const drawActor = (
      ctx: CanvasRenderingContext2D,
      actor: RecordedFrame | Actor,
      baseColor: string,
      alpha: number,
      tick: number,
      ghost: boolean,
    ) => {
      const speed = Math.min(1, Math.abs(actor.vx) / 5);
      const moving = Math.abs(actor.vx) > 0.25;
      const airborne = !actor.grounded;
      const walkCycle = Math.sin(tick * 0.38) * speed;
      const bob = moving && !airborne ? Math.abs(Math.sin(tick * 0.38)) * 1.5 : 0;
      // Velocity-driven stretch in air + impact squash on landing.
      const stretch = Math.max(-0.16, Math.min(0.16, actor.vy * 0.011));
      const impact = "squash" in actor ? (actor as Actor).squash : 0;
      const scaleY = 1 + (airborne ? stretch : 0) - impact * 0.34;
      const scaleX = 1 - (airborne ? stretch * 0.72 : 0) + impact * 0.3;

      // Soft contact shadow for the live player only (keeps ghosts ethereal).
      if (!ghost && actor.grounded) {
        ctx.save();
        ctx.globalAlpha = alpha * 0.38;
        ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
        ctx.beginPath();
        ctx.ellipse(actor.x + PLAYER_W / 2, actor.y + PLAYER_H - 0.5, 15 - Math.abs(walkCycle) * 2, 3.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      // Anchor scaling at the feet so squash never floats the character.
      ctx.translate(actor.x + PLAYER_W / 2, actor.y + PLAYER_H - bob);
      const silhouetteScale = 1.1;
      ctx.scale(scaleX * silhouetteScale, scaleY * silhouetteScale);
      ctx.translate(0, -PLAYER_H / 2);

      if (ghost) {
        ctx.globalCompositeOperation = "lighter";
        ctx.shadowBlur = 15;
        ctx.shadowColor = baseColor;
      } else {
        // Rim light halo so the live character always pops off the backdrop.
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const aura = ctx.createRadialGradient(0, 0, 4, 0, 0, 44);
        aura.addColorStop(0, "rgba(101, 245, 232, 0.20)");
        aura.addColorStop(1, "rgba(101, 245, 232, 0)");
        ctx.fillStyle = aura;
        ctx.fillRect(-46, -46, 92, 92);
        ctx.restore();
      }

      // Exact minimalist robot design from reference image:
      // Two clean rectangular pillar legs extending down from inside the bottom of torso
      const legW = 4.4;
      const legH = 14;
      const legSpread = 5.2;

      const leftLegOffset = airborne ? -2 : walkCycle * 4.5;
      const rightLegOffset = airborne ? 2 : -walkCycle * 4.5;

      // Legs: straight pillars with square ends
      ctx.fillStyle = ghost ? baseColor : "#3a7f79";

      // Left leg
      ctx.save();
      ctx.translate(-legSpread, 3.5);
      ctx.fillRect(-legW / 2, leftLegOffset, legW, legH);
      ctx.restore();

      // Right leg
      ctx.save();
      ctx.translate(legSpread, 3.5);
      ctx.fillRect(-legW / 2, rightLegOffset, legW, legH);
      ctx.restore();

      // Torso: smooth rounded rectangle capsule
      const torsoW = 21;
      const torsoH = 19;
      const torsoY = -4;

      ctx.save();
      if (!ghost) {
        ctx.shadowBlur = 10;
        ctx.shadowColor = "rgba(75, 195, 186, 0.45)";
      }
      if (ghost) {
        ctx.fillStyle = baseColor;
      } else {
        // Sculpted body: lit top-left, shaded bottom-right.
        const shade = ctx.createLinearGradient(-torsoW / 2, torsoY, torsoW / 2, torsoY + torsoH);
        shade.addColorStop(0, "#69c7bd");
        shade.addColorStop(0.45, "#4ea69e");
        shade.addColorStop(1, "#2f7b76");
        ctx.fillStyle = shade;
      }
      ctx.beginPath();
      ctx.roundRect(-torsoW / 2, torsoY, torsoW, torsoH, [6, 6, 4, 4]);
      ctx.fill();

      if (!ghost) {
        // Specular highlight strip
        ctx.fillStyle = "rgba(196, 255, 249, 0.22)";
        ctx.beginPath();
        ctx.roundRect(-torsoW / 2 + 3, torsoY + 2, 4, torsoH - 8, 2);
        ctx.fill();
      }

      // Translucent shadow showing leg roots anchored inside the lower torso (exact match to image!)
      ctx.fillStyle = ghost ? "rgba(0, 0, 0, 0.25)" : "rgba(30, 72, 68, 0.36)";
      ctx.fillRect(-legSpread - legW / 2, torsoY + torsoH - 7, legW, 6);
      ctx.fillRect(legSpread - legW / 2, torsoY + torsoH - 7, legW, 6);
      ctx.restore();

      // Small clean neck connector
      ctx.fillStyle = ghost ? baseColor : "#3d827c";
      ctx.fillRect(-2, torsoY - 2.5, 4, 3);

      // Head / Monitor: rounded rectangle frame with dark CRT inner visor
      const headW = 19;
      const headH = 13;
      const headY = torsoY - headH - 1.5;

      ctx.save();
      // Outer border frame
      ctx.strokeStyle = ghost ? baseColor : "#59b5ad";
      ctx.lineWidth = 2.4;
      ctx.fillStyle = ghost ? "rgba(6, 18, 20, 0.72)" : "#091a1c";

      ctx.beginPath();
      ctx.roundRect(-headW / 2, headY, headW, headH, 4.5);
      ctx.fill();
      ctx.stroke();

      // Screen glow / visor
      ctx.fillStyle = ghost ? baseColor : "rgba(89, 219, 207, 0.32)";
      const eyeOffset = actor.facing * 1.5;
      ctx.fillRect(-headW / 2 + 3 + eyeOffset, headY + 3.5, headW - 6, headH - 7);
      ctx.restore();

      ctx.restore();
    };

    // Blends two recorded frames so echoes move as smoothly as the live player.
    const blendFrame = (recording: Recording, tick: number, alpha: number): RecordedFrame | null => {
      const current = getFrame(recording, tick);
      if (!current) return null;
      const previous = getFrame(recording, Math.max(0, tick - 1));
      if (!previous) return current;
      return {
        ...current,
        x: lerp(previous.x, current.x, alpha),
        y: lerp(previous.y, current.y, alpha),
        crates: current.crates.map((crate) => {
          const before = previous.crates.find((entry) => entry.id === crate.id);
          if (!before) return crate;
          return { ...crate, x: lerp(before.x, crate.x, alpha), y: lerp(before.y, crate.y, alpha) };
        }),
      };
    };

    const renderActors = (ctx: CanvasRenderingContext2D, runtime: Runtime, alpha: number, time: number) => {
      runtime.recordings.forEach((recording, index) => {
        const color = GHOST_COLORS[index % GHOST_COLORS.length];
        if (!settings.reducedMotion) {
          [14, 10, 6, 3].forEach((offset, trailIndex) => {
            const frame = blendFrame(recording, Math.max(0, runtime.loopTick - offset), alpha);
            if (frame) drawActor(ctx, frame, color, 0.03 + trailIndex * 0.022, runtime.loopTick - offset, true);
          });
        }
        const frame = blendFrame(recording, runtime.loopTick, alpha);
        if (frame) {
          drawActor(ctx, frame, color, 0.6, runtime.loopTick, true);
          const beingRidden = runtime.player.standingOn === `ghost-${recording.id}`;
          if (frame.grounded || beingRidden) {
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = beingRidden ? 0.92 : 0.2;
            ctx.setLineDash(beingRidden ? [] : [7, 7]);
            ctx.strokeStyle = color;
            ctx.lineWidth = beingRidden ? 3 : 1.5;
            ctx.shadowBlur = beingRidden ? 18 : 7;
            ctx.shadowColor = color;
            ctx.beginPath();
            ctx.moveTo(frame.x - (beingRidden ? 6 : 1), frame.y - 1);
            ctx.lineTo(frame.x + PLAYER_W + (beingRidden ? 6 : 1), frame.y - 1);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.restore();
          }
        }
      });

      const player = runtime.player;
      const smoothed = {
        ...player,
        x: lerp(player.px, player.x, alpha),
        y: lerp(player.py, player.y, alpha),
      };
      drawActor(ctx, smoothed, "#65f5e8", 1, time, false);
    };

    const drawCrate = (
      ctx: CanvasRenderingContext2D,
      crate: Rect,
      color: string,
      alpha: number,
      ghost: boolean,
      label?: string,
    ) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (ghost) ctx.globalCompositeOperation = "lighter";

      if (!ghost) {
        ctx.save();
        ctx.fillStyle = "rgba(0,0,0,0.3)";
        ctx.fillRect(crate.x + 3, crate.y + crate.h - 1, crate.w - 6, 5);
        ctx.restore();
      }

      ctx.shadowBlur = ghost ? 16 : 12;
      ctx.shadowColor = color;
      if (ghost) {
        ctx.fillStyle = `${color}33`;
      } else {
        const metal = ctx.createLinearGradient(crate.x, crate.y, crate.x + crate.w, crate.y + crate.h);
        metal.addColorStop(0, "#8a6f41");
        metal.addColorStop(0.5, "#6a5433");
        metal.addColorStop(1, "#3f3120");
        ctx.fillStyle = metal;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = ghost ? 1.5 : 2;
      ctx.beginPath();
      ctx.roundRect(crate.x, crate.y, crate.w, crate.h, 4);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Cross bracing
      ctx.strokeStyle = ghost ? color : "rgba(247, 201, 111, 0.4)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(crate.x + 6, crate.y + 6);
      ctx.lineTo(crate.x + crate.w - 6, crate.y + crate.h - 6);
      ctx.moveTo(crate.x + crate.w - 6, crate.y + 6);
      ctx.lineTo(crate.x + 6, crate.y + crate.h - 6);
      ctx.stroke();

      if (!ghost) {
        ctx.fillStyle = "rgba(255, 233, 186, 0.28)";
        ctx.fillRect(crate.x + 3, crate.y + 3, crate.w - 6, 1.5);
        ctx.fillStyle = "rgba(0,0,0,0.25)";
        ctx.fillRect(crate.x + 3, crate.y + crate.h - 4, crate.w - 6, 1.5);
      }

      if (label) {
        ctx.fillStyle = ghost ? color : "#ffdb9a";
        ctx.font = "700 7px 'IBM Plex Mono', monospace";
        ctx.textAlign = "center";
        ctx.fillText(label, crate.x + crate.w / 2, crate.y + crate.h / 2 + 3);
      }
      ctx.restore();
    };

    const renderCrates = (ctx: CanvasRenderingContext2D, runtime: Runtime, alpha: number, time: number) => {
      runtime.recordings.forEach((recording, index) => {
        const frame = blendFrame(recording, runtime.loopTick, alpha);
        const color = GHOST_COLORS[index % GHOST_COLORS.length];
        frame?.crates.forEach((crate) => drawCrate(ctx, crate, color, 0.34, true, crate.carried ? "HELD" : "ECHO"));
      });
      runtime.crates.forEach((crate) => {
        const smoothed = {
          x: lerp(crate.px, crate.x, alpha),
          y: lerp(crate.py, crate.y, alpha),
          w: crate.w,
          h: crate.h,
        };
        drawCrate(ctx, smoothed, "#f2bc62", 1, false, crate.label ?? "MASS");
        const player = runtime.player;
        const near = Math.hypot(
          crate.x + crate.w / 2 - (player.x + player.w / 2),
          crate.y + crate.h / 2 - (player.y + player.h / 2),
        ) < 62;
        if (near && !player.carrying) {
          const bob = Math.sin(time * 0.1) * 2;
          ctx.save();
          ctx.shadowBlur = 10;
          ctx.shadowColor = "rgba(255, 205, 130, 0.9)";
          ctx.fillStyle = "rgba(255, 232, 180, 0.96)";
          ctx.font = "700 9px 'IBM Plex Mono', monospace";
          ctx.textAlign = "center";
          ctx.fillText("E  LIFT", smoothed.x + crate.w / 2, smoothed.y - 11 - bob);
          ctx.restore();
        }
      });
      ctx.textAlign = "left";
    };

    const renderParticles = (ctx: CanvasRenderingContext2D, runtime: Runtime, alpha: number) => {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      runtime.particles.forEach((particle) => {
        const life = Math.max(0, particle.life / particle.maxLife);
        // Sub-step position so sparks never stutter between physics ticks.
        const x = particle.x + particle.vx * alpha;
        const y = particle.y + particle.vy * alpha;
        const speed = Math.hypot(particle.vx, particle.vy);
        const radius = particle.size * (0.45 + life * 0.75);

        ctx.globalAlpha = life * 0.85;
        ctx.shadowBlur = 10 * life;
        ctx.shadowColor = particle.color;
        ctx.fillStyle = particle.color;

        if (speed > 2.6) {
          // Motion-stretched spark
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(Math.atan2(particle.vy, particle.vx));
          ctx.beginPath();
          ctx.ellipse(0, 0, radius * (1 + speed * 0.22), radius * 0.62, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      ctx.restore();
    };

    const render = (alpha: number) => {
      const runtime = runtimeRef.current;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const desiredWidth = Math.max(1, Math.floor(rect.width * dpr));
      const desiredHeight = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== desiredWidth || canvas.height !== desiredHeight) {
        canvas.width = desiredWidth;
        canvas.height = desiredHeight;
      }
      const scale = canvas.width / VIEW_W;
      context.setTransform(scale, 0, 0, canvas.height / VIEW_H, 0, 0);
      context.clearRect(0, 0, VIEW_W, VIEW_H);
      context.fillStyle = "#03080a";
      context.fillRect(0, 0, VIEW_W, VIEW_H);

      const shakeX = settings.shake && !settings.reducedMotion ? (Math.random() - 0.5) * runtime.shake : 0;
      const shakeY = settings.shake && !settings.reducedMotion ? (Math.random() - 0.5) * runtime.shake : 0;

      // Sub-pixel camera smoothing: interpolate toward the spring target so
      // scrolling is buttery even when refresh rate != 60Hz.
      const smoothCamera = runtime.camera + runtime.cameraVelocity * alpha;
      const time = runtime.totalTicks + alpha;
      const subTick = runtime.loopTick + alpha;

      context.save();
      // Vertically center the 720px world inside the taller 911px view.
      context.translate(-smoothCamera + shakeX, -VIEW_OFFSET_Y + shakeY);

      renderBackground(context, smoothCamera, time);
      renderExit(context, time);
      renderPlatforms(context, subTick, time);
      renderHazards(context, runtime, subTick, time);
      renderMechanisms(context, runtime, time);
      renderCrates(context, runtime, alpha, time);
      renderActors(context, runtime, alpha, time);
      renderParticles(context, runtime, alpha);
      context.restore();

      // ---- Full-frame grade -------------------------------------------------
      // Subtle scan haze
      context.save();
      context.globalCompositeOperation = "overlay";
      context.fillStyle = "rgba(26, 78, 80, 0.10)";
      context.fillRect(0, 0, VIEW_W, VIEW_H);
      context.restore();

      // Cinematic vignette
      const vignette = context.createRadialGradient(
        VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.34,
        VIEW_W / 2, VIEW_H / 2, VIEW_W * 0.72,
      );
      vignette.addColorStop(0, "rgba(0,0,0,0)");
      vignette.addColorStop(0.65, "rgba(0,0,0,0.28)");
      vignette.addColorStop(1, "rgba(0,0,0,0.78)");
      context.fillStyle = vignette;
      context.fillRect(0, 0, VIEW_W, VIEW_H);

      // Soft depth fades at the top/bottom of frame instead of hard letterbox
      // bars — keeps the extra headroom feeling like atmosphere, not padding.
      const margin = -VIEW_OFFSET_Y;
      const topFade = context.createLinearGradient(0, 0, 0, margin + 70);
      topFade.addColorStop(0, "rgba(3, 8, 10, 1)");
      topFade.addColorStop(0.55, "rgba(3, 8, 10, 0.72)");
      topFade.addColorStop(1, "rgba(3, 8, 10, 0)");
      context.fillStyle = topFade;
      context.fillRect(0, 0, VIEW_W, margin + 70);

      const bottomStart = WORLD_HEIGHT + margin - 40;
      const bottomFade = context.createLinearGradient(0, bottomStart, 0, VIEW_H);
      bottomFade.addColorStop(0, "rgba(3, 8, 10, 0)");
      bottomFade.addColorStop(0.45, "rgba(3, 8, 10, 0.86)");
      bottomFade.addColorStop(1, "rgba(3, 8, 10, 1)");
      context.fillStyle = bottomFade;
      context.fillRect(0, bottomStart, VIEW_W, VIEW_H - bottomStart);

      if (runtime.flash > 0.01) {
        context.save();
        context.globalCompositeOperation = "lighter";
        context.fillStyle = `rgba(132, 92, 236, ${runtime.flash * 0.3})`;
        context.fillRect(0, 0, VIEW_W, VIEW_H);
        context.fillStyle = `rgba(186, 232, 255, ${runtime.flash * 0.1})`;
        for (let y = 0; y < VIEW_H; y += 14) context.fillRect(0, y, VIEW_W, 1);
        context.restore();
      }
    };

    const loop = (now: number) => {
      const elapsed = Math.min(100, now - last);
      last = now;
      accumulator += elapsed;
      let steps = 0;
      while (accumulator >= FIXED_STEP && steps < 5) {
        step();
        accumulator -= FIXED_STEP;
        steps += 1;
      }
      if (accumulator > FIXED_STEP) accumulator = 0;
      render(Math.min(1, accumulator / FIXED_STEP));
      animationFrame = requestAnimationFrame(loop);
    };
    animationFrame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animationFrame);
  }, [commitLoop, level, onComplete, retryLoop, settings, syncHud]);

  const bindTouch = (key: keyof InputState) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      inputRef.current[key] = true;
    },
    onPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      inputRef.current[key] = false;
    },
    onPointerCancel: () => {
      inputRef.current[key] = false;
    },
  });

  const timerProgress = hud.timer / 20;
  const result = runtimeRef.current.result;

  return (
    <main className="game-shell">
      <header className="game-hud">
        <button className="hud-brand" onClick={togglePause} aria-label="Pause game">
          <span className="brand-mark small-mark" aria-hidden="true"><i /><i /></span>
          <span><b>YPIYE</b><small>{level.codename}</small></span>
        </button>
        <div className="hud-objective">
          <span>OBJECTIVE</span>
          <p>{hud.objective}</p>
        </div>
        <div className="hud-timeline" aria-label={`${hud.timer.toFixed(1)} seconds left`}>
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <circle cx="32" cy="32" r="27" />
            <circle className={hud.timer < 5 ? "critical" : "progress"} cx="32" cy="32" r="27" pathLength="100" strokeDasharray={`${timerProgress * 100} 100`} />
          </svg>
          <div><strong>{hud.timer.toFixed(1)}</strong><small>SECONDS</small></div>
        </div>
        <div className="hud-stats">
          <span><small>LOOP</small>{String(hud.loop).padStart(2, "0")}</span>
          <span><small>ECHOES</small>{hud.clones}/{level.maxClones}</span>
          <span className="score"><small>SCORE</small>{hud.score.toLocaleString()}</span>
        </div>
        <div className="hud-actions">
          <button onClick={() => { requestRef.current.retry = true; }} title="Retry current loop (R)">RETRY <kbd>R</kbd></button>
          <button className="commit" onClick={() => { requestRef.current.commit = true; }} title="Commit loop (Q)">COMMIT <kbd>Q</kbd></button>
          <button className="icon-button" onClick={togglePause} title="Pause (Esc)" aria-label="Pause"><span /><span /></button>
        </div>
      </header>

      <section className="game-viewport" aria-label="Game area">
        <canvas ref={canvasRef} />
        <div className="scanlines" aria-hidden="true" />

        <div className="signal-strip">
          <span>SIGNALS</span>
          {(level.crates?.length ?? 0) > 0 && <i className={hud.carrying ? "active amber" : ""}>{hud.carrying ? "MASS HELD" : "MASS"}</i>}
          {level.plates.map((plate) => <i key={plate.id} className={hud.activeSignals.includes(plate.label) ? "active amber" : ""}>{plate.label}</i>)}
          {level.switches.map((node) => <i key={node.id} className={hud.activeSignals.includes(node.label) ? "active cyan" : ""}>{node.label}</i>)}
        </div>

        {level.id === 1 && hud.clones === 0 && !paused && !gameOver && !completed && !showHint && (
          <div className="tutorial-callout">
            <span>01 / MAKE A MEMORY</span>
            <p>Jump to the upper catwalk, hold the amber plate, then commit with Q.</p>
            <div><kbd>A</kbd><kbd>D</kbd> MOVE <kbd>SPACE</kbd> JUMP <kbd>Q</kbd> COMMIT</div>
          </div>
        )}
        {level.id === 1 && hud.clones === 1 && !paused && !gameOver && !completed && !showHint && (
          <div className="tutorial-callout success-callout">
            <span>02 / FOLLOW YOUR PAST</span>
            <p>Let the echo hold A. Cross the gate, continue right, and commit while standing on ECHO PAD.</p>
          </div>
        )}
        {level.id === 1 && hud.clones >= 2 && !paused && !gameOver && !completed && !showHint && (
          <div className="tutorial-callout success-callout">
            <span>03 / ECHO LAUNCH</span>
            <p>Jump onto your grounded echo's head, then press jump again to reach the high exit floor.</p>
          </div>
        )}
        {level.id === 2 && !paused && !gameOver && !completed && !showHint && (
          <div className="tutorial-callout success-callout">
            <span>TEMPORAL MASS TRAINING</span>
            <p>Press E to carry the cube and E again to throw it onto A. Then build your echo staircase.</p>
          </div>
        )}
        {level.id === 3 && hud.clones === 0 && !paused && !gameOver && !completed && !showHint && (
          <div className="tutorial-callout success-callout">
            <span>RECORDED TRAJECTORY</span>
            <p>Throw the cube into SAFE, then commit. Its temporal projection will repeat that exact impact next loop.</p>
          </div>
        )}

        <button className="hint-tab" onClick={() => setShowHint((value) => !value)}>
          {showHint ? "CLOSE" : "NEED A HINT?"}
        </button>
        {showHint && <div className="hint-panel"><span>TACTICAL NOTE</span><p>{level.hint}</p></div>}

        <div className="touch-controls left-controls" aria-label="Movement controls">
          <button {...bindTouch("left")} aria-label="Move left">LEFT</button>
          <button {...bindTouch("right")} aria-label="Move right">RIGHT</button>
        </div>
        <div className="touch-controls right-controls" aria-label="Action controls">
          <button {...bindTouch("interact")} aria-label="Lift, throw, or interact">LIFT</button>
          <button {...bindTouch("jump")} className="jump-touch" aria-label="Jump">JUMP</button>
          <button onPointerDown={(event) => { event.preventDefault(); requestRef.current.commit = true; }} className="loop-touch" aria-label="Commit loop">LOOP</button>
        </div>

        {paused && (
          <div className="game-modal pause-modal">
            <div className="modal-kicker">TEMPORAL FLOW SUSPENDED</div>
            <h2>PAUSED</h2>
            <p>The echoes will wait. Causality will not.</p>
            <button className="primary-action" onClick={togglePause}>RESUME</button>
            <button onClick={retryLoop}>RETRY CURRENT LOOP</button>
            <button onClick={restartLevel}>RESTART LEVEL</button>
            <button onClick={onExit}>RETURN TO MENU</button>
          </div>
        )}

        {gameOver && (
          <div className="game-modal danger-modal">
            <div className="modal-kicker">CAUSALITY FAILURE</div>
            <h2>PARADOX COLLAPSE</h2>
            <p>Your past created a lethal outcome. Change the memory, change the future.</p>
            <button className="primary-action danger-action" onClick={retryLoop}>RETRY LOOP <kbd>ENTER</kbd></button>
            <button onClick={restartLevel}>ERASE ALL ECHOES</button>
            <button onClick={onExit}>RETURN TO MENU</button>
          </div>
        )}

        {completed && result && (
          <div className="game-modal complete-modal">
            <div className="modal-kicker">TIMELINE STABILIZED</div>
            <h2>SECTOR CLEARED</h2>
            <p>{level.title}</p>
            <div className="result-line"><span>SCORE <b>{result.score.toLocaleString()}</b></span><span>TIME <b>{formatTime(result.timeSeconds)}</b></span><span>LOOPS <b>{result.loops}</b></span></div>
            {level.id < 7 && onNextLevel ? (
              <button className="primary-action" onClick={onNextLevel}>PROCEED TO SECTOR 0{level.id + 1}</button>
            ) : (
              <button className="primary-action" onClick={onExit}>CONTAINMENT ESCAPED — ARCHIVE</button>
            )}
            <button onClick={restartLevel}>REPLAY SECTOR</button>
            <button onClick={onExit}>SECTOR SELECT</button>
          </div>
        )}
      </section>

      <footer className="game-footer">
        <span><kbd>A</kbd><kbd>D</kbd> MOVE</span>
        <span><kbd>SPACE</kbd> JUMP</span>
        <span><kbd>E</kbd> LIFT / THROW / USE</span>
        <span><kbd>Q</kbd> COMMIT LOOP</span>
        <span><kbd>R</kbd> RETRY LOOP</span>
        <span className="footer-brief">{level.briefing}</span>
      </footer>
    </main>
  );
}