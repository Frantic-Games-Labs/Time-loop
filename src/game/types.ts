export type InputState = {
  left: boolean;
  right: boolean;
  jump: boolean;
  interact: boolean;
};

export type RecordedFrame = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: -1 | 1;
  grounded: boolean;
  interact: boolean;
  crates: RecordedCrateFrame[];
};

export type RecordedCrateFrame = {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  vx: number;
  vy: number;
  carried: boolean;
};

export type Recording = {
  id: number;
  frames: RecordedFrame[];
};

export type Rect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type MovingPlatform = {
  axis: "x" | "y";
  distance: number;
  period: number;
  phase?: number;
};

export type PlatformDef = Rect & {
  id?: string;
  moving?: MovingPlatform;
  style?: "floor" | "block" | "catwalk";
  label?: string;
};

export type PlateDef = Rect & {
  id: string;
  label: string;
};

export type CrateDef = Rect & {
  id: string;
  label?: string;
};

export type SwitchDef = Rect & {
  id: string;
  label: string;
  timedTicks?: number;
};

export type DoorDef = Rect & {
  id: string;
  requires?: string[];
  blockedBy?: string[];
  label?: string;
};

export type HazardDef = Rect & {
  id: string;
  kind: "laser" | "spikes" | "void";
  requires?: string[];
  disabledBy?: string[];
  moving?: MovingPlatform;
};

export type LevelDef = {
  id: number;
  title: string;
  codename: string;
  briefing: string;
  objective: string;
  hint: string;
  width?: number;
  spawn: { x: number; y: number };
  platforms: PlatformDef[];
  crates?: CrateDef[];
  plates: PlateDef[];
  switches: SwitchDef[];
  doors: DoorDef[];
  hazards: HazardDef[];
  exit: Rect;
  parLoops: number;
  maxClones: number;
};

export type GameSettings = {
  sound: boolean;
  volume: number;
  shake: boolean;
  reducedMotion: boolean;
};

export type LevelResult = {
  levelId: number;
  score: number;
  loops: number;
  deaths: number;
  timeSeconds: number;
};

export type SaveData = {
  unlocked: number;
  bestTimes: Record<number, number>;
  bestScores: Record<number, number>;
  scores: Array<LevelResult & { at: string }>;
};