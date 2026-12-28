// Selected words, and links, can be picked up and dragged. On a phone a long press did that where someone meant to select:
// the words came off and floated under the finger like a picture. There's nowhere to take them on a phone, so there they
// stay where they are. On a tablet or a computer they can go into another app, or into the message box.

let words = false;

/** Whether what's being dragged are words of this page: text for the message box, and never a file to attach. */
export const draggingWords = () => words;

const phone = () => window.matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 600;

/** What the page makes draggable itself (a chat in the list), and a picture, which can be dropped on a chat. */
const meant = (target: EventTarget | null) => {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  return { own: !!el?.closest('[draggable="true"]'), picture: target instanceof HTMLImageElement };
};

export function trackTextDrag(): () => void {
  const start = (e: DragEvent) => {
    const { own, picture } = meant(e.target);
    words = false;
    if (own) return;
    if (phone()) return e.preventDefault();
    words = !picture;
  };
  const end = () => {
    words = false;
  };
  document.addEventListener("dragstart", start);
  document.addEventListener("dragend", end);
  return () => {
    document.removeEventListener("dragstart", start);
    document.removeEventListener("dragend", end);
  };
}
