"""1.12.2026 (Yoni 15:26 "תשתמש בו", 17:20 "3 מאשר"): the Hebrew word list of the Hspell project, as a Bloom filter for the bot's
typing-slip layer. Source: he_IL.dic and he_IL.aff of the LibreOffice dictionaries repository (generated from Hspell 1.4;
copyright 2000-2017 Nadav Har'El and Dan Kenigsberg; GNU AGPL version 3, the word list included). Nothing of Hspell is run:
the two data files are read. The output is a derived word list and is under the same licence.
  python3 -I mkbloom.py <he_IL.dic> <he_IL.aff> <out.bin> <out_prefixes.json>
Format of out.bin: 'HSB1', m (uint32 LE, bits), k (uint32 LE), then m/8 bytes. Hash: FNV-1a 32 over the UTF-16 code units of the
normalised word (final letters as ordinary ones), double hashing with the word + U+0001; the page (heHas) does the same."""
import sys, json, math, struct
dic, aff, out, outp = sys.argv[1:5]
FIN = str.maketrans('ךםןףץ', 'כמנפצ')
HEB = set('אבגדהוזחטיכלמנסעפצקרשת')
def fnv(s):
    h = 0x811c9dc5
    for ch in s:
        h ^= ord(ch); h = (h * 0x01000193) & 0xFFFFFFFF
    return h
words = set()
for i, l in enumerate(open(dic, encoding='utf-8')):
    if i == 0: continue
    w = l.strip().split('/')[0].translate(FIN)
    if len(w) >= 2 and all(c in HEB for c in w): words.add(w)
n = len(words); k = 7; m = int(math.ceil(n * 9.6 / 8.0)) * 8
bits = bytearray(m // 8)
for w in words:
    h1 = fnv(w); h2 = fnv(w + '\u0001') | 1
    for i in range(k):
        x = ((h1 + ((i * h2) & 0xFFFFFFFF)) & 0xFFFFFFFF) % m
        bits[x >> 3] |= 1 << (x & 7)
open(out, 'wb').write(b'HSB1' + struct.pack('<II', m, k) + bytes(bits))
# the particles that may stand before a word (the PFX rules), without the doubled ו that a rule adds before a word in ו
pre = set()
for l in open(aff, encoding='utf-8'):
    f = l.split()
    if len(f) >= 5 and f[0] == 'PFX' and f[2] == '0':
        a = f[3].translate(FIN)
        if '"' in a or "'" in a: continue
        if f[4].startswith('ו[^ו]') and a.endswith('ו'): a = a[:-1]
        if a and all(c in HEB for c in a): pre.add(a)
pre = sorted(pre, key=lambda x: (-len(x), x))
json.dump(pre, open(outp, 'w', encoding='utf-8'), ensure_ascii=False)
def has(w):
    h1 = fnv(w); h2 = fnv(w + '\u0001') | 1
    return all(bits[(((h1 + ((i * h2) & 0xFFFFFFFF)) & 0xFFFFFFFF) % m) >> 3] & (1 << ((((h1 + ((i * h2) & 0xFFFFFFFF)) & 0xFFFFFFFF) % m) & 7)) for i in range(k))
import random; random.seed(7)
fp = sum(has(''.join(random.choice('אבגדהוזחטיכלמנסעפצקרשת') for _ in range(random.randint(5, 9)))) for _ in range(20000)) / 20000
print('words', n, '| bits', m, '| bytes', len(bits) + 12, '| k', k, '| prefixes', len(pre), pre[:12], '| random strings taken for words: %.2f%%' % (fp * 100))
for t in ['ועכשיו', 'אחזור', 'בעיסוק', 'בעיסנק', 'סיענד', 'מילואימ', 'מילואיפ', 'בחיננת', 'סטודנט', 'סטודננט']: print(t, has(t))
