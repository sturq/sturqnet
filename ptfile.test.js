// Twofish-EAX decoder for PT .pkt/.pka, prototype before inlining into index.html
const zlib = require('zlib'), fs = require('fs');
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
module.exports = { twofish, ptUnwrap, ptWrap };
if (require.main === module) {
  const enc = twofish(new Uint8Array(16));
  console.log(Buffer.from(enc(new Uint8Array(16))).toString('hex').toUpperCase(), 'want 9F589F5CF6122C32B6BFEC2F2AE8C35A');
  const f = fs.readFileSync(process.argv[2]), z = ptUnwrap(new Uint8Array(f));
  const xml = zlib.inflateSync(z.subarray(4)).toString('utf8');
  fs.writeFileSync(process.argv[2] + '.xml', xml); console.log(xml.length, xml.slice(0, 200));
  console.log('roundtrip', Buffer.compare(Buffer.from(ptWrap(z)), f) === 0);
}
