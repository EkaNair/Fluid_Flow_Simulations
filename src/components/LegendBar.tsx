import {
  AFTERMATH_STOPS,
  DIVERGENCE_STOPS,
  MACH_STOPS,
  VORTICITY_STOPS,
  stopsToCssGradient,
} from '../rendering/colormaps';
import type { InteractionTool, ProbeReading, VisualizationMode } from '../types/simulation';

interface LegendBarProps {
  visualization: VisualizationMode;
  machScaleMax: number;
  probe: ProbeReading | null;
  tool: InteractionTool;
}

export function LegendBar({ visualization, machScaleMax, probe, tool }: LegendBarProps) {
  let title = 'Mach Number / Speed';
  let gradient = stopsToCssGradient(MACH_STOPS);
  let ticks: string[] = [];

  if (visualization === 'mach') {
    title = 'Mach Number (M)';
    gradient = stopsToCssGradient(MACH_STOPS);
    ticks = [
      '0.00',
      (machScaleMax * 0.25).toFixed(2),
      (machScaleMax * 0.5).toFixed(2),
      (machScaleMax * 0.75).toFixed(2),
      `${machScaleMax.toFixed(2)} M`,
    ];
  } else if (visualization === 'vorticity') {
    title = 'Vorticity (∇×u)';
    gradient = stopsToCssGradient(VORTICITY_STOPS);
    ticks = ['−ω (CW)', '−0.5ω', '0 (Irrotational)', '+0.5ω', '+ω (CCW)'];
  } else if (visualization === 'divergence') {
    title = 'Divergence (∇·u)';
    gradient = stopsToCssGradient(DIVERGENCE_STOPS);
    ticks = ['− (Compress)', '−0.5', '0 (Incomp.)', '+0.5', '+ (Expand)'];
  } else {
    title = 'Aftermath (Avg M)';
    gradient = stopsToCssGradient(AFTERMATH_STOPS);
    ticks = [
      '0.00',
      (machScaleMax * 0.25).toFixed(2),
      (machScaleMax * 0.5).toFixed(2),
      (machScaleMax * 0.75).toFixed(2),
      `${machScaleMax.toFixed(2)} M`,
    ];
  }

  return (
    <footer className="legend-bar">
      <div className="colorbar-wrap">
        <span className="colorbar-title">{title}</span>
        <div className="colorbar-track-col">
          <div className="colorbar-gradient" style={{ background: gradient }} />
          <div className="colorbar-ticks">
            {ticks.map((t) => (
              <span key={t}>{t}</span>
            ))}
          </div>
        </div>
      </div>

      <div className="legend-hint">
        {probe && probe.active ? (
          probe.isSolid ? (
            <span style={{ color: '#94a3b8' }}>PROBE: SOLID OBSTACLE BOUNDARY</span>
          ) : (
            <span style={{ color: '#bae6fd' }}>
              PROBE: {probe.speedMs.toFixed(1)} m/s &nbsp;|&nbsp; M {probe.mach.toFixed(3)}{' '}
              &nbsp;|&nbsp; ω {probe.vorticity.toFixed(0)} s⁻¹ &nbsp;|&nbsp; ∇·u{' '}
              {probe.divergence.toFixed(0)} s⁻¹
            </span>
          )
        ) : tool === 'draw' ? (
          'Click & drag on wind tunnel to paint solid obstacle cells'
        ) : tool === 'erase' ? (
          'Click & drag on wind tunnel to erase obstacle cells'
        ) : (
          'Hover for live probe telemetry • Drag obstacle to reposition'
        )}
      </div>
    </footer>
  );
}