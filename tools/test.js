// node tools/test.js [cfgdir] — loads src/*.js into one scope and checks config round-trips against real PT output
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib');
const SRC = path.join(__dirname, '../src'), ORDER = ['util', 'model', 'ios', 'cmds', 'show', 'net', 'host', 'pt'];
const ctx = vm.createContext({ console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, atob, btoa, setTimeout, clearTimeout, performance });
for (const f of ORDER) if (fs.existsSync(`${SRC}/${f}.js`)) vm.runInContext(fs.readFileSync(`${SRC}/${f}.js`, 'utf8'), ctx, { filename: f + '.js' });
vm.runInContext('if (typeof netChanged !== "function") var netChanged = () => {};', ctx);
ctx.TPLJSON = zlib.inflateRawSync(Buffer.from(fs.readFileSync(path.join(__dirname, 'tpl.b64'), 'utf8'), 'base64')).toString();
vm.runInContext('TPL = JSON.parse(TPLJSON)', ctx);
const run = s => vm.runInContext(s, ctx);
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('FAIL', m); } };
// 1) replay each real config, regenerate, compare line by line
const dir = process.argv[2] || path.join(__dirname, 'cfg');
for (const f of fs.readdirSync(dir).filter(f => /\.txt$/.test(f)).sort()) {
  const model = f.replace(/(_min)?\.txt$/, ''), text = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^#.*\n/, '').replace(/\s+$/, '');
  ctx.T = text; ctx.M = model;
  let out; try { out = run('(() => { const d = newDevice(M); applyConfig(d, T); return runConfig(d); })()'); } catch (e) { ok(false, f + ' threw ' + e.stack); continue; }
  const a = text.split('\n'), b = out.split('\n'); let first = -1;
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { first = i; break; }
  const ms = x => x.filter(l => l !== '!' && !/^((no )?ip cef|no ipv6 cef|ip flow-export version 9|spanning-tree mode pvst|spanning-tree extend system-id|line aux 0)$/.test(l)).sort().join('\n');
  if (first >= 0 && ms(a) === ms(b)) { console.log('same lines, other layout (non-PT9 or unknown features):', f, 'at', first + 1); continue; }
  if (first >= 0) { const A = ms(a).split('\n'), B = ms(b).split('\n'); console.log('  missing:', A.filter(l => !B.includes(l)).slice(0, 8), '\n  extra:', B.filter(l => !A.includes(l)).slice(0, 8)); }
  ok(first < 0, `${f}: differs at line ${first + 1}\n  want: ${JSON.stringify(a.slice(first, first + 3))}\n  got:  ${JSON.stringify(b.slice(first, first + 3))}`);
  if (first < 0) console.log('ok  ', f, a.length, 'lines');
}
// 2) every show command on every model must run without a JS error
const SHOWS = ["show running-config", "show startup-config", "show version", "show flash:", "show clock", "show history", "show ip interface brief", "show ip interface", "show interfaces",
  "show ip route", "show arp", "show cdp neighbors", "show cdp neighbors detail", "show ip protocols", "show ip ospf neighbor", "show ip eigrp neighbors", "show access-lists", "show ip dhcp binding",
  "show ip nat translations", "show controllers", "show vlan", "show vlan brief", "show interfaces trunk", "show interfaces status", "show interfaces switchport", "show mac address-table",
  "show spanning-tree", "show port-security", "show users", "show ip ssh", "show running-config | include hostname", "show run | section interface"];
for (const m of ["1941", "2901", "2911", "ISR4331", "1841", "2811", "Router-PT", "2960-24TT", "2950-24", "2950T-24", "3560-24PS", "Switch-PT"]) {
  ctx.M = m; ctx.CMDS = SHOWS; const out = run("(() => { const d = newDevice(M), o = []; const s = new Session(d, x => o.push(x)); s.mode = \"exec\"; for (const c of CMDS) { o.length = 0; s.input(c); if (/TypeError|ReferenceError|is not defined|is not a function|undefined|NaN|\\[object/.test(o.join(\"\\n\"))) return c + \": \" + o.join(\"\\n\").slice(0, 300); } return \"\"; })()");
  ok(!out, m + " " + out);
}
// 3) multi-device scenarios: routing, switching, ACL, NAT, port security, remote access
run(`var NT = {
  reset() { W.devs = []; W.links = []; NET.times.clear(); },
  dev(m, name) { const d = newDevice(m); if (d.cfg) d.cfg.hostname = name; d.name = name; return d; },
  con(d) { if (!d._s) { d._o = []; d._s = new Session(d, x => d._o.push(x)); d._s.mode = 'exec'; } return d._s; },
  cfg(d, text) { const s = NT.con(d); s.input('configure terminal'); for (const l of text.trim().split('\\n')) s.input(l.trim()); s.input('end'); const o = d._o.join(''); d._o.length = 0; return o; },
  cli(d, c) { const s = NT.con(d); d._o.length = 0; s.cur().input ? s.input(c) : 0; const o = d._o.join(''); d._o.length = 0; return o; },
  pc(name, ip, mask, gw) { const d = NT.dev('PC-PT', name); Object.assign(d.host, { ip, mask, gw }); return d; },
  link(a, pa, b, pb, c) { const l = addLink(a, pa, b, pb, c); if (typeof l === 'string') throw new Error(l); },
  lan(r, port) { const p = NT.pc('lan' + port, '', '', ''); NT.link(r, port, p, 'FastEthernet0'); },
  ping(d, ip, n = 5) { return pingRun(d, ip, n).map(e => e.c).join(''); },
};`);
const sc = (name, code) => { let r; try { r = run(`(() => { NT.reset(); ${code} })()`); } catch (e) { ok(false, name + ' threw ' + e.stack.split('\n').slice(0, 3).join(' | ')); return; }
  for (const [c, m] of r || []) ok(c, name + ': ' + m); if ((r || []).every(x => x[0])) console.log('ok  ', name); };
sc('static over serial + ethernet ARP', `
  const r1 = NT.dev('Router-PT', 'R1'), r2 = NT.dev('Router-PT', 'R2'), p1 = NT.pc('PC1', '10.1.0.10', '255.255.255.0', '10.1.0.1'), p2 = NT.pc('PC2', '10.2.0.10', '255.255.255.0', '10.2.0.1');
  NT.link(r1, 'Serial2/0', r2, 'Serial2/0', 'serialDCE'); NT.link(r1, 'FastEthernet0/0', p1, 'FastEthernet0'); NT.link(r2, 'FastEthernet0/0', p2, 'FastEthernet0');
  NT.cfg(r1, 'interface s2/0\\nip address 10.0.0.1 255.255.255.252\\nno shutdown\\ninterface fa0/0\\nip address 10.1.0.1 255.255.255.0\\nno shutdown\\nexit\\nip route 10.2.0.0 255.255.255.0 10.0.0.2');
  NT.cfg(r2, 'interface s2/0\\nip address 10.0.0.2 255.255.255.252\\nno shutdown\\ninterface fa0/0\\nip address 10.2.0.1 255.255.255.0\\nno shutdown\\nexit\\nip route 0.0.0.0 0.0.0.0 s2/0');
  const rt = NT.cli(r1, 'show ip route'), rt2 = NT.cli(r2, 'show ip route'), s1 = NT.ping(r1, '10.0.0.2'), e1 = NT.ping(r1, '10.1.0.10'), e2 = NT.ping(r1, '10.1.0.10'), pp = NT.ping(p1, '10.2.0.10'), pp2 = NT.ping(p1, '10.2.0.10');
  const out = NT.cli(r1, 'ping 10.2.0.10'), tr = NT.cli(r1, 'traceroute 10.2.0.10'), bad = NT.cli(r1, 'ping 10.9.9.9');
  return [[/S\\s+10\\.2\\.0\\.0(\\/24)? \\[1\\/0\\] via 10\\.0\\.0\\.2/.test(rt), 'static route line\\n' + rt], [/S\\*\\s+0\\.0\\.0\\.0\\/0 is directly connected, Serial2\\/0/.test(rt2), 'default via iface\\n' + rt2],
    [/Gateway of last resort is 0\\.0\\.0\\.0 to network 0\\.0\\.0\\.0/.test(rt2), 'gateway line'], [s1 === '!!!!!', 'serial ping ' + s1], [e1 === '.!!!!' && e2 === '!!!!!', 'arp ping ' + e1 + ' ' + e2],
    [pp === '.!!!!' && pp2 === '!!!!!', 'pc ping ' + pp + ' ' + pp2], [/!!!!!\\nSuccess rate is 100 percent \\(5\\/5\\), round-trip min\\/avg\\/max = \\d+\\/\\d+\\/\\d+ ms/.test(out), 'cli ping\\n' + out],
    [/  1 10\\.0\\.0\\.2 \\d+ msec \\d+ msec \\d+ msec \\n  2 10\\.2\\.0\\.10 /.test(tr), 'traceroute\\n' + tr], [/\\.\\.\\.\\.\\.\\nSuccess rate is 0 percent \\(0\\/5\\)\\n/.test(bad), 'no route\\n' + bad],
    (x => [/ARPA\\s+FastEthernet0\\/0/.test(x), 'arp table\\n' + x])(NT.cli(r1, 'show arp'))];`);
sc('link logs + shutdown', `
  const r1 = NT.dev('1941', 'R1'), r2 = NT.dev('1941', 'R2'); NT.link(r1, 'GigabitEthernet0/0', r2, 'GigabitEthernet0/0'); converge();
  const a = NT.cfg(r1, 'interface g0/0\\nno shutdown'); converge(); const b = r1._o.join(''); r1._o.length = 0;
  NT.cfg(r2, 'interface g0/0\\nno shutdown'); converge(); const c = r1._o.join('');
  return [[/%LINK-5-CHANGED: Interface GigabitEthernet0\\/0, changed state to down/.test(a + b), 'admin up log ' + JSON.stringify(a + b)],
    [/%LINK-3-UPDOWN: Interface GigabitEthernet0\\/0, changed state to up\\n?[\\s\\S]*%LINEPROTO-5-UPDOWN: Line protocol on Interface GigabitEthernet0\\/0, changed state to up/.test(c), 'peer up log ' + JSON.stringify(c)]];`);
