import * as store from './store.js';
import * as quiz from './quiz.js';
import * as sync from './sync.js';
import * as account from './account.js';
import * as theory from './theory.js';
import * as tools from './tools.js';
import * as drill from './drill.js';
import * as progress from './progress.js';
import * as study from './study.js';
import { confetti } from './confetti.js';
import { play as sfx } from './sfx.js';
import * as ach from './achievements.js';
import { CONTACT_EMAIL } from './config.js';

const $app = document.getElementById('app');
const $nav = document.getElementById('nav');
const $dlg = document.getElementById('dlg');
const $toast = document.getElementById('toast');

// ---------------------------------------------------------------- helpers
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  const add = k => {
    if (k == null || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else el.append(k.nodeType ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return el;
}
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const pctClass = p => (p >= 70 ? 'good' : p >= 50 ? 'mid' : 'bad');
const fmtDate = t => new Date(t).toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

let toastT;
function toast(msg) {
  $toast.textContent = msg;
  $toast.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => $toast.classList.remove('show'), 2800);
}

function confirmDlg({ title, body, ok = 'OK', cancel = 'Annuleren', danger = false }) {
  return new Promise(resolve => {
    let result = false;
    $dlg.replaceChildren(
      h('h2', {}, title),
      h('div', {}, body),
      h('div', { class: 'actions' },
        cancel && h('button', { onclick: () => $dlg.close() }, cancel),
        h('button', { class: danger ? 'danger solid' : 'primary', onclick: () => { result = true; $dlg.close(); } }, ok)),
    );
    $dlg.addEventListener('close', () => resolve(result), { once: true });
    $dlg.showModal();
  });
}

function applyPrefs() { document.body.classList.toggle('dark-figs', store.getPrefs().darkFigs); }

// ---------------------------------------------------------------- state
let chapters = [];          // [{n,title,count}]
let view = 'setup';         // setup | session | result | stats | sync
let S = null;               // actieve sessie
let RESULT = null;          // laatste uitslag
let timerInt = null;
let T = null;               // geopende theorie: { chapter, secId, back }
let FG = null;              // formule-spel
let X = null;               // cursusopgave: { ex, ch, picked }
let K = null;               // flashcardronde: { chapter, queue, idx, flip, knew, missed }

const chapterTitle = n => (chapters.find(c => c.n === n) || {}).title || '';
const saveSession = () => S && store.saveSession(S);

function setView(v) {
  view = v;
  clearInterval(timerInt);
  render();
  window.scrollTo(0, 0);
}

function renderNav() {
  const items = [['setup', 'Oefenen'], ...(chapters.some(c => c.theory) ? [['learn', 'Leren']] : []), ['stats', 'Voortgang'], ['ach', '🏆'], ['account', account.enabled() && account.loggedIn() ? 'Account ✓' : 'Account'], ['sync', 'Meer']];
  const active = (view === 'session' || view === 'result') ? 'setup' : view === 'review' ? 'stats' : (view === 'privacy' || view === 'recovery') ? 'account' : (view === 'exercise') ? 'setup' : view === 'stel'? 'learn' : (view === 'theory' || view === 'cards' || view === 'fgame') ? 'learn' : view;
  $nav.replaceChildren(...items.map(([k, label]) =>
    h('button', { 'aria-current': active === k ? 'page' : null, ...(k === 'ach' ? { 'aria-label': 'Prestaties', title: 'Prestaties' } : {}), onclick: () => setView(k === 'setup' && S && view !== 'setup' ? 'session' : k) }, label)));
}

function render() {
  applyPrefs();
  tools.setToolsVisible(view === 'session' || view === 'fgame');
  tools.setInkKey([view, S && S.idx, FG && FG.n, FG && FG.stage, K && K.idx, T && T.secId, X && X.ex.id, X && X.picked].join('|'));
  renderNav();
  const fn = { review: viewReview, ach: viewAch, setup: viewSetup, session: viewSession, result: viewResult, stats: viewStats, learn: viewLearn, theory: viewTheory, cards: viewCards, exercise: viewExercise, stel: viewStel, fgame: viewFGame, sync: viewSync, account: viewAccount, privacy: viewPrivacy, recovery: viewRecovery }[view];
  $app.replaceChildren(fn());
  $app.focus({ preventScroll: true });
  scheduleAch();
}

// ---------------------------------------------------------------- kleine bouwstenen
function figures(q) {
  if (!q.qImages || !q.qImages.length) return null;
  return h('div', { class: 'fig-wrap' }, q.qImages.map(src => h('img', { class: 'fig', src, alt: 'Figuur bij de vraag', loading: 'lazy' })));
}

function original(q) {
  if (!q.qFull) return null;
  const label = 'Toon origineel (bij twijfel over machten of formules)';
  const img = h('img', { class: 'fig', src: q.qFull, alt: 'Originele vraag uit de PDF', loading: 'lazy', hidden: true });
  const btn = h('button', { class: 'linklike small', onclick: () => {
    img.hidden = !img.hidden;
    btn.textContent = img.hidden ? label : 'Verberg origineel';
  } }, label);
  return h('div', { class: 'orig', style: 'margin-top:.7rem' }, btn, h('div', { class: 'fig-wrap' }, img));
}

function explanation(q, open) {
  const imgs = h('div', { class: 'expl-imgs', hidden: true },
    (q.sImages || []).map(src => h('img', { src, alt: 'Originele uitwerking', loading: 'lazy' })));
  const btn = h('button', { class: 'ghost small', onclick: () => {
    imgs.hidden = !imgs.hidden;
    btn.textContent = imgs.hidden ? 'Toon originele uitwerking (met figuren en formules)' : 'Verberg originele uitwerking';
  } }, 'Toon originele uitwerking (met figuren en formules)');
  const paras = (q.explanation || 'Geen toelichting beschikbaar.').split('\n\n').map(t => h('p', {}, t));
  return h('details', { class: 'expl', open }, h('summary', {}, 'Toelichting'),
    h('div', { class: 'expl-body' }, paras, (q.sImages || []).length ? [btn, imgs] : null));
}

/** Herkomst van een vraag: alle vragen in oefenen, herhalen en foutenvijver komen uit de examens-pdf's. */
const originLine = q => h('div', { class: 'origin small muted' }, h('span', { class: 'badge', title: 'Deze vraag komt uit de examenvragen-pdf (vragenbank), niet uit de theorie-pdf.' }, '📝 Examenvraag'), q.source ? ` ${q.source}` : '', ' ', flagBtn(q.id));
/** Markeer-knop (🔖): zet de vraag in de lijst 'Gemarkeerde vragen' onder Oefenen. Sneltoets: M. */
const flagBtn = id => {
  const on = store.isFlagged(id);
  return h('button', { class: 'flag' + (on ? ' on' : ''), 'aria-pressed': on ? 'true' : 'false', title: on ? 'Markering weghalen (M)' : 'Markeer deze vraag om hem later terug te vinden (M)',
    onclick: () => { const now = store.toggleFlag(id); toast(now ? 'Vraag gemarkeerd. Je vindt hem onder Oefenen → Gemarkeerde vragen.' : 'Markering weggehaald.'); render(); } }, on ? '🔖 Gemarkeerd' : '🔖 Markeren');
};

const optText = (q, id) => { const o = q.options.find(x => x.id === id); return o ? `${id}. ${o.text}` : '—'; };

// ---------------------------------------------------------------- SETUP
function seenByChapter() {
  const m = {};
  for (const id of store.seenIds()) { const c = quiz.chapterOf(id); m[c] = (m[c] || 0) + 1; }
  return m;
}

function pondByChapter() {
  const m = {};
  for (const id of store.pondIds()) { const c = quiz.chapterOf(id); m[c] = (m[c] || 0) + 1; }
  return m;
}

// ---- status van een vraag in het slimme herhaalschema ---------------------------
const STEVIG = 3;
function inTijd(ms) {
  const m = Math.round(ms / 60000);
  if (m < 1) return 'nu';
  if (m < 60) return `${m} min`;
  const u = Math.round(m / 60);
  if (u < 36) return `${u} uur`;
  const d = Math.round(ms / 86400000);
  return `${d} ${d === 1 ? 'dag' : 'dagen'}`;
}
function tijdTot(r) { const left = store.dueAt(r) - Date.now(); return left <= 0 ? 'nu' : `over ${inTijd(left)}`; }
function volgende(r) {
  const left = store.dueAt(r) - Date.now();
  return left <= 0 ? 'nu aan de beurt' : `aan de beurt over ${inTijd(left)}`;
}
function vraagStatus(id) {
  const r = store.record(id);
  if (!r) return `Nieuw · ${STEVIG}× goed op de herhaalmomenten (over meerdere dagen) maakt hem stevig`;
  const b = store.boxOf(r);
  if (b >= STEVIG) return `💪 Stevig (box ${b} van 5) · ${volgende(r)}`;
  const nog = STEVIG - b;
  return `Box ${b} · nog ${nog}× goed bij herhaling voor stevig · ${volgende(r)}`;
}
function statusAfter(id, was, ok) {
  const r = store.record(id);
  if (!r) return '';
  const b = store.boxOf(r);
  if (!ok) return 'Terug naar box 0: over 10 minuten weer aan de beurt. Je opnieuw goed antwoorden laat hem weer oplopen.';
  if (b > was.box) return b >= STEVIG && was.box < STEVIG ? `💪 Box ${was.box} → ${b}: deze vraag is nu stevig! Volgende herhaling ${tijdTot(r)}.` : `Box ${was.box} → ${b}${b >= STEVIG ? ' · stevig 💪' : ` (nog ${STEVIG - b}× goed voor stevig)`}. Volgende herhaling ${tijdTot(r)}.`;
  return `Dit antwoord telde niet als stap omdat de vraag nog niet aan de beurt was (box ${b}, ${volgende(r)}).`;
}

function dueByChapter() {
  const m = {};
  for (const id of store.dueIds()) { const c = quiz.chapterOf(id); m[c] = (m[c] || 0) + 1; }
  return m;
}

// ---- een specifieke vraag opzoeken en oefenen
const FIND = { q: '', ch: 0, type: 'all', ready: false, loading: false };
const flat = x => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const toks = s => flat(s).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
/** Alle woorden aanwezig: score 1. Anders mag ook een deel (minstens 90% van minstens 5 woorden) – dan staan de beste eerst. */
function wordScore(hay, words) {
  if (!words.length) return 0;
  const h = ' ' + hay.replace(/[^a-z0-9]+/g, ' ') + ' ';
  const n = words.filter(w => h.includes(w.length > 3 ? w : ' ' + w + ' ')).length;
  return n === words.length ? 1 : (words.length >= 5 && n / words.length >= 0.9 ? n / words.length : 0);
}
const bestOnly = (list, score) => { const s = list.map(x => [x, score(x)]).filter(p => p[1] > 0); if (s.some(p => p[1] === 1)) return s.filter(p => p[1] === 1).map(p => p[0]); return s.sort((x, y) => y[1] - x[1]).map(p => p[0]); };
/** 'hs3-45', '3-45', 'h3 45' = één vraag; een los getal = dat nummer in elk hoofdstuk; anders alle woorden in vraag, antwoorden en bron ("mei 2011"). */
function findQuestions(text) {
  const t = flat(text).trim(); if (!t) return [];
  if (/opgave\s*\d+\s*[-.:]\s*\d+/.test(t) || /^\d+\.\d+\.\d+\b/.test(t)) return [];   // dat is een nummer uit de theorie-pdf, geen examenvraag
  const all = chapters.filter(c => c.count > 0).flatMap(c => quiz.cachedChapter(c.n));
  let m = t.match(/^(?:hs|h|hoofdstuk)\s*(\d+)\s*(?:[-.:\/#]|vraag|v|nr\.?)?\s*(\d+)$/) || t.match(/^(\d+)\s*(?:[-.:\/#]|vraag|v|nr\.?)\s*(\d+)$/);
  if (m) return all.filter(q => q.chapter === +m[1] && q.number === +m[2]);
  if (/^\d{1,3}$/.test(t)) return all.filter(q => q.number === +t);
  const inSource = all.filter(q => flat(q.source).includes(t));   // "mei 2011" = die examendatum, niet 'mei' en '2011' los
  if (inSource.length) return inSource;
  const words = toks(t);
  return bestOnly(all, q => wordScore(flat([q.question, ...q.options.map(o => o.text), q.source, q.explanation].join(' ')), words));
}
/** Cursusopgaven uit de theorie-pdf's (H4–H6): op nummer ("opgave 6-8", "6.12.8") of op tekst. Geeft [{e, ch}]. */
function findExercises(text) {
  const t = flat(text).trim(); if (!t) return [];
  const all = chapters.filter(c => c.theory).flatMap(c => { const th = theory.getTheory(c.n); return th ? (th.exercises || []).map(e => ({ e, ch: c.n })) : []; });
  const m = t.match(/opgave\s*(\d+)\s*[-.:]\s*(\d+)/) || t.match(/^(\d+)\.\d+\.(\d+)\b/) || t.match(/^o(\d+)-(\d+)$/);
  if (m) return all.filter(x => x.ch === +m[1] && x.e.n === +m[2]);
  const words = toks(t.replace(/^\d+\.\d+\.\d+\s*/, '').replace(/^opgave\s*\d+\s*[-.]\s*\d+\s*/, ''));
  return bestOnly(all, x => wordScore(flat([x.e.q, ...x.e.options.map(o => o.text), x.e.explain].join(' ')), words));
}
function startExercise(x) { X = { ex: x.e, ch: x.ch, picked: null }; setView('exercise'); }
/** Zoekt in de flashcards van de theorie (vraag en antwoord). Geeft [{c, ch}] terug. */
function findCards(text) {
  const t = flat(text).trim(); if (!t || /^[\d\s\-.:\/#]+$/.test(t) || /^(?:hs|h|hoofdstuk)\s*\d+\s*[-.:\/#]?\s*\d*$/.test(t)) return [];
  const words = toks(t);
  return bestOnly(chapters.filter(c => c.theory).flatMap(c => { const th = theory.getTheory(c.n); return th ? (th.cards || []).map(cd => ({ c: cd, ch: c.n })) : []; }),
    x => wordScore(flat(x.c.q + ' ' + x.c.a), words));
}
function startFoundCards(list) {
  K = { chapter: list[0].ch, queue: list.map(x => Object.assign({}, x.c, { _ch: x.ch })), idx: 0, flip: false, knew: 0, missed: 0, retried: new Set(), found: true };
  setView('cards');
}
async function startIds(ids) {
  const p = store.getPrefs();
  try {
    const nums = [...new Set(ids.map(quiz.chapterOf))].sort((a, b) => a - b);
    await ensureTheory(nums); await quiz.loadChapters(nums);
    S = { mode: 'practice', sid: store.uid(), ids, idx: 0, answers: {}, start: Date.now(), dur: p.examMinutes * 60000, chapters: nums };
    saveSession(); setView('session');
  } catch (e) { toast('Laden mislukt: ' + e.message); }
}
function findCard() {
  const box = h('div', { class: 'find-res', 'aria-live': 'polite' });
  const draw = () => {
    const q = FIND.q.trim();
    if (!q && !FIND.ch) { box.replaceChildren(h('p', { class: 'muted small' }, 'Typ een nummer (bijvoorbeeld 3-45), een stukje van de vraag of een examen (bijvoorbeeld mei 2011). Ook cursusopgaven (bijvoorbeeld opgave 6-8) en theoriekaarten worden doorzocht.')); return; }
    if (!FIND.ready) { box.replaceChildren(h('p', { class: 'muted small' }, 'Vragen laden…')); return; }
    const brow = !q && FIND.ch;   // geen zoekterm maar wel een hoofdstuk: toon alles van dat hoofdstuk
    const thC = FIND.ch ? theory.getTheory(FIND.ch) : null;
    let res = brow ? (quiz.cachedChapter(FIND.ch) || []).slice().sort((a, b) => a.number - b.number) : findQuestions(q);
    let cards = brow ? (thC ? (thC.cards || []).map(c => ({ c, ch: FIND.ch })) : []) : findCards(q);
    let exs = brow ? (thC ? (thC.exercises || []).map(e => ({ e, ch: FIND.ch })) : []) : findExercises(q);
    if (FIND.ch) { res = res.filter(x => x.chapter === FIND.ch); cards = cards.filter(x => x.ch === FIND.ch); exs = exs.filter(x => x.ch === FIND.ch); }
    if (FIND.type !== 'all') { if (FIND.type !== 'exam') res = []; if (FIND.type !== 'opg') exs = []; if (FIND.type !== 'card') cards = []; }
    if (!res.length && !cards.length && !exs.length) { box.replaceChildren(h('p', { class: 'muted' }, 'Niets gevonden. Probeer een ander woord of een nummer als 3-45.')); return; }
    const cap = FIND.ch ? 1000 : 40, shown = res.slice(0, cap), cshown = cards.slice(0, FIND.ch ? 1000 : 20);
    const cardRows = cards.length ? [
      h('div', { class: 'row between', style: 'margin-top:.8rem' }, h('b', {}, `📖 ${cards.length} ${cards.length === 1 ? 'theoriekaart' : 'theoriekaarten'} gevonden (uit de theorie, niet uit het examen)`),
        cards.length > 1 && h('button', { class: 'ghost small', onclick: () => startFoundCards(cards.slice(0, 100)) }, `Oefen alle ${Math.min(cards.length, 100)}`)),
      ...cshown.map(x => {
        const th = theory.getTheory(x.ch), sec = th.sections.find(s => s.id === x.c.sec);
        return h('div', { class: 'find-row' },
          h('div', { class: 'find-t' }, h('b', {}, `H${x.ch} · theoriekaart`), ' ', sec && h('span', { class: 'badge' }, sec.title),
            h('div', { class: 'small' }, x.c.q)),
          h('button', { class: 'primary small', onclick: () => startFoundCards([x]) }, 'Oefen'));
      }),
      cards.length > cshown.length && h('p', { class: 'muted small' }, `De eerste ${cshown.length} staan hierboven. Maak je zoekopdracht specifieker.`)] : [];
    const exRows = exs.length ? [
      h('div', { class: 'row between', style: 'margin-top:.8rem' }, h('b', {}, `📚 ${exs.length} ${exs.length === 1 ? 'cursusopgave' : 'cursusopgaven'} gevonden (uit de theorie-pdf, niet uit het examen)`)),
      ...exs.slice(0, FIND.ch ? 1000 : 20).map(x => h('div', { class: 'find-row' },
        h('div', { class: 'find-t' }, h('b', {}, `H${x.ch} · cursusopgave ${x.ch}-${x.e.n}`),
          h('div', { class: 'small' }, x.e.q.length > 140 ? x.e.q.slice(0, 140) + '…' : x.e.q)),
        h('button', { class: 'primary small', onclick: () => startExercise(x) }, 'Oefen')))] : [];
    box.replaceChildren(...[
      ...(res.length ? [
      h('div', { class: 'row between' }, h('b', {}, `📝 ${res.length} ${res.length === 1 ? 'examenvraag' : 'examenvragen'} gevonden`),
        res.length > 1 && h('button', { class: 'ghost small', onclick: () => startIds(quiz.practiceOrder(res, false).map(x => x.id).slice(0, 200)) }, `Oefen alle ${Math.min(res.length, 200)}`)),
      ...shown.map(x => {
        const r = store.record(x.id);
        const st = !r ? h('span', { class: 'badge' }, 'nieuw') : r.l ? h('span', { class: 'badge green' }, 'laatst goed') : h('span', { class: 'badge red' }, 'laatst fout');
        return h('div', { class: 'find-row' },
          h('div', { class: 'find-t' }, h('b', {}, `H${x.chapter} · examenvraag ${x.number}`), ' ', st, store.isFlagged(x.id) && h('span', { class: 'badge', title: 'Gemarkeerd' }, '🔖'),
            h('div', { class: 'small' }, x.question.length > 140 ? x.question.slice(0, 140) + '…' : x.question),
            x.source && h('div', { class: 'small muted' }, x.source)),
          h('button', { class: 'primary small', onclick: () => startIds([x.id]) }, 'Oefen'));
      }),
      res.length > shown.length && h('p', { class: 'muted small' }, `De eerste ${shown.length} staan hierboven. Maak je zoekopdracht specifieker, of oefen ze allemaal.`)] : []),
      ...exRows, ...cardRows].filter(Boolean));
  };
  const input = h('input', { type: 'search', class: 'find-in', placeholder: 'Zoek op nummer, tekst of examen…', 'aria-label': 'Zoek een vraag', value: FIND.q, autocomplete: 'off',
    oninput: e => { FIND.q = e.target.value; draw(); } });
  const avail = chapters.filter(c => c.count > 0 || c.theory);
  const chSel = h('select', { 'aria-label': 'Hoofdstuk', onchange: e => { FIND.ch = +e.target.value; draw(); } },
    h('option', { value: 0 }, 'Alle hoofdstukken'), avail.map(c => h('option', { value: c.n, selected: FIND.ch === c.n }, `Hoofdstuk ${c.n}`)));
  const tySel = h('select', { 'aria-label': 'Soort', onchange: e => { FIND.type = e.target.value; draw(); } },
    [['all', 'Alles'], ['exam', '📝 Examenvragen'], ['opg', '📚 Cursusopgaven'], ['card', '📖 Theoriekaarten']].map(([v, t]) => h('option', { value: v, selected: FIND.type === v }, t)));
  const filters = h('div', { class: 'row', style: 'margin:.5rem 0;gap:.5rem;flex-wrap:wrap' }, chSel, tySel,
    h('span', { class: 'muted small' }, 'Kies een hoofdstuk zonder zoekterm voor de volledige lijst; typ erbij om daarin te zoeken.'));
  if (!FIND.ready && !FIND.loading) {
    FIND.loading = true;
    Promise.all([quiz.loadChapters(chapters.filter(c => c.count > 0).map(c => c.n)), ensureTheory(chapters.filter(c => c.theory).map(c => c.n))]).then(() => { FIND.ready = true; FIND.loading = false; draw(); }).catch(() => { FIND.loading = false; });
  }
  draw();
  return h('details', { class: 'card find', open: !!(FIND.q.trim() || FIND.ch) }, h('summary', {}, h('b', {}, '🔎 Een specifieke vraag oefenen of alles bekijken')), h('div', { style: 'margin-top:.7rem' }, input, filters, box));
}

// ---- gemarkeerde vragen
const FLAGS = { loaded: false, loading: false };
function flaggedCard() {
  const ids = store.flaggedIds();
  if (!ids.length) return null;
  const need = [...new Set(ids.map(quiz.chapterOf))];
  if (!need.every(n => quiz.cachedChapter(n).length) && !FLAGS.loading) {
    FLAGS.loading = true;
    quiz.loadChapters(need).then(() => { FLAGS.loading = false; render(); }).catch(() => { FLAGS.loading = false; });
  }
  const qs = ids.map(id => quiz.QMAP.get(id)).filter(Boolean);
  return h('details', { class: 'card find flagged', open: ids.length <= 12 },
    h('summary', {}, h('b', {}, `🔖 Gemarkeerde vragen (${ids.length})`)),
    h('div', { style: 'margin-top:.7rem' },
      qs.length < ids.length ? h('p', { class: 'muted small' }, 'Vragen laden…') : null,
      qs.length > 1 && h('div', { class: 'row', style: 'margin-bottom:.5rem' }, h('button', { class: 'primary small', onclick: () => startIds(qs.map(q => q.id)) }, `Oefen alle ${qs.length}`)),
      qs.map(q => h('div', { class: 'find-row' },
        h('div', { class: 'find-t' }, h('b', {}, `H${q.chapter} · examenvraag ${q.number}`),
          h('div', { class: 'small' }, q.question.length > 140 ? q.question.slice(0, 140) + '…' : q.question)),
        h('div', { class: 'row', style: 'gap:.4rem' },
          h('button', { class: 'primary small', onclick: () => startIds([q.id]) }, 'Oefen'),
          h('button', { class: 'ghost small', title: 'Markering weghalen', onclick: () => { store.toggleFlag(q.id); render(); } }, '✕'))))));
}

function startReview() {
  store.setPrefs({ sel: chapters.filter(c => c.count > 0).map(c => c.n), mode: 'practice', onlyDue: true, onlySeen: false, onlyPond: false, smart: true, chrono: false });
  startSession();
}

// ---------------------------------------------------------------- stellingen oefenen
// Vragen als "Stelling 1 … Stelling 2 … Wat is juist?" (en "alleen schakeling 1 / beide / geen") worden hier
// teruggebracht tot losse beweringen (knop in Leren, per hoofdstuk) die je elk als juist of onjuist beoordeelt (data/stellingen.json).
let STELDATA = null;        // id -> { kind, pre, items: [{ t, ok }] }
let ST = null;              // { ch, ids, idx, marks, done, ok, sid, was }
function loadStel() {
  if (STELDATA) return Promise.resolve(STELDATA);
  return fetch('data/stellingen.json', { cache: 'no-cache' }).then(r => (r.ok ? r.json() : {})).catch(() => ({})).then(d => (STELDATA = d));
}
const stelByChapter = () => {
  const m = {};
  for (const id of Object.keys(STELDATA || {})) { const c = quiz.chapterOf(id) ?? +id.replace('hs', '').split('-')[0]; (m[c] = m[c] || []).push(id); }
  return m;
};
async function startStel(ch, only) {
  const all = stelByChapter()[ch] || [];
  const ids = quiz.shuffle(only || all);
  try { await quiz.loadChapter(ch); await ensureTheory([ch]); } catch (e) { toast('Laden mislukt: ' + e.message); return; }
  ST = { ch, ids, idx: 0, marks: {}, done: {}, ok: {}, was: {}, sid: store.uid(), total: all.length };
  setView('stel');
}
function stelBtn(n) {
  if (!STELDATA) { loadStel().then(() => view === 'learn' && render()); return null; }
  const ids = stelByChapter()[n] || [];
  if (!ids.length) return null;
  const rec = store.allRecords(), steady = ids.filter(i => rec[i] && rec[i].a > 0 && store.boxOf(rec[i]) >= STEVIG).length;
  return h('button', { title: `Stellingen en beweringen uit dit hoofdstuk, elk afzonderlijk beoordelen (${steady}/${ids.length} stevig)`, onclick: () => startStel(n) }, `🧩 Stellingen (${ids.length})`);
}
const wnorm = w => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function diffMarks(text, other) {
  const set = new Set(other.split(/\s+/).map(wnorm).filter(Boolean));
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 3 || words.filter(w => set.has(wnorm(w))).length / words.length < 0.4) return text;   // te verschillend: niets markeren
  const out = [];
  words.forEach((w, i) => { out.push(set.has(wnorm(w)) ? w : h('mark', {}, w), i < words.length - 1 ? ' ' : ''); });
  return out;
}
function viewStel() {
  if (!ST) return viewLearn();
  if (ST.idx >= ST.ids.length) {
    const good = ST.ids.filter(i => ST.ok[i]), bad = ST.ids.filter(i => ST.done[i] && !ST.ok[i]);
    return h('div', {},
      h('h1', {}, `Stellingen H${ST.ch}: klaar`),
      h('div', { class: 'card' },
        h('p', { class: 'stem' }, `${good.length} van ${ST.ids.length} vragen helemaal goed.`),
        bad.length ? h('p', { class: 'muted' }, `${bad.length} ${bad.length === 1 ? 'vraag had' : 'vragen hadden'} minstens één verkeerde beoordeling. Die zitten nu in de foutenvijver en komen terug in de herhaling.`) : h('p', {}, 'Alles goed! 🎉'),
        h('div', { class: 'actions' },
          bad.length > 0 && h('button', { class: 'primary', onclick: () => startStel(ST.ch, bad) }, `Foute vragen opnieuw (${bad.length})`),
          h('button', { onclick: () => startStel(ST.ch) }, 'Alles opnieuw'),
          h('button', { class: 'ghost', onclick: () => { ST = null; setView('learn'); } }, 'Terug naar Leren'))));
  }
  const id = ST.ids[ST.idx], q = quiz.QMAP.get(id), d = STELDATA[id];
  if (!q || !d) { ST.idx++; return viewStel(); }
  const m = ST.marks[id] = ST.marks[id] || [null, null], done = !!ST.done[id], fig = d.kind === 'fig';
  const [yes, no] = fig ? ['Ja', 'Nee'] : ['Juist', 'Onjuist'];
  const ready = m[0] !== null && m[1] !== null;
  const setMark = (k, v) => { if (done) return; m[k] = v; render(); };
  const check = () => {
    const ok = d.items.every((it, k) => m[k] === it.ok);
    const r0 = store.record(id); ST.was[id] = { box: r0 ? store.boxOf(r0) : 0, pond: store.isPond(id) };
    ST.done[id] = true; ST.ok[id] = ok;
    store.recordAnswer(id, ok, 'practice', ST.sid);
    render();
  };
  const next = h('button', { class: 'primary', onclick: () => { ST.idx++; render(); window.scrollTo(0, 0); } }, ST.idx === ST.ids.length - 1 ? 'Afronden' : 'Volgende vraag →');
  if (done) queueMicrotask(() => next.focus({ preventScroll: true }));
  const rows = d.items.map((it, k) => {
    const mk = m[k], right = done && mk === it.ok;
    const btn = (v, label) => h('button', { class: 'jnbtn' + (mk === v ? ' on' : '') + (done ? (v === it.ok ? ' right' : (mk === v ? ' wrong' : ' dim')) : ''), disabled: done, onclick: () => setMark(k, v) }, label);
    const other = d.items[1 - k].t;
    return h('div', { class: 'stelitem' + (done ? (right ? ' ok' : ' no') : '') },
      h('div', { class: 'stelnum' }, fig ? '' : `Stelling ${k + 1}`),
      h('p', { class: 'steltxt' }, done && !fig ? diffMarks(it.t, other) : it.t),
      h('div', { class: 'jn' }, btn(true, yes), btn(false, no)),
      done && h('p', { class: 'muted small stelres' }, right ? '✅ ' : '❌ ', fig ? (it.ok ? 'Hier klopt dit.' : 'Hier klopt dit niet.') : (it.ok ? 'Deze stelling is juist.' : 'Deze stelling is onjuist.')));
  });
  const opt = q.options.find(o => o.id === q.answer);
  const allOk = ST.ok[id];
  return h('div', {},
    h('div', { class: 'qhead' },
      h('span', { class: 'qmeta' }, `Stellingen H${ST.ch} · vraag ${ST.idx + 1} van ${ST.ids.length} · opgave ${q.chapter}-${q.number}`),
      h('button', { class: 'ghost small', onclick: () => { ST = null; setView('learn'); } }, 'Stoppen')),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': ST.ids.length, 'aria-valuenow': ST.idx + (done ? 1 : 0) },
      h('i', { style: `width:${pct(ST.idx + (done ? 1 : 0), ST.ids.length)}%` })),
    h('div', { class: 'card stel', style: 'margin-top:1rem' },
      !done && h('p', { class: 'muted small qstatus' }, vraagStatus(id)),
      d.pre && h('p', { class: 'stem' }, d.pre),
      fig && figures(q),
      h('p', { class: 'muted small' }, fig ? 'Voor welke van de twee geldt dit? Beoordeel elke optie apart.' : 'Beoordeel elke stelling apart.'),
      rows,
      done && h('div', { class: 'banner ' + (allOk ? 'ok' : 'no'), role: 'status' },
        allOk ? '✅ Beide goed!' : '❌ Niet helemaal goed.', ` In de echte vraag is dat antwoord ${q.answer}: ${opt ? opt.text.replace(/[.;:]+$/, '') : ''}.`,
        !allOk ? ' Toegevoegd aan de foutenvijver.' : (ST.was[id] && ST.was[id].pond ? ' Uit de foutenvijver gehaald 🎉' : '')),
      done && ST.was[id] && h('p', { class: 'muted small qstatus' }, statusAfter(id, ST.was[id], allOk)),
      done && explanation(q, !allOk),
      done && theoryLinks(q, !allOk),
      original(q),
      h('div', { class: 'actions' }, done ? next : h('button', { class: 'primary', disabled: !ready, onclick: check }, ready ? 'Controleren' : 'Beoordeel beide'))));
}

function viewSetup() {
  const p = store.getPrefs();
  const avail = chapters.filter(c => c.count > 0);
  const sel = new Set((p.sel || avail.map(c => c.n)).filter(n => avail.some(c => c.n === n)));
  const pond = pondByChapter();
  const due = dueByChapter();
  const seen = seenByChapter();
  const dueTotal = store.dueIds().length;
  const saveSel = () => { store.setPrefs({ sel: [...sel] }); render(); };

  const selCount = [...sel].reduce((s, n) => s + (chapters.find(c => c.n === n)?.count || 0), 0);
  const selPond = [...sel].reduce((s, n) => s + (pond[n] || 0), 0);
  const selDue = [...sel].reduce((s, n) => s + (due[n] || 0), 0);
  const selSeen = [...sel].reduce((s, n) => s + (seen[n] || 0), 0);
  const exam = p.mode === 'exam';
  const poolSize = exam ? selCount : p.onlySeen ? selSeen : p.onlyPond ? selPond : p.onlyDue ? selDue : selCount;
  const examN = Math.min(p.examCount, selCount);

  const resume = S && h('div', { class: 'notice' },
    h('p', {}, S.mode === 'exam' ? `Je hebt een examen bezig (vraag ${S.idx + 1} van ${S.ids.length}).` : (() => {
      const done = S.ids.filter(i => S.answers[i]), known = done.every(i => quiz.QMAP.get(i)), good = done.filter(i => S.answers[i] === quiz.QMAP.get(i)?.answer).length;
      return `Je hebt een oefenronde gepauzeerd: ${done.length} van ${S.ids.length} vragen gedaan${done.length && known ? `, ${good} goed` : ''}. Hervatten gaat verder bij vraag ${S.idx + 1}.`;
    })()),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => setView('session') }, 'Hervatten'),
      h('button', { class: 'danger', onclick: async () => {
        if (await confirmDlg({ title: 'Sessie weggooien?', body: 'De antwoorden van deze sessie gaan verloren.', ok: 'Weggooien', danger: true })) {
          S = null; store.clearSession(); render();
        }
      } }, 'Weggooien')));

  const steady = {};
  for (const [id, r] of Object.entries(store.allRecords())) if (r.a > 0 && store.boxOf(r) >= STEVIG) { const c = quiz.chapterOf(id); if (c != null) steady[c] = (steady[c] || 0) + 1; }
  const chapRows = chapters.map(c => {
    const disabled = c.count === 0;
    const pc = pond[c.n] || 0;
    return h('label', { class: 'check' + (disabled ? ' disabled' : '') },
      h('input', { type: 'checkbox', checked: !disabled && sel.has(c.n), disabled, onchange: e => { e.target.checked ? sel.add(c.n) : sel.delete(c.n); saveSel(); } }),
      h('span', { class: 't' }, h('b', {}, `H${c.n}`), ' · ', c.title),
      disabled ? h('span', { class: 'badge' }, 'nog geen vragen')
        : h('span', { class: 'badges' }, [(due[c.n] || 0) > 0 && h('span', { class: 'badge blue', title: 'Nu te herhalen' }, `${due[c.n]} herhalen`),
          pc > 0 && h('span', { class: 'badge red', title: 'In de foutenvijver' }, `${pc} fout`),
          h('span', { class: 'badge green', title: 'Stevige vragen: box 3 of hoger in het herhaalschema' }, `${steady[c.n] || 0}/${c.count} stevig`), h('span', { class: 'badge' }, `${c.count} vragen`)]));
  });

  return h('div', {},
    resume,
    dueTotal > 0 && h('div', { class: 'notice review' },
      h('p', {}, h('b', {}, `Vandaag te herhalen: ${dueTotal} ${dueTotal === 1 ? 'vraag' : 'vragen'}`),
        h('span', { class: 'muted small' }, ' – vragen die je eerder beantwoordde en die nu weer aan de beurt zijn, zodat je ze blijft onthouden.')),
      h('button', { class: 'primary', onclick: startReview }, `Herhaling starten (${dueTotal})`)),
    h('h1', {}, 'Oefenen voor het F-examen'),
    goalCard(),
    findCard(),
    flaggedCard(),
    h('p', { class: 'muted' }, 'Kies de onderdelen, de modus en start. Je voortgang wordt in deze browser bewaard; via “Synchroniseren” neem je hem mee naar een ander apparaat.'),

    h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', {}, '1. Onderdelen'),
        h('div', { class: 'row' },
          h('button', { class: 'ghost', onclick: () => { avail.forEach(c => sel.add(c.n)); saveSel(); } }, 'Alles'),
          h('button', { class: 'ghost', onclick: () => { sel.clear(); saveSel(); } }, 'Niets'))),
      chapRows),

    h('section', { class: 'card' },
      h('h2', {}, '2. Modus'),
      h('div', { class: 'modes' },
        h('label', { class: 'mode' },
          h('input', { type: 'radio', name: 'mode', checked: !exam, onchange: () => { store.setPrefs({ mode: 'practice' }); render(); } }),
          h('b', {}, '📖 Oefenmodus'), h('span', { class: 'muted small' }, 'Direct feedback en uitleg per vraag.')),
        h('label', { class: 'mode' },
          h('input', { type: 'radio', name: 'mode', checked: exam, onchange: () => { store.setPrefs({ mode: 'exam' }); render(); } }),
          h('b', {}, '📝 Examenmodus'), h('span', { class: 'muted small' }, `${p.examCount} vragen${p.examSpread ? ', gespreid over de onderdelen' : ' (willekeurig)'}, timer, uitslag aan het eind.`))),
      exam
        ? h('div', { class: 'row', style: 'margin-top:1rem' },
          h('label', { for: 'mins' }, 'Tijdslimiet (minuten):'),
          h('input', { id: 'mins', type: 'number', min: 1, max: 300, value: p.examMinutes, onchange: e => store.setPrefs({ examMinutes: Math.min(300, Math.max(1, parseInt(e.target.value, 10) || 90)) }) }),
          selCount > 0 && selCount < p.examCount && h('span', { class: 'status err' }, `Let op: de selectie bevat maar ${selCount} vragen; het examen wordt korter (slagen = 70%).`),
          h('label', { class: 'check', style: 'width:100%' },
            h('input', { type: 'checkbox', checked: p.examSpread, onchange: e => { store.setPrefs({ examSpread: e.target.checked }); render(); } }),
            h('span', { class: 't' }, 'Vragen gespreid over de gekozen onderdelen ',
              h('span', { class: 'muted small' }, '(naar rato van het aantal vragen per hoofdstuk, zoals een echt examen alle stof raakt; de officiële verdeling is niet bekend, dit is een benadering)'))))
        : h('div', { style: 'margin-top:1rem' },
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: p.onlySeen, onchange: e => { store.setPrefs({ onlySeen: e.target.checked, ...(e.target.checked ? { onlyPond: false, onlyDue: false } : {}) }); render(); } }),
            h('span', { class: 't' }, 'Alleen vragen die ik al behandeld heb ', h('span', { class: 'muted small' }, '(alles wat je al eens beantwoord hebt, goed of fout)')),
            h('span', { class: `badge${selSeen ? ' blue' : ''}` }, `${selSeen} behandeld`)),
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: p.onlyPond, onchange: e => { store.setPrefs({ onlyPond: e.target.checked, ...(e.target.checked ? { onlyDue: false, onlySeen: false } : {}) }); render(); } }),
            h('span', { class: 't' }, 'Alleen eerder foute vragen oefenen'),
            h('span', { class: `badge${selPond ? ' red' : ''}` }, `${selPond} in foutenvijver`)),
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: p.onlyDue, onchange: e => { store.setPrefs({ onlyDue: e.target.checked, ...(e.target.checked ? { onlyPond: false, onlySeen: false } : {}) }); render(); } }),
            h('span', { class: 't' }, 'Alleen vragen die nu herhaald moeten worden'),
            h('span', { class: `badge${selDue ? ' blue' : ''}` }, `${selDue} aan de beurt`)),
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: p.smart && !p.chrono, onchange: e => { store.setPrefs({ smart: e.target.checked, ...(e.target.checked ? { chrono: false } : {}) }); render(); } }),
            h('span', { class: 't' }, 'Slimme volgorde ', h('span', { class: 'muted small' }, '(eerst foutenvijver, dan herhaling, dan nieuwe vragen, dan de rest)'))),
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: !!p.chrono, onchange: e => { store.setPrefs({ chrono: e.target.checked, ...(e.target.checked ? { smart: false } : {}) }); render(); } }),
            h('span', { class: 't' }, 'Op volgorde van de vragenbank ', h('span', { class: 'muted small' }, '(hoofdstuk voor hoofdstuk, vraag 1, 2, 3… zoals in de pdf)'))))),

    h('section', { class: 'card' },
      h('h2', {}, '3. Weergave'),
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: p.darkFigs, onchange: e => { store.setPrefs({ darkFigs: e.target.checked }); render(); } }),
        h('span', { class: 't' }, 'Schema’s en figuren donker weergeven')),
      h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: p.sound !== false, onchange: e => { store.setPrefs({ sound: e.target.checked }); if (e.target.checked) sfx(true); render(); } }),
        h('span', { class: 't' }, 'Geluidjes bij goed en fout antwoord'))),

    h('div', { class: 'row' },
      h('button', { class: 'primary', style: 'min-width:12rem', disabled: poolSize === 0, onclick: startSession },
        exam ? `Examen starten (${examN} vragen)` : `Oefenen starten (${poolSize} vragen)`),
      poolSize === 0 && h('span', { class: 'muted small' },
        sel.size === 0 ? 'Kies minstens één onderdeel.' : p.onlySeen ? 'Je hebt in deze selectie nog geen vragen behandeld.' : p.onlyDue ? 'Niets te herhalen in deze selectie. Goed bezig! 🎉' : 'Geen vragen in deze selectie – de foutenvijver is leeg.')));
}

