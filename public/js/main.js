// ─────────────────────────────────────────────
// MAIN.JS — Entry point
// ─────────────────────────────────────────────

window.addEventListener('load', () => {
  setTimeout(() => UI.runBoot(), 200);
});

// Enter key support for multiplayer inputs
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.repeat && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'SELECT') {
    const active = document.querySelector('.screen.active');
    if (!active) return;
    const id = active.id;
    if (id === 'mp-screen') {
      const joinForm = document.getElementById('mp-join-form');
      if (joinForm.style.display !== 'none') MP.joinRoom();
      const createForm = document.getElementById('mp-create-form');
      if (createForm.style.display !== 'none') MP.createRoom();
    }
    if (id === 'sp-setup-screen') Game.startSinglePlayer();
  }
});

// One native numeric value per setting; visible step buttons work on touch and keyboard.
for (const stepper of document.querySelectorAll('[data-stepper]')) {
  const input = stepper.querySelector('input');
  const minus = stepper.querySelector('[data-step="-1"]');
  const plus = stepper.querySelector('[data-step="1"]');
  function sync() {
    minus.disabled = input.valueAsNumber <= Number(input.min);
    plus.disabled = input.valueAsNumber >= Number(input.max);
  }
  minus.addEventListener('click', () => { input.stepDown(); sync(); });
  plus.addEventListener('click', () => { input.stepUp(); sync(); });
  input.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (event.key === 'ArrowUp') input.stepUp(); else input.stepDown();
    sync();
  });
  sync();
}
