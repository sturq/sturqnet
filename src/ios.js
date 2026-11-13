// ---- ios.js: IOS state, command tree, CLI sessions, running-config, show commands
const IF_TYPES = { FastEthernet: 'FastEthernet IEEE 802.3', GigabitEthernet: 'GigabitEthernet IEEE 802.3z', Ethernet: 'IEEE 802.3', Serial: 'Serial', Loopback: 'Loopback interface', Vlan: 'Catalyst Vlans', 'Port-channel': 'Ethernet Channel of interfaces', TenGigabitEthernet: 'Ten Gigabit Ethernet', Tunnel: 'Tunnel interface', 'Virtual-Template': 'Virtual Template interface' };
const ios15 = d => /^15|^1[6-9]/.test((MODELS[d.model] || {}).ios || '');
function initPort(d, p) {
  Object.assign(p, { shut: d.kind === 'router', desc: '', ip: null, mask: null, sec: [], clock: p.media === 'serial' ? 2000000 : 0, bw: 0,
    sw: { mode: 'dynamic auto', vlan: 1, native: 1, allowed: null, enc: '', nonego: false, portfast: false, ps: null, routed: false },
    helper: [], acl: {}, nat: '', ospf: {}, extra: [], duplex: 'auto', speed: 'auto' });
  if (d.kind === 'switch' || d.kind === 'hub') p.sw.mode = d.model === '2950-24' || d.model === '2950T-24' || d.model === 'Switch-PT' ? 'dynamic desirable' : 'dynamic auto';
  if (isHost(d)) { p.shut = false; }
  return p;
}
function initState(d) {
  d.ports.forEach(p => initPort(d, p));
  d.vif = []; d.rt = { arp: new Map(), mac: new Map(), routes: [], q: new Map(), stp: {}, leases: [], nat: [], nbrs: [] };
  if (isIos(d)) {
    d.cfg = { hostname: d.kind === 'router' ? 'Router' : 'Switch', secret: null, enablePw: null, pwEnc: false, banner: null, domainLookup: true, domain: '',
      users: [], ssh: 0, rsa: 0, ipRouting: d.kind === 'router', routes: [], routes6: [], defGw: null, rip: null, ospf: {}, eigrp: {}, dhcpExcl: [], pools: {}, acls: {},
      vlans: { 1: 'default' }, vtp: { mode: 'server', domain: '', pw: '', ver: 1, rev: 0, upd: '0.0.0.0', ts: '0-0-00 00:00:00' }, stpMode: 'pvst', stpPrio: {}, cdp: true, extra: [], natRules: [], natPools: {},
      lines: { con: [{}], aux: [{}], vty: Array.from({ length: d.kind === 'switch' ? 16 : 5 }, () => ({ login: true })) }, startup: null };
    if (d.model !== 'Router-PT') addVif(d, 'Vlan1');
    d.sn = d.sn || (MODELS[d.model].sn || 'PT') + hex(rnd(65536), 4).toUpperCase();
  }
  if (isHost(d)) {
    d.host = { ip: '', mask: '', gw: '', dns: '', dhcp: false, ipv6: '', gw6: '', v6mode: '' }; // v6mode: '' static, 'auto' SLAAC, 'dhcp' DHCPv6
    d.svc = { http: { on: true, https: true, page: DEFAULT_PAGE }, dns: { on: false, recs: [] }, ntp: { on: true }, syslog: { on: true, msgs: [] }, tftp: { on: true, files: {} }, aaa: { on: false, clients: [], users: [] }, dhcp: { on: false, gw: '0.0.0.0', dns: '0.0.0.0', start: '', mask: '', max: 256, name: 'serverPool' } };
    if (d.kind !== 'server') { d.svc.http.on = false; }
  }
}
const DEFAULT_PAGE = '<html>\n<center><font size=\'+2\' color=\'blue\'>sturqnet</font></center>\n<hr>Welcome to sturqnet.\n<p>Quick Links:\n<br><a href=\'helloworld.html\'>A small page</a>\n</html>';
function addVif(d, name) {
  let v = d.vif.find(x => x.name === name); if (v) return v;
  v = initPort(d, { name, t: 'virtual', media: 'virtual', mac: /^Vlan/.test(name) ? d.mac : null, link: null, virtual: true });
  v.shut = name === 'Vlan1';
  if (/\./.test(name)) { v.parent = name.split('.')[0]; v.dot1q = null; v.mac = (portOf(d, v.parent) || {}).mac; }
  d.vif.push(v); return v;
}
function ifaces(d) {
  const phys = d.ports.flatMap(p => [p, ...d.vif.filter(v => v.parent === p.name).sort((a, b) => +a.name.split('.')[1] - +b.name.split('.')[1])]);
  const lo = d.vif.filter(v => /^Loopback/.test(v.name)).sort((a, b) => +a.name.slice(8) - +b.name.slice(8));
  const vl = d.vif.filter(v => /^Vlan/.test(v.name)).sort((a, b) => +a.name.slice(4) - +b.name.slice(4)), po = d.vif.filter(isPo).sort((a, b) => +a.name.slice(12) - +b.name.slice(12));
  const tv = d.vif.filter(v => /^(Tunnel|Virtual-Template)/.test(v.name)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })); // PT: after Loopback, before the ports
  return [...lo, ...tv, ...po, ...phys, ...vl];
}
const isPo = p => /^Port-channel/.test(p.name);
const poMembers = (d, n) => d.ports.filter(q => q.chan && 'Port-channel' + q.chan.g === n);
const ifByName = (d, n) => d.ports.find(p => p.name === n) || d.vif.find(p => p.name === n);
// resolve user-typed interface name ("g0/0", "fa 0/1", "lo0", "vlan 10", "g0/0.10")
function ifTypes(d) { const s = new Set(d.ports.map(p => p.name.replace(/[\d/.]+$/, ''))); s.add('Loopback'); if (d.kind === 'router' && isIos(d)) s.add('Tunnel').add('Virtual-Template'); if (isIos(d)) s.add('Vlan'); if (isIos(d) && isSw(d)) s.add('Port-channel'); return [...s].filter(t => !/ /.test(t)); }
function ifResolve(d, typ, num) {
  if (num === undefined) { const m = typ.match(/^([a-z-]+)\s*([\d/.]+)$/i); if (!m) return null; typ = m[1]; num = m[2]; }
  if (!/^\d+(\/\d+)*(\.\d+)?$/.test(num)) return null;
  const c = ifTypes(d).filter(t => t.toLowerCase().startsWith(typ.toLowerCase()));
  if (c.length !== 1) return null;
  return c[0] + num;
}
// ---- command tree. spec tokens: keyword | A.B.C.D | WORD | LINE | <a-b> | IFACE | H.H.H; "[...]" optional (skippable) group; "a|b" token alternatives; "x y | z w" whole-spec alternatives
const TREES = {};
const HELP = {};
function mk() { return { kw: new Map(), args: [], run: null }; }
function def(modes, spec, fn, priv) {
  for (const mode of modes.split(' ')) {
    const root = TREES[mode] || (TREES[mode] = mk());
    const add = (n, ts) => {
      if (!ts.length) { n.run = fn; n.priv = priv; return; }
      let [t, ...rest] = ts;
      if (t[0] === '[') { if (rest.length) add(n, rest); else if (!n.run) { n.run = fn; n.priv = priv; } add(n, [...t.slice(1, -1).split(' '), ...rest]); return; }
      for (const alt of t.split('|')) {
        if (/^(A\.B\.C\.D|WORD|LINE|IFACE|H\.H\.H|<\d+-\d+>|X:X:X:X::X)$/.test(alt)) {
          let a = n.args.find(x => x.t === alt); if (!a) { a = Object.assign(mk(), { t: alt }); n.args.push(a); }
          add(a, rest);
        } else { const k = alt.replace(/^=/, ''); if (!n.kw.has(k)) n.kw.set(k, mk()); add(n.kw.get(k), rest); }
      }
    };
    for (const sp of spec.split(' | ')) add(root, sp.match(/\[[^\]]*\]|\S+/g));
  }
}
function argOk(t, tok) {
  if (t === 'A.B.C.D') return isIp(tok);
  if (t === 'WORD' || t === 'LINE') return true;
  if (t === 'H.H.H') return /^[0-9a-f]{1,4}\.[0-9a-f]{1,4}\.[0-9a-f]{1,4}$/i.test(tok);
  if (t === 'X:X:X:X::X') return ip6p(tok) !== null; // with or without /len, handlers check which
  const m = t.match(/^<(\d+)-(\d+)>$/); if (m) return /^\d+$/.test(tok) && +tok >= +m[1] && +tok <= +m[2];
  return false;
}
function tokenize(s) { const out = []; const re = /\S+/g; let m; while ((m = re.exec(s))) out.push({ t: m[0], p: m.index }); return out; }
// walk tokens; returns {node, args, err, pos, kws, res}; res = the command as PT resolves it (for the command log)
function walk(mode, line, d) {
  const toks = tokenize(line); let n = TREES[mode]; const args = [], kws = [], res = [];
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i].t, lo = tok.toLowerCase();
    const keys = [...n.kw.keys()]; let exact = keys.find(k => k.toLowerCase() === lo), pre = keys.filter(k => k.toLowerCase().startsWith(lo));
    if (exact) pre = [exact];
    const a = n.args.find(a => a.t !== 'WORD' && a.t !== 'LINE' && a.t !== 'IFACE' && argOk(a.t, tok));
    if (pre.length === 1 && (exact || !a)) { kws.push(pre[0]); res.push(pre[0]); n = n.kw.get(pre[0]); continue; }
    if (a) { args.push(/^<\d/.test(a.t) ? +tok : tok); res.push(tok); n = a; continue; }
    const ifa = n.args.find(a => a.t === 'IFACE');
    if (ifa) {
      let nm = ifResolve(d, tok);
      if (!nm && toks[i + 1] && /^[\d/.]+$/.test(toks[i + 1].t) && /^[a-z-]+$/i.test(tok)) { nm = ifResolve(d, tok, toks[i + 1].t); if (nm) i++; }
      // PT logs a fully typed "FastEthernet0/1" as "FastEthernet0/ 1", an abbreviated one plainly. ponytail: seen for x/y names only
      if (nm) { args.push(nm); res.push(tok.toLowerCase().startsWith(nm.replace(/[\d/.]+$/, '').toLowerCase()) && !/^[a-z-]+$/i.test(tok) ? nm.replace(/\/(\d+)$/, '/ $1') : nm); n = ifa; continue; }
    }
    if (pre.length > 1) return { err: 'amb', pos: toks[i].p, tok, res };
    const w = n.args.find(a => a.t === 'WORD' || a.t === 'LINE');
    if (w) { if (w.t === 'LINE') { args.push(line.slice(toks[i].p)); res.push(line.slice(toks[i].p)); return { node: w, args, kws, res }; } args.push(tok); res.push(tok); n = w; continue; }
    return { err: 'inv', pos: toks[i].p, tok, node: n, res };
  }
  return { node: n, args, kws, toks, res };
}
// ---- command log, the entries PT keeps in COMMAND_LOGS: [time, device, prompt, typed, resolved]. Real time of real input only.
const qtDate = (t = new Date()) => `${'Sun Mon Tue Wed Thu Fri Sat'.split(' ')[t.getDay()]} ${'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')[t.getMonth()]} ${t.getDate()} ${[t.getHours(), t.getMinutes(), t.getSeconds()].map(n => String(n).padStart(2, '0')).join(':')} ${t.getFullYear()}`;
const cmdLog = (s, prompt, typed, resolved) => { if (!s.replay) W.log.push([qtDate(), s.d.name, prompt, typed, resolved]); };
// resolved text as PT logs it: keywords expanded; a line that does not parse gives the expanded prefix (or first word) in user/exec mode, nothing in config modes
function cmdResolve(s, line) {
  const cfg = !['user', 'exec'].includes(s.mode); let mode = s.mode, body = line.trim(), pre = '';
  if (cfg && /^do\s/i.test(body)) { mode = 'exec'; body = body.replace(/^do\s+/i, ''); pre = 'do '; }
  else if (cfg && /^no\s/i.test(body)) { body = body.replace(/^no\s+/i, ''); pre = 'no '; }
  let r = walk(TREE_OF[mode], body, s.d);
  if ((r.err || !r.node.run) && cfg && mode !== 'config') { const g = walk('config', body, s.d); if (!g.err && g.node.run) r = g; }
  if (!r.err && r.node.run) return pre + r.res.join(' ');
  return cfg ? '' : r.res.length ? r.res.join(' ') : (tokenize(body)[0] || { t: '' }).t;
}
function helpList(n, d, partial) {
  const rows = [];
  if (partial !== undefined) return [...n.kw.keys()].filter(k => k.toLowerCase().startsWith(partial.toLowerCase())).sort();
  for (const k of [...n.kw.keys()].sort()) rows.push([k, n.kw.get(k).help || HELP[k] || '']);
  for (const a of n.args) {
    if (a.t === 'IFACE') ifTypes(d).forEach(t => rows.push([t, IF_TYPES[t] || t]));
    else rows.push([a.t, a.help || HELP['#' + a.t] || '']);
  }
  if (n.run) rows.push(['<cr>', '']);
  return rows;
}
const fmtHelp = rows => { const w = Math.max(...rows.map(r => r[0].length)) + 2; return rows.map(r => '  ' + (r[1] ? r[0].padEnd(Math.max(w, 10)) + ' ' + r[1] : r[0])).join('\n'); };
// ---- CLI session (console, telnet/ssh)
const PROMPTS = { user: '>', exec: '#', config: '(config)#', if: '(config-if)#', subif: '(config-subif)#', range: '(config-if-range)#', line: '(config-line)#', rip: '(config-router)#', ospf: '(config-router)#', eigrp: '(config-router)#', dhcp: '(dhcp-config)#', vlan: '(config-vlan)#', std: '(config-std-nacl)#', ext: '(config-ext-nacl)#' };
const TREE_OF = { user: 'user', exec: 'exec', config: 'config', if: 'if', subif: 'if', range: 'if', line: 'line', rip: 'rip', ospf: 'ospf', eigrp: 'eigrp', dhcp: 'dhcp', vlan: 'vlan', std: 'std', ext: 'ext' };
const INV = { inv: 1 }; const fail = msg => { throw { msg }; };
let deferLog = fn => fn(); // UI replaces with a short timeout
class Session {
  constructor(dev, out, via = 'console') { this.dev = dev; this.out = out; this.via = via; this.mode = 'user'; this.ctx = {}; this.hist = []; this.ask = null; this.sub = null; this.replay = false; if (via === 'console') (dev.cons || (dev.cons = new Set())).add(this); }
  cur() { let s = this; while (s.sub) s = s.sub; return s; }
  log(msg) { if (!this.replay && this.mode !== 'off') this.p(msg); }
  logout() { if (this.via !== 'console') return this.closed(); this.mode = 'idle'; this.p(`\n${this.d.cfg.hostname} con0 is now available\n\n\n\n\n\nPress RETURN to get started.\n`); }
  get d() { return this.dev; }
  prompt() { if (this.sub) return this.sub.prompt(); if (this.ask) return this.ask.p; if (this.mode === 'idle') return ''; return this.d.cfg.hostname + PROMPTS[this.mode]; }
  w(s) { this.out(s); }
  p(s = '') { this.out(s + '\n'); }
  question(p, cb, hidden) { this.ask = { p, cb, hidden }; }
  answer(line) { const a = this.ask; this.ask = null; this.p(a.p + (a.hidden ? '' : line)); a.cb(line); }
  // console entry: login checks
  start() {
    if (this.d.cfg.banner) this.p(this.d.cfg.banner);
    const L = this.via === 'console' ? this.d.cfg.lines.con[0] : this.d.cfg.lines.vty[0];
    const go = () => { this.mode = 'user'; };
    if (this.via === 'ssh') return go(); // cliTelnet already asked
    const ms = aaaMethods(this.d, L, this.via === 'console');
    if (ms ? ms.length : L.login === 'local') {
      let tries = 0; this.p('\nUser Access Verification\n');
      const ask = () => this.question('Username: ', u => this.question('Password: ', pw => {
        if (aaaCheck(this.d, ms || ['local'], u, pw, L)) { this.user = u; go(); }
        else { this.p('% Login invalid\n'); if (++tries < 3) ask(); else this.closed(); }
      }, true));
      return ask();
    }
    if (ms) return go();
    if (L.login && L.pw) {
      let tries = 0; this.p('\nUser Access Verification\n');
      const ask = () => this.question('Password: ', pw => { if (pw === L.pw) go(); else if (++tries < 3) ask(); else { this.p('% Bad passwords\n'); this.closed(); } }, true);
      return ask();
    }
    if (this.via !== 'console' && L.login && !L.pw) { this.p('\nPassword required, but none set\n'); return this.closed(); }
    go();
  }
  boot() {
    this.mode = 'idle'; this.ask = null; this.sub = null; this.p(bootText(this.d));
    if (this.d.kind !== 'router' || this.d.cfg.startup) return this.p('\nPress RETURN to get started!\n');
    this.p('\n         --- System Configuration Dialog ---\n');
    const ask = () => this.question('Continue with configuration dialog? [yes/no]: ', a => {
      if (!/^(y|n)/i.test(a)) { this.p("% Please answer 'yes' or 'no'."); return ask(); }
      if (/^y/i.test(a)) this.p('% Setup is not supported in sturqnet.');
      this.p('\n\nPress RETURN to get started!\n');
    });
    ask();
  }
  closed() { this.mode = 'idle'; if (this.onClose) this.onClose(); }
  input(line) {
    if (this.sub) return this.sub.input(line);
    if (this.ask) return this.answer(line);
    if (this.mode === 'idle') { this.p(); return this.start(); }
    const pr = this.prompt(); this.p(pr + line);
    if (line.trim()) { this.hist.push(line); if (this.hist.length > 20) this.hist.shift(); }
    const pm = line.match(/^(.*?)\s+\|\s*(\S+)\s+(.+)$/), kind = pm && ['include', 'exclude', 'begin', 'section'].find(k => k.startsWith(pm[2].toLowerCase()));
    if (line.trim()) cmdLog(this, pr, line, cmdResolve(this, pm && kind ? pm[1] : line)); // pipes are logged without the filter, like PT
    if (!pm || !kind) return this.exec(line);
    const out = this.out, buf = []; this.out = t => buf.push(t);
    try { this.exec(pm[1]); } finally { this.out = out; }
    let re; try { re = new RegExp(pm[3]); } catch { re = { test: x => x.includes(pm[3]) }; }
    const ls = buf.join('').split('\n'); let res;
    if (kind === 'include') res = ls.filter(l => re.test(l));
    else if (kind === 'exclude') res = ls.filter(l => !re.test(l));
    else if (kind === 'begin') { const i = ls.findIndex(l => re.test(l)); res = i < 0 ? [] : ls.slice(i); }
    else res = ls.filter((l, i) => { if (/^\S/.test(l)) this.secOn = re.test(l); return this.secOn; });
    this.p(res.join('\n').replace(/\n+$/, ''));
  }
  // run one command line in the current mode; returns false on error
  exec(line, mode = this.mode) {
    line = line.replace(/\s+$/, '');
    if (!line.trim() || /^\s*!/.test(line)) return true;
    let neg = false, body = line, tm = TREE_OF[mode];
    const first = (line.match(/^\s*(\S+)/) || [])[1].toLowerCase();
    if (mode !== 'user' && mode !== 'exec' && first === 'do' && line.trim().length > 2) return this.exec(line.replace(/^\s*do\s+/i, ''), 'exec');
    if (mode !== 'user' && mode !== 'exec' && first === 'no') { neg = true; body = line.replace(/^\s*no\s*/i, ''); if (!body) { this.p('% Incomplete command.\n'); return false; } }
    let r = walk(tm, body, this.d);
    if ((r.err || !r.node.run) && !this.replay && !['user', 'exec', 'config'].includes(mode)) {
      const g = walk('config', body, this.d);
      if (!g.err && g.node.run) { this.mode = 'config'; this.ctx = {}; r = g; mode = 'config'; }
    }
    const off = this.replay ? 0 : this.prompt().length + (neg ? line.length - body.length : 0);
    if (r.err === 'amb') { this.p(`% Ambiguous command: "${line.trim()}"`); return false; }
    if (r.err) {
      if ((mode === 'user' || mode === 'exec') && r.pos === 0) {
        if (this.d.cfg.domainLookup) this.p(`Translating "${r.tok}"...domain server (255.255.255.255)`);
        this.p('% Unknown command or computer name, or unable to find computer address'); return false;
      }
      if (!this.replay) this.p(' '.repeat(off + r.pos) + '^');
      this.p("% Invalid input detected at '^' marker.\n"); return false;
    }
    if (!r.node.run) { this.p('% Incomplete command.\n'); return false; }
    this.res = r.res; // resolved words, the keep layer stores them
    try { const res = r.node.run(this, r.args, neg, r.kws); if (res === false) return false; }
    catch (e) { if (e === INV) { if (!this.replay) this.p(' '.repeat(off + (tokenize(body)[0] || { p: 0 }).p) + '^'); this.p("% Invalid input detected at '^' marker.\n"); } else this.p(e.msg ? e.msg : '% ' + e.message); return false; }
    if (!['user', 'exec'].includes(mode) && !this.replay) { this.dirty = true; if (typeof netChanged === 'function') netChanged(); }
    return true;
  }
  help(line) {
    if (this.sub) return this.sub.help(line);
    cmdLog(this, this.prompt(), line + '?', ''); // PT logs "?" too, unresolved
    const sp = /\s$/.test(line) || line === '';
    let mode = TREE_OF[this.mode], body = line;
    if (!['user', 'exec'].includes(this.mode) && /^\s*do\s/i.test(line)) { mode = 'exec'; body = line.replace(/^\s*do\s+/i, ''); }
    else if (!['user', 'exec'].includes(this.mode) && /^\s*no\s/i.test(line)) body = line.replace(/^\s*no\s+/i, '');
    const toks = tokenize(body), part = sp ? undefined : (toks.pop() || {}).t;
    const pre = sp ? body : body.slice(0, body.lastIndexOf(part));
    const r = walk(mode, pre, this.d);
    if (r.err) return "% Invalid input detected at '^' marker.";
    if (part !== undefined) { const l = helpList(r.node, this.d, part); const a = r.node.args.filter(a => a.t === 'IFACE' ? ifTypes(this.d).some(t => t.toLowerCase().startsWith(part.toLowerCase())) : argOk(a.t, part)); if (a.length && a[0].t === 'IFACE') l.push(...ifTypes(this.d).filter(t => t.toLowerCase().startsWith(part.toLowerCase()))); else if (a.length && !l.length) l.push(a[0].t); return l.length ? l.join('  ') : '% Unrecognized command'; }
    const rows = helpList(r.node, this.d); return rows.length ? fmtHelp(rows) : '% Unrecognized command';
  }
  complete(line) {
    if (this.sub) return this.sub.complete(line);
    const m = line.match(/^(.*?)(\S+)$/); if (!m) return line;
    let mode = TREE_OF[this.mode], pre = m[1];
    if (!['user', 'exec'].includes(this.mode) && /^\s*no\s/i.test(pre)) pre = pre.replace(/^\s*no\s+/i, '');
    if (!['user', 'exec'].includes(this.mode) && /^\s*do\s/i.test(pre)) { mode = 'exec'; pre = pre.replace(/^\s*do\s+/i, ''); }
    const r = walk(mode, pre, this.d); if (r.err) return line;
    const c = [...r.node.kw.keys()].filter(k => k.startsWith(m[2].toLowerCase()));
    if (r.node.args.some(a => a.t === 'IFACE')) { const t = ifTypes(this.d).filter(t => t.toLowerCase().startsWith(m[2].toLowerCase())); if (t.length === 1 && !c.length) return m[1] + t[0]; }
    const ifm = r.node.args.some(a => a.t === 'IFACE') && m[2].match(/^([a-z]+)([\d/.]+)$/i);
    if (ifm) { const n = ifResolve(this.d, m[2]); if (n) return m[1] + n; }
    return c.length === 1 ? m[1] + c[0] + ' ' : line;
  }
  enterConfig() { this.mode = 'config'; this.ctx = {}; }
  endConfig() { this.mode = 'exec'; this.ctx = {}; if (!this.replay) { const msg = '%SYS-5-CONFIG_I: Configured from console by ' + (this.via === 'console' ? 'console' : 'vty0'); deferLog(() => this.p(msg)); } }
}
// shared helpers for commands
const pwShow = (d, pw) => d.cfg.pwEnc ? '7 ' + type7(pw) : pw;
const parsePw = (a, i = 0) => a.length > i + 1 && (a[i] === '7' || a[i] === 7) ? untype7(a[i + 1]) : a.length > i + 1 && (a[i] === '0' || a[i] === 0) ? a[i + 1] : a[i];
function confIf(s, names) {
  const d = s.d;
  for (const n of names) {
    if (!ifByName(d, n)) {
      if (/^Loopback\d+$/.test(n) || (/^Vlan\d+$/.test(n) && isIos(d)) || (/^Port-channel\d+$/.test(n) && isSw(d)) || (/^(Tunnel|Virtual-Template)\d+$/.test(n) && d.kind === 'router') || (/\.\d+$/.test(n) && portOf(d, n.split('.')[0]))) addVif(d, n);
      else throw new Error('Invalid interface type and number');
    }
  }
  s.ctx = { ifs: names };
  s.mode = names.length > 1 || s.rangeMode ? 'range' : /\./.test(names[0]) ? 'subif' : 'if';
  s.rangeMode = false;
}
const curIfs = s => s.ctx.ifs.flatMap(n => [ifByName(s.d, n), ...(/^Port-channel/.test(n) ? poMembers(s.d, n) : [])]); // ponytail: every Port-channel command also lands on its members, IOS skips a few (description)
function expandRange(d, spec) {
  const out = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^([a-z-]+)\s*([\d/]*?)(\d+)\s*(?:-\s*(\d+))?$/i);
    if (!m) throw new Error('Invalid interface range');
    const t = ifResolve(d, m[1] + m[2] + m[3]); if (!t) throw new Error('Invalid interface range');
    const base = t.slice(0, t.length - m[3].length);
    for (let i = +m[3]; i <= +(m[4] || m[3]); i++) { if (!ifByName(d, base + i) && !/^Vlan/.test(base)) throw new Error('Invalid interface range'); out.push(base + i); }
  }
  return out;
}
const vtyRange = (d, a, b = a) => { const v = d.cfg.lines.vty; while (v.length <= b) v.push({ login: true }); return v.slice(a, b + 1); };
