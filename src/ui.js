// ---- ui.js: workspace, palette, device windows, terminals, files (browser only)
const $ = s => document.querySelector(s);
const svg = $('#svg'), dlg = $('#dlg'), view = { x: 0, y: 0, k: 1 }, terms = {}, eqLog = {}, pdus = [];
const KEY = 'sturqnet.autosave';
let tool = { t: 'select' }, pend = null, cur = null, fileName = 'sturqnet.pkt', cat = 'Routers', rq = 0, saveT = 0;

function h(t, a = {}, ...c) {
  const e = document.createElement(t);
  for (const [k, v] of Object.entries(a)) if (k in e && !k.includes('-')) e[k] = v; else e.setAttribute(k, v);
  e.append(...c.flat().filter(x => x != null && x !== false)); return e;
}
const esc = s => xesc(s == null ? '' : s).replace(/"/g, '&quot;');
const icon = (kind, cls = '') => { const s = h('span', { class: cls }); s.innerHTML = `<svg viewBox="0 0 48 40" aria-hidden="true"><use href="#i-${KIND_ICON[kind] || 'other'}"/></svg>`; return s.firstChild; };
const KIND_ICON = { router: 'router', switch: 'switch', mls: 'mls', hub: 'hub', pc: 'pc', laptop: 'laptop', server: 'server' };
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 4000); }

// ---- workspace drawing
const queueRender = () => { if (!rq) rq = requestAnimationFrame(() => { rq = 0; render(); }); };
const applyView = () => $('#world').setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
function light(d, name) {
  const p = portOf(d, name); if (!p || d.kind === 'other') return null;
  if (!up(d, p)) return 'down';
  const v = isL2(d) && !p.sw.routed && (trunkOper(d, p) ? p.sw.native || 1 : p.sw.vlan), st = v && ((d.rt.stp[v] || {}).ports || {})[p.name];
  return st && st.sts !== 'FWD' ? 'wait' : 'up';
}
function render() {
  fresh();
  let L = '', D = '';
  for (const l of W.links) {
    const A = devById(l.a.dev), B = devById(l.b.dev); if (!A || !B) continue;
    const dx = B.x - A.x, dy = B.y - A.y, n = Math.hypot(dx, dy) || 1, ux = dx / n, uy = dy / n, mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2;
    const pts = l.cable === 'serial' ? `${A.x},${A.y} ${mx - ux * 8 - uy * 7},${my - uy * 8 + ux * 7} ${mx + ux * 8 + uy * 7},${my + uy * 8 - ux * 7} ${B.x},${B.y}` : `${A.x},${A.y} ${B.x},${B.y}`;
    L += `<g data-link="${l.id}"><title>${esc(`${A.name} ${l.a.port} — ${B.name} ${l.b.port}`)}</title><polyline class="hit" points="${pts}"/><polyline class="c ${l.cable}" points="${pts}"/>`;
    if (n > 80) for (const [d, e, s] of [[A, l.a, 1], [B, l.b, -1]]) { const st = light(d, e.port); if (st) L += `<circle class="lt ${st}" r="4.5" cx="${d.x + s * ux * 34}" cy="${d.y + s * uy * 34}"/>`; }
    L += '</g>';
  }
  for (const d of W.devs) D += `<g class="dev${d.power === false ? ' off' : ''}${pend && pend.d === d ? ' sel' : ''}" data-id="${d.id}" transform="translate(${d.x} ${d.y})"><rect class="hit" x="-32" y="-24" width="64" height="76" rx="4"/><use href="#i-${KIND_ICON[d.kind] || 'other'}" x="-24" y="-20" width="48" height="40"/><text y="34">${esc(d.model)}</text><text y="47">${esc(d.name)}</text></g>`;
  $('#glinks').innerHTML = L; $('#gdevs').innerHTML = D; $('#empty').hidden = W.devs.length > 0; applyView();
}
function fit() {
  const r = svg.getBoundingClientRect();
  if (!W.devs.length) { Object.assign(view, { x: 0, y: 0, k: 1 }); return applyView(); }
  const xs = W.devs.map(d => d.x), ys = W.devs.map(d => d.y), x0 = Math.min(...xs) - 60, x1 = Math.max(...xs) + 60, y0 = Math.min(...ys) - 50, y1 = Math.max(...ys) + 70;
  view.k = Math.max(0.2, Math.min(1.5, r.width / (x1 - x0), r.height / (y1 - y0)));
  view.x = r.width / 2 - (x0 + x1) / 2 * view.k; view.y = r.height / 2 - (y0 + y1) / 2 * view.k; applyView();
}
const toWorld = (cx, cy) => { const r = svg.getBoundingClientRect(); return [(cx - r.left - view.x) / view.k, (cy - r.top - view.y) / view.k]; };
const clampK = k => Math.max(0.2, Math.min(4, k));

