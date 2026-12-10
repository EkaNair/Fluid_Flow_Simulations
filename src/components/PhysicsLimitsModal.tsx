import { Info, X } from 'lucide-react';

interface PhysicsLimitsModalProps {
    open: boolean;
    onClose: () => void;
}

export function PhysicsLimitsModal({ open, onClose }: PhysicsLimitsModalProps) {
    if (!open) return null;

    return (
        <div className="modal-backdrop" onClick={onClose}>
            <div className="modal-card" style={{ maxWidth: '580px' }} onClick={(e) => e.stopPropagation()}>
                <div className="modal-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Info size={16} color="#38bdf8" />
                        <strong style={{ fontSize: '13.5px', color: '#f8fafc' }}>
                            Physics Model, Glossary &amp; Limits
                        </strong>
                    </div>
                    <button
                        type="button"
                        className="icon-btn"
                        onClick={onClose}
                        style={{ height: 26, padding: '0 7px' }}
                    >
                        <X size={14} />
                    </button>
                </div>

                <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div>
                        <div style={{ color: '#7dd3fc', fontWeight: 600, fontSize: '11.5px', marginBottom: '4px' }}>
                            TELEMETRY &amp; FIELD GLOSSARY
                        </div>
                        <ul style={{ margin: 0, paddingLeft: '16px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Reynolds Number (Re = U·L / ν_eff):</strong> Ratio
                                of inertial to viscous forces using a 2.5 cm test model. Textbook Kármán vortex
                                shedding behind a cylinder appears near Re ≈ 100–200.
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Relaxation Time (τ):</strong> D2Q9 BGK collision
                                parameter setting lattice viscosity ν_lat = (τ − 0.5) / 3. Clamped to τ ≥ 0.53 with
                                lattice speed u₀ ≤ 0.14 to prevent numerical divergence.
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Vorticity (∇×u) &amp; Divergence (∇·u):</strong>{' '}
                                Curl highlights rotational shear and vortex shedding; divergence highlights local
                                compressibility (≈ 0 in subsonic flow, sharply negative across compression shocks,
                                and positive in Prandtl–Meyer expansion fans).
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Aftermath (Avg M):</strong> Exponential moving
                                average of local Mach number mapping the persistent velocity-deficit wake.
                            </li>
                        </ul>
                    </div>

                    <div
                        style={{
                            padding: '9px 11px',
                            borderRadius: '6px',
                            background: '#050810',
                            border: '1px solid rgba(148,163,184,0.16)',
                        }}
                    >
                        <div style={{ color: '#fbbf24', fontWeight: 600, fontSize: '11.5px', marginBottom: '4px' }}>
                            ASSUMPTIONS &amp; PHYSICAL BOUNDARIES
                        </div>
                        <ul style={{ margin: 0, paddingLeft: '16px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Low-Mach LBM Bound (M &lt; 0.3):</strong> Standard
                                D2Q9 BGK Lattice Boltzmann relies on a weakly compressible low-Mach expansion; subsonic
                                accuracy is highest below M ≈ 0.3.
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>2D Chaotic vs. True Turbulence:</strong> True 3D
                                Kolmogorov turbulence requires vortex stretching (ω·∇)u, which vanishes identically in
                                2D. High-Re subsonic wakes are therefore labeled <em>2D Chaotic</em> rather than
                                turbulent.
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Supersonic Analytical/Geometric Model:</strong> To
                                hold 60 FPS in the browser, M &gt; 1 couples exact gas-dynamics relations (Billig bow
                                shocks, θ–β–M oblique shocks, Prandtl–Meyer expansions) with a steady parabolic wake
                                sweep rather than a full unsteady compressible Euler/Navier–Stokes PDE solver.
                            </li>
                            <li>
                                <strong style={{ color: '#f8fafc' }}>Water Subsonic Cap:</strong> Water stays subsonic
                                due to its high sound speed (~1,480 m/s) and the onset of hydrodynamic cavitation well
                                before stable shock regimes.
                            </li>
                        </ul>
                    </div>
                </div>
            </div>
        </div>
    );
}