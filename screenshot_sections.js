const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');

const sections = [
  { sel: 'section.hero', name: '01-首屏-主视觉', keepSticky: true },
  { sel: '#diy',         name: '02-搭花工坊-DIY' },
  { sel: '#scenes',      name: '03-抄作业专区-场景' },
  { sel: '#shop',        name: '04-本周花市-商品列表' },
  { sel: '#promise',     name: '05-品质承诺' },
  { sel: 'section.band', name: '06-横幅-图文对照' },
  { sel: '#guide',       name: '07-选花指南' },
  { sel: '#about',       name: '08-关于我们' },
  { sel: 'section.cta',  name: '09-结尾行动号召' },
  { sel: 'footer',       name: '10-页脚' },
];

const outDir = 'D:/花束/原型截图';

(async () => {
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
  await page.goto('file:///D:/花束/拾花造境-落地页.html', { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2500);

  // 预滚动，触发懒加载与入场动画
  await page.evaluate(async () => {
    await new Promise((resolve) => {
      let total = 0;
      const timer = setInterval(() => {
        window.scrollBy(0, 500);
        total += 500;
        if (total >= document.body.scrollHeight) { clearInterval(timer); resolve(); }
      }, 50);
    });
  });
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(800);

  // 强制所有入场动画元素可见，避免截图抓到 opacity:0 的中间态
  await page.addStyleTag({
    content: '.rv{opacity:1 !important;transform:none !important;transition:none !important;}',
  });
  await page.waitForTimeout(300);

  for (const s of sections) {
    // 非首屏：取消 sticky 导航，避免浮层遮挡内容
    if (!s.keepSticky) {
      await page.addStyleTag({ content: '.site-nav{position:static !important;}' });
    }

    const el = await page.$(s.sel);
    if (!el) { console.log('跳过（未找到）: ' + s.sel); continue; }
    await el.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);

    const file = path.join(outDir, s.name + '.png');
    await el.screenshot({ path: file });
    const kb = Math.round(fs.statSync(file).size / 1024);
    console.log(`OK  ${s.name}  ${kb}KB`);
  }

  await browser.close();
  console.log('\n全部完成 -> ' + outDir);
})().catch(e => { console.error(e); process.exit(1); });
