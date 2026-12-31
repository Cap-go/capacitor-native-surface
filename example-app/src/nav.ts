import './nav.css';

// Each demo is its own page. Native surfaces outlive a page load, so stop them before going back.
let stop: () => unknown = () => undefined;

export function onLeave(callback: () => unknown): void {
  stop = callback;
}

const nav = document.createElement('nav');
nav.className = 'demo-nav';
nav.innerHTML = '<a href="./index.html">‹ All demos</a>';
document.body.prepend(nav);

nav.querySelector('a')!.addEventListener('click', async (event) => {
  event.preventDefault();
  // Removing a custom element stops its surface.
  for (const element of document.querySelectorAll('*')) if (element.localName.startsWith('native-')) element.remove();
  await Promise.race([
    Promise.allSettled([Promise.resolve().then(stop), new Promise((done) => setTimeout(done, 150))]),
    new Promise((done) => setTimeout(done, 1000)),
  ]);
  location.href = './index.html';
});
