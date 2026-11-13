// ---- util.js: PT file crypto, compression, hashes, IP math, tiny XML reader
function gfMul(a, b, p) { let r = 0; while (b) { if (b & 1) r ^= a; a <<= 1; if (a & 0x100) a ^= p; b >>= 1; } return r; }
const Q = (() => {
  const T = [[[8,1,7,13,6,15,3,2,0,11,5,9,14,12,10,4],[14,12,11,8,1,2,3,5,15,4,10,6,7,0,9,13],[11,10,5,14,6,13,9,0,12,8,15,3,2,4,7,1],[13,7,15,4,1,2,6,14,9,11,3,0,8,5,12,10]],
             [[2,8,11,13,15,7,6,14,3,1,9,4,0,10,12,5],[1,14,2,11,4,12,3,7,6,13,10,5,15,9,0,8],[4,12,7,5,1,6,9,10,0,14,13,8,2,11,3,15],[11,9,5,1,12,3,13,14,6,4,7,15,2,0,8,10]]];
  const ror4 = x => ((x >> 1) | (x << 3)) & 15;
  return T.map(t => Array.from({ length: 256 }, (_, x) => {
    let a = x >> 4, b = x & 15, a1 = a ^ b, b1 = (a ^ ror4(b) ^ (a << 3)) & 15;
    let a2 = t[0][a1], b2 = t[1][b1], a3 = a2 ^ b2, b3 = (a2 ^ ror4(b2) ^ (a2 << 3)) & 15;
    return (t[3][b3] << 4) | t[2][a3];
  }));
})();
const MDS = [[1,0xef,0x5b,0x5b],[0x5b,0xef,0xef,1],[0xef,0x5b,1,0xef],[0xef,1,0xef,0x5b]];
const RS = [[1,0xa4,0x55,0x87,0x5a,0x58,0xdb,0x9e],[0xa4,0x56,0x82,0xf3,0x1e,0xc6,0x68,0xe5],[2,0xa1,0xfc,0xc1,0x47,0xae,0x3d,0x19],[0xa4,0x55,0x87,0x5a,0x58,0xdb,0x9e,3]];
const rol = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
// h() for a 128-bit key (k=2), L = [L0, L1] as byte arrays
function hBytes(y, L) {
  const [q0, q1] = Q;
  return [q1[q0[q0[y[0]] ^ L[1][0]] ^ L[0][0]], q0[q0[q1[y[1]] ^ L[1][1]] ^ L[0][1]],
          q1[q1[q0[y[2]] ^ L[1][2]] ^ L[0][2]], q0[q1[q1[y[3]] ^ L[1][3]] ^ L[0][3]]];
}
const mds = y => { let z = 0; for (let i = 0; i < 4; i++) { let v = 0; for (let j = 0; j < 4; j++) v ^= gfMul(MDS[i][j], y[j], 0x169); z |= v << (8 * i); } return z >>> 0; };
const bytes = w => [w & 255, (w >>> 8) & 255, (w >>> 16) & 255, w >>> 24];
function twofish(key) {
  const M = [0, 1, 2, 3].map(i => key.slice(4 * i, 4 * i + 4));
  const S = [0, 1].map(i => [0, 1, 2, 3].map(r => key.slice(8 * i, 8 * i + 8).reduce((v, m, c) => v ^ gfMul(RS[r][c], m, 0x14d), 0)));
  const K = [];
  for (let i = 0; i < 20; i++) {
    const A = mds(hBytes(bytes(0x01010101 * 2 * i >>> 0), [M[0], M[2]]));
    const B = rol(mds(hBytes(bytes(0x01010101 * (2 * i + 1) >>> 0), [M[1], M[3]])), 8);
    K.push((A + B) >>> 0, rol((A + 2 * B) >>> 0, 9));
  }
  // key-dependent S-boxes folded with the MDS columns
  const SB = [0, 1, 2, 3].map(() => new Uint32Array(256));
  for (let j = 0; j < 4; j++) for (let x = 0; x < 256; x++) { const y = [x, x, x, x]; const o = hBytes(y, [S[1], S[0]]); const v = [0, 0, 0, 0]; v[j] = o[j]; SB[j][x] = mds(v); }
  const g = X => (SB[0][X & 255] ^ SB[1][(X >>> 8) & 255] ^ SB[2][(X >>> 16) & 255] ^ SB[3][X >>> 24]) >>> 0;
  return blk => { // encrypt 16 bytes in place
    const R = [0, 1, 2, 3].map(i => (blk[4 * i] | blk[4 * i + 1] << 8 | blk[4 * i + 2] << 16 | blk[4 * i + 3] << 24) ^ K[i]);
    for (let r = 0; r < 16; r++) {
      const t0 = g(R[0]), t1 = g(rol(R[1] >>> 0, 8));
      const f0 = (t0 + t1 + K[2 * r + 8]) >>> 0, f1 = (t0 + 2 * t1 + K[2 * r + 9]) >>> 0;
      const n0 = (((R[2] ^ f0) >>> 1) | ((R[2] ^ f0) << 31)) >>> 0, n1 = (rol(R[3] >>> 0, 1) ^ f1) >>> 0;
      R[2] = R[0]; R[3] = R[1]; R[0] = n0; R[1] = n1;
    }
    for (let i = 0; i < 4; i++) { const w = (R[(i + 2) % 4] ^ K[i + 4]) >>> 0; blk[4 * i] = w & 255; blk[4 * i + 1] = (w >>> 8) & 255; blk[4 * i + 2] = (w >>> 16) & 255; blk[4 * i + 3] = w >>> 24; }
    return blk;
  };
}
function cmac(E, msg) { // OMAC1
  const dbl = b => { const o = new Uint8Array(16); let c = 0; for (let i = 15; i >= 0; i--) { o[i] = (b[i] << 1 | c) & 255; c = b[i] >> 7; } if (b[0] & 128) o[15] ^= 0x87; return o; };
  const k1 = dbl(E(new Uint8Array(16))), k2 = dbl(k1), n = Math.max(1, Math.ceil(msg.length / 16)), x = new Uint8Array(16);
  for (let b = 0; b < n; b++) {
    const last = b === n - 1, blk = msg.subarray(16 * b, 16 * b + 16);
    for (let i = 0; i < 16; i++) x[i] ^= i < blk.length ? blk[i] : (i === blk.length ? 0x80 : 0);
    if (last) { const k = blk.length === 16 ? k1 : k2; for (let i = 0; i < 16; i++) x[i] ^= k[i]; }
    E(x);
  }
  return x;
}
const omac = (E, t, m) => { const b = new Uint8Array(16 + m.length); b[15] = t; b.set(m, 16); return cmac(E, b); };
// EAX with empty header; returns plaintext or throws on bad tag
function eax(E, nonce, data, decrypt) {
  const N = omac(E, 0, nonce), H = omac(E, 1, new Uint8Array(0));
  const ct = decrypt ? data.subarray(0, data.length - 16) : null;
  const ctr = N.slice(), out = new Uint8Array(decrypt ? ct.length : data.length), src = decrypt ? ct : data;
  for (let o = 0; o < src.length; o += 16) {
    const ks = E(ctr.slice());
    for (let i = 0; i < 16 && o + i < src.length; i++) out[o + i] = src[o + i] ^ ks[i];
    for (let i = 15; i >= 0 && ++ctr[i] === 256; i--) ctr[i] = 0;
  }
  const C = omac(E, 2, decrypt ? ct : out), tag = N.map((v, i) => v ^ H[i] ^ C[i]);
  if (decrypt) { if (tag.some((v, i) => v !== data[ct.length + i])) throw new Error('bad tag'); return out; }
  const r = new Uint8Array(out.length + 16); r.set(out); r.set(tag, out.length); return r;
}
const PT_KEY = new Uint8Array(16).fill(0x89), PT_IV = new Uint8Array(16).fill(0x10);
// .pkt/.pka bytes -> qCompress payload (4-byte BE length + zlib)
function ptUnwrap(inp) {
  const n = inp.length, a = new Uint8Array(n);
  for (let i = 0; i < n; i++) a[i] = inp[n - 1 - i] ^ (((n & 255) * ((1 - i) & 255)) & 255);
  const p = eax(twofish(PT_KEY), PT_IV, a, true);
  for (let i = 0; i < p.length; i++) p[i] ^= (p.length - i) & 255;
  return p;
}
function ptWrap(z) {
  const p = z.slice(); for (let i = 0; i < p.length; i++) p[i] ^= (p.length - i) & 255;
  const a = eax(twofish(PT_KEY), PT_IV, p, false), n = a.length, o = new Uint8Array(n);
  for (let i = 0; i < n; i++) o[n - 1 - i] = a[i] ^ (((n & 255) * ((1 - i) & 255)) & 255);
  return o;
}
async function streamBytes(bytes, ts) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ts)).arrayBuffer()); }
const inflate = b => streamBytes(b, new DecompressionStream('deflate'));
const deflate = b => streamBytes(b, new CompressionStream('deflate'));
const inflateRaw = b => streamBytes(b, new DecompressionStream('deflate-raw'));
// .pkt/.pka bytes -> XML text
async function pktToXml(bytes) {
  let z; try { z = ptUnwrap(bytes); } catch { z = bytes.map((b, i) => b ^ ((bytes.length - i) & 255)); } // PT 5.x files: XOR stage only
  return new TextDecoder().decode(await inflate(z.subarray(4)));
}
// XML text -> .pkt bytes (qCompress framing: 4-byte big-endian length + zlib)
async function xmlToPkt(xml) {
  const raw = new TextEncoder().encode(xml), z = await deflate(raw), q = new Uint8Array(z.length + 4);
  new DataView(q.buffer).setUint32(0, raw.length); q.set(z, 4);
  return ptWrap(q);
}
const b64dec = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

