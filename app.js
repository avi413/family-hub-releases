// Family Hub on a computer (Windows, Mac, Linux): a page installed as an app from Edge or Chrome.
// Paired like the TV: it shows a 6-digit code, a parent types it in the phone app (Settings → family screen),
// and the computer becomes a read-only member of the family that may still write in the chat (send, take a task,
// mark it done). It shows one person's day, tasks and chat, and pops up Windows notifications.
// Nothing personal is stored in the code: the family and the person are chosen on the computer itself.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  getFirestore, doc, collection, setDoc, getDoc, deleteDoc, updateDoc, onSnapshot, query, orderBy, limit, getDocs
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

// The same public project settings as the phone app (google-services.json). Access is decided by the security rules.
const app = initializeApp({
  apiKey: 'AIzaSyCoTyCfm6aUB4ja4DZJS1B3HFoxQUX5wbc',
  authDomain: 'family-hub-9c084.firebaseapp.com',
  projectId: 'family-hub-9c084',
});
const auth = getAuth(app);
const db = getFirestore(app);

const EVERYONE = 'כל המשפחה';
const ALONE = 'alone';
const NONE = 'none';
const STOP_PREFIX = '⏹ סיום מצב חירום ל';
const ZONE = 'Asia/Jerusalem';
const REMIND_MIN = 15;

const $app = document.getElementById('app');
const store = {
  get family() { return localStorage.getItem('fh_family') || ''; },
  set family(v) { v ? localStorage.setItem('fh_family', v) : localStorage.removeItem('fh_family'); },
  get me() { return localStorage.getItem('fh_me') || ''; },
  set me(v) { v ? localStorage.setItem('fh_me', v) : localStorage.removeItem('fh_me'); },
};

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const whoList = (w) => String(w || '').split(/\s*,\s*/).filter(Boolean);
const includes = (w, me) => same(w, EVERYONE) || whoList(w).some((n) => same(n, me));
const hm = (min) => String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
const range = (a, b) => b > a ? `${hm(a)}-${hm(b)}` : hm(a);
function israel(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
const clock = (ms) => new Intl.DateTimeFormat('he-IL', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const dayName = (ms) => new Intl.DateTimeFormat('he-IL', { timeZone: ZONE, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ms));
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.h); toast.h = setTimeout(() => { t.hidden = true; }, 3500);
}
const fam = () => doc(db, 'families', store.family);

// ---------- start ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.open === 'chat') focusChat(); });
}

let started = false;
onAuthStateChanged(auth, (u) => {
  if (!u) { signInAnonymously(auth).catch((e) => fatal('אין התחברות לשרת: ' + e.message)); return; }
  if (started) return;
  started = true;
  route();
});

function route() {
  stopLive();
  if (!store.family) pairScreen();
  else if (!store.me) pickPerson();
  else mainScreen();
}

function fatal(text) {
  $app.innerHTML = `<div class="center"><h2>משהו לא הסתדר</h2><div class="muted">${esc(text)}</div>
    <button id="retry">לנסות שוב</button></div>`;
  document.getElementById('retry').onclick = () => location.reload();
}

// ---------- pairing (like the TV) ----------
let pairUnsub = null;
async function pairScreen() {
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
  const ref = doc(db, 'families', '_pairing', 'codes', code);
  $app.innerHTML = `<div class="center">
    <h1>חיבור המחשב למשפחה</h1>
    <div class="code">${code.slice(0, 3)} ${code.slice(3)}</div>
    <div class="steps">
      1. בטלפון של מנהל המשפחה פותחים את האפליקציה.<br>
      2. הגדרות ← 🛠 ניהול המשפחה ← מסך משפחתי (טלוויזיה).<br>
      3. מקלידים את הקוד שלמעלה.
    </div>
    <div class="muted" id="pairState">מחכה לחיבור…</div>
    <button class="ghost" id="newCode">קוד חדש</button></div>`;
  document.getElementById('newCode').onclick = () => { cleanupPair(ref); pairScreen(); };
  try {
    await setDoc(ref, { uid: auth.currentUser.uid, createdAt: Date.now() });
  } catch (e) {
    document.getElementById('pairState').textContent = 'לא הצלחתי ליצור קוד: ' + e.message;
    return;
  }
  pairUnsub?.();
  pairUnsub = onSnapshot(ref, (s) => {
    const f = s.data()?.family;
    if (!f) return;
    pairUnsub?.(); pairUnsub = null;
    store.family = String(f).trim().toUpperCase();
    deleteDoc(ref).catch(() => {});
    toast('✓ המחשב מחובר למשפחה');
    route();
  }, () => {});
}
function cleanupPair(ref) { pairUnsub?.(); pairUnsub = null; deleteDoc(ref).catch(() => {}); }

