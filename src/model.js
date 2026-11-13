// ---- model.js: device catalog, devices from PT templates, ports, links, cable rules
let TPL = null; // {dev, node, mod, src, skel}, set by loadTemplates
const MODELS = {
  '1941': { kind: 'router', cat: 'Routers', ios: '15.1', pid: 'CISCO1941/K9', sn: 'FTX1524', mods: ['HWIC-2T', 'WIC-2T'], img: 'c1900-universalk9-mz.SPA.151-1.M4.bin' },
  '2901': { kind: 'router', cat: 'Routers', ios: '15.1', pid: 'CISCO2901/K9', sn: 'FTX1524', mods: ['HWIC-2T', 'WIC-2T'], img: 'c2900-universalk9-mz.SPA.151-4.M4.bin' },
  '2911': { kind: 'router', cat: 'Routers', ios: '15.1', pid: 'CISCO2911/K9', sn: 'FTX1524', mods: ['HWIC-2T', 'WIC-2T'], img: 'c2900-universalk9-mz.SPA.151-4.M4.bin' },
  'ISR4331': { kind: 'router', cat: 'Routers', ios: '15.4', sn: 'FDO2213', mods: [], img: 'isr4300-universalk9.03.16.05.S.155-3.S5-ext.SPA.bin' },
  '1841': { kind: 'router', cat: 'Routers', ios: '12.4', sn: 'FTX0947', mods: ['WIC-2T', 'HWIC-2T'], img: 'c1841-advipservicesk9-mz.124-15.T1.bin' },
  '2811': { kind: 'router', cat: 'Routers', ios: '12.4', sn: 'FTX1015', mods: ['WIC-2T', 'HWIC-2T'], img: 'c2800nm-advipservicesk9-mz.124-15.T1.bin' },
  'Router-PT': { kind: 'router', cat: 'Routers', ios: '12.2', sn: 'PTR', mods: ['PT-ROUTER-NM-1CFE', 'PT-ROUTER-NM-1S'], img: 'pt1000-i-mz.122-28.bin' },
  '2960-24TT': { kind: 'switch', cat: 'Switches', ios: '15.0', sn: 'FOC1033', img: 'c2960-lanbasek9-mz.150-2.SE4.bin' },
  '2950-24': { kind: 'switch', cat: 'Switches', ios: '12.1', sn: 'FHK0610', img: 'c2950-i6q4l2-mz.121-22.EA4.bin' },
  '2950T-24': { kind: 'switch', cat: 'Switches', ios: '12.1', sn: 'FHK0610', img: 'c2950-i6q4l2-mz.121-22.EA4.bin' },
  '3560-24PS': { kind: 'mls', cat: 'Switches', ios: '12.2(37)SE1', sn: 'FDO1213', img: 'c3560-advipservicesk9-mz.122-37.SE1.bin' },
  'Switch-PT': { kind: 'switch', cat: 'Switches', ios: '12.1', sn: 'PTS', img: 'pt3000-i6q4l2-mz.121-22.EA4.bin' },
  'Hub-PT': { kind: 'hub', cat: 'Hubs' },
  'PC-PT': { kind: 'pc', cat: 'End Devices' },
  'Laptop-PT': { kind: 'laptop', cat: 'End Devices' },
  'Server-PT': { kind: 'server', cat: 'End Devices' },
};
const KIND_NAME = { router: 'Router', switch: 'Switch', mls: 'Multilayer Switch', hub: 'Hub', pc: 'PC', laptop: 'Laptop', server: 'Server' };
const isIos = d => ['router', 'switch', 'mls'].includes(d.kind);
const isHost = d => ['pc', 'laptop', 'server'].includes(d.kind);
const isL2 = d => d.kind === 'switch' || d.kind === 'mls';

