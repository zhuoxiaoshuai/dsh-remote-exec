/**
 * Fake cordis context for tests: records emitted events, lets a test fire
 * listeners, and exposes the host's `webServer.registerUpgrade` seam backed by
 * a throwaway HTTP server so the terminal protocol mounts exactly like it does
 * in production.
 *
 * Mocks live outside `src/` on purpose: nothing here ships in the plugin
 * package (see `files` in package.json) and nothing in `src/` may import it.
 *
 * `connection` models the 0.2.x host service (`admit` entry); pass
 * `connection: false` to model a host that does not provide it at all.
 */
import { createServer } from 'node:http'

export function createContext({ server, connection = true, admittedPeer } = {}) {
  const listeners = new Map()
  const routes = new Map()
  const upgradeRoutes = new Map()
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
    /** cordis service lookup: mirrored onto same-named properties, absent services read undefined. */
    get(name) {
      return ctx[name]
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
        upgradeRoutes.set(route.path, route)
        const handler = (req, socket, head) => {
          if (new URL(req.url || '/', 'http://localhost').pathname !== route.path) return
          const policy = route.auth ?? 'required'
          if (policy === 'deny' || policy === 'required' && admittedPeer === undefined) {
            socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
            return
          }
          route.handler(req, socket, head, admittedPeer)
        }
        host.on('upgrade', handler)
        return () => {
          upgradeRoutes.delete(route.path)
          host.off('upgrade', handler)
        }
      },
    },
    routes,
    upgradeRoutes,
  }
  // Default admission: one authenticated owner peer, so routes see no rejection.
  if (connection) ctx.connection = { admit: () => ({ peer: { id: 'test-peer', principal: { kind: 'owner' } } }) }
  return ctx
}

/** Listen on an ephemeral loopback port; returns the port. */
export function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)))
}