// ---------- whose computer ----------
async function pickPerson() {
  $app.innerHTML = `<div class="center"><h1>של מי המחשב?</h1><div class="muted">ההתראות והלו״ז יהיו שלו/ה</div>
    <div class="people" id="people"><span class="muted">טוען…</span></div></div>`;
  try {
    const snap = await getDocs(collection(fam(), 'members'));
    const names = snap.docs.map((d) => d.data()).filter((m) => !m.deleted && m.name)
      .sort((a, b) => (a.role === b.role ? 0 : a.role === 'parent' ? -1 : 1)).map((m) => m.name);
    const box = document.getElementById('people');
    if (!names.length) { box.innerHTML = '<span class="muted">אין עדיין בני משפחה באפליקציה</span>'; return; }
    box.innerHTML = names.map((n) => `<button data-n="${esc(n)}">${esc(n)}</button>`).join('');
    box.querySelectorAll('button').forEach((b) => { b.onclick = () => { store.me = b.dataset.n; route(); }; });
  } catch (e) {
    notMember(e);
  }
}

function notMember(e) {
  if (e?.code === 'permission-denied') {
    $app.innerHTML = `<div class="center"><h2>המחשב לא מחובר יותר למשפחה</h2>
      <div class="muted">אפשר לחבר אותו מחדש עם קוד.</div><button id="again">חיבור מחדש</button></div>`;
    document.getElementById('again').onclick = () => { store.family = ''; store.me = ''; route(); };
  } else fatal(e?.message || String(e));
}

// ---------- main screen ----------
const live = [];
let state = null;
function stopLive() { while (live.length) live.pop()(); clearInterval(stopLive.t); }

function mainScreen() {
  state = { week: null, chat: [], seen: new Set(), first: true, startAt: Date.now(), pushUrl: '', unread: 0, ringing: null };
  $app.innerHTML = `
    <div id="banner"></div>
    <header>
      <div class="clock" id="clock"></div><div class="date" id="date"></div>
      <div class="grow"></div>
      <div class="who">💻 ${esc(store.me)}</div>
      <button class="ghost small" id="menuBtn">⚙️</button>
    </header>
    <main>
      <section><h2>היום שלי</h2><div class="scroll" id="day"></div></section>
      <section><h2>משימות</h2><div class="scroll" id="tasks"></div></section>
      <section><h2>צ'אט המשפחה</h2>
        <div class="scroll" id="chatBox"><div class="msgs" id="msgs"></div></div>
        <div class="quick" id="quick"></div>
        <form class="send" id="sendForm"><input id="text" maxlength="1000" placeholder="הודעה למשפחה…" autocomplete="off"><button>שליחה</button></form>
      </section>
    </main>
    <div id="panelHost"></div><div id="ringHost"></div>`;

  for (const q of ['אני בדרך', 'הגעתי', 'בסדר 👍', 'מי אוסף?']) {
    const b = document.createElement('button'); b.className = 'small ghost'; b.textContent = q;
    b.onclick = () => send(q); document.getElementById('quick').append(b);
  }
  document.getElementById('sendForm').onsubmit = (e) => {
    e.preventDefault();
    const i = document.getElementById('text'); const t = i.value.trim();
    if (t) { send(t); i.value = ''; }
  };
  document.getElementById('menuBtn').onclick = toggleMenu;
  window.onfocus = () => { state.unread = 0; badge(); };

  tick(); stopLive.t = setInterval(tick, 20_000);
  notifyBanner();

  live.push(onSnapshot(doc(fam(), 'config', 'week'), (s) => { state.week = s.data() || null; renderDay(); }, notMember));
  live.push(onSnapshot(query(collection(fam(), 'chat'), orderBy('at', 'desc'), limit(200)), onChat, notMember));
  getDoc(doc(fam(), 'config', 'push')).then((s) => { state.pushUrl = s.data()?.url || ''; }).catch(() => {});
}

function tick() {
  const now = new Date();
  const c = document.getElementById('clock'); if (!c) return;
  c.textContent = clock(now.getTime());
  document.getElementById('date').textContent = dayName(now.getTime());
  renderDay();
  remind();
}

