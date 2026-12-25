import puppeteer from 'puppeteer-core'
import assert from 'node:assert/strict'
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
})
try {
  const page = await browser.newPage()
  const calls = []
  page.on('response', (r) => {
    if (r.url().includes('/api/')) console.log(r.status(), r.url())
  })
  page.on('requestfailed', (r) => console.log(new URL(r.url()).hostname, r.failure()))
  page.on('request', (r) => {
    if (r.url().includes('/api/')) calls.push(r.url())
  })
  page.on('pageerror', (e) => console.error(e.message))
  await page.goto(process.argv[2] || 'https://opengptdetect.seniorfish.workers.dev/', {
    waitUntil: 'networkidle2',
  })
  await page.waitForSelector('aside button', { timeout: 4000 })
  const samples = await page.$$('aside button')
  assert.equal(samples.length, 5)
  for (const sample of samples) {
    await sample.click()
    await page.waitForFunction(() => !document.querySelector('#btn-analyze').disabled)
    console.log(await page.$eval('footer', (el) => el.innerText.replaceAll('\n', ' ')))
  }
  assert.equal(calls.length, 1)
  assert(calls[0].endsWith('/health'))
  if (process.env.CHECK_LIVE === '1') {
    await page.click('.cm-content')
    await page.keyboard.down('Control')
    await page.keyboard.press('a')
    await page.keyboard.up('Control')
    await page.keyboard.type('The last train passed just as the street lights came on.')
    page.on('console', (m) => {
      if (m.text().includes('Turnstile')) console.log(m.text().slice(0, 120))
    })
    const response = page.waitForResponse((r) => r.url().endsWith('/api/ppl'), { timeout: 180000 })
    await page.click('#btn-analyze')
    const result = await Promise.race([
      response,
      page
        .waitForFunction(() => !document.querySelector('#btn-analyze').disabled, {
          timeout: 180000,
        })
        .then(() => {
          throw Error('No response before UI reset')
        }),
    ])
    assert.equal(result.status(), 200)
    const data = await result.json()
    assert(data.average_ppl > 0)
    assert.equal(data.token_count, data.token_details.length)
    console.log('Live PPL', data.average_ppl, data.token_count)
  }
} finally {
  await browser.close()
}
