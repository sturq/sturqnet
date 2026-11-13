// ---- show.js: running-config per model family, config replay, reload/boot, show commands
// Families: r15 (1941/2901/2911), r12 (1841/2811/ISR4331), rpt (Router-PT), s15 (2960), s12 (2950/Switch-PT), mls (3560).
// The '!' counts follow real PT 9 output so saved files look native; PT replays RUNNINGCONFIG lines on load.
const ETX = '\x03';
const famOf = d => d.kind === 'mls' ? 'mls' : d.kind === 'switch' ? (/^2960/.test(d.model) ? 's15' : 's12') : d.model === 'Router-PT' ? 'rpt' : /^15\.1/.test(MODELS[d.model].ios) ? 'r15' : 'r12';
const bang = n => Array(n).fill('!');
const blk = a => (a = a.filter(Boolean)).length ? [...a, '!'] : [];
const defMode = d => initPort(d, { name: 'x', media: 'copper' }).sw.mode;
const shortIf = n => n.replace(/^GigabitEthernet/, 'Gi').replace(/^FastEthernet/, 'Fa').replace(/^Serial/, 'Se').replace(/^Ethernet/, 'Et').replace(/^Loopback/, 'Lo').replace(/^Vlan/, 'Vl').replace(/^TenGigabitEthernet/, 'Te').replace(/^Port-channel/, 'Po');
// a bundled member's MAC/STP entries belong to its Port-channel
const chanIf = (d, n) => { const p = portOf(d, n); return p && p.chan && bundled(d, p) ? 'Port-channel' + p.chan.g : n; };
const lmac = m => (m || '').toLowerCase();
// operational trunk: static trunk, or DTP (desirable<->auto/desirable/trunk); nonegotiate peers send no DTP
function trunkOper(d, p) {
  if (!isL2(d) || p.virtual || p.sw.routed) return false;
  const m = p.sw.mode; if (m === 'trunk') return true; if (m === 'access') return false;
  const pe = p.link && peerOf(d, p); if (!pe || !isL2(pe.dev) || pe.port.sw.routed || pe.port.sw.nonego) return false;
  const o = pe.port.sw.mode;
  return o === 'trunk' || o === 'dynamic desirable' || (m === 'dynamic desirable' && o === 'dynamic auto');
}
const vlanOnTrunk = (p, v) => !p.sw.allowed || (p.sw.allowed !== 'none' && vlanList(p.sw.allowed).includes(v));
// [status, protocol] as IOS prints them
function ifStatus(d, p) {
  if (p.shut) return ['administratively down', 'down'];
  if (d.power === false) return ['down', 'down'];
  if (p.parent) return ifStatus(d, ifByName(d, p.parent));
  if (isPo(p)) return poMembers(d, p.name).some(q => bundled(d, q)) ? ['up', 'up'] : ['down', 'down'];
  if (/^Loop/.test(p.name)) return ['up', 'up'];
  if (/^Tunnel/.test(p.name)) return ['up', greUp(d, p) ? 'up' : 'down'];
  if (/^Vlan/.test(p.name)) {
    const v = +p.name.slice(4), up = d.cfg.vlans[v] && d.ports.some(q => !q.sw.routed && (trunkOper(d, q) ? vlanOnTrunk(q, v) : q.sw.vlan === v) && ifStatus(d, q)[1] === 'up');
    return ['up', up ? 'up' : 'down'];
  }
  if (p.errdis) return ['down', 'down'];
  const pe = p.link && peerOf(d, p);
  if (pe && !pe.port) return on(pe.dev) ? ['up', 'up'] : ['down', 'down']; // ponytail: peer is an unsimulated device, its link counts as plugged in
  if (!pe || pe.dev.power === false || pe.port.shut || pe.port.errdis) return ['down', 'down'];
  if (p.media === 'serial' && (p.enc || '') !== (pe.port.enc || '')) return ['up', 'down'];
  if (p.enc === 'ppp' && !(pppAuthOk(d, p, pe.dev, pe.port) && pppAuthOk(pe.dev, pe.port, d, p))) return ['up', 'down'];
  return ['up', 'up'];
}
function ifBlock(d, p) {
  // ponytail: 2950 writes "interface Port-channel 5" (PT span sample); Switch-PT unverified, kept without space
  const L = ['interface ' + (isPo(p) && /^2950/.test(d.model) ? p.name.replace(/\d+$/, ' $&') : p.name)], sw = isL2(d) && (!p.virtual || isPo(p)) && !p.sw.routed, x = p.extra.map(e => ' ' + e);
  if (p.desc) L.push(' description ' + p.desc);
  if (p.bw) L.push(' bandwidth ' + p.bw);
  if (p.delay) L.push(' delay ' + p.delay);
  if (sw) {
    const s = p.sw, ps = s.ps;
    if (d.kind === 'mls' && s.enc) L.push(' switchport trunk encapsulation dot1q');
    if (s.vlan !== 1) L.push(' switchport access vlan ' + s.vlan);
    if (s.native !== 1) L.push(' switchport trunk native vlan ' + s.native);
    if (s.allowed) L.push(' switchport trunk allowed vlan ' + s.allowed);
    L.push(...x);
    if (s.mode !== defMode(d)) L.push(' switchport mode ' + s.mode);
    if (s.nonego) L.push(' switchport nonegotiate');
    if (ps) {
      if (ps.on) L.push(' switchport port-security');
      if (ps.max !== 1) L.push(' switchport port-security maximum ' + ps.max);
      if (ps.sticky) L.push(' switchport port-security mac-address sticky');
      ps.macs.forEach(m => L.push(' switchport port-security mac-address ' + (m.sticky ? 'sticky ' : '') + lmac(m.mac)));
      if (ps.viol !== 'shutdown') L.push(' switchport port-security violation ' + ps.viol);
    }
    if (p.chan) L.push(` channel-group ${p.chan.g} mode ${p.chan.mode}`); // ponytail: position before spanning-tree unverified against PT
    if (s.portfast) L.push(' spanning-tree portfast');
    if (s.bpduguard) L.push(' spanning-tree bpduguard enable');
    if (p.duplex !== 'auto') L.push(' duplex ' + p.duplex);
    if (p.speed !== 'auto') L.push(' speed ' + p.speed);
  } else {
    if (d.kind === 'mls' && !p.virtual) L.push(' no switchport');
    if (p.dot1q) L.push(' encapsulation dot1Q ' + p.dot1q + (p.nativeTag ? ' native' : ''));
    if (p.ip) { L.push(` ip address ${p.ip} ${p.mask}`); p.sec.forEach(([a, m]) => L.push(` ip address ${a} ${m} secondary`)); }
    else if (p.dhcpc || !x.some(e => /^ ip unnumbered /.test(e))) L.push(p.dhcpc ? ' ip address dhcp' : ' no ip address');
    p.helper.forEach(h => L.push(' ip helper-address ' + h));
    if (p.acl.in) L.push(` ip access-group ${p.acl.in} in`);
    if (p.acl.out) L.push(` ip access-group ${p.acl.out} out`);
    if (p.nat) L.push(' ip nat ' + p.nat);
    const o = p.ospf;
    if (o.cost != null) L.push(' ip ospf cost ' + o.cost);
    if (o.prio != null) L.push(' ip ospf priority ' + o.prio);
    if (o.hello != null) L.push(' ip ospf hello-interval ' + o.hello);
    if (o.dead != null) L.push(' ip ospf dead-interval ' + o.dead);
    (p.hsrp || []).forEach(h => { const n = h.g ? h.g + ' ' : ''; if (h.ip) L.push(` standby ${n}ip ${h.ip}`); if (h.prio !== 100) L.push(` standby ${n}priority ${h.prio}`); if (h.pre) L.push(` standby ${n}preempt`); }); // ponytail: position among the ip lines unverified against PT
    if (p.enc) L.push(' encapsulation ' + p.enc);
    if (p.media === 'serial' && p.clock && (!p.link || isDce(d, p))) L.push(' clock rate ' + p.clock);
    const tun = /^Tunnel/.test(p.name); // PT keeps a tunnel's lines in typed order
    L.push(...x.filter(e => tun || !/^ ipv6 /.test(e)));
    if (!p.virtual && p.media !== 'serial' && d.kind !== 'switch') L.push(' duplex ' + p.duplex, ' speed ' + p.speed);
    if (!tun) L.push(...x.filter(e => /^ ipv6 /.test(e))); // PT prints ipv6 after duplex/speed
  }
  if (p.cdpOff) L.push(' no cdp enable');
  if (p.shut) L.push(' shutdown');
  return L;
}
const lineProps = (d, l) => [l.timeout && ` exec-timeout ${l.timeout[0]} ${l.timeout[1]}`, l.priv != null && ' privilege level ' + l.priv, l.pw && ' password ' + pwShow(d, l.pw),
  l.sync && ' logging synchronous', l.login === true ? ' login' : l.login ? ' login ' + l.login : null, l.transport && ' transport input ' + l.transport, ...(l.extra || []).map(e => ' ' + e)].filter(Boolean);