sc('ospf triangle + DR/BDR', `
  const R = [1, 2, 3].map(i => NT.dev('2911', 'R' + i));
  NT.link(R[0], 'GigabitEthernet0/0', R[1], 'GigabitEthernet0/0'); NT.link(R[1], 'GigabitEthernet0/1', R[2], 'GigabitEthernet0/1'); NT.link(R[2], 'GigabitEthernet0/0', R[0], 'GigabitEthernet0/1'); NT.lan(R[1], 'GigabitEthernet0/2');
  NT.cfg(R[0], 'interface g0/0\\nip address 10.0.12.1 255.255.255.0\\nno sh\\ninterface g0/1\\nip address 10.0.13.1 255.255.255.0\\nno sh\\ninterface lo0\\nip address 1.1.1.1 255.255.255.255\\nrouter ospf 1\\nnetwork 10.0.0.0 0.0.255.255 area 0\\nnetwork 1.1.1.1 0.0.0.0 area 0');
  NT.cfg(R[1], 'interface g0/0\\nip address 10.0.12.2 255.255.255.0\\nno sh\\ninterface g0/1\\nip address 10.0.23.2 255.255.255.0\\nno sh\\ninterface g0/2\\nip address 192.168.2.1 255.255.255.0\\nno sh\\nrouter ospf 1\\nrouter-id 2.2.2.2\\nnetwork 10.0.0.0 0.255.255.255 area 0\\nnetwork 192.168.2.0 0.0.0.255 area 1');
  NT.cfg(R[2], 'interface g0/1\\nip address 10.0.23.3 255.255.255.0\\nno sh\\ninterface g0/0\\nip address 10.0.13.3 255.255.255.0\\nno sh\\nrouter ospf 1\\nnetwork 0.0.0.0 255.255.255.255 area 0');
  const nb = NT.cli(R[0], 'show ip ospf neighbor'), rt = NT.cli(R[2], 'show ip route'), log = R[0]._o.join('');
  const a = R[0].rt.routes.find(r => r.net === '10.0.23.0');
  return [[/2\\.2\\.2\\.2\\s+1\\s+FULL\\/(DR|BDR)\\s+00:00:3\\d\\s+10\\.0\\.12\\.2\\s+GigabitEthernet0\\/0/.test(nb), 'ospf nbr\\n' + nb], [nb.split('\\n').filter(l => /^\\d.*FULL/.test(l)).length === 2, 'two nbrs\\n' + nb],
    [/O\\s+1\\.1\\.1\\.1\\/32 \\[110\\/2\\] via 10\\.0\\.13\\.1/.test(rt), 'loopback /32 cost 2\\n' + rt], [/O IA\\s+192\\.168\\.2\\.0\\/24 \\[110\\/2\\] via 10\\.0\\.23\\.2/.test(rt), 'inter-area'],
    [a && a.hops.length === 2 && a.metric === 2, 'ecmp ' + JSON.stringify(a)], [/O\\s+10\\.0\\.23\\.0\\/24 \\[110\\/2\\] via 10\\.0\\.12\\.2.*\\n\\s+\\[110\\/2\\] via 10\\.0\\.13\\.3/.test(NT.cli(R[0], 'show ip route')), 'ecmp display'],
    (x => [x === '.!!!!', 'ping via ospf ' + x])(NT.ping(R[0], '192.168.2.1'))];`);
sc('eigrp metrics', `
  const r1 = NT.dev('Router-PT', 'R1'), r2 = NT.dev('Router-PT', 'R2'), r3 = NT.dev('Router-PT', 'R3');
  NT.link(r1, 'FastEthernet0/0', r2, 'FastEthernet0/0'); NT.link(r1, 'Serial2/0', r3, 'Serial2/0', 'serialDCE'); NT.lan(r1, 'FastEthernet1/0'); NT.lan(r2, 'FastEthernet1/0'); NT.lan(r3, 'FastEthernet0/0');
  NT.cfg(r1, 'interface fa0/0\\nip address 10.0.12.1 255.255.255.0\\nno sh\\ninterface s2/0\\nip address 10.0.13.1 255.255.255.0\\nno sh\\ninterface fa1/0\\nip address 172.16.1.1 255.255.255.0\\nno sh\\nrouter eigrp 10\\nnetwork 10.0.0.0\\nnetwork 172.16.0.0');
  NT.cfg(r2, 'interface fa0/0\\nip address 10.0.12.2 255.255.255.0\\nno sh\\ninterface fa1/0\\nip address 10.2.0.1 255.255.255.0\\nno sh\\nrouter eigrp 10\\nnetwork 10.0.0.0');
  NT.cfg(r3, 'interface s2/0\\nip address 10.0.13.3 255.255.255.0\\nno sh\\ninterface fa0/0\\nip address 10.3.0.1 255.255.255.0\\nno sh\\nrouter eigrp 10\\nnetwork 10.0.0.0\\nno auto-summary');
  const rt = NT.cli(r1, 'show ip route'), nb = NT.cli(r1, 'show ip eigrp neighbors'), rt2 = NT.cli(r2, 'show ip route'), log = r1._o.join('');
  return [[/D\\s+10\\.2\\.0\\.0(\\/24)? \\[90\\/30720\\] via 10\\.0\\.12\\.2/.test(rt), 'two fa hops 30720\\n' + rt], [/D\\s+10\\.3\\.0\\.0(\\/24)? \\[90\\/2172416\\] via 10\\.0\\.13\\.3/.test(rt), 'serial 2172416'],
    [/D\\s+172\\.16\\.0\\.0\\/16 \\[90\\/30720\\] via 10\\.0\\.12\\.1/.test(rt2), 'auto-summary 172.16/16\\n' + rt2], [/10\\.0\\.12\\.2\\s+Fa0\\/0|10\\.0\\.12\\.2\\s+FastEthernet0\\/0/.test(nb) && /10\\.0\\.13\\.3/.test(nb), 'eigrp nbrs\\n' + nb]];`);
sc('rip v2 chain', `
  const R = [1, 2, 3].map(i => NT.dev('1841', 'R' + i)); NT.link(R[0], 'FastEthernet0/0', R[1], 'FastEthernet0/0'); NT.link(R[1], 'FastEthernet0/1', R[2], 'FastEthernet0/1'); NT.lan(R[0], 'FastEthernet0/1');
  NT.cfg(R[0], 'interface fa0/0\\nip address 10.0.12.1 255.255.255.0\\nno sh\\ninterface fa0/1\\nip address 192.168.1.1 255.255.255.0\\nno sh\\nrouter rip\\nversion 2\\nno auto-summary\\nnetwork 10.0.0.0\\nnetwork 192.168.1.0');
  NT.cfg(R[1], 'interface fa0/0\\nip address 10.0.12.2 255.255.255.0\\nno sh\\ninterface fa0/1\\nip address 10.0.23.2 255.255.255.0\\nno sh\\nrouter rip\\nversion 2\\nno auto-summary\\nnetwork 10.0.0.0');
  NT.cfg(R[2], 'interface fa0/1\\nip address 10.0.23.3 255.255.255.0\\nno sh\\nrouter rip\\nversion 2\\nno auto-summary\\nnetwork 10.0.0.0');
  const rt = NT.cli(R[2], 'show ip route');
  return [[/R\\s+192\\.168\\.1\\.0\\/24 \\[120\\/2\\] via 10\\.0\\.23\\.2, 00:00:\\d\\d, FastEthernet0\\/1/.test(rt), 'rip 2 hops\\n' + rt], [/R\\s+10\\.0\\.12\\.0\\/24 \\[120\\/1\\]|10\\.0\\.12\\.0 \\[120\\/1\\]/.test(rt), 'rip 1 hop'], (x => [x === '..!!!', 'rip ping ' + x])(NT.ping(R[2], '192.168.1.1'))];`);
sc('vlan trunk router-on-a-stick', `
  const s1 = NT.dev('2960-24TT', 'S1'), r1 = NT.dev('1941', 'R1'), a = NT.pc('A', '192.168.10.10', '255.255.255.0', '192.168.10.1'), b = NT.pc('B', '192.168.20.10', '255.255.255.0', '192.168.20.1'), c = NT.pc('C', '192.168.10.11', '255.255.255.0', '192.168.10.1');
  NT.link(a, 'FastEthernet0', s1, 'FastEthernet0/1'); NT.link(b, 'FastEthernet0', s1, 'FastEthernet0/2'); NT.link(c, 'FastEthernet0', s1, 'FastEthernet0/3'); NT.link(s1, 'GigabitEthernet0/1', r1, 'GigabitEthernet0/0');
  NT.cfg(s1, 'vlan 10\\nname A\\nvlan 20\\nname B\\ninterface fa0/1\\nswitchport mode access\\nswitchport access vlan 10\\ninterface fa0/3\\nswitchport access vlan 20\\ninterface fa0/2\\nswitchport access vlan 20\\ninterface g0/1\\nswitchport mode trunk');
  NT.cfg(r1, 'interface g0/0\\nno sh\\ninterface g0/0.10\\nencapsulation dot1Q 10\\nip address 192.168.10.1 255.255.255.0\\ninterface g0/0.20\\nencapsulation dot1Q 20\\nip address 192.168.20.1 255.255.255.0');
  const ab = NT.ping(a, '192.168.20.10'), ab2 = NT.ping(a, '192.168.20.10'), ac = NT.ping(a, '192.168.10.11'), mt = NT.cli(s1, 'show mac address-table'), tr = NT.cli(s1, 'show interfaces trunk');
  return [[ab === '.!!!!' && ab2 === '!!!!!', 'inter-vlan ' + ab + ' ' + ab2], [!ac.includes('!'), 'C is in vlan 20 now ' + ac], [/\\s+10\\s+[0-9a-f.]+\\s+DYNAMIC\\s+Fa0\\/1/.test(mt) && /\\s+10\\s+[0-9a-f.]+\\s+DYNAMIC\\s+Gi0\\/1/.test(mt), 'mac table\\n' + mt],
    [/Gi0\\/1\\s+on\\s+802\\.1q\\s+trunking\\s+1/.test(tr), 'trunk\\n' + tr]];`);
sc('stp triangle', `
  const S = [1, 2, 3].map(i => NT.dev('2960-24TT', 'S' + i));
  NT.link(S[0], 'GigabitEthernet0/1', S[1], 'GigabitEthernet0/1'); NT.link(S[1], 'GigabitEthernet0/2', S[2], 'GigabitEthernet0/2'); NT.link(S[2], 'GigabitEthernet0/1', S[0], 'GigabitEthernet0/2');
  NT.cfg(S[1], 'spanning-tree vlan 1 priority 4096'); fresh();
  const all = S.map(s => NT.cli(s, 'show spanning-tree')).join('\\n'), blk = (all.match(/Altn BLK/g) || []).length, root = NT.cli(S[1], 'show spanning-tree');
  const p = S[0].ports.find(p => p.name === 'GigabitEthernet0/2'), q = S[2].ports.find(p => p.name === 'GigabitEthernet0/1');
  return [[blk === 1, 'exactly one blocked port, got ' + blk + '\\n' + all], [/This bridge is the root/.test(root), 'S2 root\\n' + root], [/Priority\\s+4097/.test(root), 'prio+sysid'],
    [S[0].rt.stp[1].ports['GigabitEthernet0/2'].sts === 'BLK' || S[2].rt.stp[1].ports['GigabitEthernet0/1'].sts === 'BLK', 'blocked on S1-S3 link']];`);
