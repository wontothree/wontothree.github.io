/* =========================================
   IK RUNNER
   Holds the joint state (q, qdot) and steps
   the IK solver.
   ========================================= */

export class IKRunner {
  constructor({ robot, ik, initialPosition, control, dt = 1 / 60 }) {
    this.robot = robot;
    this.ik = ik;
    this.initialPosition = initialPosition;
    this.dt = dt;

    this.dof = initialPosition.length;

    this.q = [...initialPosition];
    this.qdot = Array(this.dof).fill(0);

    this.running = false;

    this.control = { ...control };
  }

  /* =====================================
     CONTROL PARAMETERS
     ===================================== */

  setControl(partial) {
    Object.assign(this.control, partial);
  }

  /* =====================================
     RUN STATE
     ===================================== */

  start() {
    this.running = true;
  }

  pause() {
    this.running = false;
  }

  stop() {
    this.pause();
    this.qdot.fill(0);
  }

  reset() {
    this.stop();
    this.q = [...this.initialPosition];
  }

  /* =====================================
     IK EXECUTION
     ===================================== */

  step(target) {
    if (!this.running) return null;

    const res = this.ik.step(
      this.q,
      target,
      this.control,
      this.dt
    );

    if (res.status === "reached") {
      this.running = false;
      this.qdot = res.qdot;
      return "reached";
    }

    if (res.status === "singular") {
      this.running = false;
      return "singular";
    }

    this.q = res.q;
    this.qdot = res.qdot;

    return "moving";
  }
}