// ---- net.js: convergence (STP, L2 domains, OSPF/EIGRP/RIP, routing tables) and the packet path (ARP, ACL, NAT, ping, traceroute, telnet)
// Everything is recomputed from scratch after each change: the network converges instantly, timers are cosmetic.
const NET = { dirty: true, timer: null, dom: new Map(), times: new Map() };
function netChanged() { NET.dirty = true; if (!NET.timer) NET.timer = setTimeout(converge, 30); }
function fresh() { for (let i = 0; NET.dirty && i < 4; i++) converge(); }
const on = d => d.power !== false;
const up = (d, p) => on(d) && ifStatus(d, p)[1] === 'up';
const routing = d => (d.kind === 'router' || d.kind === 'mls') && d.cfg.ipRouting;
const isL3 = (d, p) => isHost(d) || !isL2(d) || p.virtual || p.sw.routed;
const l3ifs = d => ifaces(d).filter(p => p.ip && isL3(d, p) && up(d, p));
const wmask = w => n2ip(~ip2n(w) >>> 0);
const bwOf = p => p.bw || portBw(p.parent || p.name);
const dlyOf = p => p.delay ? p.delay * 10 : portDelay(p.parent || p.name);
const since = (k, now) => { if (!NET.times.has(k)) NET.times.set(k, now); return NET.times.get(k); };
function devLog(d, msg) { if (!isIos(d)) return; if (d.cons) for (const s of d.cons) s.log('\n' + msg);
  (d.logBuf = d.logBuf || []).push(msg); if (d.logBuf.length > 100) d.logBuf.shift(); (NET.slog = NET.slog || []).push([d, msg]); }
// one UDP request with one retry (the first packet can die on ARP, as in PT)
const udpTo = (d, ip, dp, pr = 'udp') => { const r = echo(d, ip, ++pingSeq, pr, dp); return r.c === '!' ? r : echo(d, ip, ++pingSeq, pr, dp); };
// AAA login: "aaa new-model" + "aaa authentication login default|LIST methods" (line: "login authentication LIST")
// ponytail: login authentication only (no enable/exec authorization, accounting); servers only in the "radius-server host"/"tacacs-server host" form
function aaaMethods(d, L, con) {
  if (!xl(d, /^aaa new-model$/).length) return null;
  const n = /^authentication /.test(L.login) ? L.login.slice(15) : 'default', m = xl(d, /^aaa authentication login (\S+) (.+)$/).find(m => m[1] === n);
  return m ? m[2].split(' ').filter(x => x !== 'group') : con ? [] : ['local']; // no list: console open, vty local
}
// a method that answers decides; an unreachable server, wrong key or missing client entry falls through to the next method
function aaaCheck(d, ms, u, pw, L) {
  for (const m of ms) {
    if (m === 'none') return true;
    if (m === 'line') return !!L && pw === L.pw;
    if (m === 'local' || m === 'local-case') { const x = d.cfg.users.find(x => x.name === u); return !!x && (x.secret ? md5crypt(pw) === x.secret : x.pw === pw); }
    if (m !== 'radius' && m !== 'tacacs+') continue;
    const t = m === 'radius' ? 'radius' : 'tacacs', gk = (xl(d, new RegExp(`^${t}-server key (\\S+)`))[0] || [])[1];
    for (const [, ip, k] of xl(d, new RegExp(`^${t}-server host (\\d+\\.\\d+\\.\\d+\\.\\d+)(?:.* key (?:\\d )?(\\S+))?`))) {
      const r = t === 'radius' ? udpTo(d, ip, 1645) : udpTo(d, ip, 49, 'tcp'), a = r.c === '!' && r.t.kind === 'server' && r.t.svc.aaa;
      const c = a && a.on && a.clients.find(c => c.ip === srcIp(d, ip) && c.type.toLowerCase().startsWith(t) && c.key === (k || gk));
      if (c) return a.users.some(x => x.name === u && x.pw === pw);
    }
  }
  return false;
}
// syslog: queued messages go to every "logging A.B.C.D" host that answers on udp/514 with Syslog on (sent after converge, when routes exist)
function syslogRun() {
  const q = NET.slog || []; NET.slog = [];
  for (const [d, msg] of q) for (const [, ip] of xl(d, /^logging (?:host )?(\d+\.\d+\.\d+\.\d+)$/)) {
    const r = udpTo(d, ip, 514), sv = r.c === '!' && r.t.kind === 'server' && r.t.svc.syslog;
    if (sv && sv.on) sv.msgs.push({ t: showClock(d), host: srcIp(d, ip), msg }); }
}
// NTP client: the first "ntp server" that answers on udp/123 (Server-PT with NTP on, or IOS with "ntp master") sets the clock
function ntpSync(d) {
  for (const [, ip] of xl(d, /^ntp server (\d+\.\d+\.\d+\.\d+)/)) {
    const r = udpTo(d, ip, 123), t = r.t, m = r.c === '!' && xl(t, /^ntp master ?(\d*)/)[0];
    if (r.c === '!' && (t.kind === 'server' ? t.svc.ntp.on : m)) { d.clockOff = (t.kind === 'server' ? Date.now() : +devNow(t)) - Date.now(); return { ip, st: m ? +m[1] || 8 : 1 }; }
  }
  return null;
}
function hostSync(d) { const p = d.ports[0]; if (p) { p.ip = d.host.ip || null; p.mask = d.host.mask || null; } }

