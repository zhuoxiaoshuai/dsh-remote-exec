/**
 * Fake cordis context for tests: records emitted events, lets a test fire
 * listeners, and exposes the host's `webServer.registerUpgrade` seam backed by
 * a throwaway HTTP server so the terminal protocol mounts exactly like it does
 * in production.
 *
 * Mocks live outside `src/` on purpose: nothing here ships in the plugin
 * package (see `files` in package.json) and nothing in `src/` may import it.
 */
import { createServer } from 'node:http'

export function createContext({ server } = {}) {
  const listeners = new Map()
  const routes = new Map()
  const host = server ?? createServer((_req, res) => { res.writeHead(404); res.end() })
  const ctx = {
    host,
    events: [],
    emit(name, value) {
      ctx.events.push({ name, payload: value })
      for (const fn of listeners.get(name) ?? []) fn(value)
    },
    on(name, fn) {
      const rows = listeners.get(name) ?? new Set()
      rows.add(fn)
      listeners.set(name, rows)
      return () => rows.delete(fn)
    },
    /** Fire one listener set by hand, the way the host would. */
    fire(name, value) {
      for (const fn of listeners.get(name) ?? []) fn(value)
    },
    sessions: { get: () => undefined },
    /** The host's exact/prefix HTTP route registry (no traffic served in tests). */
    webServer: {
      port: 0,
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
      registerUpgrade(route) {
        const handler = (req, socket, head) => route.handler(req, socket, head)
        host.on('upgrade', handler)
        return () => host.off('upgrade', handler)
      },
    },
    /** No authenticated caller in tests: reject nothing, so routes see no rejection. */
    connection: { requestRejection: () => undefined },
    routes,
  }
  return ctx
}

/** Listen on an ephemeral loopback port; returns the port. */
export function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}
