// Requires playwright and axe-core. Each scan uses fabricated data on the loopback preview.
const assert = require('node:assert/strict');
const axe = require('axe-core');
const {runPreview,addItem} = require('./preview-browser');

runPreview(async ({engine,open}) => {
  const issues = new Map();
  let scanned = 0;
  const themes = (process.env.THEMES || 'dark,garden,coffee,plum').split(',');
  for (const theme of themes) {
    const width = Number(process.env.WIDTH || 390);
    const page = await open('login',{width,theme,axe:axe.source});
    const scan = async view => {
      await page.evaluate(() => document.fonts.ready);
      const results = await page.evaluate(async () => {
        const result = await axe.run(document,{
          runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']},
          resultTypes:['violations']
        });
        return result.violations.map(v => ({id:v.id,nodes:v.nodes.map(n => ({target:n.target.join(' '),detail:n.failureSummary}))}));
      });
      scanned++;
      for (const {id,nodes} of results) {
        const key = id+' in '+view;
        if (!issues.has(key)) issues.set(key,{themes:[],examples:nodes.slice(0,2)});
        issues.get(key).themes.push(theme);
      }
    };
    await scan('login');
    await page.locator('#view-login summary').click();
    await scan('login help');
    await page.goto(new URL('?as=admin&clean=1',page.url()).href);
    await page.locator('#view-home .recent-item').first().waitFor();
    await scan('admin home');
    await page.locator('#bottom-nav [data-view="catalog"]').click();
    await scan('catalog');
    await page.locator('#catalog-container [data-supply-id="markers"]').click();
    await scan('item');
    await page.keyboard.press('Escape');
    await addItem(page,'markers','BORROWING',2);
    await page.locator('#catalog-container [data-supply-id="radio"]').click();
    await scan('special item');
    await page.locator('#special-reason').fill('For the registration table.');
    await page.locator('[data-sheet-action="BORROWING"]').click();
    await page.locator('#cart-icon-btn').click();
    await scan('cart');
    await page.locator('#cart-checkout-btn').click();
    await scan('checkout');
    await page.locator('#bottom-nav [data-view="history"]').click();
    await page.locator('[data-return-id="BR-147"]').waitFor();
    await scan('requests');
    for (const [name,selector] of [
      ['return','[data-return-id="BR-147"]'],
      ['edit','[data-record="BR-147"] [data-record-action="edit"]'],
      ['review','[data-special-review="SR-062"]']
    ]) {
      await page.locator(selector).click();
      await scan(name);
      await page.keyboard.press('Escape');
    }
    await page.locator('#app-header [data-view="settings"]').click();
    await page.locator('.advanced-settings summary').first().click();
    await page.locator('.settings-token-dropdown summary').click();
    await scan('settings');
    await page.locator('#app-header [data-view="help"]').click();
    await page.locator('#view-help summary').first().click();
    await scan('help');
    await page.locator('#bottom-nav [data-view="home"]').click();
    await page.locator('#home-nav-dashboard').click();
    await page.locator('.roster-row').first().waitFor();
    await scan('dashboard');
    await page.locator('#view-all-activity-btn').click();
    await page.locator('#activity-list .activity-row').first().waitFor();
    await scan('activity');
    await page.locator('#bottom-nav [data-view="home"]').click();
    await page.locator('#home-nav-idtracker').click();
    await page.locator('.choice.inventory').click();
    await scan('tracker entry');
    await page.locator('#manualInput').fill('260101');
    await page.locator('#manualInput').press('Enter');
    await page.locator('.log-row.ok').waitFor();
    await page.locator('#savedButton').click();
    await scan('tracker receipts');
    await page.keyboard.press('Escape');
    await page.locator('.change-destination').click();
    await scan('tracker chooser');
    await page.locator('#trackerSettings').click();
    await page.locator('#trackerConnection summary').click();
    await scan('tracker settings');
    await page.locator('#trackerHelp').click();
    await scan('tracker help');
    await page.close();
    console.log(engine,theme,width,scanned,'scans complete');
  }
  if (issues.size) console.log(JSON.stringify(Object.fromEntries(issues),null,2));
  assert.equal(issues.size,0,'axe violations');
}).catch(error => {console.error(error);process.exitCode=1;});