async function startSession() {
  const p = store.getPrefs();
  const nums = [...(p.sel || chapters.filter(c => c.count).map(c => c.n))].filter(n => chapters.find(c => c.n === n && c.count)).sort((a, b) => a - b);
  try {
    await ensureTheory(nums);
    let pool = await quiz.loadChapters(nums);
    if (p.mode === 'practice' && p.onlySeen) { const sn = new Set(store.seenIds()); pool = pool.filter(q => sn.has(q.id)); }
    else if (p.mode === 'practice' && p.onlyPond) pool = pool.filter(q => store.isPond(q.id));
    else if (p.mode === 'practice' && p.onlyDue) { const due = new Set(store.dueIds()); pool = pool.filter(q => due.has(q.id)); }
    if (!pool.length) { toast('Geen vragen in deze selectie.'); return; }
    const ids = p.mode === 'exam' ? quiz.examQuestions(pool, p.examCount, p.examSpread) : quiz.practiceOrder(pool, p.smart && !p.chrono, p.chrono);
    S = { mode: p.mode, sid: store.uid(), ids, idx: 0, answers: {}, start: Date.now(), dur: p.examMinutes * 60000, chapters: nums };
    saveSession();
    setView('session');
  } catch (e) {
    toast('Laden mislukt: ' + e.message);
  }
}

