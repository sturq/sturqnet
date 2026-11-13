// ---- cmds.js: IOS command definitions
const CFG_MODES = 'config if line rip ospf eigrp dhcp vlan std ext';
const SUB_TREES = 'if line rip ospf eigrp dhcp vlan std ext';
const ensureVlan = (d, id) => { if (!d.cfg.vlans[id]) { d.cfg.vlans[id] = 'VLAN' + String(id).padStart(4, '0'); return true; } };
const isSw = d => d.kind === 'switch' || d.kind === 'mls';
const chkHash = (pw, h) => md5crypt(pw, (h.split('$')[2] || 'mERr')) === h;
function enableOk(d, pw) { const c = d.cfg; return c.secret ? chkHash(pw, c.secret) : pw === c.enablePw; }
// ---- user / exec
def('user exec', 'enable', s => {
  if (s.mode === 'exec') return;
  const c = s.d.cfg;
  if (!c.secret && !c.enablePw) { if (s.via !== 'console') { s.p('% No password set'); return false; } s.mode = 'exec'; return; }
  let n = 0; const ask = () => s.question('Password: ', pw => { if (enableOk(s.d, pw)) s.mode = 'exec'; else if (++n < 3) ask(); else s.p('% Bad secrets\n'); }, true);
  ask();
});
def('exec', 'disable', s => { s.mode = 'user'; });
def('user exec', 'exit|logout|quit', s => s.logout());
def('exec', 'configure [terminal]', s => { s.p('Enter configuration commands, one per line.  End with CNTL/Z.'); s.enterConfig(); });
def('exec', 'copy running-config startup-config', s => s.question('Destination filename [startup-config]? ', () => saveCfg(s)));
def('exec', 'copy startup-config running-config', s => s.question('Destination filename [running-config]? ', () => { if (s.d.cfg.startup) { applyConfig(s.d, s.d.cfg.startup, false); s.p(`${s.d.cfg.startup.split('\n').join('').length} bytes copied in 0.416 secs`); } else s.p('%Error opening nvram:startup-config (No such file or directory)'); }));
// TFTP: configs to/from a Server-PT with TFTP on; udp/69 must get through (ACLs, routes)
// ponytail: IP address only (no host names), no flash:/IOS image copies
const tftpOf = (d, ip) => { const r = isIp(ip) ? udpTo(d, ip, 69) : { c: '.' }; return r.c === '!' && r.t.kind === 'server' && r.t.svc.tftp.on ? r.t.svc.tftp : null; };
def('exec', 'copy running-config|startup-config tftp:|tftp', (s, a, neg, k) => s.question('Address or name of remote host []? ', ip => s.question(`Destination filename [${s.d.cfg.hostname}-confg]? `, f => {
  const src = k[1], t = src === 'running-config' ? runConfig(s.d, true) : s.d.cfg.startup, sv = tftpOf(s.d, ip.trim()); f = f.trim() || s.d.cfg.hostname + '-confg';
  if (!t) return s.p('%Error opening nvram:startup-config (No such file or directory)');
  if (!sv) return s.p(`\n%Error opening tftp://${ip.trim()}/${f} (Timed out)`);
  sv.files[f] = t; s.p(`\nWriting ${src}...!!\n[OK - ${t.length} bytes]\n\n${t.length} bytes copied in 0.051 secs (${Math.round(t.length / 0.051)} bytes/sec)`); })));
def('exec', 'copy tftp:|tftp running-config|startup-config', (s, a, neg, k) => s.question('Address or name of remote host []? ', ip => s.question('Source filename []? ', f => s.question(`Destination filename [${k[2]}]? `, () => {
  ip = ip.trim(); f = f.trim(); s.p(`Accessing tftp://${ip}/${f}...`); const sv = tftpOf(s.d, ip), t = sv && sv.files[f];
  if (!t) return s.p(`%Error opening tftp://${ip}/${f} (${sv ? 'No such file or directory' : 'Timed out'})`);
  s.p(`Loading ${f} from ${ip}: !\n[OK - ${t.length} bytes]\n\n${t.length} bytes copied in 0.035 secs (${Math.round(t.length / 0.035)} bytes/sec)`);
  if (k[2] === 'running-config') applyConfig(s.d, t, false); else s.d.cfg.startup = t; }))));
