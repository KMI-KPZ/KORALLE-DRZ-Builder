/**
 * Server-sent events over fetch.
 *
 * The browser's EventSource cannot send an Authorization header, so the live stream is
 * read with fetch instead. Like EventSource it reconnects after a dropped connection;
 * `onError` decides whether to keep trying.
 */
export interface StreamHandlers {
  headers: () => Promise<Record<string, string>>
  onMessage: (data: string) => void
  onEvent?: (event: string, data: string) => void
  /** Called when the connection fails or ends. Return false to stop reconnecting. */
  onError: (status: number | null) => boolean | Promise<boolean>
}

export interface StreamHandle {
  close: () => void
}

const RETRY_MS = 2000

/** Splits a text chunk stream into events. Returns the unfinished rest. */
export function parseEvents(buffer: string, emit: (event: string, data: string) => void): string {
  const blocks = buffer.split(/\r?\n\r?\n/)
  const rest = blocks.pop() ?? ''
  for (const block of blocks) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue // comment / keep-alive ping
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (data.length > 0) emit(event, data.join('\n'))
  }
  return rest
}

export function openEventStream(url: string, handlers: StreamHandlers): StreamHandle {
  let closed = false
  let ctrl: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const emit = (event: string, data: string) => {
    if (closed) return
    if (event === 'message') handlers.onMessage(data)
    else handlers.onEvent?.(event, data)
  }

  const retry = async (status: number | null) => {
    if (closed) return
    const again = await handlers.onError(status)
    if (again && !closed) timer = setTimeout(() => void connect(), RETRY_MS)
  }

  const connect = async () => {
    if (closed) return
    ctrl = new AbortController()
    let res: Response
    try {
      res = await fetch(url, {
        headers: { Accept: 'text/event-stream', ...(await handlers.headers()) },
        credentials: 'include',
        cache: 'no-store',
        signal: ctrl.signal,
      })
    } catch {
      await retry(null)
      return
    }
    if (!res.ok || !res.body) {
      await retry(res.status)
      return
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer = parseEvents(buffer + decoder.decode(value, { stream: true }), emit)
      }
    } catch {
      // Connection dropped or closed by us.
    }
    await retry(null)
  }

  void connect()
  return {
    close: () => {
      closed = true
      if (timer) clearTimeout(timer)
      ctrl?.abort()
    },
  }
}
