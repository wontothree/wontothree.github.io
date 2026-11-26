import { RAD } from "./math.js";

/* =========================================
   JOINT CONTROLLER
   Handles manual joint control.
   ========================================= */

export class JointController {
  constructor(runner) {
    this.runner = runner;

    this.lastChangeTime = Array(runner.dof).fill(
      performance.now()
    );
  }

  /* =====================================
     MANUAL JOINT CONTROL
     ===================================== */

  // Set one joint (degrees) and estimate velocity in rad/s
  setJoint(i, value, now = performance.now()) {
    const { q, qdot } = this.runner;

    this.runner.pause();

    const deltaDeg = value - q[i];

    const dt = Math.max(
      (now - this.lastChangeTime[i]) / 1000,
      0.001
    );

    qdot[i] = (deltaDeg * RAD) / dt;

    q[i] = value;

    this.lastChangeTime[i] = now;
  }

  // Zero joint velocities that have not changed recently
  decayVel(now = performance.now()) {
    for (let i = 0; i < this.runner.dof; i++) {
      if (
        now - this.lastChangeTime[i] > 50
      ) {
        this.runner.qdot[i] = 0;
      }
    }
  }
}