function vtyGroups(d) { // consecutive identical vty lines, never across the 4/5 boundary
  const v = d.cfg.lines.vty, out = []; let i = 0;
  while (i < v.length) {
    const k = JSON.stringify(lineProps(d, v[i])); let j = i;
    while (j + 1 < v.length && j + 1 !== 5 && JSON.stringify(lineProps(d, v[j + 1])) === k) j++;
    out.push('line vty ' + i + (j > i ? ' ' + j : ''), ...lineProps(d, v[i])); i = j + 1;
  }
  return out;
}
function runConfig(d) {
  const c = d.cfg, f = famOf(d), R = f[0] === 'r', o = [];
  const E = blk([c.secret && 'enable secret 5 ' + c.secret, c.enablePw && 'enable password ' + pwShow(d, c.enablePw)]);
  const X = blk(c.dhcpExcl.map(([a, b]) => 'ip dhcp excluded-address ' + a + (b !== a ? ' ' + b : '')));
  const P = Object.values(c.pools).flatMap((p, i) => [i ? '!' : '', 'ip dhcp pool ' + p.name, p.net && ` network ${p.net} ${p.mask}`, p.gw && ' default-router ' + p.gw,
    p.dns && ' dns-server ' + p.dns, p.domain && ' domain-name ' + p.domain, ...p.extra.map(x => ' ' + x)]).filter(Boolean);
  const U = blk(c.users.map(u => 'username ' + u.name + (u.priv !== 1 ? ' privilege ' + u.priv : '') + (u.secret ? ' secret 5 ' + u.secret : u.pw != null ? ' password ' + (c.pwEnc ? '7 ' + type7(u.pw) : '0 ' + u.pw) : '')));
  const ext = pos => c.extra.filter(e => e.pos === pos).flatMap(e => e.lines);
  // keep-layer slots (cmds.js keep): a block is followed by "!", consecutive class-maps are not
  const blks = pos => c.extra.filter(e => e.pos === pos).flatMap((e, i, a) => e.lines.length < 2 || (/^class-map /.test(e.lines[0]) && /^class-map /.test(a[i + 1]?.lines[0])) ? e.lines : [...e.lines, '!']);
  const AAA = ext('aaa').flatMap(l => l === 'aaa new-model' ? [l, '!'] : [l]), LIC = blks('lic'), SVC = blks('svc'), TAIL = ext('tail'), BOOT = ext('boot');
  const E2 = [...E, ...(AAA.length ? ['!', ...AAA] : [])], end = n => TAIL.length ? ['!', '!', ...TAIL, '!', 'end'] : [...bang(n), 'end'];
  const D = [...(R ? [] : [...blks('cef'), ...LIC]), R && !c.ipRouting && 'no ip routing', c.ssh && 'ip ssh version ' + c.ssh, c.sshTo && 'ip ssh time-out ' + c.sshTo, c.sshRetries != null && 'ip ssh authentication-retries ' + c.sshRetries,
    !c.domainLookup && 'no ip domain-lookup', c.domain && 'ip domain-name ' + c.domain, c.ns && 'ip name-server ' + c.ns, ...ext('pre')].filter(Boolean);
  const prio = {}; Object.entries(c.stpPrio).forEach(([v, p]) => (prio[p] = prio[p] || []).push(+v));
  const STP = ['spanning-tree mode ' + c.stpMode, f === 's15' && 'spanning-tree extend system-id', ...Object.entries(prio).map(([p, v]) => `spanning-tree vlan ${vlanText(v)} priority ${p}`)].filter(Boolean);
  o.push('!', 'version ' + MODELS[d.model].ios, 'no service timestamps log datetime msec', 'no service timestamps debug datetime msec', (c.pwEnc ? '' : 'no ') + 'service password-encryption', '!', 'hostname ' + c.hostname, ...(BOOT.length ? ['!', '!', ...BOOT] : []));
  if (R) {
    o.push(...bang(3), ...E2, ...X, ...bang(2), ...P, ...bang(3), (c.cef === false ? 'no ' : '') + 'ip cef', ...(c.ipv6r ? ['ipv6 unicast-routing', '!'] : []), 'no ipv6 cef', ...blks('cef').flatMap((l, i) => i ? [l] : ['!', l]), ...bang(3), ...U);
    if (f === 'r15') o.push('!', `license udi pid ${MODELS[d.model].pid} sn ${d.sn}`, ...bang(9)); else o.push(...bang(7));
    o.push(...(LIC.length ? [...LIC, ...bang(3)] : []), ...D, ...bang(2), ...(f === 'rpt' ? [] : STP), ...bang(6));
  } else if (f === 'mls') o.push(...bang(3), ...E2, ...X, ...bang(2), ...P, ...bang(3), ...(c.ipRouting ? ['ip routing'] : []), ...(c.ipv6r ? ['ipv6 unicast-routing'] : []), ...bang(3), ...U, ...bang(6), ...D, ...bang(2), ...STP, ...bang(6));
  else if (f === 's15') o.push('!', ...E2, ...X, ...P, '!', ...U, '!', ...D, ...bang(3), ...STP, '!');
  else o.push('!', ...E2, ...X, ...P, '!', ...U, ...D, '!', ...STP, '!');
  const PI = blks('preif'); if (PI.length) o.push(...(o.at(-1) === '!' ? [] : ['!']), ...PI, ...(PI.at(-1) === '!' ? [] : ['!']));
  for (const p of ifaces(d)) o.push(...ifBlock(d, p), '!', ...(/^Tunnel/.test(p.name) ? ['!'] : []));
  const A = [], acls = Object.values(c.acls);
  acls.filter(a => !a.numbered).forEach(a => A.push(`ip access-list ${a.std ? 'standard' : 'extended'} ${a.name}`, ...a.rules.map(r => ' ' + aceText(r)), '!'));
  const num = acls.filter(a => a.numbered).sort((a, b) => a.name - b.name).flatMap(a => a.rules.map(r => `access-list ${a.name} ${aceText(r)}`));
  if (num.length) A.push(...num, '!');
  const C = c.cdp ? [] : ['no cdp run', '!'], B = c.banner != null ? ['banner motd ' + ETX + c.banner + ETX] : [];
  if (R || f === 'mls') {
    for (const e of Object.values(c.eigrp)) o.push('router eigrp ' + e.asn, ...[e.rid && ' eigrp router-id ' + e.rid, ...e.passive.map(x => ' passive-interface ' + x),
      ...e.nets.map(n => ' network ' + n.net + (n.wild ? ' ' + n.wild : '')), ...e.extra.map(x => ' ' + x), ios15(d) ? e.auto && ' auto-summary' : !e.auto && ' no auto-summary'].filter(Boolean), '!');
    for (const r of Object.values(c.ospf)) o.push('router ospf ' + r.pid, ...[r.rid && ' router-id ' + r.rid, ' log-adjacency-changes', r.refBw !== 100 && ' auto-cost reference-bandwidth ' + r.refBw,
      ...r.passive.map(x => ' passive-interface ' + x), ...r.nets.map(n => ` network ${n.net} ${n.wild} area ${n.area}`), r.defOrig && ' default-information originate', ...r.extra.map(x => ' ' + x)].filter(Boolean), '!');
    const r = c.rip;
    if (r) o.push('router rip', ...[r.ver && ' version ' + r.ver, ...r.passive.map(x => ' passive-interface ' + x), ...r.nets.map(n => ' network ' + n), r.defOrig && ' default-information originate',
      ...r.extra.map(x => ' ' + x), !r.auto && ' no auto-summary'].filter(Boolean), '!');
    Object.values(c.natPools).forEach(n => o.push(`ip nat pool ${n.name} ${n.start} ${n.end} netmask ${n.mask}`));
    c.natRules.forEach(n => o.push(n.type === 'static' ? `ip nat inside source static ${n.local} ${n.global}` : `ip nat inside source list ${n.acl} ${n.ifc ? 'interface ' + n.ifc : 'pool ' + n.pool}${n.overload ? ' overload' : ''}`));
    o.push(...blks('post'), ...(f === 'mls' && c.defGw ? ['ip default-gateway ' + c.defGw] : []), 'ip classless', ...c.routes.map(r => `ip route ${r.net} ${r.mask} ${r.via}` + (r.ad !== 1 ? ' ' + r.ad : ' ')), '!', ...ext('fe'), 'ip flow-export version 9',
      ...(c.routes6.length ? ['!', ...c.routes6.map(r => `ipv6 route ${r.pfx} ${r.via}${r.nh ? ' ' + r.nh : ''}${r.ad !== 1 ? ' ' + r.ad : ''}`)] : []));
    o.push('!', '!', ...A, '!', ...C, ...(f === 'r15' ? [] : ['!']), '!', ...SVC, ...(SVC.length && SVC.at(-1) !== '!' ? ['!'] : []), ...B, ...bang(3), 'line con 0', ...lineProps(d, c.lines.con[0]), '!', 'line aux 0', ...lineProps(d, c.lines.aux[0]), '!', ...vtyGroups(d), ...end(f === 'mls' ? 4 : 3));
  } else {
    o.push(...blk([c.defGw && 'ip default-gateway ' + c.defGw]), ...blks('post'), ...A, ...C, ...SVC, ...B, ...bang(3), 'line con 0', ...lineProps(d, c.lines.con[0]), '!', ...vtyGroups(d), ...end(f === 's15' ? 4 : 2));
  }
  return o.join('\n');
}
const cfgShow = t => t.replace(/\x03/g, '^C');
const showRun = d => { const t = runConfig(d); return `Building configuration...\n\nCurrent configuration : ${t.length + 1} bytes\n` + cfgShow(t); };
// ---- replay a config text (startup-config, PT RUNNINGCONFIG, pasted). Unknown lines are kept verbatim in *.extra.
const SKIP_RE = /^(end$|version |(no )?service timestamps|(no )?ipv6 cef$|ip flow-export version|ip classless$|spanning-tree extend|Building configuration|Current configuration|Using \d+ (out of \d+ )?bytes)/;
function applyConfig(d, text) {
  const s = new Session(d, () => {}, 'replay'), c = d.cfg, L = text.replace(/\r/g, '').split('\n');
  s.replay = true; s.mode = 'config'; let fb = null, seenIf = false;
  for (let i = 0; i < L.length; i++) {
    const line = L[i].replace(/\s+$/, ''), t = line.trim(), sub = /^\s/.test(line);
    s.raw = L[i]; // keep commands (cmds.js) store the file's exact text
    if (!t || t[0] === '!' || (!sub && SKIP_RE.test(t))) continue;
    if (!sub) {
      fb = null; s.mode = 'config'; s.ctx = {};
      const bm = t.match(/^banner (motd|login|exec)\s+(\^C|\S)([\s\S]*)$/);
      if (bm) {
        let txt = bm[3], j = txt.indexOf(bm[2]);
        while (j < 0 && i + 1 < L.length) { txt += '\n' + L[++i]; j = txt.indexOf(bm[2]); }
        if (bm[1] === 'motd') c.banner = j < 0 ? txt : txt.slice(0, j);
        continue;
      }
      const lic = t.match(/^license udi pid \S+ sn (\S+)/); if (lic) { d.sn = lic[1]; continue; }
      if (/^interface /.test(t)) seenIf = true;
      if (s.exec(t)) { if (/^interface /.test(t)) s.ctx.ifs.forEach(n => ifByName(d, n).shut = false); } // listed without shutdown = up
      else { fb = { lines: [L[i]], pos: seenIf ? 'post' : 'pre' }; c.extra.push(fb); }
    } else if (fb) fb.lines.push(L[i]); // unknown lines verbatim, trailing blanks included
    else if (!s.exec(t)) {
      const x = s.ctx, r = L[i].replace(/^\s+/, '');
      if (x.ifs) x.ifs.forEach(n => { const p = ifByName(d, n); if (p) p.extra.push(r); });
      else if (x.r) x.r.extra.push(r);
      else if (x.pool) x.pool.extra.push(r);
      else if (x.lines) x.lines.forEach(l => (l.extra = l.extra || []).push(r));
      else if (x.blk) x.blk.lines.push(L[i]);
    }
    s.ask = s.raw = null; // prompting commands (crypto key ...) take their defaults
  }
  if (d.cons) d.cons.delete(s);
}
function reloadDev(d) {
  const st = d.cfg.startup;
  initState(d); d.cfg.startup = st; d.boot = Date.now();
  if (st) applyConfig(d, st);
  (d.cons || []).forEach(s => s.boot());
  netChanged();
}
// ---- version, boot, flash
const SWV = { // [software line, image size, rom, hw line]
  '1941': ['C1900 Software (C1900-UNIVERSALK9-M), Version 15.1(4)M5, RELEASE SOFTWARE (fc1)', 33591768, 'System Bootstrap, Version 15.1(4)M4, RELEASE SOFTWARE (fc1)', 'CISCO1941/K9 (revision 1.0) with 491520K/32768K bytes of memory.'],
  '2901': ['C2900 Software (C2900-UNIVERSALK9-M), Version 15.1(4)M4, RELEASE SOFTWARE (fc2)', 33591768, 'System Bootstrap, Version 15.1(4)M4, RELEASE SOFTWARE (fc1)', 'CISCO2901/K9 (revision 1.0) with 491520K/32768K bytes of memory.'],
  '2911': ['C2900 Software (C2900-UNIVERSALK9-M), Version 15.1(4)M4, RELEASE SOFTWARE (fc2)', 33591768, 'System Bootstrap, Version 15.1(4)M4, RELEASE SOFTWARE (fc1)', 'CISCO2911/K9 (revision 1.0) with 491520K/32768K bytes of memory.'],
  'ISR4331': ['ISR Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 15.5(3)S5, RELEASE SOFTWARE (fc2)', 486899872, 'IOS-XE ROMMON', 'ISR4331/K9 (1RU) processor with 1795979K/6147K bytes of memory.'],
  '1841': ['Software (C1841-ADVIPSERVICESK9-M), Version 12.4(15)T1, RELEASE SOFTWARE (fc2)', 33591768, 'System Bootstrap, Version 12.4(13r)T, RELEASE SOFTWARE (fc1)', '1841 (revision 5.0) with 114688K/16384K bytes of memory.'],
  '2811': ['Software (C2800NM-ADVIPSERVICESK9-M), Version 12.4(15)T1, RELEASE SOFTWARE (fc2)', 50938004, 'System Bootstrap, Version 12.1(3r)T2, RELEASE SOFTWARE (fc1)', '2811 (MPC860) processor (revision 0x200) with 60416K/5120K bytes of memory'],
  'Router-PT': ['Software (PT1000-I-M), Version 12.2(28), RELEASE SOFTWARE (fc5)', 5571584, 'System Bootstrap, Version 12.1(3r)T2, RELEASE SOFTWARE (fc1)', 'PT 1001 (PTSC2005) processor (revision 0x200) with 60416K/5120K bytes of memory'],
  '2960-24TT': ['Software (C2960-LANBASEK9-M), Version 15.0(2)SE4, RELEASE SOFTWARE (fc1)', 4670455, 'C2960 Boot Loader (C2960-HBOOT-M) Version 12.2(25r)FX, RELEASE SOFTWARE (fc4)', 'WS-C2960-24TT-L (PowerPC405) processor (revision B0) with 65536K bytes of memory.'],
  '2950-24': ['C2950 Software (C2950-I6Q4L2-M), Version 12.1(22)EA4, RELEASE SOFTWARE(fc1)', 3058048, 'C2950 Boot Loader (C2950-HBOOT-M) Version 12.1(11r)EA1, RELEASE SOFTWARE (fc1)', 'WS-C2950-24 (RC32300) processor (revision C0) with 21039K bytes of memory.'],
  '2950T-24': ['C2950 Software (C2950-I6Q4L2-M), Version 12.1(22)EA4, RELEASE SOFTWARE(fc1)', 3058048, 'C2950 Boot Loader (C2950-HBOOT-M) Version 12.1(11r)EA1, RELEASE SOFTWARE (fc1)', 'WS-C2950T-24 (RC32300) processor (revision C0) with 21039K bytes of memory.'],
  '3560-24PS': ['C3560 Software (C3560-ADVIPSERVICESK9-M), Version 12.2(37)SE1, RELEASE SOFTWARE (fc1)', 8662192, 'C3560 Boot Loader (C3560-HBOOT-M) Version 12.2(25r)SEC, RELEASE SOFTWARE (fc4)', 'WS-C3560-24PS (PowerPC405) processor (revision C0) with 122880K/8184K bytes of memory.'],
  'Switch-PT': ['PT3000 Software (PT3000-I6Q4L2-M), Version 12.1(22)EA4, RELEASE SOFTWARE(fc1)', 4414921, 'PT3000 Boot Loader (PT3000-HBOOT-M) Version 12.1(11r)EA1, RELEASE SOFTWARE (fc1)', 'PT3000 (PTSC2005) processor (revision C0) with 21039K bytes of memory.'],
};
const ifCount = d => { const n = {}; d.ports.forEach(p => { const t = p.media === 'serial' ? 'Low-speed serial(sync/async) network interface(s)' : /^Gig/.test(p.name) ? 'Gigabit Ethernet interfaces' : /^Fast/.test(p.name) ? 'FastEthernet interfaces' : 'Ethernet interfaces'; n[t] = (n[t] || 0) + 1; }); return Object.entries(n).map(([t, k]) => k + ' ' + t); };
function uptime(d) {
  const s = Math.floor((Date.now() - (d.boot || (d.boot = Date.now()))) / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60), dd = Math.floor(h / 24);
  return (dd ? `${dd} days, ` : '') + (h ? `${h % 24} hours, ` : '') + `${m % 60} minutes, ${s % 60} seconds`;
}
function showVersion(d) {
  const v = SWV[d.model], img = MODELS[d.model].img, sw = d.kind !== 'router';
  return [v[0], 'Compiled Wed 18-Jul-07 04:52 by pt_team', '', sw ? 'ROM: ' + v[2].split(' (')[0] : 'ROM: ' + v[2], '', `${d.cfg.hostname} uptime is ${uptime(d)}`, 'System returned to ROM by power-on',
    `System image file is "flash${sw ? '' : d.model === '1941' || /^29/.test(d.model) ? '0' : ''}:${img}"`, '', v[3], 'Processor board ID ' + d.sn, ...ifCount(d),
    ...(sw ? ['', '64K bytes of flash-simulated non-volatile configuration memory.', 'Base ethernet MAC Address       : ' + lmac(d.mac), 'System serial number            : ' + d.sn]
      : ['DRAM configuration is 64 bits wide with parity disabled.', '255K bytes of non-volatile configuration memory.', '249856K bytes of ATA System CompactFlash 0 (Read/Write)']),
    '', 'Configuration register is ' + (sw ? '0xF' : '0x2102'), ''].join('\n');
}
function bootText(d) {
  const v = SWV[d.model], img = MODELS[d.model].img, sw = d.kind !== 'router';
  return [v[2], ...(sw ? ['Base ethernet MAC Address: ' + lmac(d.mac), 'Xmodem file system is available.', 'Initializing Flash...', 'flashfs[0]: 1 files, 0 directories', 'Loading "flash:/' + img + '"...']
    : ['Initializing memory for ECC', '..', `${d.model} platform with 524288 Kbytes of main memory`, '', 'Readonly ROMMON initialized', 'program load complete, entry point: 0x80803000, size: 0x1b340', 'Self decompressing the image :']),
    '#'.repeat(70) + ' [OK]', '', v[0], '', v[3], 'Processor board ID ' + d.sn, ...ifCount(d), ''].join('\n');
}
function showFlash(d, dir) {
  const img = MODELS[d.model].img, sz = SWV[d.model][1], tot = d.kind === 'router' ? 255744000 : 64016384, free = tot - sz - 255819;
  const files = [[3, sz, img], [2, 28282, 'sigdef-category.xml'], [1, 227537, 'sigdef-default.xml']].slice(0, d.kind === 'router' && d.model !== 'Router-PT' ? 3 : 1);
  if (dir) return [`Directory of ${d.kind === 'router' ? 'flash0' : 'flash'}:/`, '', ...files.map(f => `    ${f[0]}  -rw-    ${String(f[1]).padStart(8)}          <no date>  ${f[2]}`), '', `${tot} bytes total (${free} bytes free)`].join('\n');
  return ['System flash directory:', 'File  Length   Name/status', ...files.map(f => `  ${f[0]}   ${String(f[1]).padEnd(8)} ${f[2]}`), `[${tot - free} bytes used, ${free} available, ${tot} total]`, `${Math.floor(tot / 1024)}K bytes of processor board System flash (Read/Write)`, ''].join('\n');
}
// ---- show commands
const IP_CODES15 = `Codes: L - local, C - connected, S - static, R - RIP, M - mobile, B - BGP
       D - EIGRP, EX - EIGRP external, O - OSPF, IA - OSPF inter area
       N1 - OSPF NSSA external type 1, N2 - OSPF NSSA external type 2
       E1 - OSPF external type 1, E2 - OSPF external type 2, E - EGP
       i - IS-IS, L1 - IS-IS level-1, L2 - IS-IS level-2, ia - IS-IS inter area
       * - candidate default, U - per-user static route, o - ODR
       P - periodic downloaded static route`;
