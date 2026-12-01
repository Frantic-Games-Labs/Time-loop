import { useCallback, useEffect, useMemo, useState } from "react";
import Game from "./game/Game";
import { gameAudio } from "./game/audio";
import { levels } from "./game/levels";
import type { GameSettings, LevelResult, SaveData } from "./game/types";

type View = "menu" | "levels" | "how" | "settings" | "game";

const DEFAULT_SETTINGS: GameSettings = {
  sound: true,
  volume: 0.7,
  shake: true,
  reducedMotion: false,
};

const DEFAULT_SAVE: SaveData = {
  unlocked: 1,
  bestTimes: {},
  bestScores: {},
  scores: [],
};

function loadJson<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value ? { ...fallback, ...JSON.parse(value) } : fallback;
  } catch {
    return fallback;
  }
}

function formatTime(seconds?: number) {
  if (seconds === undefined) return "--:--";
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hundredths = Math.floor((seconds % 1) * 100);
  return `${minutes}:${secs.toString().padStart(2, "0")}.${hundredths.toString().padStart(2, "0")}`;
}

function BrandMark({ large = false }: { large?: boolean }) {
  return <span className={`brand-mark ${large ? "large-mark" : ""}`} aria-hidden="true"><i /><i /></span>;
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h13M14 7l5 5-5 5" />
    </svg>
  );
}

function MenuButton({ children, onClick, primary = false }: { children: React.ReactNode; onClick: () => void; primary?: boolean }) {
  return (
    <button className={`menu-button ${primary ? "primary-menu-button" : ""}`} onClick={onClick}>
      <span>{children}</span><ArrowIcon />
    </button>
  );
}

