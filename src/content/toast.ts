// A toast expires in seconds, even in a hidden tab. Hold the latest result of
// background work until the user can see it.
let waiting: string | undefined;
function flush(): void {
  if (waiting === undefined || document.hidden || !document.body) return;
  const message = waiting;
  waiting = undefined;
  showToast(message);
}
export function showToastWhenVisible(message: string): void {
  if (waiting === undefined) {
    document.addEventListener('visibilitychange', flush);
    document.addEventListener('DOMContentLoaded', flush);
  }
  waiting = message;
  flush();
}

export function showToast(message: string): void {
  document.getElementById('syf-toast')?.remove();
  const t = document.createElement('div');
  t.id = 'syf-toast';
  t.className = 'syf-toast';
  t.setAttribute('role', 'status');
  t.textContent = message;
  t.addEventListener('click', () => t.remove());
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('syf-toast-show'));
  setTimeout(() => {
    t.classList.remove('syf-toast-show');
    setTimeout(() => t.remove(), 250);
  }, 6500);
}
