// ---- pt.js: real Packet Tracer files. Import any .pkt/.pka (6.x-9.x), export PT 9 .pkt built on a real PT 9 skeleton
const PT_PATH = ['{7a58fae7-512f-4854-b1c3-ad0f42fd9ec2}', '{9a99ca05-6c14-4d21-9ba6-16dfe6af28cf}', '{123dc155-b268-4d12-aab3-959de4adbbfc}', '{31892804-1e4b-4d37-95cc-a9c48b102393}'];
const VTP_MODES = ['server', 'client', 'transparent']; // ponytail: only MODE 0 = server is verified against PT saves, 1/2 are assumed
const PT_RACK = '{e670669a-ae05-438b-aaca-636145cf5ec2}', PT_TABLE = '{305d036c-3051-454b-a722-7b9071010415}';
// sturqnet cable -> PT link TYPE + CABLE subtype (console = rolled copper between "Console" and "RS 232")
const PT_CABLE = { straight: ['eCopper', 'eStraightThrough'], cross: ['eCopper', 'eCrossOver'], console: ['eCopper', 'eRollOver'], fiber: ['eFiber', 'eMultiMode'], serial: ['eSerial', ''] };
const ptRef = () => 'save-ref-id:1' + rnd(8) + Array.from({ length: 18 }, () => rnd(10)).join(''); // 20-digit uint64 like PT
let ptMem = 2847000000000; const ptAddr = () => String(ptMem += 16 * (1 + rnd(65536))); // ponytail: fake heap pointers, PT only needs them unique
// rewrite one element keeping its attributes; '' gives the self-closing form PT writes
const ptPut = (ed, e, v) => e && ed.push([e.s, e.e, '<' + e.n + e.a.replace(/\s+$/, '') + (v === '' ? '/>' : '>' + xesc(v) + '</' + e.n + '>')]);
const ptLines = t => '\n' + t.replace(/\n+$/, '').split(/\n(?=(?:[^\x03]*\x03[^\x03]*\x03)*[^\x03]*$)/).map(l => '<LINE>' + xesc(l) + '</LINE>').join('\n') + '\n'; // banner text stays in one LINE, like PT
const ptPool = c => { const s = ip2n(c.start); return { NAME: c.name, NETWORK: netOf(c.start, c.mask), MASK: c.mask, DEFAULT_ROUTER: c.gw, START_IP: c.start, END_IP: n2ip(s + (+c.max || 1) - 1), DNS_SERVER: c.dns, MAX_USERS: c.max }; };
const PT_DNS = { A: ['A-REC', 'IPADDRESS'], CNAME: ['CNAME', 'HOSTNAME'] };