// port naming exactly as PT derives it from the module tree
const PBASE = t => ({ CopperFastEthernet: 'FastEthernet', FiberFastEthernet: 'FastEthernet', CopperGigabitEthernet: 'GigabitEthernet', FiberGigabitEthernet: 'GigabitEthernet', CopperEthernet: 'Ethernet', CopperTenGigabitEthernet: 'TenGigabitEthernet', FiberTenGigabitEthernet: 'TenGigabitEthernet', SmartSerial: 'Serial' })[t] || t;
function xmlPorts(x, eng) {
  const kind = xt(x, xc(eng, 'TYPE')), out = [], hostCnt = {};
  (function rec(mod, pre) {
    xcs(mod, 'SLOT').forEach((sl, i) => xcs(sl, 'MODULE').forEach(m => rec(m, [...pre, i])));
    const cnt = {};
    xcs(mod, 'PORT').forEach((p, i) => {
      const t = xt(x, xc(p, 'TYPE')).replace(/^e/, ''), b = PBASE(t); let n;
      if (!t) return; // async lines (HWIC-8A) are lines, not interfaces
      if (/^(Hub|Repeater|Pc|Server|Laptop|Printer|Pda|TabletPC|SMARTPHONE|Sniffer|IpPhone|HomeVoip|TV|WirelessEndDevice)/.test(kind)) n = b + (hostCnt[b] = (hostCnt[b] ?? -1) + 1);
      else if (/Switch/.test(kind)) n = b + [...pre, (cnt[b] = (cnt[b] || 0) + 1)].join('/');
      else n = b + [...pre, i].join('/');
      out.push({ name: n, t, el: p });
    });
  })(xc(eng, 'MODULE'), []);
  return out;
}
const portMedia = t => /Serial/.test(t) ? 'serial' : /Fiber/.test(t) ? 'fiber' : /Ethernet/.test(t) ? 'copper' : 'other';
const portBw = n => /^TenGig/.test(n) ? 10000000 : /^Gig/.test(n) ? 1000000 : /^Fast/.test(n) ? 100000 : /^Ethernet/.test(n) ? 10000 : /^Serial/.test(n) ? 1544 : /^Loopback/.test(n) ? 8000000 : 100000;
const portDelay = n => /^Gig|^TenGig/.test(n) ? 10 : /^Fast/.test(n) ? 100 : /^Ethernet/.test(n) ? 1000 : /^Serial/.test(n) ? 20000 : /^Loopback/.test(n) ? 5000 : 100;
// PT-style MAC "0001.9733.E201"
const OUIS = ['0001', '0002', '0004', '0005', '0006', '0007', '000A', '000B', '000C', '000D', '0010', '0030', '0040', '0050', '0060', '0090', '00D0', '00E0'];
const usedMacs = new Set();
function newMac() { let m; do { m = OUIS[rnd(OUIS.length)] + '.' + hex(rnd(65536), 4) + '.' + hex(rnd(65536), 4); } while (usedMacs.has(m)); usedMacs.add(m); return m; }
const macHex = m => m.replace(/\./g, '').toLowerCase();
const eui64 = m => { const h = macHex(m), b0 = (parseInt(h.slice(0, 2), 16) ^ 2).toString(16); const g = [b0.padStart(2, '0') + h.slice(2, 4), h.slice(4, 6) + 'ff', 'fe' + h.slice(6, 8), h.slice(8, 12)].map(x => x.replace(/^0+(?=.)/, '').toUpperCase()); return 'FE80::' + g.join(':'); };

