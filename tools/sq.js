#!/usr/bin/env node
// sq.js — sturqnet for agents: read, check and work in .pkt/.pka files from the command line. Output is JSON.
//   sq info FILE                          devices, links, activity, number of log entries
//   sq show FILE DEV "cmd" ["cmd"...]     run commands on a throwaway console (enable mode / PC prompt); the file is not changed
//   sq run FILE SCRIPT -o OUT [-f]        type SCRIPT's lines like a person would, in that order and in real time, then save OUT
//   sq log FILE                           the command log (COMMAND_LOGS) as JSON lines, read-only
//   sq diff FILE                          startup vs running config per device; for a .pka also the learner network vs the answer network
// SCRIPT: one CLI line per line, typed into the current device's console (it starts at the "Router>" prompt, like opening the CLI tab).
//   @dev NAME            switch console (PCs/servers get their command prompt)
//   @wait N              really wait N seconds      @pace N   really wait N seconds after every line
//   @add MODEL NAME X Y  @link A PORT B PORT [cable]  @unlink DEV PORT  @del DEV
//   @ip DEV IP MASK GW [DNS] | @ip DEV dhcp            @power DEV on|off            # comment
// Every typed line goes into the command log with the real clock time, exactly like Packet Tracer. sq.js never edits,
// reorders or backdates log entries or the activity timer: to change the order, change the script and run it again on the original file.
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib');
const SRC = path.join(__dirname, '../src'), ORDER = ['util', 'model', 'ios', 'cmds', 'show', 'net', 'host', 'pt'];
const ctx = vm.createContext({ console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, atob, btoa, setTimeout, clearTimeout, performance });
for (const f of ORDER) vm.runInContext(fs.readFileSync(`${SRC}/${f}.js`, 'utf8'), ctx, { filename: f + '.js' });
ctx.TPLJSON = zlib.inflateRawSync(Buffer.from(fs.readFileSync(path.join(__dirname, 'tpl.b64'), 'utf8'), 'base64')).toString();
vm.runInContext('TPL = JSON.parse(TPLJSON); var E = {}', ctx);
const E = vm.runInContext('E', ctx), js = s => vm.runInContext(s, ctx);
// expose the engine's top-level functions/consts to this file
for (const n of ['W', 'ptImport', 'ptXml', 'ptActivity', 'xmlToPkt', 'pktToXml', 'xmlTree', 'xcs', 'converge', 'runConfig', 'reloadDev', 'hostSync',
  'dhcpHost', 'newDevice', 'addLink', 'delLink', 'delDevice', 'portOf', 'ifResolve', 'isIos', 'isHost', 'MODELS', 'Session', 'HostSession', 'SKIP_RE', 'devById', 'NET']) E[n] = js(n);
const sleep = s => new Promise(r => setTimeout(r, s * 1000));
const die = m => { console.log(JSON.stringify({ error: m })); process.exit(1); };

async function load(file) {
  const b = fs.readFileSync(file), xml = b[0] === 0x3c ? b.toString('utf8') : await E.pktToXml(new Uint8Array(b));
  return { xml, warn: E.ptImport(xml) };
}
const dev = n => E.W.devs.find(d => d.name === n) || die(`no device "${n}"; devices: ${E.W.devs.map(d => d.name).join(', ')}`);
const port = (d, p) => E.portOf(d, p) ? p : E.ifResolve(d, p) || p; // "fa0/1" -> "FastEthernet0/1"
const linkName = l => [l.a, l.b].map(e => E.devById(e.dev).name + ':' + e.port).sort().join(' - ') + ' (' + l.cable + ')';
const settle = () => { E.NET.dirty = true; E.converge(); };

// one console per device, opened like the CLI tab: boot text, setup dialog declined, RETURN pressed
const cons = new Map(); let buf = [];
function con(d) {
  if (cons.has(d)) return cons.get(d);
  const s = E.isIos(d) ? new E.Session(d, x => buf.push(x)) : new E.HostSession(d, x => buf.push(x));
  if (E.isIos(d)) { s.boot(); if (s.ask) s.input('no'); if (s.mode === 'idle') s.input(''); } else s.start();
  buf = []; cons.set(d, s); return s;
}
const BAD = /^% (Invalid|Incomplete|Ambiguous|Unknown|Bad|Login invalid)|^Invalid |not recognized|Please check the name/m;

