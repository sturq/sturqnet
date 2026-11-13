// node tools/survey.js <dir with .pkt/.pka> — import every real PT file, export, re-import; report what does not survive
const fs = require('fs'), path = require('path'), vm = require('vm'), zlib = require('zlib');
const SRC = path.join(__dirname, '../src'), ctx = vm.createContext({ console, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Blob, Response, atob, btoa, setTimeout() {}, clearTimeout() {}, performance });
for (const f of ['util', 'model', 'ios', 'cmds', 'show', 'net', 'host', 'pt']) vm.runInContext(fs.readFileSync(`${SRC}/${f}.js`, 'utf8'), ctx, { filename: f + '.js' });
ctx.TPLJSON = zlib.inflateRawSync(Buffer.from(fs.readFileSync(path.join(__dirname, 'tpl.b64'), 'utf8'), 'base64')).toString();
vm.runInContext('TPL = JSON.parse(TPLJSON); NET.dirty = false', ctx);
const run = s => vm.runInContext(s, ctx);
run(`var SNAP = () => ({ devs: W.devs.map(d => [d.name, d.model, isIos(d) ? runConfig(d) : '', JSON.stringify(d.host ? { ...d.host, ip: d.host.dhcp ? '' : d.host.ip, mask: d.host.dhcp ? '' : d.host.mask, dhcpSrv: 0 } : ''), JSON.stringify(d.svc || '')].join('|')),
  links: W.links.map(l => [...[l.a, l.b].map(e => devById(e.dev).name + ':' + e.port)].sort().join(' ') + ' ' + l.cable).sort() })`);
const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : /\.pk[ta]$/i.test(f) && files.push(p); } })(process.argv[2]);
(async () => {
  const st = { files: 0, ok: 0, threw: [], count: [], trip: [], crypto: 0, cfgSame: 0, cfgAll: 0, warn: 0, bang: 0, order: 0 }, log = [], miss = {}, add = {};
  for (const f of files.sort()) {
    st.files++; const name = path.relative(process.argv[2], f);
    try {
      ctx.B = new Uint8Array(fs.readFileSync(f)); const x = await run('pktToXml(B)'); ctx.X = x;
      const warn = run('ptImport(X)'); st.warn += warn.length; if (warn.length) log.push(name + ' warn: ' + warn.join(' / '));
      // source counts and running configs
      const src = run(`(() => { const t = xmlTree(X), top = t.c.find(c => c.n !== '#') || t.c[0], pt = xc(top, 'NETWORK') ? top : xc(top, 'PACKETTRACER5'), net = xc(pt, 'NETWORK');
        const devs = xcs(xc(net, 'DEVICES'), 'DEVICE').filter(d => !/Power Distribution/.test(xt(X, xc(xc(d, 'ENGINE'), 'TYPE'))));
        return { devs: devs.length, links: xcs(xc(net, 'LINKS'), 'LINK').length, cfg: Object.fromEntries(devs.map(d => [xt(X, xc(xc(d, 'ENGINE'), 'NAME')), xcs(xc(xc(d, 'ENGINE'), 'RUNNINGCONFIG'), 'LINE').map(l => xt(X, l)).join('\\n')])) }; })()`);
      const got = run('({ devs: W.devs.length, links: W.links.length, cfg: Object.fromEntries(W.devs.filter(isIos).map(d => [d.name, runConfig(d).replace(/\\n+$/, "")])) })');
      if (src.devs !== got.devs || src.links !== got.links) st.count.push(`${name}: devices ${src.devs}->${got.devs}, links ${src.links}->${got.links}`);
      for (const [n, c] of Object.entries(got.cfg)) { st.cfgAll++; if (c === src.cfg[n]) { st.cfgSame++; continue; }
        const A = (src.cfg[n] || '').split('\n'), B = c.split('\n'), key = l => l.replace(/\d+/g, 'N').slice(0, 70);
        if (A.filter(l => l !== '!').join() === B.filter(l => l !== '!').join()) { st.bang++; continue; } // only "!" separators differ
        for (const l of A.filter(l => !B.includes(l))) miss[key(l)] = (miss[key(l)] || 0) + 1;
        for (const l of B.filter(l => !A.includes(l))) add[key(l)] = (add[key(l)] || 0) + 1;
        if (A.length === B.length && A.every(l => B.includes(l))) st.order++; }
      const a = run('SNAP()'); const x2 = run('ptXml()'); ctx.X = x2; run('ptImport(X)'); const b = run('SNAP()');
      const bad = a.devs.map((d, i) => d === b.devs[i] ? null : (d.split('|')[0] + ': ' + firstDiff(d, b.devs[i] || ''))).filter(Boolean);
      if (a.links.join() !== b.links.join()) bad.push('links ' + a.links.filter(l => !b.links.includes(l)).join(', ') + ' => ' + b.links.filter(l => !a.links.includes(l)).join(', '));
      if (bad.length) st.trip.push(name + ': ' + bad.slice(0, 3).join(' ; '));
      if (st.files % 10 === 1) { if (await run('ptExport().then(pktToXml)') === undefined) throw 0; st.crypto++; } // .pkt encryption round trip on a sample
      if (!bad.length) st.ok++;
    } catch (e) { st.threw.push(name + ': ' + String(e && e.stack || e).split('\n').slice(0, 2).join(' | ')); }
  }
  const out = [`files ${st.files}, full round trip ok ${st.ok}, threw ${st.threw.length}, count mismatch ${st.count.length}, round-trip diffs ${st.trip.length}, warnings ${st.warn}, encrypted re-read ${st.crypto}`,
    `IOS running-config identical after import: ${st.cfgSame}/${st.cfgAll}, only ! differ ${st.bang}, only order ${st.order}`, '--- threw', ...st.threw, '--- count', ...st.count, '--- trip', ...st.trip, '--- warnings', ...log, '--- cfg lines lost', ...top(miss), '--- cfg lines added', ...top(add)];
  fs.writeFileSync('survey.log', out.join('\n') + '\n'); console.log(out.slice(0, 2).join('\n'));
})();
function top(o) { return Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 60).map(([k, v]) => v + '  ' + k); }
function firstDiff(a, b) { let i = 0; while (i < a.length && a[i] === b[i]) i++; return JSON.stringify(a.slice(Math.max(0, i - 40), i + 60)) + ' vs ' + JSON.stringify(b.slice(Math.max(0, i - 40), i + 60)); }