// ---- spanning tree (PVST, per VLAN; 802.1D roles, no timers)
const bid = (d, v) => String((d.cfg.stpPrio[v] ?? 32768) + v).padStart(5, '0') + ' ' + d.mac.toLowerCase();
const stpCost = p => { const b = portBw(p.name); return b >= 1e7 ? 2 : b >= 1e6 ? 4 : b >= 1e5 ? 19 : 100; };
const vcmp = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; };
// ---- EtherChannel: a member bundles when its peer member runs a matching mode; only the lead link (lowest link key, same on both ends) carries STP and frames
// ponytail: no load balancing, no L3 Port-channel, no aggregated STP cost, no err-disable on mismatch
const CHAN_OK = { on: ['on'], active: ['active', 'passive'], passive: ['active'], desirable: ['desirable', 'auto'], auto: ['desirable'] };
function bundled(d, p) { const pe = p.chan && up(d, p) && peerOf(d, p); return !!(pe && pe.port && pe.port.chan && CHAN_OK[p.chan.mode].includes(pe.port.chan.mode)); }
const lkey = (d, p) => { const pe = peerOf(d, p); return [d.id + '|' + p.name, pe.dev.id + '|' + pe.port.name].sort().join(); };
const chanLead = (d, p) => d.ports.filter(q => q.chan && q.chan.g === p.chan.g && bundled(d, q)).reduce((a, q) => lkey(d, q) < lkey(d, a) ? q : a);
const inVlan = (d, p, v) => !p.virtual && !p.sw.routed && up(d, p) && (!p.chan || !bundled(d, p) || chanLead(d, p) === p) && (trunkOper(d, p) ? vlanOnTrunk(p, v) : p.sw.vlan === v);
// ---- VTP: switches joined by operational trunks exchange adverts; per domain+password the highest revision hands its VLANs to lower ones
// ponytail: transparent and foreign-domain switches relay every advert, a NULL domain is never learned from a neighbour
function vtpRun() {
  const S = W.devs.filter(d => isSw(d) && on(d)), seen = new Set();
  for (const d0 of S) { if (seen.has(d0)) continue;
    const comp = [], q = [d0]; seen.add(d0);
    while (q.length) { const d = q.shift(); comp.push(d);
      d.ports.forEach(p => { const pe = up(d, p) && trunkOper(d, p) && peerOf(d, p); if (pe && pe.port && S.includes(pe.dev) && !seen.has(pe.dev)) { seen.add(pe.dev); q.push(pe.dev); } }); }
    const g = {}; comp.filter(d => d.cfg.vtp.mode !== 'transparent' && d.cfg.vtp.domain).forEach(d => (g[d.cfg.vtp.domain + '\0' + d.cfg.vtp.pw] ||= []).push(d));
    Object.values(g).forEach(ds => { const b = ds.reduce((a, d) => d.cfg.vtp.rev > a.cfg.vtp.rev ? d : a).cfg;
      ds.forEach(d => { if (d.cfg.vtp.rev < b.vtp.rev) { d.cfg.vlans = { ...b.vlans }; Object.assign(d.cfg.vtp, { rev: b.vtp.rev, upd: b.vtp.upd, ts: b.vtp.ts }); } }); });
  }
}
function stpRun() {
  const B = W.devs.filter(d => isL2(d) && on(d)), vl = new Set();
  B.forEach(d => { d.rt.stp = {}; Object.keys(d.cfg.vlans).forEach(v => vl.add(+v)); });
  for (const v of vl) {
    const S = B.filter(d => d.cfg.vlans[v] && d.ports.some(p => inVlan(d, p, v)));
    const pid = (d, p) => d.ports.indexOf(p) + 1, peer = (d, p) => { const pe = peerOf(d, p); return pe && S.includes(pe.dev) && inVlan(pe.dev, pe.port, v) ? pe : null; };
    let best = new Map(S.map(d => [d, { vec: [bid(d, v), 0, bid(d, v), 0, 0], port: null }]));
    for (let i = 0; i < S.length + 2; i++) { // ponytail: synchronous Bellman-Ford over BPDUs, O(rounds*ports); fine for lab sizes
      const nb = new Map(); let ch = false;
      for (const d of S) {
        let b = { vec: [bid(d, v), 0, bid(d, v), 0, 0], port: null };
        for (const p of d.ports) { const pe = inVlan(d, p, v) && peer(d, p); if (!pe) continue;
          const o = best.get(pe.dev).vec, c = { vec: [o[0], o[1] + stpCost(p), bid(pe.dev, v), pid(pe.dev, pe.port), pid(d, p)], port: p };
          if (vcmp(c.vec, b.vec) < 0) b = c; }
        nb.set(d, b); if (vcmp(b.vec, best.get(d).vec) || b.port !== best.get(d).port) ch = true;
      }
      best = nb; if (!ch) break;
    }
    for (const d of S) {
      const b = best.get(d), ports = {}, me = bid(d, v);
      for (const p of d.ports) { if (!inVlan(d, p, v)) continue;
        let role = 'Desg';
        if (p === b.port) role = 'Root';
        else { const pe = peer(d, p); if (pe) { const o = best.get(pe.dev).vec; if (vcmp([b.vec[0], b.vec[1], me, pid(d, p)], [o[0], o[1], bid(pe.dev, v), pid(pe.dev, pe.port)]) > 0) role = 'Altn'; } }
        ports[p.name] = { role, sts: role === 'Altn' ? 'BLK' : 'FWD', cost: stpCost(p), nbr: pid(d, p) };
      }
      d.rt.stp[v] = { bPrio: +me.slice(0, 5), rootPrio: +b.vec[0].slice(0, 5), rootMac: b.vec[0].slice(6), rootPort: b.port ? b.port.name : null, rootNum: b.port ? pid(d, b.port) : 0, cost: b.vec[1], ports };
    }
  }
}
const stpFwd = (d, p, v) => ((d.rt.stp[v] || {}).ports || {})[p.name]?.sts === 'FWD';

// PPP PAP/CHAP: a side with "ppp authentication pap|chap" checks the peer's credentials against its usernames; failure keeps the line protocol down
// ponytail: first listed method only, no "ppp chap refuse", no AAA method lists for PPP
function pppAuthOk(a, ap, b, bp) {
  const m = ((ap.extra || []).find(l => /^ppp authentication /.test(l)) || '').split(' ')[2]; if (!m) return true;
  const ln = (p, re) => (p.extra || []).map(l => l.match(re)).find(Boolean) || [];
  const chk = (u, pw) => { const x = a.cfg.users.find(x => x.name === u); return !!x && pw != null && (x.secret ? md5crypt(pw) === x.secret : x.pw === pw); };
  if (m === 'pap') { const s = ln(bp, /^ppp pap sent-username (\S+) password (?:0 )?(\S+)$/); return chk(s[1], s[2]); }
  return chk(ln(bp, /^ppp chap hostname (\S+)$/)[1] || b.cfg.hostname, ln(bp, /^ppp chap password (?:0 )?(\S+)$/)[1] ?? (b.cfg.users.find(x => x.name === (ln(ap, /^ppp chap hostname (\S+)$/)[1] || a.cfg.hostname)) || {}).pw);
}
// GRE: the Tunnel line protocol is up when its source is up with an address and the destination is routed outside the tunnel;
// the peer is the tunnel whose source/destination mirror ours.
// ponytail: inner packets skip the outer path (no ACL/NAT/MTU on it), no keepalives, only "tunnel mode gre ip"
function tunEnd(d, p) {
  const v = re => ((p.extra || []).map(l => l.match(re)).find(Boolean) || [])[1], s = v(/^tunnel source (\S+)$/), q = s && (isIp(s) ? ifaces(d).find(x => x.ip === s) : ifByName(d, ifResolve(d, s) || s));
  return { src: q && q !== p && up(d, q) ? q.ip : null, dst: v(/^tunnel destination (\S+)$/) };
}
function greUp(d, p) { const t = tunEnd(d, p), r = t.src && t.dst && lpm(d.rt.routes || [], t.dst); return !!r && r.hops.every(h => h.ifc !== p.name); }
function grePeer(d, p) {
  const t = tunEnd(d, p);
  for (const x of W.devs) if (x !== d && isIos(x) && on(x)) for (const o of ifaces(x)) if (/^Tunnel/.test(o.name)) { const u = tunEnd(x, o); if (u.src === t.dst && u.dst === t.src) return { d: x, p: o }; }
  return null;
}
// ---- L2 broadcast domain of an L3 interface: [{d, p (L3 iface), path: [{d, p ingress, v}]}]
function domain(d, ifc) {
  const key = d.id + '|' + ifc.name; if (NET.dom.has(key)) return NET.dom.get(key);
  if (/^Tunnel/.test(ifc.name)) { const t = up(d, ifc) && grePeer(d, ifc), o = t && up(t.d, t.p) && (t.p.ip || v6on(t.p)) ? [{ d: t.d, p: t.p, path: [] }] : []; NET.dom.set(key, o); return o; }
  const out = [], seen = new Set(), q = [];
  const emit = (x, p, tag, path) => { if (!up(x, p)) return; const pe = peerOf(x, p); if (!pe || !pe.port || !on(pe.dev)) return;
    const k = pe.dev.id + '|' + pe.port.name + '|' + tag; if (!seen.has(k)) { seen.add(k); q.push({ x: pe.dev, p: pe.port, tag, path }); } };
  const flood = (x, v, from, path) => x.ports.forEach(o => { if (o === from || !inVlan(x, o, v) || !stpFwd(x, o, v)) return;
    if (!trunkOper(x, o)) emit(x, o, null, path); else emit(x, o, v === o.sw.native ? null : v, path); });
  if (up(d, ifc)) {
    if (ifc.parent) emit(d, ifByName(d, ifc.parent), ifc.nativeTag ? null : ifc.dot1q, []);
    else if (/^Vlan/.test(ifc.name) && isL2(d)) flood(d, +ifc.name.slice(4), null, []);
    else if (!ifc.virtual) emit(d, ifc, null, []);
  }
  while (q.length) {
    const { x, p, tag, path } = q.shift();
    if (x.kind === 'hub') { x.ports.forEach(o => o !== p && emit(x, o, tag, path)); continue; } // ponytail: hubs are not STP-aware
    if (isL2(x) && !p.sw.routed) {
      const tr = trunkOper(x, p), v = tr ? tag ?? p.sw.native : p.sw.vlan;
      if ((tr && !vlanOnTrunk(p, v)) || (!tr && tag != null && tag !== v) || !x.cfg.vlans[v] || !stpFwd(x, p, v)) continue;
      const path2 = [...path, { d: x, p, v }], svi = ifByName(x, 'Vlan' + v);
      if (svi && (svi.ip || v6on(svi)) && up(x, svi) && !(x === d && svi === ifc)) out.push({ d: x, p: svi, path: path2 });
      flood(x, v, p, path2); continue;
    }
    const ep = tag == null ? (p.ip || v6on(p) || isHost(x) ? p : x.vif.find(s => s.parent === p.name && s.nativeTag)) : x.vif.find(s => s.parent === p.name && s.dot1q === tag && !s.nativeTag);
    if (ep && (ep.ip || v6on(ep) || isHost(x)) && up(x, ep) && !(x === d && ep === ifc) && !out.some(e => e.d === x && e.p === ep)) out.push({ d: x, p: ep, path });
  }
  NET.dom.set(key, out); return out;
}
// MAC learning + port security along a path; false = frame dropped
function learn(path, mac) {
  for (const { d, p, v } of path) {
    const ps = p.sw.ps, M = mac.toUpperCase();
    if (ps && ps.on && !p.errdis) {
      ps.dyn = ps.dyn || [];
      if (!ps.macs.some(m => m.mac === M) && !ps.dyn.includes(M)) {
        if (ps.macs.length + ps.dyn.length < ps.max) { if (ps.sticky) ps.macs.push({ mac: M, sticky: true }); else ps.dyn.push(M); }
        else {
          if (ps.viol !== 'protect') { ps.count = (ps.count || 0) + 1; ps.last = M; }
          if (ps.viol === 'shutdown') { p.errdis = 'psecure-violation'; devLog(d, `%PM-4-ERR_DISABLE: psecure-violation error detected on ${shortIf(p.name)}, putting ${shortIf(p.name)} in err-disable state`); netChanged(); }
          if (ps.viol !== 'protect') devLog(d, `%PORT_SECURITY-2-PSECURE_VIOLATION: Security violation occurred, caused by MAC address ${lmac(mac)} on port ${p.name}.`);
          return false;
        }
      }
    }
    if (p.errdis) return false;
    d.rt.mac.set(v + '|' + M, { mac, vlan: v, port: p.name, type: ps && ps.on ? 'STATIC' : 'DYNAMIC' });
  }
  return true;
}