// ---- pointer: tap, drag device, pan, pinch, wheel
const ptrs = new Map(); let drag = null;
svg.addEventListener('pointerdown', e => {
  if (e.button > 0) return;
  ptrs.set(e.pointerId, [e.clientX, e.clientY]); svg.setPointerCapture(e.pointerId);
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; drag = { pinch: true, d0: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, k0: view.k, x0: view.x, y0: view.y, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] }; return; }
  if (ptrs.size > 2) return;
  const t = e.target.closest('[data-id],[data-link]');
  drag = { sx: e.clientX, sy: e.clientY, x0: view.x, y0: view.y, moved: false, dev: t && t.dataset.id ? devById(+t.dataset.id) : null, link: t && t.dataset.link ? W.links.find(l => l.id === +t.dataset.link) : null };
  if (drag.dev) Object.assign(drag, { dx0: drag.dev.x, dy0: drag.dev.y });
});
svg.addEventListener('pointermove', e => {
  if (!drag || !ptrs.has(e.pointerId)) return;
  ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (drag.pinch) {
    if (ptrs.size < 2) return;
    const [a, b] = [...ptrs.values()], r = svg.getBoundingClientRect(), k = clampK(drag.k0 * Math.hypot(a[0] - b[0], a[1] - b[1]) / drag.d0);
    const wx = (drag.m[0] - r.left - drag.x0) / drag.k0, wy = (drag.m[1] - r.top - drag.y0) / drag.k0; // world point under the first midpoint follows the fingers
    Object.assign(view, { k, x: (a[0] + b[0]) / 2 - r.left - wx * k, y: (a[1] + b[1]) / 2 - r.top - wy * k }); return applyView();
  }
  const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
  if (!drag.moved && Math.hypot(dx, dy) < 6) return;
  drag.moved = true;
  if (drag.dev && tool.t === 'select') { drag.dev.x = Math.round(drag.dx0 + dx / view.k); drag.dev.y = Math.round(drag.dy0 + dy / view.k); queueRender(); }
  else { view.x = drag.x0 + dx; view.y = drag.y0 + dy; applyView(); }
});
svg.addEventListener('pointerup', e => {
  if (!ptrs.delete(e.pointerId) || !drag) return;
  if (drag.pinch) { if (!ptrs.size) drag = null; return; }
  const g = drag; drag = null;
  if (!g.moved) tap(g, e); else if (g.dev && tool.t === 'select') changed();
});
svg.addEventListener('pointercancel', e => { ptrs.delete(e.pointerId); if (!ptrs.size) drag = null; });
svg.addEventListener('wheel', e => {
  e.preventDefault();
  const r = svg.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, k = clampK(view.k * Math.exp(-e.deltaY * 0.0015));
  Object.assign(view, { x: px - (px - view.x) * k / view.k, y: py - (py - view.y) * k / view.k, k }); applyView();
}, { passive: false });

// ---- tools
function setTool(t) {
  tool = t; pend = null; if (pickPort.cancel) pickPort.cancel();
  document.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === t.t));
  hint(); palette(); queueRender();
}
function hint() {
  const t = tool, m = t.t === 'place' ? `Tap the workspace to place a ${t.m}.` : t.t === 'cable' ? (pend ? `${CABLES[t.c]}: now tap the second device.` : `${CABLES[t.c]} cable: tap the first device.`)
    : t.t === 'pdu' ? (pend ? `Simple PDU from ${pend.d.name}: tap the destination.` : 'Simple PDU: tap the source device.') : t.t === 'delete' ? 'Delete: tap a device or cable.' : '';
  $('#hintText').textContent = m; $('#hint').hidden = !m;
}
const firstIp = d => { if (isHost(d)) return d.host.ip || null; const ps = [...d.ports, ...(d.vif || [])].filter(p => p.ip); return ((ps.find(p => up(d, p)) || ps[0]) || {}).ip || null; };
function autoPair(a, b) { for (const pa of freePorts(a, 'auto')) for (const pb of freePorts(b, 'auto')) if (pa.media === pb.media && pa.media !== 'other') return [pa.name, pb.name]; return null; }
async function tap(g, e) {
  const d = g.dev, t = tool;
  if (t.t === 'place') {
    const [x, y] = toWorld(e.clientX, e.clientY), n = newDevice(t.m, Math.max(20, Math.round(x)), Math.max(20, Math.round(y)));
    n.boot = Date.now(); setTool({ t: 'select' }); netChanged(); return changed();
  }
  if (t.t === 'select') { if (d) openDev(d); else if (g.link) { const l = g.link; toast(`${CABLES[l.cable] || l.cable[0].toUpperCase() + l.cable.slice(1)}: ${devById(l.a.dev).name} ${l.a.port} — ${devById(l.b.dev).name} ${l.b.port}`); } return; }
  if (t.t === 'delete') {
    if (d && confirm(`Delete ${d.name}?`)) { delDevice(d); Object.keys(terms).filter(k => terms[k].d === d).forEach(k => delete terms[k]); pdus.splice(0, pdus.length, ...pdus.filter(p => p.src !== d && p.dst !== d)); events(); }
    else if (g.link) delLink(g.link); else return;
    netChanged(); return changed();
  }
  if (!d) return;
  if (t.t === 'pdu') {
    if (!pend) { if (!isHost(d) && !isIos(d)) return toast('Pick a PC, server, router or switch.'); pend = { d }; hint(); return queueRender(); }
    const ip = firstIp(d); if (!ip) return toast(`${d.name} has no IP address.`);
    const p = { src: pend.d, dst: d, ip, n: 0 }; pdus.push(p); setTool({ t: 'select' }); return firePdu(p);
  }
  if (t.t === 'cable') {
    if (pend && pend.d === d) return toast('Pick a different device.');
    let r;
    if (t.c === 'auto') {
      if (!pend) { pend = { d }; hint(); return queueRender(); }
      const pr = autoPair(pend.d, d); r = pr ? addLink(pend.d, pr[0], d, pr[1], 'auto') : 'No free compatible ports on these devices.';
    } else {
      const port = await pickPort(d, /^serial/.test(t.c) ? 'serial' : t.c, e); if (!port) return;
      if (!pend) { pend = { d, port }; hint(); return queueRender(); }
      r = addLink(pend.d, pend.port, d, port, t.c);
    }
    if (typeof r === 'string') { toast(r); pend = null; hint(); return queueRender(); }
    setTool({ t: 'select' }); netChanged(); changed();
  }
}
function pickPort(d, kind, e) {
  const ports = freePorts(d, kind);
  if (!ports.length) { toast(`${d.name} has no free ${kind === 'console' ? 'console' : 'compatible'} port.`); return Promise.resolve(null); }
  if (ports.length === 1) return Promise.resolve(ports[0].name);
  return new Promise(res => {
    const pk = $('#picker'), off = ev => { if (!pk.contains(ev.target)) done(null); };
    const done = v => { pk.hidden = true; pickPort.cancel = null; document.removeEventListener('pointerdown', off, true); res(v); };
    pk.replaceChildren(h('b', {}, d.name), ...ports.map(p => h('button', { onclick: () => done(p.name) }, p.name)));
    pk.hidden = false; pickPort.cancel = () => done(null);
    const r = pk.getBoundingClientRect();
    pk.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, e.clientX + 8)) + 'px'; pk.style.top = Math.max(8, Math.min(innerHeight - r.height - 8, e.clientY + 8)) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', off, true));
  });
}

