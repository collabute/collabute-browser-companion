import assert from "node:assert/strict"
import { afterEach, beforeEach, test } from "node:test"
import { build } from "esbuild"

// AgentConnection, bundled with socket.io-client stubbed out: tests inject `io`.
const { AgentConnection } = await (async () => {
  const result = await build({
    entryPoints: [new URL("../src/agent/connection.ts", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "node20",
    write: false,
    plugins: [
      {
        name: "stub-socket-io",
        setup(b) {
          b.onResolve({ filter: /^socket\.io-client$/ }, () => ({ path: "socket.io-client", namespace: "stub" }))
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export const io = () => { throw new Error('inject io') }",
          }))
        },
      },
    ],
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`)
})()

/** A minimal emitter standing in for a socket.io Socket and its Manager. */
class Emitter {
  handlers = new Map()
  on(event, fn) {
    if (!this.handlers.has(event)) this.handlers.set(event, [])
    this.handlers.get(event).push(fn)
    return this
  }
  fire(event, ...args) {
    for (const fn of this.handlers.get(event) ?? []) fn(...args)
  }
  removeAllListeners() {
    this.handlers.clear()
    return this
  }
}

class FakeSocket extends Emitter {
  connected = false
  emitted = []
  closed = false
  any = []
  io = new Emitter()
  constructor(options) {
    super()
    this.options = options
  }
  onAny(fn) {
    this.any.push(fn)
  }
  offAny() {
    this.any = []
  }
  emit(event, payload) {
    this.emitted.push([event, payload])
  }
  disconnect() {
    this.closed = true
    this.connected = false
  }
  // Test helpers: the server side.
  open() {
    this.connected = true
    this.fire("connect")
  }
  drop() {
    this.connected = false
    this.fire("disconnect", "transport close")
  }
  serverPing() {
    this.io.fire("ping")
  }
  serverSend(event, payload) {
    for (const fn of this.any) fn(event, payload)
    this.fire(event, payload)
  }
}

let clock
let timers
let sockets
let fetchCalls
let ticketStatus
let realFetch
let realSetTimeout
let realClearTimeout

beforeEach(() => {
  clock = 1_000_000
  timers = []
  sockets = []
  fetchCalls = 0
  ticketStatus = 201
  realFetch = globalThis.fetch
  realSetTimeout = globalThis.setTimeout
  realClearTimeout = globalThis.clearTimeout
  globalThis.fetch = async () => {
    fetchCalls += 1
    const status = ticketStatus
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => ({ ticket: `cbt_${"t".repeat(30)}${fetchCalls}` }),
    }
  }
  globalThis.setTimeout = (fn, ms) => {
    const timer = { fn, ms, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearTimeout = (timer) => {
    if (timer) timer.cleared = true
  }
})

afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.setTimeout = realSetTimeout
  globalThis.clearTimeout = realClearTimeout
})

function setup({ execute } = {}) {
  const events = { unpaired: 0, states: [] }
  const connection = new AgentConnection(
    { execute: execute ?? (async (call) => ({ callId: call.callId, ok: true, result: null })) },
    {
      gatewayOrigin: async () => "https://api.example.com",
      credential: async () => "cbc_credential",
      onUnpaired: async () => {
        events.unpaired += 1
      },
      onState: (state) => events.states.push(state),
      io: (url, options) => {
        const socket = new FakeSocket(options)
        sockets.push(socket)
        return socket
      },
      now: () => clock,
      random: () => 0.5, // no jitter
    },
  )
  return { connection, events }
}

const pendingRetries = () => timers.filter((timer) => !timer.cleared)
const flush = () => new Promise((resolve) => setImmediate(resolve))

test("connects with a fresh ticket on its own manager", async () => {
  const { connection } = setup()
  await connection.ensure()
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].options.forceNew, true)
  assert.equal(sockets[0].options.reconnection, false)
  assert.match(sockets[0].options.query.companionTicket, /^cbt_/)
  sockets[0].open()
  assert.equal(connection.current, "online")
})

test("doesn't start a second connect while one is handshaking", async () => {
  const { connection } = setup()
  await Promise.all([connection.ensure(), connection.ensure()])
  clock += 5_000
  await connection.ensure()
  assert.equal(sockets.length, 1)
  assert.equal(fetchCalls, 1)
  // A handshake that never finishes is replaced.
  clock += 20_000
  await connection.ensure()
  assert.equal(sockets.length, 2)
  assert.equal(sockets[0].closed, true)
})

test("keeps a socket the server keeps pinging", async () => {
  const { connection } = setup()
  await connection.ensure()
  sockets[0].open()
  for (let i = 0; i < 5; i += 1) {
    clock += 20_000
    sockets[0].serverPing()
    await connection.ensure()
  }
  assert.equal(sockets.length, 1)
})

test("replaces a socket that went quiet (sleep, Wi-Fi change)", async () => {
  const { connection } = setup()
  await connection.ensure()
  sockets[0].open()
  clock += 51_000
  await connection.ensure()
  assert.equal(sockets.length, 2)
  assert.equal(sockets[0].closed, true)
  assert.equal(fetchCalls, 2)
})

test("any message from the server counts as hearing from it", async () => {
  const { connection } = setup()
  await connection.ensure()
  sockets[0].open()
  clock += 40_000
  sockets[0].serverSend("something", {})
  clock += 40_000
  await connection.ensure()
  assert.equal(sockets.length, 1)
})

test("backs off up to 15s, and resets once connected", async () => {
  ticketStatus = 503
  const { connection, events } = setup()
  const delays = []
  for (let i = 0; i < 6; i += 1) {
    await connection.ensure()
    const retry = pendingRetries().at(-1)
    delays.push(retry.ms)
  }
  assert.deepEqual(delays, [1_000, 2_000, 4_000, 8_000, 15_000, 15_000])
  assert.equal(events.unpaired, 0)

  ticketStatus = 201
  await connection.ensure()
  sockets.at(-1).open()
  sockets.at(-1).drop()
  assert.equal(pendingRetries().at(-1).ms, 1_000)
})

test("a dropped socket retries, and the retry connects", async () => {
  const { connection } = setup()
  await connection.ensure()
  sockets[0].open()
  sockets[0].drop()
  assert.equal(connection.current, "connecting")
  const retry = pendingRetries().at(-1)
  retry.fn()
  await flush()
  assert.equal(sockets.length, 2)
})

test("only a 401 for the ticket unpairs", async () => {
  ticketStatus = 500
  const { connection, events } = setup()
  await connection.ensure()
  assert.equal(events.unpaired, 0)
  assert.equal(pendingRetries().length, 1)

  ticketStatus = 401
  await connection.ensure()
  assert.equal(events.unpaired, 1)
  assert.equal(connection.current, "unpaired")
})

test("network back: retries at once and drops a socket it hasn't heard from", async () => {
  ticketStatus = 503
  const { connection } = setup()
  for (let i = 0; i < 4; i += 1) await connection.ensure()
  ticketStatus = 201
  await connection.reconnectNow()
  assert.equal(sockets.length, 1)
  sockets[0].open()
  clock += 30_000
  await connection.reconnectNow()
  assert.equal(sockets.length, 2)
  assert.equal(sockets[0].closed, true)
})

test("a browser call that throws still answers", async () => {
  const { connection } = setup({
    execute: async () => {
      throw new Error("boom")
    },
  })
  await connection.ensure()
  sockets[0].open()
  sockets[0].serverSend("browser:call", { callId: "call-1", toolCallId: "t", name: "browserRead", arguments: {}, timeoutMs: 1000 })
  await flush()
  assert.deepEqual(sockets[0].emitted, [
    ["browser:result", { callId: "call-1", ok: false, error: { code: "INTERNAL", message: "boom" } }],
  ])
})

test("a connect still holding an old credential can't undo a new pairing", async () => {
  // pair(): a connect with the old credential is waiting on its ticket when
  // the new credential is saved and the line restarted.
  let answerTicket
  globalThis.fetch = () =>
    new Promise((resolve) => {
      answerTicket = resolve
    })
  const { connection, events } = setup()
  const old = connection.ensure()
  await flush()
  connection.disconnect()
  globalThis.fetch = async () => ({ status: 201, ok: true, json: async () => ({ ticket: `cbt_${"n".repeat(30)}` }) })
  await connection.ensure()
  assert.equal(sockets.length, 1)
  // The old credential was revoked by the new pairing: 401, too late.
  answerTicket({ status: 401, ok: false, json: async () => ({}) })
  await old
  await flush()
  assert.equal(events.unpaired, 0)
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].closed, false)
  sockets[0].open()
  assert.equal(connection.current, "online")
})

test("an unpaired credential is reported with the credential that was rejected", async () => {
  ticketStatus = 401
  let rejected
  const connection = new AgentConnection(
    { execute: async () => ({}) },
    {
      gatewayOrigin: async () => "https://api.example.com",
      credential: async () => "cbc_old",
      onUnpaired: async (credential) => {
        rejected = credential
      },
      io: () => {
        throw new Error("no socket expected")
      },
      now: () => clock,
    },
  )
  await connection.ensure()
  assert.equal(rejected, "cbc_old")
})

test("disconnect() stops retrying and goes off", async () => {
  ticketStatus = 503
  const { connection } = setup()
  await connection.ensure()
  connection.disconnect()
  assert.equal(pendingRetries().length, 0)
  assert.equal(connection.current, "off")
})