// ----- the day: from config/week, which the parents' phones publish -----
function today(offset = 0) {
  const days = state.week?.days || [];
  const d = new Date(Date.now() + offset * 86_400_000);
  return days.find((x) => x.date === israel(d).date) || null;
}
function mySlots(day) {
  return (day?.people || []).filter((p) => same(p.name, store.me)).flatMap((p) => p.slots || []);
}
function myRides(day) {
  return (day?.rides || []).filter((r) => includes(r.who, store.me) || same(r.driver, store.me));
}
function rideText(r) {
  const mine = same(r.driver, store.me);
  const verb = r.pickup ? 'איסוף' : 'הסעה';
  const by = r.driver === ALONE ? 'לבד' : r.driver === NONE ? '' : r.driver ? (mine ? 'אני נוהג/ת' : 'עם ' + r.driver) : 'אין עדיין מי שלוקח';
  return { line: `${verb} · ${r.title}${r.place ? ' · ' + r.place : ''}`, by, warn: !r.driver };
}

function renderDay() {
  const box = document.getElementById('day'); if (!box || !state) return;
  if (!state.week) { box.innerHTML = '<div class="muted">הלו״ז עוד לא הגיע. הוא מתעדכן מהטלפון של ההורים.</div>'; return; }
  const now = israel().min;
  const t = today();
  let html = '';
  const hol = t?.holidays || [];
  if (hol.length) html += `<div class="row">🎉 ${esc(hol.join(' · '))}</div>`;
  // Day items without hours (a test, a party) that concern me or everyone.
  for (const e of (t?.events || []).filter((x) => includes(x.who, store.me) || !x.who)) {
    const named = whoList(e.who).some((n) => e.title.includes(n)) || same(e.who, EVERYONE) || !e.who;
    html += `<div class="row">📅 <b>${esc(named ? e.title : e.who + ': ' + e.title)}</b></div>`;
  }
  const items = [
    ...mySlots(t).map((s) => ({ at: s.start, end: s.end, kind: 'slot', s })),
    ...myRides(t).map((r) => ({ at: r.time, end: r.time, kind: 'ride', r })),
  ].sort((a, b) => a.at - b.at);
  if (!items.length) html += '<div class="muted">אין היום כלום בלו״ז שלי 🙂</div>';
  for (const it of items) {
    const past = it.end < now && !(it.kind === 'slot' && it.at <= now && now < it.end);
    const going = it.kind === 'slot' && it.at <= now && now < it.end;
    if (it.kind === 'slot') {
      const s = it.s;
      html += `<div class="row ${going ? 'now' : past ? 'past' : ''}"><span class="t">${range(s.start, s.end)}</span>
        ${going ? '<span class="tag now">עכשיו</span>' : ''} ${esc(s.title)}
        ${s.place ? `<div class="sub">📍 ${esc(s.place)}</div>` : ''}</div>`;
    } else {
      const x = rideText(it.r);
      html += `<div class="row ${it.at < now ? 'past' : ''}"><span class="t">${hm(it.r.time)}</span> 🚗 ${esc(x.line)}
        ${x.by ? `<div class="sub">${x.warn ? '<span class="tag warn">' + esc(x.by) + '</span>' : esc(x.by)}</div>` : ''}</div>`;
    }
  }
  const tm = today(1);
  const next = [...mySlots(tm)].sort((a, b) => a.start - b.start);
  if (next.length) {
    html += `<div class="sep">מחר</div>`;
    html += next.slice(0, 4).map((s) => `<div class="row"><span class="t">${range(s.start, s.end)}</span> ${esc(s.title)}</div>`).join('');
  }
  const others = (t?.people || []).filter((p) => !same(p.name, store.me));
  if (others.length) {
    html += `<div class="sep">המשפחה עכשיו</div>`;
    for (const p of others) {
      const s = (p.slots || []).find((x) => x.start <= now && now < x.end);
      const n = (p.slots || []).filter((x) => x.start > now).sort((a, b) => a.start - b.start)[0];
      const what = s ? `${esc(s.title)} · עד ${hm(s.end)}` : n ? `<span class="muted">אחר כך: ${hm(n.start)} ${esc(n.title)}</span>` : '<span class="muted">—</span>';
      html += `<div class="row"><b>${esc(p.name)}</b> · ${what}</div>`;
    }
  }
  box.innerHTML = html;
}