// ---- palette and PDU list
const CATS = { Routers: [], Switches: [], Hubs: [], 'End Devices': [], Connections: Object.keys(CABLES) };
for (const [m, v] of Object.entries(MODELS)) CATS[v.cat].push(m);
function palette() {
  $('#cats').replaceChildren(...Object.keys(CATS).map(c => h('button', { 'aria-pressed': c === cat, onclick: () => { cat = c; palette(); } }, c)));
  $('#items').replaceChildren(...CATS[cat].map(m => cat === 'Connections'
    ? h('button', { class: 'item', title: CABLES[m], 'aria-pressed': tool.c === m, onclick: () => setTool({ t: 'cable', c: m }) }, cableIcon(m), h('span', {}, CABLES[m].replace('Copper ', '')))
    : h('button', { class: 'item', title: m, 'aria-pressed': tool.m === m, onclick: () => setTool({ t: 'place', m }) }, icon(MODELS[m].kind), h('span', {}, m))));
}
function cableIcon(c) {
  const k = c === 'serialDCE' || c === 'serialDTE' ? 'serial' : c, s = h('span');
  s.innerHTML = `<svg viewBox="0 0 48 40" aria-hidden="true">${c === 'auto' ? '<path d="M24 6 14 22h9l-3 12 12-18h-9z" fill="#e0a800"/>' : `<polyline class="c ${k}" points="${k === 'serial' ? '6,34 20,22 28,18 42,6' : '6,34 42,6'}"/>`}${c === 'serialDCE' ? '<circle cx="11" cy="30" r="4" fill="#d23b2e"/>' : ''}</svg>`;
  return s.firstChild;
}
function firePdu(p) { const r = pingRun(p.src, p.ip, 1)[0]; p.ok = r.c === '!'; p.n++; events(); }
function events() {
  const e = $('#events');
  if (!pdus.length) return e.replaceChildren();
  e.replaceChildren(h('table', {}, h('tr', {}, ...['Last Status', 'Source', 'Destination', 'Type', '', ''].map(x => h('th', {}, x))),
    ...pdus.map(p => h('tr', {}, h('td', { class: p.ok ? 'ok' : 'fail' }, p.ok ? 'Successful' : 'Failed'), h('td', {}, p.src.name), h('td', {}, `${p.dst.name} (${p.ip})`), h('td', {}, 'ICMP'),
      h('td', {}, h('button', { onclick: () => firePdu(p) }, 'Fire')), h('td', {}, h('button', { onclick: () => { pdus.splice(pdus.indexOf(p), 1); events(); } }, 'Delete'))))));
}

