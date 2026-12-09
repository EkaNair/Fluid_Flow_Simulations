import { Layers, X } from 'lucide-react';
import { LBM_NX, LBM_NY, SUPERSONIC_NX, SUPERSONIC_NY } from '../physics/constants';

interface MaskArchitectureModalProps {
  open: boolean;
  solidCells: number;
  totalCells: number;
  onClose: () => void;
}

export function MaskArchitectureModal({
  open,
  solidCells,
  totalCells,
  onClose,
}: MaskArchitectureModalProps) {
  if (!open) return null;

  const pct = totalCells > 0 ? ((solidCells / totalCells) * 100).toFixed(2) : '0.00';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers size={16} color="#a78bfa" />
            <strong style={{ fontSize: '13.5px', color: '#f8fafc' }}>
              2D Mask Architecture
            </strong>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} style={{ height: 26, padding: '0 7px' }}>
            <X size={14} />
          </button>
        </div>

        <div className="modal-body">
          <p>
            Obstacles are decoupled from rendering and stored in a contiguous binary{' '}
            <code style={{ color: '#7dd3fc' }}>Uint8Array</code> grid mask (
            <strong style={{ color: '#f8fafc' }}>1 = Solid</strong>,{' '}
            <strong style={{ color: '#f8fafc' }}>0 = Fluid</strong>). The Subsonic D2Q9 LBM solver
            applies half-way bounce-back directly against the{' '}
            <code style={{ color: '#7dd3fc' }}>
              {LBM_NX}×{LBM_NY}
            </code>{' '}
            mask, while the Supersonic Shock Solver computes signed-distance normals and shock
            boundaries on the{' '}
            <code style={{ color: '#7dd3fc' }}>
              {SUPERSONIC_NX}×{SUPERSONIC_NY}
            </code>{' '}
            mask.
          </p>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: '8px',
              padding: '8px 10px',
              borderRadius: '6px',
              background: '#050810',
              border: '1px solid rgba(148,163,184,0.16)',
              fontFamily: 'var(--font-mono)',
              fontSize: '11px',
            }}
          >
            <div>
              <div style={{ color: '#64748b', fontSize: '10px' }}>LBM BUFFER</div>
              <div style={{ color: '#e2e8f0', fontWeight: 600 }}>
                {LBM_NX}×{LBM_NY} ({totalCells.toLocaleString()} B)
              </div>
            </div>
            <div>
              <div style={{ color: '#64748b', fontSize: '10px' }}>SOLID CELLS</div>
              <div style={{ color: '#38bdf8', fontWeight: 600 }}>
                {solidCells.toLocaleString()} ({pct}%)
              </div>
            </div>
            <div>
              <div style={{ color: '#64748b', fontSize: '10px' }}>SHOCK BUFFER</div>
              <div style={{ color: '#e2e8f0', fontWeight: 600 }}>
                {SUPERSONIC_NX}×{SUPERSONIC_NY} (96,000 B)
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
