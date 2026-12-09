# AeroLab 2D — Fluid Flow & Aerodynamics Simulator

An interactive, client-side 2D Computational Fluid Dynamics (CFD) wind-tunnel simulator built with **React**, **TypeScript**, **Vite**, and **HTML5 Canvas**. Designed to visualize subsonic incompressible flow, laminar-to-turbulent wake transitions, and supersonic shockwave formations in real time.

**Live Demo:** https://fluid-flow-simulations.vercel.app/

## Key Features

### Dual-Regime Physics Engine
- **Subsonic Mode (240 × 100 2D D2Q9 Lattice Boltzmann Method):**
  - Solves the discrete Boltzmann equation using a BGK single-relaxation-time collision operator, half-way bounce-back solid boundaries, Guo non-equilibrium inlet conditions, specular free-slip tunnel walls, and an 8-cell viscous sponge outflow layer.
  - Real-time Reynolds number ($Re$) scaling demonstrates the transition from smooth laminar flow to unsteady Kármán vortex streets and turbulent wakes.
  - Enforces numerical stability bounds ($u_0 \le 0.14$, $\tau \ge 0.53$) with an automatic NaN/divergence watchdog that recovers cleanly without crashing the canvas.
- **Supersonic Mode (480 × 200 Compressible Shock & Mach Solver, $M = 1.05\text{–}4.0$ in Air):**
  - Combines Mach cone geometry ($\sin \mu = 1/M$), weak-branch $\theta\text{–}\beta\text{–}M$ oblique shock attachment/detachment, outer-envelope Billig detached bow shocks, Prandtl–Meyer expansion fans, and contour-following parabolic wakes that conform to arbitrary asymmetric and non-convex silhouettes.
  - Water remains capped in the subsonic/high-$Re$ regime to reflect its high acoustic speed ($c \approx 1{,}480\text{ m/s}$) and cavitation physics.

### Obstacle & CAD-Ready 2D Mask Pipeline
- **Built-in Profiles:** Cylinder, NACA 2412 Airfoil, Supersonic Wedge, and Flat Plate rendered via crisp, anti-aliased vector paths decoupled from the physics grid.
- **Custom 2D Image Upload (`PNG`, `JPG`, `SVG`):** Rasterizes uploaded images into a unified `Uint8Array` solid collision mask with live controls for alpha/luminance cutoff, mask inversion, scale, rotation/AoA, and click-and-drag repositioning.
- **Interactive Sketching:** Freehand draw and erase brushes for sketching or editing obstacles directly inside the wind tunnel.
- **Extensible Architecture:** The `Uint8Array` solid mask interface includes a documented hook (`sliceSTLTo2DMaskHook`) structured to accept 2D cross-section slices from 3D CAD meshes (`.STL`) in future iterations.

### Adjustable Flow Source & Visualization Overlays
- **Working Fluids:** Switch between **Air** ($\rho = 1.225\text{ kg/m}^3$, $\nu = 1.5 \times 10^{-5}\text{ m}^2/\text{s}$, $c = 343\text{ m/s}$) and **Water** ($\rho = 998\text{ kg/m}^3$, $\nu = 1.0 \times 10^{-6}\text{ m}^2/\text{s}$, $c = 1{,}480\text{ m/s}$).
- **Source Geometry Controls:** Adjust freestream speed / Mach number, fluid viscosity ($Re$ multiplier), inlet nozzle aperture width, vertical offset, and jet impact angle ($-30^\circ$ to $+30^\circ$).
- **Visualization Fields & Telemetry:**
  - **Mach Number / Speed Gradient:** Instantaneous velocity heatmap with a calibrated Mach colorbar legend.
  - **Vorticity ($\nabla \times \mathbf{u}$):** Diverging curl field highlighting boundary-layer separation and vortex shedding.
  - **Aftermath Field:** Exponential moving average of local Mach number mapping the persistent speed-gradient wake.
  - **Overlays & Live HUD:** Toggleable tracer particles, streamlines, velocity arrows, and vector shockwave curves, alongside real-time $Re$, freestream Mach, flow regime badge, FPS, cursor hover probe (velocity, local Mach, vorticity), and **Export Snapshot (PNG)**.

---

## Tech Stack

- **Frontend & UI:** React, TypeScript, Vite
- **Physics & Rendering:** Custom TypeScript D2Q9 LBM / Compressible Shock solvers + HiDPI HTML5 Canvas dual-layer renderer
- **Deployment:** Static client-side build hosted on Vercel

---

## Local Setup & Development

1. **Clone the repository:**
   ```bash
   git clone [https://github.com/EkaNair/Fluid_Flow_Simulations.git](https://github.com/EkaNair/Fluid_Flow_Simulations.git)
   cd Fluid_Flow_Simulations
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Start the local development server:**
   ```bash
   npm run dev
   ```
   Open the local URL printed in the terminal (typically `http://localhost:5173`).

4. **Create and preview a production build:**
   ```bash
   npm run build
   npm run preview
   ```

---

## Deployment (Vercel)

All CFD computations run client-side in the browser with no backend or environment variables required:

1. Push the repository to GitHub.
2. Import the repository into [Vercel](https://vercel.com).
3. Keep the default **Vite** preset (`Build Command: npm run build`, `Output Directory: dist`) and click **Deploy**.
