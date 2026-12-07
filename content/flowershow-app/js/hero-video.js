// Plays the homepage hero video in place. YouTube loads only after the click;
// without JavaScript the still is a plain link to the video.
// Listens on document, once, so it survives React re-renders and page changes.
(() => {
  if (window.__heroVideo) return;
  window.__heroVideo = true;

  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('.fs-root .hero-video a');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const id = new URL(link.href).searchParams.get('v');
    if (!id) return;
    event.preventDefault();

    const player = document.createElement('iframe');
    player.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0`;
    player.title = 'Flowershow: publish from Claude';
    player.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    player.referrerPolicy = 'strict-origin-when-cross-origin';
    player.allowFullscreen = true;
    link.hidden = true;
    link.after(player);
    player.focus();
  });
})();