// ---------------------------------------------------------------- SESSIE (oefenen + examen)
function viewSession() {
  if (!S) return viewSetup();
  return S.mode === 'exam' ? viewExam() : viewPractice();
}

// ---- oefenmodus
function viewPractice() {
  const id = S.ids[S.idx];
  const q = quiz.QMAP.get(id);
  const picked = S.answers[id] || null;
  const answered = !!picked;
  const correct = picked === q.answer;
  const last = S.idx === S.ids.length - 1;

  const opts = q.options.map(o => {
    let cls = 'opt';
    if (answered) cls += o.id === q.answer ? ' right' : (o.id === picked ? ' wrong' : ' dim');
    return h('button', { class: cls, disabled: answered, 'aria-label': `Antwoord ${o.id}: ${o.text}`, onclick: () => answerPractice(q, o.id) },
      h('span', { class: 'l' }, o.id), h('span', { class: 'tx' }, o.text));
  });

  const next = h('button', { class: 'primary', onclick: nextPractice }, last ? 'Afronden' : 'Volgende vraag →');
  if (answered) queueMicrotask(() => next.focus({ preventScroll: true }));

  return h('div', {},
    h('div', { class: 'qhead' },
      h('span', { class: 'qmeta' }, `${S.label ? S.label + ' · ' : ''}Vraag ${S.idx + 1} van ${S.ids.length} · H${q.chapter} · opgave ${q.chapter}-${q.number}`),
      formulaBtn(q.chapter),
      store.isPond(id) && !answered && h('span', { class: 'badge red' }, 'Uit foutenvijver'),
      h('button', { class: 'ghost small', title: 'De ronde blijft bewaard; je gaat later verder waar je bent gebleven', onclick: pausePractice }, '⏸ Pauzeren'),
      h('button', { class: 'ghost small', title: 'De ronde afsluiten en het resultaat zien', onclick: stopPractice }, 'Afronden')),
    originLine(q),
    !answered && h('p', { class: 'muted small qstatus' }, vraagStatus(id)),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': S.ids.length, 'aria-valuenow': S.idx + (answered ? 1 : 0) },
      h('i', { style: `width:${pct(S.idx + (answered ? 1 : 0), S.ids.length)}%` })),
    h('div', { class: 'card', style: 'margin-top:1rem' },
      h('p', { class: 'stem' }, q.question),
      figures(q),
      h('div', { class: 'opts', role: 'group', 'aria-label': 'Antwoordopties' }, opts),
      original(q),
      answered && h('div', { class: 'banner ' + (correct ? 'ok' : 'no'), role: 'status' },
        correct ? '✅ Goed!' : `❌ Fout — het juiste antwoord is ${q.answer}.`,
        S.wasPond && S.wasPond[id] && correct ? ' Deze vraag is uit de foutenvijver gehaald 🎉' : '',
        !correct ? ' Toegevoegd aan de foutenvijver.' : ''),
      answered && S.was && S.was[id] && h('p', { class: 'muted small qstatus' }, statusAfter(id, S.was[id], correct)),
      answered && explanation(q, !correct),
      answered && theoryLinks(q, !correct),
      answered && q.source && h('p', { class: 'muted small', style: 'margin:.8rem 0 0' }, 'Eerder voorgekomen: ' + q.source),
      h('div', { class: 'actions' }, answered && next)));
}

function answerPractice(q, optId) {
  if (S.answers[q.id]) return;
  const ok = optId === q.answer;
  S.wasPond = S.wasPond || {};
  S.wasPond[q.id] = store.isPond(q.id);
  S.was = S.was || {};
  { const r0 = store.record(q.id); S.was[q.id] = { box: r0 ? store.boxOf(r0) : 0 }; }
  S.answers[q.id] = optId;
  if (!S.sid) S.sid = store.uid();
  store.recordAnswer(q.id, ok, 'practice', S.sid);
  sfx(ok);
  saveSession();
  render();
}

function nextPractice() {
  if (S.idx >= S.ids.length - 1) return finishPractice();
  S.idx++;
  saveSession();
  render();
  window.scrollTo(0, 0);
}

/** Pauzeren: de ronde (en je plek erin) blijft bewaard; onder Oefenen kun je hervatten. Antwoorden zijn al opgeslagen. */
function pausePractice() {
  saveSession();
  toast('Ronde gepauzeerd. Je kunt hem onder Oefenen hervatten.');
  setView('setup');
}

async function stopPractice() {
  const n = Object.keys(S.answers).length, left = S.ids.length - n;
  if (n === 0) { S = null; store.clearSession(); setView('setup'); return; }
  if (left > 0 && !await confirmDlg({
    title: 'Ronde afronden?',
    body: h('div', {}, h('p', {}, `Je hebt ${n} van de ${S.ids.length} vragen beantwoord. Die zijn al opgeslagen in je voortgang.`),
      h('p', {}, `De overige ${left} vragen van deze ronde vervallen. Wil je er later mee verder? Kies dan ‘Pauzeren’.`)),
    ok: 'Afronden' })) return;
  finishPractice();
}

function finishPractice() {
  const answered = S.ids.filter(id => S.answers[id]);
  const correct = answered.filter(id => S.answers[id] === quiz.QMAP.get(id).answer).length;
  RESULT = { mode: 'practice', total: S.ids.length, answered: answered.length, correct, from: S.from || null };
  S = null; store.clearSession();
  setView('result');
}

// ---- examenmodus
function viewExam() {
  const id = S.ids[S.idx];
  const q = quiz.QMAP.get(id);
  const picked = S.answers[id] || null;
  const n = S.ids.length;
  const answeredCount = S.ids.filter(i => S.answers[i]).length;

  const timer = h('span', { class: 'timer', 'aria-live': 'off' }, '--:--');
  const tick = () => {
    const left = Math.round((S.start + S.dur - Date.now()) / 1000);
    timer.textContent = quiz.fmtTime(left);
    timer.classList.toggle('low', left <= 300);
    if (left <= 0) { clearInterval(timerInt); toast('De tijd is om – het examen wordt ingeleverd.'); finishExam(true); }
  };
  clearInterval(timerInt);
  timerInt = setInterval(tick, 1000);
  tick();

  const opts = q.options.map(o => h('button', {
    class: 'opt' + (picked === o.id ? ' picked' : ''), 'aria-pressed': picked === o.id ? 'true' : 'false',
    onclick: () => {
      if (S.answers[id] === o.id) delete S.answers[id]; else S.answers[id] = o.id;
      saveSession(); render();
    },
  }, h('span', { class: 'l' }, o.id), h('span', { class: 'tx' }, o.text)));

  const go = i => { S.idx = i; saveSession(); render(); window.scrollTo(0, 0); };

  return h('div', {},
    h('div', { class: 'qhead' },
      h('span', { class: 'qmeta' }, `Examen · vraag ${S.idx + 1} van ${n} · ${answeredCount} beantwoord`),
      flagBtn(id),
      h('div', { class: 'row' }, timer,
        h('button', { class: 'primary', onclick: submitExam }, 'Inleveren'))),
    h('div', { class: 'progress' }, h('i', { style: `width:${pct(answeredCount, n)}%` })),
    h('div', { class: 'card', style: 'margin-top:1rem' },
      h('p', { class: 'stem' }, q.question),
      figures(q),
      h('div', { class: 'opts', role: 'group', 'aria-label': 'Antwoordopties' }, opts),
      original(q),
      h('div', { class: 'actions' },
        h('button', { disabled: S.idx === 0, onclick: () => go(S.idx - 1) }, '← Vorige'),
        h('button', { class: 'right primary', disabled: S.idx === n - 1, onclick: () => go(S.idx + 1) }, 'Volgende →'))),
    h('div', { class: 'card' },
      h('h3', {}, 'Overzicht'),
      h('div', { class: 'navgrid' }, S.ids.map((qid, i) =>
        h('button', { class: (S.answers[qid] ? 'done ' : '') + (i === S.idx ? 'cur' : ''), 'aria-label': `Vraag ${i + 1}${S.answers[qid] ? ' (beantwoord)' : ''}`, onclick: () => go(i) }, String(i + 1)))),
      h('p', { class: 'muted small', style: 'margin:.8rem 0 0' }, 'Blauw = beantwoord. Klik op een gekozen antwoord om het weer te wissen.')));
}

async function submitExam() {
  const open = S.ids.filter(i => !S.answers[i]).length;
  if (open === S.ids.length) {   // niets beantwoord: geen uitslag, niets opslaan
    if (await confirmDlg({ title: 'Examen afbreken?', body: 'Je hebt nog geen vraag beantwoord. Als je afbreekt, wordt er niets opgeslagen: geen uitslag en geen invloed op je statistieken.', ok: 'Afbreken', cancel: 'Verder gaan', danger: true })) {
      clearInterval(timerInt); S = null; store.clearSession(); toast('Examen afgebroken, er is niets opgeslagen.'); setView('setup');
    }
    return;
  }
  const ok = await confirmDlg({
    title: 'Examen inleveren?',
    body: open ? `Je hebt nog ${open} onbeantwoorde ${open === 1 ? 'vraag' : 'vragen'}. Die tellen als fout in je examenscore, maar niet in je statistieken per vraag.` : 'Alle vragen zijn beantwoord.',
    ok: 'Inleveren', cancel: 'Verder gaan',
  });
  if (ok) finishExam(false);
}

function finishExam() {
  if (!S) return;
  clearInterval(timerInt);
  const total = S.ids.length;
  let score = 0;
  const details = S.ids.map(id => {
    const q = quiz.QMAP.get(id);
    const picked = S.answers[id] || null;
    const ok = picked === q.answer;
    if (ok) score++;
    if (picked) store.recordAnswer(id, ok, 'exam', S.sid);   // onbeantwoord telt wel als fout in de score, maar niet in je statistieken
    return { id, picked, ok };
  });
  const need = quiz.passThreshold(total, store.getPrefs().passMark, 50);
  const secs = Math.min(Math.round((Date.now() - S.start) / 1000), Math.round(S.dur / 1000));
  const pass = score >= need;
  const examId = store.addExam({ score, total, pass, secs, chapters: S.chapters });
  if (S.sid) { store.linkExam(S.sid, examId); store.setReview(S.sid, details.map(d => [d.id, d.picked || ''])); }
  RESULT = { mode: 'exam', total, score, need, pass, secs, details };
  S = null; store.clearSession();
  setView('result');
}

// ---------------------------------------------------------------- UITSLAG
function viewResult() {
  const r = RESULT;
  if (!r) return viewSetup();
  const back = h('button', { onclick: () => setView('setup') }, 'Terug naar start');
  const practiceWrong = () => {
    if (r.from) { startSectionPractice(r.from.ch, r.from.sec, r.from.back, true); return; }
    store.setPrefs({ onlyPond: true, onlyDue: false, onlySeen: false, mode: 'practice' });
    startSession();
  };

  if (r.mode === 'practice') {
    const p = pct(r.correct, r.answered);
    const pondN = r.from ? (theory.getTheory(r.from.ch).qBySec.get(r.from.sec) || []).filter(id => store.isPond(id)).length : store.pondIds().length;
    return h('div', {},
      h('div', { class: 'card verdict' },
        h('div', { class: 'muted' }, 'Oefenronde afgerond'),
        h('div', { class: 'big' }, `${r.correct} / ${r.answered}`),
        h('p', { class: 'score' }, r.answered ? `${p}% goed` : 'Geen vragen beantwoord'),
        h('p', { class: 'muted' }, pondN ? (r.from ? `Er staan nog ${pondN} foute vragen van deze paragraaf in je foutenvijver.` : `Er staan nog ${pondN} vragen in je foutenvijver.`) : (r.from ? 'Geen foute vragen meer in deze paragraaf. 🎉' : 'Je foutenvijver is leeg. 🎉'))),
      h('div', { class: 'row' },
        r.from && h('button', { class: 'primary', onclick: () => openTheory(r.from.ch, r.from.sec, r.from.back) }, '← Terug naar de paragraaf'),
        r.from && h('button', { onclick: () => setView(r.from.back === 'theory' ? 'learn' : r.from.back) }, 'Terug naar Leren'),
        !r.from && back,
        pondN > 0 && h('button', { class: 'primary', onclick: practiceWrong }, `Foute vragen oefenen (${pondN})`),
        h('button', { onclick: () => setView('stats') }, 'Bekijk voortgang')));
  }

  const wrong = r.details.filter(d => !d.ok);
  const byChap = {};
  for (const d of r.details) {
    const c = quiz.chapterOf(d.id);
    byChap[c] = byChap[c] || { n: 0, ok: 0 };
    byChap[c].n++; if (d.ok) byChap[c].ok++;
  }
  return h('div', {},
    h('div', { class: 'card verdict ' + (r.pass ? 'pass' : 'fail') },
      h('div', { class: 'big' }, r.pass ? '🎉 GESLAAGD' : 'NIET GESLAAGD'),
      h('p', { class: 'score' }, `${r.score} van ${r.total} goed (${pct(r.score, r.total)}%)`),
      h('p', { class: 'muted' }, `Slagen vanaf ${r.need} goed · tijd: ${quiz.fmtTime(r.secs)}`)),
    h('div', { class: 'row', style: 'margin-bottom:1rem' }, back,
      wrong.length > 0 && h('button', { class: 'primary', onclick: practiceWrong }, `Foute vragen oefenen (${store.pondIds().length})`)),
    h('section', { class: 'card' },
      h('h2', {}, 'Per onderdeel'),
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Onderdeel'), h('th', {}, 'Goed'), h('th', {}, '%'))),
        h('tbody', {}, Object.entries(byChap).map(([c, v]) => h('tr', {},
          h('td', {}, `H${c} · ${chapterTitle(+c)}`), h('td', {}, `${v.ok}/${v.n}`), h('td', { class: 'pct ' + pctClass(pct(v.ok, v.n)) }, pct(v.ok, v.n) + '%')))))),
    h('h2', {}, wrong.length ? `Gemaakte fouten (${wrong.length})` : 'Geen fouten – foutloos!'),
    wrong.map(d => {
      const q = quiz.QMAP.get(d.id);
      return h('div', { class: 'card mistake' },
        h('div', { class: 'qmeta' }, `📝 Examenvraag · H${q.chapter} · opgave ${q.chapter}-${q.number}`, ' ', flagBtn(q.id)),
        h('p', { class: 'stem' }, q.question),
        figures(q),
        original(q),
        h('p', {}, h('span', { class: 'yours' }, 'Jouw antwoord: ' + (d.picked ? optText(q, d.picked) : 'niet beantwoord')), h('br'),
          h('span', { class: 'correct' }, 'Goed antwoord: ' + optText(q, q.answer))),
        explanation(q, false),
        theoryLinks(q, true));
    }));
}

let REVIEW = null;
/** Nakijken van een eerder examen of oefenronde: alle vragen met jouw antwoord en het goede antwoord. */
function viewReview() {
  const ses = REVIEW && store.getSession(REVIEW.sid);
  if (!ses) return viewStats();
  const known = !!ses.rv;   // bij oudere rondes is niet bewaard welk antwoord je koos, alleen of het goed of fout was
  const items = (known ? ses.rv.map(([id, picked]) => ({ id, picked, ok: !!quiz.QMAP.get(id) && picked === quiz.QMAP.get(id).answer }))
    : ses.a.map(([id, c]) => ({ id, ok: !!c }))).filter(d => quiz.QMAP.get(d.id));
  const nOk = items.filter(d => d.ok).length;
  const f = REVIEW.f;
  const seg = (k, label) => h('button', { class: 'chip' + (f === k ? ' on' : ''), onclick: () => { REVIEW.f = k; render(); } }, label);
  const shown = items.filter(d => f === 'all' || (f === 'bad' ? !d.ok : d.ok));
  return h('div', {},
    h('div', { class: 'row', style: 'margin-bottom:.6rem' }, h('button', { onclick: () => setView('stats') }, '← Terug')),
    h('h1', {}, ses.mode === 'exam' ? 'Examen nakijken' : 'Oefenronde nakijken'),
    h('p', { class: 'muted' }, `${fmtDate(ses.t)} · ${nOk} van ${items.length} goed (${pct(nOk, items.length)}%)` + (ses.exam ? ` · ${ses.exam.pass ? 'geslaagd' : 'gezakt'}` : '')),
    !known && h('p', { class: 'muted small' }, 'Van deze ronde is alleen bewaard of je antwoord goed of fout was, niet welk antwoord je koos. Bij nieuwe examens zie je ook je gekozen antwoord.'),
    h('div', { class: 'row', style: 'gap:.4rem;margin:.6rem 0;flex-wrap:wrap' }, seg('all', `Alles (${items.length})`), seg('bad', `Fout (${items.length - nOk})`), seg('good', `Goed (${nOk})`)),
    shown.map((d, i) => {
      const q = quiz.QMAP.get(d.id);
      return h('div', { class: 'card reviewq ' + (d.ok ? 'ok' : 'bad') },
        h('div', { class: 'qmeta' }, `${d.ok ? '✅' : '❌'} ${i + 1}. H${q.chapter} · opgave ${q.chapter}-${q.number}`, ' ', flagBtn(q.id)),
        h('p', { class: 'stem' }, q.question),
        figures(q),
        h('div', {}, q.options.map(o => h('div', { class: 'ropt' + (o.id === q.answer ? ' right' : o.id === d.picked ? ' wrong' : '') },
          `${o.id}. ${o.text}`, o.id === q.answer ? ' ✓' : o.id === d.picked ? ' ✗ (jouw antwoord)' : ''))),
        known && !d.picked && h('p', { class: 'yours small' }, 'Niet beantwoord'),
        !d.ok && explanation(q, false),
        theoryLinks(q, !d.ok));
    }));
}

let histAll = false;
async function deleteHistoryUI(it) {
  const wat = it.mode === 'exam' ? 'examen' : 'oefenronde';
  const body = it.legacy
    ? `Dit examen (${fmtDate(it.t)}, ${it.ok}/${it.n}) komt uit de tijd vóór de geschiedenis. Het verdwijnt uit je lijst en de vragen die erbij hoorden tellen niet meer mee. Omdat precies bijhouden toen nog niet kon, wordt het ingeschat: vragen die je daarna opnieuw hebt geoefend kunnen een antwoord te veel houden. Dit kan niet ongedaan worden gemaakt.`
    : `Deze ${wat} van ${fmtDate(it.t)} (${it.ok} van ${it.n} goed) verdwijnt uit je geschiedenis. De ${it.n} antwoorden tellen niet meer mee in je percentages, je foutenvijver en je herhaalschema. Dit kan niet ongedaan worden gemaakt.`;
  if (!await confirmDlg({ title: `${it.mode === 'exam' ? 'Dit' : 'Deze'} ${wat} verwijderen?`, body, ok: 'Verwijderen', danger: true })) return;
  const n = it.legacy ? store.undoExam(it.id) : store.deleteSession(it.id);
  toast(`Verwijderd (${n} ${n === 1 ? 'vraag' : 'vragen'} aangepast).`);
  render();
}

