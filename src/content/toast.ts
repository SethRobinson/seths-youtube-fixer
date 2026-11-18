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
