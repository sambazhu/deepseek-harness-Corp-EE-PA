import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import {
  callback,
  normalizedReplies,
  setupThroughLoader,
  waitFor,
  type WecomHarness,
} from '../../../packages/corp/channel-wecom/tests/fixture.ts'

const CONFIG = fileURLToPath(new URL('./fixture.cordis.yml', import.meta.url))
let active: WecomHarness | undefined

afterEach(async () => {
  await active?.dispose()
  active = undefined
})

it('snapshots assembled WeCom employee verification replies', async () => {
  active = await setupThroughLoader(CONFIG, { bind: false })
  const { socket, server, conversations, principal, ctx } = active
  const pending = await ctx.enterpriseWecomChannels.regenerateVerificationCode(principal)
  socket.send(callback('snapshot-pending', 'snapshot-pending-message'))
  await waitFor(() => server.sent.length === 1)
  socket.send(callback('snapshot-verification', 'snapshot-verification-message', {
    text: { content: `绑定 ${pending.verificationCode!}` },
  }))
  await waitFor(() => server.sent.length === 2)

  expect(conversations.runCalls).toBe(0)
  expect(normalizedReplies(server.sent)).toMatchInlineSnapshot(`
    [
      {
        "body": {
          "msgtype": "stream",
          "stream": {
            "content": "请先在企业员工助理 Web 页面完成机器人验证。",
            "finish": true,
            "id": "<dynamic>",
          },
        },
        "cmd": "aibot_respond_msg",
      },
      {
        "body": {
          "msgtype": "stream",
          "stream": {
            "content": "企业微信机器人绑定成功，现在可以开始使用员工助理。",
            "finish": true,
            "id": "<dynamic>",
          },
        },
        "cmd": "aibot_respond_msg",
      },
    ]
  `)
})

it('snapshots assembled WeCom employee replies', async () => {
  active = await setupThroughLoader(CONFIG)
  const { socket, server, conversations } = active
  socket.send(callback('snapshot-callback', 'snapshot-message'))
  await conversations.entered.promise
  conversations.release.resolve(undefined)
  await waitFor(() => server.sent.filter(frame => frame.cmd === 'aibot_respond_msg'
    && (frame.body?.stream as { finish?: boolean } | undefined)?.finish === true).length === 1)

  expect(normalizedReplies(server.sent)).toMatchInlineSnapshot(`
    [
      {
        "body": {
          "msgtype": "stream",
          "stream": {
            "content": "正在思考中…",
            "finish": false,
            "id": "<dynamic>",
          },
        },
        "cmd": "aibot_respond_msg",
      },
      {
        "body": {
          "msgtype": "stream",
          "stream": {
            "content": "answer:hello",
            "finish": true,
            "id": "<dynamic>",
          },
        },
        "cmd": "aibot_respond_msg",
      },
    ]
  `)
})
