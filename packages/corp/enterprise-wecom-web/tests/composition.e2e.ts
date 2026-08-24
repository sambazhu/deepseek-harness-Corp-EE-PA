import { expect, it } from 'vitest'
import { chromium } from 'playwright'
import { application } from './fixture.ts'

it('renders and submits the employee bot binding flow in a real browser', async () => {
  const { ctx, baseURL } = await application()
  const executablePath = process.env.DSH_PLAYWRIGHT_EXECUTABLE_PATH
  const browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  try {
    const browserContext = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
    await browserContext.addCookies([{ name: 'fixture', value: 'session', url: baseURL }])
    const page = await browserContext.newPage()
    await page.goto(`${baseURL}/corp/wecom`)
    await expect(page.locator('body').ariaSnapshot()).resolves.toMatchInlineSnapshot(`
      "- paragraph:
        - link \"← 返回员工助理\":
          - /url: /
      - heading \"绑定个人企业微信机器人\" [level=1]
      - list:
        - listitem: 在企业微信中创建自己的 AI 机器人，取得 Bot ID 和 Secret。
        - listitem: 在本页保存凭据，系统将建立官方长连接。
        - listitem: 按页面提示私聊机器人并发送一次性验证码，完成员工身份绑定。
      - text: Bot ID
      - textbox \"Bot ID\"
      - text: Secret
      - textbox \"Secret\"
      - button \"保存并连接\""
    `)
    await page.getByLabel('Bot ID').fill('employee-browser-bot')
    await page.getByLabel('Secret').fill('browser-secret')
    await page.getByRole('button', { name: '保存并连接' }).click()
    await page.waitForURL(`${baseURL}/corp/wecom`)
    await expect(page.getByText('绑定 12345678').isVisible()).resolves.toBe(true)
    expect(await page.locator('body').textContent()).not.toContain('browser-secret')
  } finally {
    await browser.close()
    await ctx.fiber.dispose()
  }
})