// ---- distance vector (RIP, EIGRP): synchronous Bellman-Ford with split horizon and classful auto-summary
const major = ip => netOf(ip, classMask(ip));
function dvRun(nodes, add, cmp) {
  const own = n => new Map(n.own.map(e => [e.net + '/' + e.mask, { ...e, hops: [] }]));
  const sig = t => [...t].map(([k, e]) => k + JSON.stringify(e.m) + e.hops.map(h => h.via).join()).join('|');
  let T = new Map(nodes.map(n => [n, own(n)]));
  const advert = (n, q) => {
    const res = new Map();
    for (const e of T.get(n).values()) {
      if (e.hops.some(h => h.ifc === q.name)) continue;
      let net = e.net, mask = e.mask;
      if (n.auto && net !== '0.0.0.0' && major(net) !== major(q.ip)) { net = major(net); mask = classMask(net); }
      const k = net + '/' + mask, o = res.get(k); if (!o || cmp(e.m, o.m) < 0) res.set(k, { net, mask, m: e.m });
    }
    return res.values();
  };
  for (let i = 0; i < nodes.length + 2; i++) {
    const T2 = new Map(); let ch = false;
    for (const n of nodes) {
      const t = own(n);
      for (const a of n.adj) for (const e of advert(a.n, a.q)) {
        const m = add(e.m, a.p); if (m == null) continue;
        const k = e.net + '/' + e.mask, cur = t.get(k), hop = { via: a.q.ip, ifc: a.p.name };
        if (!cur || (cur.hops.length && cmp(m, cur.m) < 0)) { if (!cur || cur.hops.length) t.set(k, { net: e.net, mask: e.mask, m, hops: [hop] }); }
        else if (cur.hops.length && !cmp(m, cur.m) && cur.hops.length < 4 && !cur.hops.some(h => h.via === hop.via)) cur.hops.push(hop);
      }
      T2.set(n, t); if (sig(t) !== sig(T.get(n))) ch = true;
    }
    T = T2; if (!ch) break;
  }
  return T;
}
const ripOn = (d, p) => d.cfg.rip.nets.some(n => inNet(p.ip, n, classMask(n)));
function ripRun(R, dyn) {
  const nodes = R.filter(d => routing(d) && d.cfg.rip).map(d => { const r = d.cfg.rip, ifs = l3ifs(d).filter(p => ripOn(d, p));
    return { d, r, ifs, auto: r.auto || r.ver !== 2, own: [...ifs.map(p => ({ net: netOf(p.ip, p.mask), mask: p.mask, m: 0 })), ...(r.defOrig ? [{ net: '0.0.0.0', mask: '0.0.0.0', m: 0 }] : [])], adj: [] }; });
  for (const n of nodes) for (const p of n.ifs) for (const e of domain(n.d, p)) {
    const o = nodes.find(x => x.d === e.d); if (!o || !o.ifs.includes(e.p) || o.r.passive.includes(e.p.name) || !inNet(e.p.ip, p.ip, p.mask)) continue;
    if (!(n.r.ver ? [n.r.ver] : [1, 2]).includes(o.r.ver || 1)) continue;
    n.adj.push({ p, n: o, q: e.p });
  }
  const T = dvRun(nodes, m => m + 1 > 15 ? null : m + 1, (a, b) => a - b), now = Date.now();
  for (const n of nodes) {
    const t0 = since('rip|' + n.d.id, now), age = { get t() { return t0 + Math.floor((Date.now() - t0) / 30000) * 30000; } };
    for (const e of T.get(n).values()) if (e.hops.length) dyn.get(n.d).push(Object.defineProperty({ code: 'R', net: e.net, mask: e.mask, ad: 120, metric: e.m, hops: e.hops, cand: e.net === '0.0.0.0' && e.mask === '0.0.0.0' }, 't', { get: () => age.t }));
    n.d.rt.ripSrc = [...new Set(n.adj.map(a => a.q.ip))].map(ip => Object.defineProperty({ ip }, 't', { get: () => age.t }));
  }
}
const eigrpOn = (e, p) => e.nets.some(n => inNet(p.ip, n.net, n.wild ? wmask(n.wild) : classMask(n.net)));
const eigrpMetric = m => 256 * (Math.floor(1e7 / m.bw) + Math.floor(m.dly / 10));
function eigrpRun(R, dyn, nbrs) {
  const nodes = R.filter(d => routing(d)).flatMap(d => Object.values(d.cfg.eigrp).map(e => { const ifs = l3ifs(d).filter(p => eigrpOn(e, p));
    return { d, e, ifs, auto: e.auto, own: ifs.map(p => ({ net: netOf(p.ip, p.mask), mask: p.mask, m: { bw: bwOf(p), dly: dlyOf(p) } })), adj: [] }; }));
  for (const n of nodes) for (const p of n.ifs) { if (n.e.passive.includes(p.name)) continue;
    for (const x of domain(n.d, p)) { const o = nodes.find(y => y.d === x.d && y.e.asn === n.e.asn);
      if (o && o.ifs.includes(x.p) && !o.e.passive.includes(x.p.name) && inNet(x.p.ip, p.ip, p.mask)) n.adj.push({ p, n: o, q: x.p }); } }
  const T = dvRun(nodes, (m, p) => ({ bw: Math.min(m.bw, bwOf(p)), dly: m.dly + dlyOf(p) }), (a, b) => eigrpMetric(a) - eigrpMetric(b));
  for (const n of nodes) {
    for (const e of T.get(n).values()) if (e.hops.length) dyn.get(n.d).push({ code: 'D', net: e.net, mask: e.mask, ad: 90, metric: eigrpMetric(e.m), hops: e.hops });
    n.adj.forEach(a => nbrs.get(n.d).push({ proto: 'eigrp', asn: n.e.asn, addr: a.q.ip, ifc: a.p.name, hold: 12 + rnd(3), seq: 4 + rnd(20) }));
  }
}

