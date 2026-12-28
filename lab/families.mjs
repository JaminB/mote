// Size lab: what the bytes are, from `nm -S --size-sort -C` of a program with its symbols.
//   node lab/families.mjs <nm output> [crate for the function list]
import { readFileSync } from 'node:fs'
const [file, own = 'mote_bridge'] = process.argv.slice(2)
const syms = []
for (const l of readFileSync(file, 'utf8').split('\n')) {
  const m = /^[0-9a-f]+ ([0-9a-f]+) (\S) (.+)$/.exec(l)
  if (m) syms.push({ size: parseInt(m[1], 16), kind: 'tTwW'.includes(m[2]) ? 'text' : 'data', name: m[3] })
}
const C = [[/^aws_lc_|^AWS_LC|^OPENSSL_|^CRYPTO_|^EVP_|^EC_|^BN_|^bn_|^RSA_|^ec_|^rsa_|^sha\d|^SHA\d|^aes|^AES|^gcm|^chacha|^ChaCha|^x25519|^ed25519|^ml_kem|^ml_dsa|^mldsa|^mlkem|^p\d{3}_|^ecp_|^md5|^MD5|^k25519|^curve25519|^fiat_|^vpaes|^bsaes|^poly1305|^KeccakF|^Keccak|^SHA3|^kyber|^pqcrystals|^HMAC|^CBS_|^CBB_|^ASN1|^asn1|^X509|^x509|^d2i_|^i2d_|^BIO_|^ERR_|^PKCS|^OBJ_|^kObjects|^DH_|^DSA_|^AEAD|^aead|^EVP|^ecdsa|^ECDSA|^ECDH|^HKDF|^CMAC|^SSHKDF|^KBKDF|^PEM_|^RAND_|^rand_|^jent|^beeu|^rdrand|^abi_test|^cpu|^armv8|^nistz|^ecp_nistz|^p256|^p384|^p521|^secp|^dilithium|^falcon|^sike|^ossl|^lh_|^sk_|^OCSP|^SPAKE|^TRUST_TOKEN|^pmbtoken|^voprf|^CTR_DRBG|^FIPS|^BLAKE2|^RIPEMD|^MD4|^DES_|^RC4|^Camellia|^KEM_|^PQDSA|^HPKE|^NCONF|^CONF_|^SIPHASH|^bcm_|^boringssl|^BORINGSSL/, 'aws-lc (C)'], [/^__|^_|^mem|^str|^f?[a-z]+$/, 'libc and the like']]
const crateOf = n => {
  let s = n
  for (;;) { const t = s.replace(/^(<|&|\*const |\*mut |mut |dyn |\[|\(|impl )/, ''); if (t === s) break; s = t }
  const m = /^([A-Za-z_][A-Za-z0-9_]*)::/.exec(s)
  if (m) return m[1]
  for (const [re, name] of C) if (re.test(n)) return name
  return '(other)'
}
const num = n => n.toLocaleString('en-US').padStart(11)
const cut = s => s.length > 120 ? s.slice(0, 117) + '...' : s
const total = k => syms.filter(s => s.kind === k).reduce((a, s) => a + s.size, 0)
console.log(`symbols: ${syms.length}, text ${num(total('text'))}, data ${num(total('data'))}`)

const crates = new Map()
for (const s of syms) { const c = crateOf(s.name); const e = crates.get(c) || { text: 0, data: 0 }; e[s.kind] += s.size; crates.set(c, e) }
console.log('\n== by crate (first name of the symbol; generic code counts for the crate that wrote it): text, data, sum')
for (const [c, e] of [...crates].sort((a, b) => b[1].text + b[1].data - a[1].text - a[1].data).slice(0, 70)) console.log(`CRATE ${num(e.text)} ${num(e.data)} ${num(e.text + e.data)}  ${c}`)

console.log('\n== largest data')
for (const s of syms.filter(s => s.kind === 'data').sort((a, b) => b.size - a.size).slice(0, 60)) console.log(`DATA ${num(s.size)}  ${cut(s.name)}`)

console.log('\n== largest functions')
for (const s of syms.filter(s => s.kind === 'text').sort((a, b) => b.size - a.size).slice(0, 80)) console.log(`FN ${num(s.size)}  ${cut(s.name)}`)

console.log(`\n== largest functions of ${own}`)
for (const s of syms.filter(s => s.kind === 'text' && crateOf(s.name) === own).sort((a, b) => b.size - a.size).slice(0, 70)) console.log(`OWN ${num(s.size)}  ${cut(s.name)}`)

// one family: the same function for other types. The hash goes, and what stands in <...> becomes _.
const family = n => {
  let s = n.replace(/::h[0-9a-f]{16}$/, '')
  for (;;) { const t = s.replace(/<[^<>]*>/g, '\u0001'); if (t === s) break; s = t }
  return s.replace(/\u0001/g, '<_>')
}
const fams = new Map()
for (const s of syms) if (s.kind === 'text') { const f = family(s.name); const e = fams.get(f) || { n: 0, size: 0 }; e.n++; e.size += s.size; fams.set(f, e) }
console.log('\n== families (copies of one function): bytes, copies')
for (const [f, e] of [...fams].filter(([, e]) => e.n > 1).sort((a, b) => b[1].size - a[1].size).slice(0, 70)) console.log(`FAM ${num(e.size)} ${String(e.n).padStart(5)}  ${cut(f)}`)

const closures = syms.filter(s => s.kind === 'text' && /\{closure|async_fn|async_block/.test(s.name))
console.log(`\nclosures and async bodies: ${closures.length} functions, ${num(closures.reduce((a, s) => a + s.size, 0))} bytes; of ${own}: ${num(closures.filter(s => crateOf(s.name) === own).reduce((a, s) => a + s.size, 0))}`)
