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