// ---- device window
const TABS = {
  Physical(d) {
    const box = h('div');
    if (d.kind === 'other') box.append(h('p', { class: 'mute' }, `${d.model} is kept in the file as it is, but sturqnet does not simulate it.`));
    box.append(h('div', { class: 'row' }, h('button', { 'aria-pressed': d.power !== false, onclick: () => { power(d); showTab('Physical'); } }, d.power === false ? 'Power: off' : 'Power: on'), h('span', { class: 'mute' }, 'Tap to switch.')));
    const slots = moduleSlots(d), mods = (MODELS[d.model] || {}).mods || [];
    const modOp = err => { if (err) toast(err); else { netChanged(); changed(); } showTab('Physical'); };
    if (mods.length && slots.length) box.append(h('h3', {}, 'Modules'), h('p', { class: 'mute' }, 'Turn the power off to add or remove a module.'),
      ...slots.map(s => h('div', { class: 'row' }, h('span', {}, 'Slot ' + s.path + ': '), s.model
        ? [h('b', {}, s.model), h('button', { onclick: () => modOp(removeModule(d, s.path)) }, 'Remove')]
        : h('select', { 'aria-label': 'Add module', onchange: ev => ev.target.value && modOp(addModule(d, s.path, ev.target.value)) }, h('option', { value: '' }, 'empty: add module…'), ...mods.map(m => h('option', { value: m }, m))))));
    box.append(h('h3', {}, 'Ports'), h('table', { class: 'ports' }, h('tr', {}, h('th', {}, 'Port'), h('th', {}, 'Link'), h('th', {}, 'Connected to')),
      ...d.ports.map(p => { const pe = peerOf(d, p); return h('tr', {}, h('td', {}, p.name), h('td', {}, up(d, p) ? 'up' : 'down'), h('td', {}, pe ? `${pe.dev.name} ${pe.link.a.dev === d.id ? pe.link.b.port : pe.link.a.port}` : '')); })));
    return box;
  },
  Config(d) {
    const box = h('div');
    box.append(h('h3', {}, 'Global Settings'), field('Display Name', d.name, v => { if (!v) return; d.name = v; $('#dtitle').textContent = v; changed(); }));
    if (isIos(d)) {
      const eq = h('pre', { class: 'eq' }), run = cmds => { cfgRun(d, cmds); eq.textContent = eqLog[d.id] || ''; eq.scrollTop = eq.scrollHeight; };
      box.append(field('Hostname', d.cfg.hostname, v => run(['hostname ' + v])), h('h3', {}, 'Interfaces'));
      for (const p of [...d.ports, ...d.vif]) {
        const l3 = d.kind === 'router' || p.virtual || /^(Vlan|Loop)/.test(p.name) || p.sw.routed;
        const ip = h('input', { type: 'text', value: p.ip || '', placeholder: 'IPv4 address', inputmode: 'decimal', 'aria-label': p.name + ' IPv4 address' }), mask = h('input', { type: 'text', value: p.mask || '', placeholder: 'Subnet mask', inputmode: 'decimal', 'aria-label': p.name + ' subnet mask' });
        const setIp = () => { const a = ip.value.trim(); if (a && !mask.value.trim() && isIp(a)) mask.value = classMask(a); run(['interface ' + p.name, a ? `ip address ${a} ${mask.value.trim()}` : 'no ip address', 'exit']); };
        ip.onchange = mask.onchange = setIp;
        box.append(h('div', { class: 'ifrow' }, h('b', {}, p.name), h('label', {}, h('input', { type: 'checkbox', checked: !p.shut, onchange: ev => run(['interface ' + p.name, ev.target.checked ? 'no shutdown' : 'shutdown', 'exit']) }), ' On'), l3 && ip, l3 && mask));
      }
      box.append(h('div', { class: 'row' }, h('button', { onclick: () => run(['do write memory']) }, 'Save to startup-config')), h('h3', {}, 'Equivalent IOS Commands'), eq);
      eq.textContent = eqLog[d.id] || '';
    }
    if (isHost(d)) box.append(ipForm(d));
    return box;
  },
  CLI(d) {
    const t = term(d, 'cli');
    return h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' }, termView(t), h('div', { class: 'keys' },
      h('button', { onclick: () => tabKey(t) }, 'Tab'), h('button', { onclick: () => { t.el.inp.value += '?'; t.el.inp.dispatchEvent(new Event('input')); } }, '?'),
      h('button', { onclick: () => histKey(t, -1), 'aria-label': 'Previous command' }, '↑'), h('button', { onclick: () => histKey(t, 1), 'aria-label': 'Next command' }, '↓'),
      h('button', { onclick: () => ctrl(t, 'C') }, 'Ctrl+C'), h('button', { onclick: () => ctrl(t, 'Z') }, 'Ctrl+Z')));
  },
  Services(d) {
    const s = d.svc, box = h('div'), body = h('div'), set = () => { netChanged(); changed(); };
    const chk = (label, obj, k) => h('label', { class: 'row' }, h('input', { type: 'checkbox', checked: !!obj[k], onchange: ev => { obj[k] = ev.target.checked; set(); } }), ' ' + label);
    const pages = {
      HTTP: () => [chk('HTTP On', s.http, 'on'), chk('HTTPS On', s.http, 'https'), h('h3', {}, 'index.html'), h('textarea', { value: s.http.page, 'aria-label': 'index.html', onchange: ev => { s.http.page = ev.target.value; set(); } })],
      DHCP: () => [chk('Service On', s.dhcp, 'on'), ...[['name', 'Pool Name'], ['gw', 'Default Gateway'], ['dns', 'DNS Server'], ['start', 'Start IP Address'], ['mask', 'Subnet Mask'], ['max', 'Maximum Users']]
        .map(([k, l]) => field(l, s.dhcp[k], (v, i) => { if (k === 'max') v = Math.max(0, Math.floor(+v) || 0); else if (k !== 'name' && v && !isIp(v)) return bad(i); s.dhcp[k] = v; set(); }))],
      DNS: () => {
        const n = h('input', { placeholder: 'Name', 'aria-label': 'Name' }), ty = h('select', { 'aria-label': 'Type' }, h('option', { value: 'A' }, 'A Record'), h('option', { value: 'CNAME' }, 'CNAME')), a = h('input', { placeholder: 'Address or host name', 'aria-label': 'Address' });
        const add = () => { const r = { name: n.value.trim(), type: ty.value, data: a.value.trim() }; if (!r.name || !r.data || (r.type === 'A' && !isIp(r.data))) return toast('Enter a name and a valid address.'); s.dns.recs.push(r); set(); show('DNS'); };
        return [chk('DNS Service On', s.dns, 'on'), h('div', { class: 'row' }, n, ty, a, h('button', { onclick: add }, 'Add')),
          h('table', { class: 'ports' }, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'Type'), h('th', {}, 'Detail'), h('th', {})),
            ...s.dns.recs.map(r => h('tr', {}, h('td', {}, r.name), h('td', {}, r.type), h('td', {}, r.data), h('td', {}, h('button', { onclick: () => { s.dns.recs.splice(s.dns.recs.indexOf(r), 1); set(); show('DNS'); } }, 'Remove')))))];
      },
      SYSLOG: () => { syslogRun(); return [chk('Syslog On', s.syslog, 'on'), h('button', { onclick: () => { s.syslog.msgs = []; show('SYSLOG'); } }, 'Clear Log'),
        h('table', { class: 'ports' }, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'HostIP'), h('th', {}, 'Message')), ...s.syslog.msgs.map(m => h('tr', {}, h('td', {}, m.t), h('td', {}, m.host), h('td', {}, m.msg))))]; },
      NTP: () => [chk('NTP On', s.ntp, 'on'), h('p', {}, 'Time: ' + new Date().toUTCString())],
      TFTP: () => [chk('TFTP On', s.tftp, 'on'), h('table', { class: 'ports' }, h('tr', {}, h('th', {}, 'File'), h('th', {}, 'Size'), h('th', {})),
        ...Object.entries(s.tftp.files).map(([f, t]) => h('tr', {}, h('td', {}, f), h('td', {}, t.length + ' bytes'), h('td', {}, h('button', { onclick: () => { delete s.tftp.files[f]; set(); show('TFTP'); } }, 'Remove')))))],
      AAA: () => {
        const inp = l => h('input', { placeholder: l, 'aria-label': l }), ci = inp('Client IP'), ck = inp('Secret'), ct = h('select', { 'aria-label': 'ServerType' }, h('option', {}, 'Radius'), h('option', {}, 'Tacacs')), un = inp('Username'), up = inp('Password');
        const tbl = (list, cols, k) => h('table', { class: 'ports' }, h('tr', {}, ...cols.map(c => h('th', {}, c[0])), h('th', {})),
          ...list.map(x => h('tr', {}, ...cols.map(c => h('td', {}, x[c[1]])), h('td', {}, h('button', { onclick: () => { list.splice(list.indexOf(x), 1); set(); show('AAA'); } }, 'Remove')))));
        const addC = () => { if (!isIp(ci.value.trim()) || !ck.value) return toast('Enter a client IP and a secret.'); s.aaa.clients.push({ ip: ci.value.trim(), key: ck.value, desc: '', type: ct.value.toUpperCase() }); set(); show('AAA'); };
        const addU = () => { if (!un.value) return toast('Enter a username.'); s.aaa.users.push({ name: un.value, pw: up.value }); set(); show('AAA'); };
        return [chk('Service On', s.aaa, 'on'), h('h3', {}, 'Network Configuration'), h('div', { class: 'row' }, ci, ck, ct, h('button', { onclick: addC }, 'Add')),
          tbl(s.aaa.clients, [['Client IP', 'ip'], ['Secret', 'key'], ['ServerType', 'type']]),
          h('h3', {}, 'User Setup'), h('div', { class: 'row' }, un, up, h('button', { onclick: addU }, 'Add')), tbl(s.aaa.users, [['Username', 'name'], ['Password', 'pw']])];
      },
    };
    const nav = h('div', { class: 'row' }), show = k => { nav.replaceChildren(...Object.keys(pages).map(x => h('button', { 'aria-pressed': x === k, onclick: () => show(x) }, x))); body.replaceChildren(...pages[k]()); };
    show('HTTP'); box.append(nav, body); return box;
  },
  Desktop(d) {
    const box = h('div', { style: 'display:flex;flex-direction:column;flex:1;min-height:0' });
    const apps = { 'IP Configuration': () => ipForm(d), 'Command Prompt': () => termView(term(d, 'host')), 'Web Browser': () => browser(d) };
    const home = () => { detach(); box.replaceChildren(h('div', { class: 'apps' }, ...Object.keys(apps).map(n => h('button', { class: 'app', onclick: () => box.replaceChildren(h('div', { class: 'apphead' }, h('button', { onclick: home }, '← Desktop'), h('b', {}, n)), apps[n]()) }, n)))); };
    home(); return box;
  },
};
function openDev(d) {
  const tabs = isIos(d) ? ['Physical', 'Config', 'CLI'] : d.kind === 'server' ? ['Physical', 'Config', 'Services', 'Desktop'] : isHost(d) ? ['Physical', 'Config', 'Desktop'] : ['Physical', 'Config'];
  cur = { d, tabs }; showTab(isIos(d) ? 'CLI' : isHost(d) ? 'Desktop' : 'Physical');
  if (!dlg.open) dlg.showModal();
}
function showTab(t) {
  detach(); cur.tab = t; $('#dtitle').textContent = cur.d.name;
  $('#tabs').replaceChildren(...cur.tabs.map(x => h('button', { role: 'tab', 'aria-selected': x === t, onclick: () => showTab(x) }, x)));
  $('#dbody').replaceChildren(TABS[t](cur.d));
}
const detach = () => { for (const k in terms) terms[k].el = null; };
dlg.addEventListener('close', () => { detach(); cur = null; queueRender(); });
$('#dclose').onclick = () => dlg.close();
function power(d) {
  if (d.power === false) { d.power = true; if (isIos(d)) reloadDev(d); else netChanged(); }
  else { d.power = false; (d.cons || []).forEach(s => { s.mode = 'idle'; s.ask = null; s.sub = null; }); netChanged(); }
  changed();
}
function field(label, value, onchange, opt = {}) {
  const i = h('input', { type: 'text', value: value == null ? '' : value, ...opt, onchange: () => { i.classList.remove('bad'); onchange(i.value.trim(), i); } });
  const l = h('label', { class: 'fld' }, h('span', {}, label), i); l.inp = i; return l;
}
const bad = i => { i.classList.add('bad'); toast('Invalid IP address.'); };
function cfgRun(d, cmds) {
  const s = new Session(d, x => { eqLog[d.id] = ((eqLog[d.id] || '') + x).slice(-20000); }, 'ui'); s.mode = 'config';
  cmds.forEach(c => s.input(c)); changed(); queueRender();
}
function ipForm(d, msg = '') {
  const hh = d.host, box = h('div'), F = {};
  const mode = dhcp => { if (dhcp) { Object.assign(hh, { dhcp: true, rel: false, ip: '' }); hostSync(d); fresh(); msg = dhcpHost(d) ? 'DHCP request successful.' : 'DHCP failed. APIPA is being used.'; } else hh.dhcp = false; netChanged(); changed(); box.replaceWith(ipForm(d, msg)); };
  box.append(h('h3', {}, 'IP Configuration'), h('div', { class: 'row', role: 'radiogroup' },
    h('label', {}, h('input', { type: 'radio', name: 'ipm' + d.id, checked: hh.dhcp, onchange: () => mode(true) }), ' DHCP'),
    h('label', {}, h('input', { type: 'radio', name: 'ipm' + d.id, checked: !hh.dhcp, onchange: () => mode(false) }), ' Static')), msg && h('p', { class: 'mute' }, msg));
  for (const [k, l] of [['ip', 'IPv4 Address'], ['mask', 'Subnet Mask'], ['gw', 'Default Gateway'], ['dns', 'DNS Server']])
    box.append(F[k] = field(l, hh[k], (v, i) => {
      if (v && !isIp(v)) return bad(i);
      hh[k] = v; if (k === 'ip' && v && !hh.mask) F.mask.inp.value = hh.mask = classMask(v);
      hostSync(d); netChanged(); changed();
    }, { disabled: hh.dhcp, inputmode: 'decimal' }));
  const m6 = v => { hh.v6mode = v; if (v) { hh.ipv6 = hh.gw6 = ''; netChanged(); fresh(); } else netChanged(); changed(); box.replaceWith(ipForm(d)); };
  box.append(h('h3', {}, 'IPv6 Configuration'), h('div', { class: 'row', role: 'radiogroup' }, ...[['dhcp', 'DHCP'], ['auto', 'Auto Config'], ['', 'Static']].map(([v, l]) =>
    h('label', {}, h('input', { type: 'radio', name: 'ip6m' + d.id, checked: (hh.v6mode || '') === v, onchange: () => m6(v) }), ' ' + l))));
  for (const [k, l, pfx] of [['ipv6', 'IPv6 Address (addr/len)', true], ['gw6', 'IPv6 Gateway', false]])
    box.append(field(l, hh[k] || '', (v, i) => {
      const x = v && ip6p(v); if (v && (!x || (x.len != null) !== pfx)) { i.classList.add('bad'); return toast('Invalid IPv6 address.'); }
      hh[k] = i.value = x ? n2ip6(x.a) + (pfx ? '/' + x.len : '') : ''; netChanged(); changed();
    }, { autocapitalize: 'off', spellcheck: false, disabled: !!hh.v6mode }));
  return box;
}
function browser(d) {
  const url = h('input', { type: 'text', value: 'http://', 'aria-label': 'URL', autocapitalize: 'off', spellcheck: false }), fr = h('iframe', { sandbox: '', title: 'Web page' });
  const csp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'; // pages come from opened files
  const go = ev => { ev.preventDefault(); const r = httpGet(d, url.value); fr.srcdoc = csp + (r.page != null ? r.page : `<p style="font:16px sans-serif;margin:24px">${esc(r.err)}</p>`); };
  return h('div', { class: 'browser' }, h('form', { onsubmit: go }, url, h('button', {}, 'Go')), fr);
}

