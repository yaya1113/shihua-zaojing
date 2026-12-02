import os
import glob
from PIL import Image

src_dir = r'D:\花束\原型截图'
out_dir = r'D:\花束\原型截图-轻量版'
os.makedirs(out_dir, exist_ok=True)

files = sorted(glob.glob(os.path.join(src_dir, '*.png')))
total = 0
for f in files:
    im = Image.open(f).convert('RGB')
    name = os.path.splitext(os.path.basename(f))[0] + '.jpg'
    out = os.path.join(out_dir, name)
    # 逐级降质，直到文件 <= 600KB
    for q in (88, 82, 76, 70, 64, 56):
        im.save(out, 'JPEG', quality=q, optimize=True, progressive=True)
        size = os.path.getsize(out)
        if size <= 600 * 1024:
            break
    total += size
    print(f'{name:34s} {size/1024:7.0f} KB  q={q}')

print(f'\n合计 {total/1048576:.1f} MB -> {out_dir}')
