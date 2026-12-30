// Makes the room reachable from outside through a Cloudflare quick tunnel: a temporary https address, no account, no router settings.
// The tunnel program is a child of this one and dies with it. A room that anybody opens has its own; those of the official rooms belong to official.js, so that they outlive a new version of the room.
'use strict';
const { spawn } = require('child_process'), dns = require('dns').promises, fs = require('fs'), path = require('path');
const EXE = process.env.CLOUDFLARED || path.join(__dirname, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
const wait = ms => new Promise(r => setTimeout(r, ms));

const ready = () => fs.existsSync(EXE);
const alive = async url => { try { return (await fetch(url + '/info', { signal: AbortSignal.timeout(6000) })).ok; } catch { return false; } };

// begun(pid): it runs; ended(): it is gone although nobody stopped it
function make({ begun = () => {}, ended = () => {} } = {}) {
let child = null;
function stop() { const c = child; child = null; if (c) c.kill(); }
// resolves to the address once it really answers; goes on only while wanted() is true
async function start(port, wanted) {
  stop();
  const c = child = spawn(EXE, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  if (c.pid) begun(c.pid);
  let url = '', up = false, dead = false, log = '';
  c.on('error', () => { dead = true; }); c.on('close', () => { dead = true; if (child === c) { child = null; ended(); } });   // 'close': by then all it had to say is here
  c.stderr.on('data', d => {
    if (url && up) return;   // still read, so that the pipe never fills up
    log = (log + d).slice(-8000);
    url = url || (log.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)+\.trycloudflare\.com/) || [''])[0]; up = up || /Registered tunnel connection/.test(log);
  });
  const until = Date.now() + 90000, own = new dns.Resolver({ timeout: 3000, tries: 1 }); own.setServers(['1.1.1.1', '8.8.8.8']);
  let named = 0;
  while (Date.now() < until && !dead && child === c && wanted()) {
    await wait(1000);
    if (!url || !up) continue;
    // Asking this PC too early for the new name would make it remember "no such name" for minutes, so ask outside first
    if (!named) { try { if ((await own.resolve4(new URL(url).hostname)).length) named = Date.now(); } catch { if (Date.now() > until - 45000) named = Date.now(); } if (!named) continue; }
    if (await alive(url) && child === c && wanted()) return url;
    await wait(1000);
  }
  if (child === c) stop();
  if (!wanted()) return '';
  if (!url && /\b429\b|too many requests/i.test(log)) throw Object.assign(new Error('Cloudflareが、接続先の作りすぎとして断りました。しばらく待つと、また作れるようになります。'), { limited: true, log });
  throw Object.assign(new Error('外からつながるようにできませんでした。インターネット接続を確かめて、もう一度押してください。'), { log, step: !url ? 'no address' : !up ? 'address, not connected' : !named ? 'connected, name not known' : 'connected, no answer' });
}
return { start, stop, running: () => !!child };
}
module.exports = { EXE, ready, alive, make, ...make({ begun: pid => { if (process.send) process.send({ tunnel: pid }); } }) };   // process.send: an official.js from before v0.10.41 clears it away should this program crash