sc('acl unreachable', `
  const r1 = NT.dev('Router-PT', 'R1'), a = NT.pc('A', '10.1.0.10', '255.255.255.0', '10.1.0.1'), b = NT.pc('B', '10.2.0.10', '255.255.255.0', '10.2.0.1');
  NT.link(a, 'FastEthernet0', r1, 'FastEthernet0/0'); NT.link(b, 'FastEthernet0', r1, 'FastEthernet1/0');
  NT.cfg(r1, 'access-list 10 deny host 10.1.0.10\\naccess-list 10 permit any\\ninterface fa0/0\\nip address 10.1.0.1 255.255.255.0\\nno sh\\ninterface fa1/0\\nip address 10.2.0.1 255.255.255.0\\nno sh\\nip access-group 10 out');
  NT.ping(b, '10.1.0.10'); const p = NT.ping(a, '10.2.0.10'), q = NT.ping(r1, '10.2.0.10'), acl = NT.cli(r1, 'show access-lists');
  NT.cfg(r1, 'ip access-list extended WEB\\ndeny icmp any host 10.2.0.10 echo\\npermit ip any any\\ninterface fa0/0\\nip access-group WEB in\\ninterface fa1/0\\nno ip access-group 10 out');
  const x = NT.ping(a, '10.2.0.10'), cl = NT.cli(r1, 'ping 10.1.0.99');
  return [[p === 'UUUUU', 'pc gets every unreachable (1/s) ' + p], [q === '!!!!!', 'router-originated bypasses out acl ' + q], [/deny host 10\\.1\\.0\\.10 \\(\\d+ match\\(es\\)\\)/.test(acl), 'hits\\n' + acl],
    [x === 'UUUUU', 'extended in ' + x], [/Success rate is 0 percent/.test(cl), 'no host']];`);
sc('nat overload', `
  const r1 = NT.dev('Router-PT', 'R1'), r2 = NT.dev('Router-PT', 'R2'), a = NT.pc('A', '192.168.1.10', '255.255.255.0', '192.168.1.1'), w = NT.pc('W', '8.8.8.8', '255.0.0.0', '8.0.0.1');
  NT.link(a, 'FastEthernet0', r1, 'FastEthernet0/0'); NT.link(r1, 'Serial2/0', r2, 'Serial2/0', 'serialDCE'); NT.link(w, 'FastEthernet0', r2, 'FastEthernet0/0');
  NT.cfg(r1, 'interface fa0/0\\nip address 192.168.1.1 255.255.255.0\\nip nat inside\\nno sh\\ninterface s2/0\\nip address 200.0.0.1 255.255.255.252\\nip nat outside\\nno sh\\nexit\\naccess-list 1 permit 192.168.1.0 0.0.0.255\\nip nat inside source list 1 interface s2/0 overload\\nip route 0.0.0.0 0.0.0.0 200.0.0.2');
  NT.cfg(r2, 'interface s2/0\\nip address 200.0.0.2 255.255.255.252\\nno sh\\ninterface fa0/0\\nip address 8.0.0.1 255.0.0.0\\nno sh');
  NT.ping(a, '8.8.8.8'); const p = NT.ping(a, '8.8.8.8'), t = NT.cli(r1, 'show ip nat translations');
  NT.cfg(r1, 'ip nat inside source static 192.168.1.10 200.0.0.5'); fresh(); const back = NT.ping(w, '200.0.0.5'); NT.cfg(r2, 'ip route 200.0.0.4 255.255.255.252 s2/0'); NT.ping(w, '200.0.0.5'); const back2 = NT.ping(w, '200.0.0.5');
  return [[p === '!!!!!', 'pat ping ' + p], [/icmp 200\\.0\\.0\\.1:\\d+\\s+192\\.168\\.1\\.10:\\d+\\s+8\\.8\\.8\\.8:\\d+\\s+8\\.8\\.8\\.8:\\d+/.test(t), 'nat table\\n' + t], [!back.includes('!'), 'no route back yet ' + back], [back2 === '!!!!!', 'static nat inbound ' + back2]];`);
sc('port security', `
  const s1 = NT.dev('2960-24TT', 'S1'), h = NT.dev('Hub-PT', 'H'), a = NT.pc('A', '10.0.0.1', '255.255.255.0', ''), b = NT.pc('B', '10.0.0.2', '255.255.255.0', ''), c = NT.pc('C', '10.0.0.3', '255.255.255.0', '');
  NT.link(s1, 'FastEthernet0/1', h, 'FastEthernet0'); NT.link(a, 'FastEthernet0', h, 'FastEthernet1'); NT.link(b, 'FastEthernet0', h, 'FastEthernet2'); NT.link(c, 'FastEthernet0', s1, 'FastEthernet0/2');
  NT.cfg(s1, 'interface fa0/1\\nswitchport mode access\\nswitchport port-security\\nswitchport port-security maximum 1');
  const p1 = NT.ping(a, '10.0.0.3'), ps0 = NT.cli(s1, 'show port-security'); const p2 = NT.ping(b, '10.0.0.3'); fresh(); const log = s1._o.join(''), st = NT.cli(s1, 'show interfaces fa0/1'), ps = NT.cli(s1, 'show port-security');
  NT.cfg(s1, 'interface fa0/1\\nshutdown\\nno shutdown'); fresh(); const st2 = NT.cli(s1, 'show interfaces fa0/1');
  return [[p1 === '!!!!!', 'first mac ok ' + p1], [p2 === '.....', 'second mac blocked ' + p2], [/%PM-4-ERR_DISABLE: psecure-violation error detected on Fa0\\/1, putting Fa0\\/1 in err-disable state/.test(log) && /PSECURE_VIOLATION/.test(log), 'logs ' + JSON.stringify(log)],
    [/FastEthernet0\\/1 is down, line protocol is down \\(err-disabled\\)|is down/.test(st), 'errdis status ' + st.split('\\n')[0]], [/Fa0\\/1\\s+1\\s+0\\s+1\\s+Shutdown/.test(ps), 'ps counters\\n' + ps], [/is up, line protocol is up/.test(st2), 'recovered ' + st2.split('\\n')[0]]];`);
sc('telnet + ssh', `
  const r1 = NT.dev('2911', 'R1'), r2 = NT.dev('2911', 'R2'); NT.link(r1, 'GigabitEthernet0/0', r2, 'GigabitEthernet0/0');
  NT.cfg(r1, 'interface g0/0\\nip address 10.0.0.1 255.255.255.0\\nno sh\\nline vty 0 4\\npassword cisco\\nlogin');
  NT.cfg(r2, 'interface g0/0\\nip address 10.0.0.2 255.255.255.0\\nno sh');
  const s = NT.con(r2); r2._o.length = 0; s.input('telnet 10.0.0.1'); s.input('cisco'); s.input('show ip interface brief | include Gig'); const t1 = r2._o.join(''), pr = s.prompt(); r2._o.length = 0; s.input('exit'); const t2 = r2._o.join('') + s.prompt();
  NT.cfg(r1, 'ip domain-name lab.local\\ncrypto key generate rsa modulus 1024\\nusername admin secret pw1\\nline vty 0 4\\ntransport input ssh\\nlogin local'); r2._o.length = 0;
  s.input('telnet 10.0.0.1'); const t3 = r2._o.join(''); r2._o.length = 0; s.input('ssh -l admin 10.0.0.1'); s.input('bad'); s.input('pw1'); const t4 = r2._o.join(''), pr2 = s.prompt(); s.input('exit');
  return [[/Trying 10\\.0\\.0\\.1 \\.\\.\\.Open/.test(t1) && /User Access Verification/.test(t1) && /GigabitEthernet0\\/0\\s+10\\.0\\.0\\.1/.test(t1), 'telnet\\n' + t1], [pr === 'R1>', 'remote prompt ' + pr], [/\\[Connection to 10\\.0\\.0\\.1 closed by foreign host\\]/.test(t2) && /R2>$|R2#$/.test(t2), 'close ' + t2],
    [/% Connection refused by remote host/.test(t3), 'telnet refused when ssh only ' + t3], [/% Login invalid/.test(t4) && pr2 === 'R1>', 'ssh login ' + JSON.stringify(t4) + ' ' + pr2]];`);
// 4) hosts: DHCP server/relay, DNS, HTTP, PC command prompt
run(`NT.hs = d => { if (!d._h) { d._o = []; d._h = new HostSession(d, x => d._o.push(x)); } return d._h; };
NT.pcmd = (d, c) => { NT.hs(d); d._o.length = 0; d._h.input(c); const o = d._o.join(''); d._o.length = 0; return o; };`);
sc('dhcp pool + pc prompt + dns/http', `
  const r = NT.dev('2911', 'R1'), sw = NT.dev('2960-24TT', 'S1'), a = NT.pc('PC1', '', '', ''), b = NT.pc('PC2', '', '', ''), sv = NT.dev('Server-PT', 'Srv'), r2 = NT.dev('1941', 'R2');
  Object.assign(sv.host, { ip: '192.168.1.5', mask: '255.255.255.0', gw: '192.168.1.1' }); sv.svc.dns.on = true; sv.svc.dns.recs.push({ name: 'www.test.com', type: 'A', data: '192.168.1.5' }, { name: 'web', type: 'CNAME', data: 'www.test.com' });
  NT.link(r, 'GigabitEthernet0/0', sw, 'GigabitEthernet0/1'); NT.link(a, 'FastEthernet0', sw, 'FastEthernet0/1'); NT.link(b, 'FastEthernet0', sw, 'FastEthernet0/2'); NT.link(sv, 'FastEthernet0', sw, 'FastEthernet0/3'); NT.link(r2, 'GigabitEthernet0/0', sw, 'FastEthernet0/4');
  NT.cfg(r, 'interface g0/0\\nip address 192.168.1.1 255.255.255.0\\nno shutdown\\nexit\\nip dhcp excluded-address 192.168.1.1 192.168.1.10\\nip dhcp pool LAN\\nnetwork 192.168.1.0 255.255.255.0\\ndefault-router 192.168.1.1\\ndns-server 192.168.1.5');
  NT.cfg(r2, 'interface g0/0\\nip address dhcp\\nno shutdown');
  a.host.dhcp = b.host.dhcp = true; netChanged(); fresh(); fresh();
  const ipA = a.host.ip, ipB = b.host.ip, bind = NT.cli(r, 'show ip dhcp binding'), br = NT.cli(r2, 'show ip interface brief');
  const p1 = NT.pcmd(a, 'ping 192.168.1.1'), p2 = NT.pcmd(a, 'ping web'), p3 = NT.pcmd(a, 'ping nothere'), ic = NT.pcmd(a, 'ipconfig /all'), ar = NT.pcmd(a, 'arp -a'), ns = NT.pcmd(a, 'nslookup www.test.com');
  const h1 = httpGet(a, 'http://www.test.com'), h2 = httpGet(a, 'nope.com');
  const rel = NT.pcmd(a, 'ipconfig /release'), bind2 = NT.cli(r, 'show ip dhcp binding'), ren = NT.pcmd(a, 'ipconfig /renew'), bad = NT.pcmd(a, 'foo');
  return [[ipA === '192.168.1.11' && ipB === '192.168.1.12' && a.host.gw === '192.168.1.1' && a.host.dns === '192.168.1.5', 'leases ' + ipA + ' ' + ipB],
    [/192\\.168\\.1\\.11\\s+[0-9a-f]{4}\\.[0-9a-f]{4}\\.[0-9a-f]{4}\\s+--/i.test(bind), 'binding\\n' + bind], [/GigabitEthernet0\\/0\\s+192\\.168\\.1\\.13\\s+YES DHCP/.test(br), 'router dhcp client\\n' + br],
    [/Pinging 192\\.168\\.1\\.1 with 32 bytes of data:\\n\\n(Reply from 192\\.168\\.1\\.1: bytes=32 time(<1|=\\d+)ms TTL=255\\n){4}\\nPing statistics for 192\\.168\\.1\\.1:\\n    Packets: Sent = 4, Received = 4, Lost = 0 \\(0% loss\\),\\nApproximate round trip times in milli-seconds:\\n    Minimum = \\d+ms, Maximum = \\d+ms, Average = \\d+ms/.test(p1), 'pc ping\\n' + p1],
    [/Pinging 192\\.168\\.1\\.5 [^]*TTL=128/.test(p2), 'ping by cname\\n' + p2], [/could not find host nothere/.test(p3), 'unresolved\\n' + p3],
    [/Physical Address\\.+: [0-9A-F.]{14}\\n[^]*IPv4 Address\\.+: 192\\.168\\.1\\.11\\n[^]*DHCP Servers\\.+: 192\\.168\\.1\\.1\\n/.test(ic), 'ipconfig /all\\n' + ic],
    [/192\\.168\\.1\\.1\\s+[0-9a-f.]{14}\\s+dynamic/.test(ar), 'arp -a\\n' + ar], [/Address:  192\\.168\\.1\\.5\\n?$/.test(ns.trim() + '\\n'), 'nslookup\\n' + ns],
    [h1.page && h2.err === 'Host Name Unresolved', 'http ' + JSON.stringify(h2)], [/IP Address\\.+: 0\\.0\\.0\\.0/.test(rel) && !/192\\.168\\.1\\.11/.test(bind2), 'release\\n' + rel + bind2],
    [/IP Address\\.+: 192\\.168\\.1\\.11/.test(ren), 'renew\\n' + ren], [bad.trim() === 'C:\\\\>foo\\nInvalid Command.', 'invalid ' + JSON.stringify(bad)]];`);