/** Hoofdstukken als kort label: 'Alle hoofdstukken', 'H3–H5, H8'. */
function chLabel(nums) {
  const u = [...new Set(nums || [])].filter(n => n != null && !Number.isNaN(n)).sort((a, b) => a - b);
  if (!u.length) return '';
  const all = chapters.filter(c => c.count).map(c => c.n);
  if (all.length > 1 && all.length === u.length && all.every((n, i) => n === u[i])) return 'Alle hoofdstukken';
  const out = []; let i = 0;
  while (i < u.length) { let j = i; while (j + 1 < u.length && u[j + 1] === u[j] + 1) j++; out.push(j - i >= 2 ? `H${u[i]}–H${u[j]}` : u.slice(i, j + 1).map(n => 'H' + n).join(', ')); i = j + 1; }
  return out.join(', ');
}
/** Hoofdstukken van een examen: uit het examen zelf, anders uit de vragen van de gekoppelde ronde. */
function examChapters(e) {
  if (e.chapters && e.chapters.length) return e.chapters;
  const sess = store.getHistory().find(x => x.kind === 'session' && x.exam && x.exam.id === e.id);
  return sess ? histChapters(sess.id) : [];
}
function histChapters(sid) {
  const ss = store.getSession(sid);
  return ss ? [...new Set(ss.a.map(([id]) => quiz.chapterOf(id)))] : [];
}

function historyCard() {
  const all = store.getHistory();
  if (!all.length) return null;
  const list = histAll ? all : all.slice(0, 8);
  return h('section', { class: 'card' },
    h('h2', {}, 'Geschiedenis'),
    h('p', { class: 'muted small', style: 'margin:.2rem 0 .6rem' }, 'Elke oefenronde en elk examen. Per ongeluk iets gedaan? Verwijder het hier, dan telt het niet meer mee in je voortgang.'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Wanneer'), h('th', {}, 'Soort'), h('th', {}, 'Hoofdstukken'), h('th', {}, 'Goed'), h('th', {}, ''))),
      h('tbody', {}, list.map(it => h('tr', {},
        h('td', {}, fmtDate(it.t)),
        h('td', {}, it.mode === 'exam' ? (it.exam ? `📝 Examen · ${it.exam.pass ? 'geslaagd' : 'gezakt'}` : '📝 Examen') : '📖 Oefenen'),
        h('td', { class: 'small' }, chLabel(it.kind === 'session' ? (it.exam && it.exam.chapters && it.exam.chapters.length ? it.exam.chapters : histChapters(it.id)) : examChapters(it.exam)) || '–'),
        h('td', {}, `${it.ok}/${it.n}` + (it.n ? ` (${pct(it.ok, it.n)}%)` : '')),
        h('td', {}, it.kind === 'session' && h('button', { class: 'ghost small', onclick: () => { REVIEW = { sid: it.id, f: 'all' }; setView('review'); } }, 'Bekijken'), ' ', h('button', { class: 'ghost small', 'aria-label': `Verwijder de ${it.mode === 'exam' ? 'examen' : 'oefenronde'} van ${fmtDate(it.t)}`, onclick: () => deleteHistoryUI(it) }, 'Verwijderen')))))),
    all.length > 8 && h('p', { style: 'margin:.6rem 0 0' }, h('button', { class: 'ghost small', onclick: () => { histAll = !histAll; render(); } }, histAll ? 'Minder tonen' : `Alles tonen (${all.length})`)));
}

// ---------------------------------------------------------------- VOORTGANG
function chapterStats() {
  const recs = store.allRecords();
  const out = {};
  for (const [id, r] of Object.entries(recs)) {
    const c = quiz.chapterOf(id);
    const o = out[c] = out[c] || { a: 0, ok: 0, seen: 0, mastered: 0, pond: 0 };
    o.a += r.a; o.ok += r.ok;
    if (r.a > 0) o.seen++;
    if (r.l) o.mastered++;
    if (r.p) o.pond++;
  }
  return out;
}


// ---------------------------------------------------------------- voortgang: verwachte examenscore
let snapT = 0;
function estimateNow() {
  const p = store.getPrefs();
  return progress.estimate(chapters.filter(c => c.count > 0).map(c => ({ n: c.n, count: c.count })), store.allRecords(), quiz.chapterOf, { n: p.examCount, need: p.passMark });
}
/** Legt (hooguit eens per dag per waarde) de verwachte score vast voor de trendgrafiek. */
function snapTrend() {
  if (!chapters.length) return;
  const e = estimateNow();
  if (e.seen > 0) store.recordTrend(e.p * 1000);
}
const fmtPassP = x => (x < 0.01 ? '< 1%' : x > 0.99 ? '> 99%' : Math.round(x * 100) + '%');
function estimateCard(e) {
  const exams = store.getExams().filter(x => x.total > 0 && Number.isFinite(x.score)).slice(0, 3);
  const avgExam = exams.length ? Math.round(exams.reduce((a, x) => a + x.score / x.total * e.n, 0) / exams.length * 10) / 10 : null;
  const ok = e.expected >= e.need;
  return h('section', { class: 'card est' },
    h('div', { class: 'row between' }, h('h2', { style: 'margin:0' }, 'Verwachte examenscore'), h('span', { class: 'badge' }, 'indicatie')),
    e.seen === 0
      ? h('p', { class: 'muted' }, `Je hebt nog geen vragen beantwoord. Zonder kennis zou je door te gokken ongeveer ${Math.round(e.n * progress.GUESS)} van ${e.n} halen. Zodra je gaat oefenen verschijnt hier je verwachte score.`)
      : [
        h('div', { class: 'est-main' },
          h('div', {}, h('span', { class: 'est-n pct ' + (ok ? 'good' : e.expected >= e.need - 5 ? 'mid' : 'bad') }, `≈ ${Math.round(e.expected)}`), h('span', { class: 'muted' }, ` van ${e.n}`),
            h('div', { class: 'small muted' }, `waarschijnlijk tussen ${e.lo} en ${e.hi} (slagen vanaf ${e.need})`)),
          h('div', {}, h('span', { class: 'est-n pct ' + pctClass(e.passP * 100) }, fmtPassP(e.passP)), h('div', { class: 'small muted' }, 'kans op slagen als je nu examen doet'))),
        e.seen < 60 && h('p', { class: 'small notice', style: 'margin:.6rem 0 0' }, `Je hebt pas ${e.seen} verschillende vragen gezien (van ${e.total}). Dit is dus een grove schatting; hij wordt betrouwbaarder naarmate je meer vragen doet.`),
        avgExam != null && h('p', { class: 'small muted', style: 'margin:.6rem 0 0' }, `Echte proefexamens (laatste ${exams.length}): gemiddeld ${avgExam} van ${e.n}. Dat is de eerlijkste meting; wijkt die sterk af van de schatting, vertrouw dan het proefexamen.`)],
    h('details', { class: 'small', style: 'margin-top:.6rem' }, h('summary', {}, 'Hoe wordt dit berekend?'),
      h('p', { class: 'muted' }, `Voor elke vraag uit de vragenbank schatten we de kans dat je hem nu goed hebt. Een vraag die je nog nooit hebt gezien telt als gokken (${Math.round(progress.GUESS * 100)}%). Eén keer goed geeft maar ${Math.round(progress.P_BOX[1] * 100)}%, want dat kan toeval of kortetermijngeheugen zijn. Pas als je een vraag over meerdere dagen steeds goed hebt (hogere box in het slimme herhaalschema) loopt de kans op naar ${Math.round(progress.P_BOX[5] * 100)}%. Is een herhaling te laat, dan zakt de kans weer een stukje terug. Het gemiddelde over alle ${e.total} vragen × ${e.n} examenvragen is de verwachte score; de bandbreedte (80%) en de slagingskans volgen uit de kans op toeval bij ${e.n} willekeurige vragen. De percentages per box zijn een inschatting, geen meting.`)));
}
/** Lijn: verwachte score per dag (vanaf nu bijgehouden). Stippen: echte proefexamens. Streeplijn: slaagdrempel. */
function trendCard() {
  const tr = Object.entries(store.trend()).map(([k, v]) => ({ k, t: new Date(k + 'T12:00:00').getTime(), y: v[0] / 10 })).filter(x => !isNaN(x.t)).sort((a, b) => a.t - b.t);
  const exs = store.getExams().filter(e => e.total > 0 && Number.isFinite(e.score)).map(e => ({ t: e.t, y: e.score / e.total * 100, pass: e.pass, label: `${fmtDate(e.t)}: ${e.score}/${e.total}` })).sort((a, b) => a.t - b.t);
  const need = store.getPrefs().passMark / store.getPrefs().examCount * 100;
  const card = body => h('section', { class: 'card' }, h('h2', {}, 'Verloop'), body);
  if (!tr.length && !exs.length) return card(h('p', { class: 'muted' }, 'Zodra je gaat oefenen zie je hier hoe je verwachte examenscore zich ontwikkelt. De lijn wordt vanaf nu elke dag bijgehouden.'));
  const day = 86400000, now = Date.now();
  const t0 = Math.min(...[...tr, ...exs].map(x => x.t), now - 13 * day), t1 = now;
  const W = 640, H = 220, L = 38, R = 12, T = 12, B = 26, pw = W - L - R, ph = H - T - B;
  const X = t => L + (t1 === t0 ? pw : (t - t0) / (t1 - t0) * pw), Y = v => T + ph - Math.max(0, Math.min(100, v)) / 100 * ph;
  const grid = [0, 25, 50, 75, 100].map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" style="stroke:var(--border)"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" style="fill:var(--muted);font-size:11px">${v}%</text>`).join('');
  const pass = `<line x1="${L}" x2="${W - R}" y1="${Y(need)}" y2="${Y(need)}" style="stroke:var(--amber)" stroke-dasharray="5 4"/><text x="${W - R}" y="${Y(need) - 4}" text-anchor="end" style="fill:var(--amber);font-size:11px">slagen ${Math.round(need)}%</text>`;
  const ticks = 4, xl = Array.from({ length: ticks + 1 }, (_, i) => { const t = t0 + (t1 - t0) * i / ticks, d = new Date(t); return `<text x="${X(t)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === ticks ? 'end' : 'middle'}" style="fill:var(--muted);font-size:11px">${d.getDate()}/${d.getMonth() + 1}</text>`; }).join('');
  const line = tr.length > 1 ? `<polyline fill="none" style="stroke:var(--accent)" stroke-width="2.5" stroke-linejoin="round" points="${tr.map(x => `${X(x.t).toFixed(1)},${Y(x.y).toFixed(1)}`).join(' ')}"/>` : '';
  const dots = tr.map(x => `<circle cx="${X(x.t).toFixed(1)}" cy="${Y(x.y).toFixed(1)}" r="3.5" style="fill:var(--accent)"><title>${fmtDate(x.t)}: verwacht ${Math.round(x.y)}%</title></circle>`).join('');
  const ex = exs.map(x => `<rect x="${(X(x.t) - 5).toFixed(1)}" y="${(Y(x.y) - 5).toFixed(1)}" width="10" height="10" transform="rotate(45 ${X(x.t).toFixed(1)} ${Y(x.y).toFixed(1)})" style="fill:var(${x.pass ? '--green' : '--red'});stroke:var(--bg)" stroke-width="1.5"><title>Proefexamen ${x.label}</title></rect>`).join('');
  const box = h('div', { class: 'trend' });
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Verloop van je verwachte examenscore en proefexamens" style="width:100%;height:auto;display:block">${grid}${pass}${xl}${line}${dots}${ex}</svg>`;
  return card([box,
    h('div', { class: 'legend', style: 'margin-top:.4rem' },
      h('span', {}, h('i', { style: 'background:var(--accent)' }), 'verwachte score (per dag)'),
      h('span', {}, h('i', { style: 'background:var(--green);transform:rotate(45deg)' }), 'geslaagd proefexamen'),
      h('span', {}, h('i', { style: 'background:var(--red);transform:rotate(45deg)' }), 'gezakt proefexamen')),
    tr.length < 3 && h('p', { class: 'small muted', style: 'margin:.5rem 0 0' }, 'De lijn wordt vanaf nu bijgehouden (één meting per dag); over een paar dagen zie je het verloop.')]);
}

function viewStats() {
  snapTrend();
  const est = estimateNow();
  const t = store.totals();
  const cs = chapterStats();
  const withQ = chapters.filter(c => c.count > 0);
  // Kopgetal = 'laatst goed': van de vragen die je gezien hebt, bij hoeveel was je laatste antwoord goed. Dat kan wél naar 100%;
  // het percentage over álle pogingen (ook de fouten uit de leerfase) blijft als kleinere regel staan.
  const known = (s) => (s && s.seen ? pct(s.mastered, s.seen) : 0);
  const recs = Object.values(store.allRecords()).filter(r => r.a > 0);
  const seenAll = recs.length, mastAll = recs.filter(r => r.l).length;
  const weak = withQ.map(c => ({ c, s: cs[c.n] })).filter(x => x.s && x.s.seen >= 5)
    .sort((x, y) => known(x.s) - known(y.s))[0];
  const exams = store.getExams().slice(0, 10);
  const gain = withQ.map(c => { const ec = est.byCh[c.n]; return ec && est.total ? { c, pts: est.n * (c.count / est.total) * Math.max(0, progress.P_BOX[5] - ec.p) } : null; }).filter(Boolean).sort((a, b) => b.pts - a.pts)[0];

  return h('div', {},
    h('h1', {}, 'Voortgang'),
    estimateCard(est),
    trendCard(),
    goalCard(),
    heatmapCard(),
    h('div', { class: 'cards' },
      h('div', { class: 'stat' }, h('div', { class: 'n' }, String(t.a)), h('div', { class: 'k' }, 'vragen beantwoord')),
      h('div', { class: 'stat', title: 'Van de vragen die je gezien hebt: bij hoeveel was je laatste antwoord goed.' }, h('div', { class: 'n pct ' + (seenAll ? pctClass(pct(mastAll, seenAll)) : '') }, seenAll ? pct(mastAll, seenAll) + '%' : '–'), h('div', { class: 'k' }, 'laatst goed (van gezien)'), t.a > 0 && h('div', { class: 'k small' }, `alle pogingen: ${pct(t.ok, t.a)}%`)),
      h('div', { class: 'stat' }, h('div', { class: 'n' }, String(t.pond)), h('div', { class: 'k' }, 'in foutenvijver')),
      h('div', { class: 'stat' }, h('div', { class: 'n' }, String(t.due)), h('div', { class: 'k' }, 'nu te herhalen')),
      h('div', { class: 'stat' }, h('div', { class: 'n' }, `${t.passed}/${t.exams}`), h('div', { class: 'k' }, 'examens geslaagd'))),

    gain && gain.pts >= 0.5 && h('div', { class: 'notice' },
      `Meeste winst: H${gain.c.n} · ${gain.c.title}. Daar zit nu het meeste te halen: ongeveer ${gain.pts.toFixed(1)} extra punt${gain.pts >= 1.5 ? 'en' : ''} op een examen als je dat hoofdstuk beheerst.`),

    h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', {}, 'Per onderdeel'),
        h('div', { class: 'legend' },
          h('span', {}, h('i', { style: 'background:var(--green)' }), 'stevig (meerdere keren goed, over dagen)'),
          h('span', {}, h('i', { style: 'background:rgba(77,163,255,.5)' }), 'gezien'))),
      withQ.map(c => {
        const s = cs[c.n] || { a: 0, ok: 0, seen: 0, mastered: 0, pond: 0 };
        const ec = est.byCh[c.n], ep = ec ? Math.round(ec.p * 100) : 0, st = ec ? ec.stable : 0;
        return h('div', { class: 'chap' },
          h('div', { class: 'row between' },
            h('b', {}, `H${c.n} · ${c.title}`),
            s.seen ? h('span', { class: 'pct ' + pctClass(ep), title: 'Geschatte kans dat je een willekeurige vraag uit dit hoofdstuk nu goed hebt (ongeziene vragen tellen als gokken)' }, `${ep}% verwacht`) : h('span', { class: 'muted small' }, 'nog niet geoefend')),
          h('div', { class: 'bar', role: 'img', 'aria-label': `${st} van ${c.count} vragen stevig, ${s.seen} gezien` },
            h('i', { class: 'seen', style: `width:${pct(s.seen, c.count)}%` }),
            h('i', { class: 'mast', style: `width:${pct(st, c.count)}%` })),
          c.theory && theory.getTheory(c.n) && h('details', { class: 'secs' }, h('summary', {}, 'Per paragraaf'), sectionRows(theory.getTheory(c.n), 'stats')),
          h('div', { class: 'row between small muted' },
            h('span', {}, `Stevig ${st}/${c.count} · gezien ${s.seen}/${c.count} · laatst goed ${s.mastered} · alle pogingen ${s.ok}/${s.a} goed`),
            s.pond > 0 && h('button', { class: 'linklike small', onclick: () => {
              store.setPrefs({ sel: [c.n], onlyPond: true, onlyDue: false, onlySeen: false, mode: 'practice' }); startSession();
            } }, `Oefen ${s.pond} foute`)));
      }),
      chapters.some(c => c.count === 0) && h('p', { class: 'muted small', style: 'margin:.8rem 0 0' },
        'Nog geen vragen voor: ' + chapters.filter(c => c.count === 0).map(c => 'H' + c.n).join(', ') + '. Voeg ze toe met tools/extract_vrza.py (zie README).')),

    h('section', { class: 'card' },
      h('h2', {}, 'Laatste examens'),
      exams.length === 0 ? h('p', { class: 'muted' }, 'Nog geen examens gemaakt.') :
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Datum'), h('th', {}, 'Score'), h('th', {}, 'Uitslag'), h('th', {}, 'Tijd'), h('th', {}, 'Hoofdstukken'))),
          h('tbody', {}, exams.map(e => h('tr', {}, h('td', {}, fmtDate(e.t)), h('td', {}, `${e.score}/${e.total}`),
            h('td', { class: e.pass ? 'correct' : 'yours' }, e.pass ? 'Geslaagd' : 'Gezakt'), h('td', {}, quiz.fmtTime(e.secs || 0)), h('td', { class: 'small' }, chLabel(examChapters(e)) || '–')))))),

    historyCard(),

    h('section', { class: 'card' },
      h('h2', {}, 'Gegevens'),
      h('p', { class: 'muted small' }, 'Alle voortgang staat lokaal in deze browser. Een reset wist ook de gesynchroniseerde gegevens op je andere apparaten (zodra die synchroniseren).'),
      h('button', { class: 'danger', onclick: resetAll }, 'Alle voortgang wissen…')));
}

async function resetAll() {
  const ok = await confirmDlg({
    title: 'Alle voortgang wissen?',
    body: h('p', {}, 'Je statistieken, foutenvijver en examenhistorie worden definitief verwijderd. Dit kan niet ongedaan worden gemaakt.'),
    ok: 'Ja, alles wissen', danger: true,
  });
  if (!ok) return;
  S = null; store.clearSession(); store.resetAll();
  toast('Voortgang gewist.');
  render();
}

// ---------------------------------------------------------------- SYNCHRONISEREN
let statusEl = null;
function statusText(s) {
  if (!s || s.state === 'off') return ['', ''];
  if (s.state === 'busy' || s.state === 'pending') return ['Bezig met synchroniseren…', ''];
  if (s.state === 'error') return ['Synchroniseren mislukt: ' + s.message, 'err'];
  return [(s.kind === 'account' ? 'Opgeslagen in je account om ' : 'Gesynchroniseerd om ') + new Date(s.last).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }), 'ok'];
}
function paintStatus(s) {
  if (!statusEl || !statusEl.isConnected) return;
  const [txt, cls] = statusText(s);
  statusEl.textContent = txt;
  statusEl.className = 'status ' + cls;
}

