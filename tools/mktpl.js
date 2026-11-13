// Builds the PT 9 template blob for sturqnet's .pkt export (runs on PB against the PT sample saves).
// usage: node mktpl.js <samples dir> <out.b64>
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { ptUnwrap } = require('./ptfile.test.js');
function xmlTree(s) {
  const root = { n: '#', c: [], s: 0, is: 0, ie: s.length, e: s.length }, st = [root];
  const re = /<(\/?)([A-Za-z_][\w.-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g;
  let m;
  while ((m = re.exec(s))) {
    if (!m[2]) continue;
    if (m[1]) { let el; do { el = st.pop(); el.ie = m.index; el.e = re.lastIndex; } while (el.n !== m[2] && st.length > 1); continue; }
    const el = { n: m[2], a: m[3], s: m.index, is: re.lastIndex, c: [] };
    st[st.length - 1].c.push(el);
    if (m[4]) { el.ie = el.is; el.e = re.lastIndex; } else st.push(el);
  }
  return root;
}
const ch = (e, n) => e && e.c.find(x => x.n === n), chs = (e, n) => e ? e.c.filter(x => x.n === n) : [];
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const WANT = ['1941', '2901', '2911', 'ISR4331', '1841', '2811', 'Router-PT', '2960-24TT', '2950-24', '2950T-24', '3560-24PS', 'Hub-PT', 'PC-PT', 'Laptop-PT', 'Server-PT', 'Switch-PT'];
const NEED = { 'PC-PT': 'PT-HOST-NM-1CFE', 'Server-PT': 'PT-HOST-NM-1CFE', 'Laptop-PT': 'PT-LAPTOP-NM-1CFE' };
const MODS = /^(HWIC-2T|WIC-2T|NIM-2T|PT-ROUTER-NM-1S|PT-ROUTER-NM-1CFE)$/;
const best = {}, mods = {};
let skel = null;
// routers: fewest ports first (no add-on modules); everything else: newest major, then smallest
const better = (a, b) => !b || (a.r && a.np !== b.np ? a.np < b.np : a.maj > b.maj || (a.maj === b.maj && a.blk.length < b.blk.length));
for (const f of walk(process.argv[2]).filter(f => /\.pkt$/.test(f))) {
  let xml; try { xml = zlib.inflateSync(ptUnwrap(new Uint8Array(fs.readFileSync(f))).subarray(4)).toString(); } catch (e) { continue; }
  const v = xml.match(/<VERSION>([^<]+)/)[1], maj = parseInt(v), t = xmlTree(xml), pt = ch(t, 'PACKETTRACER5'), net = ch(pt, 'NETWORK');
  const nodes = {}; (function idx(e) { for (const c of e.c) { if (c.n === 'NODE') { const u = ch(c, 'UUID_STR'); if (u) nodes[xml.slice(u.is, u.ie)] = c; } idx(c); } })(ch(pt, 'PHYSICALWORKSPACE') || { c: [] });
  const devs = chs(ch(net, 'DEVICES'), 'DEVICE');
  // skeleton: smallest PT 9 file that has a Power Distribution Device in the rack
  if (maj >= 9 && devs.some(d => /Power Distribution Device/.test(ch(ch(d, 'ENGINE'), 'TYPE').a + xml.slice(ch(ch(d, 'ENGINE'), 'TYPE').is, ch(ch(d, 'ENGINE'), 'TYPE').ie))) && /<NAME translate="true">Table<\/NAME>/.test(xml) && (!skel || xml.length < skel.xml.length)) skel = { xml, f };
  for (const d of devs) {
    const eng = ch(d, 'ENGINE'), ty = ch(eng, 'TYPE'), model = (ty.a.match(/model="([^"]*)"/) || [])[1];
    (function mf(e) { for (const c of e.c) { if (c.n === 'MODULE') { const mm = ch(c, 'MODEL'), k = mm && xml.slice(mm.is, mm.ie); if (k && MODS.test(k) && (!mods[k] || maj > mods[k].maj)) mods[k] = { maj, x: xml.slice(c.s, c.e) }; } mf(c); } })(eng);
    if (!WANT.includes(model) || !/customModel=""/.test(ty.a)) continue;
    const blk = xml.slice(d.s, d.e);
    if (NEED[model] && !blk.includes('<MODEL>' + NEED[model] + '</MODEL>')) continue;
    const np = (blk.match(/<PORT>/g) || []).length;
    const phys = ch(ch(d, 'WORKSPACE'), 'PHYSICAL'), node = phys && nodes[xml.slice(phys.is, phys.ie).split(',').pop()];
    const o = { r: /^Router/.test(xml.slice(ty.is, ty.ie)), maj, np, blk, node: node ? xml.slice(node.s, node.e) : null, v, f: path.basename(f) };
    if (better(o, best[model])) best[model] = o;
  }
}
// strip per-instance parts the exporter regenerates
const strip = s => s.replace(/<RUNNINGCONFIG>[\s\S]*?<\/RUNNINGCONFIG>/, '<RUNNINGCONFIG/>').replace(/<STARTUPCONFIG>[\s\S]*?<\/STARTUPCONFIG>/, '<STARTUPCONFIG/>').replace(/\n\s*/g, '\n');
const out = { dev: {}, node: {}, mod: {}, src: {} };
for (const [k, o] of Object.entries(best)) { out.dev[k] = strip(o.blk); if (o.node) out.node[k] = o.node.replace(/\n\s*/g, '\n'); out.src[k] = o.v + ' ' + o.f + ' ports=' + o.np; }
for (const [k, o] of Object.entries(mods)) out.mod[k] = o.x.replace(/\n\s*/g, '\n');
{ // skeleton: keep PDD device + node, drop others and links, mark insertion points
  const x = skel.xml, t = xmlTree(x), pt = ch(t, 'PACKETTRACER5'), net = ch(pt, 'NETWORK'), cut = [];
  const devs = chs(ch(net, 'DEVICES'), 'DEVICE'), pdd = devs.find(d => /Power Distribution/.test(x.slice(d.s, d.e).slice(0, 300)));
  const pddUuid = x.slice(ch(ch(pdd, 'WORKSPACE'), 'PHYSICAL').is, ch(ch(pdd, 'WORKSPACE'), 'PHYSICAL').ie).split(',').pop();
  devs.filter(d => d !== pdd).forEach(d => cut.push([d.s, d.e, '']));
  const ls = ch(net, 'LINKS'); cut.push([ls.is, ls.ie, '<!--LINKS-->']);
  cut.push([ch(net, 'DEVICES').is, ch(net, 'DEVICES').is, '<!--DEVICES-->']);
  const find = (e, name) => { for (const c of e.c) { if (c.n === 'NODE' && x.slice(ch(c, 'NAME').is, ch(c, 'NAME').ie) === name) return c; const r = find(c, name); if (r) return r; } };
  const pw = ch(pt, 'PHYSICALWORKSPACE');
  for (const [nm, mark] of [['Rack', '<!--RACK-->'], ['Table', '<!--TABLE-->']]) {
    const n = find(pw, nm), kids = ch(n, 'CHILDREN');
    for (const c of chs(kids, 'NODE')) if (x.slice(ch(c, 'UUID_STR').is, ch(c, 'UUID_STR').ie) !== pddUuid) cut.push([c.s, c.e, '']);
    if (!n || !kids) throw new Error('skeleton lacks ' + nm);
    cut.push(kids.is === kids.ie && x[kids.e - 2] === '/' ? [kids.s, kids.e, '<CHILDREN>' + mark + '</CHILDREN>'] : [kids.is, kids.is, mark]);
  }
  cut.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let s = x; for (const [a, b, r] of cut) s = s.slice(0, a) + r + s.slice(b);
  // drop the sample author's traces (recent files, CLI log, drawings)
  s = s.replace(/<RECENT_FILES>[\s\S]*?<\/RECENT_FILES>/, '<RECENT_FILES/>').replace(/<COMMAND_LOGS>[\s\S]*?<\/COMMAND_LOGS>/, '<COMMAND_LOGS/>').replace(/<ELLIPSES>[\s\S]*?<\/ELLIPSES>/, '<ELLIPSES/>').replace(/C:\/Users\/[^<]*?\/Debug-x64\//g, '');
  out.skel = s.replace(/\n\s*/g, '\n'); out.src.skel = path.basename(skel.f);
}
const json = JSON.stringify(out);
fs.writeFileSync(process.argv[3], zlib.deflateRawSync(json, { level: 9 }).toString('base64'));
console.log(JSON.stringify(out.src, null, 1), '\njson', json.length, 'b64', fs.statSync(process.argv[3]).size, 'mods', Object.keys(out.mod), 'nodes', Object.keys(out.node).length);