// ---- OSPFv2 and OSPFv3: adjacencies, DR/BDR, Dijkstra per router
// ponytail: one shared engine; v3 has no default-information originate, no ECMP in routes6 (first hop only), no virtual links
const ospfCost = (r, p) => /^Loop/.test(p.name) ? 1 : p.ospf.cost || Math.max(1, Math.floor(r.refBw * 1000 / bwOf(p)));
const areaN = a => isIp(String(a)) ? ip2n(String(a)) : +a;
const ridN = r => ip2n(r);
const ridPick = d => { const all = ifaces(d).filter(p => p.ip && up(d, p)), lo = all.filter(p => /^Loop/.test(p.name)); return (lo.length ? lo : all).map(p => p.ip).sort((a, b) => ip2n(b) - ip2n(a))[0]; };
const isP2p = (d, p, v6) => serialIf(d, p) || p.extra.includes(`ip${v6 ? 'v6' : ''} ospf network point-to-point`);
// authentication: interface setting beats "area A authentication"; type and key must match on both ends
// ponytail: keys compared as stored lines, so a type-7 encrypted key never matches its plain twin
function ospfAuth(r, p, area) {
  const ex = p.extra, t = ex.find(l => /^ip ospf authentication( |$)/.test(l)), ar = r.extra.map(l => l.match(/^area (\S+) authentication( message-digest)?$/)).find(m => m && areaN(m[1]) === area);
  const ty = t ? (/message-digest/.test(t) ? 2 : /null/.test(t) ? 0 : 1) : ar ? (ar[2] ? 2 : 1) : 0;
  return ty + '|' + (ty ? ex.find(l => l.startsWith(ty === 1 ? 'ip ospf authentication-key ' : 'ip ospf message-digest-key ')) || '' : '');
}
function ospfInst(R, v6) {
  const inst = [];
  for (const d of R.filter(d => routing(d) && (!v6 || d.cfg.ipv6r))) {
    d.rt.ospfRid = d.rt.ospfRid || {}; d.rt.ospf6Rid = d.rt.ospf6Rid || {};
    if (!v6) {
      const used = new Set();
      for (const r of Object.values(d.cfg.ospf)) {
        const ifs = [], rid = r.rid || d.rt.ospfRid[r.pid] || ridPick(d); if (!rid) continue;
        for (const p of l3ifs(d)) { if (used.has(p)) continue; const n = r.nets.find(n => inNet(p.ip, n.net, wmask(n.wild))); if (!n) continue; used.add(p);
          const hello = p.ospf.hello || 10, area = areaN(n.area);
          ifs.push({ p, area, cost: ospfCost(r, p), prio: p.ospf.prio ?? 1, hello, dead: p.ospf.dead || hello * 4, p2p: isP2p(d, p), auth: ospfAuth(r, p, area), addr: p.ip }); }
        d.rt.ospfRid[r.pid] = rid;
        if (ifs.length) inst.push({ d, r, ifs, rid, adj: [] });
      }
      continue;
    }
    const ifl = ifs6(d).flatMap(p => p.extra.map(l => l.match(/^ipv6 ospf (\d+) area (\S+)$/)).filter(Boolean).map(m => ({ p, pid: +m[1], area: areaN(m[2]) })));
    for (const pid of new Set(ifl.map(x => x.pid))) {
      const blk = d.cfg.extra.find(b => b.lines[0] === 'ipv6 router ospf ' + pid), L = blk ? blk.lines.slice(1).map(l => l.trim()) : [], val = (ls, re) => (ls.map(l => l.match(re)).find(Boolean) || [])[1];
      const r = { pid, passive: L.map(l => l.match(/^passive-interface (\S+)$/)).filter(Boolean).map(m => ifResolve(d, m[1])), extra: [] };
      const rid = val(L, /^router-id (\S+)$/) || d.rt.ospf6Rid[pid] || ridPick(d); if (!rid) continue; // IOS: %OSPFv3-4-NORTRID without any IPv4 address
      d.rt.ospf6Rid[pid] = rid;
      const ifs = ifl.filter(x => x.pid === pid).map(({ p, area }) => { const n = re => +val(p.extra, re) || null, hello = n(/^ipv6 ospf hello-interval (\d+)$/) || 10, ll = addrs6(d, p).find(z => z.ll);
        return { p, area, cost: n(/^ipv6 ospf cost (\d+)$/) || (/^Loop/.test(p.name) ? 1 : Math.max(1, Math.floor(100000 / bwOf(p)))), prio: n(/^ipv6 ospf priority (\d+)$/) ?? 1, hello, dead: n(/^ipv6 ospf dead-interval (\d+)$/) || hello * 4, p2p: isP2p(d, p, true), auth: '', addr: ll && ll.a }; });
      inst.push({ d, r, ifs, rid, adj: [] });
    }
  }
  return inst;
}
function ospfRun(R, dyn, nbrs, v6) {
  const inst = ospfInst(R, v6), key = v6 ? 'ospf6If' : 'ospfIf';
  R.forEach(d => { d.rt[key] = []; });
  for (const I of inst) for (const x of I.ifs) {
    if (I.r.passive.includes(x.p.name) || /^Loop/.test(x.p.name)) continue;
    for (const e of domain(I.d, x.p)) {
      const J = inst.find(j => j.d === e.d && j.ifs.some(y => y.p === e.p)), y = J && J.ifs.find(y => y.p === e.p);
      if (!J || J.r.passive.includes(y.p.name) || y.area !== x.area || x.hello !== y.hello || x.dead !== y.dead || x.auth !== y.auth || J.rid === I.rid) continue;
      if (!v6 && (y.p.mask !== x.p.mask || !inNet(y.p.ip, x.p.ip, x.p.mask))) continue;
      I.adj.push({ x, J, y });
    }
  }
  for (const I of inst) {
    // neighbor table and interface state with DR/BDR per segment
    for (const x of I.ifs) {
      const as = I.adj.filter(a => a.x === x), lo = /^Loop/.test(x.p.name);
      const cands = [...(x.prio ? [{ rid: I.rid, pr: x.prio, ip: x.addr }] : []), ...as.filter(a => a.y.prio).map(a => ({ rid: a.J.rid, pr: a.y.prio, ip: a.y.addr }))].sort((a, b) => b.pr - a.pr || ridN(b.rid) - ridN(a.rid));
      const dr = cands[0], bdr = cands[1], iAm = I.rid === dr?.rid || I.rid === bdr?.rid;
      const st = lo ? 'LOOP' : x.p2p ? 'P2P' : I.rid === dr?.rid ? 'DR' : I.rid === bdr?.rid ? 'BDR' : 'DROTH';
      I.d.rt[key].push({ ifc: x.p.name, pid: I.r.pid, rid: I.rid, area: x.area, cost: x.cost, state: st, prio: x.prio, hello: x.hello, dead: x.dead, p2p: x.p2p, lo, dr: !x.p2p && dr, bdr: !x.p2p && bdr, auth: +x.auth[0],
        passive: I.r.passive.includes(x.p.name), nbrs: as.map(a => ({ rid: a.J.rid, role: x.p2p ? '' : a.J.rid === dr?.rid ? 'Designated Router' : a.J.rid === bdr?.rid ? 'Backup Designated Router' : '', full: x.p2p || iAm || a.J.rid === dr?.rid || a.J.rid === bdr?.rid })) });
      for (const a of as) {
        const s = x.p2p ? 'FULL/  -' : a.J.rid === dr?.rid ? 'FULL/DR' : a.J.rid === bdr?.rid ? 'FULL/BDR' : iAm ? 'FULL/DROTHER' : '2WAY/DROTHER';
        nbrs.get(I.d).push({ proto: v6 ? 'ospf6' : 'ospf', pid: I.r.pid, rid: a.J.rid, prio: x.p2p ? 0 : a.y.prio, state: s, dead: x.dead - 4, addr: v6 ? n2ip6(a.y.addr) : a.y.addr, ifc: x.p.name, ifId: a.J.d.ports.indexOf(a.y.p) + 1 });
      }
    }
    // Dijkstra over OSPF routers; first hops carried along (ECMP up to 4)
    const dist = new Map([[I, 0]]), first = new Map([[I, []]]), done = new Set();
    for (;;) {
      let u = null; for (const [n, dd] of dist) if (!done.has(n) && (!u || dd < dist.get(u))) u = n;
      if (!u) break; done.add(u);
      for (const a of u.adj) {
        const nd = dist.get(u) + a.x.cost, fh = u === I ? [{ via: a.y.addr, ifc: a.x.p.name }] : first.get(u);
        if (!dist.has(a.J) || nd < dist.get(a.J)) { dist.set(a.J, nd); first.set(a.J, [...fh]); }
        else if (nd === dist.get(a.J)) { const f = first.get(a.J); fh.forEach(h => f.length < 4 && !f.some(g => g.via === h.via && g.ifc === h.ifc) && f.push(h)); }
      }
    }
    const areas = new Set(I.ifs.map(x => x.area)), pf = new Map();
    for (const [J, dj] of dist) {
      if (J === I) continue;
      const hops = first.get(J);
      for (const y of J.ifs) {
        const lo = /^Loop/.test(y.p.name), m = dj + y.cost, ia = !areas.has(y.area);
        if (v6) { for (const z of addrs6(J.d, y.p)) if (!z.ll) { const a = lo ? z.a : z.a & mask6(z.len), len = lo ? 128 : z.len, k = a + '/' + len, o = pf.get(k);
          if (!o || m < o.metric) pf.set(k, { code: ia ? 'OI' : 'O', a, len, ad: 110, metric: m, ifc: hops[0].ifc, nh: hops[0].via, via: n2ip6(hops[0].via), withIf: true }); } continue; }
        const net = lo ? y.p.ip : netOf(y.p.ip, y.p.mask), mask = lo ? '255.255.255.255' : y.p.mask, k = net + '/' + mask, o = pf.get(k);
        if (!o || m < o.metric) pf.set(k, { code: ia ? 'O IA' : 'O', net, mask, ad: 110, metric: m, hops: [...hops] });
        else if (m === o.metric) hops.forEach(h => o.hops.length < 4 && !o.hops.some(g => g.via === h.via) && o.hops.push(h));
      }
      if (!v6 && J.r.defOrig && J.d.cfg.routes.some(r => r.net === '0.0.0.0' && r.mask === '0.0.0.0') && !pf.has('0.0.0.0/0.0.0.0')) pf.set('0.0.0.0/0.0.0.0', { code: 'O*E2', net: '0.0.0.0', mask: '0.0.0.0', ad: 110, metric: 1, hops: [...hops] });
    }
    dyn.get(I.d).push(...pf.values());
  }
}