function viewSync() {
  const cfg = sync.getCfg();
  const connected = !!cfg.token;
  statusEl = h('p', { class: 'status' });
  if (connected && cfg.last) paintStatus({ state: 'ok', last: cfg.last });

  const tokenInput = h('input', { type: 'password', id: 'tok', placeholder: 'ghp_…', autocomplete: 'off', 'aria-label': 'GitHub token' });
  const linkOut = h('div', {});
  const codeIn = h('textarea', { placeholder: 'Plak hier een overdraag-link of code…', 'aria-label': 'Overdraagcode' });
  const fileIn = h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: importFile });

  const gistCard = connected
    ? h('div', {},
      h('p', {}, '✅ Dit apparaat is gekoppeld aan je privé-gist. Wijzigingen worden automatisch gesynchroniseerd en opgehaald wanneer je terugkeert naar deze pagina.'),
      statusEl,
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: async () => { try { const r = await sync.syncNow(); if (r && r.changed) { toast('Nieuwe gegevens opgehaald.'); } } catch { /* status toont de fout */ } } }, 'Nu synchroniseren'),
        h('button', { class: 'danger', onclick: async () => {
          if (await confirmDlg({ title: 'Verbinding verbreken?', body: 'Het token wordt van dit apparaat verwijderd. Je gist en je lokale voortgang blijven bestaan.', ok: 'Verbreken' })) { sync.disconnect(); render(); }
        } }, 'Verbinding verbreken')))
    : h('div', {},
      h('p', {}, 'Automatisch synchroniseren via een ', h('b', {}, 'privé GitHub Gist'), ' van jezelf. Je hebt hiervoor geen server nodig.'),
      h('ol', { class: 'small' },
        h('li', {}, 'Maak een ', h('a', { href: 'https://github.com/settings/tokens/new?scopes=gist&description=F-licentie%20oefenapp', target: '_blank', rel: 'noopener' }, 'classic token met alleen de scope “gist”'), ' (geen vervaldatum, of een lange).'),
        h('li', {}, 'Plak het token hieronder en klik op Verbinden. Doe dit op elk apparaat met hetzelfde token.')),
      h('div', { class: 'row' }, tokenInput,
        h('button', { class: 'primary', onclick: async () => {
          const v = tokenInput.value.trim();
          if (!v) return;
          statusEl.textContent = 'Verbinden…'; statusEl.className = 'status';
          try { await sync.connect(v); toast('Gekoppeld en gesynchroniseerd.'); render(); }
          catch (e) { statusEl.textContent = 'Koppelen mislukt: ' + e.message; statusEl.className = 'status err'; }
        } }, 'Verbinden')),
      statusEl,
      h('p', { class: 'muted small' }, 'Het token wordt alleen in de localStorage van dit apparaat bewaard en rechtstreeks naar api.github.com gestuurd. Gebruik het alleen op apparaten die je vertrouwt.'));

  return h('div', {},
    h('h1', {}, 'Meer manieren om voortgang mee te nemen'),
    window.FlicApp && h('section', { class: 'card' }, h('h2', {}, 'Android-app'),
      h('p', { class: 'muted small' }, `Je gebruikt de Android-app met de server ${window.FlicApp.server()}. Let op: de voortgang in de app staat los van die in je browser; log in met je account (tabblad Account) om ze samen te voegen.`),
      h('button', { onclick: () => window.FlicApp.changeServer() }, 'Serveradres van de app wijzigen')),
    account.enabled() && !account.loggedIn() && h('div', { class: 'notice' }, 'Het makkelijkst: ', h('button', { class: 'linklike', onclick: () => setView('account') }, 'maak een account'), ' en log overal in met hetzelfde e-mailadres. Onderstaande opties werken ook zonder account.'),
    h('p', { class: 'muted' }, 'Kies wat het beste past. Gegevens worden altijd ', h('i', {}, 'samengevoegd'), ' (per vraag wint de nieuwste poging), dus je raakt niets kwijt als je op meerdere apparaten oefent.'),

    h('section', { class: 'card' }, h('h2', {}, 'Optie 1 · Automatisch (eigen GitHub Gist)'), gistCard),

    h('section', { class: 'card' },
      h('h2', {}, 'Optie 2 · Overdraag-link'),
      h('p', { class: 'muted small' }, 'Maakt één link met je voortgang erin. Mail of appt hem naar jezelf en open hem op het andere apparaat.'),
      h('div', { class: 'row' },
        h('button', { onclick: async () => {
          const code = await store.encodeShare();
          const url = location.origin + location.pathname + '#sync=' + code;
          const inp = h('input', { type: 'text', readonly: true, value: url, 'aria-label': 'Overdraag-link', style: 'width:100%', onfocus: e => e.target.select() });
          linkOut.replaceChildren(inp,
            h('div', { class: 'row', style: 'margin-top:.5rem' },
              h('button', { onclick: async () => { try { await navigator.clipboard.writeText(url); toast('Link gekopieerd.'); } catch { inp.select(); toast('Selecteer en kopieer de link handmatig.'); } } }, 'Kopiëren'),
              navigator.share && h('button', { onclick: () => navigator.share({ title: 'F-licentie voortgang', url }).catch(() => {}) }, 'Delen…'),
              h('span', { class: 'muted small' }, `${url.length} tekens`)));
        } }, 'Link maken')),
      linkOut,
      h('details', { style: 'margin-top:1rem' }, h('summary', {}, 'Heb je een code of link ontvangen?'),
        codeIn,
        h('div', { class: 'actions' }, h('button', { onclick: async () => {
          const raw = codeIn.value.trim();
          const code = raw.includes('#sync=') ? raw.split('#sync=')[1] : raw;
          await importShare(code);
        } }, 'Samenvoegen')))),

    h('section', { class: 'card' },
      h('h2', {}, 'Optie 3 · Back-upbestand'),
      h('div', { class: 'row' },
        h('button', { onclick: exportFile }, 'Downloaden (.json)'),
        h('button', { onclick: () => fileIn.click() }, 'Bestand importeren…'), fileIn),
      h('p', { class: 'muted small', style: 'margin:.6rem 0 0' }, 'Handig als back-up. Importeren voegt samen met wat er al is.')));
}