let devSeq = 1, linkSeq = 1;
const W = { devs: [], links: [], nameCnt: {}, log: [], src: null }; // log: COMMAND_LOGS entries; src: the opened .pka XML (kept so saving keeps the activity)
const devById = id => W.devs.find(d => d.id === id);
const portOf = (d, n) => d.ports.find(p => p.name === n);
function autoName(kind) {
  const base = kind === 'mls' ? 'Multilayer Switch' : KIND_NAME[kind] || 'Device';
  let i = W.nameCnt[base] || 0; while (W.devs.some(d => d.name === base + i)) i++;
  W.nameCnt[base] = i + 1; return base + i;
}
// build device state from an ENGINE xml (template or imported)
function devFromXml(xml, model, opts = {}) {
  const meta = MODELS[model] || { kind: 'other', cat: 'Other' };
  const x = xml, root = xmlTree(x), dev = xc(root, 'DEVICE') || root, eng = xc(dev, 'ENGINE') || dev;
  const d = { id: devSeq++, model, kind: meta.kind, xml, name: opts.name, x: opts.x ?? 100, y: opts.y ?? 100, power: true, modules: {} };
  d.ports = xmlPorts(x, eng).map(p => {
    let mac = opts.keepMac ? xt(x, xc(p.el, 'MACADDRESS')) : '';
    if (!mac || usedMacs.has(mac)) mac = newMac(); else usedMacs.add(mac);
    return { name: p.name, t: p.t, media: portMedia(p.t), mac, link: null };
  });
  d.mac = newMac(); // chassis / bridge MAC
  if (!d.name) d.name = autoName(d.kind);
  initState(d);
  return d;
}
function newDevice(model, x, y) {
  const d = devFromXml(TPL.dev[model], model, { x, y });
  W.devs.push(d); return d;
}
// empty interface-card slots as [{path, idx}] in document order (path = "0/1" etc.)
function moduleSlots(d) {
  const root = xmlTree(d.xml), eng = xc(xc(root, 'DEVICE') || root, 'ENGINE'), out = [];
  (function rec(mod, pre) {
    xcs(mod, 'SLOT').forEach((sl, i) => {
      const t = xt(d.xml, xc(sl, 'TYPE')), m = xc(sl, 'MODULE'), path = [...pre, i].join('/');
      if (m) { const model = xt(d.xml, xc(m, 'MODEL')); if (/eInterfaceCard|ePtRouterModule/.test(t) && model) out.push({ path, t, model, el: sl }); rec(m, [...pre, i]); }
      else if (/eInterfaceCard|ePtRouterModule/.test(t)) out.push({ path, t, model: '', el: sl });
    });
  })(xc(eng, 'MODULE'), []);
  return out;
}
function addModule(d, path, model) {
  if (d.power) return '% Cannot add a module when the device is powered on.';
  const s = moduleSlots(d).find(s => s.path === path);
  if (!s || s.model) return 'Slot is not empty.';
  if (!(MODELS[d.model].mods || []).includes(model)) return 'Module not supported in this device.';
  let m = TPL.mod[model];
  if (s.t === 'ePtRouterModule' && !/ePtRouterModule/.test(m)) return 'Module does not fit this slot.';
  d.xml = d.xml.slice(0, s.el.ie) + m + d.xml.slice(s.el.ie);
  refreshPorts(d); return '';
}
function removeModule(d, path) {
  if (d.power) return '% Cannot remove a module when the device is powered on.';
  const s = moduleSlots(d).find(s => s.path === path);
  if (!s || !s.model) return 'Slot is empty.';
  const m = xc(s.el, 'MODULE');
  const names = new Set(d.ports.map(p => p.name));
  d.xml = d.xml.slice(0, m.s) + d.xml.slice(m.e);
  refreshPorts(d);
  for (const n of names) if (!portOf(d, n)) W.links.filter(l => (l.a.dev === d.id && l.a.port === n) || (l.b.dev === d.id && l.b.port === n)).forEach(delLink);
  return '';
}
// recompute port list after a module change, keeping per-port state by name
function refreshPorts(d) {
  const root = xmlTree(d.xml), eng = xc(xc(root, 'DEVICE') || root, 'ENGINE'), old = new Map(d.ports.map(p => [p.name, p]));
  d.ports = xmlPorts(d.xml, eng).map(p => old.get(p.name) || initPort(d, { name: p.name, t: p.t, media: portMedia(p.t), mac: newMac(), link: null }));
  W.links.forEach(l => { for (const e of [l.a, l.b]) if (e.dev === d.id && portOf(d, e.port)) portOf(d, e.port).link = l.id; });
}
function delDevice(d) { W.links.filter(l => l.a.dev === d.id || l.b.dev === d.id).forEach(delLink); W.devs = W.devs.filter(x => x !== d); }

