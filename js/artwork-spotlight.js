export function bindArtworkSpotlight(cover) {
  const pointer = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  cover.classList.add('artwork-spotlight');
  let frame = 0, clientX, clientY;
  cover.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || !pointer.matches) return;
    clientX = event.clientX;
    clientY = event.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const bounds = cover.getBoundingClientRect();
      cover.style.setProperty('--spotlight-x', (clientX - bounds.left) + 'px');
      cover.style.setProperty('--spotlight-y', (clientY - bounds.top) + 'px');
      cover.classList.add('spotlight-visible');
    });
  });
  cover.addEventListener('pointerleave', () => {
    cancelAnimationFrame(frame);
    frame = 0;
    cover.classList.remove('spotlight-visible');
  });
}