// ---- terminals: IOS console and PC command prompt, kept per device while the page lives
function term(d, kind) {
  const k = d.id + kind; if (terms[k]) return terms[k];
  const t = terms[k] = { d, buf: '', hist: [], hi: 0, el: null, busy: true };
  t.write = s => { t.buf = (t.buf + s).slice(-100000); if (!t.q) t.q = requestAnimationFrame(() => { t.q = 0; paint(t); }); };
  // a log line that arrives between commands goes under the current prompt, like IOS
  const out = s => { if (!t.busy && !t.dangling && t.sess.prompt()) { t.write(t.sess.prompt() + '\n'); t.dangling = true; } t.write(s); };
  t.sess = kind === 'cli' ? new Session(d, out) : new HostSession(d, out);
  if (kind === 'cli') t.sess.boot(); else t.sess.start();
  t.busy = false; return t;
}
function termView(t) {
  const pre = h('pre'), pr = h('span'), inp = h('input', { class: 'cmd', type: 'text', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off', spellcheck: false, enterkeyhint: 'send', 'aria-label': 'Command line' });
  const box = h('div', { class: 'term', onclick: () => { if (!getSelection().toString()) inp.focus(); } }, pre, h('div', { class: 'line' }, pr, inp));
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); send(t, inp.value); }
    else if (e.key === 'Tab') { e.preventDefault(); tabKey(t); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); histKey(t, e.key === 'ArrowUp' ? -1 : 1); }
    else if (e.ctrlKey && /^[cz]$/i.test(e.key)) { e.preventDefault(); ctrl(t, e.key.toUpperCase()); }
  };
  inp.oninput = () => { const i = inp.value.indexOf('?'), s = t.sess.cur(); if (i >= 0 && typeof s.help === 'function' && !s.ask) qmark(t, inp.value.slice(0, i)); };
  inp.onpaste = e => { // multi-line paste runs line by line, like a terminal
    const s = e.clipboardData.getData('text'); if (!/\n/.test(s)) return;
    e.preventDefault(); const ls = (inp.value + s).split(/\r?\n/); inp.value = ls.pop(); ls.forEach(l => send(t, l, true));
  };
  t.el = { box, pre, pr, inp }; paint(t); setTimeout(() => inp.focus({ preventScroll: true }));
  return box;
}
function paint(t) {
  if (!t.el) return;
  const s = t.sess.cur(); t.el.pre.textContent = t.buf; t.el.pr.textContent = t.sess.prompt();
  t.el.inp.type = s.ask && s.ask.hidden ? 'password' : 'text'; t.el.inp.disabled = t.d.power === false;
  t.el.box.scrollTop = t.el.box.scrollHeight;
}
function send(t, line, keep) {
  if (t.d.power === false) return;
  const s = t.sess.cur(), secret = s.ask && s.ask.hidden;
  if (!keep) t.el.inp.value = '';
  if (line.trim() && !secret && t.hist[t.hist.length - 1] !== line) t.hist.push(line);
  t.hi = t.hist.length; t.dangling = false; t.busy = true; const n = W.log.length;
  try { t.sess.input(line); } catch (e) { t.write('% Internal error: ' + e.message + '\n'); console.error(e); }
  t.busy = false; paint(t);
  if (W.log.length !== n) changed(); // exec commands change no config but add log entries, autosave those too
}
function qmark(t, line) {
  t.busy = true; t.write(t.sess.prompt() + line + '?\n');
  try { t.write(t.sess.cur().help(line) + '\n'); } catch (e) { console.error(e); }
  t.busy = false; t.el.inp.value = line; paint(t);
}
function tabKey(t) { const s = t.sess.cur(); if (typeof s.complete === 'function' && !s.ask) t.el.inp.value = s.complete(t.el.inp.value); t.el.inp.focus(); }
function histKey(t, dir) { t.hi = Math.max(0, Math.min(t.hist.length, t.hi + dir)); t.el.inp.value = t.hist[t.hi] || ''; t.el.inp.focus(); }
function ctrl(t, k) {
  const s = t.sess.cur(); t.write(t.sess.prompt() + t.el.inp.value + '^' + k + '\n'); t.el.inp.value = '';
  if (s.ask) s.ask = null;
  else if (s.mode && !['user', 'exec', 'idle'].includes(s.mode)) { t.busy = true; s.endConfig(); t.busy = false; }
  paint(t); t.el.inp.focus();
}

