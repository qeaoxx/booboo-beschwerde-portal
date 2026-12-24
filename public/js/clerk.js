import { $, moodSymbol } from './ui.js';

const RING = [
  'Ding! Ich bin ganz Ohr.',
  'Ding! Wer war’s diesmal?',
  'Pssst, die Katze schläft.',
  'Stempel liegt bereit!',
  'Die Katze hat alles gesehen.',
  'Hier bist du immer im Recht.',
];
const MOOD_REPLIES = {
  '😤': 'Oh oh. Lass alles raus!',
  '🥺': 'Ohje. Komm her, ich drück dich.',
  '🙄': 'Dieser Blick sagt eigentlich schon alles.',
  '😡': 'Ich hole den großen Stempel.',
  '💗': 'Kuschelbedarf ist hiermit amtlich.',
};

const calm = matchMedia('(prefers-reduced-motion: reduce)');
let mood = '';
let rings = 0;
let bubbleTimer;

function wear(symbol) {
  $('#clerk-face').setAttribute('href', symbol);
}

/** Der Schalterbeamte fühlt mit; ohne Auswahl schaut er freundlich. */
export function setClerkMood(next = '') {
  mood = next;
  wear(moodSymbol(mood));
  $('#mood-reply').textContent = MOOD_REPLIES[mood] || 'Genervt? Oder doch ein anderes Herz?';
}

export function clerkSays(text, duration = 4200) {
  $('#bubble').textContent = text;
  $('#bubble').classList.add('is-visible');
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => $('#bubble').classList.remove('is-visible'), duration);
}

/** Lässt kleine Herzen aus einem Element aufsteigen. */
export function floatHearts(origin, count = 9) {
  if (calm.matches) return;
  const box = origin.getBoundingClientRect();
  for (let index = 0; index < count; index += 1) {
    const heart = document.createElement('span');
    heart.className = 'float-heart';
    heart.setAttribute('aria-hidden', 'true');
    const spread = (index / Math.max(1, count - 1) - 0.5) * 2;
    heart.style.left = `${box.left + box.width / 2 + spread * box.width * 0.3}px`;
    heart.style.top = `${box.top + box.height / 2}px`;
    heart.style.setProperty('--x', `${Math.round(spread * 90 + (Math.random() - 0.5) * 40)}px`);
    heart.style.setProperty('--y', `${Math.round(-110 - Math.random() * 110)}px`);
    heart.style.setProperty('--size', `${Math.round(14 + Math.random() * 16)}px`);
    heart.style.animationDelay = `${Math.round(Math.random() * 180)}ms`;
    heart.addEventListener('animationend', () => heart.remove());
    document.body.append(heart);
  }
}

function replay(node, name) {
  node.classList.remove(name);
  void node.getBoundingClientRect(); // Startet die Animation auch bei schnellem Klingeln neu.
  node.classList.add(name);
}

function blink() {
  if (!mood && !calm.matches && document.visibilityState === 'visible') {
    wear('#mood-blink');
    setTimeout(() => wear(moodSymbol(mood)), 150);
  }
  setTimeout(blink, 2600 + Math.random() * 3200);
}

export function setupClerk() {
  setClerkMood();
  $('#ring-bell').addEventListener('click', (event) => {
    clerkSays(RING[rings % RING.length]);
    rings += 1;
    replay($('.scene .bell'), 'is-ringing');
    replay($('.scene .clerk-body'), 'is-hopping');
    floatHearts(event.currentTarget, 7);
  });
  setTimeout(blink, 2200);
}
