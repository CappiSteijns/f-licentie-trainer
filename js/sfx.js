// Geluidjes bij goed/fout (Web Audio, geen bestanden nodig; werkt ook offline).
import * as store from './store.js';

let ctx = null;

function ac() {
  try {
    if (!ctx) { const C = window.AudioContext || window.webkitAudioContext; if (!C) return null; ctx = new C(); }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  } catch { return null; }
}

function tone(c, { f, t = 0, d = 0.25, type = 'sine', v = 0.18, to }) {
  const t0 = c.currentTime + t, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t0);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t0 + d);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(v, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
  o.connect(g); g.connect(c.destination);
  o.start(t0); o.stop(t0 + d + 0.02);
}

const on = () => store.getPrefs().sound !== false;

/** Vrolijk oplopend belletje (drie noten). */
export function playOk() {
  if (!on()) return;
  const c = ac(); if (!c) return;
  [[784, 0], [988, 0.08], [1319, 0.16]].forEach(([f, t], i) => {
    tone(c, { f, t, d: i === 2 ? 0.45 : 0.22, type: 'triangle', v: 0.16 });
    tone(c, { f: f * 2, t, d: 0.18, type: 'sine', v: 0.05 });
  });
}

/** Zacht dalend "boem-boem", niet schel. */
export function playNo() {
  if (!on()) return;
  const c = ac(); if (!c) return;
  tone(c, { f: 311, t: 0, d: 0.2, type: 'triangle', v: 0.2, to: 293 });
  tone(c, { f: 233, t: 0.16, d: 0.38, type: 'triangle', v: 0.2, to: 196 });
}

export const play = ok => (ok ? playOk() : playNo());