sc('dhcp relay + apipa + pc tracert/telnet', `
  const r = NT.dev('2911', 'R1'), a = NT.pc('PC1', '', '', ''), lone = NT.pc('PC9', '', '', ''), sv = NT.dev('Server-PT', 'Srv');
  Object.assign(sv.host, { ip: '10.2.2.10', mask: '255.255.255.0', gw: '10.2.2.1' }); Object.assign(sv.svc.dhcp, { on: true, start: '10.1.1.100', mask: '255.255.255.0', gw: '10.1.1.1', dns: '10.2.2.10' });
  NT.link(r, 'GigabitEthernet0/0', a, 'FastEthernet0'); NT.link(r, 'GigabitEthernet0/1', sv, 'FastEthernet0');
  NT.cfg(r, 'interface g0/0\\nip address 10.1.1.1 255.255.255.0\\nip helper-address 10.2.2.10\\nno shutdown\\ninterface g0/1\\nip address 10.2.2.1 255.255.255.0\\nno shutdown\\nline vty 0 4\\npassword pw1\\nlogin');
  a.host.dhcp = lone.host.dhcp = true; netChanged(); fresh(); fresh();
  NT.pcmd(a, 'ping 10.2.2.10'); const tr = NT.pcmd(a, 'tracert 10.2.2.10'), un = NT.pcmd(a, 'ping -n 2 10.9.9.9');
  const t1 = NT.pcmd(a, 'telnet 10.1.1.1'), t2 = NT.pcmd(a, 'pw1'), p2 = NT.hs(a).prompt(), t3 = NT.pcmd(a, 'exit'), pr = NT.hs(a).prompt();
  return [[a.host.ip === '10.1.1.100' && a.host.gw === '10.1.1.1', 'relay lease ' + a.host.ip], [/^169\\.254\\./.test(lone.host.ip) && lone.host.mask === '255.255.0.0', 'apipa ' + lone.host.ip],
    [/  1   (\\d+ ms {4,}){3}10\\.1\\.1\\.1\\n  2   (\\d+ ms {4,}){3}10\\.2\\.2\\.10\\n\\nTrace complete\\./.test(tr), 'tracert\\n' + tr],
    [/Reply from 10\\.1\\.1\\.1: Destination host unreachable\\.\\nReply from 10\\.1\\.1\\.1: Destination host unreachable\\.[^]*Received = 0, Lost = 2 \\(100% loss\\),\\n\\n$/.test(un), 'unreachable\\n' + un],
    [/Trying 10\\.1\\.1\\.1 \\.\\.\\.Open[^]*User Access Verification/.test(t1) && p2 === 'R1>', 'telnet\\n' + t1 + t2], [/\\[Connection to 10\\.1\\.1\\.1 closed by foreign host\\]/.test(t3) && pr === 'C:\\\\>', 'telnet exit\\n' + t3 + pr]];`);
// 4) PT file round trip: topology -> PT 9 XML -> import -> same topology, config, services and links
ok(run(`[['2001:db8::1', '2001:DB8::1'], ['::', '::'], ['1:0:0:1::', '1:0:0:1::'], ['0:0:1:0:0:0:0:1', '0:0:1::1'], ['fe80::201:97ff:fe3c:9799/64', 'FE80::201:97FF:FE3C:9799']].every(([a, b]) => n2ip6(ip6p(a).a) === b)
  && [':::', '1::2::3', '12345::', '1:2:3:4:5:6:7:8::', '::/129', 'g::', '1.2.3.4'].every(x => ip6p(x) === null)`), 'ip6p/n2ip6');
sc('ipv6 static routes + pc', `
  const r1 = NT.dev('2911', 'R1'), r2 = NT.dev('1941', 'R2'), sw = NT.dev('2960-24TT', 'S1'), p1 = NT.pc('PC1', '', '', ''), p2 = NT.pc('PC2', '', '', '');
  Object.assign(p1.host, { ipv6: '2001:DB8:1::10/64', gw6: 'FE80::1' }); Object.assign(p2.host, { ipv6: '2001:DB8:2::10/64', gw6: '2001:DB8:2::1' });
  NT.link(r1, 'GigabitEthernet0/0', sw, 'GigabitEthernet0/1'); NT.link(p1, 'FastEthernet0', sw, 'FastEthernet0/1'); NT.link(r1, 'GigabitEthernet0/1', r2, 'GigabitEthernet0/1'); NT.link(r2, 'GigabitEthernet0/0', p2, 'FastEthernet0');
  NT.cfg(r1, 'ipv6 unicast-routing\\ninterface g0/0\\nipv6 address 2001:db8:1::1/64\\nipv6 address fe80::1 link-local\\nno shutdown\\ninterface g0/1\\nipv6 address 2001:DB8:12::/64 eui-64\\nipv6 address fe80::1 link-local\\nno shutdown\\nexit\\nipv6 route 2001:db8:2::/64 2001:db8:12::2');
  NT.cfg(r2, 'ipv6 unicast-routing\\ninterface g0/1\\nipv6 enable\\nipv6 address 2001:db8:12::2/64\\nno shutdown\\ninterface g0/0\\nipv6 address 2001:db8:2::1/64\\nno shutdown\\nexit\\nipv6 route ::/0 g0/1 fe80::1');
  const pp = NT.ping(p1, '2001:db8:2::10'), pc = NT.pcmd(p1, 'ping 2001:DB8:2::10'), cli = NT.cli(r1, 'ping 2001:db8:2::10'), run1 = runConfig(r1), rt1 = NT.cli(r1, 'show ipv6 route'), rt2 = NT.cli(r2, 'show ipv6 route');
  const br = NT.cli(r1, 'show ipv6 interface brief'), ic = NT.pcmd(p1, 'ipconfig'), bad = NT.cfg(r1, 'interface g0/0\\nipv6 address 2001:db8::5\\nipv6 address 2001:db8::5/64 link-local');
  const cp = newDevice('2911'); applyConfig(cp, run1);
  NT.cfg(r2, 'no ipv6 unicast-routing'); const off = NT.ping(p1, '2001:db8:2::10'); NT.cfg(r2, 'ipv6 unicast-routing');
  ptImport(ptXml()); const P1 = W.devs.find(d => d.name === 'PC1'), R1 = W.devs.find(d => d.name === 'R1'), again = NT.ping(P1, '2001:db8:2::10');
  return [[pp === '!!!!!', 'pc ping ' + pp], [/Reply from 2001:DB8:2::10: bytes=32 time(<1|=\\d+)ms TTL=\\d+/.test(pc), 'pc ping cli\\n' + pc],
    [/Sending 5, 100-byte ICMP Echos to 2001:DB8:2::10, timeout is 2 seconds:\\n!!!!!\\nSuccess rate is 100 percent/.test(cli), 'ios ping\\n' + cli],
    [/ipv6 unicast-routing/.test(run1) && run1.includes(' ipv6 address FE80::1 link-local\\n ipv6 address 2001:DB8:1::1/64\\n') && run1.includes(' ipv6 address 2001:DB8:12::/64 eui-64\\n') && /\\nipv6 route 2001:DB8:2::\\/64 2001:DB8:12::2\\n/.test(run1), 'running-config\\n' + run1],
    [rt1.includes('S   2001:DB8:2::/64 [1/0]\\n     via 2001:DB8:12::2\\n') && rt1.includes('C   2001:DB8:1::/64 [0/0]\\n     via GigabitEthernet0/0, directly connected\\n') && rt1.includes('L   2001:DB8:1::1/128 [0/0]\\n     via GigabitEthernet0/0, receive') && /L   FF00::\\/8 \\[0\\/0\\]\\n     via Null0, receive/.test(rt1), 'show ipv6 route R1\\n' + rt1],
    [rt2.includes('S   ::/0 [1/0]\\n     via FE80::1, GigabitEthernet0/1\\n'), 'show ipv6 route R2\\n' + rt2], [/GigabitEthernet0\\/1 +\\[up\\/up\\]\\n    FE80::1\\n    2001:DB8:12:[0-9A-F:]+\\n/.test(br), 'brief\\n' + br],
    [/IPv6 Address\\.+: 2001:DB8:1::10\\n[^]*Default Gateway\\.+: FE80::1\\n/.test(ic), 'ipconfig\\n' + ic], [(bad.match(/% Invalid/g) || []).length === 2, 'bad addresses\\n' + bad],
    [runConfig(cp) === run1, 'replay\\n' + runConfig(cp)], [off === '.....', 'transit without unicast-routing ' + off],
    [again === '!!!!!' && P1.host.ipv6 === '2001:DB8:1::10/64' && P1.host.gw6 === 'FE80::1' && runConfig(R1) === run1, 'pt round trip ' + again + ' ' + JSON.stringify(P1.host)]];`);
