// sturqnet host side: DHCP client/server/relay, DNS, HTTP and the PC/Server command prompt
// ---- DHCP: lease from a router pool or Server-PT in the broadcast domain, or relayed via ip helper-address
const APIPA = ip => /^169\.254\./.test(ip || '');
function* poolIps(net, mask, excl = []) { const n = ip2n(net), b = (n | ~ip2n(mask)) >>> 0; for (let i = n + 1; i < b; i++) if (!excl.some(([a, z]) => i >= ip2n(a) && i <= ip2n(z))) yield n2ip(i); }
// ponytail: conflict detection = any statically configured address in the topology; IOS pings, PT checks the same table
const taken = () => new Set(W.devs.flatMap(d => [...d.ports, ...(d.vif || [])].map(p => p.ip).filter(Boolean)));
function lease(srv, mac, ips, pool) {
  srv.rt.leases = srv.rt.leases || [];
  const old = srv.rt.leases.find(l => l.mac === mac && l.pool === pool); if (old) return old.ip;
  const used = taken(); srv.rt.leases.forEach(l => used.add(l.ip));
  for (const ip of ips) if (!used.has(ip)) { srv.rt.leases.push({ ip, mac, pool }); return ip; }
  return null;
}
// gi = relay agent address (null when the server sits in the client's own LAN)
function offer(srv, gi, mac, sid) {
  if (!on(srv)) return null;
  if (isIos(srv)) {
    const pl = gi && Object.values(srv.cfg.pools).find(p => p.net && inNet(gi, p.net, p.mask)); if (!pl) return null;
    const ip = lease(srv, mac, poolIps(pl.net, pl.mask, srv.cfg.dhcpExcl), pl.name);
    return ip && { ip, mask: pl.mask, gw: pl.gw || '', dns: pl.dns || '', srv: sid };
  }
  const c = srv.svc.dhcp; if (srv.kind !== 'server' || !c.on || !isIp(c.start) || !isIp(c.mask) || (gi && !inNet(gi, c.start, c.mask))) return null;
  const s = ip2n(c.start), ips = [...poolIps(netOf(c.start, c.mask), c.mask)].filter(ip => ip2n(ip) >= s && ip2n(ip) < s + (+c.max || 256));
  const ip = lease(srv, mac, ips, c.name);
  return ip && { ip, mask: c.mask, gw: c.gw === '0.0.0.0' ? '' : c.gw, dns: c.dns === '0.0.0.0' ? '' : c.dns, srv: srv.host.ip };
}
// DHCP snooping: switches on the path with "ip dhcp snooping" + "ip dhcp snooping vlan V" drop offers that enter on an untrusted port
// ponytail: no option 82 insertion, no rate limits; a hub between two hops skips the check
const snoopOn = (x, v) => xl(x, /^ip dhcp snooping$/).length && xl(x, /^ip dhcp snooping vlan (.+)$/).some(m => { try { return vlanList(m[1]).includes(v); } catch (e) { return false; } });
function snoopPass(e) {
  const sw = e.path.filter(h => snoopOn(h.d, h.v));
  if (!sw.length) return null;
  const to = (h, i) => { const nx = e.path[i + 1], tp = nx ? nx.p : e.p.parent ? ifByName(e.d, e.p.parent) : e.p, td = nx ? nx.d : e.d; return td === h.d ? null : h.d.ports.find(o => { const pe = peerOf(h.d, o); return pe && pe.dev === td && pe.port === tp; }); };
  for (const h of sw) { const o = to(h, e.path.indexOf(h)); if (o && !(o.extra || []).includes('ip dhcp snooping trust')) return false; }
  return sw;
}
function dhcpGet(d, p) {
  if (!up(d, p)) return null;
  for (const e of domain(d, p)) {
    if (!learn(e.path, p.mac)) continue;
    const sw = snoopPass(e); if (sw === false) continue;
    const bind = o => { if (o && sw) for (const h of sw) (h.d.rt.snoop = h.d.rt.snoop || new Map()).set(p.mac, { mac: p.mac, ip: o.ip, v: h.v, port: h.p.name }); return o; };
    if (isHost(e.d)) { const o = e.p.ip && offer(e.d, null, p.mac); if (o) return bind(o); continue; }
    if (!e.p.ip) continue; const o = offer(e.d, e.p.ip, p.mac, e.p.ip); if (o) return bind(o);
    for (const h of e.p.helper || []) { const r = udpTo(e.d, h, 67), o2 = r.c === '!' && offer(r.t, e.p.ip, p.mac, h); if (o2) return bind(o2); }
  }
  return null;
}
function dhcpHost(d) {
  const h = d.host, p = d.ports[0], o = p && dhcpGet(d, p);
  if (o) Object.assign(h, { ip: o.ip, mask: o.mask, gw: o.gw, dns: o.dns, dhcpSrv: o.srv });
  else if (!APIPA(h.ip)) { const m = macHex(p ? p.mac : '000000000000'); Object.assign(h, { ip: `169.254.${parseInt(m.slice(8, 10), 16)}.${parseInt(m.slice(10), 16)}`, mask: '255.255.0.0', gw: '', dns: '', dhcpSrv: '' }); }
  hostSync(d); return !!o;
}
function dhcpRelease(d) { const mac = d.ports[0] && d.ports[0].mac; W.devs.forEach(x => { if (x.rt.leases) x.rt.leases = x.rt.leases.filter(l => l.mac !== mac); }); Object.assign(d.host, { ip: '', mask: '', gw: '', dns: '', dhcpSrv: '', rel: true }); hostSync(d); }
// called from converge(): hosts without a lease and IOS interfaces with "ip address dhcp" ask again
// IPv6 autoconfig: the first router on the LAN with "ipv6 unicast-routing" and IPv6 on the interface sends RAs (unless "ipv6 nd ra suppress")
// SLAAC = RA /64 prefix + EUI-64; DHCPv6 = "ipv6 dhcp server POOL" on that interface, pool "address prefix P/len" (stateful) and "dns-server" (stateful + stateless)
// ponytail: one prefix, no lifetimes, DAD, privacy addresses, DHCPv6 relay or prefix delegation; DHCPv6 hands out the EUI-64 host part too
function ra6(d, p) {
  for (const e of domain(d, p)) {
    const ex = e.p.extra || [];
    if (!isIos(e.d) || !e.d.cfg.ipv6r || ex.some(l => /^ipv6 nd (ra )?suppress/.test(l))) continue;
    const a6 = addrs6(e.d, e.p), g = a6.find(x => !x.ll && x.len === 64), sv = ex.map(l => l.match(/^ipv6 dhcp server (\S+)/)).find(Boolean);
    if (!a6.length) continue;
    const blk = sv && e.d.cfg.extra.find(b => b.lines[0] === 'ipv6 dhcp pool ' + sv[1]), pv = re => blk && (blk.lines.map(l => l.trim().match(re)).find(Boolean) || [])[1];
    return { e, ll: a6[0].a, pfx: g ? g.a & mask6(64) : null, pool: blk && sv[1], apfx: pv(/^address prefix (\S+)/), dns: pv(/^dns-server (\S+)/) };
  }
  return null;
}
// sets the IPv6 address (+ gateway/DNS for hosts) that RA/DHCPv6 give port p of d; returns true on a change
function auto6(d, p, mode) {
  const r = up(d, p) && ra6(d, p), eui = ip6p(eui64(p.mac)).a & ((1n << 64n) - 1n), q = r && r.apfx && ip6p(r.apfx);
  const a = !r ? null : mode === 'auto' ? r.pfx != null && { a: r.pfx | eui, len: 64 } : q && { a: (q.a & mask6(q.len)) | eui, len: q.len };
  if (a && mode === 'dhcp') { const L = r.e.d.rt.leases6 = (r.e.d.rt.leases6 || []).filter(l => l.mac !== p.mac); L.push({ mac: p.mac, a: a.a, ll: ip6p(eui64(p.mac)).a, pool: r.pool, ifc: r.e.p.name }); }
  const v = { ipv6: a ? n2ip6(a.a) + '/' + a.len : '', gw6: r ? n2ip6(r.ll) : '', dns6: r && r.dns && (mode === 'dhcp' || r.pool) ? r.dns : '' };
  if (isHost(d)) { const h = d.host, ch = v.ipv6 !== h.ipv6 || v.gw6 !== h.gw6 || v.dns6 !== (h.dns6 || ''); Object.assign(h, v); return ch; }
  const def = r && p.extra.includes('ipv6 address autoconfig default') ? r.ll : null, k6 = (A, D) => (A || []).map(x => x.a + '/' + x.len).join() + '|' + D, ch = k6(p.auto6, p.def6) !== k6(a ? [a] : [], def);
  p.auto6 = a ? [a] : []; p.def6 = def; return ch;
}
function dhcpRun() {
  let ch = false;
  for (const d of W.devs.filter(on)) {
    if (isHost(d)) { const h = d.host; if (h.dhcp && !h.rel && (!h.ip || APIPA(h.ip)) && dhcpHost(d)) ch = true; if (h.v6mode && d.ports[0] && auto6(d, d.ports[0], h.v6mode)) ch = true; continue; }
    if (isIos(d)) for (const p of ifaces(d)) {
      if (p.dhcpc && !p.ip) { const o = dhcpGet(d, p); if (o) { p.ip = o.ip; p.mask = o.mask; ch = true; } }
      const m = (p.extra || []).map(l => l.match(/^ipv6 address (autoconfig|dhcp)/)).find(Boolean); if (m) ch = auto6(d, p, m[1] === 'dhcp' ? 'dhcp' : 'auto') || ch; else if (p.auto6) { p.auto6 = p.def6 = null; ch = true; }
    }
  }
  if (ch) netChanged();
}

