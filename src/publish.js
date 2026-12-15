// Puts the encrypted summary on the owner's GitHub, where the page outside the shop reads it.
// The file lives alone on its own branch and every publish replaces that branch with one fresh commit,
// so nothing piles up. The page itself is on the main branch (GitHub Pages) and is not touched here.

export const DATA_BRANCH = 'data';
export const DATA_FILE = 'snapshot.json';
const API = 'https://api.github.com';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

export class PublishError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // config | auth | denied | notfound | network | other
  }
}

export function viewerUrl(owner, repo) {
  return `https://${owner.toLowerCase()}.github.io/${repo}/`;
}

// Where the page outside looks for the file: the plain file host first, GitHub's API as a second try.
export function dataUrls(owner, repo) {
  return [
    `https://raw.githubusercontent.com/${owner}/${repo}/${DATA_BRANCH}/${DATA_FILE}`,
    `${API}/repos/${owner}/${repo}/contents/${DATA_FILE}?ref=${DATA_BRANCH}`,
  ];
}

// https://<owner>.github.io/<repo>/... -> { owner, repo }; null for any other address.
export function repoFromPage(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const host = url.hostname.match(/^([a-z0-9-]+)\.github\.io$/i);
  const repo = url.pathname.split('/')[1];
  if (!host || !repo || !NAME.test(repo)) return null;
  return { owner: host[1], repo };
}

export function checkTarget({ owner, repo, token }) {
  if (!NAME.test(owner || '') || !NAME.test(repo || '') || String(repo).includes('..')) {
    throw new PublishError('config', 'ชื่อบัญชีหรือชื่อที่เก็บบน GitHub ไม่ถูกต้อง');
  }
  if (!token) throw new PublishError('config', 'ยังไม่ได้ใส่กุญแจ GitHub');
}

export async function publishFile({ owner, repo, token, text, fetch = globalThis.fetch.bind(globalThis), message = 'update' }) {
  checkTarget({ owner, repo, token });
  const base = `${API}/repos/${owner}/${repo}`;

  async function call(method, path, body, { allow = [] } = {}) {
    let res;
    try {
      res = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new PublishError('network', 'ต่อ GitHub ไม่ได้ (อินเทอร์เน็ตอาจหลุด)');
    }
    if (res.ok || allow.includes(res.status)) return { status: res.status, json: res.ok ? await res.json() : null };
    if (res.status === 401) throw new PublishError('auth', 'กุญแจ GitHub ใช้ไม่ได้หรือหมดอายุ ต้องสร้างกุญแจใหม่แล้วใส่ในหน้าตั้งค่า');
    if (res.status === 403) throw new PublishError('denied', 'กุญแจ GitHub ไม่มีสิทธิ์เขียนที่เก็บนี้ (ต้องให้สิทธิ์ Contents: Read and write)');
    if (res.status === 404) throw new PublishError('notfound', `ไม่พบที่เก็บ ${owner}/${repo} หรือกุญแจไม่ได้เลือกที่เก็บนี้`);
    throw new PublishError('other', `GitHub ตอบกลับผิดปกติ (รหัส ${res.status})`);
  }

  const blob = (await call('POST', '/git/blobs', { content: text, encoding: 'utf-8' })).json;
  const tree = (await call('POST', '/git/trees', { tree: [{ path: DATA_FILE, mode: '100644', type: 'blob', sha: blob.sha }] })).json;
  const commit = (await call('POST', '/git/commits', { message, tree: tree.sha, parents: [] })).json;
  const moved = await call('PATCH', `/git/refs/heads/${DATA_BRANCH}`, { sha: commit.sha, force: true }, { allow: [404, 422] });
  if (moved.status !== 200) await call('POST', '/git/refs', { ref: `refs/heads/${DATA_BRANCH}`, sha: commit.sha });
  return { commit: commit.sha };
}