def('exec', 'write [memory]', s => saveCfg(s));
def('exec', 'write terminal', s => s.p(showRun(s.d)));
def('exec', 'write erase | erase startup-config | erase nvram:', s => s.question('Erasing the nvram filesystem will remove all configuration files! Continue? [confirm]', a => { if (/^n/i.test(a)) return; s.d.cfg.startup = null; s.p('[OK]\nErase of nvram: complete\n%SYS-7-NV_BLOCK_INIT: Initialized the geometry of nvram'); }));
def('exec', 'reload', s => {
  const go = () => s.question('Proceed with reload? [confirm]', a => { if (!/^n/i.test(a)) reloadDev(s.d); });
  if (s.d.cfg.startup !== runConfig(s.d, true)) s.question('System configuration has been modified. Save? [yes/no]:', a => { if (/^y/i.test(a)) saveCfg(s); go(); }); else go();
});
def('user exec', 'ping WORD', (s, a) => cliPing(s, a[0]));
def('user exec', 'traceroute WORD', (s, a) => cliTrace(s, a[0]));
def('user exec', 'telnet WORD', (s, a) => cliTelnet(s, a[0]));
def('user exec', 'ssh -l WORD WORD', (s, a) => cliTelnet(s, a[1], a[0]));
def('user exec', 'terminal length <0-512>', () => {});
def('user exec', 'terminal width <0-512>', () => {});
def('exec', 'terminal monitor', () => {});
def('exec', 'clock set LINE', (s, a) => { const t = Date.parse(a[0].replace(/^(\d+:\d+:\d+)\s+(.*)$/, '$2 $1')); if (isNaN(t)) throw INV; s.d.clockOff = t - Date.now(); });
def('exec', 'clear arp-cache', s => s.d.rt.arp.clear());
def('exec', 'clear mac address-table dynamic | clear mac-address-table dynamic', s => s.d.rt.mac.clear());
def('exec', 'clear ip nat translation *', s => { s.d.rt.nat = s.d.rt.nat.filter(n => n.static); });
def('exec', 'clear ip ospf process', s => s.question('Reset ALL OSPF processes? [no]: ', () => {}));
def('exec', 'dir [flash:]', s => s.p(showFlash(s.d, true)));
def('exec', 'debug LINE | undebug LINE', () => {});
def('exec', 'setup', s => s.p('%Setup is not supported in sturqnet'));
function saveCfg(s) { s.p('Building configuration...'); s.d.cfg.startup = runConfig(s.d, true); s.p('[OK]'); }
// ---- global config
def(CFG_MODES, 'end', s => s.endConfig());
def('config', 'exit', s => s.endConfig());
def(SUB_TREES, 'exit', s => { s.mode = 'config'; s.ctx = {}; });
def('config', 'hostname WORD', (s, a, neg) => {
  const h = neg ? (s.d.kind === 'router' ? 'Router' : 'Switch') : a[0];
  if (!/^[a-z]/i.test(h)) return s.p('% Hostname contains one or more illegal characters.'), false;
  s.d.cfg.hostname = h.slice(0, 63);
});
def('config', 'enable secret [LINE]', (s, a, neg) => { if (neg) return void (s.d.cfg.secret = null); if (!a[0]) throw { msg: '% Incomplete command.\n' }; s.d.cfg.secret = md5crypt(a[0]); });
def('config', 'enable secret 0 LINE', (s, a) => { s.d.cfg.secret = md5crypt(a[0]); });
def('config', 'enable secret 5 WORD', (s, a) => { if (!/^\$1\$/.test(a[0])) fail('ERROR: The secret you entered is not a valid encrypted secret.\nTo enter an UNENCRYPTED secret, do not specify type 5 encryption.\nWhen you properly enter an UNENCRYPTED secret, it will be encrypted.'); s.d.cfg.secret = a[0]; });
def('config', 'enable password [LINE]', (s, a, neg) => { if (neg) return void (s.d.cfg.enablePw = null); if (!a[0]) fail('% Incomplete command.\n'); s.d.cfg.enablePw = a[0]; if (s.d.cfg.secret && !s.replay && md5crypt(a[0], s.d.cfg.secret.split('$')[2]) === s.d.cfg.secret) s.p('The enable password you have chosen is the same as your enable secret.\nThis is not recommended.  Re-enter the enable password.'); });
def('config', 'enable password 0 LINE', (s, a) => { s.d.cfg.enablePw = a[0]; });
def('config', 'enable password 7 WORD', (s, a) => { s.d.cfg.enablePw = untype7(a[0]); });
def('config', 'service password-encryption', (s, a, neg) => { s.d.cfg.pwEnc = !neg; });
def('config', 'service timestamps LINE | service config', () => {});
def('config', 'service dhcp', (s, a, neg) => { const c = s.d.cfg; c.extra = c.extra.filter(e => e.lines[0] !== 'no service dhcp'); if (neg) c.extra.push({ lines: ['no service dhcp'], pos: 'pre' }); });
def('config', 'banner motd [LINE]', (s, a, neg) => {
  if (neg) return void (s.d.cfg.banner = null);
  if (!a[0]) fail('% Incomplete command.\n');
  const dl = a[0][0], rest = a[0].slice(1), end = rest.indexOf(dl);
  if (end >= 0) return void (s.d.cfg.banner = rest.slice(0, end));
  const buf = [rest]; s.p(`Enter TEXT message.  End with the character '${dl}'.`);
  const more = () => s.question('', l => { const i = l.indexOf(dl); if (i >= 0) { buf.push(l.slice(0, i)); s.d.cfg.banner = buf.join('\n'); netChanged(); } else { buf.push(l); more(); } });
  more();
});
def('config', 'ip domain-lookup | ip domain lookup', (s, a, neg) => { s.d.cfg.domainLookup = !neg; });
def('config', 'ip domain-name WORD | ip domain name WORD', (s, a, neg) => { s.d.cfg.domain = neg ? '' : a[0]; });
def('config', 'ip name-server A.B.C.D', (s, a, neg) => { s.d.cfg.ns = neg ? null : a[0]; });
def('config', 'username WORD [LINE]', (s, a, neg) => {
  const c = s.d.cfg, name = a[0];
  if (neg) return void (c.users = c.users.filter(u => u.name !== name));
  const t = (a[1] || '').split(/\s+/); let priv = 1, pw = null, secret = null, i = 0;
  if (t[i] === 'privilege') { priv = +t[i + 1]; if (!(priv >= 0 && priv <= 15)) throw INV; i += 2; }
  if (t[i] === 'password' || t[i] === 'secret') {
    const kind = t[i], rest = t.slice(i + 1);
    if (!rest.length || !rest[0]) fail('% Incomplete command.\n');
    let v = rest.join(' '); if (/^[057]$/.test(rest[0]) && rest.length > 1) v = rest.slice(1).join(' ');
    if (kind === 'password') pw = rest[0] === '7' && rest.length > 1 ? untype7(rest[1]) : v;
    else secret = rest[0] === '5' && rest.length > 1 ? rest[1] : md5crypt(v);
  } else if (t[i]) throw INV;
  const u = c.users.find(x => x.name === name) || (c.users.push({ name }), c.users[c.users.length - 1]);
  Object.assign(u, { priv, pw, secret });
});
def('config', 'crypto key generate rsa [general-keys] [modulus <360-4096>]', (s, a, neg) => {
  const c = s.d.cfg;
  if (/^(Router|Switch)$/.test(c.hostname)) fail('% Please define a hostname other than Router.');
  if (!c.domain) fail('% Please define a domain-name first.');
  const gen = bits => { c.rsa = bits; if (!s.replay) { s.p(`% Generating ${bits} bit RSA keys, keys will be non-exportable...[OK]`); deferLog(() => s.p(`%SSH-5-ENABLED: SSH 1.99 has been enabled`)); } };
  if (a[0]) return gen(a[0]);
  s.p(`The name for the keys will be: ${c.hostname}.${c.domain}\nChoose the size of the key modulus in the range of 360 to 4096 for your\n  General Purpose Keys. Choosing a key modulus greater than 512 may take\n  a few minutes.\n`);
  s.question('How many bits in the modulus [512]: ', v => { const b = +(v || 512); if (b >= 360 && b <= 4096) gen(b); else s.p('% A decimal number between 360 and 4096.'); });
});
def('config', 'crypto key zeroize rsa', s => { s.d.cfg.rsa = 0; });
def('config', 'ip ssh version <1-2>', (s, a, neg) => { s.d.cfg.ssh = neg ? 0 : a[0]; });
def('config', 'ip ssh time-out <1-120>', (s, a, neg) => { s.d.cfg.sshTo = neg ? 0 : a[0]; });
def('config', 'ip ssh authentication-retries <0-5>', (s, a, neg) => { s.d.cfg.sshRetries = neg ? null : a[0]; });
def('config', 'ip route A.B.C.D A.B.C.D A.B.C.D|IFACE [<1-255>]', (s, a, neg) => {
  const c = s.d.cfg, [net, mask, via, ad] = a;
  if (mask2len(mask) < 0) fail('%Inconsistent address and mask');
  if (n2ip(ip2n(net) & ip2n(mask)) !== net) fail('%Inconsistent address and mask');
  const key = r => r.net === net && r.mask === mask && r.via === via;
  c.routes = c.routes.filter(r => !key(r));
  if (!neg) c.routes.push({ net, mask, via, ad: ad || 1 });
});
// ipv6 route PFX/len NH | PFX/len IFACE [NH], kept as the line PT prints
def('config', 'ipv6 route X:X:X:X::X X:X:X:X::X [<1-254>] | ipv6 route X:X:X:X::X IFACE [X:X:X:X::X] [<1-254>]', (s, a, neg) => {
  if (s.d.kind === 'switch') throw INV;
  const c = s.d.cfg, pf = ip6p(a[0]), hop = a.slice(1).filter(x => typeof x === 'string'), ad = a.find(x => typeof x === 'number') || 1;
  if (pf.len == null || hop.slice(/:/.test(hop[0]) ? 0 : 1).some(x => ip6p(x).len != null)) throw INV;
  const via = hop.map(x => /:/.test(x) ? n2ip6(ip6p(x).a) : x), r = { pfx: n2ip6(pf.a & mask6(pf.len)) + '/' + pf.len, via: via[0], nh: via[1] || null, ad };
  c.routes6 = c.routes6.filter(x => x.pfx !== r.pfx || x.via !== r.via || x.nh !== r.nh);
  if (!neg) c.routes6.push(r);
});
def('config', 'ip routing', (s, a, neg) => { if (s.d.kind === 'switch') throw INV; s.d.cfg.ipRouting = !neg; });
def('config', 'ip default-gateway A.B.C.D', (s, a, neg) => { s.d.cfg.defGw = neg ? null : a[0]; });
def('config', 'ip classless | ip cef | ip subnet-zero | ipv6 cef', () => {});
def('config', 'ip dhcp excluded-address A.B.C.D [A.B.C.D]', (s, a, neg) => {
  const c = s.d.cfg, e = [a[0], a[1] || a[0]];
  c.dhcpExcl = c.dhcpExcl.filter(x => !(x[0] === e[0] && x[1] === e[1]));
  if (!neg) c.dhcpExcl.push(e);
});
def('config', 'ip dhcp pool WORD', (s, a, neg) => {
  const c = s.d.cfg;
  if (neg) { delete c.pools[a[0]]; return; }
  c.pools[a[0]] = c.pools[a[0]] || { name: a[0], net: null, mask: null, gw: null, dns: null, domain: '', extra: [] };
  s.mode = 'dhcp'; s.ctx = { pool: c.pools[a[0]] };
});
def('dhcp', 'network A.B.C.D [A.B.C.D]', (s, a, neg) => { const p = s.ctx.pool; if (neg) { p.net = p.mask = null; return; } const m = a[1] || classMask(a[0]); p.net = n2ip(ip2n(a[0]) & ip2n(m)); p.mask = m; });
def('dhcp', 'default-router A.B.C.D', (s, a, neg) => { s.ctx.pool.gw = neg ? null : a[0]; });
def('dhcp', 'dns-server A.B.C.D', (s, a, neg) => { s.ctx.pool.dns = neg ? null : a[0]; });
def('dhcp', 'domain-name WORD', (s, a, neg) => { s.ctx.pool.domain = neg ? '' : a[0]; });
def('dhcp', 'lease LINE | option LINE', (s, a, neg, k) => { s.ctx.pool.extra.push((neg ? 'no ' : '') + k[0] + ' ' + a[0]); });
def('config', 'interface IFACE', (s, a, neg) => {
  const d = s.d, n = a[0];
  if (neg) { if (!/^(Loopback|Vlan|Port-channel)|\./.test(n) || n === 'Vlan1') fail('% Removal of physical interfaces is not permitted'); d.vif = d.vif.filter(v => v.name !== n); poMembers(d, n).forEach(p => { p.chan = null; }); return; }
  if (/^Vlan/.test(n) && !isSw(d) && n !== 'Vlan1') throw INV;
  if (/\./.test(n) && (d.kind !== 'router' || !portOf(d, n.split('.')[0]))) throw INV;
  if (/^Loopback/.test(n) && +n.slice(8) > 2147483647) throw INV;
  if (/^Vlan/.test(n) && !(+n.slice(4) >= 1 && +n.slice(4) <= 4094)) throw INV;
  confIf(s, [n]);
});
def('config', 'interface range LINE', (s, a) => { s.rangeMode = true; confIf(s, expandRange(s.d, a[0])); });
def('config', 'router rip', (s, a, neg) => {
  const c = s.d.cfg; if (s.d.kind === 'switch') throw INV;
  if (neg) { c.rip = null; return; }
  c.rip = c.rip || { ver: 0, nets: [], auto: true, passive: [], defOrig: false, extra: [] };
  s.mode = 'rip'; s.ctx = { r: c.rip };
});
def('rip', 'version <1-2>', (s, a, neg) => { s.ctx.r.ver = neg ? 0 : a[0]; });
def('rip', 'network A.B.C.D', (s, a, neg) => { const r = s.ctx.r, n = netOf(a[0], classMask(a[0])); r.nets = r.nets.filter(x => x !== n); if (!neg) r.nets.push(n); });
def('rip', 'auto-summary', (s, a, neg) => { s.ctx.r.auto = !neg; });
def('rip ospf eigrp', 'passive-interface IFACE', (s, a, neg) => { const r = s.ctx.r; r.passive = r.passive.filter(x => x !== a[0]); if (!neg) r.passive.push(a[0]); });
def('rip ospf', 'default-information originate', (s, a, neg) => { s.ctx.r.defOrig = !neg; });
def('rip ospf eigrp', 'redistribute LINE | distance LINE | timers LINE | maximum-paths LINE | area LINE | metric LINE | variance LINE', (s, a, neg, k) => { const r = s.ctx.r, l = k[0] + ' ' + a[0]; r.extra = r.extra.filter(x => x !== l); if (!neg) r.extra.push(l); });
def('config', 'router ospf <1-65535>', (s, a, neg) => {
  const c = s.d.cfg; if (s.d.kind === 'switch') throw INV;
  if (neg) { delete c.ospf[a[0]]; return; }
  c.ospf[a[0]] = c.ospf[a[0]] || { pid: a[0], rid: null, nets: [], passive: [], defOrig: false, refBw: 100, extra: [] };
  s.mode = 'ospf'; s.ctx = { r: c.ospf[a[0]] };
});
def('ospf', 'network A.B.C.D A.B.C.D area <0-4294967295>', (s, a, neg) => {
  const r = s.ctx.r, net = n2ip(ip2n(a[0]) & ~ip2n(a[1]) >>> 0), k = x => x.net === net && x.wild === a[1];
  r.nets = r.nets.filter(x => !k(x)); if (!neg) r.nets.push({ net, wild: a[1], area: a[2] });
});
def('ospf', 'router-id A.B.C.D', (s, a, neg) => { s.ctx.r.rid = neg ? null : a[0]; if (!s.replay) s.p('Reload or use "clear ip ospf process" command, for this to take effect'); });
def('ospf', 'log-adjacency-changes [detail]', () => {});
def('ospf', 'auto-cost reference-bandwidth <1-4294967>', (s, a, neg) => { s.ctx.r.refBw = neg ? 100 : a[0]; });
def('config', 'router eigrp <1-65535>', (s, a, neg) => {
  const c = s.d.cfg; if (s.d.kind === 'switch') throw INV;
  if (neg) { delete c.eigrp[a[0]]; return; }
  c.eigrp[a[0]] = c.eigrp[a[0]] || { asn: a[0], rid: null, nets: [], auto: !ios15(s.d), passive: [], extra: [] };
  s.mode = 'eigrp'; s.ctx = { r: c.eigrp[a[0]] };
});
def('eigrp', 'network A.B.C.D [A.B.C.D]', (s, a, neg) => {
  const r = s.ctx.r, wild = a[1] || null, net = wild ? n2ip(ip2n(a[0]) & ~ip2n(wild) >>> 0) : netOf(a[0], classMask(a[0]));
  const k = x => x.net === net && x.wild === wild; r.nets = r.nets.filter(x => !k(x)); if (!neg) r.nets.push({ net, wild });
});
def('eigrp', 'auto-summary', (s, a, neg) => { s.ctx.r.auto = !neg; });
def('eigrp', 'eigrp router-id A.B.C.D', (s, a, neg) => { s.ctx.r.rid = neg ? null : a[0]; });
// ---- ACLs
const PORTS = { ftp: 21, ssh: 22, telnet: 23, smtp: 25, domain: 53, bootps: 67, bootpc: 68, tftp: 69, www: 80, pop3: 110, snmp: 161, https: 443 };
const PORT_NAME = { 21: 'ftp', 23: 'telnet', 25: 'smtp', 53: 'domain', 67: 'bootps', 68: 'bootpc', 69: 'tftp', 80: 'www', 110: 'pop3', 161: 'snmp' };
function aclAddr(t, i) {
  if (t[i] === 'any') return [null, i + 1];
  if (t[i] === 'host' && isIp(t[i + 1])) return [{ ip: t[i + 1], w: '0.0.0.0' }, i + 2];
  if (isIp(t[i]) && isIp(t[i + 1])) return [{ ip: n2ip(ip2n(t[i]) & ~ip2n(t[i + 1]) >>> 0), w: t[i + 1] }, i + 2];
  if (isIp(t[i])) return [{ ip: t[i], w: '0.0.0.0' }, i + 1];
  throw INV;
}
function aclPort(t, i) {
  const pn = x => /^\d+$/.test(x) && +x < 65536 ? +x : PORTS[x] !== undefined ? PORTS[x] : (() => { throw INV; })();
  if (['eq', 'neq', 'gt', 'lt'].includes(t[i])) return [{ op: t[i], a: pn(t[i + 1]) }, i + 2];
  if (t[i] === 'range') return [{ op: 'range', a: pn(t[i + 1]), b: pn(t[i + 2]) }, i + 3];
  return [null, i];
}
function parseAce(std, act, rest) {
  const t = rest.trim().split(/\s+/).filter(Boolean); let i = 0; const r = { act };
  if (std) { [r.src, i] = aclAddr(t, 0); r.proto = 'ip'; }
  else {
    r.proto = t[i++]; if (!/^(ip|tcp|udp|icmp|ospf|eigrp|gre|esp|ahp|pim|\d+)$/.test(r.proto || '')) throw INV;
    [r.src, i] = aclAddr(t, i); if (/tcp|udp/.test(r.proto)) [r.sp, i] = aclPort(t, i);
    [r.dst, i] = aclAddr(t, i); if (/tcp|udp/.test(r.proto)) [r.dp, i] = aclPort(t, i);
    if (r.proto === 'icmp' && /^(echo|echo-reply|unreachable|time-exceeded)$/.test(t[i])) r.icmp = t[i++];
    if (t[i] === 'established' && r.proto === 'tcp') { r.est = true; i++; }
  }
  if (t[i] === 'log') { r.log = true; i++; }
  if (i < t.length) throw INV;
  return r;
}
const aclAddrText = a => !a ? 'any' : a.w === '0.0.0.0' ? 'host ' + a.ip : a.ip + ' ' + a.w;
const aclPortText = p => !p ? '' : ' ' + p.op + ' ' + (PORT_NAME[p.a] || p.a) + (p.op === 'range' ? ' ' + (PORT_NAME[p.b] || p.b) : '');
const aceText = r => r.remark !== undefined ? 'remark ' + r.remark : r.act + ' ' + (r.std ? aclAddrText(r.src) : r.proto + ' ' + aclAddrText(r.src) + aclPortText(r.sp) + ' ' + aclAddrText(r.dst) + aclPortText(r.dp) + (r.icmp ? ' ' + r.icmp : '') + (r.est ? ' established' : '')) + (r.log ? ' log' : '');
function aclAdd(d, name, std, act, rest, seq) {
  const c = d.cfg, numd = /^\d+$/.test(name);
  const acl = c.acls[name] || (c.acls[name] = { name, std, numbered: numd, rules: [] });
  if (acl.std !== std) fail(`% Access-list type conflicts with existing type`);
  const r = act === 'remark' ? { remark: rest } : Object.assign(parseAce(std, act, rest), { std });
  if (!r.remark && acl.rules.some(x => aceText(x) === aceText(r))) return;
  r.seq = seq || (acl.rules.length ? Math.max(...acl.rules.map(x => x.seq)) + 10 : 10);
  if (seq && acl.rules.some(x => x.seq === seq)) fail('% Duplicate sequence number');
  acl.rules.push(r); acl.rules.sort((a, b) => a.seq - b.seq);
}
def('config', 'access-list <1-99> permit|deny|remark LINE', (s, a, neg, k) => { if (neg) return void delete s.d.cfg.acls[a[0]]; aclAdd(s.d, String(a[0]), true, k[1], a[1]); });
def('config', 'access-list <100-199> permit|deny ip|tcp|udp|icmp LINE', (s, a, neg, k) => { if (neg) return void delete s.d.cfg.acls[a[0]]; aclAdd(s.d, String(a[0]), false, k[1], k[2] + ' ' + a[1]); });
def('config', 'access-list <100-199> remark LINE', (s, a, neg) => { if (neg) return void delete s.d.cfg.acls[a[0]]; aclAdd(s.d, String(a[0]), false, 'remark', a[1]); });
def('config', 'access-list <1-99>|<100-199>', (s, a, neg) => { if (!neg) fail('% Incomplete command.\n'); delete s.d.cfg.acls[a[0]]; });
def('config', 'ip access-list standard|extended WORD', (s, a, neg, k) => {
  const std = k[2] === 'standard', c = s.d.cfg, n = a[0];
  if (neg) return void delete c.acls[n];
  if (c.acls[n] && c.acls[n].std !== std) fail(`% A named ${std ? 'extended' : 'standard'} IP access list with this name already exists`);
  c.acls[n] = c.acls[n] || { name: n, std, numbered: /^\d+$/.test(n), rules: [] };
  s.mode = std ? 'std' : 'ext'; s.ctx = { acl: c.acls[n] };
});
const aceIn = std => (s, a, neg, k) => {
  const acl = s.ctx.acl, seq = typeof a[0] === 'number' ? a.shift() : null;
  const act = k.find(x => /^(permit|deny|remark)$/.test(x)), body = act === 'remark' || std ? a[0] : k[k.length - 1] + ' ' + a[0];
  if (neg) { const t = aceText(act === 'remark' ? { remark: body } : Object.assign(parseAce(std, act, body), { std })); acl.rules = acl.rules.filter(r => aceText(r) !== t); return; }
  aclAdd(s.d, acl.name, std, act, body, seq);
};
def('std', '[<1-2147483647>] permit|deny|remark LINE', aceIn(true));
def('ext', '[<1-2147483647>] permit|deny ip|tcp|udp|icmp LINE', aceIn(false));
def('ext', '[<1-2147483647>] remark LINE', aceIn(false));
def('std ext', '<1-2147483647>', (s, a, neg) => { if (!neg) fail('% Incomplete command.\n'); s.ctx.acl.rules = s.ctx.acl.rules.filter(r => r.seq !== a[0]); });
// ---- VLANs / STP / CDP / lines / NAT
def('config', 'vlan <1-4094>', (s, a, neg) => {
  const d = s.d; if (!isSw(d)) throw INV;
  if (d.cfg.vtp.mode === 'client') fail('VTP VLAN configuration not allowed when device is in CLIENT mode.\n');
  if (neg) { if (a[0] === 1 || a[0] >= 1002 && a[0] <= 1005) fail(`Default VLAN ${a[0]} may not be deleted.`); if (d.cfg.vlans[a[0]] && !s.replay) vtpBump(d); delete d.cfg.vlans[a[0]]; return; }
  if (ensureVlan(d, a[0]) && !s.replay) vtpBump(d); s.mode = 'vlan'; s.ctx = { vlan: a[0] };
});
def('vlan', 'name WORD', (s, a, neg) => { const v = s.ctx.vlan; if (v === 1 || v >= 1002) fail(`Default VLAN ${v} may not have its name changed.`); if (!s.replay) vtpBump(s.d); s.d.cfg.vlans[v] = neg ? 'VLAN' + String(v).padStart(4, '0') : a[0]; });
// VTP: d.cfg.vtp, synced over trunks by net.js vtpRun; a server bumps the revision on every VLAN change. ponytail: no pruning, no VTPv3
const vtpBump = d => { const v = d.cfg.vtp; if (v.mode !== 'server') return; v.rev++; v.upd = (ifaces(d).find(p => /^Vlan/.test(p.name) && p.ip) || {}).ip || '0.0.0.0'; v.ts = vtpTime(devNow(d)); };
const vtpTime = t => `${t.getUTCMonth() + 1}-${t.getUTCDate()}-${String(t.getUTCFullYear() % 100).padStart(2, '0')} ${[t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()].map(n => String(n).padStart(2, '0')).join(':')}`;
const vtpCmd = fn => (s, a, neg, k) => { if (!isSw(s.d)) throw INV; const m = fn(s.d.cfg.vtp, a, neg, k); if (m && !s.replay) s.p(m + '\n'); };
def('config', 'vtp mode server|client|transparent', vtpCmd((v, a, neg, k) => { const m = neg ? 'server' : k[2]; if (v.mode === m) return `Device mode already VTP ${m.toUpperCase()}.`;
  v.mode = m; if (m === 'transparent') v.rev = 0; return `Setting device to VTP ${m.toUpperCase()} mode.`; }));