function ptDevXml(d, ref, addr, box, node, slot) {
  const x = d.xml, root = xmlTree(x), dev = xc(root, 'DEVICE'), eng = xc(dev, 'ENGINE'), ed = [], put = (e, v) => ptPut(ed, e, v);
  put(xc(eng, 'NAME'), d.name); put(xc(eng, 'POWER'), String(d.power));
  const sr = xc(eng, 'SAVE_REF_ID'), sys = xc(eng, 'SYS_NAME');
  if (sr) put(sr, ref); else ed.push([sys ? sys.s : eng.ie, sys ? sys.s : eng.ie, '<SAVE_REF_ID>' + ref + '</SAVE_REF_ID>\n']); // pre-9 templates lack it
  const P = new Map(xmlPorts(x, eng).map(p => [p.name, p.el]));
  d.ports.forEach((p, i) => {
    const el = P.get(p.name); if (!el) return;
    put(xc(el, 'MACADDRESS'), p.mac); put(xc(el, 'BIA'), p.mac);
    if (xc(el, 'IPV6_DEFAULT_LINK_LOCAL')) put(xc(el, 'IPV6_DEFAULT_LINK_LOCAL'), eui64(p.mac));
    if (isIos(d)) { put(xc(el, 'POWER'), String(!p.shut)); put(xc(el, 'IP'), p.ip || ''); put(xc(el, 'SUBNET'), p.mask || ''); }
    if (isHost(d) && i === 0) {
      const h = d.host, st = h.dhcp ? '' : null;
      put(xc(el, 'IP'), st ?? h.ip); put(xc(el, 'SUBNET'), st ?? h.mask); put(xc(el, 'PORT_GATEWAY'), h.gw); put(xc(el, 'PORT_DNS'), h.dns);
      put(xc(el, 'PORT_DHCP_ENABLE'), String(!!h.dhcp)); put(xc(el, 'IPV6_LINK_LOCAL'), eui64(p.mac));
      const v6 = !h.v6mode && ip6p(h.ipv6 || ''), e6 = xc(el, 'IPV6_ADDRESSES'); put(xc(el, 'IPV6_PORT_GATEWAY'), h.v6mode ? '' : h.gw6 || '');
      put(xc(el, 'IPV6_ADDRESS_AUTOCONFIG'), String(h.v6mode === 'auto')); put(xc(el, 'IPV6_PORT_DHCP_ENABLED'), String(h.v6mode === 'dhcp')); // learned addresses are not saved
      if (v6 && v6.len != null) put(xc(el, 'IPV6_ENABLED'), 'true'); // ponytail: PT's meaning of IPV6_ENABLED is not verified, true only with an address
      if (e6) ed.push([e6.s, e6.e, v6 && v6.len != null ? `<IPV6_ADDRESSES><IPV6_ADDRESS><ADDRESS>${n2ip6(v6.a)}</ADDRESS><PREFIX>${v6.len}</PREFIX><TYPE>0</TYPE></IPV6_ADDRESS></IPV6_ADDRESSES>` : '<IPV6_ADDRESSES/>']);
    }
  });
  if (isIos(d)) {
    put(sys, d.cfg.hostname); put(xc(eng, 'SERIALNUMBER'), d.sn);
    const rc = xc(eng, 'RUNNINGCONFIG'), sc = xc(eng, 'STARTUPCONFIG');
    ed.push([rc.s, rc.e, '<RUNNINGCONFIG>' + ptLines(runConfig(d)) + '</RUNNINGCONFIG>']);
    ed.push([sc.s, sc.e, d.cfg.startup ? '<STARTUPCONFIG>' + ptLines(d.cfg.startup) + '</STARTUPCONFIG>' : '<STARTUPCONFIG/>']);
    const vt = xc(eng, 'VTP'), v = d.cfg.vtp;
    if (vt && isSw(d)) ed.push([vt.s, vt.e, `<VTP>\n<DOMAIN_NAME>${xesc(v.domain)}</DOMAIN_NAME>\n<MODE>${VTP_MODES.indexOf(v.mode)}</MODE>\n<VERSION>${v.ver}</VERSION>\n<PASSWORD>${xesc(v.pw)}</PASSWORD>\n<CONFIG_REVISION>${v.rev}</CONFIG_REVISION>\n<UPDATER_IP>${v.upd}</UPDATER_IP>\n<UPDATE_TIMESTAMP>${v.ts}</UPDATE_TIMESTAMP>\n</VTP>`]);
    const vl = xc(eng, 'VLANS');
    if (vl && isL2(d)) { const v = { ...d.cfg.vlans, 1002: 'fddi-default', 1003: 'token-ring-default', 1004: 'fddinet-default', 1005: 'trnet-default' };
      ed.push([vl.s, vl.e, '<VLANS>\n' + Object.keys(v).sort((a, b) => a - b).map(n => `<VLAN number="${n}" rspan="0" name="${xesc(v[n]).replace(/"/g, '&quot;')}"/>`).join('\n') + '\n</VLANS>']); }
  }
  if (isHost(d)) {
    const h = d.host, dc = xc(eng, 'DHCP_CLIENT');
    put(xc(eng, 'GATEWAY'), h.gw); put(xc(eng, 'GATEWAYV6'), h.v6mode ? '' : h.gw6 || ''); put(xc(xc(eng, 'DNS_CLIENT'), 'SERVER_IP'), h.dns);
    const pm = xc(dc, 'PORT_DATA_MAP');
    if (pm) ed.push([pm.s, pm.e, h.dhcp ? `<PORT_DATA_MAP>\n<PORT_DATA_ENTRY>\n<PORT>${d.ports[0].name}</PORT>\n</PORT_DATA_ENTRY>\n</PORT_DATA_MAP>` : '<PORT_DATA_MAP/>']);
  }
  if (d.kind === 'server') {
    const s = d.svc, dns = xc(eng, 'DNS_SERVER'), ds = xc(xc(xc(xc(eng, 'DHCP_SERVERS'), 'ASSOCIATED_PORTS'), 'ASSOCIATED_PORT'), 'DHCP_SERVER');
    put(xc(xc(eng, 'HTTP_SERVER'), 'ENABLED'), s.http.on ? '1' : '0'); put(xc(xc(eng, 'HTTPS_SERVER'), 'HTTPSENABLED'), s.http.https ? '1' : '0');
    put(xc(dns, 'ENABLED'), s.dns.on ? '1' : '0');
    // ponytail: only the on/off flags; TFTP files and syslog entries stay in the session (PT keeps them outside these elements)
    for (const [t, k] of [['NTP_SERVER', 'ntp'], ['SYSLOG_SERVER', 'syslog'], ['TFTP_SERVER', 'tftp']]) put(xc(xc(eng, t), 'ENABLED'), s[k].on ? '1' : '0');
    const acs = xc(eng, 'ACS_SERVER'), au = xc(acs, 'USERS'), ac = xc(acs, 'ACS_CLIENTS'); put(xc(acs, 'ENABLED'), s.aaa.on ? '1' : '0');
    if (au) ed.push([au.s, au.e, '<USERS>\n' + s.aaa.users.map(u => `<USER>\n<NAME>${xesc(u.name)}</NAME>\n<PASSWORD>${xesc(u.pw)}</PASSWORD>\n<DESCRIPTION></DESCRIPTION>\n</USER>`).join('\n') + '\n</USERS>']);
    if (ac) ed.push([ac.s, ac.e, '<ACS_CLIENTS>\n' + s.aaa.clients.map(c => `<CLIENT>\n<HOST_IP>${c.ip}</HOST_IP>\n<KEY>${xesc(c.key)}</KEY>\n<DESCRIPTION>${xesc(c.desc)}</DESCRIPTION>\n<SERVER_TYPE>${c.type}</SERVER_TYPE>\n</CLIENT>`).join('\n') + '\n</ACS_CLIENTS>']);
    const db = xc(dns, 'NAMESERVER-DATABASE');
    if (db) ed.push([db.s, db.e, '<NAMESERVER-DATABASE>\n' + s.dns.recs.map(r => r.raw || `<RESOURCE-RECORD>\n<TYPE>${PT_DNS[r.type][0]}</TYPE>\n<NAME>${xesc(r.name)}</NAME>\n<TTL>86400</TTL>\n<${PT_DNS[r.type][1]}>${xesc(r.data)}</${PT_DNS[r.type][1]}>\n</RESOURCE-RECORD>`).join('\n') + '\n</NAMESERVER-DATABASE>']);
    put(xc(ds, 'ENABLED'), s.dhcp.on ? '1' : '0');
    const pool = xc(xc(ds, 'POOLS'), 'POOL');
    if (pool && isIp(s.dhcp.start) && isIp(s.dhcp.mask)) for (const [k, v] of Object.entries(ptPool(s.dhcp))) put(xc(pool, k), String(v));
    put(ptHttpIndex(x, eng), s.http.page);
  }
  const ws = xc(dev, 'WORKSPACE'), rk = box === PT_RACK;
  if (ws) ed.push([ws.s, ws.e, `<WORKSPACE>\n<LOGICAL>\n<X>${d.x}</X>\n<Y>${d.y}</Y>\n<DEVCLUSTERID>1-1</DEVCLUSTERID>\n<CUSTOM_IMAGE_LOGICAL></CUSTOM_IMAGE_LOGICAL>\n<CUSTOM_IMAGE_PHYSICAL></CUSTOM_IMAGE_PHYSICAL>\n<MEM_ADDR>${ptAddr()}</MEM_ADDR>\n<DEV_ADDR>${addr}</DEV_ADDR>\n</LOGICAL>\n` +
    `<PHYSICAL>${[...PT_PATH, box, node].join(',')}</PHYSICAL>\n<PHYSICAL_CPUR>\n<X_PN>${rk ? 0.15925 : 0.0255}</X_PN>\n<Y_PN>${rk ? 0.04075 : 0.027}</Y_PN>\n<X>${slot}</X>\n<Y>0</Y>\n<SLOT>0</SLOT>\n<SUBSLOT>0</SUBSLOT>\n` +
    `<PARENT_PATH>${PT_PATH.join(',')}</PARENT_PATH>\n<CONTAINER_ID>${box}</CONTAINER_ID>\n<ICP_CONTAINER_SCENE_X>0</ICP_CONTAINER_SCENE_X>\n<ICP_CONTAINER_SCENE_Y>0</ICP_CONTAINER_SCENE_Y>\n<ORIGINAL_DEVICE_UUID>${uuid()}</ORIGINAL_DEVICE_UUID>\n</PHYSICAL_CPUR>\n</WORKSPACE>`]);
  return splice(x, ed);
}
// TEXT element of the server's index.html page
function ptHttpIndex(x, e) {
  for (const c of e ? e.c : []) {
    if (c.n === 'FILE' && xt(x, xc(c, 'NAME')) === 'index.html' && /CHttpPage/.test((xc(c, 'FILE_CONTENT') || {}).a)) return xc(xc(c, 'FILE_CONTENT'), 'TEXT');
    const r = ptHttpIndex(x, c); if (r) return r;
  }
  return null;
}
function ptNodeXml(d, node, slot) {
  const n = d.node || TPL.node[d.model] || TPL.node['2950-24'], t = xc(xmlTree(n), 'NODE'), ed = [];
  ptPut(ed, xc(t, 'X'), String(slot)); ptPut(ed, xc(t, 'Y'), '0'); ptPut(ed, xc(t, 'NAME'), d.name); ptPut(ed, xc(t, 'UUID_STR'), node);
  return splice(n, ed);
}
// whole topology -> PT 9 XML
function ptXml() {
  const ref = new Map(W.devs.map(d => [d.id, d.ref || (d.ref = ptRef())])), addr = new Map(W.devs.map(d => [d.id, ptAddr()])), rack = [], table = [], devs = [];
  for (const d of W.devs) {
    const box = isHost(d) ? PT_TABLE : PT_RACK, list = box === PT_RACK ? rack : table, slot = (box === PT_RACK ? 4 : 0) + 8 * list.length, node = uuid();
    // ponytail: every device sits in one rack/table; PT accepts it, its physical view just stacks them
    list.push(ptNodeXml(d, node, slot)); devs.push(ptDevXml(d, ref.get(d.id), addr.get(d.id), box, node, slot));
  }
  const links = W.links.map(l => {
    const [t, sub] = l.pt || PT_CABLE[l.cable], [A, B] = l.dce === 'b' ? [l.b, l.a] : [l.a, l.b]; // DCE end goes first
    const da = devById(A.dev), db = devById(B.dev), rk = !isHost(da) && !isHost(db);
    return `<LINK>\n<TYPE>${t}</TYPE>\n<CABLE>\n<LENGTH>1</LENGTH>\n<FUNCTIONAL>true</FUNCTIONAL>\n<FROM>${ref.get(A.dev)}</FROM>\n<PORT>${xesc(A.port)}</PORT>\n<TO>${ref.get(B.dev)}</TO>\n<PORT>${xesc(B.port)}</PORT>\n` +
      `<FROM_DEVICE_MEM_ADDR>${addr.get(A.dev)}</FROM_DEVICE_MEM_ADDR>\n<TO_DEVICE_MEM_ADDR>${addr.get(B.dev)}</TO_DEVICE_MEM_ADDR>\n<FROM_PORT_MEM_ADDR>${ptAddr()}</FROM_PORT_MEM_ADDR>\n<TO_PORT_MEM_ADDR>${ptAddr()}</TO_PORT_MEM_ADDR>\n` +
      `<GEO_VIEW_COLOR>${t === 'eFiber' ? '#f7990d' : t === 'eCopper' ? '#6ba72e' : '#000000'}</GEO_VIEW_COLOR>\n<IS_MANAGED_IN_RACK_VIEW>${rk}</IS_MANAGED_IN_RACK_VIEW>\n${sub ? '<TYPE>' + sub + '</TYPE>\n' : ''}</CABLE>\n</LINK>`;
  });
  // function replacements: configs contain "$" (enable secret 5 $1$...)
  return TPL.skel.replace('<!--DEVICES-->', () => devs.join('\n') + '\n').replace('<!--LINKS-->', () => '\n' + links.join('\n') + '\n')
    .replace('<!--RACK-->', () => '\n' + rack.join('\n')).replace('<!--TABLE-->', () => '\n' + table.join('\n'))
    .replace('<COMMAND_LOGS/>', () => W.log.length ? '<COMMAND_LOGS>\n' + W.log.map(e => '<LOG_ENTRY>' + logHex(e) + '</LOG_ENTRY>').join('\n') + '\n</COMMAND_LOGS>' : '<COMMAND_LOGS/>');
}
// LOG_ENTRY = lowercase hex of the UTF-8 fields joined by NUL
const logHex = e => Array.from(new TextEncoder().encode(e.join('\0')), b => b.toString(16).padStart(2, '0')).join('');
const logUnhex = h => new TextDecoder().decode(new Uint8Array((h.match(/[0-9a-f]{2}/gi) || []).map(b => parseInt(b, 16)))).split('\0');
// .pka: the learner's network [0] is replaced, the initial network [1], the answer [2], the checks and the timer stay as they are
function ptActivity() {
  const x = W.src, u = xc(xmlTree(x).c[0], 'PACKETTRACER5');
  // PT loads [0] instead of resetting to [1] only when these are false (what PT itself writes after the first save)
  return splice(x, [[u.s, u.e, ptXml().trim()]]).replace(/<(CLEAN_ACTIVITY|LOAD_INIT_TREE)>true</g, '<$1>false<');
}
const ptExport = () => xmlToPkt(W.src ? ptActivity() : ptXml());

