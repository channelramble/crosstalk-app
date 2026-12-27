/**
 * Keeps an iPhone or iPad from scrolling the whole page when its keyboard comes up.
 *
 * WebKit scrolls the page to bring the field to the middle of what the keyboard leaves visible, even a field that's in
 * sight already, and even if it was focused with `preventScroll`. All the app could do was move itself back a few frames
 * later (viewport.ts, `--app-top`): on every tap into the message box, and every return to the app with the keyboard up,
 * the whole chat was seen dropping and sliding back.
 *
 * WebKit leaves the page alone for a field that's see-through when it decides: it takes it for a hidden one. It decides
 * once the keyboard is loaded, up to a second after the tap the first time. So a field is see-through from the focus
 * until its keyboard is there, and a copy of it, drawn the same in the same place, is what's seen meanwhile. The field
 * itself is the one tapped and typed into all along; the first letter shows it again at once.
 *
 * None of this can be seen in the browser tests: only iOS scrolls so. It was measured in the iPhone simulator, in Safari
 * and as a home-screen app: the page's scroll and the chat's place in every frame of a tap, a return and typing.
 */

/** Whether the keyboard comes up for this element. */
export const typingIn = (el: Element | null): el is HTMLElement =>
  !!el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range", "color", "file"].includes(el.type)) || (el as HTMLElement).isContentEditable);

/** How long a tapped field's keyboard may take to come up (it's loaded first). */
const ARRIVE_MS = 1500;
/** Back in the app with a field in use: how long its keyboard may take to come back too. */
const RETURN_MS = 1000;
/** Back too, but not as high as it was: how long it may still be on its way (Safari's own bars come and go). */
const NEAR_MS = 600;
/** It's there: how long until WebKit has decided. */
const SETTLE_MS = 250;
/** A field that gets the focus this soon after a touch gets a keyboard; one the app focuses by itself doesn't. */
const TOUCH_MS = 1000;

/** What a field looks like. */
const LOOK = ["font", "letter-spacing", "text-align", "text-indent", "text-transform", "text-shadow", "color", "background", "padding", "border-top", "border-right", "border-bottom", "border-left", "border-radius", "box-shadow"];

/** A picture of a field, over it (styles.css `field-copy`). `draw` brings it up to date with the field. */
function copyOf(field: HTMLInputElement | HTMLTextAreaElement) {
  const copy = document.createElement("div");
  const lines = field instanceof HTMLTextAreaElement;
  copy.className = lines ? "field-copy lines" : "field-copy";
  copy.setAttribute("aria-hidden", "true");
  // As in the field itself: one line of words is cut off inside the padding, lines of them scroll up to the field's edge.
  const inside = copy.appendChild(document.createElement("span"));
  const scrolled = lines ? copy : inside;
  copy.style.width = "100px";
  document.body.append(copy);
  // Where the page's own corner is, and how much bigger it's drawn (zoom.ts).
  const corner = copy.getBoundingClientRect();
  const scale = corner.width / 100 || 1;
  const px = (n: number) => `${n / scale}px`;
  const draw = () => {
    const at = field.getBoundingClientRect();
    const look = getComputedStyle(field);
    for (const name of LOOK) copy.style.setProperty(name, look.getPropertyValue(name));
    // What an empty field says has its own colour, and may be cut short where the words typed in would wrap.
    const hint = field.value ? null : getComputedStyle(field, "::placeholder");
    if (hint) copy.style.color = hint.color;
    Object.assign(inside.style, { whiteSpace: hint?.whiteSpace ?? "", textOverflow: hint?.textOverflow ?? "", overflow: lines && !hint ? "visible" : "hidden" });
    Object.assign(copy.style, { left: px(at.left - corner.left), top: px(at.top - corner.top), width: px(at.width), height: px(at.height) });
    const words = field.type === "password" ? "•".repeat(field.value.length) : field.value;
    // A last empty line counts only in a box to type in.
    const text = lines ? words.replace(/\n$/, "\n\n") : words;
    if (inside.textContent !== (text || field.placeholder)) inside.textContent = text || field.placeholder;
    scrolled.scrollTop = field.scrollTop;
    scrolled.scrollLeft = field.scrollLeft;
  };
  draw();
  return { draw, remove: () => copy.remove() };
}

export function keepPageStill() {
  let field: HTMLElement | undefined;
  let copy: ReturnType<typeof copyOf> | undefined;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let within = 0;
  // Back in the app: what to do once the keyboard is there again, or won't come.
  let back: (() => void) | undefined;
  let touched = -Infinity;
  // A tap brought no keyboard: one with keys is connected, and its owner wants to see the caret at once.
  let keys = false;

  const show = () => {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (field) delete field.dataset.unseen;
    copy?.remove();
    field = copy = back = undefined;
    within = 0;
  };
  const follow = () => {
    if (!field?.isConnected) return show();
    copy?.draw();
    frame = requestAnimationFrame(follow);
  };
  const hide = (el: HTMLElement) => {
    if (field === el) return;
    show();
    field = el;
    // First the picture, of the field as it is.
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      copy = copyOf(el);
      el.dataset.unseen = "";
    }
    frame = requestAnimationFrame(follow);
  };
  /** The keyboard should be there for good within this time, counted from the first word of it. */
  const expect = (ms: number) => {
    if (!field || within === ms) return;
    within = ms;
    clearTimeout(timer);
    timer = setTimeout(() => {
      keys = ms === ARRIVE_MS;
      const then = back;
      show();
      then?.();
    }, ms);
  };

  const touch = () => {
    touched = performance.now();
  };
  window.addEventListener("touchend", touch, { capture: true, passive: true });
  window.addEventListener("mousedown", touch, true);
  // Whoever moved the focus: a tap, the keyboard's own arrows, the app.
  window.addEventListener("focus", (e) => {
    const el = e.target instanceof HTMLElement ? e.target : null;
    if (back || !typingIn(el)) return;
    const up = document.documentElement.classList.contains("keyboard-open");
    if (!up && (keys || performance.now() - touched > TOUCH_MS)) return;
    hide(el);
    expect(up ? SETTLE_MS : ARRIVE_MS);
  }, true);
  for (const typed of ["beforeinput", "input", "keydown", "focusout"]) window.addEventListener(typed, show, true);

  return {
    /** Back in the app with this field in use, its keyboard on the way; `then` runs once it's there, or won't come. */
    returned(el: HTMLElement, then: () => void) {
      hide(el);
      back = then;
      within = 0;
      expect(RETURN_MS);
    },
    /** The visible part has a new size: whether the keyboard is on the screen, and as high as it was. */
    keyboard(up: boolean, asBefore: boolean) {
      if (up) {
        keys = false;
        expect(back && !asBefore ? NEAR_MS : SETTLE_MS);
      } else if (back) expect(RETURN_MS);
    },
    /** Whether the app is back but its keyboard isn't yet. */
    returning: () => !!back,
    /** The app has a new size: the picture moves with its field. */
    moved: () => copy?.draw(),
    show,
  };
}