// ---- routing table: connected, local, static (recursive), dynamic; lowest AD wins
function lpm(rs, ip) { let b = null; for (const r of rs) if (r.code !== 'L' && inNet(ip, r.net, r.mask) && (!b || mask2len(r.mask) > mask2len(b.mask) || (r.mask === b.mask && r.ad < b.ad))) b = r; return b; }
function buildRoutes(d, dyn) {
  const conn = [];
  for (const p of l3ifs(d)) for (const [ip, m] of [[p.ip, p.mask], ...p.sec]) {
    conn.push({ code: 'C', net: netOf(ip, m), mask: m, ad: 0, metric: 0, hops: [{ ifc: p.name }] });
    if (m !== '255.255.255.255') conn.push({ code: 'L', net: ip, mask: '255.255.255.255', ad: 0, metric: 0, hops: [{ ifc: p.name }] });
  }
  if (!routing(d)) return conn;
  let st = [];
  for (let pass = 0; pass < 3; pass++) {
    const base = [...conn, ...dyn, ...st]; st = [];
    for (const r of d.cfg.routes) {
      let hop = null;
      if (!isIp(r.via)) { const p = ifByName(d, r.via); if (p && up(d, p)) hop = { ifc: p.name }; }
      else { const b = lpm(base.filter(x => !(x.code === 'S' && x.net === r.net && x.mask === r.mask)), r.via); const h = b && b.hops[0];
        if (h) hop = { via: r.via, ifc: h.ifc, nh: b.code === 'C' || !h.via ? r.via : h.nh || h.via }; }
      if (hop) st.push({ code: 'S', net: r.net, mask: r.mask, ad: r.ad, metric: 0, hops: [hop], cand: r.net === '0.0.0.0' && r.mask === '0.0.0.0' });
    }
  }
  const best = new Map();
  for (const r of [...conn, ...st, ...dyn]) {
    const k = r.net + '/' + r.mask, b = best.get(k);
    if (!b || r.ad < b.ad) best.set(k, { ...r, hops: [...r.hops] });
    else if (r.ad === b.ad && r.code === 'S' && b.code === 'S') b.hops.push(...r.hops);
  }
  return [...best.values()];
}

// ---- converge: STP, neighbors, routes, logs
function converge() {
  clearTimeout(NET.timer); NET.timer = null; NET.dirty = false; NET.dom = new Map();
  const now = Date.now(), R = W.devs.filter(d => isIos(d) && on(d));
  W.devs.filter(isHost).forEach(hostSync);
  vtpRun(); stpRun(); NET.dom = new Map();
  // link state logs
  for (const d of W.devs.filter(isIos)) {
    d.rt.st = d.rt.st || {};
    for (const p of ifaces(d)) {
      const [l1, p1] = ifStatus(d, p), old = d.rt.st[p.name]; d.rt.st[p.name] = l1 + '/' + p1;
      if (old === undefined || !on(d)) continue; const [l0, p0] = old.split('/');
      if (l0 !== l1) devLog(d, l0 === 'administratively down' || l1 === 'administratively down' ? `%LINK-5-CHANGED: Interface ${p.name}, changed state to ${l1}` : `%LINK-3-UPDOWN: Interface ${p.name}, changed state to ${l1}`);
      if (p0 !== p1) devLog(d, `%LINEPROTO-5-UPDOWN: Line protocol on Interface ${p.name}, changed state to ${p1}`);
    }
  }
  hsrpRun(now);
  const dyn = new Map(W.devs.map(d => [d, []])), nbrs = new Map(W.devs.map(d => [d, []])), dyn6 = new Map(W.devs.map(d => [d, []]));
  ospfRun(R, dyn, nbrs); ospfRun(R, dyn6, nbrs, true); eigrpRun(R, dyn, nbrs); ripRun(R, dyn);
  for (const d of W.devs.filter(isIos)) {
    const old = new Map((d.rt.nbrs || []).map(n => [n.proto + n.addr + n.ifc, n])), nw = nbrs.get(d), v15 = ios15(d);
    for (const n of nw) { const o = old.get(n.proto + n.addr + n.ifc); n.up = o ? o.up : now; old.delete(n.proto + n.addr + n.ifc);
      if (o && (!/^ospf/.test(o.proto) || o.state.startsWith('FULL') || !n.state.startsWith('FULL'))) continue;
      if (/^ospf/.test(n.proto)) { if (n.state.startsWith('FULL')) devLog(d, `%OSPF${n.proto === 'ospf6' ? 'v3' : ''}-5-ADJCHG: Process ${n.pid}, Nbr ${n.rid} on ${n.ifc} from LOADING to FULL, Loading Done`); }
      else devLog(d, `%DUAL-5-NBRCHANGE: ${v15 ? 'EIGRP-IPv4' : 'IP-EIGRP(0)'} ${n.asn}: Neighbor ${n.addr} (${n.ifc}) is up: new adjacency`); }
    for (const o of old.values()) {
      if (/^ospf/.test(o.proto)) { if (o.state.startsWith('FULL')) devLog(d, `%OSPF${o.proto === 'ospf6' ? 'v3' : ''}-5-ADJCHG: Process ${o.pid}, Nbr ${o.rid} on ${o.ifc} from FULL to DOWN, Neighbor Down: Interface down or detached`); }
      else devLog(d, `%DUAL-5-NBRCHANGE: ${v15 ? 'EIGRP-IPv4' : 'IP-EIGRP(0)'} ${o.asn}: Neighbor ${o.addr} (${o.ifc}) is down: interface down`);
    }
    d.rt.nbrs = nw;
    if (!d.cfg.rip || !routing(d)) d.rt.ripSrc = [];
    const ts = new Map(d.rt.routes.map(r => [r.code + r.net + r.mask, r.t]));
    d.rt.routes6 = on(d) ? routes6(d, dyn6.get(d)) : [];
    d.rt.routes = on(d) ? buildRoutes(d, dyn.get(d)).map(r => (Object.getOwnPropertyDescriptor(r, 't') || (r.t = ts.get(r.code + r.net + r.mask) ?? now), r)) : [];
  }
  if (W.devs.some(d => isIos(d) && on(d) && ifaces(d).some(p => /^Tunnel/.test(p.name) && d.rt.st[p.name] !== ifStatus(d, p).join('/')))) netChanged(); // tunnel state follows the new routes
  // flush state bound to interfaces that went down
  for (const d of W.devs) {
    for (const [ip, e] of d.rt.arp) { const p = ifByName(d, e.ifc); if (!p || !up(d, p) || !p.ip || !inNet(ip, p.ip, p.mask)) d.rt.arp.delete(ip); }
    for (const [k, e] of d.rt.mac) { const p = ifByName(d, e.port); if (!p || !up(d, p)) d.rt.mac.delete(k); }
    d.ports.forEach(p => { if (p.sw && p.sw.ps && !up(d, p)) p.sw.ps.dyn = []; });
  }
  dhcpRun(); syslogRun();
}