// ---- DNS and HTTP (Server-PT services)
function resolve(d, name) {
  if (isIp(name)) return name;
  const v6 = ip6p(name); if (v6 && v6.len == null) return n2ip6(v6.a);
  const dns = isHost(d) && d.host.dns; if (!dns) return null;
  const r = echo(d, dns, ++pingSeq, 'udp', 53); if (r.c !== '!' || r.t.kind !== 'server' || !r.t.svc.dns.on) return null;
  let n = name.toLowerCase();
  for (let i = 0; i < 8; i++) { const rec = r.t.svc.dns.recs.find(x => x.name.toLowerCase() === n); if (!rec) return null; if (rec.type === 'A') return rec.data; n = rec.data.toLowerCase(); } // CNAME chain
  return null;
}
function httpGet(d, url) {
  const m = String(url).trim().match(/^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/i); if (!m) return { err: 'Invalid URL' };
  const https = (m[1] || 'http').toLowerCase() === 'https', ip = resolve(d, m[2]); if (!ip) return { err: 'Host Name Unresolved' };
  const r = echo(d, ip, ++pingSeq, 'tcp', +m[3] || (https ? 443 : 80)), sv = r.c === '!' && r.t.kind === 'server' && r.t.svc.http;
  if (!sv || !(https ? sv.https : sv.on)) return { err: 'Request Timeout' };
  return { page: sv.page }; // ponytail: one page per server, add a file list when imported PT servers need more
}