// ---- files: open, save, autosave (browser storage is a convenience only)
function resetUi() { for (const k in terms) delete terms[k]; for (const k in eqLog) delete eqLog[k]; pdus.length = 0; events(); if (dlg.open) dlg.close(); setTool({ t: 'select' }); }
function load(x) {
  const prev = W.devs.length ? ptXml() : null, src = W.src; // keep the current network if the file is broken
  try { const warn = ptImport(x); resetUi(); fit(); netChanged(); changed(); return warn; }
  catch (e) { if (prev) { ptImport(prev); W.src = src; } else { W.devs = []; W.links = []; } render(); throw e; }
}
// the opened .pka and the file name survive a reload; the network itself is in the autosave
async function keepSrc() {
  try { localStorage.setItem(KEY + '.src', JSON.stringify([fileName, W.src && b64enc(await deflate(new TextEncoder().encode(W.src)))])); } catch (e) { /* storage full: saving still works until the page is reloaded */ }
}
$('#file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const warn = load(await pktToXml(new Uint8Array(await f.arrayBuffer())));
    fileName = f.name.replace(/\.pk[at]$/i, '') + (W.src ? '.pka' : '.pkt'); keepSrc();
    toast(`Opened ${f.name}: ${W.devs.length} devices, ${W.links.length} links` + (warn.length ? `. ${warn.length} note(s): ${warn[0]}` : ''));
  } catch (err) { toast(`Cannot open ${f.name}: ${err && err.message || err}`); }
};
async function save() {
  let b; try { b = await ptExport(); } catch (e) { return toast('Save failed: ' + e.message); }
  if (window.sturqnetAndroid) { // the APK's WebView has no downloads; the app writes to Download itself
    try { return toast('Saved ' + sturqnetAndroid.save(fileName, b64enc(b))); } catch (e) { return toast('Save failed: ' + e.message); }
  }
  if (window.showSaveFilePicker) {
    try {
      const fh = await showSaveFilePicker({ suggestedName: fileName, types: [{ description: 'Network file', accept: { 'application/octet-stream': [W.src ? '.pka' : '.pkt'] } }] });
      const w = await fh.createWritable(); await w.write(b); await w.close(); fileName = fh.name; keepSrc(); return toast('Saved ' + fh.name);
    } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(new Blob([b], { type: 'application/octet-stream' })), download: fileName });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000); toast('Saved ' + fileName);
}
const b64enc = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
function changed() { queueRender(); clearTimeout(saveT); saveT = setTimeout(autosave, 1500); }
async function autosave() {
  clearTimeout(saveT);
  try { if (W.devs.length) localStorage.setItem(KEY, b64enc(await deflate(new TextEncoder().encode(ptXml())))); else localStorage.removeItem(KEY); } catch (e) { /* full or blocked storage: the .pkt file is the real save */ }
}

