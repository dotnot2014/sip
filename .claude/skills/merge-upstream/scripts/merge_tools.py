#!/usr/bin/env python3
"""Sip 合并官方更新时的冲突辅助工具（需先 `git checkout --conflict=diff3 <files>`）。

子命令：
  headers <files...>   自动合并只涉及文件头 [INPUT]/[OUTPUT]/[POS] 行的冲突块：
                       取官方行，再把本地相对 base 新增的「。」结尾句子加在前面。
                       本地新增内容不是完整中文句子时保留冲突，交给人工。
  maps <files...>      合并 GEMINI.md / AGENTS.md 模块地图冲突：按「文件名: 」或「目录/ - 」逐行对齐，
                       同样只自动补本地新增的完整句子；本地独有的行追加在后。
  pick <file> <json>   按顺序为剩余冲突块指定处理方式：
                       "ours" | "theirs" | "ot"(本地在前) | "to"(官方在前) | "skip" | {"text": "自定义内容"}
  dupcheck <files...>  检查文件头里是否有被重复拼接的长片段。
  left <files...>      列出仍有冲突块的文件与块数。
"""
import json, re, sys

HDR = re.compile(r'^\s*[*#] \[([A-Z]+)\]: ?(.*)$')


def sentences(s):
    return [x for x in re.split(r'(?<=。)', s) if x.strip()]


def added_sentences(ours, base, theirs):
    """本地相对 base 新增且官方没有的句子；若有非完整句子，返回 None 表示需人工。"""
    bs, out = set(sentences(base)), []
    for x in sentences(ours):
        if x in bs or x in theirs:
            continue
        if not x.endswith('。'):
            return None
        out.append(x)
    return out


def hunks(lines):
    """yield (start, end, ours, base, theirs) for diff3 conflict blocks."""
    i = 0
    while i < len(lines):
        if lines[i].startswith('<<<<<<< '):
            j, o, b, t, cur = i + 1, [], [], [], None
            cur = o
            while not lines[j].startswith('>>>>>>> '):
                if lines[j].startswith('||||||| '):
                    cur = b
                elif lines[j] == '=======':
                    cur = t
                else:
                    cur.append(lines[j])
                j += 1
            yield i, j, o, b, t
            i = j + 1
        else:
            i += 1


def rewrite(path, resolver):
    lines = open(path).read().split('\n')
    out, pos, left = [], 0, 0
    for s, e, o, b, t in list(hunks(lines)):
        out += lines[pos:s]
        res = resolver(o, b, t)
        if res is None:
            out += lines[s:e + 1]
            left += 1
        else:
            out += res
        pos = e + 1
    out += lines[pos:]
    open(path, 'w').write('\n'.join(out))
    return left


def header_resolver(o, b, t):
    if not all(HDR.match(x) for x in o + b + t):
        return None
    tag = lambda x: HDR.match(x).group(1)
    body = lambda x: HDR.match(x).group(2) if x else ''
    od, bd = {tag(x): x for x in o}, {tag(x): x for x in b}
    res = []
    for x in t:
        k = tag(x)
        if k not in od:
            res.append(x)
            continue
        add = added_sentences(body(od[k]), body(bd.get(k)), body(x))
        if add is None:
            return None
        prefix = x[: len(x) - len(body(x))]
        res.append(prefix + ''.join(add) + body(x))
    tkeys = {tag(x) for x in t}
    res += [x for x in o if tag(x) not in tkeys]
    return res


MAPKEY = re.compile(r'^([^ ]+?(?::| -) )(.*)$')


def map_resolver(o, b, t):
    key = lambda x: (MAPKEY.match(x).group(1) if MAPKEY.match(x) else x)
    body = lambda x: (MAPKEY.match(x).group(2) if x and MAPKEY.match(x) else (x or ''))
    od, bd, tk = {key(x): x for x in o}, {key(x): x for x in b}, {key(x) for x in t}
    res = []
    for x in t:
        k = key(x)
        if k in od:
            add = added_sentences(body(od[k]), body(bd.get(k)), body(x))
            if add is None:
                return None
            res.append(k + ''.join(add) + body(x))
        else:
            res.append(x)
    res += [x for x in o if key(x) not in tk and key(x) not in bd]
    return res


def cmd_pick(path, spec):
    choices = iter(json.loads(spec))

    def r(o, b, t):
        c = next(choices)
        if c == 'skip':
            return None
        if isinstance(c, dict):
            return c['text'].split('\n')
        return {'ours': o, 'theirs': t, 'ot': o + t, 'to': t + o}[c]

    print(path, 'left', rewrite(path, r))


def cmd_dupcheck(paths):
    for p in paths:
        for n, l in enumerate(open(p).read().split('\n')[:15], 1):
            m = HDR.match(l)
            if not m:
                continue
            text = m.group(2)
            for k in range(0, max(0, len(text) - 50), 10):
                if text.count(text[k:k + 50]) > 1:
                    print(f'{p}:{n} 重复片段: {text[k:k+50]!r}')
                    break


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == 'headers':
        for p in args:
            print(p, 'left', rewrite(p, header_resolver))
    elif cmd == 'maps':
        for p in args:
            print(p, 'left', rewrite(p, map_resolver))
    elif cmd == 'pick':
        cmd_pick(args[0], args[1])
    elif cmd == 'dupcheck':
        cmd_dupcheck(args)
    elif cmd == 'left':
        for p in args:
            n = open(p).read().count('\n<<<<<<< ') + open(p).read().startswith('<<<<<<< ')
            if n:
                print(n, p)
    else:
        print(__doc__)
        sys.exit(1)


if __name__ == '__main__':
    main()
