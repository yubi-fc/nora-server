// 部屋サーバーの更新を受け取る。「部屋を作る.bat」と start.sh が、部屋サーバーを始める前に動かす。
//   新しい版があれば変更点を見せて聞き、「y」のときだけ入れ替える。途中で失敗したら、前の版のまま始める。
// What is fetched, from where and under which names is fixed here; nothing in version.json can change that. version.json must carry the maker's signature.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const FROM = 'https://raw.githubusercontent.com/yubi-fc/nora-server/';
const KEY = 'MCowBQYDK2VwAyEAKLG+PWNAdfxuzhHfFuVYPN/vlC/UWcTssmHrrq42EKA=';   // the public half of the key that signs version.json; empty: no updates yet
const FILES = ['server.js', 'shared.js', 'tunnel.js', 'host.html', 'update.js'], BIG = 4e6;
const at = (...f) => path.join(__dirname, ...f), MARK = at('before', 'unfinished');

const parts = v => /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v.split('.').map(Number) : null;
const newer = (a, b) => { const [x, y] = [parts(a), parts(b)]; if (!x || !y) return false; for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
const signed = m => Buffer.from(JSON.stringify([m.ver, m.node, m.note, Object.entries(m.files).sort((a, b) => a[0] < b[0] ? -1 : 1)]));
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
function sound(m, key = KEY) {   // is this version.json complete, and from the maker?
  if (!m || typeof m !== 'object' || !parts(m.ver) || !Number.isInteger(m.node) || typeof m.note !== 'string' || !m.files || typeof m.files !== 'object' || typeof m.sig !== 'string') return false;
  try { return crypto.verify(null, signed(m), crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(m.sig, 'base64')); } catch { return false; }
}
async function get(name, ms) {
  const r = await fetch(FROM + name, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(ms) }); if (!r.ok) throw new Error(name + ' ' + r.status);
  const out = []; let n = 0; for await (const c of r.body) { if ((n += c.length) > BIG) throw new Error(name + ' が大きすぎます'); out.push(c); } return Buffer.concat(out);
}
const drop = f => fs.rmSync(f, { recursive: true, force: true });
function restore() { for (const f of FILES) if (fs.existsSync(at('before', f))) fs.copyFileSync(at('before', f), at(f)); drop(MARK); }
function swap(got) {   // everything is already here and checked; the version before is kept in "before"
  drop(at('new')); fs.mkdirSync(at('new')); for (const f of FILES) fs.writeFileSync(at('new', f), got[f]);
  drop(at('before')); fs.mkdirSync(at('before')); for (const f of FILES) if (fs.existsSync(at(f))) fs.copyFileSync(at(f), at('before', f));
  fs.writeFileSync(MARK, '');
  try { for (const f of FILES) fs.renameSync(at('new', f), at(f)); } catch (e) { restore(); throw e; }
  drop(MARK); drop(at('new'));
}
const ask = q => new Promise(done => { const r = require('readline').createInterface({ input: process.stdin, output: process.stdout }); let said = ''; r.on('close', () => done(said)); r.question(q, a => { said = a.normalize('NFKC').trim().toLowerCase(); r.close(); }); });
const running = async () => { try { await fetch('http://127.0.0.1:' + (+process.env.HOSTPORT || 8089) + '/state', { signal: AbortSignal.timeout(1000) }); return true; } catch { return false; } };

async function main() {
  if (fs.existsSync(MARK)) { restore(); console.log('前の更新が途中で止まっていたので、前の版に戻しました。\n'); }
  if (!KEY || await running()) return;   // never under a room that is open
  const mine = (fs.readFileSync(at('shared.js'), 'utf8').match(/VERSION: '([\d.]+)'/) || [])[1];
  let m; try { m = JSON.parse(await get('main/version.json', 6000)); } catch { return console.log('新しい版があるかを確かめられませんでした。今の版（v' + mine + '）で始めます。\n'); }
  if (!sound(m)) return console.log('更新の情報が正しくないので、使いません。今の版（v' + mine + '）で始めます。\n');
  if (!newer(m.ver, mine)) return;
  const note = m.note.replace(/[^\P{C}\n]/gu, '').slice(0, 2000);
  console.log('新しい版があります。 v' + mine + ' → v' + m.ver + '\n\n' + note + '\n');
  if (m.node > +process.versions.node.split('.')[0] || Object.keys(m.files).sort().join() !== [...FILES].sort().join()) return console.log('この更新は、自動では入れられません。次の場所から新しいものを取り直してください。\n  https://github.com/yubi-fc/nora-server/releases\n');
  if (!['y', 'yes', 'はい'].includes(await ask('更新しますか？（する: y を入力して Enter ／ しない: そのまま Enter） '))) return console.log('更新しませんでした。\n');
  try {
    const got = {}; await Promise.all(FILES.map(async f => { got[f] = await get('v' + m.ver + '/' + f, 30000); if (hash(got[f]) !== m.files[f]) throw new Error(f + ' が壊れています'); }));
    swap(got); console.log('v' + m.ver + ' に更新しました。\n');
  } catch (e) { console.log('更新できませんでした（' + e.message + '）。v' + mine + ' のまま始めます。\n'); }
}
if (require.main === module) main().catch(e => console.log('更新を確かめられませんでした（' + e.message + '）。\n')).finally(() => process.exit(0));
else module.exports = { FILES, signed, sound, hash, newer };
