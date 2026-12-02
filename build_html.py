# -*- coding: utf-8 -*-
"""极简 Markdown -> HTML 转换（针对本 PRD 文档格式定制）"""
import re
import html
import io
import os

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "拾花造境-PRD.md")
DST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "拾花造境-PRD.html")

CSS = """
:root{
  --bg:#fbf9f7; --panel:#ffffff; --ink:#2c2622; --muted:#7a6f66;
  --line:#ece5df; --accent:#b8635a; --accent-soft:#f6e9e6; --green:#5c8a6b;
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);
  font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  font-size:15px;line-height:1.85;}
.wrap{max-width:920px;margin:0 auto;padding:48px 28px 96px;}
h1{font-size:30px;line-height:1.4;margin:0 0 8px;letter-spacing:.5px}
h2{font-size:21px;margin:52px 0 16px;padding-bottom:10px;border-bottom:2px solid var(--line);}
h3{font-size:17px;margin:32px 0 12px;color:var(--accent)}
p{margin:12px 0}
hr{border:0;border-top:1px dashed var(--line);margin:36px 0}
table{border-collapse:collapse;width:100%;margin:18px 0;font-size:14px;background:var(--panel);
  border-radius:8px;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.04)}
th{background:var(--accent-soft);color:#7a3b34;text-align:left;padding:10px 12px;font-weight:600;
  border-bottom:1px solid var(--line);white-space:nowrap}
td{padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
tr:last-child td{border-bottom:none}
code{background:#f2ece7;padding:2px 6px;border-radius:4px;font-size:13px;
  font-family:"SFMono-Regular",Consolas,Menlo,monospace}
pre{background:#f7f2ee;border:1px solid var(--line);border-radius:8px;padding:14px 16px;overflow-x:auto}
pre code{background:none;padding:0}
ul,ol{padding-left:22px;margin:12px 0}
li{margin:6px 0}
blockquote{border-left:3px solid var(--accent);background:var(--accent-soft);
  margin:16px 0;padding:10px 16px;border-radius:0 6px 6px 0;color:#6b3f39}
blockquote p{margin:8px 0}
blockquote table{margin:10px 0;background:#fff}
blockquote th{background:var(--accent-soft)}
blockquote strong{color:#7a3b34}
strong{color:#1f1a16}
.meta{color:var(--muted);font-size:13px;margin-bottom:28px}
.toc{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:18px 22px;margin:28px 0 8px}
.toc a{color:var(--accent);text-decoration:none;font-size:14px;display:inline-block;margin:4px 18px 4px 0}
.toc a:hover{text-decoration:underline}
.foot{margin-top:56px;color:var(--muted);font-size:13px;text-align:center}
"""


def inline(t):
    t = html.escape(t, quote=False)
    t = re.sub(r'`([^`]+)`', r'<code>\1</code>', t)
    t = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', t)
    return t


def convert(md):
    lines = md.split('\n')
    out, i = [], 0
    while i < len(lines):
        line = lines[i]
        s = line.strip()

        if s.startswith('```'):
            i += 1
            buf = []
            while i < len(lines) and not lines[i].strip().startswith('```'):
                buf.append(html.escape(lines[i]))
                i += 1
            out.append('<pre><code>' + '\n'.join(buf) + '</code></pre>')
            i += 1
            continue

        if s.startswith('>'):
            out.append('<blockquote>')
            while i < len(lines) and lines[i].strip().startswith('>'):
                inner = re.sub(r'^>\s?', '', lines[i].strip())
                s2 = inner.strip()
                if s2.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:|-]+\|$', lines[i + 1].strip().lstrip('>').strip()):
                    header = [c.strip() for c in s2.strip('|').split('|')]
                    i += 2
                    rows = []
                    while i < len(lines) and lines[i].strip().startswith('>') and lines[i].strip().lstrip('>').strip().startswith('|'):
                        rows.append([c.strip() for c in re.sub(r'^>\s?', '', lines[i].strip()).strip('|').split('|')])
                        i += 1
                    out.append('<table><thead><tr>%s</tr></thead><tbody>' % ''.join('<th>%s</th>' % inline(c) for c in header))
                    for r in rows:
                        out.append('<tr>%s</tr>' % ''.join('<td>%s</td>' % inline(c) for c in r))
                    out.append('</tbody></table>')
                    continue
                if s2:
                    out.append('<p>%s</p>' % inline(s2))
                i += 1
            out.append('</blockquote>')
            continue

        if s.startswith('|') and i + 1 < len(lines) and re.match(r'^\|[\s:|-]+\|$', lines[i + 1].strip()):
            header = [c.strip() for c in s.strip('|').split('|')]
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            out.append('<table><thead><tr>' + ''.join('<th>%s</th>' % inline(c) for c in header) + '</tr></thead><tbody>')
            for r in rows:
                out.append('<tr>' + ''.join('<td>%s</td>' % inline(c) for c in r) + '</tr>')
            out.append('</tbody></table>')
            continue

        if s.startswith('#'):
            lv = len(s) - len(s.lstrip('#'))
            text = inline(s.lstrip('#').strip())
            if lv == 1:
                out.append('<h1>%s</h1><div class="meta">产品需求文档 · V1.0 · 2026-09-07 · 待评审</div>' % text)
            else:
                tag = 'h%d' % min(lv, 6)
                out.append('<%s>%s</%s>' % (tag, text, tag))
            i += 1
            continue

        if re.match(r'^(---|\*\*\*)$', s):
            out.append('<hr>')
            i += 1
            continue

        if re.match(r'^\d+\.\s', s):
            out.append('<ol>')
            while i < len(lines) and re.match(r'^\d+\.\s', lines[i].strip()):
                out.append('<li>%s</li>' % inline(re.sub(r'^\d+\.\s', '', lines[i].strip())))
                i += 1
            out.append('</ol>')
            continue

        if s.startswith('- ') or s.startswith('* '):
            out.append('<ul>')
            while i < len(lines) and (lines[i].strip().startswith('- ') or lines[i].strip().startswith('* ')):
                out.append('<li>%s</li>' % inline(lines[i].strip()[2:]))
                i += 1
            out.append('</ul>')
            continue

        if s:
            out.append('<p>%s</p>' % inline(s))
        i += 1
    return '\n'.join(out)


with io.open(SRC, encoding='utf-8') as f:
    md = f.read()

body = convert(md)

# 生成目录
anchors = []
for m in re.finditer(r'^## (.+)$', md, re.M):
    title = m.group(1).strip()
    aid = 'sec-%d' % len(anchors)
    anchors.append((aid, title))
# 给 h2 加 id
idx = [0]


def add_id(mo):
    aid = anchors[idx[0]][0]
    idx[0] += 1
    return '<h2 id="%s">%s</h2>' % (aid, inline(mo.group(1).strip()))


body = re.sub(r'^## (.+)$', add_id, body, flags=re.M)

toc = '<div class="toc"><strong style="color:#7a3b34">目录</strong><br>' + \
      ''.join('<a href="#%s">%s</a>' % (a, html.escape(t)) for a, t in anchors) + '</div>'

# 把目录插入到第一个 h2 之前
body = body.replace('<h2 id="sec-0">', toc + '\n<h2 id="sec-0">', 1)

page = u"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>拾花造境 · PRD</title><style>%s</style></head>
<body><div class="wrap">%s<div class="foot">拾花造境 · 产品需求文档 V1.0</div></div></body></html>
""" % (CSS, body)

with io.open(DST, 'w', encoding='utf-8') as f:
    f.write(page)

print('OK ->', DST)
