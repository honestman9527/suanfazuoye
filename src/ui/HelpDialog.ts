export function initHelpDialog(openButton: HTMLButtonElement): HTMLDialogElement {
  const dialog = document.getElementById('help-dialog') as HTMLDialogElement;

  openButton.addEventListener('click', () => {
    if (!dialog.open) {
      dialog.showModal();
    }
  });

  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
  });

  // Fallback for browsers without native <dialog closedby="any"> support (e.g. Safari)
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e: PointerEvent): boolean => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    });
  }

  return dialog;
}