sc('hsrp failover + preempt', `
  const r1 = NT.dev('1941', 'R1'), r2 = NT.dev('1941', 'R2'), sw = NT.dev('2960-24TT', 'S1'), p1 = NT.pc('PC1', '10.1.0.10', '255.255.255.0', '10.1.0.254');
  NT.link(r1, 'GigabitEthernet0/0', sw, 'GigabitEthernet0/1'); NT.link(r2, 'GigabitEthernet0/0', sw, 'GigabitEthernet0/2'); NT.link(p1, 'FastEthernet0', sw, 'FastEthernet0/1');
  NT.cfg(r1, 'interface g0/0\\nip address 10.1.0.2 255.255.255.0\\nstandby 1 ip 10.1.0.254\\nstandby 1 priority 110\\nstandby 1 preempt\\nno shutdown'); converge();
  NT.cfg(r2, 'interface g0/0\\nip address 10.1.0.3 255.255.255.0\\nstandby 1 ip 10.1.0.254\\nno shutdown'); converge(); r2._o.length = 0;
  const pp = pingRun(p1, '10.1.0.254'), b1 = NT.cli(r1, 'show standby brief'), b2 = NT.cli(r2, 'show standby brief'), full = NT.cli(r1, 'show standby'), mac = p1.rt.arp.get('10.1.0.254'), run1 = runConfig(r1);
  NT.cfg(r1, 'interface g0/0\\nshutdown'); converge(); const l2 = r2._o.join(''); r2._o.length = 0; const pf = pingRun(p1, '10.1.0.254');
  NT.cfg(r1, 'interface g0/0\\nno shutdown'); converge(); const l3 = r2._o.join(''); r2._o.length = 0; const pb = pingRun(p1, '10.1.0.254');
  NT.cfg(r1, 'interface g0/0\\nno standby 1 preempt\\nshutdown'); converge(); NT.cfg(r1, 'interface g0/0\\nno shutdown'); converge(); const np = pingRun(p1, '10.1.0.254');
  const cp = newDevice('1941'); applyConfig(cp, run1); const g0 = NT.cfg(r2, 'interface g0/1\\nstandby ip 10.9.9.9\\nstandby 3 preempt'), run2 = runConfig(r2);
  const c = r => r.map(e => e.c).join('');
  return [[c(pp) === '!!!!!' && pp[0].t === r1, 'ping vip ' + c(pp)], [mac && mac.mac === '0000.0C07.AC01', 'virtual mac ' + JSON.stringify(mac)],
    [b1.includes('Gi0/0       1    110 P Active  local           10.1.0.3        10.1.0.254'), 'brief R1\\n' + b1], [b2.includes('Gi0/0       1    100   Standby 10.1.0.2        local           10.1.0.254'), 'brief R2\\n' + b2],
    [/State is Active[^]*Virtual IP address is 10\\.1\\.0\\.254\\n  Active virtual MAC address is 0000\\.0C07\\.AC01[^]*Preemption enabled\\n  Active router is local\\n  Standby router is 10\\.1\\.0\\.3, priority 100/.test(full), 'show standby\\n' + full],
    [run1.includes(' ip address 10.1.0.2 255.255.255.0\\n standby 1 ip 10.1.0.254\\n standby 1 priority 110\\n standby 1 preempt\\n duplex auto'), 'running-config\\n' + run1], [runConfig(cp) === run1, 'replay\\n' + runConfig(cp)],
    [l2.includes('%HSRP-6-STATECHANGE: GigabitEthernet0/0 Grp 1 state Standby -> Active') && /^\\.?!{4,5}$/.test(c(pf)) && pf[4].t === r2, 'failover ' + c(pf) + ' ' + l2],
    [l3.includes('%HSRP-6-STATECHANGE: GigabitEthernet0/0 Grp 1 state Active -> Standby') && pb[4].t === r1, 'preempt back ' + l3], [np[4].t === r2, 'no preempt keeps R2 active'],
    [!/% (Invalid|Incomplete)/.test(g0) && run2.includes(' standby ip 10.9.9.9\\n standby 3 preempt\\n'), 'group 0 + preempt only\\n' + g0 + run2]];`);
sc('etherchannel lacp + stp', `
  const s1 = NT.dev('2960-24TT', 'S1'), s2 = NT.dev('2960-24TT', 'S2'), p1 = NT.pc('PC1', '10.2.0.1', '255.255.255.0', ''), p2 = NT.pc('PC2', '10.2.0.2', '255.255.255.0', '');
  NT.link(s1, 'FastEthernet0/1', s2, 'FastEthernet0/2'); NT.link(s1, 'FastEthernet0/2', s2, 'FastEthernet0/1');
  NT.link(p1, 'FastEthernet0', s1, 'FastEthernet0/3'); NT.link(p2, 'FastEthernet0', s2, 'FastEthernet0/3');
  const cr = NT.cfg(s1, 'interface range f0/1-2\\nchannel-group 1 mode active\\nexit\\ninterface port-channel 1\\nswitchport mode trunk');
  NT.cfg(s2, 'interface range f0/1-2\\nchannel-group 1 mode passive\\nexit\\ninterface po1\\nswitchport mode trunk'); converge();
  const pp = pingRun(p1, '10.2.0.2'), sum = NT.cli(s1, 'show etherchannel summary'), stp = NT.cli(s1, 'show spanning-tree'), br = NT.cli(s1, 'show ip interface brief'), run1 = runConfig(s1);
  const cp = newDevice('2960-24TT'); applyConfig(cp, run1);
  NT.cfg(s1, 'interface f0/1\\nshutdown'); converge(); const pl = pingRun(p1, '10.2.0.2');
  NT.cfg(s1, 'interface f0/1\\nno shutdown'); NT.cfg(s1, 'interface range f0/1-2\\nchannel-group 1 mode passive'); converge();
  const sum2 = NT.cli(s1, 'show etherchannel summary'), stp2 = NT.cli(s1, 'show spanning-tree') + NT.cli(s2, 'show spanning-tree'), pi = pingRun(p1, '10.2.0.2');
  const sp = newDevice('2960-24TT'); applyConfig(sp, 'interface Port-channel 5\\n switchport mode trunk\\n!\\n'); const so = newDevice('2950-24'); applyConfig(so, 'interface f0/1\\n channel-group 5 mode on\\n!\\n');
  const c = r => r.map(e => e.c).join('');
  return [[cr.includes('Creating a port-channel interface Port-channel 1'), 'create msg\\n' + cr], [/^\\.?!{4,5}$/.test(c(pp)), 'ping ' + c(pp)],
    [sum.includes('Number of channel-groups in use: 1') && sum.includes('1      Po1(SU)           LACP   Fa0/1(P) Fa0/2(P) '), 'summary\\n' + sum],
    [/\\nPo1 +(Desg|Root) FWD/.test(stp) && !/\\nFa0\\/[12] /.test(stp) && !stp.includes('BLK'), 'stp\\n' + stp], [/Port-channel1 +unassigned +YES \\w+ +up +up/.test(br), 'brief\\n' + br],
    [/interface Port-channel1\\n switchport mode trunk\\n![^]*interface FastEthernet0\\/1\\n switchport mode trunk\\n channel-group 1 mode active\\n/.test(run1), 'running-config\\n' + run1], [runConfig(cp) === run1, 'replay\\n' + runConfig(cp)],
    [/^\\.?!{4,5}$/.test(c(pl)), 'lead link down ' + c(pl)], [sum2.includes('Po1(SD)') && sum2.includes('Fa0/1(I) Fa0/2(I)') && stp2.includes('BLK') && /^\\.?!{4,5}$/.test(c(pi)), 'passive/passive\\n' + sum2 + stp2 + c(pi)],
    [runConfig(sp).includes('interface Port-channel5\\n switchport mode trunk\\n'), 'spaced name\\n' + runConfig(sp)], [runConfig(so).includes('interface Port-channel 5\\n'), '2950 name\\n' + runConfig(so)]];`);
sc('vtp server/client/transparent', `
  const S = ['S1', 'S2', 'S3', 'S4'].map(n => NT.dev('2960-24TT', n)), [s1, s2, s3, s4] = S;
  NT.link(s1, 'GigabitEthernet0/1', s2, 'GigabitEthernet0/1'); NT.link(s2, 'GigabitEthernet0/2', s3, 'GigabitEthernet0/1'); NT.link(s1, 'GigabitEthernet0/2', s4, 'GigabitEthernet0/1');
  S.forEach(d => NT.cfg(d, 'interface range g0/1-2\\nswitchport mode trunk'));
  NT.cfg(s1, 'vtp domain LAB\\nvtp password cisco'); NT.cfg(s2, 'vtp mode transparent\\nvtp domain LAB');
  const m3 = NT.cfg(s3, 'vtp mode client\\nvtp domain LAB\\nvtp password cisco'); NT.cfg(s4, 'vtp mode client\\nvtp domain LAB\\nvtp password wrong');
  const again = NT.cfg(s1, 'vtp mode server'); NT.cfg(s1, 'vlan 10\\nname Staff\\nvlan 20'); converge();
  const st1 = NT.cli(s1, 'show vtp status'), st2 = NT.cli(s2, 'show vtp status'), v3 = { ...s3.cfg.vlans }, deny = NT.cfg(s3, 'vlan 30');
  NT.cfg(s1, 'no vlan 20'); converge(); const v3b = { ...s3.cfg.vlans }, r3 = s3.cfg.vtp.rev, vt3 = JSON.stringify(s3.cfg.vtp);
  const x = ptXml(); ptImport(x); const n3 = W.devs.find(d => d.name === 'S3');
  return [[m3.includes('Setting device to VTP CLIENT mode.') && m3.includes('Changing VTP domain name from NULL to LAB') && m3.includes('Setting device VLAN database password to cisco'), 'messages\\n' + m3],
    [again.includes('Device mode already VTP SERVER.'), 'already ' + again], [v3[10] === 'Staff' && v3[20] === 'VLAN0020', 'client learned ' + JSON.stringify(v3)],
    [!s2.cfg.vlans[10] && !s4.cfg.vlans[10], 'transparent/wrong password kept own ' + JSON.stringify([s2.cfg.vlans, s4.cfg.vlans])],
    [/Configuration Revision          : 3\\n[^]*Number of existing VLANs        : 7\\nVTP Operating Mode              : Server\\nVTP Domain Name                 : LAB\\n/.test(st1), 'status S1\\n' + st1],
    [/Configuration Revision          : 0\\n[^]*VTP Operating Mode              : Transparent/.test(st2), 'status S2\\n' + st2], [deny.includes('VTP VLAN configuration not allowed when device is in CLIENT mode.') && !s3.cfg.vlans[30], 'client deny ' + deny],
    [!v3b[20] && r3 === 4, 'delete synced ' + JSON.stringify(v3b) + ' rev ' + r3], [x.includes('<MODE>1</MODE>') && JSON.stringify(n3.cfg.vtp) === vt3 && n3.cfg.vlans[10] === 'Staff', 'pt round trip ' + JSON.stringify(n3.cfg.vtp)]];`);