def('config', 'vtp domain WORD', vtpCmd((v, a) => { const o = v.domain || 'NULL'; if (o === a[0]) return; v.domain = a[0]; v.rev = 0; return `Changing VTP domain name from ${o} to ${a[0]}`; }));
def('config', 'vtp password [WORD]', vtpCmd((v, a, neg) => { if (neg) { v.pw = ''; return 'Clearing device VLAN database password.'; } if (!a[0]) fail('% Incomplete command.\n'); v.pw = a[0]; return `Setting device VLAN database password to ${a[0]}`; }));
def('config', 'vtp version <1-2>', vtpCmd((v, a, neg) => { v.ver = neg ? 1 : a[0]; }));
def('config', 'spanning-tree mode pvst|rapid-pvst', (s, a, neg, k) => { s.d.cfg.stpMode = neg ? 'pvst' : k[2]; });
def('config', 'spanning-tree extend system-id', () => {});
def('config', 'spanning-tree vlan WORD priority <0-61440>', (s, a, neg) => {
  if (!neg && a[1] % 4096) fail('% Bridge Priority must be in increments of 4096.\n% Allowed values are:\n  0     4096  8192  12288 16384 20480 24576 28672\n  32768 36864 40960 45056 49152 53248 57344 61440');
  for (const v of vlanList(a[0])) if (neg) delete s.d.cfg.stpPrio[v]; else s.d.cfg.stpPrio[v] = a[1];
});
def('config', 'spanning-tree vlan WORD root primary|secondary', (s, a, neg, k) => { for (const v of vlanList(a[0])) if (neg) delete s.d.cfg.stpPrio[v]; else s.d.cfg.stpPrio[v] = k[3] === 'primary' ? 24576 : 28672; });
def('config', 'cdp run', (s, a, neg) => { s.d.cfg.cdp = !neg; });
def('config', 'line console|aux <0-0>', (s, a, neg, k) => { s.mode = 'line'; s.ctx = { lines: s.d.cfg.lines[k[1] === 'console' ? 'con' : 'aux'] }; });
def('config', 'line vty <0-15> [<0-15>]', (s, a) => { s.mode = 'line'; s.ctx = { lines: vtyRange(s.d, a[0], a[1] ?? a[0]) }; });
const forLines = fn => (s, a, neg, k) => s.ctx.lines.forEach(l => fn(l, a, neg, k, s));
def('line', 'password LINE', forLines((l, a, neg) => { l.pw = neg ? null : /^7 \S+$/.test(a[0]) ? untype7(a[0].slice(2)) : /^0 /.test(a[0]) ? a[0].slice(2) : a[0]; }));
def('line', 'no password', forLines(l => { l.pw = null; }));
def('line', 'login authentication WORD', forLines((l, a, neg) => { l.login = neg ? true : 'authentication ' + a[0]; }));
def('line', 'login [local]', forLines((l, a, neg, k) => { l.login = neg ? false : k[1] ? 'local' : true; }));
def('line', 'transport input LINE', forLines((l, a, neg) => { if (!neg && !/^(ssh|telnet|all|none)( (ssh|telnet))*$/.test(a[0])) throw INV; l.transport = neg ? null : a[0]; }));
def('line', 'exec-timeout <0-35791> [<0-2147483>]', forLines((l, a, neg) => { l.timeout = neg ? null : [a[0], a[1] || 0]; }));
def('line', 'logging synchronous', forLines((l, a, neg) => { l.sync = !neg; }));
def('line', 'privilege level <0-15>', forLines((l, a, neg) => { l.priv = neg ? null : a[0]; }));
def('line', 'history size <0-256>', () => {});
def('config', 'ip nat inside source static A.B.C.D A.B.C.D', (s, a, neg) => { natRule(s.d, { type: 'static', local: a[0], global: a[1] }, neg); });
def('config', 'ip nat inside source list WORD interface IFACE [overload]', (s, a, neg) => { natRule(s.d, { type: 'list', acl: a[0], ifc: a[1], overload: true }, neg); });
def('config', 'ip nat inside source list WORD pool WORD [overload]', (s, a, neg, k) => { natRule(s.d, { type: 'list', acl: a[0], pool: a[1], overload: k.includes('overload') }, neg); });
def('config', 'ip nat pool WORD A.B.C.D A.B.C.D netmask A.B.C.D', (s, a, neg) => { if (neg) delete s.d.cfg.natPools[a[0]]; else s.d.cfg.natPools[a[0]] = { name: a[0], start: a[1], end: a[2], mask: a[3] }; });
function natRule(d, r, neg) {
  const c = d.cfg, same = x => x.type === r.type && (r.type === 'static' ? x.local === r.local : x.acl === r.acl);
  c.natRules = c.natRules.filter(x => !same(x)); if (!neg) c.natRules.push(r);
}
function vlanList(spec) {
  const out = [];
  for (const p of String(spec).split(',')) { const m = p.trim().match(/^(\d+)(?:-(\d+))?$/); if (!m) throw INV; for (let v = +m[1]; v <= +(m[2] || m[1]); v++) { if (v < 1 || v > 4094) throw INV; out.push(v); } }
  return out;
}
function vlanText(arr) {
  const v = [...new Set(arr)].sort((a, b) => a - b), out = [];
  for (let i = 0; i < v.length; i++) { let j = i; while (j + 1 < v.length && v[j + 1] === v[j] + 1) j++; out.push(j > i ? (j > i + 1 ? v[i] + '-' + v[j] : v[i] + ',' + v[j]) : v[i]); i = j; }
  return out.join(',');
}
// ---- interface
const forIfs = fn => (s, a, neg, k) => { for (const p of curIfs(s)) fn(p, a, neg, k, s); };
const physOnly = p => { if (p.virtual && !p.parent) throw INV; };
const l3ok = (s, p) => {
  const d = s.d;
  if (d.kind === 'switch' && !/^(Vlan|Loopback)/.test(p.name)) throw INV;
  if (d.kind === 'mls' && !p.virtual && !p.sw.routed) fail('% IP addresses may not be configured on L2 links.');
};
const swOk = (s, p) => { if (!isSw(s.d) || (p.virtual && !isPo(p)) || p.sw.routed) throw INV; };
def('if', 'ip address A.B.C.D A.B.C.D [secondary]', forIfs((p, a, neg, k, s) => {
  l3ok(s, p);
  const sec = k.includes('secondary');
  if (neg) { if (sec) p.sec = p.sec.filter(x => x[0] !== a[0]); else { p.ip = p.mask = null; p.sec = []; } return; }
  const [ip, mask] = a, len = mask2len(mask), n = ip2n(ip), m = ip2n(mask);
  if (len < 0) fail(`Bad mask 0x${(m >>> 0).toString(16).toUpperCase()} for address ${ip}`);
  if (len < 31 && ((n & ~m) === 0 || (n | ~m) >>> 0 === 0xffffffff)) fail(`Bad mask /${len} for address ${ip}`);
  for (const q of ifaces(s.d)) if (q !== p && q.ip && (inNet(ip, q.ip, q.mask) || inNet(q.ip, ip, mask)) && !(q.shut && s.d.kind !== 'router'))
    fail(`% ${netOf(ip, mask)} overlaps with ${q.name}`);
  if (sec) p.sec.push([ip, mask]); else { p.ip = ip; p.mask = mask; }
}));
def('if', 'ip address', forIfs((p, a, neg) => { if (!neg) fail('% Incomplete command.\n'); p.ip = p.mask = null; p.sec = []; }));
def('if', 'ip address dhcp', forIfs((p, a, neg, k, s) => { l3ok(s, p); p.dhcpc = !neg; if (!neg) { p.ip = p.mask = null; } }));
// IPv6 interface lines stay in p.extra exactly as PT prints them (after duplex/speed); net.js reads the addresses back from there
const v6line = (p, l, neg, ll) => { const i = p.extra.indexOf(l); if (neg) { if (i >= 0) p.extra.splice(i, 1); return; } if (i >= 0) return;
  const j = p.extra.findIndex(x => /^ipv6 /.test(x)); if (ll && j >= 0) p.extra.splice(j, 0, l); else p.extra.push(l); }; // link-local before the global ones