// ---- HSRP v1: per group and L2 segment the highest priority (then IP) wins; without preempt the current Active stays.
// ponytail: no hello/hold timers, Speak/Listen sequencing, interface tracking or authentication
const vmac = g => '0000.0C07.AC' + g.toString(16).padStart(2, '0').toUpperCase();
const hsrpAct = (d, p) => Object.values(d.rt.hsrp || {}).filter(h => h.ifc === p.name && h.state === 'Active' && h.vip);
function hsrpRun(now) {
  const seen = new Set();
  for (const d of W.devs.filter(x => isIos(x) && on(x))) for (const p of ifaces(d)) for (const h of p.hsrp || []) {
    if (seen.has(d.id + '|' + p.name + '|' + h.g) || !p.ip || !up(d, p)) continue;
    const grp = [{ d, p, h }, ...domain(d, p).flatMap(e => (e.p.hsrp || []).filter(x => x.g === h.g).map(x => ({ d: e.d, p: e.p, h: x })))];
    const rank = m => m.h.prio * 2 ** 32 + ip2n(m.p.ip), by = grp.sort((x, y) => rank(y) - rank(x)), vip = (grp.find(m => m.h.ip) || { h: {} }).h.ip;
    let act = grp.find(m => (m.d.rt.hsrp || {})[m.p.name + '|' + m.h.g]?.state === 'Active');
    act = act ? by.find(m => m === act || m.h.pre) : by[0];
    const sb = by.find(m => m !== act);
    for (const m of grp) {
      const k = m.p.name + '|' + m.h.g, rt = m.d.rt.hsrp = m.d.rt.hsrp || {}, old = rt[k], st = m === act ? 'Active' : m === sb ? 'Standby' : 'Listen';
      seen.add(m.d.id + '|' + k);
      if ((old ? old.state : 'Speak') !== st && st !== 'Listen') devLog(m.d, `%HSRP-6-STATECHANGE: ${m.p.name} Grp ${m.h.g} state ${old ? old.state : 'Speak'} -> ${st}`);
      rt[k] = { ifc: m.p.name, g: m.h.g, state: st, vip, act: act.p.ip, sb: sb && sb.p.ip, sbPrio: sb && sb.h.prio, t: old && old.state === st ? old.t : now };
    }
  }
  for (const d of W.devs) for (const [k, h] of Object.entries(d.rt.hsrp || {})) if (!seen.has(d.id + '|' + k)) {
    if (h.state !== 'Listen' && on(d)) devLog(d, `%HSRP-6-STATECHANGE: ${h.ifc} Grp ${h.g} state ${h.state} -> Init`); delete d.rt.hsrp[k]; }
}
// ---- data plane
function ownsIp(d, ip) { return (isHost(d) ? d.ports.filter(p => p.ip && up(d, p)) : l3ifs(d)).some(p => p.ip === ip || p.sec.some(s => s[0] === ip) || hsrpAct(d, p).some(h => h.vip === ip)); }
function nextHop(d, dst) {
  if (isIos(d) && routing(d)) {
    const r = lpm(d.rt.routes, dst); if (!r) return null; const h = r.hops[0];
    return { ifc: h.ifc, nh: r.code === 'C' || !h.via ? dst : h.nh || h.via };
  }
  const ifs = isHost(d) ? d.ports.filter(p => p.ip && up(d, p)) : l3ifs(d), c = ip => ifs.find(p => inNet(ip, p.ip, p.mask));
  if (c(dst)) return { ifc: c(dst).name, nh: dst };
  const gw = isHost(d) ? d.host.gw : d.cfg.defGw;
  return gw && c(gw) ? { ifc: c(gw).name, nh: gw } : null;
}
const wm = (a, ip) => !a || ((ip2n(ip) ^ ip2n(a.ip)) & ~ip2n(a.w)) === 0;
const pm = (c, v) => !c || (c.op === 'eq' ? v === c.a : c.op === 'neq' ? v !== c.a : c.op === 'gt' ? v > c.a : c.op === 'lt' ? v < c.a : v >= c.a && v <= c.b);
function aceMatch(r, k) {
  if (r.std) return wm(r.src, k.src);
  if (r.proto !== 'ip' && r.proto !== k.proto) return false;
  if (!wm(r.src, k.src) || !wm(r.dst, k.dst)) return false;
  if ((r.proto === 'tcp' || r.proto === 'udp') && (!pm(r.sp, k.sp) || !pm(r.dp, k.dp) || (r.est && !k.est))) return false;
  return !r.icmp || r.icmp === k.icmp;
}
function aclPermit(d, name, k) {
  const a = name && d.cfg.acls[name]; if (!a) return true;
  for (const r of a.rules) if (r.remark === undefined && aceMatch(r, k)) { r.hits = (r.hits || 0) + 1; return r.act === 'permit'; }
  return false;
}
const natId = (k, dir) => k.proto === 'icmp' ? k.id : dir ? k.dp : k.sp;
function natOut(d, k) {
  const c = d.cfg, st = c.natRules.find(r => r.type === 'static' && r.local === k.src);
  let g = st && st.global;
  if (!g) for (const r of c.natRules) {
    if (r.type !== 'list' || !d.cfg.acls[r.acl] || !aclPermit(d, r.acl, k)) continue;
    if (r.ifc) { const p = ifByName(d, r.ifc); g = p && p.ip; }
    else { const pl = c.natPools[r.pool]; if (!pl) continue;
      const mine = d.rt.nat.find(n => n.il.split(':')[0] === k.src);
      if (r.overload) g = pl.start; else if (mine) g = mine.ig.split(':')[0];
      else for (let n = ip2n(pl.start); n <= ip2n(pl.end); n++) if (!d.rt.nat.some(x => x.ig.split(':')[0] === n2ip(n))) { g = n2ip(n); break; } }
    break;
  }
  if (!g) return;
  const id = natId(k, 0), il = k.src + ':' + id, ol = k.dst + ':' + natId(k, 1);
  if (!d.rt.nat.some(n => n.il === il && n.ol === ol && n.proto === k.proto)) d.rt.nat.push({ proto: k.proto, ig: g + ':' + id, il, ol, og: ol });
  k.src = g;
}
function natIn(d, k) {
  const st = d.cfg.natRules.find(r => r.type === 'static' && r.global === k.dst);
  if (st) { k.dst = st.local; return; }
  const n = d.rt.nat.find(n => n.proto === k.proto && n.ig === k.dst + ':' + natId(k, 1));
  if (n) k.dst = n.il.split(':')[0];
}
// ARP for nh out of ifc; returns the L2 endpoint or null. IOS devices drop the packet that triggered the ARP.
const serialIf = (d, p) => p.media === 'serial' || /^Tunnel/.test(p.name) || (p.parent && ifByName(d, p.parent).media === 'serial');
function arp(d, out, nh) {
  const dom = domain(d, out), e = d.rt.arp.get(nh), now = Date.now();
  if (serialIf(d, out)) return dom[0] || null; // ponytail: HDLC/PPP point-to-point, no ARP
  if (e && e.ifc === out.name) { const t = dom.find(x => (x.p.mac || '').toUpperCase() === (e.mac || '').toUpperCase() || hsrpAct(x.d, x.p).some(h => vmac(h.g) === e.mac)); if (t) return t; d.rt.arp.delete(nh); }
  dom.forEach(x => learn(x.path, out.mac));
  let t = dom.find(x => x.p.ip === nh || x.p.sec.some(s => s[0] === nh) || hsrpAct(x.d, x.p).some(h => h.vip === nh));
  if (!t) t = dom.find(x => isIos(x.d) && routing(x.d) && x.p.ip && !inNet(nh, x.p.ip, x.p.mask) && (r => r && r.hops[0].ifc !== x.p.name)(lpm(x.d.rt.routes, nh))); // proxy ARP
  if (!t) return null;
  const v = hsrpAct(t.d, t.p).find(h => h.vip === nh), tmac = v ? vmac(v.g) : t.p.mac;
  if (t.p.ip && inNet(out.ip, t.p.ip, t.p.mask)) t.d.rt.arp.set(out.ip, { mac: out.mac, ifc: t.p.name, t: now });
  const back = domain(t.d, t.p).find(x => x.d === d && x.p === out); if (back) learn(back.path, tmac);
  d.rt.arp.set(nh, { mac: tmac, ifc: out.name, t: now });
  return isIos(d) ? null : t;
}
const cnt = (p, k, b) => { p.cnt = p.cnt || { inPk: 0, inB: 0, outPk: 0, outB: 0 }; p.cnt[k + 'Pk']++; p.cnt[k + 'B'] += b; };
// walk one packet {src, dst, proto, icmp, id, sp, dp, ttl, est}; returns {res: ok|drop|unreach|ttl, d, from, hops}
function forward(src, k) {
  let d = src, inIfc = null; const hops = [src];
  for (let g = 0; g < 64; g++) {
    if (ownsIp(d, k.dst)) return { res: 'ok', d, ifc: inIfc, hops };
    if (inIfc) {
      if (!isIos(d) || !routing(d)) return { res: 'drop', hops };
      if (k.ttl <= 1) return { res: 'ttl', d, from: inIfc.ip, hops };
      k.ttl--;
    }
    const nh = nextHop(d, k.dst);
    if (!nh) return inIfc ? { res: 'unreach', d, from: inIfc.ip, hops } : { res: 'drop', hops };
    const out = ifByName(d, nh.ifc);
    if (inIfc && !aclPermit(d, out.acl.out, k)) return { res: 'unreach', d, from: inIfc.ip, hops };
    if (inIfc && out.nat === 'outside' && inIfc.nat === 'inside') natOut(d, k);
    const t = arp(d, out, nh.nh); if (!t) return { res: 'drop', hops };
    if (!learn(t.path, out.mac)) return { res: 'drop', hops };
    cnt(out, 'out', 100); cnt(t.p, 'in', 100);
    d = t.d; inIfc = t.p; hops.push(d);
    if (!aclPermit(d, inIfc.acl.in, k)) return { res: 'unreach', d, from: inIfc.ip, hops };
    if (inIfc.nat === 'outside') natIn(d, k);
  }
  return { res: 'drop', hops };
}
const srcIp = (d, dst) => { if (ownsIp(d, dst)) return dst; const nh = nextHop(d, dst), p = nh && ifByName(d, nh.ifc); return p && p.ip; };
const rtt = r => Math.max(0, r.hops.length - 2) + rnd(2);
// one echo: '!' reply, 'U' unreachable came back, '.' timeout
function echo(d, dst, id, proto = 'icmp', dp = 0) {
  fresh();
  const src = srcIp(d, dst); if (!src) return { c: '.' };
  const k = { src, dst, proto, icmp: 'echo', id, sp: 1025 + id, dp, ttl: 255 }, r = forward(d, k);
  if (r.res === 'ok') {
    const back = { src: k.dst, dst: k.src, proto, icmp: 'echo-reply', id, sp: dp, dp: 1025 + id, ttl: isIos(r.d) ? 255 : 128, est: true }, r2 = forward(r.d, back);
    return r2.res === 'ok' && r2.d === d ? { c: '!', t: r.d, ms: rtt(r) + rtt(r2), ttl: back.ttl } : { c: '.' };
  }
  if (r.res === 'unreach' || r.res === 'ttl') { const r2 = forward(r.d, { src: r.from, dst: k.src, proto: 'icmp', icmp: r.res === 'ttl' ? 'time-exceeded' : 'unreachable', id, ttl: 255 });
    if (r2.res === 'ok' && r2.d === d) return { c: r.res === 'ttl' ? 'T' : 'U', from: r.from, ms: rtt(r) + rtt(r2) }; }
  return { c: '.' };
}
let pingSeq = 0;
function pingRun(d, dst, n = 5) {
  const res = [];
  for (let i = 0; i < n; i++) { const e = /:/.test(dst) ? echo6(d, ip6p(dst).a) : echo(d, dst, ++pingSeq); if (isIos(d) && e.c === 'U' && res.length && res[res.length - 1].c === 'U') e.c = '.'; res.push(e); } // IOS rate-limits unreachables: U.U.U
  return res;
}
// TTL-limited probe for traceroute: {c: '!'|'T'|'U'|'.', from}
function probe(d, dst, ttl) {
  fresh();
  const src = srcIp(d, dst); if (!src) return { c: '.' };
  const id = ++pingSeq, k = { src, dst, proto: 'udp', sp: 49152 + id % 1000, dp: 33434 + ttl, id, ttl }, r = forward(d, k);
  if (r.res === 'ok') { const r2 = forward(r.d, { src: k.dst, dst: k.src, proto: 'icmp', icmp: 'unreachable', id, ttl: 255 }); return r2.res === 'ok' && r2.d === d ? { c: '!', from: dst, ms: rtt(r) + rtt(r2) } : { c: '.' }; }
  if (r.res === 'ttl' || r.res === 'unreach') { const r2 = forward(r.d, { src: r.from, dst: k.src, proto: 'icmp', icmp: r.res === 'ttl' ? 'time-exceeded' : 'unreachable', id, ttl: 255 });
    if (r2.res === 'ok' && r2.d === d) return { c: r.res === 'ttl' ? 'T' : 'U', from: r.from, ms: rtt(r) + rtt(r2) }; }
  return { c: '.' };
}
function traceRun(d, dst, max = 30) {
  const rows = [];
  for (let ttl = 1; ttl <= max; ttl++) { const ps = [0, 1, 2].map(() => probe(d, dst, ttl)); rows.push(ps); if (ps.some(p => p.c === '!' || p.c === 'U')) break; }
  return rows;
}