// A reminder a quarter of an hour before my own activities (not school lessons) and before I am driven somewhere.
function remind() {
  const t = today(); if (!t) return;
  const now = israel().min;
  const list = [
    ...mySlots(t).filter((s) => !s.school).map((s) => ({ at: s.start, text: `${hm(s.start)} ${s.title}${s.place ? ' · ' + s.place : ''}` })),
    ...myRides(t).filter((r) => same(r.driver, store.me) || !r.pickup).map((r) => ({
      at: r.time, text: `${hm(r.time)} ${r.pickup ? 'איסוף' : 'יוצאים'} · ${r.title}` })),
  ];
  for (const x of list) {
    const key = `fh_rem_${t.date}_${x.at}_${x.text}`;
    if (now >= x.at - REMIND_MIN && now < x.at && !localStorage.getItem(key)) {
      localStorage.setItem(key, '1');
      notify('⏰ עוד מעט', x.text, { tag: key });
    }
  }
}

// ----- chat and tasks -----
const hidden = (m) => m.sos?.kind === 'loc' || m.sos?.kind === 'ask' || m.text === '📍 איפה כולם?' || String(m.text || '').startsWith(STOP_PREFIX);
// Mine = written as this person, from this computer or from their phone (no pop-up for what I wrote myself).
const isMine = (m) => same(m.from, store.me);
const forMe = (m) => !(m.to || []).length || (m.to || []).some((n) => same(n, store.me));

function onChat(snap) {
  state.chat = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((m) => !hidden(m));
  if (state.first) {
    state.first = false;
    state.chat.forEach((m) => state.seen.add(m.id));
  } else {
    for (const ch of snap.docChanges()) {
      if (ch.type !== 'added' || state.seen.has(ch.doc.id)) continue;
      state.seen.add(ch.doc.id);
      const m = { id: ch.doc.id, ...ch.doc.data() };
      if (hidden(m) || isMine(m) || (m.at || 0) < state.startAt - 60_000) continue;
      arrived(m);
    }
  }
  renderTasks(); renderChat();
}

function arrived(m) {
  const kind = m.kind || 'msg';
  if (kind === 'call') { if (forMe(m)) ring(m); return; }
  if (kind === 'task' && !forMe(m)) return;
  if (kind === 'system') return;
  const title = kind === 'task' ? `📌 משימה מ${m.from}` : m.sos ? `🆘 ${m.from}` : m.from || 'הודעה';
  notify(title, m.text || '', { tag: m.id, urgent: kind === 'task' || !!m.sos, open: 'chat' });
  if (!document.hasFocus()) { state.unread++; badge(); }
}

function renderTasks() {
  const box = document.getElementById('tasks'); if (!box) return;
  const since = Date.now() - 14 * 86_400_000;
  const open = state.chat.filter((m) => m.kind === 'task' && !m.doneBy && (m.at || 0) > since && forMe(m))
    .sort((a, b) => (a.dueAt || 9e15) - (b.dueAt || 9e15));
  const done = state.chat.filter((m) => m.kind === 'task' && m.doneBy && (m.at || 0) > Date.now() - 86_400_000 && forMe(m));
  let html = open.length ? '' : '<div class="muted">אין משימות פתוחות 🎉</div>';
  for (const m of open) {
    const late = m.dueAt && m.dueAt < Date.now();
    html += `<div class="row"><div>${esc(m.text)}</div>
      <div class="sub">מ${esc(m.from)}${(m.to || []).length ? ' · ל' + esc(m.to.join(', ')) : ' · לכולם'}
      ${m.dueAt ? ` · <span class="${late ? 'tag warn' : ''}">עד ${clock(m.dueAt)}${new Date(m.dueAt).toDateString() !== new Date().toDateString() ? ' ' + dayName(m.dueAt) : ''}</span>` : ''}
      ${m.claimedBy ? ' · ✋ ' + esc(m.claimedBy) : ''}</div>
      <div class="actions">
        ${m.claimedBy ? '' : `<button class="small" data-claim="${m.id}">✋ אני לוקח/ת</button>`}
        <button class="small ok" data-done="${m.id}">✓ בוצע</button></div></div>`;
  }
  if (done.length) html += `<div class="sep">בוצעו היום</div>` + done.map((m) => `<div class="row past">✓ ${esc(m.text)} · ${esc(m.doneBy)}</div>`).join('');
  box.innerHTML = html;
  box.querySelectorAll('[data-claim]').forEach((b) => { b.onclick = () => setField(b.dataset.claim, 'claimedBy'); });
  box.querySelectorAll('[data-done]').forEach((b) => { b.onclick = () => setField(b.dataset.done, 'doneBy'); });
}

