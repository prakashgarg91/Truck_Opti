import re, sys, json
ROOT = 'E:/scratch/truckopti-copy/'
EDITS = json.load(open(sys.argv[1], encoding='utf-8'))
for e in EDITS:
    path = ROOT + e['file']
    raw = open(path, 'rb').read().decode('utf-8')
    crlf = '\r\n' in raw
    text = raw.replace('\r\n', '\n')
    old, new = e['old'], e['new']
    if e.get('regex'):
        found = re.findall(old, text, flags=re.S)
        n = len(found)
        text2 = re.sub(old, lambda m: new, text, flags=re.S)
    else:
        n = text.count(old)
        text2 = text.replace(old, new)
    want = e.get('count', 1)
    if n != want:
        print('FAIL count=%d want=%d file=%s old=%r' % (n, want, e['file'], old[:70]))
        sys.exit(1)
    if crlf:
        text2 = text2.replace('\n', '\r\n')
    open(path, 'wb').write(text2.encode('utf-8'))
    print('ok', n, e['file'], old[:50].replace('\n', ' | '))
print('done')
