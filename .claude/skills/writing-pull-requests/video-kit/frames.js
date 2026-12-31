// Saves still frames, for checking a video before rendering it: node frames.js <name> <seconds,seconds,...>
const { chromium } = require('playwright');

(async () => {
  const [name, times] = process.argv.slice(2);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('pageerror', (error) => console.log(error.message));
  await page.goto(`file://${process.cwd()}/${name}/index.html`);
  await page.evaluate(() => document.fonts.ready);
  for (const [index, time] of times.split(',').entries()) {
    // The braces matter: returning the timeline from here never finishes.
    await page.evaluate((seconds) => { window.__timelines.main.seek(seconds); }, Number(time));
    await page.waitForTimeout(80);
    await page.screenshot({ path: `${name}/frame-${String(index).padStart(2, '0')}.png` });
  }
  await browser.close();
})();
