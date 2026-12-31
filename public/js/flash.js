// Glow on what just changed. Styles: .flash-change / .flash-blink / .flash-notice in app.css.
export function flashChange(node, className = 'flash-change') {
  if (!node) return;
  node.classList.remove('flash-change', 'flash-blink', 'flash-notice');
  void node.offsetWidth; // restart the animation when the same node changes again
  node.classList.add(className);
  // animationend bubbles: ignore a child's (e.g. a name plate's) animation ending first.
  const done = (event) => {
    if (event.target !== node) return;
    node.classList.remove(className);
    node.removeEventListener('animationend', done);
  };
  node.addEventListener('animationend', done);
}
