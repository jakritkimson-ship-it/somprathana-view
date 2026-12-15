// Locks the published summary with the owner's viewing password.
// Key: PBKDF2-HMAC-SHA256 over the password. Lock: AES-256-GCM. Both from the browser's own WebCrypto.
// The published file carries only { v, kdf, iter, salt, iv, data }: nothing in it is readable without the password.

export const KDF_ITERATIONS = 600000;
const KDF_NAME = 'PBKDF2-SHA256';

function toB64(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromB64(b64) {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function fail(kind, message) {
  return Object.assign(new Error(message), { kind });
}

export function randomSalt() {
  return toB64(crypto.getRandomValues(new Uint8Array(16)));
}

// The 256-bit key for a password, as base64. Same password + salt + iterations = same key, on any device.
export async function deriveKey(password, saltB64, iterations = KDF_ITERATIONS) {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(saltB64), iterations }, material, 256);
  return toB64(new Uint8Array(bits));
}

function aesKey(keyB64, usage) {
  return crypto.subtle.importKey('raw', fromB64(keyB64), 'AES-GCM', false, [usage]);
}

// salt and iterations are written into the file so the page outside can rebuild the key from the password.
export async function encryptJson(keyB64, saltB64, value, iterations = KDF_ITERATIONS) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(keyB64, 'encrypt'), plain);
  return { v: 1, kdf: KDF_NAME, iter: iterations, salt: saltB64, iv: toB64(iv), data: toB64(new Uint8Array(data)) };
}

export function isEnvelope(env) {
  return Boolean(env && env.v === 1 && env.kdf === KDF_NAME && Number.isInteger(env.iter) && env.iter > 0
    && typeof env.salt === 'string' && typeof env.iv === 'string' && typeof env.data === 'string');
}

// Throws { kind: 'bad-file' } for something that is not a published summary,
// { kind: 'wrong-key' } when the password is wrong or the file was changed.
export async function decryptEnvelope(env, keyB64) {
  if (!isEnvelope(env)) throw fail('bad-file', 'ไฟล์ข้อมูลไม่ถูกต้อง');
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(env.iv) }, await aesKey(keyB64, 'decrypt'), fromB64(env.data));
  } catch {
    throw fail('wrong-key', 'รหัสไม่ถูกต้อง');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

// The published file can be downloaded by anyone, so the password is all that protects it:
// it has to be long enough that guessing is hopeless. Returns what is wrong with it, or null.
export function passwordProblem(password) {
  const p = String(password || '');
  if ([...p].length < 8) return 'รหัสต้องยาวอย่างน้อย 8 ตัว';
  if (/^\d+$/.test(p) && p.length < 14) return 'อย่าใช้ตัวเลขล้วน เช่น เบอร์โทรหรือวันเกิด (เดาง่าย)';
  if (new Set(p).size < 4) return 'รหัสซ้ำตัวเดิมมากเกินไป';
  return null;
}

// A random password that is easy to copy by hand: 16 letters and digits in four groups, none that look alike.
export function makePassword() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]); // 256 is a multiple of 32: no bias
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}