function AtmosphericScene() {
  return (
    <div className="menu-scene" aria-hidden="true">
      <div className="scene-light" />
      <div className="scene-ring ring-one" />
      <div className="scene-ring ring-two" />
      <div className="scene-ring ring-three" />
      <div className="facility-lines">
        {Array.from({ length: 8 }).map((_, index) => <i key={index} />)}
      </div>
      <div className="menu-platform" />
      <div className="scene-gate"><i /><i /><i /></div>
      <div className="scene-actor actor-ghost ghost-two"><i /><b /></div>
      <div className="scene-actor actor-ghost"><i /><b /></div>
      <div className="scene-actor actor-present"><i /><b /></div>
      <div className="temporal-scan scan-a" />
      <div className="temporal-scan scan-b" />
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<View>("menu");
  const [activeLevel, setActiveLevel] = useState(1);
  const [save, setSave] = useState<SaveData>(() => loadJson("ypiye-save-v1", DEFAULT_SAVE));
  const [settings, setSettings] = useState<GameSettings>(() => loadJson("ypiye-settings-v1", DEFAULT_SETTINGS));

  useEffect(() => {
    localStorage.setItem("ypiye-save-v1", JSON.stringify(save));
  }, [save]);

  useEffect(() => {
    localStorage.setItem("ypiye-settings-v1", JSON.stringify(settings));
    gameAudio.configure(settings);
    document.documentElement.classList.toggle("reduce-motion", settings.reducedMotion);
  }, [settings]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && view !== "menu" && view !== "game") setView("menu");
    };
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [view]);

  const openView = useCallback((next: View) => {
    gameAudio.start(settings);
    gameAudio.play("ui");
    setView(next);
  }, [settings]);

  const startLevel = useCallback((id: number) => {
    gameAudio.start(settings);
    gameAudio.play("ui");
    setActiveLevel(id);
    setView("game");
  }, [settings]);

  const handleComplete = useCallback((result: LevelResult) => {
    setSave((current) => {
      const bestTime = current.bestTimes[result.levelId];
      const bestScore = current.bestScores[result.levelId];
      return {
        unlocked: Math.max(current.unlocked, Math.min(levels.length, result.levelId + 1)),
        bestTimes: {
          ...current.bestTimes,
          [result.levelId]: bestTime === undefined ? result.timeSeconds : Math.min(bestTime, result.timeSeconds),
        },
        bestScores: {
          ...current.bestScores,
          [result.levelId]: bestScore === undefined ? result.score : Math.max(bestScore, result.score),
        },
        scores: [{ ...result, at: new Date().toISOString() }, ...current.scores]
          .sort((a, b) => b.score - a.score)
          .slice(0, 10),
      };
    });
  }, []);

  const topScores = useMemo(() => save.scores.slice(0, 4), [save.scores]);
  const recommendedLevel = Math.min(save.unlocked, levels.length);

  if (view === "game") {
    const level = levels.find((entry) => entry.id === activeLevel) ?? levels[0];
    return (
      <Game
        key={level.id}
        level={level}
        settings={settings}
        onExit={() => setView("levels")}
        onNextLevel={() => {
          if (activeLevel < levels.length) {
            setActiveLevel((curr) => curr + 1);
          } else {
            setView("levels");
          }
        }}
        onComplete={handleComplete}
      />
    );
  }

  return (
    <main className="app-shell">
      <AtmosphericScene />
      <div className="noise-layer" aria-hidden="true" />
      <header className="menu-header">
        <button className="header-brand" onClick={() => openView("menu")} aria-label="Home">
          <BrandMark />
          <span>CHRONOS FACILITY<small>SUBJECT 07 / CONTAINMENT ACTIVE</small></span>
        </button>
        <div className="header-status"><i /> TEMPORAL LINK ONLINE</div>
        {view !== "menu" && <button className="back-button" onClick={() => openView("menu")}>BACK <kbd>ESC</kbd></button>}
      </header>

      {view === "menu" && (
        <section className="menu-layout">
          <div className="title-block">
            <div className="title-kicker"><span>AN ECHO-DRIVEN PUZZLE PLATFORMER</span><i /></div>
            <h1>YOUR PAST<br />IS YOUR<br /><em>ENEMY</em></h1>
            <p>Record your actions. Outwit your echoes. Escape the loop.</p>
          </div>

          <nav className="main-menu" aria-label="Main menu">
            <MenuButton primary onClick={() => startLevel(recommendedLevel)}>
              {save.unlocked > 1 ? `CONTINUE / SECTOR 0${recommendedLevel}` : "ENTER THE LOOP"}
            </MenuButton>
            <MenuButton onClick={() => openView("levels")}>SELECT SECTOR</MenuButton>
            <MenuButton onClick={() => openView("how")}>HOW TO PLAY</MenuButton>
            <MenuButton onClick={() => openView("settings")}>SETTINGS</MenuButton>
          </nav>

          <aside className="archive-panel">
            <div className="archive-title"><span>LOCAL ARCHIVE</span><small>TOP RUNS</small></div>
            {topScores.length ? topScores.map((score, index) => (
              <div className="score-row" key={`${score.at}-${index}`}>
                <b>{String(index + 1).padStart(2, "0")}</b>
                <span>SECTOR {String(score.levelId).padStart(2, "0")}<small>{formatTime(score.timeSeconds)} / {score.loops} LOOPS</small></span>
                <strong>{score.score.toLocaleString()}</strong>
              </div>
            )) : (
              <div className="empty-archive">NO STABLE TIMELINES RECORDED</div>
            )}
          </aside>

          <div className="menu-note">
            <span>20.0</span>
            <p>SECONDS UNTIL<br />TIMELINE RESET</p>
          </div>
        </section>
      )}

      {view === "levels" && (
        <section className="content-page level-page">
          <div className="page-heading">
            <span>FACILITY MAP / 07 SECTORS</span>
            <h2>SELECT A TIMELINE</h2>
            <p>Each chamber is built around one truth: the actions you record become the world you inherit.</p>
          </div>
          <div className="level-list">
            {levels.map((level) => {
              const locked = level.id > save.unlocked;
              const complete = save.bestScores[level.id] !== undefined;
              return (
                <button key={level.id} disabled={locked} className={`${locked ? "locked" : ""} ${complete ? "complete" : ""}`} onClick={() => startLevel(level.id)}>
                  <span className="level-number">0{level.id}</span>
                  <span className="level-copy"><small>{level.codename}</small><b>{level.title}</b><em>{locked ? "DATA ENCRYPTED" : level.briefing}</em></span>
                  <span className="level-record"><small>{complete ? "BEST TIMELINE" : locked ? "LOCKED" : "UNRESOLVED"}</small><b>{complete ? formatTime(save.bestTimes[level.id]) : "--:--"}</b><em>{complete ? `${save.bestScores[level.id].toLocaleString()} PTS` : `PAR ${level.parLoops} LOOPS`}</em></span>
                  <ArrowIcon />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {view === "how" && (
        <section className="content-page how-page">
          <div className="page-heading">
            <span>SUBJECT ORIENTATION / READ CAREFULLY</span>
            <h2>YOU ARE YOUR OWN SOLUTION</h2>
            <p>Every twenty seconds, the chamber resets. You do not.</p>
          </div>
          <div className="loop-diagram">
            <div className="diagram-line" />
            <div className="diagram-step">
              <b>01</b><i className="mini-actor present-mini" /><span><strong>ACT</strong><small>Move, jump, and interact. Every position and input is recorded exactly.</small></span>
            </div>
            <div className="diagram-step">
              <b>02</b><i className="loop-symbol">20</i><span><strong>COMMIT</strong><small>Wait for the timer or press Q. The room rewinds to its initial state.</small></span>
            </div>
            <div className="diagram-step">
              <b>03</b><i className="mini-actor ghost-mini" /><span><strong>COOPERATE</strong><small>Echoes replay carried and thrown mass cubes. Their temporal cubes hold plates and become platforms too.</small></span>
            </div>
            <div className="diagram-step">
              <b>04</b><i className="exit-symbol" /><span><strong>ESCAPE</strong><small>Build a stable sequence, avoid the mistakes you recorded, and reach the exit.</small></span>
            </div>
          </div>
          <div className="control-board">
            <span><kbd>A</kbd><kbd>D</kbd><b>MOVE</b></span>
            <span><kbd>SPACE</kbd><b>JUMP</b></span>
            <span><kbd>E</kbd><b>LIFT / THROW / USE</b></span>
            <span><kbd>Q</kbd><b>COMMIT LOOP</b></span>
            <span><kbd>R</kbd><b>RETRY LOOP</b></span>
            <span><kbd>ESC</kbd><b>PAUSE</b></span>
          </div>
          <p className="echo-physics-note"><b>TEMPORAL MASS:</b> Press E near a cube to carry it; press E again to throw. Every loop records the cube's full path, creating a temporal copy that can hold plates, strike terminals, and support your weight.</p>
          <button className="large-cta" onClick={() => startLevel(1)}>BEGIN ORIENTATION <ArrowIcon /></button>
        </section>
      )}

      {view === "settings" && (
        <section className="content-page settings-page">
          <div className="page-heading">
            <span>SYSTEM CALIBRATION</span>
            <h2>SETTINGS</h2>
            <p>Tune the containment interface for this device.</p>
          </div>
          <div className="settings-list">
            <label>
              <span><b>SOUND SYSTEM</b><small>Ambient facility audio and gameplay feedback</small></span>
              <button className={`toggle ${settings.sound ? "on" : ""}`} onClick={() => setSettings((value) => ({ ...value, sound: !value.sound }))} aria-pressed={settings.sound}><i /></button>
            </label>
            <label>
              <span><b>MASTER VOLUME</b><small>Overall output level</small></span>
              <input aria-label="Master volume" type="range" min="0" max="1" step="0.05" value={settings.volume} onChange={(event) => setSettings((value) => ({ ...value, volume: Number(event.target.value) }))} />
              <output>{Math.round(settings.volume * 100)}%</output>
            </label>
            <label>
              <span><b>IMPACT SHAKE</b><small>Camera feedback for landings, hazards, and rewinds</small></span>
              <button className={`toggle ${settings.shake ? "on" : ""}`} onClick={() => setSettings((value) => ({ ...value, shake: !value.shake }))} aria-pressed={settings.shake}><i /></button>
            </label>
            <label>
              <span><b>REDUCED MOTION</b><small>Minimize trails, flashes, and interface movement</small></span>
              <button className={`toggle ${settings.reducedMotion ? "on" : ""}`} onClick={() => setSettings((value) => ({ ...value, reducedMotion: !value.reducedMotion }))} aria-pressed={settings.reducedMotion}><i /></button>
            </label>
          </div>
          <div className="settings-actions">
            <button onClick={() => setSettings(DEFAULT_SETTINGS)}>RESTORE DEFAULTS</button>
            <button className="danger-text" onClick={() => {
              if (window.confirm("Erase all unlocked sectors and local records?")) setSave(DEFAULT_SAVE);
            }}>ERASE PROGRESS</button>
          </div>
        </section>
      )}

      <footer className="menu-footer">
        <span>BUILD 1.0.7 / LOCAL SIMULATION</span>
        <span>KEYBOARD + TOUCH ENABLED</span>
        <span className="footer-warning"><i /> CAUSALITY BREACH DETECTED</span>
      </footer>
    </main>
  );
}