def('if', 'ipv6 address X:X:X:X::X [link-local|eui-64]', forIfs((p, a, neg, k, s) => {
  l3ok(s, p);
  const v = ip6p(a[0]), ll = k.includes('link-local'), eui = k.includes('eui-64');
  if (ll ? v.len != null : v.len == null) throw INV;
  if (ll && v.a >> 118n !== 0x3fan) fail('% Invalid link-local address');
  if (ll) { if (!neg) p.extra = p.extra.filter(x => !/^ipv6 address \S+ link-local$/.test(x)); return v6line(p, `ipv6 address ${n2ip6(v.a)} link-local`, neg, true); }
  v6line(p, `ipv6 address ${n2ip6(eui ? v.a & mask6(v.len) : v.a)}/${v.len}${eui ? ' eui-64' : ''}`, neg);
}));
def('if', 'ipv6 enable', forIfs((p, a, neg, k, s) => { l3ok(s, p); v6line(p, 'ipv6 enable', neg); }));
// HSRP v1: p.hsrp = [{g, ip, prio, pre}], net.js hsrpRun elects Active/Standby. ponytail: no version 2, timers, track or authentication
const hsg = (p, g) => { p.hsrp = p.hsrp || []; let h = p.hsrp.find(x => x.g === g); if (!h) { p.hsrp.push(h = { g, ip: null, prio: 100, pre: false }); p.hsrp.sort((x, y) => x.g - y.g); } return h; };
const hsrp = fn => forIfs((p, a, neg, k, s) => { l3ok(s, p); const b = [...a], h = hsg(p, typeof b[0] === 'number' && b.length > (k.includes('priority') ? 1 : 0) ? b.shift() : 0); fn(h, b, neg);
  if (!h.ip && h.prio === 100 && !h.pre) p.hsrp = p.hsrp.filter(x => x !== h); });