async function setField(id, field) {
  try { await updateDoc(doc(fam(), 'chat', id), { [field]: store.me }); toast(field === 'doneBy' ? '✓ סומן כבוצע' : '✓ לקחת את המשימה'); }
  catch (e) { toast('לא נשמר: ' + e.message); }
}

function renderChat() {
  const box = document.getElementById('msgs'); if (!box) return;
  const wrap = document.getElementById('chatBox');
  const atBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 60;
  const list = state.chat.slice(0, 80).reverse();
  box.innerHTML = list.map((m) => {
    const kind = m.kind || 'msg';
    if (kind === 'system') return `<div class="msg sys">${esc(m.text)}</div>`;
    const mine = isMine(m);
    const extra = kind === 'task' ? '📌 ' : kind === 'call' ? '📞 ' : '';
    const voice = m.voiceId ? `<div><button class="small ghost" data-voice="${esc(m.voiceId)}">▶ להשמיע</button></div>` : '';
    return `<div class="msg ${mine ? 'mine' : ''} ${kind}">${mine ? '' : `<div class="from">${esc(m.from)}</div>`}
      <div>${extra}${esc(m.text)}${m.editedAt ? ' <span class="muted">(נערך)</span>' : ''}</div>${voice}
      <div class="at">${clock(m.at || 0)}</div></div>`;
  }).join('');
  box.querySelectorAll('[data-voice]').forEach((b) => { b.onclick = () => play(b.dataset.voice); });
  if (atBottom || !renderChat.once) { wrap.scrollTop = wrap.scrollHeight; renderChat.once = true; }
}
function focusChat() { const i = document.getElementById('text'); i?.focus(); const w = document.getElementById('chatBox'); if (w) w.scrollTop = w.scrollHeight; }

async function send(text, extra = {}) {
  const ref = doc(collection(fam(), 'chat'));
  try {
    await setDoc(ref, {
      text: text.slice(0, 1000), from: store.me, at: Date.now(), kind: 'msg', to: [], acks: {}, claimedBy: '', doneBy: '',
      dueAt: 0, fromUid: auth.currentUser.uid, ...extra,
    });
  } catch (e) { toast('לא נשלח: ' + e.message); return; }
  deliver(ref.id);
}

// The family's push script delivers the message to the phones at once (as the phone app does after writing).
async function deliver(id) {
  if (!state.pushUrl) return;
  try {
    const idToken = await auth.currentUser.getIdToken();
    await fetch(state.pushUrl, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ idToken, fam: store.family, id }) });
  } catch { /* the phones still get it within minutes */ }
}

// ----- voice clips (calls and voice messages) -----
let player = null;
async function play(voiceId) {
  try {
    player?.pause();
    const s = await getDoc(doc(fam(), 'voice', voiceId));
    const d = s.data(); if (!d?.data) { toast('ההקלטה לא נמצאה'); return; }
    const bytes = Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0));
    player = new Audio(URL.createObjectURL(new Blob([bytes], { type: d.mime || 'audio/mp4' })));
    await player.play();
  } catch (e) { toast('לא הצלחתי להשמיע: ' + e.message); }
}

// ----- a family call ("come here"): rings until answered -----
function ring(m) {
  stopRing();
  const host = document.getElementById('ringHost');
  host.innerHTML = `<div id="ring"><div class="box"><h1>📞 ${esc(m.from)} קורא/ת לך</h1><div>${esc(m.text || '')}</div>
    <div class="actions">${m.voiceId ? '<button id="rPlay">▶ להשמיע</button>' : ''}
    <button class="ok" id="rCome">אני בא/ה</button><button id="r5">עוד 5 דקות</button><button class="ghost" id="rClose">סגירה</button></div></div></div>`;
  const reply = (t) => { stopRing(); send(t); };
  document.getElementById('rCome').onclick = () => reply('אני בא/ה');
  document.getElementById('r5').onclick = () => reply('עוד 5 דקות');
  document.getElementById('rClose').onclick = stopRing;
  if (m.voiceId) document.getElementById('rPlay').onclick = () => play(m.voiceId);
  notify(`📞 ${m.from} קורא/ת לך`, m.text || '', { tag: m.id, urgent: true });
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const beep = () => {
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = 880; g.gain.setValueAtTime(0.25, ctx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.6);
  };
  beep();
  const timer = setInterval(beep, 1500);
  const stop = setTimeout(stopRing, 90_000);
  state.ringing = () => { clearInterval(timer); clearTimeout(stop); ctx.close().catch(() => {}); };
  if (m.voiceId && m.fromRole === 'parent') setTimeout(() => play(m.voiceId), 1200);
}
function stopRing() { state?.ringing?.(); if (state) state.ringing = null; const h = document.getElementById('ringHost'); if (h) h.innerHTML = ''; }

