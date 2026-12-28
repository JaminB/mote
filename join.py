"""Joins the program's lines with the packet capture of the runner's own adapter."""
import struct, sys

def frames(path):
    d = open(path, 'rb').read()
    if d[:4] == b'\x0a\x0d\x0d\x0a':
        at, res = 0, []
        while at + 12 <= len(d):
            kind, size = struct.unpack_from('<II', d, at)
            if size < 12: break
            if kind == 0x0a0d0d0a: res = []
            if kind == 1:
                unit, o = 1e-6, at + 16
                while o + 4 <= at + size - 4:
                    c, l = struct.unpack_from('<HH', d, o)
                    if c == 0: break
                    if c == 9: v = d[o + 4]; unit = 2.0 ** -(v & 127) if v & 128 else 10.0 ** -v
                    o += 4 + (l + 3) // 4 * 4
                res.append((unit, struct.unpack_from('<H', d, at + 8)[0]))
            if kind == 6:
                i, hi, lo, cap = struct.unpack_from('<IIII', d, at + 8)
                yield ((hi << 32) + lo) * res[i][0] * 1000, res[i][1], i, d[at + 28:at + 28 + cap]
            at += size
    else:
        nano = d[:4] == b'\x4d\x3c\xb2\xa1'
        link, at = struct.unpack_from('<I', d, 20)[0], 24
        while at + 16 <= len(d):
            s, f, cap, _ = struct.unpack_from('<IIII', d, at)
            yield s * 1000 + f / (1e6 if nano else 1e3), link, 0, d[at + 16:at + 16 + cap]
            at += 16 + cap

def ip(link, p):
    if link == 1:
        t, p = p[12:14], p[14:]
        if t not in (b'\x08\x00', b'\x86\xdd'): return None
    if len(p) < 28: return None
    if p[0] >> 4 == 4: h = (p[0] & 15) * 4; proto, dst = p[9], '.'.join(map(str, p[16:20]))
    elif p[0] >> 4 == 6 and len(p) >= 48: h = 40; proto, dst = p[6], p[24:40].hex()
    else: return None
    if proto not in (6, 17) or len(p) < h + 4: return None
    return dst, struct.unpack_from('>H', p, h + 2)[0], p[h:], proto == 6 and len(p) > h + 13 and p[h + 13] & 4 != 0

seen, names, total = [], set(), 0
for t, link, i, p in frames(sys.argv[1]):
    total += 1
    r = ip(link, p)
    if not r: continue
    dst, port, l4, rst = r
    if dst.startswith(('198.51.100.', '203.0.113.', '239.192.', '20010db8')): seen.append((t, port, dst, rst))
    if port == 53:
        at = l4.find(b'gate-lab')
        if at >= 0: names.add((l4[at:at + 34].split(b'\x07')[0].decode('latin1'), 'port 53'))
print(f'capture: {total} frames, {len(seen)} to test networks; names seen leaving by the own adapter: {sorted(names)}')
rows, other = [], []
for l in open(sys.argv[2], encoding='utf-8', errors='replace'):
    l = l.rstrip('\n')
    if l[:2] in ('B|', 'N|', 'D|'): other.append(l)
    if not l.startswith('R|'): continue
    _, scene, step, fam, tie, what, to, res, l0, l1, port, t0, t1 = l.split('|')
    hit = [s[3] for s in seen if s[1] == int(port) and int(t0) - 50 <= s[0] <= int(t1) + 400]
    own = str(hit.count(False)) + (f'+{hit.count(True)}r' if any(hit) else '')
    leak = tie != 'None' and (l1[0] != '0' or own[0] != '0')
    rows.append((scene, step, fam, tie, what, to, res, l0, l1, own, 'LEAK' if leak else ''))
print('leaks of tied sockets:', sum(1 for r in rows if r[-1]), 'of', len(rows))
print('\n| scene | step | family | tie | action | net | result | lab0 | lab1 | own | |\n|' + '---|' * 11)
for r in rows: print('| ' + ' | '.join(map(str, r)) + ' |')
print()
print('\n'.join('- ' + o[2:].replace('|', ' ; ') for o in other))