def('if', 'standby [<0-255>] ip [A.B.C.D]', hsrp((h, a, neg) => { if (!neg && !a[0]) fail('% Incomplete command.\n'); h.ip = neg ? null : a[0]; }));
def('if', 'standby [<0-255>] priority <0-255>', hsrp((h, a, neg) => { h.prio = neg ? 100 : a[0]; }));
def('if', 'standby [<0-255>] preempt', hsrp((h, a, neg) => { h.pre = !neg; }));
def('if', 'shutdown', forIfs((p, a, neg) => { p.shut = !neg; p.errdis = null; }));
def('if', 'description LINE', forIfs((p, a, neg) => { p.desc = neg ? '' : a[0].slice(0, 240); }));
def('if', 'clock rate <300-4000000>', forIfs((p, a, neg, k, s) => {
  if (p.media !== 'serial') throw INV;
  const ok = [1200, 2400, 4800, 9600, 19200, 38400, 56000, 64000, 72000, 125000, 128000, 148000, 250000, 500000, 800000, 1000000, 1300000, 2000000, 4000000];
  if (!neg && !ok.includes(a[0])) fail(`unknown clock rate`);
  if (!neg && p.link && !isDce(s.d, p)) { s.p('This command applies only to DCE interfaces'); return; }
  p.clock = neg ? 0 : a[0];
}));
def('if', 'bandwidth <1-10000000>', forIfs((p, a, neg) => { p.bw = neg ? 0 : a[0]; }));
def('if', 'delay <1-16777215>', forIfs((p, a, neg) => { p.delay = neg ? 0 : a[0]; }));
def('if', 'encapsulation dot1Q <1-4094> [native]', forIfs((p, a, neg, k) => { if (!p.parent) throw INV; p.dot1q = neg ? null : a[0]; p.nativeTag = k.includes('native'); }));
def('if', 'encapsulation ppp|hdlc', forIfs((p, a, neg, k) => { if (p.media !== 'serial') throw INV; p.enc = neg || k[1] === 'hdlc' ? '' : 'ppp'; }));
def('if', 'ip helper-address A.B.C.D', forIfs((p, a, neg, k, s) => { l3ok(s, p); p.helper = p.helper.filter(x => x !== a[0]); if (!neg) p.helper.push(a[0]); }));
def('if', 'ip access-group WORD in|out', forIfs((p, a, neg, k, s) => { l3ok(s, p); p.acl[k[2]] = neg ? null : String(a[0]); }));
def('if', 'ip nat inside|outside', forIfs((p, a, neg, k, s) => { l3ok(s, p); p.nat = neg ? '' : k[2]; }));
def('if', 'ip ospf cost <1-65535>', forIfs((p, a, neg) => { p.ospf.cost = neg ? null : a[0]; }));
def('if', 'ip ospf priority <0-255>', forIfs((p, a, neg) => { p.ospf.prio = neg ? null : a[0]; }));
def('if', 'ip ospf hello-interval <1-65535>', forIfs((p, a, neg) => { p.ospf.hello = neg ? null : a[0]; }));
def('if', 'ip ospf dead-interval <1-65535>', forIfs((p, a, neg) => { p.ospf.dead = neg ? null : a[0]; }));
def('if', 'duplex auto|full|half', forIfs((p, a, neg, k) => { physOnly(p); if (p.media === 'serial') throw INV; p.duplex = neg ? 'auto' : k[1]; }));
def('if', 'speed 10|100|1000|auto', forIfs((p, a, neg, k) => { physOnly(p); if (p.media === 'serial' || (k[1] === '1000' && !/^Gig/.test(p.name))) throw INV; p.speed = neg ? 'auto' : k[1]; }));
def('if', 'switchport', forIfs((p, a, neg, k, s) => { if (s.d.kind !== 'mls' || p.virtual) throw INV; p.sw.routed = !!neg; if (neg) { p.ip = p.mask = null; } }));
def('if', 'switchport mode access|trunk', forIfs((p, a, neg, k, s) => {
  swOk(s, p);
  if (!neg && k[2] === 'trunk' && s.d.kind === 'mls' && !p.sw.enc) fail('Command rejected: An interface whose trunk encapsulation is "Auto" can not be configured to "trunk" mode.');
  if (neg) p.sw.mode = initPort(s.d, { name: p.name, media: p.media }).sw.mode; else p.sw.mode = k[2];
}));
def('if', 'switchport mode dynamic auto|desirable', forIfs((p, a, neg, k, s) => { swOk(s, p); if (p.sw.ps) fail(`Command rejected: ${p.name} is a dynamic port.`); p.sw.mode = neg ? initPort(s.d, { name: p.name, media: p.media }).sw.mode : 'dynamic ' + k[3]; }));
def('if', 'switchport access vlan <1-4094>', forIfs((p, a, neg, k, s) => {
  swOk(s, p);
  if (neg) return void (p.sw.vlan = 1);
  if (ensureVlan(s.d, a[0]) && !s.replay) s.p(`% Access VLAN does not exist. Creating vlan ${a[0]}`);
  p.sw.vlan = a[0];
}));
def('if', 'switchport trunk native vlan <1-4094>', forIfs((p, a, neg, k, s) => { swOk(s, p); p.sw.native = neg ? 1 : a[0]; }));
def('if', 'switchport trunk allowed vlan LINE', forIfs((p, a, neg, k, s) => {
  swOk(s, p);
  const all = () => Array.from({ length: 4094 }, (_, i) => i + 1), cur = p.sw.allowed ? vlanList(p.sw.allowed) : all();
  const t = a[0].trim().split(/\s+/); let v;
  if (neg || t[0] === 'all') v = null;
  else if (t[0] === 'none') v = [];
  else if (t[0] === 'add') v = [...cur, ...vlanList(t[1])];
  else if (t[0] === 'remove') { const r = new Set(vlanList(t[1])); v = cur.filter(x => !r.has(x)); }
  else if (t[0] === 'except') { const r = new Set(vlanList(t[1])); v = all().filter(x => !r.has(x)); }
  else if (t.length === 1) v = vlanList(t[0]);
  else throw INV;
  p.sw.allowed = v === null || v.length === 4094 ? null : vlanText(v) || 'none';
}));
def('if', 'switchport trunk encapsulation dot1q|isl|negotiate', forIfs((p, a, neg, k, s) => { if (s.d.kind !== 'mls') throw INV; swOk(s, p); if (k[3] === 'isl') fail('% ISL is not supported in sturqnet'); p.sw.enc = neg || k[3] === 'negotiate' ? '' : 'dot1q'; }));
def('if', 'switchport nonegotiate', forIfs((p, a, neg, k, s) => { swOk(s, p); if (!neg && /^dynamic/.test(p.sw.mode)) fail('Conflict between \'nonegotiate\' and \'dynamic\' status.'); p.sw.nonego = !neg; }));
def('if', 'switchport port-security', forIfs((p, a, neg, k, s) => {
  swOk(s, p); if (!neg && p.sw.mode !== 'access' && p.sw.mode !== 'trunk') fail(`Command rejected: ${p.name} is a dynamic port.`);
  if (neg) return void (p.sw.ps = p.sw.ps && Object.assign(p.sw.ps, { on: false }));
  p.sw.ps = Object.assign(p.sw.ps || { max: 1, macs: [], sticky: false, viol: 'shutdown', count: 0 }, { on: true });
}));
const psCfg = fn => forIfs((p, a, neg, k, s) => { swOk(s, p); if (p.sw.mode !== 'access' && p.sw.mode !== 'trunk') fail(`Command rejected: ${p.name} is a dynamic port.`); p.sw.ps = p.sw.ps || { on: false, max: 1, macs: [], sticky: false, viol: 'shutdown', count: 0 }; fn(p.sw.ps, a, neg, k); });
def('if', 'switchport port-security maximum <1-132>', psCfg((ps, a, neg) => { ps.max = neg ? 1 : a[0]; }));
def('if', 'switchport port-security mac-address H.H.H', psCfg((ps, a, neg) => { const m = a[0].toUpperCase(); ps.macs = ps.macs.filter(x => x.mac !== m); if (!neg) ps.macs.push({ mac: m, sticky: false }); }));
def('if', 'switchport port-security mac-address sticky [H.H.H]', psCfg((ps, a, neg) => { if (a[0]) { const m = a[0].toUpperCase(); ps.macs = ps.macs.filter(x => x.mac !== m); if (!neg) ps.macs.push({ mac: m, sticky: true }); } else { ps.sticky = !neg; if (neg) ps.macs = ps.macs.filter(x => !x.sticky); } }));
def('if', 'switchport port-security violation protect|restrict|shutdown', psCfg((ps, a, neg, k) => { ps.viol = neg ? 'shutdown' : k[3]; }));
// EtherChannel (L2): members carry p.chan = {g, mode}; a new Port-channel copies the first member's switchport settings, later members copy the Port-channel's
const SW_KEYS = ['mode', 'vlan', 'native', 'allowed', 'enc', 'nonego'];
def('if', 'channel-group <1-48> mode on|active|passive|desirable|auto', forIfs((p, a, neg, k, s) => {
  swOk(s, p); if (isPo(p)) throw INV; if (neg) { p.chan = null; return; }
  const n = 'Port-channel' + a[0], po = ifByName(s.d, n);
  if (!po) { if (!s.replay) s.p(`Creating a port-channel interface Port-channel ${a[0]}\n`); const v = addVif(s.d, n); SW_KEYS.forEach(x => { v.sw[x] = p.sw[x]; }); }
  else SW_KEYS.forEach(x => { p.sw[x] = po.sw[x]; });
  p.chan = { g: a[0], mode: k[2] };
}));
def('if', 'channel-group', forIfs((p, a, neg) => { if (!neg) fail('% Incomplete command.\n'); p.chan = null; }));
def('if', 'spanning-tree portfast', forIfs((p, a, neg, k, s) => { swOk(s, p); p.sw.portfast = !neg; if (!neg && !s.replay) s.p(`%Warning: portfast should only be enabled on ports connected to a single\n host. Connecting hubs, concentrators, switches, bridges, etc... to this\n interface  when portfast is enabled, can cause temporary bridging loops.\n Use with CAUTION\n\n%Portfast has been configured on ${p.name} but will only\n have effect when the interface is in a non-trunking mode.`); }));
def('if', 'spanning-tree bpduguard enable|disable', forIfs((p, a, neg, k, s) => { swOk(s, p); p.sw.bpduguard = !neg && k[2] === 'enable'; }));
def('if', 'cdp enable', forIfs((p, a, neg) => { p.cdpOff = !!neg; }));
// ---- keep layer: PT commands accepted, shown, saved and reloaded, but not simulated
// ponytail: text only, no behaviour; give a command real behaviour when a lab needs it (lldp, ntp, aaa, dhcpv6 ... come next)
// pos = running-config slot (show.js runConfig): boot after hostname, aaa after enable, cef after "no ipv6 cef", lic before "ip ssh", pre before
// spanning-tree mode, preif before the interfaces, post before "ip classless", fe before "ip flow-export version", svc before "line con", tail before "end"
const keepRes = s => s.raw != null ? s.raw : s.res.join(' ').replace(/\/ (\d)/g, '/$1'); // replay keeps the file's text, the CLI the resolved words
const KEEP_MODES = {};
function keep(spec, pos, mode) {
  def('config', spec, (s, a, neg) => {
    const X = s.d.cfg.extra, t = keepRes(s), k = t.trim(), i = X.findIndex(e => e.lines[0].trim() === k);
    if (neg && s.raw == null) { const j = i >= 0 ? i : X.findIndex(e => e.lines[0].startsWith(k + ' ')); if (j >= 0) X.splice(j, 1); return; }
    const e = i >= 0 ? X[i] : X[X.push({ lines: [t], pos }) - 1];
    if (mode) { s.mode = mode; s.ctx = { blk: e }; }
  });
}
const keepLine = (lvl, home, child) => (s, a, neg) => {
  const L = s.ctx.blk.lines, r = keepRes(s);
  if (neg && s.raw == null) { const i = L.findIndex((l, j) => j && l.trim() === r); if (i > 0) { L.splice(i, 1); return; } }
  L.push(s.raw != null ? s.raw : ' '.repeat(lvl) + (neg ? 'no ' : '') + r);
  s.mode = child || home;
};
// mode: prompt, parent mode (nested modes take the parent's commands too, IOS walks back up the same way), sub-commands ("spec > child" opens a nested mode)
function keepMode(m, prompt, up, specs) {
  PROMPTS[m] = prompt; TREE_OF[m] = m; KEEP_MODES[m] = specs;
  def(m, 'end', s => s.endConfig());
  def(m, 'exit', s => { s.mode = up || 'config'; if (!up) s.ctx = {}; });
  for (const sp of specs) { const [spec, child] = sp.split(' > '); def(m, spec, keepLine(up ? 2 : 1, m, child)); }
  for (const sp of KEEP_MODES[up] || []) { const [spec, child] = sp.split(' > '); def(m, spec, keepLine(1, up, child)); }
}
const kw = (words, rest = 'LINE') => words.split(' ').map(w => w + ' ' + rest);
keepMode('kc', '(config-keychain)#', '', ['key <0-2147483647> > kck']);
keepMode('kck', '(config-keychain-key)#', 'kc', kw('key-string accept-lifetime send-lifetime cryptographic-algorithm'));
keepMode('cmap', '(config-cmap)#', '', kw('match description'));
keepMode('pmap', '(config-pmap)#', '', ['class LINE > pmapc', 'description LINE']);
keepMode('pmapc', '(config-pmap-c)#', 'pmap', [...kw('set police bandwidth priority shape service-policy'), ...kw('inspect drop pass', '[LINE]')]);
keepMode('pamap', '(config-profile)#', '', kw('alert audit-trail max-incomplete one-minute tcp udp icmp sessions dns-timeout'));
keepMode('zone', '(config-sec-zone)#', '', kw('description'));
keepMode('zpair', '(config-sec-zone-pair)#', '', kw('service-policy description'));
keepMode('isakmp', '(config-isakmp)#', '', kw('encryption authentication group hash lifetime'));
keepMode('isakmpg', '(config-isakmp-group)#', '', kw('key pool netmask dns domain acl save-password include-local-lan', '[LINE]'));
keepMode('cmapc', '(config-crypto-map)#', '', [...kw('set match description'), 'reverse-route [LINE]']);
keepMode('trans', '(cfg-crypto-trans)#', '', kw('mode'));
keepMode('dhcp6', '(config-dhcpv6)#', '', kw('address dns-server domain-name prefix-delegation import information'));
keepMode('rtr', '(config-rtr)#', '', [...kw('router-id eigrp passive-interface default-information redistribute area auto-cost distance timers maximum-paths metric variance split-horizon poison-reverse port'),
  'shutdown', 'log-adjacency-changes [LINE]']);
