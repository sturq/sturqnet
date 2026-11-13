// node tools/shots.js — README screenshots (demo topology only) into docs/, desktop icons into desktop/
const puppeteer = require('puppeteer-core'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), DOCS = path.join(ROOT, 'docs'), PAGE = 'file://' + path.join(ROOT, 'index.html');
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(DOCS, { recursive: true });

// PNG-in-ICO and PNG-in-ICNS containers, enough for Windows/macOS app icons
const ico = png => { const h = Buffer.alloc(22); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12); h.writeUInt32LE(png.length, 14); h.writeUInt32LE(22, 18); return Buffer.concat([h, png]); };
const icns = es => { const b = es.map(([t, p]) => { const h = Buffer.alloc(8); h.write(t); h.writeUInt32BE(p.length + 8, 4); return Buffer.concat([h, p]); }), h = Buffer.alloc(8); h.write('icns'); h.writeUInt32BE(8 + b.reduce((s, x) => s + x.length, 0), 4); return Buffer.concat([h, ...b]); };

(async () => {
  const exe = ['/usr/bin/chromium-browser', '/usr/bin/chromium'].find(f => fs.existsSync(f));
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-gpu', '--allow-file-access-from-files'] });
  const page = await browser.newPage(), E = (f, ...a) => page.evaluate(f, ...a);
  page.on('pageerror', e => { console.error(e); process.exitCode = 1; });

  // ---- icons
  const svg = fs.readFileSync(path.join(ROOT, 'desktop/icon.svg'), 'utf8'), png = {};
  for (const s of [256, 512, 1024]) {
    await page.setViewport({ width: s, height: s }); await page.setContent(`<style>*{margin:0}svg{display:block;width:${s}px;height:${s}px}</style>${svg}`);
    png[s] = await page.screenshot({ omitBackground: true });
  }
  fs.writeFileSync(path.join(ROOT, 'desktop/icon.png'), png[512]);
  fs.writeFileSync(path.join(ROOT, 'desktop/icon.ico'), ico(png[256]));
  fs.writeFileSync(path.join(ROOT, 'desktop/icon.icns'), icns([['ic08', png[256]], ['ic09', png[512]], ['ic10', png[1024]]]));

  // ---- demo network: two OSPF routers, two LANs with DHCP, one server
  const demo = async (p, vp) => {
    await p.setViewport(vp); await p.goto(PAGE); await sleep(600);
    await p.evaluate(() => {
      const dev = (m, n, x, y) => { const d = newDevice(m, x, y); d.name = n; if (d.cfg) d.cfg.hostname = n; return d; };
      const C = (d, t) => { const s = new Session(d, () => {}, 'ui'); s.mode = 'exec'; s.input('configure terminal'); t.trim().split('\n').forEach(l => s.input(l.trim())); s.input('end'); s.input('write memory'); };
      const L = (a, pa, b, pb) => { const r = addLink(a, pa, b, pb); if (typeof r === 'string') throw new Error(r); };
      const r1 = dev('2911', 'R1', 460, 280), r2 = dev('2911', 'R2', 720, 280), s1 = dev('2960-24TT', 'S1', 280, 280), s2 = dev('2960-24TT', 'S2', 900, 280);
      const p0 = dev('PC-PT', 'PC0', 100, 170), p1 = dev('PC-PT', 'PC1', 100, 390), p2 = dev('PC-PT', 'PC2', 1080, 170), sv = dev('Server-PT', 'Web', 1080, 390);
      L(r1, 'GigabitEthernet0/0', r2, 'GigabitEthernet0/0'); L(r1, 'GigabitEthernet0/1', s1, 'GigabitEthernet0/1'); L(r2, 'GigabitEthernet0/1', s2, 'GigabitEthernet0/1');
      L(s1, 'FastEthernet0/1', p0, 'FastEthernet0'); L(s1, 'FastEthernet0/2', p1, 'FastEthernet0'); L(s2, 'FastEthernet0/1', p2, 'FastEthernet0'); L(s2, 'FastEthernet0/2', sv, 'FastEthernet0');
      const rc = (n, wan) => `interface g0/0\nip address 10.0.12.${wan} 255.255.255.252\nno shutdown\ninterface g0/1\nip address 192.168.${n}.1 255.255.255.0\nno shutdown\nexit
        ip dhcp excluded-address 192.168.${n}.1 192.168.${n}.20\nip dhcp pool LAN${n}\nnetwork 192.168.${n}.0 255.255.255.0\ndefault-router 192.168.${n}.1\ndns-server 192.168.20.10\nexit
        router ospf 1\nnetwork 10.0.12.0 0.0.0.3 area 0\nnetwork 192.168.${n}.0 0.0.0.255 area 0`;
      C(r1, rc(10, 1)); C(r2, rc(20, 2));
      for (const p of [p0, p1, p2]) p.host.dhcp = true;
      Object.assign(sv.host, { ip: '192.168.20.10', mask: '255.255.255.0', gw: '192.168.20.1' });
      netChanged(); fresh(); pingRun(p0, '192.168.20.10', 4); render(); fit(); // warm ARP caches
    });
    await sleep(300);
  };
  const clickText = (sel, t) => E((s, t) => { const b = [...document.querySelectorAll(s)].find(b => b.textContent.trim() === t); if (!b) throw new Error('no ' + s + ' ' + t); b.click(); }, sel, t).then(() => sleep(120));
  const cmd = async (line, wait = 150) => { await page.focus('.term .cmd'); await page.keyboard.type(line); await page.keyboard.press('Enter'); await sleep(wait); };
  const open = n => E(n => openDev(W.devs.find(d => d.name === n)), n).then(() => sleep(200));
  const shot = n => page.screenshot({ path: path.join(DOCS, n + '.png') });

  await demo(page, { width: 1280, height: 800 }); await shot('topology');
  await open('R1'); await clickText('#tabs button', 'CLI'); await cmd(''); await cmd('enable'); await cmd('show ip ospf neighbor'); await cmd('show ip route'); await cmd('show ip dhcp binding');
  await shot('cli'); await E(() => dlg.close());
  await open('PC0'); await clickText('.app', 'Command Prompt'); await cmd('ipconfig'); await cmd('ping 192.168.20.10', 600); await shot('pc'); await E(() => dlg.close()); await sleep(80);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await sleep(150); await shot('dark');
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await demo(page, { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await open('R1'); await clickText('#tabs button', 'CLI');
  await cmd(''); await cmd('enable'); await cmd('show ip interface brief'); await shot('phone');
  await browser.close(); console.log('shots done');
})().catch(e => { console.error(e); process.exit(1); });
