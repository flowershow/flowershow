// Adds a Copy button to every [data-copy] line on the workflow landing pages.
// Without JavaScript the lines still read (and select) as plain text.
(() => {
  if (!document.currentScript?.isConnected || !navigator.clipboard) return;

  document.querySelectorAll('.fs-root [data-copy]').forEach((line) => {
    if (line.querySelector('.copy-btn')) return;
    const text = line.querySelector('.copy-text')?.textContent.trim();
    if (!text) return;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy-btn';
    button.textContent = 'Copy';
    button.setAttribute('aria-live', 'polite');
    button.title = text;
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Failed';
      }
      setTimeout(() => { button.textContent = 'Copy'; }, 1600);
    });
    line.append(button);
  });
})();
