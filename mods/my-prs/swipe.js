import { run } from "herdr";

const GESTURE = 40;
const WHEEL = 60;
const WHEEL_GAP = 300;
const WHEEL_LOCK = 350;
const STALE = 400;

export function swipeHandler(owner) {
  return (e, cx) => {
    const s = owner.swipeState || (owner.swipeState = { live: false, armed: false, phased: false, sum: 0, at: 0, wheelAt: 0, lock: 0 });
    const phase = e.touch_phase;
    const now = Date.now();
    if (phase === "started") {
      s.live = true;
      s.armed = true;
      s.phased = true;
      s.sum = 0;
    } else if (phase === "ended" || phase === "cancelled") {
      s.live = false;
      s.armed = false;
      s.phased = true;
      s.sum = 0;
      return;
    } else if (s.live && now - s.at > STALE) {
      s.live = false;
      s.armed = false;
    }
    const { x, y } = e.delta;
    if (Math.abs(x) <= Math.abs(y)) return;
    cx.stop_propagation();
    s.at = now;
    if (s.live) {
      if (!s.armed) return;
      s.sum += x;
      if (Math.abs(s.sum) < GESTURE) return;
      s.armed = false;
      run(s.sum < 0 ? "space.next" : "space.prev");
      s.sum = 0;
      return;
    }
    if (s.phased && !e.delta_lines) return;
    if (now < s.lock) return;
    if (now - s.wheelAt > WHEEL_GAP) s.sum = 0;
    s.wheelAt = now;
    s.sum += x;
    if (Math.abs(s.sum) < WHEEL) return;
    run(s.sum < 0 ? "space.next" : "space.prev");
    s.sum = 0;
    s.lock = now + WHEEL_LOCK;
  };
}