// MD5 + md5crypt (IOS "enable secret 5 $1$...")
function md5(bytes) {
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const n = bytes.length, len = ((n + 8 >> 6) + 1) << 6, m = new Uint8Array(len);
  m.set(bytes); m[n] = 0x80; const dv = new DataView(m.buffer); dv.setUint32(len - 8, n * 8 >>> 0, true); dv.setUint32(len - 4, Math.floor(n / 0x20000000), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let o = 0; o < len; o += 64) {
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + dv.getUint32(o + g * 4, true)) >>> 0; A = D; D = C; C = B;
      const s = S[(i >> 4) * 4 + (i & 3)]; B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16), ov = new DataView(out.buffer);[a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
  return out;
}
function md5crypt(pw, salt = 'mERr') { // PT always uses salt mERr
  const te = s => new TextEncoder().encode(s), cat = (...a) => { const r = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length; } return r; };
  const P = te(pw), Sa = te(salt), alt = md5(cat(P, Sa, P));
  let parts = [P, te('$1$'), Sa];
  for (let i = P.length; i > 0; i -= 16) parts.push(alt.subarray(0, Math.min(16, i)));
  for (let i = P.length; i; i >>= 1) parts.push(i & 1 ? new Uint8Array(1) : P.subarray(0, 1));
  let f = md5(cat(...parts));
  for (let i = 0; i < 1000; i++) {
    const q = [];
    q.push(i & 1 ? P : f); if (i % 3) q.push(Sa); if (i % 7) q.push(P); q.push(i & 1 ? f : P);
    f = md5(cat(...q));
  }
  const it = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let r = ''; const to64 = (v, n) => { while (n--) { r += it[v & 63]; v >>= 6; } };
  [[0, 6, 12], [1, 7, 13], [2, 8, 14], [3, 9, 15], [4, 10, 5]].forEach(([a, b, c]) => to64((f[a] << 16) | (f[b] << 8) | f[c], 4));
  to64(f[11], 2);
  return '$1$' + salt + '$' + r;
}
const T7 = 'dsfd;kfoA,.iyewrkldJKDHSUBsgvca69834ncxv9873254k;fg87';
const type7 = (pw, seed = 8) => String(seed).padStart(2, '0') + [...pw].map((c, i) => (c.charCodeAt(0) ^ T7.charCodeAt((seed + i) % 53)).toString(16).toUpperCase().padStart(2, '0')).join('');
const untype7 = s => { const seed = +s.slice(0, 2); let r = ''; for (let i = 2; i < s.length; i += 2) r += String.fromCharCode(parseInt(s.substr(i, 2), 16) ^ T7.charCodeAt((seed + (i - 2) / 2) % 53)); return r; };

