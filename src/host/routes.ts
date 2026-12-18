/**
 * `/api/dsh-gitbash/*` routes for the settings row.
 *
 * Writes go through the official config form (the plugin's entry Config), not
 * these routes: `state`/`discover`/`validate` are read-only queries. The
 * physical `/api` carrier owns auth and the login fence.
 */
import type { BashProfile, DiscoveryCache } from './discover.ts'
import { profileFromPath } from './discover.ts'
import type { TerminalToolSettings } from './types.ts'
import type { ConnectionServiceLike, FetchRouteLike, HostContextLike } from './types.ts'
import { ROUTE_DISCOVER, ROUTE_STATE, ROUTE_VALIDATE, SETTINGS_NAMESPACE } from '../shared/protocol.ts'
import type { DiscoverView, StateView, ValidateView } from '../shared/protocol.ts'
import { diag } from './diag.ts'
import type { ReplaceView } from '../shared/protocol.ts'

/** The state the row needs, supplied by the host entry. */
export interface RouteDeps {
  readonly readSettings: () => TerminalToolSettings
  readonly cache: DiscoveryCache
  readonly settingsAvailable: () => boolean
  readonly capability: (bashAvailable: boolean) => StateView['capability']
  readonly lastReplace: () => ReplaceView | undefined
  /** Idempotent retry hook: reconcile pending agents after discovery/state changes. */
  readonly onSync?: () => void
}

/** JSON response. */
function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** Read a JSON body, tolerating an empty or malformed one. */
async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json()
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** Strip the profile to its wire fields (no functions; already plain). */
function toView(profile: BashProfile): BashProfile {
  return profile
}

/** Register the three routes. */
export function registerRoutes(ctx: HostContextLike, deps: RouteDeps): void {
  const attach = (target: HostContextLike): void => {
    const sync = (): void => {
      try {
        deps.onSync?.()
      } catch (error) {
        diag(`routes: onSync failed: ${messageOf(error)}`)
      }
    }
    let connection: ConnectionServiceLike | undefined
    try {
      connection = target.get('connection') as ConnectionServiceLike | undefined
    } catch (error) {
      diag(`routes: ctx.get(connection) failed: ${messageOf(error)}`)
      return
    }
    let register: ((route: FetchRouteLike) => (() => void) | Promise<() => void>) | undefined
    try {
      register = connection?.fetch?.register
    } catch (error) {
      diag(`routes: connection.fetch failed: ${messageOf(error)}`)
      return
    }
    if (connection === undefined || connection === null || typeof register !== 'function') {
      diag('routes: ctx.connection.fetch is not visible')
      return
    }

    const make = (path: string, handler: (body: Record<string, unknown>) => unknown): void => {
      try {
        const dispose = register.call(connection.fetch, {
          path,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request: Request): Promise<Response> => {
            try {
              return json(handler(await readBody(request)))
            } catch (error) {
              diag(`routes: ${path} failed: ${messageOf(error)}`)
              return json({ ok: false, error: messageOf(error) })
            }
          },
        })
        target.effect?.(() => () => {
          if (typeof dispose !== 'function') return
          try {
            const pending = dispose()
            if (pending !== undefined && typeof (pending as Promise<void>).catch === 'function') {
              void (pending as Promise<void>).catch(error => diag(`routes: dispose ${path} failed: ${messageOf(error)}`))
            }
          } catch (error) {
            diag(`routes: dispose ${path} failed: ${messageOf(error)}`)
          }
        }, `dsh-gitbash: route ${path}`)
        diag(`routes: registered ${path}`)
      } catch (error) {
        diag(`routes: register ${path} failed: ${messageOf(error)}`)
      }
    }

    make(ROUTE_STATE, (): StateView => {
      // `/state` must remain instant. Only retry pending agents when the cache
      // already has a snapshot; a cold cache would call ensureBash ->
      // resolveEffectiveProfile -> cache.get() and synchronously scan where/reg.
      let cachedForSync = false
      try {
        cachedForSync = deps.cache.peek() !== undefined
      } catch (error) {
        diag(`routes: cache.peek failed in /state: ${messageOf(error)}`)
      }
      if (cachedForSync) sync()
      const settings = deps.readSettings()
      // Never start a cold synchronous scan inside a request: reuse the startup
      // cache so opening Settings stays instant even if the warm scan failed.
      const cached = deps.cache.peek() ?? {
        candidates: [] as const,
        notes: ['discovery has not completed'],
      }
      const resolved = settings.bashPath.length > 0
        ? profileFromPath(settings.bashPath, settings.msystem, false)
        : cached.recommended !== undefined
          ? { profile: cached.recommended }
          : { problem: cached.notes[0] ?? 'no usable Git Bash / MSYS2 installation found' }
      const lastReplace = deps.lastReplace()
      return {
        ok: true,
        platform: process.platform,
        settingsAvailable: deps.settingsAvailable(),
        bashPath: settings.bashPath,
        msystem: settings.msystem,
        compat: settings.compat,
        ...resolved.profile !== undefined ? { effective: toView(resolved.profile) } : {},
        ...resolved.problem !== undefined ? { problem: resolved.problem } : {},
        candidates: cached.candidates.map(toView),
        ...cached.recommended !== undefined ? { recommended: toView(cached.recommended) } : {},
        capability: deps.capability(resolved.profile !== undefined),
        ...lastReplace !== undefined ? { lastReplace } : {},
        namespace: SETTINGS_NAMESPACE,
      }
    })

    make(ROUTE_DISCOVER, (body): DiscoverView => {
      const savedPath = typeof body.savedPath === 'string' && body.savedPath.length > 0 ? body.savedPath : undefined
      const msystem = typeof body.msystem === 'string' ? body.msystem : undefined
      // Full scan + version probe: this runs only when the user asks.
      const discovered = deps.cache.refresh({
        ...savedPath !== undefined ? { savedPath } : {},
        ...msystem !== undefined ? { msystem: msystem as TerminalToolSettings['msystem'] } : {},
        probe: true,
      })
      sync()
      return {
        ok: true,
        candidates: discovered.candidates.map(toView),
        ...discovered.recommended !== undefined ? { recommended: toView(discovered.recommended) } : {},
        notes: discovered.notes,
      }
    })

    make(ROUTE_VALIDATE, (body): ValidateView => {
      const path = typeof body.path === 'string' ? body.path : ''
      const msystem = typeof body.msystem === 'string' ? body.msystem as TerminalToolSettings['msystem'] : 'auto'
      if (path.trim().length === 0) return { ok: true, problem: 'bashPath is empty' }
      const resolved = profileFromPath(path, msystem, true)
      return resolved.profile !== undefined && resolved.profile.valid
        ? { ok: true, profile: toView(resolved.profile) }
        : { ok: true, problem: resolved.problem ?? resolved.profile?.problem ?? 'invalid bash path' }
    })
  }

  // `connection` may activate after this plugin; wait for it locally without
  // making it a hard dependency of the host row (headless compositions).
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], scoped => attach(scoped))
    return
  }
  attach(ctx)
}

/** One-line error text. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : String(error)
}