keepMode('fexp', '(config-flow-exporter)#', '', kw('destination source transport export-protocol description template option'));
keepMode('frec', '(config-flow-record)#', '', kw('match collect description'));
keepMode('fmon', '(config-flow-monitor)#', '', kw('record exporter cache description'));
keepMode('tel', '(config-telephony)#', '', kw('max-ephones max-dn ip auto auto-reg-ephone create system time-format date-format voicemail keepalive load dialplan-pattern transfer-system transfer-pattern'));
keepMode('edn', '(config-ephone-dn)#', '', kw('number name label description call-forward huntstop preference'));
keepMode('eph', '(config-ephone)#', '', kw('mac-address type button device-security-mode username description restart reset'));
keepMode('dial', '(config-dial-peer)#', '', kw('destination-pattern session codec incoming port description dtmf-relay'));
keepMode('vpdn', '(config-vpdn)#', '', ['accept-dialin > vpdnin', 'request-dialin > vpdnin', 'description LINE']);
keepMode('vpdnin', '(config-vpdn-acc-in)#', 'vpdn', kw('protocol virtual-template'));
keepMode('bba', '(config-bba-group)#', '', kw('virtual-template sessions'));
keep('boot system LINE', 'boot');
keep('aaa new-model', 'aaa'); keep('aaa authentication|authorization|accounting|session-id LINE', 'aaa'); keep('ip dhcp relay information LINE', 'aaa');
keep('ipv6 dhcp pool WORD', 'cef', 'dhcp6'); keep('ipv6 local pool LINE', 'cef'); keep('vpdn enable', 'cef'); keep('vpdn-group WORD', 'cef', 'vpdn');
keep('crypto isakmp policy <1-10000>', 'lic', 'isakmp'); keep('crypto isakmp client configuration group WORD', 'lic', 'isakmpg'); keep('crypto isakmp key LINE | crypto isakmp nat LINE', 'lic');
keep('crypto ipsec transform-set LINE', 'lic', 'trans'); keep('crypto ipsec security-association LINE', 'lic');
keep('crypto map WORD <1-65535> [LINE] | crypto dynamic-map WORD <1-65535>', 'lic', 'cmapc'); keep('crypto map WORD client|isakmp LINE', 'lic');
keep('flow exporter WORD', 'lic', 'fexp'); keep('flow record WORD', 'lic', 'frec'); keep('flow monitor WORD', 'lic', 'fmon');
keep('ip host LINE | ip dhcp snooping [LINE] | ip arp inspection LINE | lldp run | mls qos [LINE] | ip scp server enable | license boot LINE | login block-for LINE | login on-failure|on-success LINE | security passwords LINE', 'pre');
keep('key chain WORD', 'preif', 'kc'); keep('class-map [LINE]', 'preif', 'cmap'); keep('policy-map [LINE]', 'preif', 'pmap'); keep('parameter-map LINE', 'preif', 'pamap');
keep('zone security WORD', 'preif', 'zone'); keep('zone-pair security LINE', 'preif', 'zpair'); keep('bba-group pppoe WORD', 'preif', 'bba');
keep('ip inspect LINE | ip ftp LINE | spanning-tree portfast default | spanning-tree portfast bpduguard default | spanning-tree portfast bpdufilter default', 'preif');
keep('ipv6 router ospf <1-65535> | ipv6 router eigrp <1-65535> | ipv6 router rip WORD', 'post', 'rtr'); keep('ip local pool LINE', 'post');
keep('ip flow-export destination LINE | ip flow-export source LINE', 'fe');
keep('radius-server LINE | tacacs-server LINE | snmp-server LINE | logging LINE', 'svc');
keep('telephony-service', 'svc', 'tel'); keep('ephone-dn <1-288>', 'svc', 'edn'); keep('ephone <1-288>', 'svc', 'eph'); keep('dial-peer voice <1-2147483647> voip|pots', 'svc', 'dial');
keep('ntp LINE | monitor session LINE', 'tail');
// interface and line lines, kept in p.extra / line.extra
const keepIf = forIfs((p, a, neg, k, s) => {
  const t = keepRes(s).replace(/^\s+/, ''), i = p.extra.indexOf(t);
  if (neg && s.raw == null) { if (i >= 0) p.extra.splice(i, 1); else p.extra.push('no ' + t); } else if (i < 0) p.extra.push(t);
});
for (const spec of ['ip dhcp snooping trust | ip dhcp snooping limit LINE | ip arp inspection trust | ip arp inspection limit LINE | switchport voice vlan LINE | switchport protected',
  'ipv6 ospf LINE | ipv6 eigrp LINE | ipv6 rip LINE | ipv6 dhcp LINE | ipv6 nd LINE | ipv6 address autoconfig [default] | ipv6 address dhcp [rapid-commit] | ipv6 mtu LINE | ipv6 nat [LINE] | ipv6 traffic-filter LINE',
  'ip ospf authentication [LINE] | ip ospf authentication-key LINE | ip ospf message-digest-key LINE | ip ospf network LINE | ip authentication LINE | ip summary-address LINE | ip hello-interval LINE | ip hold-time LINE',
  'ip mtu LINE | ip tcp LINE | ip unnumbered LINE | ip flow ingress|egress | ip inspect LINE | ip virtual-reassembly [LINE] | ip verify LINE | ip igmp LINE | ip pim LINE | ip split-horizon [LINE] | ip proxy-arp | ip redirects | ip unreachables | ip policy LINE',
  'ppp LINE | encapsulation frame-relay [LINE] | frame-relay LINE | pppoe enable [LINE] | pppoe-client LINE | peer LINE | dialer LINE | tunnel LINE | mtu LINE | keepalive [LINE] | service-policy LINE | zone-member security LINE | crypto map LINE',
  'mls qos LINE | spanning-tree bpdufilter LINE | spanning-tree guard LINE | spanning-tree link-type LINE | spanning-tree cost LINE | spanning-tree port-priority LINE | storm-control LINE | lldp transmit|receive | power inline LINE']) def('if', spec, keepIf);