// PT XML (any version, .pkt or .pka) -> W. Returns warnings.
function ptImport(x) {
  const root = xmlTree(x), top = root.c[0], pt = xc(top, 'NETWORK') ? top : xc(top, 'PACKETTRACER5'), net = xc(pt, 'NETWORK'), warn = [];
  if (!net) throw new Error('No network in this file.');
  W.src = top.n === 'PACKETTRACER5_ACTIVITY' ? x : null;
  W.log = xcs(xc(pt, 'COMMAND_LOGS'), 'LOG_ENTRY').map(e => logUnhex(xt(x, e)));
  const nodes = {}; (function idx(e) { for (const c of e.c) { if (c.n === 'NODE') { const u = xc(c, 'UUID_STR'); if (u) nodes[xt(x, u)] = x.slice(c.s, c.e); } idx(c); } })(xc(pt, 'PHYSICALWORKSPACE') || { c: [] });
  W.devs = []; W.links = []; W.nameCnt = {}; usedMacs.clear();
  const byRef = {}, byIdx = [];
  xcs(xc(net, 'DEVICES'), 'DEVICE').forEach(de => {
    const eng = xc(de, 'ENGINE'), ty = xc(eng, 'TYPE'), model = xattr(ty, 'model') || xt(x, ty), lg = xc(xc(de, 'WORKSPACE'), 'LOGICAL');
    if (/Power Distribution/.test(xt(x, ty))) { byIdx.push(null); return; } // the skeleton brings its own
    const d = devFromXml(x.slice(de.s, de.e), MODELS[model] ? model : xt(x, ty), { name: xt(x, xc(eng, 'NAME')), x: +xt(x, xc(lg, 'X')) || 0, y: +xt(x, xc(lg, 'Y')) || 0, keepMac: true });
    d.power = xt(x, xc(eng, 'POWER')) !== 'false';
    const ph = xt(x, xc(xc(de, 'WORKSPACE'), 'PHYSICAL')).split(',').pop(); if (nodes[ph]) d.node = nodes[ph];
    if (!MODELS[model]) warn.push(`${d.name}: ${model || xt(x, ty)} is kept as-is but not simulated.`);
    const lines = n => xcs(xc(eng, n), 'LINE').map(l => xt(x, l)).join('\n');
    if (isIos(d)) {
      d.sn = xt(x, xc(eng, 'SERIALNUMBER')) || d.sn;
      applyConfig(d, lines('RUNNINGCONFIG')); d.cfg.startup = lines('STARTUPCONFIG') || null;
      for (const v of xcs(xc(eng, 'VLANS'), 'VLAN')) { const n = +xattr(v, 'number'); if (n < 1002) d.cfg.vlans[n] = xattr(v, 'name'); }
      const vt = xc(eng, 'VTP'), g = n => xt(x, xc(vt, n));
      if (vt && isSw(d)) d.cfg.vtp = { mode: VTP_MODES[+g('MODE')] || 'server', domain: g('DOMAIN_NAME'), pw: g('PASSWORD'), ver: +g('VERSION') || 1, rev: +g('CONFIG_REVISION') || 0, upd: g('UPDATER_IP') || '0.0.0.0', ts: g('UPDATE_TIMESTAMP') || '0-0-00 00:00:00' };
    }
    if (isHost(d)) {
      const el = (xmlPorts(x, eng).find(p => p.name === d.ports[0].name) || {}).el, g = (e, n) => xt(x, xc(e, n));
      d.host = { ip: g(el, 'IP'), mask: g(el, 'SUBNET'), gw: g(eng, 'GATEWAY') || g(el, 'PORT_GATEWAY'), dns: g(xc(eng, 'DNS_CLIENT'), 'SERVER_IP') || g(el, 'PORT_DNS'), dhcp: g(el, 'PORT_DHCP_ENABLE') === 'true',
        ipv6: (a => a ? g(a, 'ADDRESS') + '/' + g(a, 'PREFIX') : '')(xc(xc(el, 'IPV6_ADDRESSES'), 'IPV6_ADDRESS')), gw6: g(eng, 'GATEWAYV6') || g(el, 'IPV6_PORT_GATEWAY'),
        v6mode: g(el, 'IPV6_ADDRESS_AUTOCONFIG') === 'true' ? 'auto' : g(el, 'IPV6_PORT_DHCP_ENABLED') === 'true' ? 'dhcp' : '' };
      if (d.host.v6mode) d.host.ipv6 = d.host.gw6 = ''; // learned, relearned by converge
      hostSync(d);
      if (d.kind === 'server') {
        const s = d.svc, dns = xc(eng, 'DNS_SERVER'), ds = xc(xc(xc(xc(eng, 'DHCP_SERVERS'), 'ASSOCIATED_PORTS'), 'ASSOCIATED_PORT'), 'DHCP_SERVER'), pool = xc(xc(ds, 'POOLS'), 'POOL');
        s.http.on = g(xc(eng, 'HTTP_SERVER'), 'ENABLED') !== '0'; s.http.https = g(xc(eng, 'HTTPS_SERVER'), 'HTTPSENABLED') !== '0';
        const idx = ptHttpIndex(x, eng); if (idx) s.http.page = xt(x, idx);
        s.dns.on = g(dns, 'ENABLED') === '1';
        for (const [t, k] of [['NTP_SERVER', 'ntp'], ['SYSLOG_SERVER', 'syslog'], ['TFTP_SERVER', 'tftp']]) s[k].on = g(xc(eng, t), 'ENABLED') !== '0';
        const acs = xc(eng, 'ACS_SERVER'); s.aaa = { on: g(acs, 'ENABLED') === '1', clients: xcs(xc(acs, 'ACS_CLIENTS'), 'CLIENT').map(c => ({ ip: g(c, 'HOST_IP'), key: g(c, 'KEY'), desc: g(c, 'DESCRIPTION'), type: g(c, 'SERVER_TYPE') })),
          users: xcs(xc(acs, 'USERS'), 'USER').map(u => ({ name: g(u, 'NAME'), pw: g(u, 'PASSWORD') })) };
        s.dns.recs = xcs(xc(dns, 'NAMESERVER-DATABASE'), 'RESOURCE-RECORD').map(r => { const t = g(r, 'TYPE');
          return t === 'A-REC' ? { name: g(r, 'NAME'), type: 'A', data: g(r, 'IPADDRESS') } : t === 'CNAME' ? { name: g(r, 'NAME'), type: 'CNAME', data: g(r, 'HOSTNAME') } : { name: g(r, 'NAME'), type: t, data: '', raw: x.slice(r.s, r.e) }; });
        if (ds) { s.dhcp.on = g(ds, 'ENABLED') === '1'; }
        if (pool) Object.assign(s.dhcp, { name: g(pool, 'NAME'), gw: g(pool, 'DEFAULT_ROUTER'), dns: g(pool, 'DNS_SERVER'), start: g(pool, 'START_IP'), mask: g(pool, 'MASK'), max: +g(pool, 'MAX_USERS') || 0 });
      }
    }
    W.devs.push(d); byIdx.push(d);
    const r = xt(x, xc(eng, 'SAVE_REF_ID')); if (r) { byRef[r] = d; d.ref = r; }
  });
  const devOf = s => /^save-ref-id/.test(s) ? byRef[s] : byIdx[+s];
  for (const le of xcs(xc(net, 'LINKS'), 'LINK')) {
    const c = xc(le, 'CABLE'), t = xt(x, xc(le, 'TYPE')), sub = xt(x, xc(c, 'TYPE'));
    const da = devOf(xt(x, xc(c, 'FROM'))), db = devOf(xt(x, xc(c, 'TO')));
    if (!da || !db) continue; // link to the power distribution device or a dropped device
    const [pa, pb] = xcs(c, 'PORT').map((p, i) => { const n = xt(x, p), d = i ? db : da; return !portOf(d, n) && portOf(d, n + '0') ? n + '0' : n; }); // PT 5 hosts: "FastEthernet" = FastEthernet0
    const cable = t === 'eCopper' ? { eStraightThrough: 'straight', eCrossOver: 'cross', eRollOver: 'console' }[sub] : t === 'eFiber' ? 'fiber' : /Serial$/.test(t) ? 'serial' : null;
    const dd = xt(x, xc(c, 'DCEDEV')), dce = dd && devOf(dd) === db && da !== db ? 'b' : 'a';
    const ck = [portOf(da, pa), portOf(db, pb)].map(p => p && p.clock);
    const l = cable && addLink(da, pa, db, pb, cable, dce);
    if (typeof l === 'object' && l) { [portOf(da, pa), portOf(db, pb)].forEach((p, i) => { if (p) p.clock = ck[i]; }); continue; } // keep the file's clock rate, no auto 2000000
    // anything sturqnet does not model (coax, octal, phone, IoT links, custom copper) is kept verbatim
    const A = portOf(da, pa), B = portOf(db, pb);
    const k = { id: linkSeq++, a: { dev: da.id, port: pa }, b: { dev: db.id, port: pb }, cable: 'other', pt: [t, sub], dce: /Serial$/.test(t) ? dce : null };
    W.links.push(k); if (A) A.link = k.id; if (B) B.link = k.id;
    if (cable && da.kind !== 'other' && db.kind !== 'other') warn.push(`${da.name} ${pa} - ${db.name} ${pb}: ${l}`);
  }
  if (typeof netChanged === 'function') netChanged();
  return warn;
}