sc('dhcp snooping, aaa login', `
  const sw = NT.dev('2960-24TT', 'S1'), r1 = NT.dev('2911', 'R1'), rg = NT.dev('Server-PT', 'Rogue'), sv = NT.dev('Server-PT', 'Srv'), pc = NT.pc('PC', '', '', '');
  Object.assign(rg.host, { ip: '10.0.0.6', mask: '255.255.255.0' }); Object.assign(sv.host, { ip: '10.0.0.5', mask: '255.255.255.0', gw: '10.0.0.1' });
  Object.assign(rg.svc.dhcp, { on: true, start: '10.0.0.200', mask: '255.255.255.0', gw: '10.0.0.6', max: 10 }); Object.assign(sv.svc.dhcp, { on: true, start: '10.0.0.100', mask: '255.255.255.0', gw: '10.0.0.1', max: 10 });
  NT.link(sw, 'FastEthernet0/1', rg, 'FastEthernet0'); NT.link(sw, 'FastEthernet0/2', sv, 'FastEthernet0'); NT.link(sw, 'FastEthernet0/3', pc, 'FastEthernet0'); NT.link(sw, 'FastEthernet0/4', r1, 'GigabitEthernet0/0');
  NT.cfg(r1, 'interface g0/0\\nip address 10.0.0.1 255.255.255.0\\nno shutdown'); netChanged(); fresh();
  pc.host.dhcp = true; dhcpHost(pc); const ip0 = pc.host.ip;
  NT.cfg(sw, 'ip dhcp snooping\\nip dhcp snooping vlan 1\\ninterface f0/2\\nip dhcp snooping trust'); netChanged(); fresh(); dhcpHost(pc); const ip1 = pc.host.ip;
  const sh = NT.cli(sw, 'show ip dhcp snooping'), bd = NT.cli(sw, 'show ip dhcp snooping binding');
  NT.cfg(sw, 'interface f0/2\\nno ip dhcp snooping trust'); netChanged(); fresh(); dhcpHost(pc); const ip2 = pc.host.ip;
  const login = (u, pw) => { const o = [], s = new Session(r1, x => o.push(x)); s.start(); if (s.ask) { s.input(u); s.input(pw); } r1.cons.delete(s); return s.ask ? 'denied' : s.mode; };
  const open0 = login();
  Object.assign(sv.svc.aaa, { on: true, clients: [{ ip: '10.0.0.1', key: 'k1', desc: '', type: 'RADIUS' }], users: [{ name: 'admin', pw: 'pw1' }] });
  NT.cfg(r1, 'username loc secret lpw\\naaa new-model\\nradius-server host 10.0.0.5 key k1\\naaa authentication login default group radius local'); netChanged(); fresh();
  const rad = login('admin', 'pw1'), rej = login('loc', 'lpw');
  sv.svc.aaa.clients[0].key = 'other'; const fb = login('loc', 'lpw');
  const x = ptXml(); ptImport(x); const S2 = W.devs.find(d => d.name === 'Srv');
  return [[/^10\\.0\\.0\\.2\\d\\d$/.test(ip0), 'no snooping: rogue wins ' + ip0], [/^10\\.0\\.0\\.1\\d\\d$/.test(ip1), 'trusted port wins ' + ip1], [/^169\\.254\\./.test(ip2), 'no trusted port: no lease ' + ip2],
    [/Switch DHCP snooping is enabled\\n.*\\n1\\n/.test(sh) && /^FastEthernet0\\/2 +yes +unlimited$/m.test(sh), 'show snooping\\n' + sh],
    [new RegExp('^' + pc.ports[0].mac.replace(/\\./g, '').toUpperCase().match(/../g).join(':') + ' +' + ip1.replace(/\\./g, '\\\\.') + ' +86400 +dhcp-snooping +1 +FastEthernet0/3$', 'm').test(bd) && /Total number of bindings: 1/.test(bd), 'binding\\n' + bd],
    [open0 === 'user' && rad === 'user' && rej !== 'user' && fb === 'user', 'aaa ' + [open0, rad, rej, fb]],
    [S2.svc.aaa.on && S2.svc.aaa.users[0].name === 'admin' && S2.svc.aaa.clients[0].key === 'other' && S2.svc.aaa.clients[0].type === 'RADIUS', 'ACS_SERVER round trip ' + JSON.stringify(S2.svc.aaa)]];`);
sc('slaac, dhcpv6, router autoconfig', `
  const sw = NT.dev('2960-24TT', 'S1'), r1 = NT.dev('2911', 'R1'), r2 = NT.dev('2911', 'R2'), a = NT.pc('A', '', '', ''), b = NT.pc('B', '', '', '');
  NT.link(sw, 'GigabitEthernet0/1', r1, 'GigabitEthernet0/0'); NT.link(sw, 'FastEthernet0/1', a, 'FastEthernet0'); NT.link(sw, 'FastEthernet0/2', b, 'FastEthernet0'); NT.link(r1, 'GigabitEthernet0/1', r2, 'GigabitEthernet0/1');
  NT.cfg(r1, 'ipv6 unicast-routing\\nipv6 dhcp pool P1\\naddress prefix 2001:db8:1::/64\\ndns-server 2001:db8::53\\nexit\\ninterface g0/0\\nipv6 address 2001:db8:1::1/64\\nipv6 dhcp server P1\\nipv6 nd managed-config-flag\\nno shutdown\\ninterface g0/1\\nipv6 address 2001:db8:2::1/64\\nno shutdown');
  NT.cfg(r2, 'interface g0/1\\nipv6 address autoconfig default\\nno shutdown');
  a.host.v6mode = 'auto'; b.host.v6mode = 'dhcp'; netChanged(); fresh();
  const eu = d => eui64(d.ports[0].mac).slice(6), ll = eui64(r1.ports.find(p => p.name === 'GigabitEthernet0/0').mac);
  const pa = NT.ping(a, '2001:db8:1::1'), pr = NT.ping(r2, a.host.ipv6.split('/')[0]), rt = NT.cli(r2, 'show ipv6 route'), bd = NT.cli(r1, 'show ipv6 dhcp binding'), pl = NT.cli(r1, 'show ipv6 dhcp pool'), ic = NT.pcmd(b, 'ipconfig /all');
  const x = ptXml(); ptImport(x); const A2 = W.devs.find(d => d.name === 'A'), B2 = W.devs.find(d => d.name === 'B');
  NT.cfg(W.devs.find(d => d.name === 'R1'), 'interface g0/0\\nipv6 nd ra suppress'); netChanged(); fresh();
  return [[a.host.ipv6 === '2001:DB8:1:0:' + eu(a) + '/64' && a.host.gw6 === ll, 'slaac ' + a.host.ipv6 + ' gw ' + a.host.gw6 + ' ll ' + ll], [pa === '!!!!!', 'ping router ' + pa],
    [b.host.ipv6 === '2001:DB8:1:0:' + eu(b) + '/64' && b.host.dns6 === '2001:db8::53', 'dhcpv6 ' + JSON.stringify(b.host)],
    [/^ND  ::\\/0 \\[2\\/0\\]\\n     via FE80::[0-9A-F:]+, GigabitEthernet0\\/1$/m.test(rt) && /^C   2001:DB8:2::\\/64/m.test(rt), 'router autoconfig default\\n' + rt], [pr === '!!!!!', 'r2 ping a ' + pr],
    [/Address: 2001:DB8:1:0:/.test(bd) && /Interface : GigabitEthernet0\\/0/.test(bd), 'binding\\n' + bd], [/Address allocation prefix: 2001:DB8:1::\\/64 .*\\(1 in use/.test(pl) && /DNS server: 2001:DB8::53/.test(pl), 'pool\\n' + pl],
    [/DNS Servers\\.+: 2001:db8::53/.test(ic), 'ipconfig\\n' + ic], [A2.host.v6mode === 'auto' && B2.host.v6mode === 'dhcp', 'xml v6mode'], [A2.host.ipv6 === '', 'ra suppress drops slaac ' + A2.host.ipv6]];`);
sc('ospf auth, p2p, show ospf, ospfv3', `
  const r1 = NT.dev('2911', 'R1'), r2 = NT.dev('2911', 'R2'); NT.link(r1, 'GigabitEthernet0/0', r2, 'GigabitEthernet0/0');
  const base = (r, i) => 'ipv6 unicast-routing\\ninterface lo0\\nip address ' + i + '.' + i + '.' + i + '.' + i + ' 255.255.255.255\\nipv6 address 2001:db8:' + i + '::1/64\\nipv6 ospf 1 area 0\\ninterface g0/0\\nip address 10.0.12.' + i + ' 255.255.255.0\\nipv6 address 2001:db8:12::' + i + '/64\\nipv6 ospf 1 area 0\\nip ospf authentication message-digest\\nip ospf message-digest-key 1 md5 K' + i + '\\nno shutdown\\nrouter ospf 1\\nnetwork 0.0.0.0 255.255.255.255 area 0\\nipv6 router ospf 1\\nrouter-id ' + i + '.' + i + '.' + i + '.' + i;
  NT.cfg(r1, base(r1, 1)); NT.cfg(r2, base(r2, 2)); netChanged(); fresh();
  const bad = NT.cli(r1, 'show ip ospf neighbor');
  NT.cfg(r2, 'interface g0/0\\nno ip ospf message-digest-key 1 md5 K2\\nip ospf message-digest-key 1 md5 K1'); netChanged(); fresh();
  const good = NT.cli(r1, 'show ip ospf neighbor');
  NT.cfg(r1, 'interface g0/0\\nip ospf network point-to-point'); NT.cfg(r2, 'interface g0/0\\nip ospf network point-to-point'); netChanged(); fresh();
  const p2p = NT.cli(r1, 'show ip ospf neighbor'), br = NT.cli(r1, 'show ip ospf interface brief'), oi = NT.cli(r1, 'show ip ospf interface g0/0'), so = NT.cli(r1, 'show ip ospf');
  const n6 = NT.cli(r1, 'show ipv6 ospf neighbor'), rt6 = NT.cli(r1, 'show ipv6 route'), pg = NT.ping(r1, '2001:db8:2::1'), log = NT.cli(r1, 'show logging');
  return [[!/2\\.2\\.2\\.2/.test(bad), 'md5 key mismatch blocks\\n' + bad], [/2\\.2\\.2\\.2\\s+1\\s+FULL\\/(DR|BDR)/.test(good), 'md5 match\\n' + good], [/2\\.2\\.2\\.2\\s+0\\s+FULL\\/  -\\s/.test(p2p), 'p2p\\n' + p2p],
    [/^Gi0\\/0\\s+1\\s+0\\s+10\\.0\\.12\\.1\\/24\\s+1\\s+P2P\\s+1\\/1$/m.test(br) && /^Lo0\\s+1\\s+0\\s+1\\.1\\.1\\.1\\/32\\s+1\\s+LOOP\\s+0\\/0$/m.test(br), 'if brief\\n' + br],
    [/Network Type POINT_TO_POINT, Cost: 1/.test(oi) && /Adjacent with neighbor 2\\.2\\.2\\.2/.test(oi) && /Message digest authentication enabled/.test(oi), 'if detail\\n' + oi],
    [/Routing Process "ospf 1" with ID 1\\.1\\.1\\.1/.test(so) && /Area BACKBONE\\(0\\)\\n\\s+Number of interfaces in this area is 2/.test(so), 'show ip ospf\\n' + so],
    [/^2\\.2\\.2\\.2\\s+1\\s+FULL\\/(DR|BDR)\\s+00:00:3\\d\\s+\\d+\\s+GigabitEthernet0\\/0$/m.test(n6), 'v3 nbr\\n' + n6],
    [/^O   2001:DB8:2::1\\/128 \\[110\\/2\\]\\n     via FE80::[0-9A-F:]+, GigabitEthernet0\\/0$/m.test(rt6), 'v3 route\\n' + rt6], [pg === '!!!!!', 'v3 ping ' + pg],
    [/%OSPFv3-5-ADJCHG: Process 1, Nbr 2\\.2\\.2\\.2 on GigabitEthernet0\\/0 from LOADING to FULL/.test(log), 'v3 log ' + JSON.stringify(log.match(/%OSPF[^\\n]*/g))]];`);