// ---- PC/Server command prompt
const HOST_HELP = [['?', 'Display the list of available commands'], ['arp', 'Display the arp table'], ['help', 'Display the list of available commands'], ['ipconfig', 'Display network configuration for each network adapter'],
  ['nslookup', 'DNS Lookup'], ['ping', 'Send echo messages'], ['ssh', 'Ssh client'], ['telnet', 'Telnet client'], ['tracert', 'Trace route to destination']];
const ipz = x => x || '0.0.0.0';
class HostSession {
  constructor(dev, out) { this.dev = dev; this.out = out; this.sub = null; this.hist = []; }
  get d() { return this.dev; }
  cur() { let s = this; while (s.sub) s = s.sub; return s; }
  w(s) { this.out(s); }
  p(s = '') { this.out(s + '\n'); }
  log() {}
  start() { this.p('\nsturqnet PC Command Line 1.0'); }
  prompt() { return this.sub ? this.sub.prompt() : 'C:\\>'; }
  input(line) {
    if (this.sub) return this.sub.input(line);
    this.p(this.prompt() + line);
    if (line.trim()) { this.hist.push(line); if (this.hist.length > 20) this.hist.shift(); this.exec(line.trim()); }
  }
  exec(line) {
    const t = line.split(/\s+/), c = t[0].toLowerCase(), d = this.d, h = d.host;
    if (c === '?' || c === 'help') return this.p('Available Commands:\n' + HOST_HELP.map(([k, v]) => k.padEnd(20) + v).join('\n'));
    if (c === 'ping') {
      let n = 4, dst = null;
      for (let i = 1; i < t.length; i++) { if (/^-n$/i.test(t[i])) n = Math.max(1, +t[++i] || 4); else if (!/^-/.test(t[i])) dst = t[i]; }
      if (!dst) return this.p('Usage: ping [-n count] target');
      const ip = resolve(d, dst); if (!ip) return this.p(`Ping request could not find host ${dst}. Please check the name and try again.`);
      this.p(`\nPinging ${ip} with 32 bytes of data:\n`);
      const r = pingRun(d, ip, n), ok = r.filter(e => e.c === '!'), ms = ok.map(e => e.ms);
      for (const e of r) this.p(e.c === '!' ? `Reply from ${ip}: bytes=32 time${e.ms ? '=' + e.ms : '<1'}ms TTL=${e.ttl}` : e.c === 'U' ? `Reply from ${e.from}: Destination host unreachable.` : e.c === 'T' ? `Reply from ${e.from}: TTL expired in transit.` : 'Request timed out.');
      this.p(`\nPing statistics for ${ip}:\n    Packets: Sent = ${n}, Received = ${ok.length}, Lost = ${n - ok.length} (${Math.round((n - ok.length) * 100 / n)}% loss),`);
      if (ok.length) this.p(`Approximate round trip times in milli-seconds:\n    Minimum = ${Math.min(...ms)}ms, Maximum = ${Math.max(...ms)}ms, Average = ${Math.round(ms.reduce((a, b) => a + b, 0) / ms.length)}ms`);
      return this.p();
    }
    if (c === 'tracert') {
      if (!t[1]) return this.p('Usage: tracert target');
      const ip = resolve(d, t[1]); if (!ip) return this.p(`Unable to resolve target system name ${t[1]}.`);
      this.p(`\nTracing route to ${ip} over a maximum of 30 hops: \n`);
      traceRun(d, ip).forEach((ps, i) => { const from = (ps.find(x => x.from) || {}).from;
        this.p(String(i + 1).padStart(3) + '   ' + ps.map(x => (x.c === '.' ? '*' : x.ms + ' ms').padEnd(10)).join('') + (from ? from : 'Request timed out.')); });
      return this.p('\nTrace complete.');
    }
    if (c === 'ipconfig') {
      const o = (t[1] || '').toLowerCase(), p = d.ports[0];
      if (o === '/release' || o === '/renew') {
        if (!h.dhcp) return this.p('\nDHCP is not enabled on this adapter.'); // ponytail: wording of PT's static-IP case unverified
        if (o === '/release') dhcpRelease(d); else { h.rel = false; if (APIPA(h.ip)) h.ip = ''; dhcpRun(); }
        if (o === '/renew' && APIPA(h.ip)) return this.p('DHCP request failed. ');
        return this.p(`\n   IP Address......................: ${ipz(h.ip)}\n   Subnet Mask.....................: ${ipz(h.mask)}\n   Default Gateway.................: ${ipz(h.gw)}\n   DNS Server......................: ${ipz(h.dns)}\n`);
      }
      if (o && o !== '/all') return this.p('Invalid Command.');
      const L = [`\n${p ? p.name : 'FastEthernet0'} Connection:(default port)\n`, '   Connection-specific DNS Suffix..: '];
      if (o === '/all') L.push('   Physical Address................: ' + (p ? p.mac : ''));
      L.push('   Link-local IPv6 Address.........: ' + (p ? eui64(p.mac) : '::'), '   IPv6 Address....................: ' + (h.ipv6 ? h.ipv6.split('/')[0] : '::'), '   IPv4 Address....................: ' + ipz(h.ip),
        '   Subnet Mask.....................: ' + ipz(h.mask), '   Default Gateway.................: ' + (h.gw6 || '::'), '                                     ' + ipz(h.gw));
      if (o === '/all') L.push('   DHCP Servers....................: ' + ipz(h.dhcp && h.dhcpSrv), '   DNS Servers.....................: ' + (h.dns6 || '::'), '                                     ' + ipz(h.dns));
      return this.p(L.join('\n') + '\n');
    }
    if (c === 'arp') {
      if (/^-d$/i.test(t[1] || '')) { d.rt.arp.clear(); return; }
      if (!/^-a$/i.test(t[1] || '')) return this.p('Usage: arp -a | arp -d');
      fresh(); if (!d.rt.arp.size) return this.p('No ARP Entries Found');
      return this.p('  Internet Address      Physical Address      Type\n' + [...d.rt.arp].map(([ip, e]) => '  ' + ip.padEnd(22) + e.mac.toLowerCase().padEnd(22) + 'dynamic').join('\n'));
    }
    if (c === 'nslookup') {
      if (!t[1]) return this.p(`\nServer: [${ipz(h.dns)}]\nAddress:  ${ipz(h.dns)}\n`);
      const ip = resolve(d, t[1]);
      this.p(`\nServer: [${ipz(h.dns)}]\nAddress:  ${ipz(h.dns)}\n`);
      return this.p(ip ? `Non-authoritative answer:\nName:   ${t[1]}\nAddress:  ${ip}` : `*** UnKnown can't find ${t[1]}: Non-existent domain`);
    }
    if (c === 'telnet') { if (!t[1]) return this.p('Usage: telnet target'); return cliTelnet(this, resolve(d, t[1]) || t[1]); }
    if (c === 'ssh') {
      const u = t.findIndex(x => /^-l$/i.test(x)), user = u > 0 ? t[u + 1] : null, tgt = t.filter((x, i) => i > 0 && i !== u && i !== u + 1)[0];
      if (!user || !tgt) return this.p('Usage: SSH -l username target');
      return cliTelnet(this, resolve(d, tgt) || tgt, user);
    }
    this.p('Invalid Command.');
  }
}