def('line', 'accounting LINE | authorization LINE | access-class LINE | ipv6 access-class LINE | stopbits LINE | absolute-timeout LINE | session-timeout LINE | motd-banner | exec-banner', forLines((l, a, neg, k, s) => {
  const t = keepRes(s).replace(/^\s+/, ''); l.extra = (l.extra || []).filter(x => x !== t); if (!neg || s.raw != null) l.extra.push(t);
}));
Object.assign(HELP, { aaa: 'Authentication, Authorization and Accounting.', ntp: 'Configure NTP', 'class-map': 'Configure Class Map', 'policy-map': 'Configure QoS Policy Map',
  'parameter-map': 'parameter map', zone: 'FW with zoning', 'zone-pair': 'Zone pair command', 'snmp-server': 'Modify SNMP engine parameters', 'radius-server': 'Modify RADIUS query parameters',
  'tacacs-server': 'Modify TACACS query parameters', lldp: 'Global LLDP configuration subcommands', mls: 'mls global commands', boot: 'Modify system boot parameters', license: 'Configure license features',
  'telephony-service': 'Configure Cisco Call Manager Express', ephone: 'Configure ephone', 'ephone-dn': 'Configure ephone-dn', 'dial-peer': 'Dial Map (Peer) configuration commands',
  'vpdn-group': 'VPDN group configuration', vpdn: 'Virtual Private Dialup Network', 'bba-group': 'Configure BBA Group', monitor: 'Monitoring different system events', isakmp: 'Configure ISAKMP policy',
  ipsec: 'Configure IPSEC policy', 'dynamic-map': 'Specify a dynamic crypto map template', 'key-string': 'Set key string', snooping: 'DHCP Snooping', 'zone-member': 'Apply zone name' });
