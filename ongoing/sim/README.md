# 5 DOF Arm Studio

```bash
python3 -m http.server 8000
```

```mermaid
flowchart TD
    RC[robot.config.js] --> R[robot.js]
    M[math.js] --> R
    M --> IK[ik.solver.js]
    R --> IK

    R --> IR[ik.runner.js]
    IK --> IR

    IR --> JC[joint.controller.js]

    R --> RV[robot.visual.js]
    TU[three.utils.js] --> RV

    R --> EV[ellipsoid.visual.js]
    TU --> TM[target.marker.js]

    ST[scene.stage.js] --> SIM[sim.js]
    RV --> SIM
    EV --> SIM
    TM --> SIM
    KT[kin.table.js] --> SIM
    UI[ui.panel.js] --> SIM
    DU[dom.utils.js] --> UI

    IR --> SIM
    JC --> SIM
    IK --> SIM
    R --> SIM
    SC[sim.config.js] --> SIM
```

```md
├── sim.html
├── sim.css
├── sim.js                    # Application orchestration
├── sim.config.js             # Simulation and UI configuration
│
├── core/
│   ├── math.js               # Mathematical utilities
│   ├── robot.config.js       # Robot parameters and joint configuration
│   ├── robot.js              # Robot model and kinematics (FK, Jacobian)
│   ├── joint.controller.js   # Direct joint-space control
│   ├── ik.runner.js          # IK execution and state management
│   └── ik.solver.js          # Inverse kinematics algorithms
│
└── view/
    ├── three.utils.js        # Three.js utility functions
    ├── robot.visual.js       # Robot model rendering
    ├── ellipsoid.visual.js   # Manipulability ellipsoid visualization
    ├── target.marker.js      # Target marker and interaction
    ├── scene.stage.js        # Three.js scene, camera, renderer, controls
    ├── kin.table.js          # Kinematic information display
    ├── dom.utils.js          # DOM utilities
    └── ui.panel.js           # User interface and event handling
```