function exportFile() {
  const blob = new Blob([JSON.stringify(store.exportData(), null, 1)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `f-licentie-voortgang-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function importFile(e) {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const sum = store.summarize(data);
    if (await confirmDlg({ title: 'Bestand importeren?', body: `Bevat ${sum.questions} vragen en ${sum.exams} examens. Dit wordt samengevoegd met je huidige voortgang.`, ok: 'Samenvoegen' })) {
      store.mergeRemote(data); toast('Voortgang samengevoegd.'); render();
    }
  } catch { toast('Dit bestand kon niet worden gelezen.'); }
  e.target.value = '';
}

async function importShare(code) {
  try {
    const data = await store.decodeShare(code);
    const sum = store.summarize(data);
    const ok = await confirmDlg({
      title: 'Voortgang van een ander apparaat',
      body: `Gevonden: ${sum.questions} vragen en ${sum.exams} examens. Samenvoegen met je huidige voortgang?`,
      ok: 'Samenvoegen',
    });
    if (ok) { store.mergeRemote(data); toast('Voortgang samengevoegd.'); render(); }
  } catch { toast('Deze code of link is ongeldig.'); }
}

// ---------------------------------------------------------------- ACCOUNT
let accMode = 'login';        // login | register
let recoveryToken = null;

function viewAccount() {
  if (!account.enabled()) {
    return h('div', {}, h('h1', {}, 'Account'),
      h('div', { class: 'card' },
        h('p', {}, 'Inloggen is op deze site nog niet ingesteld.'),
        h('p', { class: 'muted small' }, 'Beheerder: zet in js/config.js het adres van je server (PB_URL) of de Supabase-gegevens; zie de README. Intussen kun je de opties onder “Meer” gebruiken om voortgang mee te nemen.')));
  }
  return account.loggedIn() ? viewAccountIn() : viewAccountOut();
}

function field(label, id, input) { return h('div', { class: 'field' }, h('label', { for: id }, label), input); }

function viewAccountOut() {
  const reg = accMode === 'register';
  const email = h('input', { type: 'email', id: 'em', required: true, autocomplete: 'username', placeholder: 'naam@voorbeeld.nl' });
  const pw = h('input', { type: 'password', id: 'pw', required: true, minlength: 8, autocomplete: reg ? 'new-password' : 'current-password' });
  const agree = reg && h('input', { type: 'checkbox', id: 'agree', required: true });
  const msg = h('p', { class: 'status', role: 'alert' });
  const btn = h('button', { class: 'primary', type: 'submit' }, reg ? 'Account aanmaken' : 'Inloggen');
  const say = (t, cls) => { msg.textContent = t; msg.className = 'status ' + (cls || ''); };

  const form = h('form', {
    onsubmit: async e => {
      e.preventDefault();
      btn.disabled = true; say('');
      try {
        if (reg) {
          const r = await account.signUp(email.value.trim(), pw.value);
          if (!r.session) { say('Account aangemaakt. Bevestig je e-mailadres via de mail die je hebt gekregen en log daarna in.', 'ok'); btn.disabled = false; return; }
        } else {
          await account.signIn(email.value.trim(), pw.value);
        }
        await afterLogin();
      } catch (err) { say(err.message, 'err'); btn.disabled = false; }
    },
  },
    field('E-mailadres', 'em', email),
    field(reg ? 'Wachtwoord (minimaal 8 tekens)' : 'Wachtwoord', 'pw', pw),
    reg && h('label', { class: 'check', for: 'agree' }, agree,
      h('span', { class: 't small' }, 'Ik heb de ', h('button', { type: 'button', class: 'linklike', onclick: () => setView('privacy') }, 'privacyverklaring'), ' gelezen.')),
    h('div', { class: 'row' }, btn,
      !reg && account.canRecover() && h('button', { type: 'button', class: 'linklike', onclick: async () => {
        if (!email.value.trim()) { say('Vul eerst je e-mailadres in.', 'err'); return; }
        try { await account.recover(email.value.trim()); say('Als dit e-mailadres bij een account hoort, is er een mail met een herstellink verstuurd.', 'ok'); }
        catch (err) { say(err.message, 'err'); }
      } }, 'Wachtwoord vergeten?')),
    !reg && !account.canRecover() && h('p', { class: 'muted small' }, 'Wachtwoord vergeten? Vraag de beheerder van deze site om een nieuw wachtwoord voor je in te stellen.'),
    msg);

  return h('div', {},
    h('h1', {}, 'Account'),
    h('p', { class: 'muted' }, 'Log in om je voortgang op elk apparaat te bewaren en te hervatten.'),
    h('div', { class: 'card' },
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Inloggen of registreren' },
        h('button', { 'aria-pressed': String(!reg), onclick: () => { accMode = 'login'; render(); } }, 'Inloggen'),
        h('button', { 'aria-pressed': String(reg), onclick: () => { accMode = 'register'; render(); } }, 'Registreren')),
      form),
    h('p', { class: 'muted small' }, 'Zonder account blijft je voortgang gewoon in deze browser staan. ',
      h('button', { class: 'linklike', onclick: () => setView('privacy') }, 'Privacyverklaring')));
}

async function afterLogin() {
  const u = account.getUser();
  const owner = account.getOwner();
  if (owner && owner !== u.id) {                       // ander account dan het vorige op dit apparaat
    store.clearLocal(); store.clearSession(); S = null;
  } else if (!owner && store.hasLocalData()) {        // voortgang van vóór het inloggen
    const keep = await confirmDlg({
      title: 'Voortgang op dit apparaat gevonden',
      body: h('p', {}, 'Op dit apparaat staat voortgang van vóór je inlog. Wil je die toevoegen aan je account?'),
      ok: 'Toevoegen aan account', cancel: 'Niet toevoegen',
    });
    if (!keep) { store.clearLocal(); store.clearSession(); S = null; }
  }
  account.setOwner(u.id);
  try { await sync.syncNow(); toast('Ingelogd – voortgang gesynchroniseerd.'); }
  catch (e) { toast('Ingelogd, maar synchroniseren mislukte: ' + e.message); }
  render();
}

function viewAccountIn() {
  const u = account.getUser();
  statusEl = h('p', { class: 'status' });
  const last = sync.lastSync();
  if (last) paintStatus({ state: 'ok', last, kind: 'account' });
  return h('div', {},
    h('h1', {}, 'Account'),
    h('div', { class: 'card' },
      h('p', {}, 'Ingelogd als ', h('b', {}, u.email)),
      h('p', { class: 'muted small' }, 'Je voortgang wordt automatisch opgeslagen en op elk apparaat opgehaald waar je inlogt.'),
      statusEl,
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: async () => {
          try { const r = await sync.syncNow(); toast(r && r.changed ? 'Nieuwe gegevens opgehaald.' : 'Alles is up-to-date.'); if (r && r.changed) render(); }
          catch { /* status toont de fout */ }
        } }, 'Nu synchroniseren'),
        h('button', { onclick: logout }, 'Uitloggen'))),
    changePasswordCard(),
    h('div', { class: 'card' },
      h('h2', {}, 'Privacy en gegevens'),
      h('p', { class: 'small muted' }, 'Je kunt je account en alle bijbehorende gegevens op elk moment verwijderen.'),
      h('div', { class: 'row' },
        h('button', { onclick: () => setView('privacy') }, 'Privacyverklaring'),
        h('button', { class: 'danger', onclick: removeAccount }, 'Account verwijderen…'))));
}

function changePasswordCard() {
  const oldPw = h('input', { type: 'password', id: 'op', required: true, autocomplete: 'current-password' });
  const newPw = h('input', { type: 'password', id: 'nw', required: true, minlength: 8, autocomplete: 'new-password' });
  const msg = h('p', { class: 'status', role: 'alert' });
  const say = (t, c) => { msg.textContent = t; msg.className = 'status ' + (c || ''); };
  return h('details', { class: 'card' }, h('summary', { style: 'cursor:pointer;font-weight:600' }, 'Wachtwoord wijzigen'),
    h('form', { style: 'margin-top:.8rem', onsubmit: async e => {
      e.preventDefault(); say('');
      try { await account.changePassword(oldPw.value, newPw.value); oldPw.value = ''; newPw.value = ''; say('Wachtwoord gewijzigd.', 'ok'); }
      catch (err) { say(err.message, 'err'); }
    } },
    field('Huidig wachtwoord', 'op', oldPw), field('Nieuw wachtwoord (minimaal 8 tekens)', 'nw', newPw),
    h('button', { class: 'primary', type: 'submit' }, 'Opslaan'), msg));
}

async function logout() {
  let synced = true;
  try { await sync.syncNow(); } catch { synced = false; }
  const ok = await confirmDlg({
    title: 'Uitloggen?',
    body: h('p', {}, synced
      ? 'Je voortgang staat veilig in je account. De lokale kopie op dit apparaat wordt gewist.'
      : 'Let op: synchroniseren is mislukt. Voortgang die nog niet is opgeslagen, gaat verloren als je nu uitlogt.'),
    ok: 'Uitloggen', danger: !synced,
  });
  if (!ok) return;
  await account.signOut();
  store.clearLocal(); store.clearSession(); S = null; account.setOwner(null);
  toast('Uitgelogd.');
  render();
}

async function removeAccount() {
  const ok = await confirmDlg({
    title: 'Account definitief verwijderen?',
    body: h('p', {}, 'Je account en al je opgeslagen voortgang worden verwijderd. Dit kan niet ongedaan worden gemaakt. De kopie op dit apparaat wordt ook gewist.'),
    ok: 'Ja, verwijder alles', danger: true,
  });
  if (!ok) return;
  try {
    await account.deleteAccount();
    store.clearLocal(); store.clearSession(); S = null;
    toast('Je account is verwijderd.');
    render();
  } catch (e) { toast('Verwijderen mislukt: ' + e.message); }
}

function viewRecovery() {
  const pw = h('input', { type: 'password', id: 'np', required: true, minlength: 8, autocomplete: 'new-password' });
  const pw2 = h('input', { type: 'password', id: 'np2', required: true, minlength: 8, autocomplete: 'new-password' });
  const msg = h('p', { class: 'status', role: 'alert' });
  return h('div', {},
    h('h1', {}, 'Nieuw wachtwoord instellen'),
    h('div', { class: 'card' }, h('form', {
      onsubmit: async e => {
        e.preventDefault();
        if (pw.value !== pw2.value) { msg.textContent = 'De wachtwoorden zijn niet gelijk.'; msg.className = 'status err'; return; }
        try {
          await account.setPassword(recoveryToken, pw.value);
          recoveryToken = null; accMode = 'login';
          toast('Wachtwoord gewijzigd. Log nu in.');
          setView('account');
        } catch (err) { msg.textContent = err.message; msg.className = 'status err'; }
      },
    }, field('Nieuw wachtwoord (minimaal 8 tekens)', 'np', pw), field('Herhaal wachtwoord', 'np2', pw2),
    h('button', { class: 'primary', type: 'submit' }, 'Wachtwoord opslaan'), msg)));
}

function viewPrivacy() {
  return h('div', {},
    h('h1', {}, 'Privacyverklaring'),
    h('div', { class: 'card' },
      h('p', { class: 'muted small' }, 'Deze oefenapp is een privé-initiatief van een medecursist en niet gelieerd aan de VRZA. Beperk je gegevens: er wordt niets meer opgeslagen dan nodig is.'),
      h('h3', {}, 'Welke gegevens worden opgeslagen?'),
      h('p', {}, 'Alleen als je een account aanmaakt: je e-mailadres, je wachtwoord (versleuteld, ook de beheerder kan het niet lezen) en je oefenvoortgang (welke vragen je hebt beantwoord, of ze goed waren, je foutenvijver en je examenscores).'),
      h('h3', {}, 'Waarvoor?'),
      h('p', {}, 'Uitsluitend om je voortgang op meerdere apparaten te kunnen bewaren en hervatten. Er is geen tracking, geen reclame en er worden geen gegevens verkocht of gedeeld.'),
      h('h3', {}, 'Waar staan ze?'),
      h('p', {}, 'Bij ' + account.hostLabel() + '. Zonder account blijft alles uitsluitend in je eigen browser (localStorage) en verlaat het je apparaat niet.'),
      h('h3', {}, 'Hoe lang?'),
      h('p', {}, 'Tot je je account verwijdert. Dat kan zelf, onder Account → “Account verwijderen”; je e-mailadres en voortgang worden dan gewist.'),
      h('h3', {}, 'Je rechten en contact'),
      h('p', {}, 'Je kunt inzage, correctie of verwijdering vragen via ', CONTACT_EMAIL, '.'),
      h('h3', {}, 'Vragen en uitwerkingen'),
      h('p', {}, 'De examenvragen en uitwerkingen zijn afkomstig uit de cursus van de VRZA en uitsluitend bedoeld om mee te oefenen.')),
    h('button', { onclick: () => setView('account') }, '← Terug'));
}

// ---------------------------------------------------------------- toetsenbord
document.addEventListener('keydown', e => {
  if (e.target.closest?.('.tpanel')) return;
  if (view !== 'session' || !S || $dlg.open) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const id = S.ids[S.idx], q = quiz.QMAP.get(id);
  const k = e.key.toLowerCase();
  const letter = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', a: 'A', b: 'B', c: 'C', d: 'D' }[k];
  if (k === 'm') { store.toggleFlag(id); render(); e.preventDefault(); }
  else if (letter && q.options.some(o => o.id === letter)) {
    if (S.mode === 'practice') answerPractice(q, letter);
    else { if (S.answers[id] === letter) delete S.answers[id]; else S.answers[id] = letter; saveSession(); render(); }
    e.preventDefault();
  } else if (S.mode === 'practice' && S.answers[id] && (k === 'enter' || k === 'arrowright')) {
    nextPractice(); e.preventDefault();
  } else if (S.mode === 'exam' && k === 'arrowright' && S.idx < S.ids.length - 1) { S.idx++; saveSession(); render(); }
  else if (S.mode === 'exam' && k === 'arrowleft' && S.idx > 0) { S.idx--; saveSession(); render(); }
});


// ---------------------------------------------------------------- THEORIE & LEREN
const ensureTheory = nums => Promise.all(nums.filter(n => chapters.find(c => c.n === n && c.theory)).map(theory.loadTheory));
const STATUS = { new: ['○', 'nog niet gelezen'], read: ['📖', 'gelezen'], busy: ['🟡', 'bezig'], done: ['✅', 'beheerst'] };

async function openTheory(chapter, secId, back) {
  const th = await theory.loadTheory(chapter);
  if (!th) { toast('Voor dit hoofdstuk is nog geen theorie toegevoegd.'); return; }
  T = { chapter, secId: secId || th.sections[0].id, back: back || (view === 'theory' ? (T && T.back) || 'learn' : view) };
  setView('theory');
}

function theoryLinks(q, emphasize) {
  const secs = theory.sectionsOfQuestion(q.id);
  if (!secs.length) return null;
  return h('div', { class: 'tlinks' + (emphasize ? ' em' : '') },
    h('span', {}, emphasize ? '📖 Lees hierover: ' : '📖 Theorie: '),
    secs.map(s => h('button', { class: 'linklike', onclick: () => openTheory(q.chapter, s.id, view) }, s.title)));
}

function formulaBtn(chapter) {
  const th = theory.getTheory(chapter);
  if (!th || !(th.formulas || []).length) return null;
  return h('button', { class: 'ghost small', onclick: () => showFormulas(chapter) }, chapter === 18 ? 'Naslag' : 'Formules');
}

function showFormulas(chapter) {
  const th = theory.getTheory(chapter);
  if (!th) return;
  $dlg.replaceChildren(
    h('div', { class: 'formulas' },
      h('h2', {}, `Formules · H${chapter}`),
      th.formulas.map(g => h('div', { class: 'fgroup' }, h('h3', {}, g.title),
        h('table', {}, h('tbody', {}, g.items.map(i => h('tr', {}, h('td', { class: 'f' }, i.f), h('td', { class: 'muted small' }, i.t))))))),
      h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:1rem' }, h('button', { class: 'primary', onclick: () => $dlg.close() }, 'Sluiten'))));
  $dlg.showModal();
}

async function startSectionPractice(chapter, secId, back, onlyPond) {
  const th = theory.getTheory(chapter);
  let ids = (th && th.qBySec.get(secId)) || [];
  if (onlyPond) ids = ids.filter(id => store.isPond(id));
  if (!ids.length) { toast('Er zijn geen vragen aan deze paragraaf gekoppeld.'); return; }
  await quiz.loadChapter(chapter);
  const pool = ids.map(id => quiz.QMAP.get(id)).filter(Boolean);
  S = { mode: 'practice', sid: store.uid(), ids: quiz.practiceOrder(pool, true), idx: 0, answers: {}, start: Date.now(), dur: 0, chapters: [chapter], label: th.bySec.get(secId).title + (onlyPond ? ' · foute vragen' : ''), from: { ch: chapter, sec: secId, back: back || 'learn' } };
  saveSession();
  setView('session');
}

function startChapterExam(chapter) {
  store.setPrefs({ sel: [chapter], mode: 'exam' });
  startSession();
}

/** Lijst met paragrafen + status + knoppen Lees/Oefen. */
function sectionRows(th, back) {
  return th.sections.map(s => {
    if (th.groups.has(s.id)) return h('div', { class: 'sec group' }, h('b', {}, s.title));
    const st = theory.sectionStats(th, s.id);
    const [icon, label] = STATUS[st.status];
    return h('div', { class: 'sec lvl' + s.lvl },
      h('span', { class: 'ic', title: label, 'aria-label': label }, icon),
      h('span', { class: 'tt' }, s.title,
        st.total ? h('span', { class: 'muted small' }, ` · ${st.mastered}/${st.total} beheerst`) : null),
      h('span', { class: 'btns' },
        h('button', { class: 'ghost small', onclick: () => openTheory(th.chapter, s.id, back) }, 'Lees'),
        st.total > 0 && h('button', { class: 'small', onclick: () => startSectionPractice(th.chapter, s.id, back) }, `Oefen ${st.total}`)));
  });
}


// ---------------------------------------------------------------- dagdoel, reeks en flashcards
// ---------------------------------------------------------------- heatmap (activiteit per dag)
let hmWeeks = 26;   // 13 | 26 | 52
const DAGEN = ['maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag', 'zondag'];
const MND_KORT = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
function heatmapCard() {
  const counts = store.dayCounts();
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const start = new Date(today); start.setDate(today.getDate() - (today.getDay() + 6) % 7 - (hmWeeks - 1) * 7);   // maandag van de eerste week
  const days = [];   // {d, k, c} van start t/m vandaag
  for (let i = 0; ; i++) { const d = new Date(start); d.setDate(start.getDate() + i); if (d > today) break; const k = store.dayKey(d.getTime()); days.push({ d, k, c: counts[k] || 0 }); }
  const total = days.reduce((a, x) => a + x.c, 0), active = days.filter(x => x.c > 0);
  const best = active.reduce((m, x) => (x.c > (m ? m.c : 0) ? x : m), null);
  const max = Math.max(1, best ? best.c : 1);
  const lvl = c => (c ? 1 + Math.min(3, Math.floor((c / max) * 3.999)) : 0);
  const label = x => `${DAGEN[(x.d.getDay() + 6) % 7]} ${x.d.getDate()} ${MND_KORT[x.d.getMonth()]} ${x.d.getFullYear()}: ${x.c ? x.c + ' geoefend' : 'niets gedaan'}`;
  const det = h('p', { class: 'small muted hm-det', 'aria-live': 'polite' }, best ? `Drukste dag: ${label(best)}. Tik op een vakje voor de details.` : 'Nog geen activiteit in deze periode.');
  let selEl = null;
  const cells = [], months = [];
  days.forEach((x, i) => {
    const col = Math.floor((i + (start.getDay() === 1 ? 0 : 0)) / 7);   // start is altijd een maandag
    const el = h('span', { class: 'hc l' + lvl(x.c) + (x.k === store.dayKey() ? ' today' : ''), title: label(x),
      onclick: () => { if (selEl) selEl.classList.remove('sel'); selEl = el; el.classList.add('sel'); det.textContent = label(x); } });
    cells.push(el);
    if (x.d.getDate() <= 7 && (x.d.getDay() + 6) % 7 === 0 || (i === 0)) months.push(h('span', { class: 'hm-m', style: `grid-column:${col + 1}` }, MND_KORT[x.d.getMonth()]));
  });
  // gemiddelde per weekdag over de getoonde periode (dagen zonder activiteit tellen mee)
  const wd = Array.from({ length: 7 }, () => ({ sum: 0, n: 0 }));
  days.forEach(x => { const w = wd[(x.d.getDay() + 6) % 7]; w.sum += x.c; w.n++; });
  const avg = wd.map(w => (w.n ? w.sum / w.n : 0)), amax = Math.max(0.0001, ...avg);
  const wrap = h('div', { class: 'hm-wrap' },
    h('div', { class: 'hm', style: `--wk:${hmWeeks}` },
      h('div', { class: 'hm-months' }, ...months),
      h('div', { class: 'hm-grid' }, ...cells)));
  requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; });
  return h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, 'Activiteit'),
      h('div', { class: 'row hm-range', role: 'group', 'aria-label': 'Periode' },
        [[13, '3 mnd'], [26, '6 mnd'], [52, '12 mnd']].map(([w, t]) => h('button', { class: 'ghost small' + (hmWeeks === w ? ' on' : ''), 'aria-pressed': String(hmWeeks === w), onclick: () => { hmWeeks = w; render(); } }, t)))),
    h('p', { class: 'small muted', style: 'margin:.2rem 0 .6rem' }, 'Elke dag is een vakje: hoe donkerder groen, hoe meer vragen en kaarten je die dag deed.'),
    wrap,
    h('div', { class: 'hm-legend small muted' }, 'minder', ...[0, 1, 2, 3, 4].map(l => h('i', { class: 'hc l' + l })), 'meer'),
    det,
    h('div', { class: 'cards' },
      h('div', { class: 'stat' }, h('div', { class: 'n' }, String(active.length)), h('div', { class: 'k' }, `actieve dagen van ${days.length}`)),
      h('div', { class: 'stat' }, h('div', { class: 'n' }, String(total)), h('div', { class: 'k' }, 'geoefend in totaal')),
      h('div', { class: 'stat' }, h('div', { class: 'n' }, active.length ? String(Math.round(total / active.length)) : '–'), h('div', { class: 'k' }, 'gemiddeld per actieve dag'))),
    h('h3', { style: 'margin:1rem 0 .4rem' }, 'Gemiddeld per weekdag'),
    h('div', { class: 'wd' }, avg.map((a, i) => h('div', { class: 'wd-c', title: `${DAGEN[i]}: gemiddeld ${a.toFixed(1).replace('.', ',')} per dag` },
      h('span', { class: 'wd-n small muted' }, a < 10 ? a.toFixed(1).replace('.', ',') : String(Math.round(a))),
      h('span', { class: 'wd-b' }, h('i', { style: `height:${Math.max(2, Math.round(a / amax * 100))}%` })),
      h('span', { class: 'small muted' }, DAGEN[i].slice(0, 2))))));
}

let calOpen = false;
let calOff = 0;   // maanden terug t.o.v. nu
const MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
function goalCard() {
  const counts = store.dayCounts();
  const st = store.streak(), best = store.bestStreak(), n = store.todayCount();
  const now = new Date(); const m = new Date(now.getFullYear(), now.getMonth() - calOff, 1);
  const first = (m.getDay() + 6) % 7;                       // maandag = 0
  const dim = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
  const max = Math.max(1, ...Object.values(counts));
  const cells = [];
  for (let i = 0; i < first; i++) cells.push(h('span', { class: 'cd empty' }));
  for (let d = 1; d <= dim; d++) {
    const k = store.dayKey(new Date(m.getFullYear(), m.getMonth(), d, 12).getTime());
    const c = counts[k] || 0;
    const lvl = c ? 1 + Math.min(3, Math.floor((c / max) * 3.999)) : 0;
    cells.push(h('span', { class: `cd l${lvl}` + (k === store.dayKey() ? ' today' : ''), title: `${d} ${MAANDEN[m.getMonth()]}: ${c} geoefend` }, String(d)));
  }
  const strip = [];
  for (let i = 13; i >= 0; i--) {
    const k = store.dayKey(Date.now() - i * 86400000);
    const c = counts[k] || 0;
    strip.push(h('i', { class: 'dot' + (c ? ' on' : '') + (i === 0 ? ' today' : ''), title: `${k}: ${c} geoefend` }));
  }
  const head = h('div', { class: 'row between goal-line' },
    h('b', {}, st > 0 ? `🔥 ${st}` : '–', h('span', { class: 'small muted', style: 'font-weight:400' }, st > 0 ? (st === 1 ? ' dag' : ' dagen') + ' op rij' : ' geen reeks')),
    h('span', { class: 'dots' }, ...strip),
    h('button', { class: 'ghost small', 'aria-expanded': String(calOpen), 'aria-label': 'Kalender', onclick: () => { calOpen = !calOpen; render(); } }, calOpen ? '▴' : '▾'));
  if (!calOpen) return h('section', { class: 'goal compact' }, head);
  return h('section', { class: 'card goal' }, head,
    h('div', { class: 'row between cal-head' },
      h('button', { class: 'ghost small', 'aria-label': 'Vorige maand', onclick: () => { calOff++; render(); } }, '‹'),
      h('span', { class: 'small' }, `${MAANDEN[m.getMonth()]} ${m.getFullYear()}`),
      h('button', { class: 'ghost small', 'aria-label': 'Volgende maand', disabled: calOff === 0, onclick: () => { calOff--; render(); } }, '›')),
    h('div', { class: 'cal' }, ...['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'].map(x => h('span', { class: 'cd hd' }, x)), ...cells),
    h('div', { class: 'small muted' }, `Vandaag: ${n} geoefend · beste reeks: ${best} ${best === 1 ? 'dag' : 'dagen'} · een dag telt zodra je minstens één vraag of kaart doet`));
}

const cardKey = (ch, c) => `hs${ch}:${c.id}`;
function cardStats(ch) {
  const th = theory.getTheory(ch); const cards = (th && th.cards) || [];
  let due = 0, fresh = 0, known = 0;
  for (const c of cards) {
    const r = store.cardRec(cardKey(ch, c));
    if (!r) { fresh++; due++; } else if (store.cardDue(cardKey(ch, c))) due++;
    if (r && r.b >= 3) known++;
  }
  return { total: cards.length, due, fresh, known };
}
function startCards(ch, all) {
  const th = theory.getTheory(ch);
  let list = (th.cards || []).filter(c => all || store.cardDue(cardKey(ch, c)));
  list = list.map(c => ({ c, r: Math.random() })).sort((x, y) => {
    const fx = store.cardRec(cardKey(ch, x.c)) ? 1 : 0, fy = store.cardRec(cardKey(ch, y.c)) ? 1 : 0;
    return fx - fy || x.r - y.r;     // eerst nieuwe, dan de rest door elkaar
  }).map(x => x.c);
  if (!list.length) return toast('Geen kaarten aan de beurt.');
  K = { chapter: ch, queue: list.slice(), idx: 0, flip: false, knew: 0, missed: 0, retried: new Set() };
  setView('cards');
}
function rateCard(knew) {
  const c = K.queue[K.idx], key = cardKey(c._ch || K.chapter, c);
  store.recordCard(key, knew);
  if (knew) K.knew++; else { K.missed++; if (!K.retried.has(c.id)) { K.retried.add(c.id); K.queue.push(c); } }
  K.idx++; K.flip = false;
  render();
}
let cardKeysBound = false;
function bindCardKeys() {
  if (cardKeysBound) return; cardKeysBound = true;
  document.addEventListener('keydown', e => {
    if (view !== 'cards' || !K || K.idx >= K.queue.length || e.target.closest('input,select,textarea,dialog')) return;
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (!K.flip) { K.flip = true; render(); } }
    else if (K.flip && (e.key === 'ArrowRight' || e.key === '2')) rateCard(true);
    else if (K.flip && (e.key === 'ArrowLeft' || e.key === '1')) rateCard(false);
  });
}
function viewCards() {
  bindCardKeys();
  if (!K) return viewLearn();
  const back = h('button', { class: 'ghost', onclick: () => { const f = K.found; K = null; setView(f ? 'setup' : 'learn'); } }, K.found ? '← Zoeken' : '← Leren');
  if (K.found && K.idx >= K.queue.length)
    return h('div', {}, back, h('h1', {}, 'Kaarten klaar'), h('section', { class: 'card' }, h('p', {}, `${K.knew}× “weet ik”, ${K.missed}× “nog niet”.`), h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { K = null; setView('setup'); } }, 'Terug naar zoeken'))));
  if (K.idx >= K.queue.length) {
    const cs = cardStats(K.chapter);
    return h('div', {}, back, h('h1', {}, 'Kaarten klaar'),
      h('section', { class: 'card' },
        h('p', {}, `${K.knew}× “weet ik”, ${K.missed}× “nog niet”.`),
        h('p', { class: 'muted' }, cs.due ? `Nog ${cs.due} kaarten aan de beurt.` : 'Alle kaarten zijn voor nu gedaan. Kaarten die je kent komen vanzelf terug (na 1, 3, 7, 14, 30 dagen).'),
        goalCard(),
        h('div', { class: 'row' }, cs.due > 0 && h('button', { class: 'primary', onclick: () => startCards(K.chapter, false) }, 'Verder met kaarten'),
          h('button', { onclick: () => startCards(K.chapter, true) }, 'Alle kaarten oefenen'),
          h('button', { class: 'ghost', onclick: () => { K = null; setView('learn'); } }, 'Terug'))));
  }
  const c = K.queue[K.idx], cch = c._ch || K.chapter;
  const sec = theory.getTheory(cch).sections.find(x => x.id === c.sec);
  return h('div', {}, back,
    h('div', { class: 'row between' }, h('b', {}, `Kaart ${K.idx + 1} van ${K.queue.length}`), sec && h('span', { class: 'badge' }, sec.title)),
    h('div', { class: 'bar', style: 'margin:.5rem 0' }, h('i', { class: 'seen', style: `width:${pct(K.idx, K.queue.length)}%` })),
    h('div', { class: 'flash' + (K.flip ? ' flipped' : ''), role: 'button', tabindex: '0', 'aria-label': K.flip ? 'Antwoord' : 'Toon antwoord',
      onclick: () => { if (!K.flip) { K.flip = true; render(); } } },
      h('div', { class: 'fq' }, c.q),
      K.flip ? h('div', { class: 'fa' }, c.a) : h('div', { class: 'hint muted small' }, 'Tik om het antwoord te tonen (spatie)')),
    K.flip && h('div', { class: 'row rate' },
      h('button', { class: 'danger', onclick: () => rateCard(false) }, 'Nog niet'),
      h('button', { class: 'primary', onclick: () => rateCard(true) }, 'Weet ik')),
    K.flip && sec && h('p', {}, h('button', { class: 'ghost small', onclick: () => openTheory(cch, sec.id, 'cards') }, 'Lees de theorie hierover')),
    h('div', { class: 'small muted' }, `Vandaag: ${store.todayCount()} geoefend`));
}

// ---------------------------------------------------------------- cursusopgave (uit de theorie-pdf)
function viewExercise() {
  if (!X) return viewSetup();
  const { ex, ch } = X, th = theory.getTheory(ch), img = p => h('img', { class: 'tpage', src: `${th.dir}/${p}.webp`, alt: `Opgave ${ch}-${ex.n}` });
  const done = !!X.picked, ok = X.picked === ex.answer;
  return h('div', {},
    h('button', { class: 'ghost', onclick: () => { X = null; setView('setup'); } }, '← Zoeken'),
    h('div', { class: 'row between' }, h('b', {}, `Cursusopgave ${ch}-${ex.n}`), h('span', { class: 'badge' }, 'uit de theorie-pdf, geen examenvraag')),
    h('section', { class: 'card' },
      h('div', { class: 'q' }, ex.q),
      h('div', { class: 'tpages' }, (ex.pages || []).map(img)),
      h('div', { class: 'opts' }, ex.options.map(o => {
        let cls = 'opt';
        if (done) cls += o.id === ex.answer ? ' right' : (o.id === X.picked ? ' wrong' : ' dim');
        return h('button', { class: cls, disabled: done, onclick: () => { X.picked = o.id; sfx(o.id === ex.answer); render(); } }, h('span', { class: 'l' }, o.id), h('span', { class: 'tx' }, o.text));
      })),
      done && h('p', { class: ok ? 'status ok' : 'status err' }, ok ? 'Goed!' : `Fout. Het juiste antwoord is ${ex.answer}.`),
      done && h('div', {}, h('h3', {}, 'Uitwerking'), h('div', { class: 'tpages' }, (ex.spages || []).map(img))),
      h('p', { class: 'muted small' }, 'Deze opgave telt niet mee voor je voortgang.')));
}

// ---------------------------------------------------------------- formule-spel
const FG_LEN = 10;
const fgKey = (ch, it) => `hs${ch}:f:${it.id}`;
function fgUnlocked(ch) {
  const th = theory.getTheory(ch);
  return (th.drill || []).filter(it => { const st = theory.sectionStats(th, it.sec); return st.read || st.seen > 0; });
}
/** Formules waar minstens één vraag uit de vragenbank (de examenpool) over gaat; zie tools/map_drill.py. */
function fgExamItems(ch) {
  const th = theory.getTheory(ch);
  return (th.drill || []).filter(it => it.exam && it.exam.length);
}
function fgPool(ch) {
  const th = theory.getTheory(ch);
  let pool = th.drill;
  if (FG.exam) { const e = fgExamItems(ch); if (e.length) pool = e; }
  if (FG.onlyRead) { const ids = new Set(fgUnlocked(ch).map(i => i.id)); const r = pool.filter(i => ids.has(i.id)); if (r.length) pool = r; }
  return pool;
}
function fgBest(ch) { try { return (JSON.parse(localStorage.getItem('flic.fbest')) || {})[ch] || 0; } catch { return 0; } }
function fgSaveBest(ch, score) { try { const b = JSON.parse(localStorage.getItem('flic.fbest')) || {}; if (score > (b[ch] || 0)) { b[ch] = score; localStorage.setItem('flic.fbest', JSON.stringify(b)); return true; } } catch { /* negeren */ } return false; }
async function openFormulaGame(ch) {
  try { await quiz.loadChapter(ch); } catch { /* zonder vragen: geen examenfilter */ }
  const un = fgUnlocked(ch);
  FG = { chapter: ch, stage: 'start', onlyRead: un.length >= 3, lives: true, mode: 'mix', exam: false };
  setView('fgame');
}
function fgStart() {
  const th = theory.getTheory(FG.chapter);
  const pool = fgPool(FG.chapter);
  Object.assign(FG, { hasF: th.drill.some(it => it.f), stage: 'play', pool, all: th.drill, n: 0, hearts: FG.lives ? 3 : null, score: 0, combo: 0, bestCombo: 0, ok: 0, helped: 0, missed: new Map(), recent: [], cur: null, picked: null });
  fgNext();
  render();
}
const pickOf = arr => arr[Math.floor(Math.random() * arr.length)];
function fgNext() {
  const now = Date.now();
  const w = FG.pool.map(it => { const r = store.cardRec(fgKey(FG.chapter, it)); return !r ? 4 : r.d <= now ? 3 : 1; });
  const cand = FG.pool.filter(it => FG.pool.length < 4 || !FG.recent.includes(it.id));
  let sum = 0; const ws = cand.map(it => { const x = w[FG.pool.indexOf(it)]; sum += x; return x; });
  let r = Math.random() * sum, item = cand[cand.length - 1];
  for (let i = 0; i < cand.length; i++) { r -= ws[i]; if (r <= 0) { item = cand[i]; break; } }
  FG.recent = [item.id, ...FG.recent].slice(0, 2);
  const has = k => FG.pool.filter(it => it[k] && (!Array.isArray(it[k]) || it[k].length)), hasAll = k => FG.all.filter(it => it[k] && (!Array.isArray(it[k]) || it[k].length));
  const choose = list => { const r = pickOf(list.filter(it => !FG.recent.includes(it.id)).concat(list.length < 3 ? list : [])) || list[0]; FG.recent = [r.id, ...FG.recent].slice(0, 3); return r; };
  const has0 = { rewrite: hasAll('rewrite'), calc: hasAll('gen'), pick: FG.all.filter(it => it.f).length >= 4 ? hasAll('gen').filter(it => it.f) : [], build: FG.all.filter(drill.buildable) };
  if (has0[FG.mode] && !has0[FG.mode].length) FG.mode = 'mix';
  if (FG.mode === 'units' || (FG.mode === 'mix' && FG.hasF && Math.random() < 0.12)) FG.cur = drill.unitQuestion();
  else if (FG.mode === 'rewrite') { const l = has('rewrite'); FG.cur = drill.makeQuestion(choose(l.length ? l : hasAll('rewrite')), FG.all, 'rewrite'); }
  else if (FG.mode === 'calc') { const l = has('gen'); FG.cur = drill.makeQuestion(choose(l.length ? l : hasAll('gen')), FG.all, 'calc'); }
  else if (FG.mode === 'pick') { const l = has('gen').filter(it => it.f); FG.cur = drill.makeQuestion(choose(l.length ? l : hasAll('gen').filter(it => it.f)), FG.all, 'pick'); }
  else if (FG.mode === 'build') { const l = FG.pool.filter(drill.buildable); FG.cur = drill.makeBuild(choose(l.length ? l : FG.all.filter(drill.buildable)), FG.all); }
  else if (FG.mode === 'know') FG.cur = drill.makeQuestion(item, FG.all, ['name', 'where', 'cloze', 'fact']);
  else FG.cur = drill.makeQuestion(item, FG.all);
  FG.picked = null;
}
function fgPeek() {
  if (FG.picked != null) return showFormulaOrPrefix();
  if (!FG.cur.peeked) { FG.cur.peeked = true; render(); }
  showFormulaOrPrefix();
}
function showFormulaOrPrefix() {
  if (FG.cur.type !== 'units') return showFormulas(FG.chapter);
  $dlg.replaceChildren(h('div', { class: 'formulas' }, h('h2', {}, 'Voorvoegsels'),
    h('table', {}, h('tbody', {}, [['G', 'giga', '10⁹ (× 1.000.000.000)'], ['M', 'mega', '10⁶ (× 1.000.000)'], ['k', 'kilo', '10³ (× 1000)'], ['', '(geen)', '1'], ['m', 'milli', '10⁻³ (÷ 1000)'], ['µ', 'micro', '10⁻⁶ (÷ 1.000.000)'], ['n', 'nano', '10⁻⁹ (÷ 1.000.000.000)'], ['p', 'pico', '10⁻¹²']].map(r => h('tr', {}, h('td', { class: 'f' }, r[0] || '—'), h('td', {}, r[1]), h('td', { class: 'muted small' }, r[2]))))),
    h('div', { class: 'row', style: 'justify-content:flex-end;margin-top:1rem' }, h('button', { class: 'primary', onclick: () => $dlg.close() }, 'Sluiten'))));
  $dlg.showModal();
}
function fgAnswer(i) {
  if (FG.picked != null) return;
  const q = FG.cur, o = q.options[i]; FG.picked = i; sfx(!!o.ok);
  const tp = q.tips || 0, helped = !!q.peeked || tp > 0;
  // Met hulp (formulelijst) goed: maar 5 punten, geen bonus, reeks blijft staan; telt voor het herhaalschema als "nog niet gekend".
  store.recordCard(fgKey(FG.chapter, q.item), o.ok && !helped);
  q.points = 0;
  if (o.ok && helped) { FG.ok++; FG.helped = (FG.helped || 0) + 1; q.points = q.hints ? [10, 8, 6, 4, 3][tp] : 5; FG.score += q.points; }
  else if (o.ok) { FG.ok++; FG.combo++; FG.bestCombo = Math.max(FG.bestCombo, FG.combo); q.points = 10 + 2 * Math.min(FG.combo, 10); FG.score += q.points; }
  else { FG.combo = 0; if (FG.hearts != null) FG.hearts--; FG.missed.set(q.item.id, q.item); if (helped) FG.helped = (FG.helped || 0) + 1; }
  render();
}
// ---- formule bouwen
const fgAccepted = q => [q.item.f, ...(q.item.rewrite || []).map(r => r.a)].map(drill.formulaTokens).filter(Boolean);
function fgBuildFinish(ok, giveUp) {
  const q = FG.cur, b = q.build; FG.picked = 0; q.ok = ok; q.points = 0; if (!giveUp) sfx(ok);
  store.recordCard(fgKey(FG.chapter, q.item), ok && b.tips === 0 && b.wrong === 0);
  if (ok) {
    FG.ok++;
    if (b.tips === 0 && b.wrong === 0) { FG.combo++; FG.bestCombo = Math.max(FG.bestCombo, FG.combo); q.points = 10 + 2 * Math.min(FG.combo, 10); }
    else { FG.helped = (FG.helped || 0) + 1; q.points = Math.max(2, [10, 7, 4][Math.min(2, b.tips)] - 2 * b.wrong); }
    FG.score += q.points;
  } else {
    FG.combo = 0; FG.missed.set(q.item.id, q.item);
    if (!giveUp && FG.hearts != null) FG.hearts--;   // de uitwerking vragen kost geen leven, drie keer fout wel
  }
  render();
}
function fgBuildCheck() {
  const q = FG.cur, b = q.build, mine = b.placed.map(i => b.tiles[i].t);
  if (fgAccepted(q).some(a => drill.sameFormula(a, mine))) return fgBuildFinish(true);
  b.wrong++; b.msg = 'Nog niet helemaal. Kijk nog eens naar de volgorde en de blokjes.';
  if (b.wrong >= 3) { b.placed = fgBuildSolution(q); return fgBuildFinish(false); }
  render();
}
function fgBuildSolution(q) {   // de blokjes in de goede volgorde
  const b = q.build, used = new Set(), ids = [];
  for (const t of b.tokens) { const k = b.tiles.find(x => x.t === t && !used.has(x.id)); used.add(k.id); ids.push(k.id); }
  return ids;
}
function fgBuildTip() {
  const q = FG.cur, b = q.build; if (FG.picked != null || b.tips >= q.hints.length) return;
  b.tips++; b.msg = '';
  if (b.tips === 2) {   // het eerste deel van de formule alvast neerleggen
    const sol = fgBuildSolution(q), k = Math.ceil(sol.length / 2);
    b.placed = sol.slice(0, k); b.locked = k;
  }
  if (b.tips === 3) { b.placed = fgBuildSolution(q); return fgBuildFinish(false, true); }
  render();
}
function fgTip() {
  const q = FG.cur; if (FG.picked != null || (q.tips || 0) >= q.hints.length) return;
  q.tips = (q.tips || 0) + 1; render();
}
function fgAfter() {
  FG.n++;
  if (FG.n >= FG_LEN || (FG.hearts != null && FG.hearts <= 0)) { FG.stage = 'end'; FG.record = fgSaveBest(FG.chapter, FG.score); }
  else fgNext();
  render();
}
let fgKeysBound = false;
function bindFgKeys() {
  if (fgKeysBound) return; fgKeysBound = true;
  document.addEventListener('keydown', e => {
    if (view !== 'fgame' || !FG || FG.stage !== 'play' || e.target.closest('input,select,textarea,dialog,.tpanel') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (FG.picked == null && FG.cur.options && /^[1-4]$/.test(e.key) && FG.cur.options[+e.key - 1] && !(FG.cur.tips >= 4 && FG.cur.elim && FG.cur.elim.includes(FG.cur.options[+e.key - 1].text))) fgAnswer(+e.key - 1);
    else if (FG.picked != null && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight')) { e.preventDefault(); fgAfter(); }
  });
}
function viewFGame() {
  bindFgKeys();
  if (!FG) return viewLearn();
  const ch = FG.chapter, th = theory.getTheory(ch);
  const back = h('button', { class: 'ghost', onclick: () => { FG = null; setView('learn'); } }, '← Leren');
  if (FG.stage === 'start') {
    const un = fgUnlocked(ch), total = th.drill.length, exN = fgExamItems(ch).length;
    const avail = fgPool(ch).length;
    const modes = [
      ['mix', '🎲 Alles door elkaar', 'Van alles wat: formules herkennen, invullen, omwerken en rekenen. Het meest afwisselend; dit is de standaard.', 'Welke formule hoort bij “Wet van Ohm”?'],
      ['know', '🧠 Formules kennen', 'Alleen herkennen en invullen, zonder rekenen. Goed om de formules en waar ze bij horen te leren.', 'P = I² · ___  →  R'],
      ['pick', '🧭 Welke formule?', 'Je krijgt een opgave en moet zelf bedenken welke formule erbij hoort, zonder dat de formule er al staat. Met tips die je stap voor stap krijgt als je vastloopt.', '12 V over 470 Ω: welke formule los je dit mee op?'],
      ['build', '🧩 Formule bouwen', 'Je krijgt alleen de naam en bouwt de formule zelf uit losse blokjes, met een paar blokjes te veel. Tips: waar het over gaat, het begin, en als laatste de uitwerking.', 'Bouw: Wet van Ohm  →  U = I · R'],
      ['calc', '🧮 Rekenen', 'Alleen rekenopgaven met willekeurige getallen. Gebruik je rekenmachine, net als op het examen.', '12 V over 470 Ω, hoe groot is de stroom?'],
      ['rewrite', '🔁 Omwerken', 'Een formule omschrijven naar een andere grootheid. Hier lopen veel cursisten op vast.', 'P = U² / R  →  U = ?'],
      ['units', '📏 Eenheden omrekenen', 'Omrekenen tussen mA, A, µA, kΩ, MΩ enzovoort. Dit gaat niet over een bepaald hoofdstuk.', '4,7 kΩ = ? Ω'],
    ];
    const hasF = th.drill.some(it => it.f), has = k => th.drill.some(it => it[k] && (!Array.isArray(it[k]) || it[k].length));
    const okMode = { pick: () => th.drill.filter(it => it.f).length >= 4 && th.drill.some(it => it.gen && it.f), build: () => th.drill.some(drill.buildable), calc: () => has('gen'), rewrite: () => has('rewrite'), units: () => hasF };
    for (let i = modes.length - 1; i >= 0; i--) if (okMode[modes[i][0]] && !okMode[modes[i][0]]()) modes.splice(i, 1);
    const hasFacts = has('pairs');
    if (hasFacts) { const k = modes.find(m => m[0] === 'know'); if (k) { k[2] = 'Alleen herkennen, invullen en feiten: zonder rekenen. Goed om de stof en waar ze bij hoort te leren.'; } }
    if (!modes.some(m => m[0] === FG.mode)) FG.mode = 'mix';
    const cur = modes.find(m => m[0] === FG.mode);
    return h('div', {}, back, h('h1', {}, `${hasF ? 'Formule-spel' : 'Feitenspel'} · H${ch}`),
      h('section', { class: 'card' },
        h('h2', {}, 'Wat is dit?'),
        h('p', {}, 'Een spel van 10 vragen om de stof van dit hoofdstuk echt te onthouden, en te weten waar ze bij hoort. Per goed antwoord krijg je 10 punten, met een bonus als je meerdere goede antwoorden achter elkaar hebt.'),
        h('p', { class: 'muted small' }, '📋 Even twijfelen? Je kunt tijdens een vraag de formulelijst bekijken, maar dan levert een goed antwoord maar 5 punten op, zonder bonus. Je rekenmachine en kladblok (rechtsonder) mag je altijd gebruiken. Formules die je vaak fout hebt komen vaker terug, en elke ronde telt mee voor je reeks.')),
      h('section', { class: 'card' },
        h('h2', {}, '1. Wat wil je oefenen?'),
        h('div', { class: 'fmodes', role: 'radiogroup' }, modes.map(([v, t, d, ex]) =>
          h('label', { class: 'mode' },
            h('input', { type: 'radio', name: 'fgmode', value: v, checked: FG.mode === v, onchange: () => { FG.mode = v; render(); } }),
            h('b', {}, t), h('span', { class: 'muted small' }, d), h('span', { class: 'ex' }, 'Voorbeeld: ' + ex))))),
      h('section', { class: 'card' },
        h('h2', {}, '2. Opties'),
        FG.mode !== 'units' && exN > 0 && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: FG.exam, onchange: e => { FG.exam = e.target.checked; render(); } }),
          h('span', { class: 't' }, h('b', {}, '🎯 Alleen examenstof'), h('br'), h('span', { class: 'muted small' }, `Alleen formules waar vragen uit de examenpool over gaan (${exN} van ${total}). Formules die in geen enkele vraag voorkomen, slaan we over.`))),
        FG.mode !== 'units' && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: FG.onlyRead, onchange: e => { FG.onlyRead = e.target.checked; render(); } }),
          h('span', { class: 't' }, h('b', {}, 'Alleen wat ik al heb behandeld'), h('br'), h('span', { class: 'muted small' }, 'Formules uit paragrafen die je hebt gelezen of geoefend. Uit = alle formules van het hoofdstuk.'))),
        FG.mode !== 'units' && FG.onlyRead && un.length === 0 && h('p', { class: 'notice' }, 'Je hebt in dit hoofdstuk nog geen paragraaf gelezen of geoefend, dus je krijgt voorlopig alle formules.'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: FG.lives, onchange: e => { FG.lives = e.target.checked; render(); } }),
          h('span', { class: 't' }, h('b', {}, 'Spelen met 3 levens'), h('br'), h('span', { class: 'muted small' }, 'Bij drie fouten is de ronde afgelopen. Uit = rustig oefenen, altijd 10 vragen.')))),
      h('section', { class: 'card' },
        h('p', {}, h('b', {}, cur[1]), ` · 10 vragen · ${FG.mode === 'units' ? 'alle voorvoegsels' : `${avail} van ${total} onderdelen`} · ${FG.lives ? '3 levens' : 'zonder levens'}`,
          fgBest(ch) ? ` · jouw record: ${fgBest(ch)} punten` : ''),
        h('div', { class: 'row' }, h('button', { class: 'primary', onclick: fgStart }, '🎮 Start'))));
  }
  if (FG.stage === 'end') {
    const missed = [...FG.missed.values()];
    return h('div', {}, back, h('h1', {}, FG.hearts != null && FG.hearts <= 0 ? 'Geen levens meer' : 'Ronde klaar'),
      h('section', { class: 'card' },
        h('div', { class: 'cards' },
          h('div', { class: 'stat' }, h('div', { class: 'n' }, String(FG.score)), h('div', { class: 'k' }, 'punten')),
          h('div', { class: 'stat' }, h('div', { class: 'n' }, `${FG.ok}/${FG.n}`), h('div', { class: 'k' }, 'goed')),
          h('div', { class: 'stat' }, h('div', { class: 'n' }, String(FG.bestCombo)), h('div', { class: 'k' }, 'beste reeks'))),
        FG.helped > 0 && h('p', { class: 'muted small' }, `Formulelijst gebruikt bij ${FG.helped} vraag${FG.helped === 1 ? '' : 'en'} (halve punten).`),
        FG.record && h('p', {}, '🏆 Nieuw record!'),
        !FG.record && fgBest(ch) > 0 && h('p', { class: 'muted' }, `Jouw record: ${fgBest(ch)} punten.`),
        missed.length > 0 && h('div', {}, h('h3', {}, 'Nog even herhalen'),
          h('table', {}, h('tbody', {}, missed.map(it => h('tr', {}, h('td', {}, it.name), h('td', { class: 'f' }, it.f || ''),
            h('td', {}, h('button', { class: 'ghost small', onclick: () => openTheory(ch, it.sec, 'fgame') }, 'Theorie'))))))),
        missed.length === 0 && h('p', {}, 'Foutloos! 🎉'),
        h('div', { class: 'row', style: 'margin-top:1rem' }, h('button', { class: 'primary', onclick: fgStart }, 'Nog een ronde'),
          h('button', { class: 'ghost', onclick: () => { FG.stage = 'start'; render(); } }, 'Opties'))));
  }
  const q = FG.cur, answered = FG.picked != null, ok = answered && (q.build ? q.ok : q.options[FG.picked].ok);
  const elim = t => !answered && q.elim && (q.tips || 0) >= 4 && q.elim.includes(t);
  const opts = (q.options || []).map((o, i) => {
    let cls = 'opt';
    if (answered) cls += o.ok ? ' right' : (i === FG.picked ? ' wrong' : ' dim');
    else if (elim(o.text)) cls += ' dim';
    return h('button', { class: cls, disabled: answered || elim(o.text), onclick: () => fgAnswer(i) },
      h('span', { class: 'l' }, String(i + 1)), h('span', { class: 'tx' + (q.mono ? ' f' : '') }, o.text));
  });
  const b = q.build, hinted = q.hints && !answered;
  const tipsLeft = q.hints ? q.hints.length - (b ? b.tips : (q.tips || 0)) : 0;
  const shown = q.hints ? q.hints.slice(0, b ? Math.min(b.tips, 2) : (q.tips || 0)) : [];
  const tipBox = q.hints && (shown.length > 0 || hinted) && h('div', { class: 'tips' },
    shown.map(t => h('p', { class: 'tip' }, '💡 ' + t)),
    hinted && tipsLeft > 0 && h('button', { class: 'ghost small', onclick: b ? fgBuildTip : fgTip },
      b && b.tips === 2 ? '🏳️ Toon de uitwerking (0 punten)' : `💡 Geef me een tip (${shown.length === 0 ? 'eerste' : 'volgende'})`),
    hinted && h('span', { class: 'muted small' }, shown.length ? '  Met tips levert een goed antwoord minder punten op.' : '  Lukt het niet? Een tip kost een paar punten.'));
  const tileUI = b && h('div', {},
    h('div', { class: 'built', 'aria-label': 'Jouw formule' },
      b.placed.length ? b.placed.map((id, i) => h('button', { class: 'tile placed' + (i < b.locked ? ' lock' : '') + (answered ? (ok ? ' good' : ' bad') : ''), disabled: answered || i < b.locked, 'aria-label': `${b.tiles[id].t} verwijderen`,
        onclick: () => { b.placed.splice(i, 1); b.msg = ''; render(); } }, b.tiles[id].t))
        : h('span', { class: 'muted small' }, 'Tik op de blokjes hieronder om de formule op te bouwen.')),
    !answered && h('div', { class: 'tiles', role: 'group', 'aria-label': 'Blokjes' },
      b.tiles.filter(t => !b.placed.includes(t.id)).map(t => h('button', { class: 'tile', onclick: () => { b.placed.push(t.id); b.msg = ''; render(); } }, t.t))),
    !answered && b.msg && h('p', { class: 'notice', role: 'status' }, b.msg),
    !answered && h('div', { class: 'row', style: 'margin-top:.6rem' },
      h('button', { class: 'primary', disabled: b.placed.length < 3, onclick: fgBuildCheck }, 'Controleer'),
      h('button', { class: 'ghost', disabled: b.placed.length <= b.locked, onclick: () => { b.placed.length = b.locked; b.msg = ''; render(); } }, 'Wis'),
      b.wrong > 0 && h('span', { class: 'muted small' }, `Poging ${b.wrong + 1} van 3`)));
  const last = FG.n + 1 >= FG_LEN || (FG.hearts != null && FG.hearts <= 1 && answered && !ok);
  const next = h('button', { class: 'primary', onclick: fgAfter }, last ? 'Afronden' : 'Volgende →');
  if (answered) queueMicrotask(() => next.focus({ preventScroll: true }));
  return h('div', {}, back,
    h('div', { class: 'row between', style: 'margin:.4rem 0' },
      h('b', {}, `Vraag ${FG.n + 1} van ${FG_LEN}`, h('span', { class: 'muted small' }, ' · ' + ({ mix: 'door elkaar', know: 'formules kennen', pick: 'welke formule', build: 'formule bouwen', calc: 'rekenen', rewrite: 'omwerken', units: 'eenheden' }[FG.mode]))),
      h('span', {}, FG.hearts != null ? '❤️'.repeat(Math.max(0, FG.hearts)) + '🖤'.repeat(Math.max(0, 3 - FG.hearts)) : ''),
      h('span', { class: 'badge' + (FG.combo >= 3 ? ' blue' : '') }, FG.combo >= 2 ? `🔥 ${FG.combo}× · ${FG.score}` : `${FG.score} punten`)),
    h('div', { class: 'progress' }, h('i', { style: `width:${pct(FG.n + (answered ? 1 : 0), FG_LEN)}%` })),
    h('div', { class: 'card', style: 'margin-top:1rem' },
      q.tag && h('p', { class: 'muted small', style: 'margin:0 0 .4rem' }, q.tag),
      q.sub && h('p', { class: 'muted small', style: 'margin:0 0 .4rem' }, q.calc ? `🧮 Rekenen · ${q.sub}` : q.sub),
      h('p', { class: 'stem' }, q.prompt, b && h('b', {}, ' ' + `“${q.item.name}”`)),
      q.ask && h('p', { class: 'stem', style: 'font-weight:600' }, q.ask),
      q.formula && h('div', { class: 'bigf' }, q.formula),
      b ? tileUI : h('div', { class: 'opts', role: 'group', 'aria-label': 'Antwoordopties' }, opts),
      tipBox,
      !answered && !q.hints && h('p', { style: 'margin:.8rem 0 0' }, h('button', { class: 'ghost small', onclick: fgPeek },
        q.type === 'units' ? '📋 Voorvoegsels bekijken (halve punten)' : (FG.hasF ? '📋 Formulelijst bekijken (halve punten)' : '📋 Naslag bekijken (halve punten)')),
        q.peeked && h('span', { class: 'muted small' }, '  Hulp gebruikt: dit antwoord levert maximaal 5 punten op.')),
      answered && h('div', { class: 'banner ' + (ok ? 'ok' : 'no'), role: 'status' }, ok ? '✅ Goed!' : (b && b.tips >= 3 ? '🏳️ Dit is de uitwerking.' : '❌ Niet goed.'), ' ', q.explain,
        ok ? ` (+${q.points} punten${q.peeked || q.tips || (b && (b.tips || b.wrong)) ? ', met hulp' : ''})` : ''),
      answered && h('p', { style: 'margin:.5rem 0 0' }, h('button', { class: 'ghost small', onclick: showFormulaOrPrefix }, q.type === 'units' ? '📋 Voorvoegsels' : (FG.hasF ? '📋 Formulelijst' : '📋 Naslag'))),
      answered && !ok && q.type !== 'units' && h('p', {}, h('button', { class: 'ghost small', onclick: () => openTheory(ch, q.item.sec, 'fgame') }, 'Lees de theorie hierover')),
      h('div', { class: 'actions' }, answered && next)));
}

const LEARN_OPEN = new Set();   // welke hoofdstukken je hebt uitgeklapt (blijft zo tot je de app sluit)
function viewLearn() {
  const withT = chapters.filter(c => c.theory && theory.getTheory(c.n));
  const without = chapters.filter(c => c.count > 0 && !withT.includes(c));
  return h('div', {},
    h('h1', {}, 'Leren'),
    goalCard(),
    h('p', { class: 'muted' }, 'Per hoofdstuk een vaste route: lees een paragraaf, oefen de bijbehorende vragen, en doe daarna het hoofdstukexamen. Een paragraaf is “beheerst” als je minstens 80% van de gekoppelde vragen bij je laatste poging goed had.'),
    withT.map(c => {
      const th = theory.getTheory(c.n);
      const pr = theory.chapterProgress(th);
      const step = theory.nextStep(th);
      const stepEl = step.type === 'read'
        ? h('button', { class: 'primary', onclick: () => openTheory(c.n, step.sec.id, 'learn') }, `Lees: ${step.sec.title}`)
        : step.type === 'practice'
          ? h('button', { class: 'primary', onclick: () => startSectionPractice(c.n, step.sec.id) }, `Oefen: ${step.sec.title} (${step.st.total} vragen)`)
          : h('button', { class: 'primary', onclick: () => startChapterExam(c.n) }, 'Alles beheerst – doe het hoofdstukexamen');
      return h('section', { class: 'card' },
        h('div', { class: 'row between' }, h('h2', { style: 'margin:0' }, `H${c.n} · ${c.title}`),
          h('span', { class: 'badge' }, `${pr.done}/${pr.total} paragrafen beheerst`)),
        h('div', { class: 'bar', style: 'margin:.6rem 0' }, h('i', { class: 'mast', style: `width:${pct(pr.done, pr.total)}%` })),
        h('div', { class: 'row' }, stepEl,
          (() => { const cs = cardStats(c.n); return cs.total > 0 && h('button', { onclick: () => cs.due ? startCards(c.n, false) : startCards(c.n, true) }, cs.due ? `Flashcards (${cs.due})` : 'Flashcards herhalen'); })(),
          formulaBtn(c.n),
          stelBtn(c.n),
          (th.drill && th.drill.length > 0) && h('button', { onclick: () => openFormulaGame(c.n) }, th.drill.some(it => it.f) ? '🎮 Formule-spel' : '🎮 Feitenspel'),
          step.type !== 'exam' && h('button', { class: 'ghost', onclick: () => startChapterExam(c.n) }, 'Hoofdstukexamen')),
        h('details', { class: 'secs', open: LEARN_OPEN.has(c.n), ontoggle: e => { e.target.open ? LEARN_OPEN.add(c.n) : LEARN_OPEN.delete(c.n); } }, h('summary', {}, 'Alle paragrafen'), sectionRows(th, 'learn')));
    }),
    without.filter(c => stelBtn(c.n)).map(c => h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', { style: 'margin:0' }, `H${c.n} · ${c.title}`), h('span', { class: 'badge' }, 'nog geen theorie')),
      h('div', { class: 'row', style: 'margin-top:.6rem' }, stelBtn(c.n), h('button', { class: 'ghost', onclick: () => startChapterExam(c.n) }, 'Hoofdstukexamen')))),
    without.length > 0 && h('p', { class: 'muted small' }, 'Nog geen theorie toegevoegd voor: ' + without.map(c => 'H' + c.n).join(', ') + '. Je kunt deze hoofdstukken wel gewoon oefenen. De theorie voeg je toe met tools/build_theory.py (zie README).'));
}

function viewTheory() {
  if (!T) return viewLearn();
  const th = theory.getTheory(T.chapter);
  if (!th) return viewLearn();
  const sec = th.bySec.get(T.secId) || th.sections[0];
  const key = theory.readKey(T.chapter, sec.id);
  const read = store.isRead(key);
  const st = theory.sectionStats(th, sec.id);
  const prev = th.sections[sec.i - 1], next = th.sections[sec.i + 1];
  const go = id => { T.secId = id; render(); window.scrollTo(0, 0); };
  const toggle = () => { store.setRead(key, !read); render(); };
  const bar = pos => h('div', { class: 'row between tbar' },
    h('div', { class: 'row' },
      prev && h('button', { class: 'ghost', onclick: () => go(prev.id) }, '← Vorige'),
      next && h('button', { class: 'ghost', onclick: () => go(next.id) }, 'Volgende →')),
    h('div', { class: 'row' },
      h('button', { class: read ? '' : 'primary', onclick: toggle }, read ? '✓ Gelezen (klik om te wissen)' : 'Markeer als gelezen'),
      st.total > 0 && h('button', { onclick: () => startSectionPractice(T.chapter, sec.id, T.back) }, `Oefen deze paragraaf (${st.total})`),
      pos === 'top' && formulaBtn(T.chapter)));
  return h('div', {},
    h('div', { class: 'row between', style: 'margin-bottom:.4rem' },
      h('button', { class: 'ghost small', onclick: () => setView(T.back === 'theory' ? 'learn' : T.back) }, '← Terug'),
      h('span', { class: 'qmeta' }, `H${T.chapter} · ${chapterTitle(T.chapter)}`)),
    h('h1', { style: 'margin-top:.2rem' }, sec.title),
    st.total > 0 && h('p', { class: 'muted small' }, `${STATUS[st.status][0]} ${st.mastered} van ${st.total} bijbehorende vragen beheerst`),
    bar('top'),
    h('div', { class: 'tpages' }, sec.pages.map(p => h('img', { class: 'tpage', src: `${th.dir}/${p}.webp`, alt: `Theorie: ${sec.title}`, loading: 'lazy' }))),
    bar('bottom'),
    h('p', { class: 'muted small' }, 'Bron: VRZA-cursus radiozendamateur (hoofdstuktekst).'));
}

// ---------------------------------------------------------------- opstarten
async function restoreSession() {
  const s = store.loadSession();
  if (!s || !Array.isArray(s.ids) || !s.ids.length) return;
  try {
    const cn = [...new Set(s.ids.map(quiz.chapterOf))];
    await quiz.loadChapters(cn);
    await ensureTheory(cn);
    if (s.ids.every(id => quiz.QMAP.has(id))) S = s; else store.clearSession();
  } catch { /* sessie blijft dan gewoon weg */ }
}

async function handleHashImport() {
  const m = location.hash.match(/^#sync=(.+)$/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  await importShare(m[1]);
}

// ---------------------------------------------------------------- prestaties
let achT = 0, achBusy = false;
const achQueue = [];
function achCtx() {
  return ach.buildCtx({ chapters, chapterOf: quiz.chapterOf, theoryOf: theory.getTheory, expected: chapters.length ? estimateNow().expected : 0 });
}
function scheduleAch() { clearTimeout(achT); achT = setTimeout(checkAch, 900); }
/** Controleert of er nieuwe prestaties zijn behaald. De eerste keer worden bestaande prestaties stilletjes vastgelegd. */
function checkAch() {
  if (!chapters.length) return;
  if (view === 'session' && S && S.mode === 'exam') return;   // niet storen tijdens een examen
  const list = ach.evaluate(achCtx());
  const ac = store.achievements();
  const fresh = list.filter(a => a.sat && ac[a.id] === undefined);
  if (ac._ === undefined) {   // eerste keer: alles wat je al hebt gedaan telt mee, zonder feestje
    store.grantAchievements(['_', ...fresh.map(a => a.id)], 0);
    return;
  }
  if (!fresh.length) return;
  store.grantAchievements(fresh.map(a => a.id));
  announce(fresh);
}
/** Geeft een prestatie door (bijv. een gebeurtenis die niet uit je voortgang valt af te leiden). */
function grantEvent(id) {
  if (store.achievements()[id] !== undefined) return;
  const a = ach.evaluate(achCtx()).find(x => x.id === id);
  store.grantAchievements([id]);
  if (a) announce([a]);
}
function announce(list) {
  if (list.length > 3) achQueue.push({ many: list.length });
  else list.forEach(a => achQueue.push(a));
  showNextAch();
}
function showNextAch() {
  if (achBusy || !achQueue.length) return;
  achBusy = true;
  const a = achQueue.shift();
  const el = h('div', { class: 'ach-banner', role: 'status', onclick: () => { el.remove(); setView('ach'); } },
    a.many
      ? [h('span', { class: 'ach-ic' }, '🏆'), h('div', {}, h('b', {}, `${a.many} nieuwe prestaties!`), h('div', { class: 'small' }, 'Tik om ze te bekijken'))]
      : [h('span', { class: 'ach-ic' }, a.icon), h('div', {}, h('div', { class: 'small' }, 'Prestatie behaald'), h('b', {}, a.name), h('div', { class: 'small' }, a.desc))]);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  confetti(a.many || (a.tier || 0) >= 2 ? 3200 : 2000);
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => { el.remove(); achBusy = false; showNextAch(); }, 400); }, 4200);
}

let achFilter = 'all';
function viewAch() {
  const list = ach.evaluate(achCtx());
  const done = list.filter(a => a.done).length, frac = done / list.length;
  const rank = ach.rankFor(frac), nextRank = ach.RANKS.find(r => r[0] > frac);
  const seg = (k, label) => h('button', { class: 'chip' + (achFilter === k ? ' on' : ''), onclick: () => { achFilter = k; render(); } }, label);
  const fmtAt = t => (t ? new Date(t).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) : 'eerder behaald');
  const card = a => h('div', { class: `ach-card tier${a.tier}` + (a.done ? ' done' : ' locked') },
    h('span', { class: 'ach-ic' }, a.done ? a.icon : '🔒'),
    h('div', { class: 'ach-t' }, h('b', {}, a.name), h('div', { class: 'small muted' }, a.desc),
      a.done ? h('div', { class: 'small ach-when' }, '✓ ' + fmtAt(a.at))
        : h('div', { class: 'ach-prog' }, h('div', { class: 'bar' }, h('i', { class: 'seen', style: `width:${Math.round(a.cur / a.target * 100)}%` })), h('span', { class: 'small muted' }, `${Math.floor(a.cur)} / ${a.target >= 99 && /hoofdstuk/.test(a.desc) ? 'alle' : a.target}`))));
  return h('div', {},
    h('h1', {}, 'Prestaties'),
    h('section', { class: 'card ach-head' },
      h('div', { class: 'row between' }, h('div', {}, h('div', { class: 'est-n' }, `🏆 ${done} / ${list.length}`), h('div', { class: 'muted' }, `Niveau: ${rank}`)),
        nextRank && h('div', { class: 'small muted', style: 'text-align:right' }, `Volgend niveau (${nextRank[1]}) bij ${Math.ceil(nextRank[0] * list.length)} prestaties`)),
      h('div', { class: 'bar', style: 'margin-top:.6rem' }, h('i', { class: 'mast', style: `width:${Math.round(frac * 100)}%` }))),
    h('div', { class: 'row', style: 'gap:.4rem;margin:.6rem 0;flex-wrap:wrap' }, seg('all', 'Alles'), seg('done', 'Behaald'), seg('todo', 'Nog te behalen')),
    ach.GROUPS.map(g => {
      const items = list.filter(a => a.group === g && (achFilter === 'all' || (achFilter === 'done' ? a.done : !a.done)));
      if (!items.length) return null;
      const dn = list.filter(a => a.group === g && a.done).length, tot = list.filter(a => a.group === g).length;
      return h('section', { class: 'card' }, h('h2', {}, `${g} `, h('span', { class: 'muted small' }, `${dn}/${tot}`)), h('div', { class: 'ach-grid' }, items.map(card)));
    }),
    h('p', { class: 'muted small' }, 'Prestaties worden berekend uit wat je al hebt gedaan, dus alles wat je eerder deed telt direct mee. Een behaalde prestatie blijft behaald.'));
}

// ---------------------------------------------------------------- leertimer
const NO_STUDY_VIEWS = ['stats', 'account', 'sync', 'privacy', 'recovery'];
const $study = document.getElementById('study');
function paintStudy() {
  if (!$study) return;
  const st = study.current();
  if (!st) { $study.textContent = '⏱'; $study.title = 'Leertimer starten'; $study.className = 'studychip idle'; return; }
  const left = study.remaining();
  $study.className = 'studychip' + (st.ended || left === 0 ? ' done' : study.isActiveNow() ? ' run' : ' pause');
  $study.textContent = `${st.ended || left === 0 ? '✓' : study.isActiveNow() ? '⏱' : '⏸'} ${study.fmt(left)}`;
  $study.title = study.isActiveNow() ? 'Leertimer loopt: tik voor opties' : 'Leertimer staat even stil (geen activiteit of niet in een leeronderdeel): tik voor opties';
}
function studyMoment() {   // mag de timer nu een scherm tonen zonder je te onderbreken?
  if (view === 'session' && S) {
    if (S.mode === 'exam') return false;
    const id = S.ids[S.idx];
    if (S.mode === 'practice' && id && !S.answers[id]) return false;
  }
  return !$dlg.open;
}
async function chooseStudy(first = false) {
  const p = store.getPrefs();
  return new Promise(resolve => {
    let ask = p.askStudy;
    const done = (min) => {
      store.setPrefs({ askStudy: ask, ...(min ? { studyMin: min } : {}) });
      if (min) { study.start(min, store.todayCount()); toast(`Timer gestart: ${min} minuten. Succes!`); }
      paintStudy(); $dlg.close(); resolve(min);
    };
    const num = h('input', { type: 'number', min: 5, max: 180, step: 5, value: p.studyMin, 'aria-label': 'Aantal minuten', style: 'width:5rem' });
    const box = h('input', { type: 'checkbox', checked: p.askStudy, onchange: e => { ask = e.target.checked; } });
    $dlg.replaceChildren(
      h('h2', {}, first ? 'Hoe lang wil je nu leren?' : 'Leertimer'),
      h('p', { class: 'muted small' }, 'Kort en geconcentreerd leren werkt beter dan een lange sessie: na zo’n 20 à 30 minuten zakt je aandacht merkbaar, en vaker kort leren onthoud je beter dan één keer lang. De timer telt alleen de tijd dat je echt bezig bent.'),
      h('div', { class: 'row', style: 'flex-wrap:wrap;gap:.5rem;margin:.6rem 0' },
        study.PRESETS.map(m => h('button', { class: m === 25 ? 'primary' : '', onclick: () => done(m) }, m === 25 ? `${m} min (aanbevolen)` : `${m} min`)),
        h('span', { class: 'row', style: 'gap:.3rem' }, num, 'min', h('button', { onclick: () => done(Math.max(5, Math.min(180, +num.value || 25))) }, 'Start'))),
      h('label', { class: 'check small' }, box, ' Bij het openen van de app vragen'),
      h('div', { class: 'actions' }, h('button', { onclick: () => done(0) }, first ? 'Zonder timer' : 'Sluiten')));
    $dlg.addEventListener('close', () => resolve(0), { once: true });
    $dlg.showModal();
  });
}
async function studyOptions() {
  const st = study.current();
  if (!st) return chooseStudy(false);
  const left = study.remaining();
  const n = store.todayCount() - (st.q0 || 0);
  const act = await new Promise(resolve => {
    $dlg.replaceChildren(
      h('h2', {}, 'Leertimer'),
      h('p', {}, left > 0 ? `Nog ${study.fmt(left)} van ${Math.round(st.goal / 60)} minuten.` : 'Je doel is bereikt.'),
      h('p', { class: 'muted small' }, `Actief geleerd: ${study.fmt(st.active)} · vragen beantwoord sinds de start: ${n}.`),
      h('div', { class: 'actions', style: 'flex-wrap:wrap' },
        h('button', { onclick: () => { resolve('more'); $dlg.close(); } }, '+ 10 min'),
        h('button', { onclick: () => { resolve('new'); $dlg.close(); } }, 'Nieuwe timer'),
        h('button', { class: 'danger', onclick: () => { resolve('stop'); $dlg.close(); } }, 'Stoppen'),
        h('button', { class: 'primary', onclick: () => { resolve(''); $dlg.close(); } }, 'Verder')));
    $dlg.addEventListener('close', () => resolve(''), { once: true });
    $dlg.showModal();
  });
  if (act === 'more') study.extend(10);
  else if (act === 'stop') study.stop();
  else if (act === 'new') { study.stop(); await chooseStudy(true); }
  paintStudy();
}
async function studyEnded() {
  if (!studyMoment()) { const st = study.current(); if (st) st.ended = false; return; }   // probeer het straks opnieuw
  const st = study.current(), n = store.todayCount() - (st.q0 || 0);
  const ask = confirmDlg({
    title: '🎉 Tijd is om!',
    body: h('div', {}, h('p', {}, `Je hebt ${st.active < 60 ? 'minder dan een minuut' : Math.round(st.active / 60) + ' minuten'} actief geleerd${n > 0 ? ` en ${n} ${n === 1 ? 'vraag' : 'vragen'} beantwoord` : ''}. Goed gedaan.`),
      h('p', { class: 'muted small' }, 'Neem nu 5 tot 10 minuten pauze: even bewegen en weg van het scherm. Pauzes helpen je om het geleerde vast te zetten.')),
    ok: 'Nog 10 minuten', cancel: 'Klaar voor nu' });
  confetti();   // het venster is al open, dus de confetti komt erboven
  const more = await ask;
  grantEvent('timer1');
  if (more) study.extend(10);
  else {
    study.stop();
    if (view === 'session' && S && S.mode === 'practice') pausePractice();
  }
  paintStudy();
}
function initStudy() {
  study.init({
    inLearning: () => !NO_STUDY_VIEWS.includes(view),
    canInterrupt: studyMoment,
    onEnd: studyEnded,
    onTick: paintStudy,
  });
  if ($study) $study.addEventListener('click', studyOptions);
  paintStudy();
  if (!study.current() && store.getPrefs().askStudy && !(S && S.mode === 'exam')) setTimeout(() => { if (!$dlg.open) chooseStudy(true); }, 400);
}

async function init() {
  applyPrefs();
  $app.replaceChildren(h('p', { class: 'muted' }, 'Laden…'));
  try {
    chapters = await quiz.loadIndex();
    store.onChange(() => { clearTimeout(snapT); snapT = setTimeout(snapTrend, 2000); scheduleAch(); });
  } catch (e) {
    $app.replaceChildren(h('div', { class: 'card' }, h('h2', {}, 'Vragen niet gevonden'),
      h('p', {}, 'Het bestand data/index.json kon niet worden geladen. Draai je de app via een webserver (of GitHub Pages) en niet via file://?'),
      h('p', { class: 'muted small' }, String(e.message))));
    return;
  }
  await ensureTheory(chapters.filter(c => c.theory).map(c => c.n));
  await restoreSession();
  const hp = new URLSearchParams(location.hash.slice(1));
  if (hp.get('type') === 'recovery' && hp.get('access_token')) {
    recoveryToken = hp.get('access_token');
    history.replaceState(null, '', location.pathname + location.search);
    view = 'recovery';
  }
  const dot = document.getElementById('syncdot');
  const paintDot = s => {
    if (!dot) return;
    if (!sync.isActive()) { dot.hidden = true; return; }
    const m = { pending: ['⏳', 'Wijzigingen worden opgeslagen…'], busy: ['⏳', 'Synchroniseren…'], ok: ['✓', 'Alles is opgeslagen en gesynchroniseerd'], error: ['⚠', 'Synchroniseren mislukt, je voortgang staat wel op dit apparaat: ' + (s.message || '')] }[s.state];
    if (!m) return;
    dot.hidden = false; dot.textContent = m[0]; dot.title = m[1]; dot.setAttribute('aria-label', m[1]); dot.dataset.s = s.state;
  };
  if (sync.isActive()) paintDot({ state: 'ok' });
  sync.onSyncStatus(s => {
    paintStatus(s);
    paintDot(s);
    if (s.state === 'ok' && s.changed && (view === 'stats' || view === 'setup')) render();
    if (s.state === 'error' && view === 'account' && account.enabled() && !account.loggedIn()) render();
  });
  sync.startAutoSync();
  render();
  handleHashImport();
  initStudy();
}

init();