// IPv4 helpers (numbers are unsigned 32-bit)
const ip2n = s => { const p = String(s).split('.'); if (p.length !== 4 || p.some(x => !/^\d{1,3}$/.test(x) || +x > 255)) return null; return p.reduce((a, x) => a * 256 + +x, 0) >>> 0; };
const n2ip = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const N = x => typeof x === 'number' ? x >>> 0 : ip2n(x); // ip as string or number -> uint32
const len2mask = l => l ? (0xffffffff << (32 - l)) >>> 0 : 0;
const mask2len = m => { m = N(m); let l = 0; while (l < 32 && (m << l) & 0x80000000) l++; return len2mask(l) === m ? l : -1; };
const isIp = s => ip2n(s) !== null;
const classMask = ip => n2ip(N(ip) < 0x80000000 ? 0xff000000 : N(ip) < 0xc0000000 ? 0xffff0000 : 0xffffff00);
const netOf = (ip, m) => n2ip((N(ip) & N(m)) >>> 0);
const inNet = (ip, net, m) => ((N(ip) & N(m)) >>> 0) === ((N(net) & N(m)) >>> 0);
// IPv6 helpers (BigInt): "addr" or "addr/len" -> {a, len (null without /len)}; formatted uppercase and compressed like IOS
function ip6p(s) {
  const m = String(s).match(/^([\da-f:]+)(?:\/(\d{1,3}))?$/i); if (!m || +m[2] > 128) return null;
  const [h, t, x] = m[1].split('::'), g = v => v ? v.split(':') : [], a = g(h), b = g(t), z = 8 - a.length - b.length;
  const all = x !== undefined ? null : t === undefined ? a : z < 1 ? null : [...a, ...Array(z).fill('0'), ...b];
  if (!all || all.length !== 8 || all.some(v => !/^[\da-f]{1,4}$/i.test(v))) return null;
  return { a: all.reduce((r, v) => r << 16n | BigInt('0x' + v), 0n), len: m[2] === undefined ? null : +m[2] };
}
function n2ip6(n) {
  const g = Array.from({ length: 8 }, (_, i) => (n >> BigInt(112 - 16 * i) & 0xffffn).toString(16).toUpperCase());
  let bs = -1, bl = 1; // longest run of 2+ zero groups becomes "::"
  for (let i = 0, j; i < 8; i = j + 1) { j = i; if (g[i] !== '0') continue; while (j < 8 && g[j] === '0') j++; if (j - i > bl) { bs = i; bl = j - i; } }
  return bs < 0 ? g.join(':') : g.slice(0, bs).join(':') + '::' + g.slice(bs + bl).join(':');
}
const mask6 = l => ((1n << 128n) - 1n) >> BigInt(128 - l) << BigInt(128 - l);
const in6 = (a, net, l) => ((a ^ net) & mask6(l)) === 0n;

// minimal XML tree with source offsets (s,e = element span; is,ie = inner span)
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
const xc = (e, n) => e && e.c.find(x => x.n === n), xcs = (e, n) => e ? e.c.filter(x => x.n === n) : [];
const xunesc = s => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, k) => ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" })[k] ?? String.fromCharCode(k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : +k.slice(1)));
const xesc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xt = (x, e) => e ? xunesc(x.slice(e.is, e.ie)) : '';
const xattr = (e, k) => { const m = e && e.a.match(new RegExp('\\b' + k + '="([^"]*)"')); return m ? xunesc(m[1]) : null; };
// apply [start,end,replacement] edits to a string
const splice = (s, ed) => { ed.sort((a, b) => b[0] - a[0] || b[1] - a[1]); for (const [a, b, r] of ed) s = s.slice(0, a) + r + s.slice(b); return s; };
const rnd = n => Math.floor(Math.random() * n);
const hex = (n, w) => n.toString(16).toUpperCase().padStart(w, '0');
const uuid = () => '{' + 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => (c === 'x' ? rnd(16) : 8 + rnd(4)).toString(16)) + '}';