// ---- links and cables
const CABLES = { auto: 'Automatic', console: 'Console', straight: 'Copper Straight-Through', cross: 'Copper Cross-Over', fiber: 'Fiber', serialDCE: 'Serial DCE', serialDTE: 'Serial DTE' };
const LINK_TYPE = { straight: ['eCopper', 'eStraightThrough'], cross: ['eCopper', 'eCrossOver'], fiber: ['eFiber', 'eFiber'], serial: ['eSerial', 'eSerialDCE'], console: ['eConsole', 'eConsole'] };
const mdix = d => d.kind === 'switch' || d.kind === 'mls' || d.kind === 'hub'; // switch-like side of a copper link
const rightCopper = (a, b) => mdix(a) === mdix(b) ? 'cross' : 'straight';
const consolePort = d => isIos(d) ? 'Console' : (d.kind === 'pc' || d.kind === 'laptop') ? 'RS 232' : null;
function cableFits(cable, pa, pb) {
  if (cable === 'console') return pa.name === 'Console' || pa.name === 'RS 232';
  if (cable === 'fiber') return pa.media === 'fiber';
  if (cable === 'serial') return pa.media === 'serial';
  return pa.media === 'copper';
}
function freePorts(d, cable) {
  if (cable === 'console') { const n = consolePort(d); return n && !W.links.some(l => (l.a.dev === d.id && l.a.port === n) || (l.b.dev === d.id && l.b.port === n)) ? [{ name: n, media: 'console' }] : []; }
  return d.ports.filter(p => !p.link && (cable === 'auto' || cableFits(cable, p)));
}
function portByName(d, n) { return portOf(d, n) || (n === consolePort(d) ? { name: n, media: 'console' } : null); }
function addLink(da, pa, db, pb, cable = 'auto', dceSide = 'a') {
  const A = portByName(da, pa), B = portByName(db, pb);
  if (!A || !B) return 'No such port.';
  if (da === db) return 'Cannot connect a device to itself.';
  if (A.link || B.link) return 'Port already in use.';
  if (cable === 'auto') {
    if (A.media !== B.media) return 'Automatic cable: ports are not compatible.';
    cable = A.media === 'serial' ? 'serial' : A.media === 'fiber' ? 'fiber' : A.media === 'console' ? 'console' : rightCopper(da, db);
  }
  if (cable === 'serialDCE' || cable === 'serialDTE') { if (cable === 'serialDTE') dceSide = 'b'; cable = 'serial'; }
  if (cable === 'console' && !((A.name === 'Console' && B.name === 'RS 232') || (A.name === 'RS 232' && B.name === 'Console'))) return 'A console cable connects a PC RS 232 port to a device Console port.';
  if (cable !== 'console' && (!cableFits(cable, A) || !cableFits(cable, B))) return 'Cable does not fit this port.';
  const l = { id: linkSeq++, a: { dev: da.id, port: pa }, b: { dev: db.id, port: pb }, cable, dce: cable === 'serial' ? dceSide : null };
  W.links.push(l); if (A.link !== undefined) A.link = l.id; if (B.link !== undefined) B.link = l.id;
  if (cable === 'serial') { const dce = devById(l[l.dce].dev), dp = portOf(dce, l[l.dce].port); if (dp && isIos(dce) && !dp.clock) dp.clock = 2000000; }
  return l;
}
function delLink(l) {
  W.links = W.links.filter(x => x !== l);
  for (const e of [l.a, l.b]) { const d = devById(e.dev), p = d && portOf(d, e.port); if (p && p.link === l.id) p.link = null; }
}
const linkOf = (d, p) => W.links.find(l => (l.a.dev === d.id && l.a.port === p.name) || (l.b.dev === d.id && l.b.port === p.name));
function peerOf(d, p) { const l = linkOf(d, p); if (!l) return null; const e = l.a.dev === d.id && l.a.port === p.name ? l.b : l.a; const pd = devById(e.dev); return { dev: pd, port: portOf(pd, e.port), link: l }; }
const isDce = (d, p) => { const l = linkOf(d, p); return l && !!l.dce && l[l.dce].dev === d.id && l[l.dce].port === p.name; };