// ---- wiring
$('#bOpen').onclick = () => $('#file').click();
$('#bSave').onclick = save;
$('#bNew').onclick = () => { if (W.devs.length && !confirm('Start a new network? Unsaved changes are lost.')) return; W.devs = []; W.links = []; W.nameCnt = {}; W.log = []; W.src = null; usedMacs.clear(); fileName = 'sturqnet.pkt'; keepSrc(); resetUi(); fit(); changed(); };
$('#bFit').onclick = fit;
$('#hintX').onclick = () => setTool({ t: 'select' });
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool({ t: b.dataset.tool }));
addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); $('#file').click(); }
  else if (e.key === 'Escape' && !dlg.open) setTool({ t: 'select' });
});
addEventListener('visibilitychange', () => { if (document.hidden) autosave(); });
addEventListener('resize', () => applyView());
deferLog = fn => setTimeout(fn, 0);
{ const cv = converge, nc = netChanged; converge = () => { cv(); queueRender(); if (cur && cur.tab === 'Physical' && !dlg.querySelector(':focus')) showTab('Physical'); }; netChanged = () => { nc(); changed(); }; }

(async () => {
  TPL = JSON.parse(new TextDecoder().decode(await inflateRaw(b64dec(TPL_B64))));
  palette(); events();
  let s = null; try { s = localStorage.getItem(KEY); } catch (e) {}
  if (s) try { ptImport(new TextDecoder().decode(await inflate(b64dec(s)))); netChanged(); } catch (e) { W.devs = []; W.links = []; console.warn('autosave unreadable', e); }
  try { const [n, src] = JSON.parse(localStorage.getItem(KEY + '.src')); fileName = n; if (s && src) W.src = new TextDecoder().decode(await inflate(b64dec(src))); } catch (e) { /* none yet */ }
  fit(); render();
})();
