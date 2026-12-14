import { spaces } from "herdr";

const OFFSET = 56;
const KICK = 48;
const RETRIES = 4;
const FADE = { duration: 200, easing: "ease-out" };
const SPRING = { response: 300, damping: 1, epsilon: 0.5 };

export class Slide {
  constructor() {
    this.id = null;
    this.at = -1;
    this.dir = 1;
    this.n = 0;
    this.drawn = 0;
    this.entering = false;
  }

  sync(cx) {
    const list = spaces();
    const at = list.findIndex(s => s.active);
    const id = at < 0 ? null : list[at].id;
    if (id === this.id) return;
    const previous = this.at;
    const first = this.id === null;
    this.id = id;
    this.at = at;
    if (first || id === null || at === previous) return;
    const step = at - previous;
    const wrapped = list.length > 2 && Math.abs(step) === list.length - 1;
    this.dir = (wrapped ? -Math.sign(step) : Math.sign(step)) || 1;
    this.n++;
    this.entering = true;
    const n = this.n;
    cx.spawn(async cx => {
      for (let i = 0; i < RETRIES; i++) {
        await cx.sleep(KICK);
        if (this.n !== n) return;
        if (this.drawn === n) break;
      }
      this.entering = false;
      cx.notify();
    });
  }

  mark() {
    if (this.entering) this.drawn = this.n;
  }

  slide(el, id) {
    this.mark();
    return el.id(`${id}-${this.n}`).relative()
      .left(this.entering ? this.dir * OFFSET : 0)
      .opacity(this.entering ? 0.35 : 1)
      .spring("left", SPRING)
      .transition("opacity", FADE);
  }

  fade(el, id) {
    this.mark();
    return el.id(`${id}-${this.n}`)
      .opacity(this.entering ? 0.35 : 1)
      .transition("opacity", FADE);
  }
}