const [cmd, file, ...rest] = process.argv.slice(2);
(async () => {
  if (!cmd || !file) die('usage: sq info|show|run|log|diff FILE ... (see the top of tools/sq.js)');
  const { xml, warn } = await load(file);
  settle();
  if (cmd === 'info') {
    const w = E.W;
    return out({ file, activity: !!w.src, logEntries: w.log.length, warnings: warn,
      devices: w.devs.map(d => ({ name: d.name, model: d.model, kind: d.kind, power: d.power !== false, hostname: d.cfg ? d.cfg.hostname : undefined, ip: d.host ? (d.host.dhcp ? 'dhcp' : [d.host.ip, d.host.mask, d.host.gw].join(' ')) : undefined })),
      links: w.links.map(linkName) });
  }
  if (cmd === 'log') { for (const [time, d, prompt, typed, resolved] of E.W.log) console.log(JSON.stringify({ time, dev: d, prompt, typed, resolved })); return; }
  if (cmd === 'show') {
    const d = dev(rest[0]), s = con(d), res = [];
    if (E.isIos(d)) { s.mode = 'exec'; s.ask = null; } // ponytail: straight to enable mode, skips passwords; nothing here is saved
    for (const c of rest.slice(1)) { buf = []; s.cur().input(c); res.push({ cmd: c, out: buf.join('') }); }
    return out(res);
  }
  if (cmd === 'diff') return out(diff(xml));
  if (cmd === 'run') {
    const o = rest[rest.indexOf('-o') + 1];
    if (!rest[0] || rest.indexOf('-o') < 0 || !o) die('usage: sq run FILE SCRIPT -o OUT [-f]');
    if (fs.existsSync(o) && !rest.includes('-f')) die(`${o} exists; pass -f to overwrite it`);
    if (/\.pka$/i.test(o) && !E.W.src) die('the input is not an activity (.pka); save as .pkt or .xml');
    const lines = fs.readFileSync(rest[0], 'utf8').replace(/\s+$/, '').split('\n'), res = [], errors = []; let cur = null, pace = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\r$/, ''), a = line.trim().split(/\s+/), at = (msg) => errors.push({ line: i + 1, dev: cur && cur.name, text: line, msg });
      if (/^\s*#/.test(line) || (!line.trim() && !cur)) continue;
      if (a[0][0] === '@' && a[0] !== '@') {
        try { const r = directive(a); if (r && r.dev) cur = r.dev; if (r && r.pace !== undefined) pace = r.pace; if (r && r.wait) await sleep(r.wait); if (typeof r === 'string') at(r); }
        catch (e) { at(e.message); }
        continue;
      }
      if (!cur) { at('no device yet: start with @dev NAME'); continue; }
      buf = []; con(cur).cur().input(line); await sleep(Math.max(pace, 0.05)); // short pause: IOS prints some messages a moment later
      const text = buf.join(''); res.push({ line: i + 1, dev: cur.name, in: line, out: text });
      if (BAD.test(text)) at(text.split('\n').find(l => BAD.test(l)));
    }
    settle();
    const x = E.W.src && /\.(pka|xml)$/i.test(o) ? E.ptActivity() : E.ptXml();
    fs.writeFileSync(o, /\.xml$/i.test(o) ? x : await E.xmlToPkt(x));
    return out({ saved: o, activity: !!E.W.src && !/\.pkt$/i.test(o), logEntries: E.W.log.length, errors, lines: res });
  }
  die('unknown command ' + cmd);
})().catch(e => die(e.stack)).finally(() => { if (E.NET && E.NET.timer) clearTimeout(E.NET.timer); });
function out(v) { console.log(JSON.stringify(v, null, 1)); }

