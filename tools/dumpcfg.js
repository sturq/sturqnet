// dumps representative running-configs per model (PB helper)
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { ptUnwrap } = require('./ptfile.test.js');
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const want = /^(1941|2960-24TT|3560-24PS|2911|ISR4331|1841|2811|2950-24)$/, got = {};
for (const f of walk('/s').filter(f => /\.pkt$/.test(f))) {
  let xml; try { xml = zlib.inflateSync(ptUnwrap(new Uint8Array(fs.readFileSync(f))).subarray(4)).toString(); } catch (e) { continue; }
  for (const m of xml.matchAll(/<TYPE model="([^"]+)"[^>]*>[^<]*<\/TYPE>[\s\S]*?<RUNNINGCONFIG>([\s\S]*?)<\/RUNNINGCONFIG>/g)) {
    if (!want.test(m[1])) continue;
    const lines = [...m[2].matchAll(/<LINE>([^<]*)<\/LINE>/g)].map(x => x[1]).join('\n');
    const feats = ['router ospf', 'router rip', 'router eigrp', 'ip dhcp pool', 'encapsulation dot1Q', 'switchport mode trunk', 'ip route', 'username', 'banner motd', 'access-list', 'ip nat', 'ip routing', 'vlan ', 'enable secret', 'line vty 0 15', 'ip ssh', 'ip helper-address', 'clock rate', 'port-security'].filter(k => lines.includes(k));
    const key = m[1]; const sc = feats.length;
    if (!got[key] || sc > got[key].sc) got[key] = { sc, lines, f };
    if (!got[key + '_min'] || lines.length < got[key + '_min'].lines.length) got[key + '_min'] = { sc, lines, f };
  }
}
for (const [k, o] of Object.entries(got)) fs.writeFileSync('cfg/' + k + '.txt', '# ' + path.basename(o.f) + '\n' + o.lines.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
