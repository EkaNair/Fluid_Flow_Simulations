import {
  Camera,
  Eraser,
  Info,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { formatReynolds } from '../physics/constants';
import type { TelemetryData } from '../types/simulation';

interface TopHudProps {
  telemetry: TelemetryData;
  isPlaying: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onTogglePlay: () => void;
  onResetFlow: () => void;
  onClearObstacles: () => void;
  onExportSnapshot: () => void;
  onOpenPhysicsModal: () => void;
}

export function TopHud({
  telemetry,
  isPlaying,
  sidebarOpen,
  onToggleSidebar,
  onTogglePlay,
  onResetFlow,
  onClearObstacles,
  onExportSnapshot,
  onOpenPhysicsModal,
}: TopHudProps) {
  const regimeClass =
    telemetry.flowState === '2D Chaotic' ? 'turbulent' : telemetry.flowState.toLowerCase();

  return (
    <header className="top-hud">
      <div className="hud-brand">
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Collapse controls sidebar' : 'Expand controls sidebar'}
        >
          {sidebarOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
        </button>
        <div className="brand-title">
          <h1>AeroLab 2D</h1>
          <span>
            {telemetry.activeRegime === 'supersonic'
              ? 'Compressible Shock & Mach Solver (480×200)'
              : 'D2Q9 BGK Lattice Boltzmann (240×100)'}
          </span>
        </div>
      </div>

      {/* Live Scientific Telemetry Strip */}
      <div className="telemetry-strip">
        <div className={`regime-badge ${regimeClass}`}>
          <span className="dot" />
          {telemetry.flowState}
        </div>

        <div className="metric-chip" title="Reynolds Number (Re = U·L / ν_eff)">
          <span className="metric-label">Re</span>
          <span className="metric-value">{formatReynolds(telemetry.reynolds)}</span>
        </div>

        <div className="metric-chip" title="Freestream Mach Number (M = U / c)">
          <span className="metric-label">Mach</span>
          <span className="metric-value">M {telemetry.freestreamMach.toFixed(2)}</span>
        </div>

        {telemetry.activeRegime === 'supersonic' && telemetry.machConeAngleDeg !== null && (
          <div className="metric-chip" title="Mach Cone Half-Angle μ = arcsin(1/M)">
            <span className="metric-label">Mach μ</span>
            <span className="metric-value">{telemetry.machConeAngleDeg.toFixed(1)}°</span>
          </div>
        )}

        <div className="metric-chip" title="Frames Per Second">
          <span className="metric-label">FPS</span>
          <span className="metric-value">{telemetry.fps}</span>
        </div>

        {telemetry.activeRegime === 'subsonic' && (
          <div
            className="metric-chip"
            title={`LBM Stability Guards: u0=${telemetry.lbmU0.toFixed(3)} (≤0.14), τ=${telemetry.lbmTau.toFixed(3)} (≥0.53), Watchdog resets=${telemetry.watchdogResets}`}
          >
            <ShieldCheck size={13} color={telemetry.watchdogResets > 0 ? '#fbbf24' : '#2dd4bf'} />
            <span className="metric-value" style={{ fontSize: '11px', color: '#94a3b8' }}>
              τ={telemetry.lbmTau.toFixed(2)}
            </span>
          </div>
        )}
      </div>

      {/* Simulation Action Controls */}
      <div className="hud-actions">
        <button type="button" className="icon-btn primary" onClick={onTogglePlay}>
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          {isPlaying ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="icon-btn" onClick={onResetFlow}>
          <RotateCcw size={14} />
          Reset Flow
        </button>
        <button type="button" className="icon-btn danger" onClick={onClearObstacles}>
          <Eraser size={14} />
          Clear Obstacles
        </button>
        <button type="button" className="icon-btn" onClick={onExportSnapshot}>
          <Camera size={14} />
          Export Snapshot (PNG)
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onOpenPhysicsModal}
          title="Physics glossary, assumptions & numerical limits"
        >
          <Info size={14} />
          Physics &amp; Limits
        </button>
      </div>
    </header>
  );
}