// ---- help texts
Object.assign(HELP, {
  enable: 'Turn on privileged commands', disable: 'Turn off privileged commands', exit: 'Exit from the EXEC', logout: 'Exit from the EXEC', quit: 'Exit from the EXEC',
  configure: 'Enter configuration mode', terminal: 'Configure from the terminal', copy: 'Copy from one file to another', write: 'Write running configuration to memory, network, or terminal',
  erase: 'Erase a filesystem', reload: 'Halt and perform a cold restart', ping: 'Send echo messages', traceroute: 'Trace route to destination', telnet: 'Open a telnet connection',
  ssh: 'Open a secure shell client connection', show: 'Show running system information', clock: 'Manage the system clock', clear: 'Reset functions', dir: 'List files on a filesystem',
  debug: 'Debugging functions (see also \'undebug\')', undebug: 'Disable debugging functions (see also \'debug\')', setup: 'Run the SETUP command facility',
  'running-config': 'Copy from current system configuration', 'startup-config': 'Copy from startup configuration', memory: 'Write to NV memory',
  end: 'Exit from configure mode', hostname: 'Set system\'s network name', secret: 'Assign the privileged level secret', password: 'Assign the privileged level password',
  service: 'Modify use of network based services', 'password-encryption': 'Encrypt system passwords', banner: 'Define a login banner', motd: 'Set Message of the Day banner',
  ip: 'Global IP configuration subcommands', 'domain-lookup': 'Enable IP Domain Name System hostname translation', 'domain-name': 'Define the default domain name',
  'name-server': 'Specify address of name server to use', username: 'Establish User Name Authentication', crypto: 'Encryption module', route: 'Establish static routes',
  routing: 'Enable IP routing', 'default-gateway': 'Specify default gateway (if not routing IP)', dhcp: 'Configure DHCP server and relay parameters',
  'excluded-address': 'Prevent DHCP from assigning certain addresses', pool: 'Configure DHCP address pools', interface: 'Select an interface to configure',
  router: 'Enable a routing process', rip: 'Routing Information Protocol (RIP)', ospf: 'Open Shortest Path First (OSPF)', eigrp: 'Enhanced Interior Gateway Routing Protocol (EIGRP)',
  'access-list': 'Add an access list entry', vlan: 'Vlan commands', 'spanning-tree': 'Spanning Tree Subsystem', cdp: 'Global CDP configuration subcommands', line: 'Configure a terminal line',
  nat: 'NAT configuration commands', no: 'Negate a command or set its defaults', do: 'To run exec commands in config mode',
  network: 'Network number', 'default-router': 'Default routers', 'dns-server': 'DNS servers', version: 'Set routing protocol version', 'auto-summary': 'Enable automatic network number summarization',
  'passive-interface': 'Suppress routing updates on an interface', 'default-information': 'Control distribution of default information', 'router-id': 'router-id for this OSPF process',
  address: 'Set the IP address of an interface', shutdown: 'Shutdown the selected interface', description: 'Interface specific description', bandwidth: 'Set bandwidth informational parameter',
  encapsulation: 'Set encapsulation type for an interface', 'helper-address': 'Specify a destination address for UDP broadcasts', 'access-group': 'Specify access control for packets',
  switchport: 'Set switching mode characteristics', mode: 'Set trunking mode of the interface', access: 'Set access mode characteristics of the interface', trunk: 'Set trunking characteristics of the interface',
  'port-security': 'Security related command', nonegotiate: 'Device will not engage in negotiation protocol on this interface', duplex: 'Configure duplex operation.', speed: 'Configure speed operation.',
  login: 'Enable password checking', transport: 'Define transport protocols for line', 'exec-timeout': 'Set the EXEC timeout', logging: 'Modify message logging facilities',
  name: 'Ascii name of the VLAN', permit: 'Specify packets to forward', deny: 'Specify packets to reject', remark: 'Access list entry comment', standard: 'Standard Access List', extended: 'Extended Access List',
  console: 'Primary terminal line', vty: 'Virtual terminal', aux: 'Auxiliary line', rate: 'Configure serial interface clock speed', portfast: 'Spanning tree portfast options',
  '#A.B.C.D': '', '#WORD': '', '#LINE': '',
});
const setHelp = (mode, path, t) => { let n = TREES[mode]; for (const k of path.split(' ')) n = n && n.kw.get(k); if (n) n.help = t; };
for (const m of SUB_TREES.split(' ')) { setHelp(m, 'exit', m === 'if' ? 'Exit from interface configuration mode' : m === 'line' ? 'Exit from line configuration mode' : m === 'vlan' ? 'Apply changes, bump revision number, and exit mode' : 'Exit from ' + ({ rip: 'routing protocol', ospf: 'routing protocol', eigrp: 'routing protocol', dhcp: 'DHCP pool', std: 'access-list', ext: 'access-list' }[m] || '') + ' configuration mode'); setHelp(m, 'end', 'Exit from configure mode'); }
setHelp('config', 'exit', 'Exit from configure mode'); setHelp('config', 'enable', 'Modify enable password parameters'); setHelp('if', 'ip', 'Interface Internet Protocol config commands');
setHelp('exec', 'clock', 'Manage the system clock'); setHelp('rip', 'network', 'Enable routing on an IP network'); setHelp('ospf', 'network', 'Enable routing on an IP network'); setHelp('eigrp', 'network', 'Enable routing on an IP network');
setHelp('line', 'password', 'Set a password'); setHelp('exec', 'configure terminal', 'Configure from the terminal');
HELP.ipv6 = 'IPv6 configuration commands'; HELP['unicast-routing'] = 'Enable unicast routing'; HELP['link-local'] = 'Use link-local address'; HELP['eui-64'] = 'Use eui-64 interface identifier';
HELP['#X:X:X:X::X'] = ''; setHelp('if', 'ipv6', 'IPv6 interface subcommands'); setHelp('if', 'ipv6 enable', 'Enable IPv6 on interface'); setHelp('if', 'ipv6 address', 'Configure IPv6 address on interface');
setHelp('config', 'ipv6 route', 'Configure static routes');
// keep layer words that mean something else elsewhere (host in ACLs, key in crypto key ...) get their help per path
[['config', 'key', 'Key management'], ['config', 'key chain', 'Key-chain management'], ['config', 'ip host', 'Add an entry to the ip hostname table'], ['config', 'security', 'Infra Security CLIs'], ['config', 'ip local', 'Specify local options'],
  ['config', 'ip inspect', 'Context-based Access Control Engine'], ['config', 'crypto map', 'Enter a crypto map'], ['config', 'ip scp', 'Scp commands'], ['config', 'ip ftp', 'FTP configuration commands'],
  ['config', 'flow', 'Global Flow configuration subcommands'], ['if', 'ip dhcp snooping trust', 'DHCP Snooping trust config'], ['if', 'ppp', 'Point-to-Point Protocol'],
  ['if', 'tunnel', 'protocol-over-protocol tunneling'], ['if', 'mtu', 'Set the interface Maximum Transmission Unit (MTU)'], ['if', 'service-policy', 'Configure QoS Service Policy']].forEach(h => setHelp(...h));
HELP.standby = 'HSRP interface configuration commands'; HELP.preempt = 'Overthrow lower priority Active routers'; setHelp('if', 'standby ip', 'Enable HSRP and set the virtual IP address'); setHelp('if', 'standby priority', 'Priority level');
HELP.vtp = 'Configure global VTP state'; setHelp('config', 'vtp mode', 'Configure VTP device mode'); setHelp('config', 'vtp domain', 'Set the name of the VTP administrative domain.'); setHelp('config', 'vtp password', 'Set the password for the VTP administrative domain'); setHelp('config', 'vtp version', 'Set the adminstrative domain to VTP version');
setHelp('config', 'vtp mode server', 'Set the device to server mode.'); setHelp('config', 'vtp mode client', 'Set the device to client mode.'); setHelp('config', 'vtp mode transparent', 'Set the device to transparent mode.');
setHelp('if', 'channel-group', 'Etherchannel/port bundling configuration'); HELP.active = 'Enable LACP unconditionally'; HELP.passive = 'Enable LACP only if a LACP device is detected'; HELP.desirable = 'Enable PAgP unconditionally'; HELP.on = 'Enable Etherchannel only';
{ const n = TREES.if.kw.get('channel-group').args[0], m = n.kw.get('mode'); n.help = 'Channel group number'; m.help = 'Etherchannel Mode of the interface'; m.kw.get('auto').help = 'Enable PAgP only if a PAgP device is detected'; }
