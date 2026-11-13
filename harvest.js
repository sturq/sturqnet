// run on PB in a node container: decode PT sample saves, keep the shortest running-config per model
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { ptUnwrap } = require('./ptfile.test.js');
const out = {}, walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
for (const f of walk(process.argv[2]).filter(f => f.endsWith('.pkt'))) {
  let xml; try { xml = zlib.inflateSync(ptUnwrap(new Uint8Array(fs.readFileSync(f))).subarray(4)).toString(); } catch (e) { console.error('fail', f, e.message); continue; }
  const net = xml.split('</NETWORK>')[0];
  for (const d of net.split('<DEVICE>').slice(1)) {
    const m = d.match(/<TYPE customModel="[^"]*" model="([^"]+)"[^>]*>([^<]+)</); if (!m) continue;
    const rc = d.split('<RUNNINGCONFIG>')[1]?.split('</RUNNINGCONFIG>')[0];
    const lines = rc ? [...rc.matchAll(/<LINE>([^<]*)<\/LINE>/g)].map(x => x[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')) : [];
    const sc = d.split('<STARTUPCONFIG>')[1]?.split('</STARTUPCONFIG>')[0];
    const k = m[1], o = out[k] ??= { type: m[2], n: 0, cfg: null, file: '' };
    o.n++;
    // prefer configs with no ip addresses configured (closest to factory)
    const score = lines.filter(l => / ip address \d/.test(l)).length * 1000 + lines.length;
    if (lines.length && (!o.cfg || score < o.score)) Object.assign(o, { cfg: lines, score, file: path.basename(f) });
  }
}
fs.writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
console.log(Object.entries(out).map(([k, v]) => `${k}:${v.type}:${v.n}`).join('  '));
