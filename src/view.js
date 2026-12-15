// The summary page outside the shop. It downloads the published file, opens it with the viewing password
// (in this browser: the password and the opened figures go nowhere), and shows it with the same code as in the shop.
import { deriveKey, decryptEnvelope, isEnvelope } from './crypto.js';
import { dataUrls, repoFromPage } from './publish.js';
import { snapshotProvider, SNAPSHOT_VERSION } from './snapshot.js';
import { start } from './dashboard.js';

const REMEMBER = 'sp:view:key'; // { salt, iter, key }: only when the owner ticks "จำรหัสไว้ในเครื่องนี้"
const $ = (id) => document.getElementById(id);
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);

let envelope = null;
let key = null;
let current = null;
let fetchedAt = 0;

function problem(kind, message) {
  return Object.assign(new Error(message), { kind });
}

async function fetchEnvelope() {
  // On the developer's own machine the file can come from elsewhere: ?data=<address> or ?data=ls:<localStorage key>.
  const dev = LOCAL ? new URLSearchParams(location.search).get('data') : null;
  if (dev && dev.startsWith('ls:')) {
    const env = JSON.parse(localStorage.getItem(dev.slice(3)) || 'null');
    if (!isEnvelope(env)) throw problem('none', 'ยังไม่มีข้อมูล');
    return env;
  }
  const repo = repoFromPage(location.href);
  const urls = dev ? [dev] : repo ? dataUrls(repo.owner, repo.repo) : [];
  let last = problem('none', 'ไม่รู้ว่าต้องอ่านข้อมูลจากที่ไหน');
  for (const url of urls) {
    try {
      const headers = url.includes('api.github.com') ? { Accept: 'application/vnd.github.raw+json' } : {};
      const res = await fetch(url, { cache: 'no-store', headers });
      if (res.status === 404) {
        last = problem('none', 'ร้านยังไม่ได้ส่งข้อมูลขึ้นมา');
        continue;
      }
      if (!res.ok) throw problem('network', `โหลดข้อมูลไม่ได้ (รหัส ${res.status})`);
      const env = await res.json();
      if (!isEnvelope(env)) throw problem('bad-file', 'ไฟล์ข้อมูลไม่ถูกต้อง');
      fetchedAt = Date.now();
      return env;
    } catch (err) {
      last = err.kind ? err : problem('network', 'โหลดข้อมูลไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองใหม่');
    }
  }
  throw last;
}

function remembered() {
  try { return JSON.parse(localStorage.getItem(REMEMBER) || 'null'); } catch { return null; }
}

function forgetKey() {
  try { localStorage.removeItem(REMEMBER); } catch { /* private mode */ }
}

function checked(snapshot) {
  if (!snapshot || snapshot.v !== SNAPSHOT_VERSION) throw problem('version', 'หน้านี้เก่ากว่าข้อมูลที่ร้านส่งมา ปิดแล้วเปิดหน้านี้ใหม่');
  return snapshot;
}

function lockScreen({ message = 'ใส่รหัสสำหรับเปิดดู', error = '', ready = true } = {}) {
  $('lock').hidden = false;
  $('mount').hidden = true;
  $('lockMsg').textContent = message;
  $('lockErr').textContent = error;
  $('pw').disabled = !ready;
  $('open').disabled = !ready;
  $('retry').hidden = ready;
  if (ready) $('pw').focus();
}

// Asked by the page for fresh data ("ดึงข้อมูลใหม่", or coming back to the tab).
async function reload() {
  let next;
  try {
    next = await fetchEnvelope();
  } catch {
    return current; // offline for a moment: keep showing what we have, the page says how old it is
  }
  try {
    current = checked(await decryptEnvelope(next, key));
    envelope = next;
  } catch (err) {
    if (err.kind !== 'wrong-key') throw err;
    // The viewing password was changed at the shop: this key no longer opens the file.
    forgetKey();
    location.reload();
    await new Promise(() => {});
  }
  return current;
}

async function show(snapshot) {
  current = checked(snapshot);
  const doc = new DOMParser().parseFromString(await (await fetch('dashboard.html', { cache: 'no-cache' })).text(), 'text/html');
  doc.querySelectorAll('script').forEach((s) => s.remove());
  document.title = doc.title;
  $('mount').replaceChildren(...doc.body.children);
  const lock = document.createElement('button');
  lock.type = 'button';
  lock.className = 'btn';
  lock.textContent = 'ล็อก';
  lock.title = 'ลืมรหัสในเครื่องนี้แล้วกลับไปหน้าใส่รหัส';
  lock.addEventListener('click', () => { forgetKey(); location.reload(); });
  $('mount').querySelector('header.top')?.append(lock);
  $('lock').hidden = true;
  $('mount').hidden = false;
  await start(snapshotProvider(current, { reload }));

  // Figures change through the day: look again when the owner comes back to the page.
  const freshen = () => {
    if (document.visibilityState === 'visible' && Date.now() - fetchedAt > 5 * 60 * 1000) $('refresh')?.click();
  };
  document.addEventListener('visibilitychange', freshen);
  setInterval(freshen, 5 * 60 * 1000);
}

async function boot() {
  try {
    envelope = await fetchEnvelope();
  } catch (err) {
    lockScreen({ message: err.message, ready: false });
    return;
  }
  const saved = remembered();
  if (saved && saved.salt === envelope.salt && saved.iter === envelope.iter) {
    try {
      key = saved.key;
      await show(await decryptEnvelope(envelope, key));
      return;
    } catch (err) {
      if (err.kind !== 'wrong-key') {
        lockScreen({ message: err.message, ready: false });
        return;
      }
      forgetKey();
    }
  }
  lockScreen();
}

$('unlock').addEventListener('submit', async (e) => {
  e.preventDefault();
  const password = $('pw').value;
  if (!password || !envelope) return;
  $('open').disabled = true;
  $('lockErr').textContent = '';
  $('lockMsg').textContent = 'กำลังเปิด…';
  try {
    key = await deriveKey(password, envelope.salt, envelope.iter);
    const snapshot = await decryptEnvelope(envelope, key);
    if ($('remember').checked) {
      try { localStorage.setItem(REMEMBER, JSON.stringify({ salt: envelope.salt, iter: envelope.iter, key })); } catch { /* private mode */ }
    }
    $('pw').value = '';
    await show(snapshot);
  } catch (err) {
    key = null;
    lockScreen({ error: err.kind === 'wrong-key' ? 'รหัสไม่ถูกต้อง' : err.message });
    $('pw').select();
  }
});
$('retry').addEventListener('click', () => location.reload());

boot();
