/** Moving between screens can change the backing scale without resizing the
 * pane. The old resolution query stops matching only once; rearm it on the
 * new screen so the next move is observed too. */
export function watchDisplayScale(update: () => void) {
  const current = () => window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  let query = current();
  function changed() {
    query.removeEventListener("change", changed);
    query = current();
    query.addEventListener("change", changed);
    update();
  }
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}
