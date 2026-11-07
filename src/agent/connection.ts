import { io as socketIo, type Socket } from "socket.io-client"
import type { ChromeExecutor } from "./executor"
import type { ClientToolCall, ClientToolResult } from "./vendor/types"

const CALL_EVENT = "browser:call"
const RESULT_EVENT = "browser:result"
const MIN_BACKOFF_MS = 1_000
/** Below the server's 60s presence window, so a blip never reads as "closed". */
const MAX_BACKOFF_MS = 15_000
/** The server pings every 20s; this long without a word means the line is dead. */
const QUIET_LIMIT_MS = 50_000
/** A socket still handshaking after this long has failed. */
const HANDSHAKE_LIMIT_MS = 20_000
/** Heard from this recently: the network coming back didn't break this socket. */
const FRESH_MS = 25_000

export type ConnectionState = "off" | "connecting" | "online" | "unpaired"

export interface AgentConnectionOptions {
  gatewayOrigin: () => Promise<string>
  credential: () => Promise<string | undefined>
  /**
   * This device credential was rejected: the browser is no longer paired.
   * Forget it only if it's still the stored one (a new pairing may have
   * replaced it meanwhile).
   */
  onUnpaired: (credential: string) => Promise<void>
  onState?: (state: ConnectionState) => void
  /** Tests only. */
  io?: typeof socketIo
  now?: () => number
  random?: () => number
}

/**
 * The extension's line to Flow: a socket to the backend that brings browser
 * tool calls in and sends their results back. A WebSocket from an extension
 * can't carry an Authorization header, so each connect trades the device
 * credential for a one-time ticket first.
 *
 * MV3 service workers stay alive while their WebSocket exchanges messages
 * (the server pings every 20s); an alarm calls ensure() every 30s, which
 * restarts the line if Chrome stopped the worker anyway, and replaces a
 * socket that went quiet (sleep, Wi-Fi change) instead of waiting ~65s for
 * socket.io to notice.
 */
export class AgentConnection {
  private socket: Socket | null = null
  private socketStartedAt = 0
  private lastHeardAt = 0
  private connecting: Promise<void> | null = null
  /** Bumped by disconnect(): a connect from before it gives up. */
  private generation = 0
  private backoffMs = MIN_BACKOFF_MS
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private state: ConnectionState = "off"

  constructor(
    private readonly executor: Pick<ChromeExecutor, "execute">,
    private readonly options: AgentConnectionOptions,
  ) {}

  get current(): ConnectionState {
    return this.state
  }

  /**
   * Connects if paired and not already online. Safe to call often: a healthy
   * or still-handshaking socket is left alone, a quiet one is replaced.
   */
  ensure(): Promise<void> {
    if (this.connecting) return this.connecting
    const socket = this.socket
    if (socket) {
      const now = this.now()
      if (socket.connected) {
        if (now - this.lastHeardAt <= QUIET_LIMIT_MS) return Promise.resolve()
        console.warn("[Flow] Socket went quiet, reconnecting")
        this.dropSocket()
      } else if (now - this.socketStartedAt < HANDSHAKE_LIMIT_MS) {
        return Promise.resolve()
      } else {
        this.dropSocket()
      }
    }
    clearTimeout(this.retryTimer)
    const connecting = this.connect(this.generation).finally(() => {
      if (this.connecting === connecting) this.connecting = null
    })
    this.connecting = connecting
    return connecting
  }

  /** The network is back: retry at once instead of waiting out the backoff. */
  reconnectNow(): Promise<void> {
    this.backoffMs = MIN_BACKOFF_MS
    if (this.socket && !(this.socket.connected && this.now() - this.lastHeardAt <= FRESH_MS)) {
      this.dropSocket()
    }
    return this.ensure()
  }

  /** Stops, including a connect that's under way (e.g. with an old credential). */
  disconnect(): void {
    this.generation += 1
    this.connecting = null
    clearTimeout(this.retryTimer)
    this.dropSocket()
    this.setState("off")
  }

  private dropSocket(): void {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    socket.io.removeAllListeners()
    socket.removeAllListeners()
    socket.offAny()
    socket.disconnect()
  }

  private async connect(generation: number): Promise<void> {
    const stale = () => generation !== this.generation
    const credential = await this.options.credential()
    if (stale()) return
    if (!credential) {
      this.setState("unpaired")
      return
    }
    this.setState("connecting")
    const origin = await this.options.gatewayOrigin()
    if (stale()) return
    let ticket: string
    try {
      const response = await fetch(`${origin}/api/browser-companion/agent/socket-ticket`, {
        method: "POST",
        headers: { authorization: `Bearer ${credential}` },
      })
      if (stale()) return
      if (response.status === 401) {
        // Only a rejected credential means unpaired; anything else is a blip.
        await this.options.onUnpaired(credential)
        if (!stale()) this.setState("unpaired")
        return
      }
      if (!response.ok) throw new Error(`ticket ${response.status}`)
      const body = (await response.json()) as { ticket?: unknown }
      if (typeof body.ticket !== "string") throw new Error("ticket missing")
      ticket = body.ticket
    } catch (error) {
      if (stale()) return
      console.warn("[Flow] Couldn't get a socket ticket", error)
      this.retryLater()
      return
    }
    if (stale()) return

    this.dropSocket()
    const io = this.options.io ?? socketIo
    const socket = io(`${origin}/ws`, {
      path: "/socket.io",
      transports: ["websocket"],
      query: { companionTicket: ticket },
      // Each connect needs a fresh ticket, so reconnects go through connect(),
      // and each gets its own manager (never one holding a spent ticket).
      reconnection: false,
      forceNew: true,
      timeout: HANDSHAKE_LIMIT_MS,
    })
    this.socket = socket
    this.socketStartedAt = this.now()
    this.lastHeardAt = this.socketStartedAt
    const heard = () => {
      if (this.socket === socket) this.lastHeardAt = this.now()
    }
    socket.io.on("ping", heard)
    socket.onAny(heard)
    socket.on("connect", () => {
      if (this.socket !== socket) return
      heard()
      this.backoffMs = MIN_BACKOFF_MS
      this.setState("online")
    })
    socket.on("disconnect", () => {
      if (this.socket !== socket) return
      this.setState("connecting")
      this.retryLater()
    })
    socket.on("connect_error", (error: Error) => {
      if (this.socket !== socket) return
      console.warn("[Flow] Socket couldn't connect", error.message)
      this.setState("connecting")
      this.retryLater()
    })
    socket.on(CALL_EVENT, (call: ClientToolCall) => {
      void this.run(call).then((result) => socket.emit(RESULT_EVENT, result))
    })
  }

  /** Always answers, so the server never waits out its timeout on a crash. */
  private async run(call: ClientToolCall): Promise<ClientToolResult> {
    try {
      return await this.executor.execute(call)
    } catch (error) {
      return {
        callId: call?.callId,
        ok: false,
        error: { code: "INTERNAL", message: error instanceof Error ? error.message : String(error) },
      }
    }
  }

  private retryLater(): void {
    clearTimeout(this.retryTimer)
    // Drop a failed socket now, so ensure() connects instead of waiting on it.
    if (this.socket && !this.socket.connected) this.dropSocket()
    const jitter = 0.8 + (this.options.random ?? Math.random)() * 0.4
    const delay = Math.round(this.backoffMs * jitter)
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS)
    this.retryTimer = setTimeout(() => void this.ensure(), delay)
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return
    this.state = state
    this.options.onState?.(state)
  }
}
