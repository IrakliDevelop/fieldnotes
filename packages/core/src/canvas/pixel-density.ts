/** Calls `onChange` after each devicePixelRatio change until the returned function runs. */
export function watchPixelDensity(onChange: () => void): () => void {
  if (typeof matchMedia !== 'function') return () => undefined;
  let stop: () => void = () => undefined;
  // A resolution query only matches its own ratio, so each change re-arms on the new one.
  const arm = (): void => {
    const media = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    const listener = (): void => {
      stop();
      arm();
      onChange();
    };
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', listener);
      stop = () => media.removeEventListener('change', listener);
    } else if (typeof media.addListener === 'function') {
      media.addListener(listener);
      stop = () => media.removeListener(listener);
    }
  };
  arm();
  return () => stop();
}
