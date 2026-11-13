// node tools/uitest.js <saves dir> — drive index.html in headless Chromium like a user; screenshots go to uitest-out/
const puppeteer = require('puppeteer-core'), fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, '../uitest-out'), PAGE = 'file://' + path.join(__dirname, '../index.html'), SAVES = process.argv[2];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0; const ok = (c, m, extra = '') => { console.log((c ? 'ok   ' : 'FAIL ') + m + (c ? '' : ' ' + extra)); if (!c) fails++; };
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT);

(async () => {
  const exe = ['/usr/bin/chromium-browser', '/usr/bin/chromium'].find(f => fs.existsSync(f));
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--disable-gpu', '--allow-file-access-from-files'] });
  const errs = [], page = await browser.newPage();
  const watch = p => { p.on('pageerror', e => errs.push(String(e))); p.on('console', m => m.type() === 'error' && errs.push(m.text())); p.on('dialog', d => d.accept()); };
  watch(page); await page.setViewport({ width: 1280, height: 800 });
  const cdp = await browser.target().createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT });
  const E = (f, ...a) => page.evaluate(f, ...a);
  const scr = (n, dx = 0, dy = 0) => E((n, dx, dy) => { const d = W.devs.find(d => d.name === n), r = svg.getBoundingClientRect(); return [r.left + view.x + (d.x + dx) * view.k, r.top + view.y + (d.y + dy) * view.k]; }, n, dx, dy);
  const tapDev = async n => { await page.mouse.click(...await scr(n)); await sleep(120); };
  const clickText = (sel, t) => E((s, t) => { const b = [...document.querySelectorAll(s)].find(b => b.textContent.trim() === t); if (!b) throw new Error('no ' + s + ' ' + t); b.click(); }, sel, t).then(() => sleep(120));
  const item = async (cat, title) => { await clickText('#cats button', cat); await E(t => document.querySelector(`#items .item[title="${t}"]`).click(), title); await sleep(60); };
  const place = async (cat, m, x, y) => { await item(cat, m); const [px, py] = await E((x, y) => { const r = svg.getBoundingClientRect(); return [r.left + view.x + x * view.k, r.top + view.y + y * view.k]; }, x, y); await page.mouse.click(px, py); await sleep(80); };
  const pick = t => clickText('#picker button', t);
  const term = () => E(() => document.querySelector('.term pre').textContent);
  const prompt = () => E(() => document.querySelector('.term .line span').textContent);
  const cmd = async (line, wait = 120) => { await page.focus('.term .cmd'); await page.keyboard.type(line); await page.keyboard.press('Enter'); await sleep(wait); };
  const setField = (label, v) => E((l, v) => { const f = [...document.querySelectorAll('#dbody label.fld')].find(f => f.firstChild.textContent === l); f.inp.value = v; f.inp.dispatchEvent(new Event('change')); }, label, v).then(() => sleep(150));
  const close = () => E(() => dlg.close()).then(() => sleep(80));

  // ---- load
  await page.goto(PAGE); await sleep(500);
  ok(await page.title() === 'sturqnet', 'title is sturqnet');
  ok(await E(() => !document.querySelector('#empty').hidden && W.devs.length === 0), 'empty workspace hint');
  ok(await E(() => document.querySelectorAll('#cats button').length === 5), 'palette has 5 categories');

  // ---- place and cable
  await place('Routers', '2911', 200, 160); await place('Switches', '2960-24TT', 440, 160); await place('End Devices', 'PC-PT', 680, 160); await place('End Devices', 'Server-PT', 440, 360);
  ok((await E(() => W.devs.map(d => d.name).join())) === 'Router0,Switch0,PC0,Server0', 'placed 4 devices with PT names', await E(() => W.devs.map(d => d.name).join()));
  for (const [a, b] of [['Router0', 'Switch0'], ['Switch0', 'PC0'], ['Switch0', 'Server0']]) { await item('Connections', 'Automatic'); await tapDev(a); await tapDev(b); }
  await item('Connections', 'Copper Straight-Through'); await tapDev('Router0'); await pick('GigabitEthernet0/1'); await tapDev('Switch0'); await pick('GigabitEthernet0/1');
  await item('Connections', 'Console'); await tapDev('PC0'); await tapDev('Router0');
  const links = await E(() => W.links.map(l => `${devById(l.a.dev).name}:${l.a.port}-${devById(l.b.dev).name}:${l.b.port}:${l.cable}`));
  ok(links.length === 5 && links.includes('Router0:GigabitEthernet0/0-Switch0:FastEthernet0/1:straight') && links.includes('Router0:GigabitEthernet0/1-Switch0:GigabitEthernet0/1:straight') && links.some(l => /PC0:RS 232-Router0:Console:console/.test(l)), 'auto, picked-port and console cables', links.join(' | '));
  await sleep(200);
  ok(await E(() => document.querySelectorAll('.lt.down').length >= 2), 'router ports shut: red link lights');

  // ---- router CLI
  await tapDev('Router0');
  ok(await E(() => dlg.open && document.querySelector('#tabs [aria-selected=true]').textContent === 'CLI'), 'router opens on CLI tab');
  ok(/configuration dialog\? \[yes\/no\]/.test(await prompt()), 'setup dialog question', await prompt());
  await cmd('no'); await cmd('');
  ok(await prompt() === 'Router>', 'user exec prompt', await prompt());
  for (const c of ['enable', 'configure terminal', 'interface g0/0', 'ip address 192.168.1.1 255.255.255.0', 'no shutdown', 'exit', 'ip dhcp pool LAN', 'network 192.168.1.0 255.255.255.0', 'default-router 192.168.1.1', 'end']) await cmd(c);
  await sleep(300);
  const t1 = await term();
  ok(/%LINK-5-CHANGED: Interface GigabitEthernet0\/0, changed state to up/.test(t1) && /\nRouter#\n%SYS-5-CONFIG_I/.test(t1), 'link up and config log messages');
  ok(await prompt() === 'Router#', 'privileged prompt');
  await page.focus('.term .cmd'); await page.keyboard.type('show ?'); await sleep(150);
  ok(/running-config/.test(await term()) && await E(() => document.querySelector('.term .cmd').value) === 'show ', '? help keeps the line');
  await E(() => { document.querySelector('.term .cmd').value = ''; }); await page.keyboard.type('conf'); await page.keyboard.press('Tab'); await sleep(80);
  ok((await E(() => document.querySelector('.term .cmd').value)).startsWith('configure'), 'Tab completion');
  await E(() => { document.querySelector('.term .cmd').value = ''; }); await page.keyboard.press('ArrowUp');
  ok(await E(() => document.querySelector('.term .cmd').value) === 'end', 'history with arrow up');
  await E(() => { document.querySelector('.term .cmd').value = ''; });
  await cmd('show version'); const ver = await term();
  ok(/C2900 Software/.test(ver) && !/Cisco (IOS|Systems|Internetwork)/i.test(ver), 'show version without brand word', ver.split('\n').filter(l => /cisco/i.test(l)).join(' / '));
  await cmd('show ip interface brief'); ok(/GigabitEthernet0\/0\s+192\.168\.1\.1\s+YES manual up\s+up/.test(await term()), 'show ip interface brief');
  await cmd('conf t'); await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); await sleep(100);
  ok(await prompt() === 'Router#', 'Ctrl+Z leaves config mode', await prompt());
  await cmd('write memory'); ok(/\[OK\]/.test(await term()), 'write memory');
  await page.screenshot({ path: OUT + '/desktop-cli.png' });
  await sleep(100); ok(await E(() => document.querySelectorAll('.lt.down').length === 2), 'only the shut Gig0/1 link stays red', await E(() => [...document.querySelectorAll('.lt')].map(c => c.getAttribute('class')).join()));

  // ---- router Config tab
  await clickText('#tabs button', 'Config'); await setField('Hostname', 'R1');
  ok(/R1\(config\)#|hostname R1/.test(await E(() => document.querySelector('pre.eq').textContent)), 'Config tab writes equivalent IOS commands');
  await E(() => { const i = [...document.querySelectorAll('.ifrow')].find(r => r.firstChild.textContent === 'GigabitEthernet0/1').querySelectorAll('input'); i[1].value = '10.0.0.1'; i[1].dispatchEvent(new Event('change')); });
  await sleep(150);
  ok(await E(() => { const p = portOf(W.devs[0], 'GigabitEthernet0/1'); return p.ip === '10.0.0.1' && p.mask === '255.0.0.0'; }), 'Config tab IP with classful mask');
  await clickText('#tabs button', 'CLI'); ok(await prompt() === 'R1#', 'CLI follows hostname change', await prompt());
  await close();

  // ---- PC: DHCP, ping, browser
  await tapDev('PC0'); ok(await E(() => document.querySelector('#tabs [aria-selected=true]').textContent === 'Desktop'), 'PC opens on Desktop');
  await clickText('.app', 'IP Configuration'); await E(() => document.querySelectorAll('#dbody input[type=radio]')[0].click()); await sleep(200);
  ok(/DHCP request successful/.test(await E(() => document.querySelector('#dbody').textContent)) && /^192\.168\.1\./.test(await E(() => W.devs[2].host.ip)), 'PC gets DHCP lease', await E(() => W.devs[2].host.ip));
  await clickText('.apphead button', '← Desktop'); await clickText('.app', 'Command Prompt');
  await cmd('ping 192.168.1.1', 300); ok(/Reply from 192\.168\.1\.1/.test(await term()), 'PC ping to router', (await term()).slice(-300));
  await cmd('ipconfig'); ok(/192\.168\.1\.1\b/.test(await term()), 'ipconfig shows gateway');
  await page.screenshot({ path: OUT + '/desktop-pc.png' });
  await close();

  // ---- server: static IP, DNS
  await tapDev('Server0'); await clickText('#tabs button', 'Config');
  await E(() => document.querySelectorAll('#dbody input[type=radio]')[1].click()); await sleep(80);
  await setField('IPv4 Address', '192.168.1.200'); await setField('Default Gateway', '192.168.1.1');
  ok(await E(() => W.devs[3].host.mask === '255.255.255.0'), 'static IP fills the class mask');
  await clickText('#tabs button', 'Services'); await clickText('#dbody .row button', 'DNS');
  await E(() => { const r = document.querySelector('#dbody .row:nth-of-type(1)') && [...document.querySelectorAll('#dbody input:not([type=checkbox])')]; r[0].value = 'www.test'; r[1].value = '192.168.1.200'; document.querySelector('#dbody input[type=checkbox]').click(); });
  await clickText('#dbody button', 'Add');
  ok(await E(() => W.devs[3].svc.dns.on && W.devs[3].svc.dns.recs.some(r => r.name === 'www.test')), 'DNS record added');
  await close();
  await tapDev('PC0'); await clickText('.app', 'IP Configuration'); await E(() => document.querySelectorAll('#dbody input[type=radio]')[1].click()); await sleep(80);
  await setField('DNS Server', '192.168.1.200');
  await clickText('.apphead button', '← Desktop'); await clickText('.app', 'Web Browser');
  await E(() => { const u = document.querySelector('.browser input'); u.value = 'http://www.test'; document.querySelector('.browser form').requestSubmit(); }); await sleep(200);
  const doc = await E(() => document.querySelector('.browser iframe').srcdoc);
  ok(/sturqnet/.test(doc) && /Content-Security-Policy/.test(doc), 'browser loads server page by DNS name in a locked iframe', doc.slice(0, 200));
  await close();

  // ---- PDU
  await E(() => document.querySelector('[data-tool=pdu]').click()); await tapDev('PC0'); await tapDev('Server0'); await sleep(100);
  ok(await E(() => document.querySelector('#events td.ok')?.textContent === 'Successful'), 'simple PDU succeeds');

  // ---- physical: power and modules
  await tapDev('Router0'); await clickText('#tabs button', 'Physical');
  await clickText('#dbody button', 'Power: on'); ok(await E(() => W.devs[0].power === false && document.querySelector('[data-id] ').classList.contains('off')), 'router powered off');
  await page.select('#dbody select', 'HWIC-2T'); await sleep(150);
  ok(await E(() => W.devs[0].ports.some(p => p.name === 'Serial0/0/0')), 'HWIC-2T adds Serial0/0/0');
  await clickText('#dbody button', 'Power: off'); await clickText('#tabs button', 'CLI'); await sleep(100);
  ok(/Press RETURN/.test(await term()), 'router reboots on power on');
  await cmd(''); ok(await prompt() === 'Router>', 'boots from startup-config (saved before the rename)', await prompt());
  await close();

  // ---- save, new, open the saved file
  await sleep(1700);
  await E(() => { window.showSaveFilePicker = undefined; }); await E(() => document.querySelector('#bSave').click());
  let f = ''; for (let i = 0; i < 50 && !(f = fs.readdirSync(OUT).find(x => x.endsWith('.pkt'))); i++) await sleep(100);
  ok(f && fs.statSync(path.join(OUT, f)).size > 2000, 'Save downloads a .pkt', f);
  await E(() => document.querySelector('#bNew').click()); await sleep(100); ok(await E(() => W.devs.length === 0), 'New clears the workspace');
  await (await page.$('#file')).uploadFile(path.join(OUT, f)); await sleep(800);
  ok(await E(() => W.devs.length === 4 && W.links.length === 5 && W.devs[0].ports.some(p => p.name === 'Serial0/0/0')), 'reopened .pkt has 4 devices, 5 links, module', await E(() => W.devs.length + '/' + W.links.length));
  await page.screenshot({ path: OUT + '/desktop-reopened.png' });

  // ---- .pka: opens with its activity, typed commands go into the log, Save writes a .pka that keeps both
  const rA = await E(() => W.devs[0].name), pka = await E(async () => { const x = ptXml().trim(); return b64enc(await xmlToPkt(`<PACKETTRACER5_ACTIVITY>\n<VERSION>9.0.0.0000</VERSION>\n${x}\n${x}\n${x}\n<COMPARISONS>keep</COMPARISONS>\n</PACKETTRACER5_ACTIVITY>`)); });
  const TP = OUT + '/in/task.pka'; fs.mkdirSync(OUT + '/in', { recursive: true }); fs.writeFileSync(TP, Buffer.from(pka, 'base64')); await (await page.$('#file')).uploadFile(TP); await sleep(1500);
  await tapDev(rA); await clickText('#tabs button', 'CLI'); await cmd(''); await cmd('enable'); await cmd('show clock'); await close(); await sleep(1700);
  ok(await E(() => !!W.src && W.log.slice(-2).map(e => e[3]).join() === 'enable,show clock'), '.pka open + command log', await E(() => JSON.stringify(W.log.slice(-2))));
  // ponytail: Save's bytes, not its download: headless Chrome blocks a second download on one page
  const fa = OUT + '/in/saved.pka'; fs.writeFileSync(fa, Buffer.from(await E(async () => b64enc(await ptExport())), 'base64')); ok(await E(() => fileName) === 'task.pka', 'Save names it .pka');
  await page.reload(); await sleep(800); ok(await E(() => !!W.src && W.log.length >= 2), 'activity and log survive a reload');
  { await (await page.$('#file')).uploadFile(fa); await sleep(1500); ok(await E(() => /<COMPARISONS>keep</.test(W.src) && W.log.slice(-1)[0][3] === 'show clock'), 'saved .pka keeps the activity and log'); }
  await (await page.$('#file')).uploadFile(path.join(OUT, f)); await sleep(800); // back to the .pkt the rest of the test expects

  // ---- delete tool
  await E(() => document.querySelector('[data-tool=delete]').click());
  const mid = await E(() => { const l = W.links.find(l => devById(l.b.dev).name === 'Server0' || devById(l.a.dev).name === 'Server0'), a = devById(l.a.dev), b = devById(l.b.dev), r = svg.getBoundingClientRect(); return [r.left + view.x + (a.x + b.x) / 2 * view.k, r.top + view.y + (a.y + b.y) / 2 * view.k]; });
  await page.mouse.click(...mid); await sleep(100); ok(await E(() => W.links.length === 4), 'delete a cable', await E(() => W.devs.length + '/' + W.links.length));
  await tapDev('Server0'); ok(await E(() => W.devs.length === 3 && W.links.length === 4), 'delete a device and its cable', await E(() => W.devs.length + '/' + W.links.length));

  // ---- autosave survives a reload
  await sleep(1800); await page.reload(); await sleep(800);
  ok(await E(() => W.devs.length === 3 && W.links.length === 4), 'autosave restored after reload', await E(() => W.devs.length + '/' + W.links.length));

  // ---- real PT files
  if (SAVES) {
    const all = []; (function walk(d) { for (const x of fs.readdirSync(d)) { const p = path.join(d, x); fs.statSync(p).isDirectory() ? walk(p) : /\.pk[at]$/i.test(x) && all.push(p); } })(SAVES);
    all.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    const pickF = [...all.slice(0, 3), ...all.filter(x => /\.pka$/i.test(x)).slice(0, 2), ...all.filter((_, i) => i % 50 === 7)];
    for (const p of pickF) {
      await (await page.$('#file')).uploadFile(p); await sleep(1500);
      const r = await E(() => ({ toast: document.querySelector('#toast').textContent, n: W.devs.length, drawn: document.querySelectorAll('#gdevs .dev').length }));
      ok(/^Opened/.test(r.toast) && r.n > 0 && r.drawn === r.n, 'open real ' + path.basename(p), r.toast);
    }
    await page.screenshot({ path: OUT + '/desktop-realfile.png' });
  }

  // ---- dark mode
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await sleep(100);
  ok(await E(() => getComputedStyle(document.body).backgroundColor) !== 'rgb(255, 255, 255)', 'dark mode background');
  await page.screenshot({ path: OUT + '/desktop-dark.png' });

  // ---- phone
  const ph = await browser.newPage(); watch(ph);
  await ph.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }); await ph.goto(PAGE); await sleep(800);
  const P = (f, ...a) => ph.evaluate(f, ...a);
  ok(await P(() => document.documentElement.scrollWidth <= innerWidth), 'phone: no horizontal scroll');
  const v0 = await P(() => view.x), r0 = await P(() => { const r = svg.getBoundingClientRect(); return [r.left + 20, r.top + 20]; });
  await ph.touchscreen.touchStart(...r0); await ph.touchscreen.touchMove(r0[0] + 60, r0[1] + 40); await ph.touchscreen.touchMove(r0[0] + 100, r0[1] + 40); await ph.touchscreen.touchEnd(); await sleep(100);
  ok(Math.abs(await P(() => view.x) - v0 - 100) < 2, 'phone: drag pans the workspace', await P(() => view.x) - v0);
  await P(() => fit()); await sleep(50);
  const pc = await P(() => { const d = W.devs.find(d => d.kind === 'router') || W.devs[0], r = svg.getBoundingClientRect(); return [r.left + view.x + d.x * view.k, r.top + view.y + d.y * view.k]; });
  await ph.touchscreen.tap(...pc); await sleep(200);
  ok(await P(() => dlg.open && Math.round(dlg.getBoundingClientRect().width) === innerWidth), 'phone: tap opens a full-screen device window', await P(() => dlg.open + ' ' + dlg.getBoundingClientRect().width + ' ' + innerWidth + ' ' + W.devs.length));
  await ph.screenshot({ path: OUT + '/phone-dialog.png' }); await P(() => dlg.close()); await sleep(80);
  await ph.screenshot({ path: OUT + '/phone.png' });

  ok(!errs.length, 'no page errors', errs.slice(0, 5).join(' | '));
  await browser.close();
  console.log(fails ? `${fails} FAILED` : 'all passed'); process.exit(fails ? 1 : 0);
})().catch(e => { console.log('CRASH', e.stack); process.exit(2); });