// ---- IPv6: connected + static routes, ping. ponytail: no ND table, SLAAC, DHCPv6, ICMPv6 errors, v6 ACLs, traceroute or RIPng/OSPFv3/EIGRPv6
const v6on = p => !!p.extra && p.extra.some(l => /^ipv6 (address|enable)/.test(l));
// addresses of one interface: [{a, len, ll}], link-local first; [] = IPv6 off. Hosts always have a link-local (EUI-64 of the port MAC)
function addrs6(d, p) {
  const eui = ip6p(eui64(p.mac || d.mac)).a, out = [];
  if (isHost(d)) { if (p !== d.ports[0]) return []; const g = ip6p(d.host.ipv6 || ''); return [{ a: eui, len: 64, ll: true }, ...(g && g.len != null ? [{ a: g.a, len: g.len }] : [])]; }
  let ll = eui, any = false;
  for (const l of p.extra) { const m = l.match(/^ipv6 (?:address (\S+)( link-local| eui-64)?|enable)$/) || l.match(/^ipv6 address (autoconfig|dhcp)\b/); if (!m) continue; any = true; if (!m[1]) continue;
    if (m[1] === 'autoconfig' || m[1] === 'dhcp') { out.push(...(p.auto6 || [])); continue; }
    const v = ip6p(m[1]); if (m[2] === ' link-local') ll = v.a; else out.push({ a: m[2] ? v.a | (eui & ((1n << 64n) - 1n)) : v.a, len: v.len }); }
  return any ? [{ a: ll, len: 64, ll: true }, ...out] : [];
}
const ifs6 = d => (isHost(d) ? d.ports.slice(0, 1) : ifaces(d).filter(p => isL3(d, p))).filter(p => up(d, p));
const owns6 = (d, a) => ifs6(d).some(p => addrs6(d, p).some(x => x.a === a));
function routes6(d, dyn = []) {
  const rs = [], conn = [];
  for (const p of ifs6(d)) for (const x of addrs6(d, p)) if (!x.ll) {
    const net = x.a & mask6(x.len); if (!conn.some(r => r.a === net && r.len === x.len)) conn.push({ code: 'C', a: net, len: x.len, ifc: p.name, ad: 0 });
    rs.push({ code: 'L', a: x.a, len: 128, ifc: p.name, ad: 0 });
  }
  for (const r of d.cfg.routes6) { // ponytail: next-hop resolved over connected routes only, no recursion
    const pf = ip6p(r.pfx), viaIf = /:/.test(r.via) ? null : ifByName(d, r.via), nh = viaIf ? r.nh && ip6p(r.nh).a : ip6p(r.via).a;
    const ifc = viaIf ? up(d, viaIf) && viaIf.name : (conn.find(c => in6(nh, c.a, c.len)) || {}).ifc;
    if (ifc) rs.push({ code: 'S', a: pf.a, len: pf.len, ifc, nh: nh || null, via: viaIf && !r.nh ? null : n2ip6(nh), withIf: !!viaIf, ad: r.ad });
  }
  for (const p of ifs6(d)) if (p.def6) rs.push({ code: 'ND', a: 0n, len: 0, ifc: p.name, nh: p.def6, via: n2ip6(p.def6), withIf: true, ad: 2 }); // ipv6 address autoconfig default
  rs.push(...dyn.filter(r => !conn.some(c => c.a === r.a && c.len === r.len)));
  return [...conn, ...rs].sort((x, y) => x.a < y.a ? -1 : x.a > y.a ? 1 : x.len - y.len);
}
const lpm6 = (rs, a) => rs.filter(r => r.code !== 'L' && in6(a, r.a, r.len)).reduce((b, r) => !b || r.len > b.len || (r.len === b.len && r.ad < b.ad) ? r : b, null);
function nextHop6(d, dst) {
  if (isIos(d)) { const r = lpm6(d.rt.routes6 || [], dst); return r && { ifc: r.ifc, nh: r.nh ?? dst }; }
  const p = ifs6(d)[0], A = p ? addrs6(d, p) : [];
  if (A.some(x => in6(dst, x.a, x.len))) return { ifc: p.name, nh: dst };
  const gw = ip6p(d.host.gw6 || ''); return gw && A.length ? { ifc: p.name, nh: gw.a } : null;
}
function forward6(src, dst) {
  let d = src, inIfc = null; const hops = [src];
  for (let g = 0; g < 64; g++) {
    if (owns6(d, dst)) return { res: 'ok', d, hops };
    if (inIfc && !(isIos(d) && d.cfg.ipv6r)) return { res: 'drop', hops };
    const nh = nextHop6(d, dst), out = nh && ifByName(d, nh.ifc), dom = out ? domain(d, out) : [];
    const t = out && serialIf(d, out) ? dom[0] : dom.find(x => addrs6(x.d, x.p).some(y => y.a === nh.nh));
    if (!t || !learn(t.path, out.mac || d.mac)) return { res: 'drop', hops };
    cnt(out, 'out', 100); cnt(t.p, 'in', 100); d = t.d; inIfc = t.p; hops.push(d);
  }
  return { res: 'drop', hops };
}
function echo6(d, dst) {
  fresh();
  const nh = !owns6(d, dst) && nextHop6(d, dst), A = nh ? addrs6(d, ifByName(d, nh.ifc)) : [], src = nh ? (A.find(x => !x.ll && !in6(dst, 0xfe80n << 112n, 10)) || A[0] || {}).a : dst;
  if (src == null) return { c: '.' };
  const r = forward6(d, dst), r2 = r.res === 'ok' && forward6(r.d, src);
  return r2 && r2.res === 'ok' && r2.d === d ? { c: '!', t: r.d, ms: rtt(r) + rtt(r2), ttl: isIos(r.d) ? 64 : 128 } : { c: '.' }; // ponytail: hop limit 64/128 not checked against PT
}

