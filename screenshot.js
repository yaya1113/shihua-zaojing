const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const url = 'file:///D:/花束/拾花造境-落地页.html';
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  // 等待页面渲染
  await page.waitForTimeout(3000);
  // 截取整页
  await page.screenshot({ path: 'D:/花束/原型设计-拾花造境.png', fullPage: true });
  console.log('整页截图完成');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