function directive([k, ...a]) {
  if (k === '@dev') return { dev: dev(a.join(' ')) };
  if (k === '@wait') return { wait: +a[0] || 0 };
  if (k === '@pace') return { pace: +a[0] || 0 };
  if (k === '@add') {
    if (!E.MODELS[a[0]]) return `unknown model ${a[0]}; models: ${Object.keys(E.MODELS).join(', ')}`;
    const d = E.newDevice(a[0], +a[2] || 100, +a[3] || 100); d.name = a[1] || d.name; settle(); return;
  }
  if (k === '@link') { const A = dev(a[0]), B = dev(a[2]), l = E.addLink(A, port(A, a[1]), B, port(B, a[3]), a[4] || 'auto'); settle(); return typeof l === 'string' ? l : undefined; }
  if (k === '@unlink') { const d = dev(a[0]), p = port(d, a[1]), l = E.W.links.find(l => [l.a, l.b].some(e => e.dev === d.id && e.port === p)); if (!l) return 'no link on ' + p; E.delLink(l); settle(); return; }
  if (k === '@del') { const d = dev(a[0]); cons.delete(d); E.delDevice(d); settle(); return; }
  if (k === '@ip') {
    const d = dev(a[0]); if (!E.isHost(d)) return a[0] + ' is not a PC/server';
    if (/^dhcp$/i.test(a[1])) { Object.assign(d.host, { dhcp: true, rel: false, ip: '' }); E.hostSync(d); settle(); E.dhcpHost(d); }
    else { Object.assign(d.host, { dhcp: false, ip: a[1] || '', mask: a[2] || '', gw: a[3] || '', dns: a[4] || '' }); E.hostSync(d); }
    settle(); return;
  }
  if (k === '@power') {
    const d = dev(a[0]); d.power = a[1] !== 'off';
    if (!d.power) { for (const s of d.cons || []) s.mode = 'idle'; cons.delete(d); } else if (E.isIos(d)) E.reloadDev(d);
    settle(); return;
  }
  return 'unknown directive ' + k;
}

// ---- checks
// ponytail: (no) ip cef differs by PT version and license udi by device, not by what the learner typed, so both are left out
const skip = l => !l.trim() || l.trim() === '!' || E.SKIP_RE.test(l.trim()) || /^((no )?ip cef|license udi .*)$/.test(l.trim());
// config lines keyed by their section: " ip address 1.1.1.1 255.0.0.0" -> "interface Fa0/0 > ip address 1.1.1.1 255.0.0.0"
function keyed(text) {
  const r = new Set(); let head = '';
  for (const l of (text || '').split('\n')) { if (skip(l)) continue; if (/^\S/.test(l)) { head = l.trim(); r.add(head); } else r.add(head + ' > ' + l.trim()); }
  return r;
}
const minus = (a, b) => [...a].filter(x => !b.has(x));
function snap() {
  const m = {};
  for (const d of E.W.devs) m[d.name] = { model: d.model, power: d.power !== false, run: E.isIos(d) ? keyed(E.runConfig(d)) : null, start: E.isIos(d) ? keyed(d.cfg.startup) : null,
    host: E.isHost(d) ? (d.host.dhcp ? 'dhcp' : [d.host.ip, d.host.mask, d.host.gw, d.host.dns].join(' ').trim()) : null };
  return { devs: m, links: new Set(E.W.links.map(linkName)) };
}
function diff(xml) {
  const me = snap(), r = { unsaved: {} };
  for (const [n, d] of Object.entries(me.devs)) if (d.run && !d.start.size) r.unsaved[n] = 'no startup-config (never saved with write memory)'; else if (d.run) { const add = minus(d.run, d.start), gone = minus(d.start, d.run); if (add.length || gone.length) r.unsaved[n] = { notInStartup: add, onlyInStartup: gone }; }
  const top = E.xmlTree(xml).c[0], ans = top.n === 'PACKETTRACER5_ACTIVITY' && E.xcs(top, 'PACKETTRACER5')[2];
  if (!ans) return r;
  const src = E.W.src; E.ptImport(xml.slice(ans.s, ans.e)); settle(); const want = snap(); E.ptImport(xml); E.W.src = src;
  // ponytail: compares whole configs, not PT's own check list (COMPARISONS), so it can flag lines the teacher does not grade
  const a = r.answer = { missingDevices: [], extraDevices: [], devices: {}, missingLinks: minus(want.links, me.links), extraLinks: minus(me.links, want.links) };
  for (const [n, w] of Object.entries(want.devs)) {
    const d = me.devs[n]; if (!d) { a.missingDevices.push(n); continue; }
    const x = {};
    if (w.run) { const mi = minus(w.run, d.run || new Set()), ex = minus(d.run || new Set(), w.run); if (mi.length) x.missing = mi; if (ex.length) x.extra = ex; }
    if (w.host !== d.host) x.host = { want: w.host, have: d.host };
    if (w.power !== d.power) x.power = { want: w.power, have: d.power };
    if (Object.keys(x).length) a.devices[n] = x;
  }
  a.extraDevices = Object.keys(me.devs).filter(n => !want.devs[n]);
  a.complete = !a.missingDevices.length && !a.extraDevices.length && !a.missingLinks.length && !a.extraLinks.length && !Object.keys(a.devices).length;
  return r;
}
