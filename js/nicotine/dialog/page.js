// The browser provides Escape dismissal and focus restoration for modal dialogs.
document.addEventListener('click', event => {
  const close = event.target.closest('[data-nicotine-dialog-close]');
  if (close) {
    close.closest('dialog')?.close();
    return;
  }
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || !dialog.matches('.nicotine-dialog[open]')) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