// ----- notifications -----
async function notify(title, body, { tag, urgent = false, open = null } = {}) {
  if (!('Notification' in window) || Notification.permission !== 'granted') { toast(`${title}: ${body}`); return; }
  const opts = { body, tag, icon: 'icon-192.png', badge: 'icon-192.png', requireInteraction: urgent, data: open, lang: 'he', dir: 'rtl' };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.showNotification(title, opts); return; }
  } catch { /* fall back below */ }
  const n = new Notification(title, opts);
  n.onclick = () => { window.focus(); if (open === 'chat') focusChat(); n.close(); };
}
function badge() {
  try { state.unread ? navigator.setAppBadge?.(state.unread) : navigator.clearAppBadge?.(); } catch { }
  document.title = state.unread ? `(${state.unread}) משפחה` : 'משפחה';
}
function notifyBanner() {
  const b = document.getElementById('banner'); if (!b) return;
  if (!('Notification' in window) || Notification.permission === 'granted') { b.innerHTML = ''; return; }
  b.innerHTML = `<div class="banner">🔔 כדי שההודעות יקפצו גם כשהחלון סגור או מוקטן:
    <button class="small" id="allow">לאפשר התראות</button></div>`;
  document.getElementById('allow').onclick = async () => {
    const p = await Notification.requestPermission();
    if (p === 'denied') toast('ההתראות חסומות. לוחצים על המנעול ליד הכתובת ← התראות ← לאפשר');
    notifyBanner();
  };
}

// ----- menu -----
function toggleMenu() {
  const host = document.getElementById('panelHost');
  if (host.innerHTML) { host.innerHTML = ''; return; }
  const installed = matchMedia('(display-mode: standalone)').matches;
  host.innerHTML = `<div class="panel">
    <b>💻 המחשב של ${esc(store.me)}</b>
    <button id="mTest">בדיקת התראה</button>
    <button class="ghost" id="mWho">להחליף אדם</button>
    <button class="ghost" id="mUnpair">לנתק את המחשב מהמשפחה</button>
    <div class="sep">צבעים</div>
    <div class="themes" id="themes">${[['dark', 'כהה'], ['green', 'כהה ירוק'], ['light', 'בהיר'], ['auto', 'לפי Windows']]
      .map(([k, n]) => `<button class="ghost small" data-theme="${k}" aria-pressed="${(localStorage.getItem('fh_theme') || 'dark') === k}">${n}</button>`).join('')}</div>
    <div class="sep">כדי שיעבוד כל היום</div>
    <div class="muted" style="font-size:14px">
    ${installed ? '✓ מותקן כאפליקציה.' : '1. ב-Edge: ⋯ ← אפליקציות ← התקנת האתר כאפליקציה.<br>'}
    2. ב-Edge פותחים edge://apps, קליק ימני על "משפחה" ← "Start app when you sign in" (הפעלה עם הכניסה ל-Windows).<br>
    3. אפשר להקטין את החלון. לא לסגור אותו.<br>
    4. ב-Windows: הגדרות ← מערכת ← התראות: ש-Edge מורשה להציג התראות.
    </div></div>`;
  document.querySelectorAll('#themes [data-theme]').forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.theme;
      localStorage.setItem('fh_theme', k); document.documentElement.dataset.theme = k;
      document.querySelectorAll('#themes [data-theme]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    };
  });
  document.getElementById('mTest').onclick = () => notify('🔔 בדיקה', 'ככה ייראו ההודעות מהמשפחה', { tag: 'test' });
  document.getElementById('mWho').onclick = () => { store.me = ''; route(); };
  document.getElementById('mUnpair').onclick = () => {
    if (!confirm('לנתק את המחשב? כדי לחבר שוב צריך קוד חדש מהטלפון של מנהל המשפחה.')) return;
    store.family = ''; store.me = ''; route();
  };
}