const IP_CODES12 = IP_CODES15.replace('L - local, ', '');
const hms = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(x => String(x).padStart(2, '0')).join(':'); };
function routeLine(d, r, indent, showLen) {
  const code = (r.code + (r.cand ? '*' : '')).padEnd(indent), pfx = r.net + (showLen ? '/' + mask2len(r.mask) : '');
  if (r.code === 'C' || r.code === 'L' || (r.code === 'S' && r.hops.every(h => !h.via))) return r.hops.map((h, i) => (i ? ' '.repeat(indent) + '  ' : code + pfx) + ' is directly connected, ' + h.ifc).join('\n');
  const age = r.code === 'S' ? '' : ', ' + hms(Date.now() - r.t);
  return r.hops.map((h, i) => (i ? ' '.repeat(indent + pfx.length + 1) : code + pfx + ' ') + `[${r.ad}/${r.metric}] via ${h.via}${age}${h.ifc && r.code !== 'S' ? ', ' + h.ifc : ''}`).join('\n');
}
function showIpRoute(d) {
  const v15 = ios15(d), rs = (d.rt.routes || []).filter(r => v15 || r.code !== 'L'), out = [v15 ? IP_CODES15 : IP_CODES12, ''];
  const def = rs.find(r => r.net === '0.0.0.0' && r.mask === '0.0.0.0');
  out.push(def ? `Gateway of last resort is ${def.hops[0].via || '0.0.0.0'} to network 0.0.0.0` : 'Gateway of last resort is not set', '');
  const groups = new Map();
  for (const r of rs) { const cm = r.net === '0.0.0.0' && r.mask === '0.0.0.0' ? '0.0.0.0' : classMask(r.net), k = netOf(r.net, cm) + '/' + mask2len(cm); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const keys = [...groups.keys()].sort((a, b) => ip2n(a.split('/')[0]) - ip2n(b.split('/')[0]));
  for (const k of keys) {
    const g = groups.get(k).sort((a, b) => ip2n(a.net) - ip2n(b.net) || mask2len(a.mask) - mask2len(b.mask)), [net, len] = k.split('/');
    if (g.length === 1 && mask2len(g[0].mask) === +len) { out.push(routeLine(d, g[0], 5, true)); continue; }
    const masks = new Set(g.map(r => r.mask));
    if (masks.size === 1) out.push(`     ${net}/${mask2len(g[0].mask)} is subnetted, ${g.length} subnets`);
    else out.push(`     ${net}/${len} is variably subnetted, ${g.length} subnets, ${masks.size} masks`);
    g.forEach(r => out.push(routeLine(d, r, 8, v15 || masks.size > 1)));
  }
  return out.join('\n') + '\n';
}
// ponytail: codes legend as IOS 15.x, not checked against PT
const IP6_CODES = `Codes: C - Connected, L - Local, S - Static, U - Per-user Static route
       B - BGP, R - RIP, H - NHRP, I1 - ISIS L1
       I2 - ISIS L2, IA - ISIS interarea, IS - ISIS summary, D - EIGRP
       EX - EIGRP external, ND - ND Default, NDp - ND Prefix, DCE - Destination
       NDr - Redirect, O - OSPF Intra, OI - OSPF Inter, OE1 - OSPF ext 1
       OE2 - OSPF ext 2, ON1 - OSPF NSSA ext 1, ON2 - OSPF NSSA ext 2`;
function showIpv6Route(d) {
  const rs = [...(d.rt.routes6 || []), { code: 'L', a: 0xff00n << 112n, len: 8, ifc: 'Null0', ad: 0 }];
  return [`IPv6 Routing Table - default - ${rs.length} entries`, IP6_CODES, ...rs.map(r => `${r.code.padEnd(4)}${n2ip6(r.a)}/${r.len} [${r.ad}/${r.metric || 0}]\n     via ` +
    (r.code === 'L' ? r.ifc + ', receive' : r.code === 'C' || !r.via ? r.ifc + ', directly connected' : r.via + (r.withIf ? ', ' + r.ifc : '')))].join('\n') + '\n';
}
// ponytail: layout as IOS 15 'show standby [brief]', not checked against PT
function showStandby(d, brief) {
  const gs = ifaces(d).flatMap(p => (p.hsrp || []).map(h => ({ p, h, r: (d.rt.hsrp || {})[p.name + '|' + h.g] || { state: 'Init' } })));
  const who = (ip, p) => ip === p.ip ? 'local' : ip || 'unknown';
  if (brief) return ['                     P indicates configured to preempt.', '                     |', 'Interface   Grp  Pri P State   Active          Standby         Virtual IP',
    ...gs.map(({ p, h, r }) => shortIf(p.name).padEnd(12) + String(h.g).padEnd(5) + String(h.prio).padEnd(4) + (h.pre ? 'P ' : '  ') + r.state.padEnd(8) + who(r.act, p).padEnd(16) + who(r.sb, p).padEnd(16) + (r.vip || h.ip || 'unknown'))].join('\n');
  return gs.map(({ p, h, r }) => [`${p.name} - Group ${h.g}`, `  State is ${r.state}`, ...(r.t ? [`    last state change ${hms(Date.now() - r.t)}`] : []),
    `  Virtual IP address is ${r.vip || h.ip || 'unknown'}`, `  Active virtual MAC address is ${r.act ? vmac(h.g) : 'unknown'}`, `    Local virtual MAC address is ${vmac(h.g)} (v1 default)`,
    '  Hello time 3 sec, hold time 10 sec', ...(h.pre ? ['  Preemption enabled'] : []), `  Active router is ${who(r.act, p)}`,
    `  Standby router is ${r.sb && r.sb !== p.ip ? `${r.sb}, priority ${r.sbPrio} (expires in 9 sec)` : who(r.sb, p)}`, `  Priority ${h.prio} (configured ${h.prio})`,
    `  Group name is "hsrp-${shortIf(p.name)}-${h.g}" (default)`].join('\n')).join('\n');
}
// ponytail: IOS 15 layout from memory, flags only P/I/D for members and SU/SD for the Port-channel
function showEtherchannel(d) {
  const gs = [...new Set(d.ports.filter(p => p.chan).map(p => p.chan.g))].sort((a, b) => a - b), proto = m => /active|passive/.test(m) ? 'LACP' : /desirable|auto/.test(m) ? 'PAgP' : '-';
  const out = ['Flags:  D - down        P - in port-channel', '        I - stand-alone s - suspended', '        H - Hot-standby (LACP only)', '        R - Layer3      S - Layer2', '        U - in use      f - failed to allocate aggregator',
    '        u - unsuitable for bundling', '        w - waiting to be aggregated', '        d - default port', '', '', 'Number of channel-groups in use: ' + gs.length, 'Number of aggregators:           ' + gs.length, '',
    'Group  Port-channel  Protocol    Ports', '------+-------------+-----------+----------------------------------------------', ''];
  gs.forEach(g => { const ms = d.ports.filter(p => p.chan && p.chan.g === g);
    out.push(String(g).padEnd(7) + `Po${g}(S${ms.some(p => bundled(d, p)) ? 'U' : 'D'})`.padEnd(18) + proto(ms[0].chan.mode).padEnd(7) + ms.map(p => `${shortIf(p.name)}(${bundled(d, p) ? 'P' : up(d, p) ? 'I' : 'D'}) `).join('')); });
  return out.join('\n') + '\n';
}
const brief = (d, p) => { const [st, pr] = ifStatus(d, p); return p.name.padEnd(23) + (p.ip || 'unassigned').padEnd(16) + 'YES ' + (p.dhcpc ? 'DHCP' : p.ip ? 'manual' : 'unset').padEnd(7) + st.padEnd(22) + pr + ' '; };
const IF_HW = (d, p) => /^Loop/.test(p.name) ? 'Loopback' : /^Tunnel/.test(p.name) ? 'Tunnel' : /^Vlan/.test(p.name) ? 'CPU Interface' : p.media === 'serial' ? 'HD64570' : p.parent ? 'PQUICC_FEC' : isL2(d) ? 'Lance' : /^Gig/.test(p.name) ? 'CN Gigabit Ethernet' : 'Gt96k FE';
function showIf(d, p) {
  const [st, pr] = ifStatus(d, p), bw = p.bw || portBw(p.parent || p.name), dly = p.delay ? p.delay * 10 : portDelay(p.parent || p.name), cnt = p.cnt || {};
  const conn = isL2(d) && !p.virtual && !p.sw.routed ? (st === 'up' ? ' (connected)' : p.errdis ? ' (err-disabled)' : ' (notconnect)') : '';
  const L = [`${p.name} is ${st}, line protocol is ${pr}${conn}`, `  Hardware is ${IF_HW(d, p)}` + (p.mac ? `, address is ${lmac(p.mac)} (bia ${lmac(p.mac)})` : '')];
  if (p.desc) L.push('  Description: ' + p.desc);
  if (p.ip) L.push(`  Internet address is ${p.ip}/${mask2len(p.mask)}`);
  L.push(`  MTU ${/^Loop/.test(p.name) ? 1514 : 1500} bytes, BW ${bw} Kbit, DLY ${dly} usec,`, '     reliability 255/255, txload 1/255, rxload 1/255',
    `  Encapsulation ${p.media === 'serial' ? (p.enc === 'ppp' ? 'PPP' : 'HDLC') : p.dot1q ? '802.1Q Virtual LAN, Vlan ID  ' + p.dot1q : /^Loop/.test(p.name) ? 'LOOPBACK' : /^Tunnel/.test(p.name) ? 'TUNNEL' : 'ARPA'}, loopback not set`);
  if (/^Tunnel/.test(p.name)) { const t = tunEnd(d, p), s = (p.extra.find(l => /^tunnel source /.test(l)) || '').slice(14); L.push(`  Tunnel source ${t.src || s || '0.0.0.0'}${s && !isIp(s) ? ` (${ifResolve(d, s) || s})` : ''}, destination ${t.dst || '0.0.0.0'}`, '  Tunnel protocol/transport GRE/IP'); }
  if (!p.virtual && p.media !== 'serial') L.push('  Keepalive set (10 sec)', `  ${p.duplex === 'half' ? 'Half' : 'Full'}-duplex, ${p.speed === 'auto' ? (/^Gig/.test(p.name) ? '1000' : '100') : p.speed}Mb/s` + (/^Gig/.test(p.name) && isL2(d) ? ', media type is 10/100/1000BaseTX' : ''));
  if (p.media === 'serial') L.push('  Keepalive set (10 sec)');
  L.push('  ARP type: ARPA, ARP Timeout 04:00:00, ', '  Last input 00:00:08, output 00:00:05, output hang never', '  Last clearing of "show interface" counters never',
    '  Input queue: 0/75/0 (size/max/drops); Total output drops: 0', '  Queueing strategy: fifo', '  Output queue :0/40 (size/max)', '  5 minute input rate 0 bits/sec, 0 packets/sec', '  5 minute output rate 0 bits/sec, 0 packets/sec',
    `     ${cnt.inPk || 0} packets input, ${cnt.inB || 0} bytes, 0 no buffer`, '     Received 0 broadcasts, 0 runts, 0 giants, 0 throttles', '     0 input errors, 0 CRC, 0 frame, 0 overrun, 0 ignored, 0 abort',
    `     ${cnt.outPk || 0} packets output, ${cnt.outB || 0} bytes, 0 underruns`, '     0 output errors, 0 collisions, 1 interface resets', '     0 unknown protocol drops', '     0 babbles, 0 late collision, 0 deferred',
    '     0 lost carrier, 0 no carrier', '     0 output buffer failures, 0 output buffers swapped out');
  return L.join('\n');
}
function showIpIf(d, p) {
  const [st, pr] = ifStatus(d, p), L = [`${p.name} is ${st}, line protocol is ${pr}`];
  if (!p.ip) return L.concat('  Internet protocol processing disabled').join('\n');
  L.push(`  Internet address is ${p.ip}/${mask2len(p.mask)}`, '  Broadcast address is 255.255.255.255', '  Address determined by setup command', '  MTU is 1500 bytes',
    p.helper.length ? '  Helper address is ' + p.helper.join(', ') : '  Helper address is not set', '  Directed broadcast forwarding is disabled',
    '  Outgoing access list is ' + (p.acl.out || 'not set'), '  Inbound  access list is ' + (p.acl.in || 'not set'), '  Proxy ARP is enabled', '  Security level is default', '  Split horizon is enabled',
    '  ICMP redirects are always sent', '  ICMP unreachables are always sent', '  ICMP mask replies are never sent', '  IP fast switching is disabled', '  IP fast switching on the same interface is disabled',
    '  IP Flow switching is disabled', '  IP Fast switching turbo vector', '  IP multicast fast switching is disabled', '  IP multicast distributed fast switching is disabled', '  Router Discovery is disabled',
    '  IP output packet accounting is disabled', '  IP access violation accounting is disabled', '  TCP/IP header compression is disabled', '  RTP/IP header compression is disabled', '  Probe proxy name replies are disabled',
    '  Policy routing is disabled', '  Network address translation is ' + (p.nat ? 'enabled, interface in domain ' + p.nat : 'disabled'), '  BGP Policy Mapping is disabled', '  Input features: MCI Check', '  WCCP Redirect outbound is disabled',
    '  WCCP Redirect inbound is disabled', '  WCCP Redirect exclude is disabled');
  return L.join('\n');
}
const VLAN_DEF = { 1002: 'fddi-default', 1003: 'token-ring-default', 1004: 'fddinet-default', 1005: 'trnet-default' };
const allVlans = d => { const v = Object.assign({}, d.cfg.vlans, VLAN_DEF); return Object.keys(v).map(Number).sort((a, b) => a - b).map(id => [id, v[id]]); };
function vlanPorts(d, id) {
  return d.ports.filter(p => !p.sw.routed && !trunkOper(d, p) && p.sw.vlan === id).map(p => shortIf(p.name));
}
function showVlan(d, full) {
  const out = ['', 'VLAN Name                             Status    Ports', '---- -------------------------------- --------- -------------------------------'];
  for (const [id, name] of allVlans(d)) {
    const ps = vlanPorts(d, id), rows = []; for (let i = 0; i < ps.length; i += 4) rows.push(ps.slice(i, i + 4).join(', ') + (i + 4 < ps.length ? ',' : ''));
    out.push(String(id).padEnd(5) + name.slice(0, 32).padEnd(33) + (VLAN_DEF[id] ? 'act/unsup' : 'active').padEnd(10) + (rows[0] || ''));
    rows.slice(1).forEach(r => out.push(' '.repeat(48) + r));
  }
  if (full) {
    out.push('', 'VLAN Type  SAID       MTU   Parent RingNo BridgeNo Stp  BrdgMode Trans1 Trans2', '---- ----- ---------- ----- ------ ------ -------- ---- -------- ------ ------');
    for (const [id] of allVlans(d)) out.push(String(id).padEnd(5) + ({ 1002: 'fddi ', 1003: 'tr   ', 1004: 'fdnet', 1005: 'trnet' }[id] || 'enet ') + ' ' + String(100000 + id).padEnd(11) + '1500  -      -      -        ' + (id === 1004 || id === 1005 ? 'ieee' : '-   ') + ' -        0      0');
    out.push('', 'Remote SPAN VLANs', '------------------------------------------------------------------------------', '', '', 'Primary Secondary Type              Ports', '------- --------- ----------------- ------------------------------------------');
  }
  return out.join('\n') + '\n';
}
function showTrunk(d) {
  const tp = d.ports.filter(p => !p.sw.routed && trunkOper(d, p)); if (!tp.length) return '';
  const allowed = p => p.sw.allowed || '1-4094', active = p => vlanText(vlanList(allowed(p) === 'none' ? '1' : allowed(p)).filter(v => d.cfg.vlans[v])) || 'none';
  const out = ['Port        Mode         Encapsulation  Status        Native vlan'];
  tp.forEach(p => out.push(shortIf(p.name).padEnd(12) + (p.sw.mode === 'trunk' ? 'on' : p.sw.mode.split(' ')[1]).padEnd(13) + (d.kind === 'mls' && !p.sw.enc ? 'n-802.1q' : '802.1q').padEnd(15) + 'trunking'.padEnd(14) + p.sw.native));
  out.push('', 'Port        Vlans allowed on trunk'); tp.forEach(p => out.push(shortIf(p.name).padEnd(12) + allowed(p)));
  out.push('', 'Port        Vlans allowed and active in management domain'); tp.forEach(p => out.push(shortIf(p.name).padEnd(12) + active(p)));
  out.push('', 'Port        Vlans in spanning tree forwarding state and not pruned');
  tp.forEach(p => out.push(shortIf(p.name).padEnd(12) + (vlanText(vlanList(active(p) === 'none' ? '1' : active(p)).filter(v => ((d.rt.stp[v] || {}).ports || {})[p.name]?.sts !== 'BLK')) || 'none')));
  return out.join('\n') + '\n';
}
function showMac(d) {
  const out = ['          Mac Address Table', '-------------------------------------------', '', 'Vlan    Mac Address       Type        Ports', '----    -----------       --------    -----', ''];
  const rows = [...d.rt.mac.values()].sort((a, b) => a.vlan - b.vlan || a.mac.localeCompare(b.mac));
  rows.forEach(e => out.push(String(e.vlan).padStart(4) + '    ' + lmac(e.mac).padEnd(18) + (e.type || 'DYNAMIC').padEnd(12) + shortIf(chanIf(d, e.port))));
  return out.join('\n') + '\n';
}
function showStp(d) {
  const out = [], stp = d.rt.stp || {};
  for (const id of Object.keys(stp).map(Number).sort((a, b) => a - b)) {
    const t = stp[id], mine = t.bPrio, root = t.rootPort == null;
    out.push('VLAN' + String(id).padStart(4, '0'), '  Spanning tree enabled protocol ' + (d.cfg.stpMode === 'rapid-pvst' ? 'rstp' : 'ieee'),
      `  Root ID    Priority    ${t.rootPrio}`, `             Address     ${lmac(t.rootMac)}`);
    if (root) out.push('             This bridge is the root'); else out.push(`             Cost        ${t.cost}`, `             Port        ${t.rootNum}(${t.rootPort})`);
    out.push('             Hello Time  2 sec  Max Age 20 sec  Forward Delay 15 sec', '', `  Bridge ID  Priority    ${mine}  (priority ${mine - id} sys-id-ext ${id})`, `             Address     ${lmac(d.mac)}`,
      '             Hello Time  2 sec  Max Age 20 sec  Forward Delay 15 sec', '             Aging Time  20', '', 'Interface        Role Sts Cost      Prio.Nbr Type', '---------------- ---- --- --------- -------- --------------------------------');
    Object.entries(t.ports).forEach(([n, q]) => out.push(shortIf(chanIf(d, n)).padEnd(17) + q.role.padEnd(5) + q.sts.padEnd(4) + String(q.cost).padEnd(10) + ('128.' + q.nbr).padEnd(9) + 'P2p'));
    out.push('');
  }
  return out.join('\n');
}
function showArp(d) {
  const out = ['Protocol  Address          Age (min)  Hardware Addr   Type   Interface'], rows = [];
  for (const p of ifaces(d)) if (p.ip && ifStatus(d, p)[1] === 'up') rows.push([p.ip, '-', p.mac, p.name]);
  for (const [ip, e] of d.rt.arp) rows.push([ip, String(Math.floor((Date.now() - e.t) / 60000)), e.mac, e.ifc]);
  rows.sort((a, b) => ip2n(a[0]) - ip2n(b[0])).forEach(r => out.push('Internet  ' + r[0].padEnd(17) + r[1].padStart(8) + '   ' + lmac(r[2]).padEnd(16) + 'ARPA   ' + r[3]));
  return out.join('\n') + '\n';
}
function cdpNbrs(d) {
  return d.ports.filter(p => !p.cdpOff && ifStatus(d, p)[1] === 'up').map(p => ({ p, pe: peerOf(d, p) })).filter(x => x.pe && isIos(x.pe.dev) && x.pe.dev.cfg.cdp && !x.pe.port.cdpOff);
}
const cdpIf = n => n.replace(/^(\D{3})\D*/, '$1 ');
function showCdp(d, detail) {
  if (!d.cfg.cdp) return '% CDP is not enabled';
  const ns = cdpNbrs(d);
  if (detail) return ns.map(({ p, pe }) => { const q = pe.dev, ip = ifaces(q).find(x => x.ip); return ['-------------------------', 'Device ID: ' + q.cfg.hostname, 'Entry address(es): ', ip ? '  IP address : ' + ip.ip : '',
    'Platform: ' + q.model + ',  Capabilities: ' + (q.kind === 'router' ? 'Router' : q.kind === 'mls' ? 'Router Switch' : 'Switch'), `Interface: ${p.name},  Port ID (outgoing port): ${pe.port.name}`, 'Holdtime: 171', '', 'Version :', SWV[q.model][0], '',
    'advertisement version: 2', 'Duplex: full', ''].filter(x => x !== '').join('\n'); }).join('\n\n') + '\n';
  const out = ['Capability Codes: R - Router, T - Trans Bridge, B - Source Route Bridge', '                  S - Switch, H - Host, I - IGMP, r - Repeater, P - Phone',
    'Device ID    Local Intrfce   Holdtme    Capability   Platform    Port ID'];
  ns.forEach(({ p, pe }) => out.push(pe.dev.cfg.hostname.slice(0, 12).padEnd(13) + cdpIf(shortIf(p.name)).replace(/^(\w\w)/, m => m) .padEnd(16) + ' 171'.padEnd(15) + (pe.dev.kind === 'router' ? 'R' : pe.dev.kind === 'mls' ? 'R S' : 'S').padEnd(13) + pe.dev.model.slice(0, 11).padEnd(12) + cdpIf(pe.port.name)));
  return out.join('\n') + '\n';
}
// keep-layer lines (cmds.js) that drive behaviour: lldp run, ntp server/master, logging host
const xl = (d, re) => isIos(d) ? d.cfg.extra.flatMap(e => e.lines).map(l => l.trim().match(re)).filter(Boolean) : [];
const lldpOn = d => xl(d, /^lldp run$/).length > 0;
const lldpNbrs = d => d.ports.filter(p => ifStatus(d, p)[1] === 'up' && !p.extra?.includes('no lldp receive')).map(p => ({ p, pe: peerOf(d, p) }))
  .filter(x => x.pe && lldpOn(x.pe.dev) && !x.pe.port.extra?.includes('no lldp transmit'));
const lldpCap = q => q.kind === 'router' ? 'R' : q.kind === 'mls' ? 'B,R' : 'B';
function showLldp(d, nb, detail) {
  if (!lldpOn(d)) return '% LLDP is not enabled';
  if (!nb) return 'Global LLDP Information:\n    Status: ACTIVE\n    LLDP advertisements are sent every 30 seconds\n    LLDP hold time advertised is 120 seconds\n    LLDP interface reinitialisation delay is 2 seconds\n';
  const ns = lldpNbrs(d), tot = `\nTotal entries displayed: ${ns.length}\n`;
  if (detail) return ns.map(({ p, pe }) => { const q = pe.dev, ip = ifaces(q).find(x => x.ip);
    return ['------------------------------------------------', 'Chassis id: ' + q.mac.toLowerCase(), 'Port id: ' + shortIf(pe.port.name), 'Port Description: ' + pe.port.name, 'System Name: ' + q.cfg.hostname, '',
      'System Description:', SWV[q.model][0], '', 'Time remaining: 90 seconds', 'System Capabilities: ' + lldpCap(q), 'Enabled Capabilities: ' + lldpCap(q), 'Management Addresses:', ip ? '    IP: ' + ip.ip : '    - not advertised',
      'Auto Negotiation - not supported', 'Physical media capabilities - not advertised', 'Media Attachment Unit type - not advertised', 'Vlan ID: - not advertised', ''].join('\n'); }).join('\n') + tot;
  return ['Capability codes:', '    (R) Router, (B) Bridge, (T) Telephone, (C) DOCSIS Cable Device', '    (W) WLAN Access Point, (P) Repeater, (S) Station, (O) Other', 'Device ID           Local Intf     Hold-time  Capability      Port ID',
    ...ns.map(({ p, pe }) => pe.dev.cfg.hostname.slice(0, 19).padEnd(20) + shortIf(p.name).padEnd(15) + '120'.padEnd(11) + lldpCap(pe.dev).padEnd(16) + shortIf(pe.port.name))].join('\n') + '\n' + tot;
}
// ponytail: NTP is one exchange at show time (no polling, drift or authentication); the reference's clock is copied as-is
function showNtp(d, assoc) {
  const n = ntpSync(d), m = xl(d, /^ntp master ?(\d*)/)[0], st = n ? n.st + 1 : m ? +m[1] || 8 : 16, ref = n ? n.ip : m ? '127.127.1.1' : '';
  if (assoc) return ['address         ref clock       st   when     poll    reach  delay          offset            disp', ...(m ? [' ~127.127.1.1    .LOCL.          ' + String(st - 1).padEnd(5) + '1        16      377    0.00           0.00              0.12'] : []),
    ...xl(d, /^ntp server (\S+)/).map(([, ip]) => (n && n.ip === ip ? '*~' : ' ~') + ip.padEnd(16) + (n && n.ip === ip ? (n.st === 1 ? '.GPS.' : '127.127.1.1').padEnd(16) + String(n.st).padEnd(5) + '5        16      377    0.00           0.00              0.12' : '0.0.0.0'.padEnd(16) + '16   -        64      0      0.00           0.00              16000.')),
    ' * sys.peer, # selected, + candidate, - outlyer, x falseticker, ~ configured'].join('\n') + '\n';
  return [ref ? `Clock is synchronized, stratum ${st}, reference is ${ref}` : 'Clock is unsynchronized, stratum 16, no reference clock', 'nominal freq is 250.0000 Hz, actual freq is 249.9990 Hz, precision is 2**24',
    'reference time is ' + (ref ? showClock(d).replace(/^\*/, '') : '00000000.00000000 (00:00:00.000 UTC Mon Jan 1 1900)'), 'clock offset is 0.00 msec, root delay is 0.00  msec', 'root dispersion is 0.00 msec, peer dispersion is 0.00 msec.'].join('\n') + '\n';
}
// ponytail: IOS 15 layout, not checked against PT; lifetimes are the IOS defaults (no expiry)
function showDhcp6(d, bind) {
  const L = d.rt.leases6 || [], v6 = s => { const x = ip6p(s); return x ? n2ip6(x.a) + (x.len != null ? '/' + x.len : '') : s; };
  if (bind) return L.map(l => [`Client: ${n2ip6(l.ll)}`, `  DUID: 00030001${macHex(l.mac).toUpperCase()}`, '  Username : unassigned', `  Interface : ${l.ifc}`, '  IA NA: IA ID 0x00060001, T1 43200, T2 69120',
    `    Address: ${n2ip6(l.a)}`, '            preferred lifetime 86400, valid lifetime 172800'].join('\n')).join('\n') + '\n';
  return d.cfg.extra.filter(b => /^ipv6 dhcp pool /.test(b.lines[0])).map(b => {
    const n = b.lines[0].slice(15), v = re => (b.lines.map(l => l.trim().match(re)).find(Boolean) || [])[1], ap = v(/^address prefix (\S+)/), dns = v(/^dns-server (\S+)/), dom = v(/^domain-name (\S+)/), k = L.filter(l => l.pool === n).length;
    return [`DHCPv6 pool: ${n}`, ...(ap ? [`  Address allocation prefix: ${v6(ap)} valid 172800 preferred 86400 (${k} in use, 0 conflicts)`] : []), ...(dns ? [`  DNS server: ${v6(dns)}`] : []), ...(dom ? [`  Domain name: ${dom}`] : []), `  Active clients: ${k}`].join('\n');
  }).join('\n') + '\n';
}
function showSnoop(d, bind) {
  const b = [...((d.rt.snoop || new Map()).values())];
  if (bind) return ['MacAddress          IpAddress        Lease(sec)  Type           VLAN  Interface', '------------------  ---------------  ----------  -------------  ----  --------------------',
    ...b.map(x => macHex(x.mac).toUpperCase().match(/../g).join(':').padEnd(20) + x.ip.padEnd(17) + '86400'.padEnd(12) + 'dhcp-snooping'.padEnd(15) + String(x.v).padEnd(6) + x.port), 'Total number of bindings: ' + b.length].join('\n') + '\n';
  const on = xl(d, /^ip dhcp snooping$/).length, vl = xl(d, /^ip dhcp snooping vlan (.+)$/).map(m => m[1]).join(',');
  const tr = d.ports.filter(p => (p.extra || []).some(l => /^ip dhcp snooping (trust|limit)/.test(l)));
  return [`Switch DHCP snooping is ${on ? 'enabled' : 'disabled'}`, 'DHCP snooping is configured on following VLANs:', vl || 'none', 'Insertion of option 82 is enabled', 'Option 82 on untrusted port is not allowed',
    'Verification of hwaddr field is enabled', 'Interface                  Trusted     Rate limit (pps)', '-----------------------    -------     ----------------',
    ...tr.map(p => { const lim = p.extra.map(l => l.match(/^ip dhcp snooping limit rate (\d+)/)).find(Boolean); return p.name.padEnd(27) + (p.extra.includes('ip dhcp snooping trust') ? 'yes' : 'no').padEnd(12) + (lim ? lim[1] : 'unlimited'); })].join('\n') + '\n';
}
function showLogging(d) {
  const b = d.logBuf || [], hs = xl(d, /^logging (?:host )?(\d+\.\d+\.\d+\.\d+)$/);
  return ['Syslog logging: enabled (0 messages dropped, 0 messages rate-limited,', '                0 flushes, 0 overruns, xml disabled, filtering disabled)', '',
    `    Console logging: level debugging, ${b.length} messages logged, xml disabled,`, '                     filtering disabled', '    Monitor logging: level debugging, 0 messages logged, xml disabled,', '                     filtering disabled',
    `    Buffer logging:  level debugging, ${b.length} messages logged, xml disabled,`, '                    filtering disabled', '', `    Trap logging: level informational, ${b.length} message lines logged`,
    ...hs.map(([, ip]) => `        Logging to ${ip}  (udp port 514, audit disabled,\n              authentication disabled, encryption disabled, link up),\n              ${b.length} message lines logged,\n              0 message lines rate-limited,\n              0 message lines dropped-by-MD,\n              xml disabled, sequence number disabled\n              filtering disabled`),
    '', `Log Buffer (4096 bytes):`, '', ...b].join('\n') + '\n';
}
function showProtocols(d) {
  const c = d.cfg, out = [];
  for (const e of Object.values(c.eigrp)) out.push(`Routing Protocol is "eigrp  ${e.asn} "`, '  Outgoing update filter list for all interfaces is not set', '  Incoming update filter list for all interfaces is not set',
    '  Default networks flagged in outgoing updates', '  Default networks accepted from incoming updates', '  EIGRP metric weight K1=1, K2=0, K3=1, K4=0, K5=0', '  EIGRP maximum hopcount 100', '  EIGRP maximum metric variance 1',
    'Redistributing: eigrp ' + e.asn, '  Automatic network summarization is ' + (e.auto ? 'in effect' : 'not in effect'), '  Maximum path: 4', '  Routing for Networks: ', ...e.nets.map(n => '     ' + n.net + (n.wild ? '/' + (32 - mask2len(n2ip(~ip2n(n.wild) >>> 0))) : '')),
    ...(e.passive.length ? ['  Passive Interface(s): ', ...e.passive.map(x => '    ' + x)] : []), '  Routing Information Sources: ', '    Gateway         Distance      Last Update ',
    ...(d.rt.nbrs || []).filter(n => n.proto === 'eigrp' && n.asn === e.asn).map(n => '    ' + n.addr.padEnd(16) + '90            ' + hms(Date.now() - n.up)), '  Distance: internal 90 external 170', '');
  for (const r of Object.values(c.ospf)) out.push(`Routing Protocol is "ospf ${r.pid}"`, '  Outgoing update filter list for all interfaces is not set', '  Incoming update filter list for all interfaces is not set',
    '  Router ID ' + (d.rt.ospfRid && d.rt.ospfRid[r.pid] || r.rid || '0.0.0.0'), '  Number of areas in this router is 1. 1 normal 0 stub 0 nssa', '  Maximum path: 4', '  Routing for Networks:',
    ...r.nets.map(n => `    ${n.net} ${n.wild} area ${n.area}`), ...(r.passive.length ? ['  Passive Interface(s): ', ...r.passive.map(x => '    ' + x)] : []), '  Routing Information Sources:  ', '    Gateway         Distance      Last Update ',
    ...(d.rt.nbrs || []).filter(n => n.proto === 'ospf' && n.pid === r.pid).map(n => '    ' + n.rid.padEnd(16) + '110           ' + hms(Date.now() - n.up)), '  Distance: (default is 110)', '');
  const r = c.rip;
  if (r) out.push('Routing Protocol is "rip"', 'Sending updates every 30 seconds, next due in 12 seconds', 'Invalid after 180 seconds, hold down 180, flushed after 240', 'Outgoing update filter list for all interfaces is not set',
    'Incoming update filter list for all interfaces is not set', 'Redistributing: rip', `Default version control: send version ${r.ver || 1}, receive ${r.ver ? 'version ' + r.ver : 'any version'}`, '  Interface             Send  Recv  Triggered RIP  Key-chain',
    ...ifaces(d).filter(p => p.ip && r.nets.some(n => inNet(p.ip, n, classMask(n))) && !r.passive.includes(p.name)).map(p => '  ' + p.name.padEnd(22) + String(r.ver || 1).padEnd(6) + (r.ver ? String(r.ver) : '2 1').padEnd(6)),
    'Automatic network summarization is ' + (r.auto ? 'in effect' : 'not in effect'), 'Maximum path: 4', 'Routing for Networks:', ...r.nets.map(n => '\t' + n), ...(r.passive.length ? ['Passive Interface(s):', ...r.passive.map(x => '\t' + x)] : []),
    'Routing Information Sources:', '\tGateway         Distance      Last Update', ...(d.rt.ripSrc || []).map(g => '\t' + g.ip.padEnd(16) + '120           ' + hms(Date.now() - g.t)), 'Distance: (default is 120)', '');
  return out.join('\n');
}
function showOspfNbr(d) {
  const out = ['', 'Neighbor ID     Pri   State           Dead Time   Address         Interface'];
  (d.rt.nbrs || []).filter(n => n.proto === 'ospf').forEach(n => out.push(n.rid.padEnd(16) + String(n.prio).padStart(3) + '   ' + n.state.padEnd(16) + hms(n.dead * 1000).padEnd(12) + n.addr.padEnd(16) + n.ifc));
  return out.join('\n') + '\n';
}
// ponytail: IOS 15 layouts from memory, LSA counters and SPF statistics are fixed placeholders
const areaS = a => a > 255 ? n2ip(a) : String(a);
function showOspfIfBrief(d, v6) {
  const L = d.rt[v6 ? 'ospf6If' : 'ospfIf'] || [];
  return [`Interface    PID   Area            ${v6 ? 'Intf ID    ' : 'IP Address/Mask    '}Cost  State Nbrs F/C`, ...L.map(o => { const p = ifByName(d, o.ifc);
    return shortIf(o.ifc).padEnd(13) + String(o.pid).padEnd(6) + areaS(o.area).padEnd(16) + (v6 ? String(d.ports.indexOf(p) + 1).padEnd(11) : (p.ip + '/' + mask2len(p.mask)).padEnd(19)) + String(o.cost).padEnd(6) + o.state.padEnd(6) + `${o.nbrs.filter(n => n.full).length}/${o.nbrs.length}`; })].join('\n') + '\n';
}
function showOspfIf(d, only) {
  return (d.rt.ospfIf || []).filter(o => !only || o.ifc === only.name).map(o => { const p = ifByName(d, o.ifc), [l, pr] = ifStatus(d, p);
    return [`${o.ifc} is ${l}, line protocol is ${pr}`, `  Internet address is ${p.ip}/${mask2len(p.mask)}, Area ${areaS(o.area)}`,
      `  Process ID ${o.pid}, Router ID ${o.rid}, Network Type ${o.lo ? 'LOOPBACK' : o.p2p ? 'POINT_TO_POINT' : 'BROADCAST'}, Cost: ${o.cost}`,
      ...(o.lo ? ['  Loopback interface is treated as a stub Host'] : [
        `  Transmit Delay is 1 sec, State ${o.state === 'DROTH' ? 'DROTHER' : o.state === 'P2P' ? 'POINT_TO_POINT' : o.state}${o.p2p ? '' : ', Priority ' + o.prio}`,
        ...(o.p2p ? [] : [o.dr ? `  Designated Router (ID) ${o.dr.rid}, Interface address ${o.dr.ip}` : '  No designated router on this network',
          o.bdr ? `  Backup Designated Router (ID) ${o.bdr.rid}, Interface address ${o.bdr.ip}` : '  No backup designated router on this network']),
        `  Timer intervals configured, Hello ${o.hello}, Dead ${o.dead}, Wait ${o.dead}, Retransmit 5`, o.passive ? '    No Hellos (Passive interface)' : `    Hello due in 00:00:0${o.hello > 9 ? 5 : 1}`,
        '  Index 1/1, flood queue length 0', '  Next 0x0(0)/0x0(0)', '  Last flood scan length is 1, maximum is 1', '  Last flood scan time is 0 msec, maximum is 0 msec',
        `  Neighbor Count is ${o.nbrs.length}, Adjacent neighbor count is ${o.nbrs.filter(n => n.full).length}`, ...o.nbrs.filter(n => n.full).map(n => `    Adjacent with neighbor ${n.rid}${n.role ? `  (${n.role})` : ''}`),
        '  Suppress hello for 0 neighbor(s)', ...(o.auth === 2 ? ['  Message digest authentication enabled', '    Youngest key id is 1'] : o.auth === 1 ? ['  Simple password authentication enabled'] : [])])].join('\n'); }).join('\n') + '\n';
}
function showOspf(d) {
  return Object.values(d.cfg.ospf).map(r => { const L = (d.rt.ospfIf || []).filter(o => o.pid === r.pid), areas = [...new Set(L.map(o => o.area))].sort((a, b) => a - b);
    return [` Routing Process "ospf ${r.pid}" with ID ${(d.rt.ospfRid || {})[r.pid] || r.rid || '0.0.0.0'}`, ' Supports only single TOS(TOS0) routes', ' Supports opaque LSA',
      ' SPF schedule delay 5 secs, Hold time between two SPFs 10 secs', ' Minimum LSA interval 5 secs. Minimum LSA arrival 1 secs', ' Number of external LSA 0. Checksum Sum 0x000000',
      ' Number of opaque AS LSA 0. Checksum Sum 0x000000', ' Number of DCbitless external and opaque AS LSA 0', ' Number of DoNotAge external and opaque AS LSA 0',
      ` Number of areas in this router is ${areas.length}. ${areas.length} normal 0 stub 0 nssa`, ' External flood list length 0',
      ...areas.flatMap(a => { const m = r.extra.map(l => l.match(/^area (\S+) authentication( message-digest)?$/)).find(m => m && areaN(m[1]) === a);
        return [`    Area ${a === 0 ? 'BACKBONE(0)' : areaS(a)}`, `        Number of interfaces in this area is ${L.filter(o => o.area === a).length}`,
          `        Area has ${m ? (m[2] ? 'message digest authentication' : 'simple password authentication') : 'no authentication'}`, '        SPF algorithm executed 1 times', '        Area ranges are',
          '        Number of LSA 1. Checksum Sum 0x000000', '        Number of opaque link LSA 0. Checksum Sum 0x000000', '        Number of DCbitless LSA 0', '        Number of indication LSA 0',
          '        Number of DoNotAge LSA 0', '        Flood list length 0']; })].join('\n'); }).join('\n\n') + '\n';
}
function showOspf6Nbr(d) {
  const out = ['', 'Neighbor ID     Pri   State           Dead Time   Interface ID    Interface'];
  (d.rt.nbrs || []).filter(n => n.proto === 'ospf6').forEach(n => out.push(n.rid.padEnd(16) + String(n.prio).padStart(3) + '   ' + n.state.padEnd(16) + hms(n.dead * 1000).padEnd(12) + String(n.ifId).padEnd(16) + n.ifc));
  return out.join('\n') + '\n';
}
function showEigrpNbr(d) {
  const out = [];
  for (const e of Object.values(d.cfg.eigrp)) {
    out.push(`IP-EIGRP neighbors for process ${e.asn}`, 'H   Address         Interface      Hold Uptime    SRTT   RTO   Q   Seq', '                                   (sec)          (ms)        Cnt  Num');
    (d.rt.nbrs || []).filter(n => n.proto === 'eigrp' && n.asn === e.asn).forEach((n, i) => out.push(String(i).padEnd(4) + n.addr.padEnd(16) + shortIf(n.ifc).padEnd(15) + String(n.hold).padEnd(5) + hms(Date.now() - n.up).padEnd(10) + '40     1000  0   ' + n.seq));
  }
  return out.join('\n') + '\n';
}
function showAcl(d, name) {
  const out = [];
  for (const a of Object.values(d.cfg.acls)) {
    if (name && a.name !== String(name)) continue;
    out.push(`${a.std ? 'Standard' : 'Extended'} IP access list ${a.name}`);
    a.rules.forEach(r => out.push(`    ${r.seq} ${aceText(r)}${r.hits ? ` (${r.hits} match(es))` : ''}`));
  }
  return out.join('\n') + '\n';
}
function showDhcpBind(d) {
  const out = ['IP address       Client-ID/              Lease expiration        Type', '                 Hardware address'];
  (d.rt.leases || []).forEach(l => out.push(l.ip.padEnd(17) + lmac(l.mac).padEnd(25) + '--'.padEnd(24) + 'Automatic'));
  return out.join('\n') + '\n';
}
function showNat(d) {
  const out = ['Pro  Inside global     Inside local       Outside local      Outside global'];
  for (const r of d.cfg.natRules.filter(r => r.type === 'static')) out.push('---  ' + r.global.padEnd(18) + r.local.padEnd(19) + '---'.padEnd(19) + '---');
  for (const n of d.rt.nat || []) out.push(n.proto.padEnd(5) + n.ig.padEnd(18) + n.il.padEnd(19) + n.ol.padEnd(19) + n.og);
  return out.join('\n') + '\n';
}
function showController(d, p) {
  const pe = p.link && peerOf(d, p);
  return [`Interface ${p.name}`, 'Hardware is PowerQUICC MPC860', !pe ? 'No serial cable attached' : isDce(d, p) ? `DCE V.35, clock rate ${p.clock || 2000000}` : 'DTE V.35 TX and RX clocks detected',
    'idb at 0x81081AC4, driver data structure at 0x81084AC0', 'SCC Registers:', 'General [GSMR]=0x2:0x00000000, Protocol-specific [PSMR]=0x8', 'Events [SCCE]=0x0000, Mask [SCCM]=0x0000, Status [SCCS]=0x00', ''].join('\n');
}
const devNow = d => d.clockOff != null ? new Date(Date.now() + d.clockOff) : new Date(Date.UTC(1993, 2, 1) + Date.now() - (d.boot || Date.now()));
// ponytail: 2960 IOS 12.2 layout from memory; the MD5 digest is a fixed placeholder, not a real hash
function showVtp(d) {
  const v = d.cfg.vtp, svi = ifaces(d).find(p => /^Vlan/.test(p.name) && p.ip);
  return ['VTP Version                     : 2', 'Configuration Revision          : ' + v.rev, 'Maximum VLANs supported locally : 255', 'Number of existing VLANs        : ' + (Object.keys(d.cfg.vlans).filter(n => n < 1002).length + 4),
    'VTP Operating Mode              : ' + v.mode[0].toUpperCase() + v.mode.slice(1), 'VTP Domain Name                 : ' + v.domain, 'VTP Pruning Mode                : Disabled', 'VTP V2 Mode                     : ' + (v.ver === 2 ? 'Enabled' : 'Disabled'),
    'VTP Traps Generation            : Disabled', 'MD5 digest                      : 0x00 0x00 0x00 0x00 0x00 0x00 0x00 0x00 ', `Configuration last modified by ${v.upd} at ${v.ts}`,
    v.mode === 'server' ? (svi ? `Local updater ID is ${svi.ip} on interface ${shortIf(svi.name)} (lowest numbered VLAN interface found)` : 'Local updater ID is 0.0.0.0 (no valid interface found)') : ''].filter(Boolean).join('\n') + '\n';
}
function showClock(d) {
  if (xl(d, /^ntp server /).length) ntpSync(d);
  const t = devNow(d), auth = d.clockOff != null || xl(d, /^ntp master/).length;
  const D = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${auth ? '' : '*'}${t.getUTCHours()}:${String(t.getUTCMinutes()).padStart(2, '0')}:${String(t.getUTCSeconds()).padStart(2, '0')}.${String(t.getUTCMilliseconds()).padStart(3, '0')} UTC ${D[t.getUTCDay()]} ${M[t.getUTCMonth()]} ${t.getUTCDate()} ${t.getUTCFullYear()}`;
}
function showPortSec(d, p) {
  if (p) {
    const ps = p.sw.ps || { on: false, max: 1, macs: [], viol: 'shutdown', count: 0 }, cap = s => s[0].toUpperCase() + s.slice(1);
    return [`Port Security              : ${ps.on ? 'Enabled' : 'Disabled'}`, `Port Status                : ${!ps.on ? 'Secure-down' : p.errdis ? 'Secure-shutdown' : ifStatus(d, p)[0] === 'up' ? 'Secure-up' : 'Secure-down'}`,
      `Violation Mode             : ${cap(ps.viol)}`, 'Aging Time                 : 0 mins', 'Aging Type                 : Absolute', 'SecureStatic Address Aging : Disabled', `Maximum MAC Addresses      : ${ps.max}`,
      `Total MAC Addresses        : ${ps.macs.length + (ps.dyn || []).length}`, `Configured MAC Addresses   : ${ps.macs.filter(m => !m.sticky).length}`, `Sticky MAC Addresses       : ${ps.macs.filter(m => m.sticky).length}`,
      `Last Source Address:Vlan   : ${ps.last ? lmac(ps.last) + ':' + p.sw.vlan : '0000.0000.0000:0'}`, `Security Violation Count   : ${ps.count}`, ''].join('\n');
  }
  const out = ['Secure Port MaxSecureAddr CurrentAddr SecurityViolation Security Action', '               (Count)       (Count)        (Count)', '--------------------------------------------------------------------'];
  d.ports.filter(q => q.sw.ps && q.sw.ps.on).forEach(q => { const ps = q.sw.ps; out.push(shortIf(q.name).padStart(13) + String(ps.max).padStart(9) + String(ps.macs.length + (ps.dyn || []).length).padStart(11) + String(ps.count).padStart(18) + '         ' + ps.viol[0].toUpperCase() + ps.viol.slice(1)); });
  out.push('----------------------------------------------------------------------');
  return out.join('\n') + '\n';
}
function showSwitchport(d, p) {
  const tr = trunkOper(d, p), dflt = v => v + (v === 1 ? ' (default)' : ' (' + (d.cfg.vlans[v] || 'Inactive') + ')');
  return [`Name: ${shortIf(p.name)}`, 'Switchport: Enabled', `Administrative Mode: ${p.sw.mode === 'access' ? 'static access' : p.sw.mode}`,
    `Operational Mode: ${ifStatus(d, p)[0] !== 'up' ? 'down' : tr ? 'trunk' : 'static access'}`, 'Administrative Trunking Encapsulation: ' + (d.kind === 'mls' && !p.sw.enc ? 'negotiate' : 'dot1q'),
    'Operational Trunking Encapsulation: ' + (tr ? 'dot1q' : 'native'), 'Negotiation of Trunking: ' + (p.sw.nonego || p.sw.mode === 'access' ? 'Off' : 'On'), 'Access Mode VLAN: ' + dflt(p.sw.vlan),
    'Trunking Native Mode VLAN: ' + dflt(p.sw.native), 'Voice VLAN: none', 'Administrative private-vlan host-association: none', 'Administrative private-vlan mapping: none',
    'Operational private-vlan: none', 'Trunking VLANs Enabled: ' + (p.sw.allowed ? p.sw.allowed.toUpperCase() : 'All'), 'Pruning VLANs Enabled: 2-1001', 'Capture Mode Disabled', 'Capture VLANs Allowed: ALL',
    'Protected: false', 'Appliance trust: none', ''].join('\n');
}
function showIfStatus(d) {
  const out = ['', 'Port      Name               Status       Vlan       Duplex  Speed Type'];
  d.ports.forEach(p => { const [st] = ifStatus(d, p); out.push(shortIf(p.name).padEnd(10) + (p.desc || '').slice(0, 18).padEnd(19) + (p.shut ? 'disabled' : p.errdis ? 'err-disabled' : st === 'up' ? 'connected' : 'notconnect').padEnd(13) +
    (p.sw.routed ? 'routed' : trunkOper(d, p) ? 'trunk' : String(p.sw.vlan)).padEnd(11) + (p.duplex === 'auto' ? 'auto' : p.duplex).padEnd(8) + p.speed.padEnd(6) + (/^Gig/.test(p.name) ? '10/100/1000BaseTX' : '10/100BaseTX')); });
  return out.join('\n') + '\n';
}
def('config', 'ip cef', (s, a, neg) => { s.d.cfg.cef = !neg; });
def('config', 'ipv6 unicast-routing', (s, a, neg) => { s.d.cfg.ipv6r = !neg; });
const SH = 'user exec';
const sh = (spec, fn, modes = SH) => def(modes, 'show ' + spec, (s, a, neg, k) => { if (typeof fresh === 'function') fresh(); const r = fn(s, a, k); if (r != null) s.p(r.replace(/\n$/, '')); });
sh('running-config', (s, a, k) => cfgShow(showRun(s.d)), 'exec');
sh('running-config interface IFACE', (s, a, k) => { const p = ifByName(s.d, a[0]); if (!p) throw INV; const t = ifBlock(s.d, p).join('\n'); return `Building configuration...\n\nCurrent configuration : ${t.length + 1} bytes\n!\n${t}\nend\n`; }, 'exec');
sh('startup-config', (s, a, k) => s.d.cfg.startup ? `Using ${s.d.cfg.startup.length + 1} bytes\n` + cfgShow(s.d.cfg.startup) : 'startup-config is not present', 'exec');
sh('version', (s, a, k) => showVersion(s.d));
sh('flash:|flash', (s, a, k) => showFlash(s.d));
sh('clock', (s, a, k) => showClock(s.d));
sh('history', (s, a, k) => s.hist.map(h => '  ' + h).join('\n'));
sh('ip interface brief', (s, a, k) => ['Interface              IP-Address      OK? Method Status                Protocol ', ...ifaces(s.d).map(p => brief(s.d, p))].join('\n'));
sh('ip interface [IFACE]', (s, a, k) => (a[0] ? [ifByName(s.d, a[0])] : ifaces(s.d)).filter(Boolean).map(p => showIpIf(s.d, p)).join('\n'));
sh('interfaces [IFACE]', (s, a, k) => (a[0] ? [ifByName(s.d, a[0])] : ifaces(s.d)).filter(Boolean).map(p => showIf(s.d, p)).join('\n'));
sh('ip route', (s, a, k) => showIpRoute(s.d));
sh('ipv6 interface brief', (s, a, k) => ifaces(s.d).map(p => { const [l, pr] = ifStatus(s.d, p), v = addrs6(s.d, p); // ponytail: column width as IOS 15, not checked against PT
  return [(p.name + ' ').padEnd(27) + `[${l}/${pr}]`, ...(v.length ? v.map(x => '    ' + n2ip6(x.a)) : ['    unassigned'])].join('\n'); }).join('\n'));
sh('ipv6 route', (s, a, k) => showIpv6Route(s.d));
sh('vtp status', s => { if (!isSw(s.d)) throw INV; return showVtp(s.d); });
sh('etherchannel summary', s => showEtherchannel(s.d));
for (const m of ['user', 'exec']) { setHelp(m, 'show etherchannel summary', 'One-line summary per channel-group'); setHelp(m, 'show vtp status', 'VTP domain status'); }
sh('standby [brief]', (s, a, k) => showStandby(s.d, k.includes('brief')));
sh('arp | ip arp', (s, a, k) => showArp(s.d));
sh('cdp neighbors [detail]', (s, a, k) => showCdp(s.d, k.includes('detail')));
sh('lldp [neighbors] [detail]', (s, a, k) => showLldp(s.d, k.includes('neighbors'), k.includes('detail')));
sh('ntp status|associations', (s, a, k) => showNtp(s.d, k.includes('associations')));
sh('logging', (s, a, k) => showLogging(s.d));
sh('ip protocols', (s, a, k) => showProtocols(s.d));
sh('ip ospf neighbor', (s, a, k) => showOspfNbr(s.d));
sh('ip ospf', (s, a, k) => showOspf(s.d));
sh('ip ospf interface brief', (s, a, k) => showOspfIfBrief(s.d));
sh('ip ospf interface [IFACE]', (s, a, k) => showOspfIf(s.d, a[0] && ifByName(s.d, a[0])));
sh('ipv6 ospf neighbor', (s, a, k) => showOspf6Nbr(s.d));
sh('ipv6 ospf interface brief', (s, a, k) => showOspfIfBrief(s.d, true));
sh('ip eigrp neighbors', (s, a, k) => showEigrpNbr(s.d));
sh('access-lists [WORD]', (s, a, k) => showAcl(s.d, a[0]));
sh('ip access-lists [WORD]', (s, a, k) => showAcl(s.d, a[0]));
sh('ip dhcp binding', (s, a, k) => showDhcpBind(s.d));
sh('ipv6 dhcp pool|binding', (s, a, k) => showDhcp6(s.d, k.includes('binding')));
sh('ip dhcp snooping [binding]', (s, a, k) => showSnoop(s.d, k.includes('binding')));
sh('ip nat translations', (s, a, k) => showNat(s.d));
sh('controllers [IFACE]', (s, a, k) => (a[0] ? [ifByName(s.d, a[0])] : s.d.ports.filter(p => p.media === 'serial')).filter(p => p && p.media === 'serial').map(p => showController(s.d, p)).join('\n'));
sh('vlan', (s, a, k) => { if (!isSw(s.d)) throw INV; return showVlan(s.d, true); });
sh('vlan brief', (s, a, k) => { if (!isSw(s.d)) throw INV; return showVlan(s.d, false); });
sh('interfaces trunk', (s, a, k) => showTrunk(s.d));
sh('interfaces status', (s, a, k) => isSw(s.d) ? showIfStatus(s.d) : null);
sh('interfaces switchport', (s, a, k) => s.d.ports.filter(p => !p.sw.routed).map(p => showSwitchport(s.d, p)).join('\n'));
sh('interfaces IFACE switchport', (s, a, k) => { const p = ifByName(s.d, a[0]); if (!isSw(s.d) || !p || p.virtual) throw INV; return showSwitchport(s.d, p); });
sh('mac address-table', (s, a, k) => showMac(s.d));
sh('mac-address-table', (s, a, k) => showMac(s.d));
sh('spanning-tree', (s, a, k) => showStp(s.d));
sh('port-security [interface] [IFACE]', (s, a, k) => showPortSec(s.d, a[0] && ifByName(s.d, a[0])));
sh('users', (s, a, k) => ['    Line       User       Host(s)              Idle       Location', '*  0 con 0                idle                 00:00:00 '].join('\n'));
sh('ip ssh', (s, a, k) => s.d.cfg.rsa ? `SSH Enabled - version ${s.d.cfg.ssh || '1.99'}\nAuthentication timeout: ${s.d.cfg.sshTo || 120} secs; Authentication retries: ${s.d.cfg.sshRetries ?? 3}` : '%SSH has not been enabled');
Object.entries({ 'running-config': 'Current operating configuration', 'startup-config': 'Contents of startup configuration', version: 'System hardware and software status', flash: 'display information about flash: file system',
  clock: 'Display the system clock', history: 'Display the session command history', ip: 'IP information', interfaces: 'Interface status and configuration', arp: 'ARP table', cdp: 'CDP information',
  'access-lists': 'List access lists', controllers: 'Interface controller status', vlan: 'VTP VLAN status', 'mac-address-table': 'MAC forwarding table', mac: 'MAC configuration', 'spanning-tree': 'Spanning tree topology',
  'port-security': 'Show secure port information', ipv6: 'IPv6 information', standby: 'Hot standby protocol information', etherchannel: 'EtherChannel information', vtp: 'VTP information', users: 'Display information about terminal lines', lldp: 'LLDP information', ntp: 'Network time protocol', logging: 'Show the contents of logging buffers' }).forEach(([k, t]) => { setHelp('user', 'show ' + k, t); setHelp('exec', 'show ' + k, t); });
Object.entries({ brief: 'Brief summary of IP status and configuration', route: 'IP routing table', protocols: 'IP routing protocol process parameters and statistics', ospf: 'OSPF information', eigrp: 'IP-EIGRP show commands',
  dhcp: 'Show items in the DHCP database', nat: 'IP NAT information', ssh: 'Information on SSH', neighbors: 'CDP neighbor entries', trunk: 'Show interface trunk information', switchport: 'Show interface switchport information' })
  .forEach(([k, t]) => { if (!HELP[k]) HELP[k] = t; });
[['show lldp neighbors', 'LLDP neighbor entries'], ['show ntp status', 'Status of ntp'], ['show ntp associations', 'NTP associations']].forEach(([p, t]) => { setHelp('user', p, t); setHelp('exec', p, t); });