// ---- IOS CLI: ping, traceroute, telnet/ssh
function badHost(s, t) { if (s.d.cfg && s.d.cfg.domainLookup) s.p(`Translating "${t}"...domain server (255.255.255.255)`); s.p('% Unrecognized host or address, or protocol not running.\n'); }
function cliPing(s, t) {
  if (!isIp(t)) { const v = ip6p(t); if (!v || v.len != null) return badHost(s, t); t = n2ip6(v.a); }
  const r = pingRun(s.d, t, 5), ok = r.filter(e => e.c === '!'), ms = ok.map(e => e.ms);
  s.p(`\nType escape sequence to abort.\nSending 5, 100-byte ICMP Echos to ${t}, timeout is 2 seconds:\n${r.map(e => e.c === 'T' ? '.' : e.c).join('')}`);
  s.p(`Success rate is ${ok.length * 20} percent (${ok.length}/5)` + (ok.length ? `, round-trip min/avg/max = ${Math.min(...ms)}/${Math.floor(ms.reduce((a, b) => a + b, 0) / ms.length)}/${Math.max(...ms)} ms` : '') + '\n');
}
function cliTrace(s, t) {
  if (!isIp(t)) return badHost(s, t);
  s.p('Type escape sequence to abort.\nTracing the route to ' + t + '\n');
  traceRun(s.d, t).forEach((ps, i) => {
    const from = (ps.find(p => p.from) || {}).from, cell = p => p.c === '.' ? '*' : p.c === 'U' ? '!H' : p.ms + ' msec';
    s.p(String(i + 1).padStart(3) + ' ' + (from ? from + ' ' : '') + ps.map(cell).join(' ') + ' ');
  });
}
function cliTelnet(s, t, user) {
  const ssh = user !== undefined, port = ssh ? 22 : 23;
  if (!isIp(t)) { if (s.d.cfg && s.d.cfg.domainLookup) s.p(`Translating "${t}"...domain server (255.255.255.255)`); s.p('% Unknown command or computer name, or unable to find computer address'); return; }
  if (!ssh) s.w('Trying ' + t + ' ...');
  let r = null; for (let i = 0; i < 3 && (!r || r.c !== '!'); i++) r = echo(s.d, t, ++pingSeq, 'tcp', port);
  if (r.c !== '!') { s.p(ssh ? '% Connection timed out; remote host not responding' : '\n% Connection timed out; remote host not responding'); return; }
  const td = r.t, L = isIos(td) && td.cfg.lines.vty[0], tr = L && (L.transport || 'all');
  if (!L || (ssh && !td.cfg.rsa) || !(tr === 'all' || tr.split(' ').includes(ssh ? 'ssh' : 'telnet'))) { s.p((ssh ? '' : '\n') + '% Connection refused by remote host'); return; }
  const sub = new Session(td, s.out, ssh ? 'ssh' : 'telnet');
  sub.onClose = () => { s.sub = null; s.p(`\n[Connection to ${t} closed by foreign host]`); };
  if (!ssh) { s.p('Open'); s.sub = sub; return sub.start(); }
  let n = 0; s.sub = sub;
  const ask = () => sub.question('Password: ', pw => {
    if (aaaCheck(td, aaaMethods(td, L) || ['local'], user, pw, L)) { sub.user = user; return sub.start(); }
    sub.p('% Login invalid\n'); if (++n < 3) ask(); else sub.closed();
  }, true);
  ask();
}
