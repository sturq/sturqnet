// node tools/gaps.js <dir with .pkt/.pka> — count config lines sturqnet keeps verbatim (not simulated) and import warnings across real PT files
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib');
const SRC = path.join(__dirname, '../src'), ctx = vm.createContext({ console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, atob, btoa, setTimeout() {}, clearTimeout() {}, performance });
for (const f of ['util', 'model', 'ios', 'cmds', 'show', 'net', 'host', 'pt']) vm.runInContext(fs.readFileSync(`${SRC}/${f}.js`, 'utf8'), ctx, { filename: f + '.js' });
ctx.TPLJSON = zlib.inflateRawSync(Buffer.from(fs.readFileSync(path.join(__dirname, 'tpl.b64'), 'utf8'), 'base64')).toString();
vm.runInContext('TPL = JSON.parse(TPLJSON); NET.dirty = false', ctx);
const files = [], ex = {}, wn = {}, inc = (o, k, f) => { (o[k] = o[k] || new Set()).add(f); };
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : /\.pk[ta]$/i.test(f) && files.push(p); } })(process.argv[2]);
const key = l => String(l.lines ? l.lines[0] : l).trim().replace(/\b\d[\d./:a-f]*\b/gi, 'N').split(/\s+/).slice(0, 4).join(' ');
(async () => {
  for (const f of files) {
    try {
      ctx.B = new Uint8Array(fs.readFileSync(f)); ctx.X = await vm.runInContext('pktToXml(B)', ctx);
      for (const w of vm.runInContext('ptImport(X)', ctx)) inc(wn, String(w).replace(/\d+/g, 'N').slice(0, 90), f);
      const seen = new WeakSet(), rec = o => { if (!o || typeof o !== 'object' || seen.has(o)) return; seen.add(o);
        for (const [k, v] of Object.entries(o)) if (k === 'extra' && Array.isArray(v)) v.forEach(l => inc(ex, key(l), f)); else rec(v); };
      vm.runInContext('W.devs', ctx).forEach(d => rec(d));
    } catch (e) { inc(wn, 'THREW ' + String(e).slice(0, 60), f); }
  }
  const top = o => Object.entries(o).map(([k, s]) => [s.size, k]).sort((a, b) => b[0] - a[0]).map(([n, k]) => n + '\t' + k);
  console.log(['files ' + files.length, '--- unsimulated config lines (files)', ...top(ex), '--- warnings (files)', ...top(wn)].join('\n'));
})();