sc('ppp chap/pap, gre tunnel', `
  const r1 = NT.dev('Router-PT', 'R1'), r2 = NT.dev('Router-PT', 'R2'), r3 = NT.dev('2911', 'R3');
  NT.link(r1, 'Serial2/0', r2, 'Serial2/0', 'serialDCE'); NT.link(r2, 'FastEthernet0/0', r3, 'GigabitEthernet0/0');
  NT.cfg(r1, 'hostname R1\\nusername R2 password cisco\\ninterface s2/0\\nip address 10.0.12.1 255.255.255.252\\nencapsulation ppp\\nppp authentication chap\\nclock rate 64000\\nno shutdown\\ninterface lo0\\nip address 1.1.1.1 255.255.255.255\\nip route 0.0.0.0 0.0.0.0 10.0.12.2');
  NT.cfg(r2, 'hostname R2\\nusername R1 password wrong\\ninterface s2/0\\nip address 10.0.12.2 255.255.255.252\\nencapsulation ppp\\nno shutdown\\ninterface f0/0\\nip address 10.0.23.2 255.255.255.0\\nno shutdown');
  NT.cfg(r3, 'interface g0/0\\nip address 10.0.23.3 255.255.255.0\\nno shutdown\\ninterface lo0\\nip address 3.3.3.3 255.255.255.255\\nip route 0.0.0.0 0.0.0.0 10.0.23.2');
  netChanged(); fresh(); const bad = NT.cli(r1, 'show ip interface brief');
  NT.cfg(r2, 'no username R1 password wrong\\nusername R1 password cisco'); netChanged(); fresh(); const chap = NT.cli(r1, 'show ip interface brief');
  NT.cfg(r2, 'interface s2/0\\nppp authentication pap'); netChanged(); fresh(); const pap0 = NT.cli(r2, 'show ip interface brief');
  NT.cfg(r1, 'interface s2/0\\nppp pap sent-username R1 password cisco'); netChanged(); fresh(); const pap = NT.cli(r2, 'show ip interface brief');
  const t = (r, s, d, ip) => NT.cfg(r, 'interface tunnel0\\nip address ' + ip + ' 255.255.255.252\\ntunnel source ' + s + '\\ntunnel destination ' + d + '\\nexit\\nip route 172.16.0.0 255.255.0.0 tunnel0');
  t(r1, 's2/0', '10.0.23.3', '192.168.99.1'); t(r3, '10.0.23.3', '10.0.12.1', '192.168.99.2'); NT.cfg(r3, 'interface lo1\\nip address 172.16.0.1 255.255.255.0'); netChanged(); fresh();
  const tb = NT.cli(r1, 'show ip interface brief'), pi = NT.ping(r1, '192.168.99.2'), pl = NT.ping(r1, '172.16.0.1'), si = NT.cli(r1, 'show interfaces tunnel0');
  NT.cfg(r3, 'interface tunnel0\\ntunnel destination 10.9.9.9'); netChanged(); fresh(); const tw = NT.cli(r3, 'show ip interface brief');
  const ln = (o, n) => (o.split('\\n').find(l => l.startsWith(n)) || '').replace(/\\s+/g, ' ').trim();
  return [[/up down$/.test(ln(bad, 'Serial2/0')), 'chap mismatch\\n' + bad], [/up up$/.test(ln(chap, 'Serial2/0')), 'chap ok\\n' + chap], [/up down$/.test(ln(pap0, 'Serial2/0')), 'pap no creds\\n' + pap0],
    [/up up$/.test(ln(pap, 'Serial2/0')), 'pap ok\\n' + pap], [/up up$/.test(ln(tb, 'Tunnel0')), 'tunnel up\\n' + tb], [pi === '!!!!!' && pl === '!!!!!', 'ping over tunnel ' + pi + ' ' + pl],
    [/Tunnel source 10\\.0\\.12\\.1 \\(Serial2\\/0\\), destination 10\\.0\\.23\\.3/.test(si) && /Tunnel protocol\\/transport GRE\\/IP/.test(si), 'show if tunnel\\n' + si], [/up up$/.test(ln(tw, 'Tunnel0')) , 'unmatched dest still up (route via default)\\n' + tw]];`);
sc('lldp, ntp, syslog, tftp', `
  const r1 = NT.dev('2911', 'R1'), r2 = NT.dev('2911', 'R2'), sv = NT.dev('Server-PT', 'Srv');
  Object.assign(sv.host, { ip: '10.0.0.5', mask: '255.255.255.0', gw: '10.0.0.1' });
  NT.link(r1, 'GigabitEthernet0/0', sv, 'FastEthernet0'); NT.link(r1, 'GigabitEthernet0/1', r2, 'GigabitEthernet0/1');
  NT.cfg(r1, 'interface g0/0\\nip address 10.0.0.1 255.255.255.0\\nno shutdown\\ninterface g0/1\\nip address 10.0.1.1 255.255.255.0\\nno shutdown\\nlldp run\\nntp server 10.0.0.5\\nntp master 4\\nlogging 10.0.0.5');
  NT.cfg(r2, 'interface g0/1\\nip address 10.0.1.2 255.255.255.0\\nno shutdown\\nip route 0.0.0.0 0.0.0.0 10.0.1.1');
  netChanged(); fresh(); const off = NT.cli(r2, 'show lldp neighbors'), c0 = NT.cli(r2, 'show clock');
  NT.cfg(r2, 'lldp run\\nntp server 10.0.1.1'); netChanged(); fresh();
  const nb = NT.cli(r1, 'show lldp neighbors'), c1 = NT.cli(r1, 'show clock'), st = NT.cli(r2, 'show ntp status'), as = NT.cli(r2, 'show ntp associations'), c2 = NT.cli(r2, 'show clock');
  NT.cfg(r1, 'interface g0/1\\nshutdown'); netChanged(); fresh(); const m = sv.svc.syslog.msgs, lg = NT.cli(r1, 'show logging');
  NT.cli(r1, 'copy running-config tftp:'); NT.cli(r1, '10.0.0.5'); const w = NT.cli(r1, '');
  NT.cli(r1, 'copy startup-config tftp:'); const e0 = NT.cli(r1, '10.0.0.5') + NT.cli(r1, '');
  NT.cfg(r1, 'interface g0/1\\nno shutdown'); netChanged(); fresh();
  NT.cli(r2, 'copy tftp: startup-config'); NT.cli(r2, '10.0.0.5'); NT.cli(r2, 'R1-confg'); const g = NT.cli(r2, '');
  NT.cli(r2, 'copy run tftp:'); NT.cli(r2, '10.9.9.9'); const to = NT.cli(r2, 'x');
  return [[/LLDP is not enabled/.test(off) && /^\\*\\d/m.test(c0), 'lldp off, clock unsynced\\n' + off + c0], [/^R2 +Gig?0\\/1 +120 +R +Gig?0\\/1$/m.test(nb) && /Total entries displayed: 1/.test(nb), 'lldp neighbors\\n' + nb],
    [!/^\\*\\d/m.test(c1) && !/^\\*\\d/m.test(c2), 'clocks synced\\n' + c1 + c2], [/Clock is synchronized, stratum 5, reference is 10\\.0\\.1\\.1/.test(st) && /^\\*~10\\.0\\.1\\.1 +127\\.127\\.1\\.1 +4 /m.test(as), 'ntp status\\n' + st + as],
    [m.some(x => x.host === '10.0.0.1' && /%LINK-5-CHANGED: Interface GigabitEthernet0\\/1, changed state to administratively down/.test(x.msg)), 'syslog ' + JSON.stringify(m)], [/Logging to 10\\.0\\.0\\.5 /.test(lg) && /administratively down/.test(lg), 'show logging\\n' + lg],
    [/Writing running-config\\.\\.\\.!!\\n\\[OK - \\d+ bytes\\]/.test(w) && /^hostname R1$/m.test(sv.svc.tftp.files['R1-confg']), 'tftp put\\n' + w], [/No such file/.test(e0), 'no startup ' + e0],
    [/Loading R1-confg from 10\\.0\\.0\\.5: !/.test(g) && r2.cfg.startup === sv.svc.tftp.files['R1-confg'], 'tftp get\\n' + g], [/%Error opening tftp:\\/\\/10\\.9\\.9\\.9\\/x \\(Timed out\\)/.test(to), 'timeout\\n' + to]];
`);
sc('keep layer: pt commands without simulation', `
  const r = NT.dev('2911', 'R1'), s = NT.con(r);
  NT.cfg(r, 'aaa new-model\\naaa authentication login default local\\nkey chain K\\nkey 1\\nkey-string cisco\\nexit\\nexit\\nntp server 1.1.1.2\\nntp update-calendar\\nclass-map match-any web\\nmatch protocol http\\npolicy-map P\\nclass web\\nset precedence 3\\nexit\\nexit\\nipv6 router ospf 1\\nrouter-id 1.1.1.1\\nexit\\ninterface Tunnel0\\nip unnumbered GigabitEthernet0/0\\ntunnel source GigabitEthernet0/0\\ntunnel mode gre ip\\ninterface g0/0\\nipv6 ospf 1 area 0\\nip ospf authentication message-digest\\nexit\\nline vty 0 4\\naccess-class 10 in\\nexit\\nradius-server host 10.0.0.5 key x\\nntp master 3\\nno ntp master 3\\nno ntp update-calendar');
  s.input('configure terminal'); s.input('key chain K'); s.input('key 2'); const pr = s.prompt(); s.input('end'); s.input('configure terminal'); const help = s.help('') + s.help('key '); s.input('end');
  const t = runConfig(r), r2 = NT.dev('2911', 'R1'); applyConfig(r2, t); const t2 = runConfig(r2);
  const has = re => [re.test(t), re + '\\n' + t];
  return [[pr === 'R1(config-keychain-key)#', 'prompt ' + pr], [/aaa\\s+Authentication, Authorization and Accounting\\.[^]*chain\\s+Key-chain management/.test(help), "help\\n" + help],
    has(/\\nhostname R1\\n!\\n!\\n!\\nenable secret|\\nhostname R1\\n!\\n!\\n!\\n!\\naaa new-model\\n!\\naaa authentication login default local\\n/), has(/\\nkey chain K\\n key 1\\n  key-string cisco\\n key 2\\n!\\nclass-map match-any web\\n match protocol http\\n!\\npolicy-map P\\n class web\\n  set precedence 3\\n!\\ninterface Tunnel0\\n/),
    has(/\\ninterface Tunnel0\\n ip unnumbered GigabitEthernet0\\/0\\n tunnel source GigabitEthernet0\\/0\\n tunnel mode gre ip\\n!\\n!\\ninterface GigabitEthernet0\\/0\\n/), has(/ ip ospf authentication message-digest\\n[^!]* ipv6 ospf 1 area 0\\n/),
    has(/\\nipv6 router ospf 1\\n router-id 1\\.1\\.1\\.1\\n!\\nip classless\\n/), has(/\\nradius-server host 10\\.0\\.0\\.5 key x\\n![^]*\\nline con 0\\n/), has(/ access-class 10 in\\n/), has(/\\n!\\n!\\nntp server 1\\.1\\.1\\.2\\n!\\nend$/),
    [!/ntp master|update-calendar/.test(t), 'no removes'], [t2 === t, 'replay round trip\\n' + t2]];`);
