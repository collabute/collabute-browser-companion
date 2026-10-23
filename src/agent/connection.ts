import { io, type Socket } from "socket.io-client"
import type { ChromeExecutor } from "./executor"
import type { ClientToolCall } from "./vendor/types"

const CALL_EVENT = "browser:call"
const RESULT_EVENT = "browser:result"
const MAX_BACKOFF_MS = 60_000

export type ConnectionState = "off" | "connecting" | "online" | "unpaired"

export interface AgentConnectionOptions {
  gatewayOrigin: () => Promise<string>
  credential: () => Promise<string | undefined>
  /** The device credential was rejected: the browser is no longer paired. */
  onUnpaired: () => Promise<void>
  onState?: (state: ConnectionState) => void
}

/**
 * The extension's line to Flow: a socket to the backend that brings browser
 * tool calls in and sends their results back. A WebSocket from an extension
 * can't carry an Authorization header, so each connect trades the device
 * credential for a one-time ticket first.
 *
 * MV3 service workers stay alive while their WebSocket exchanges messages
 * (the server pings every 20s); an alarm restarts the line if Chrome
 * stopped the worker anyway.
 */
export class AgentConnection {
  private socket: Socket | null = null
  private connecting: Promise<void> | null = null
  private backoffMs = 1_000
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private state: ConnectionState = "off"

  constructor(
    private readonly executor: ChromeExecutor,
    private readonly options: AgentConnectionOptions,
  ) {}

  get current(): ConnectionState {
    return this.state
  }

  /** Connects if paired and not already online. Safe to call often. */
  ensure(): Promise<void> {
    if (this.socket?.connected) return Promise.resolve()
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  disconnect(): void {
    clearTimeout(this.retryTimer)
    this.socket?.removeAllListeners()
    this.socket?.disconnect()
    this.socket = null
    this.setState("off")
  }

  private async connect(): Promise<void> {
    const credential = await this.options.credential()
    if (!credential) {
      this.setState("unpaired")
      return
    }
    this.setState("connecting")
    const origin = await this.options.gatewayOrigin()
    let ticket: string
    try {
      const response = await fetch(`${origin}/api/browser-companion/agent/socket-ticket`, {
        method: "POST",
        headers: { authorization: `Bearer ${credential}` },
      })
      if (response.status === 401) {
        await this.options.onUnpaired()
        this.setState("unpaired")
        return
      }
      if (!response.ok) throw new Error(`ticket ${response.status}`)
      const body = (await response.json()) as { ticket?: unknown }
      if (typeof body.ticket !== "string") throw new Error("ticket missing")
      ticket = body.ticket
    } catch (error) {
      console.warn("[Flow] Couldn't get a socket ticket", error)
      this.retryLater()
      return
    }

    this.socket?.removeAllListeners()
    this.socket?.disconnect()
    const socket = io(`${origin}/ws`, {
      path: "/socket.io",
      transports: ["websocket"],
      query: { companionTicket: ticket },
      // Each connect needs a fresh ticket, so reconnects go through connect().
      reconnection: false,
    })
    this.socket = socket
    socket.on("connect", () => {
      this.backoffMs = 1_000
      this.setState("online")
    })
    socket.on("disconnect", () => {
      if (this.socket !== socket) return
      this.setState("connecting")
      this.retryLater()
    })
    socket.on("connect_error", (error) => {
      if (this.socket !== socket) return
      console.warn("[Flow] Socket couldn't connect", error.message)
      this.retryLater()
    })
    socket.on(CALL_EVENT, (call: ClientToolCall) => {
      void this.executor.execute(call).then((result) => {
        socket.emit(RESULT_EVENT, result)
      })
    })
  }

  private retryLater(): void {
    clearTimeout(this.retryTimer)
    const delay = this.backoffMs
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS)
    this.retryTimer = setTimeout(() => void this.ensure(), delay)
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return
    this.state = state
    this.options.onState?.(state)
  }
}