sc('pt export/import round trip', `
  const r1 = NT.dev('2911', 'R1'), r2 = NT.dev('Router-PT', 'R2'), r3 = NT.dev('Router-PT', 'R3'), sw = NT.dev('2960-24TT', 'S1'), hub = NT.dev('Hub-PT', 'Hub0');
  const p1 = NT.pc('PC1', '10.1.1.10', '255.255.255.0', '10.1.1.1'), p2 = NT.pc('PC2', '', '', ''), sv = NT.dev('Server-PT', 'Srv'), lap = NT.dev('Laptop-PT', 'Lap');
  p2.host.dhcp = true; p1.host.dns = '10.1.1.5'; Object.assign(sv.host, { ip: '10.1.1.5', mask: '255.255.255.0', gw: '10.1.1.1' });
  Object.assign(sv.svc.dhcp, { on: true, start: '10.1.1.100', mask: '255.255.255.0', gw: '10.1.1.1', dns: '10.1.1.5', max: 50 }); sv.svc.http.page = '<html>a & b $1 "q"</html>';
  sv.svc.dns.on = true; sv.svc.dns.recs = [{ name: 'www.lab', type: 'A', data: '10.1.1.5' }, { name: 'web.lab', type: 'CNAME', data: 'www.lab' }];
  NT.link(r1, 'GigabitEthernet0/0', sw, 'GigabitEthernet0/1'); NT.link(sw, 'FastEthernet0/1', p1, 'FastEthernet0'); NT.link(sw, 'FastEthernet0/2', p2, 'FastEthernet0');
  NT.link(sw, 'FastEthernet0/3', sv, 'FastEthernet0'); NT.link(r2, 'Serial2/0', r3, 'Serial2/0', 'serialDTE'); NT.link(r1, 'GigabitEthernet0/1', r2, 'FastEthernet0/0');
  NT.link(lap, 'RS 232', r1, 'Console', 'console'); NT.link(sw, 'FastEthernet0/4', hub, 'FastEthernet0');
  NT.cfg(r1, 'hostname Edge\\nenable secret cl@ss$1\\nbanner motd #Authorized $only\\nsecond line#\\ninterface g0/0\\nip address 10.1.1.1 255.255.255.0\\nno shutdown\\ninterface g0/1\\nip address 10.0.12.1 255.255.255.252\\nno shutdown\\nexit\\nip route 0.0.0.0 0.0.0.0 10.0.12.2');
  NT.cfg(sw, 'vlan 10\\nname Staff\\nvlan 20\\nname Guest\\ninterface f0/2\\nswitchport access vlan 10\\nexit\\ninterface vlan 1\\nip address 10.1.1.2 255.255.255.0\\nno shutdown');
  NT.cli(r1, 'copy running-config startup-config'); NT.cli(r1, '');
  NT.cfg(r2, 'interface s2/0\\nip address 10.0.23.1 255.255.255.252\\nclock rate 64000\\nno shutdown'); netChanged(); NET.dirty && converge();
  const snap = () => ({ devs: W.devs.map(d => [d.name, d.model, d.power, isIos(d) ? runConfig(d) : '', isIos(d) ? d.cfg.startup : '', isIos(d) ? d.sn : '', d.ports.map(p => p.mac).join(), JSON.stringify(d.host ? { ...d.host, ip: d.host.dhcp ? '' : d.host.ip, mask: d.host.dhcp ? '' : d.host.mask, dhcpSrv: 0 } : ''), JSON.stringify(d.svc || '')].join('|')),
    links: W.links.map(l => { const n = e => devById(e.dev).name + ':' + e.port; return [...[n(l.a), n(l.b)].sort(), l.cable, l.dce ? n(l[l.dce]) : ''].join(' '); }).sort() });
  const before = snap(), x = ptXml(), warn = ptImport(x), after = snap(), x2 = ptXml(); ptImport(x2); const again = snap();
  const diff = (A, B) => A.devs.map((d, i) => d === B.devs[i] ? '' : d + '\\n !=\\n' + B.devs[i]).filter(Boolean).join('\\n\\n').slice(0, 1500) + (A.links.join() === B.links.join() ? '' : '\\nlinks ' + A.links + '\\n !=\\n' + B.links);
  const tree = xmlTree(x), net = xc(xc(tree, 'PACKETTRACER5'), 'NETWORK'), refs = xcs(xc(net, 'DEVICES'), 'DEVICE').filter(d => !/Power Distribution/.test(x.slice(d.s, d.e))).map(d => xt(x, xc(xc(d, 'ENGINE'), 'SAVE_REF_ID')));
  const fromTo = xcs(xc(net, 'LINKS'), 'LINK').flatMap(l => ['FROM', 'TO'].map(k => xt(x, xc(xc(l, 'CABLE'), k))));
  const ser = xcs(xc(net, 'LINKS'), 'LINK').map(l => x.slice(l.s, l.e)).find(l => /eSerial/.test(l)) || '';
  NT.cli(devById(W.devs.find(d => d.name === 'R1').id), ''); netChanged(); NET.dirty && converge();
  const P1 = W.devs.find(d => d.name === 'PC1'); NT.ping(P1, '10.1.1.1'); const pg = NT.ping(P1, '10.1.1.1');
  return [[!warn.length, 'warnings ' + warn], [diff(before, after) === '', 'first trip\\n' + diff(before, after)], [diff(after, again) === '', 'second trip\\n' + diff(after, again)],
    [refs.length === 9 && new Set(refs).size === 9 && refs.every(r => /^save-ref-id:\\d{20}$/.test(r)), 'refs ' + refs], [fromTo.length === 16 && fromTo.every(r => refs.includes(r)), 'link ends ' + fromTo],
    [/<FROM>(save-ref-id:\\d+)<\\/FROM>/.exec(ser)[1] === refs[W.devs.findIndex(d => d.name === 'R3')] && !/<TYPE>e\\w+<\\/TYPE>\\s*<\\/CABLE>/.test(ser), 'serial DCE first, no subtype\\n' + ser],
    [/<LINE>banner motd \\x03Authorized \\$only\\nsecond line\\x03<\\/LINE>/.test(x), 'banner line'], [/<VLAN number="10" rspan="0" name="Staff"\\/>[^]*number="1005"/.test(x), 'vlans'],
    [/<TEXT>&lt;html(>|&gt;)a &amp; b \\$1 "q"&lt;\\/html(>|&gt;)<\\/TEXT>/.test(x), 'http page'], [/<PORT_DATA_ENTRY>\\s*<PORT>FastEthernet0<\\/PORT>/.test(x), 'dhcp client'],
    [(x.match(/<NODE>/g) || []).length >= 10, 'physical nodes'], [pg === '!!!!!', 'ping after import ' + pg]];`);
// 5) command log (real time, PT format), .pka save keeps task/answer/grading, agent CLI tools/sq.js
{
  const { execFileSync } = require('child_process'), tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sq-')), sq = (...a) => { try { return execFileSync('node', [path.join(__dirname, 'sq.js'), ...a], { encoding: 'utf8' }); } catch (e) { return e.stdout; } };
  const net = c => run(`(() => { NT.reset(); const r = NT.dev('2911', 'R1'), p = NT.pc('PC1', '10.0.0.10', '255.255.255.0', '10.0.0.1'); NT.link(r, 'GigabitEthernet0/0', p, 'FastEthernet0'); NT.cfg(r, ${JSON.stringify(c)}); W.log = []; return ptXml().trim(); })()`);
  const L = net('hostname R1'), A = net('interface g0/0\nip address 10.0.0.1 255.255.255.0\nno shutdown');
  fs.writeFileSync(tmp + '/a.xml', `<PACKETTRACER5_ACTIVITY>\n<VERSION>9.0.0.0000</VERSION>\n${L}\n${L}\n${A}\n<COMPARISONS>keep</COMPARISONS>\n<CLEAN_ACTIVITY>true</CLEAN_ACTIVITY>\n</PACKETTRACER5_ACTIVITY>`);
  fs.writeFileSync(tmp + '/s.sq', '@dev R1\nen\nconf t\nint g0/0\nip address 10.0.0.1 255.255.255.0\nno shut\nend\nsh ip int br | include 0/0\n');
  const r = JSON.parse(sq('run', tmp + '/a.xml', tmp + '/s.sq', '-o', tmp + '/o.xml')), o = fs.readFileSync(tmp + '/o.xml', 'utf8'), log = sq('log', tmp + '/o.xml').trim().split('\n').map(JSON.parse);
  const parts = x => (ctx.X = x, run('xcs(xmlTree(X).c[0], "PACKETTRACER5").map(e => X.slice(e.s, e.e))')), d = JSON.parse(sq('diff', tmp + '/o.xml')), d0 = JSON.parse(sq('diff', tmp + '/a.xml'));
  const want = [['R1>', 'en', 'enable'], ['R1#', 'conf t', 'configure terminal'], ['R1(config)#', 'int g0/0', 'interface GigabitEthernet0/0'], ['R1(config-if)#', 'ip address 10.0.0.1 255.255.255.0', 'ip address 10.0.0.1 255.255.255.0'],
    ['R1(config-if)#', 'no shut', 'no shutdown'], ['R1(config-if)#', 'end', 'end'], ['R1#', 'sh ip int br | include 0/0', 'show ip interface brief']];
  ok(r.errors && !r.errors.length && /GigabitEthernet0\/0 +10\.0\.0\.1 +YES manual up +up/.test(r.lines.at(-1).out), 'sq run ' + JSON.stringify(r).slice(0, 600));
  ok(JSON.stringify(log.map(e => [e.prompt, e.typed, e.resolved])) === JSON.stringify(want) && log.every(e => e.dev === 'R1' && /^\w{3} \w{3} \d{1,2} \d\d:\d\d:\d\d \d{4}$/.test(e.time)), 'log ' + JSON.stringify(log));
  ok(parts(o)[1] === parts(fs.readFileSync(tmp + '/a.xml', 'utf8'))[1] && parts(o)[2] === A && /<COMPARISONS>keep<\/COMPARISONS>/.test(o) && /<CLEAN_ACTIVITY>false</.test(o) && (parts(o)[0].match(/<LOG_ENTRY>/g) || []).length === 7, '.pka parts kept');
  ok(d.answer.complete && d.unsaved.R1 && !d0.answer.complete && d0.answer.devices.R1.missing.includes('interface GigabitEthernet0/0 > ip address 10.0.0.1 255.255.255.0'), 'sq diff ' + JSON.stringify([d.answer, d0.answer]).slice(0, 1500));
  ok(/exists/.test(sq('run', tmp + '/a.xml', tmp + '/s.sq', '-o', tmp + '/o.xml')), 'sq run must not overwrite without -f');
  fs.rmSync(tmp, { recursive: true }); if (!fails) console.log('ok   command log, .pka parts, sq.js');
}
console.log(fails ? fails + ' failures' : 'all passed'); process.exit(fails ? 1 : 0);
