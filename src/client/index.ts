/**
 * Browser entry: register the dictionaries and one General-settings row.
 *
 * The row owns its own value/write surface: `settings.general.item` supplies
 * only the standard slot props, so the component resolves the plugin's config
 * form itself through the required `configForms` service.
 */
import { createElement } from 'react'
import { dictionaries, LOCALE_NS } from './locales.ts'
import { TerminalToolRow } from './row.tsx'
import { COMPAT_MODES, MSYSTEM_SETTINGS, SETTINGS_NAMESPACE, stripMatchingQuotes } from '../shared/protocol.ts'
import { installAssistantLinkCompat } from './chat-links.tsx'
import type { RowConfig } from './store.ts'
import type {
  ConfigFormsLike,
  LocaleLike,
  PluginClientContextLike,
  SettingsScopeLike,
  SlotsServiceLike,
  Translate,
} from './types.ts'

/** The General-list item id and order. */
export const GENERAL_ITEM_ID = 'git-bash'
export const GENERAL_ITEM_ORDER = 60

/** Locale, slots, and the config form service are the DSH 0.3 client dependencies. */
export const inject = ['slots', 'locale', 'configForms']

/** Decode the form section into the row's value shape. */
export function decodeConfig(section: unknown): RowConfig | undefined {
  if (typeof section !== 'object' || section === null || Array.isArray(section)) return undefined
  const record = section as Record<string, unknown>
  return {
    bashPath: typeof record.bashPath === 'string' ? stripMatchingQuotes(record.bashPath) : '',
    msystem: (typeof record.msystem === 'string' && (MSYSTEM_SETTINGS as readonly string[]).includes(record.msystem)
      ? record.msystem
      : 'auto') as RowConfig['msystem'],
    compat: (typeof record.compat === 'string' && (COMPAT_MODES as readonly string[]).includes(record.compat)
      ? record.compat
      : 'auto') as RowConfig['compat'],
  }
}

/** Collect a disposer-shaped return into a callable. */
function asDisposer(value: unknown): () => void {
  return typeof value === 'function' ? value as () => void : () => undefined
}

/** Register the locale dictionaries once. */
function registerLocale(ctx: PluginClientContextLike, locale: LocaleLike | undefined): () => void {
  if (locale === undefined) return () => undefined
  const register = (): (() => void) => {
    const disposers: (() => void)[] = []
    try {
      disposers.push(asDisposer(locale.register(LOCALE_NS, dictionaries)))
    } catch {
      try {
        disposers.push(asDisposer(locale.register(LOCALE_NS, 'zh', dictionaries.zh ?? {})))
        disposers.push(asDisposer(locale.register(LOCALE_NS, 'en', dictionaries.en ?? {})))
      } catch {
        // HMR re-apply: the namespace already exists.
      }
    }
    return () => {
      for (const dispose of disposers) dispose()
    }
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(register, 'dsh-gitbash: dictionaries')
    return () => undefined
  }
  return register()
}

/** Read a client service without letting a missing/early provider break apply. */
function readService<T>(ctx: PluginClientContextLike, name: string): T | undefined {
  try {
    const value = ctx.get(name)
    return value === undefined || value === null ? undefined : value as T
  } catch {
    return undefined
  }
}

/** Client plugin body. */
export function apply(ctx: PluginClientContextLike): void {
  const locale = readService<LocaleLike>(ctx, 'locale')
  registerLocale(ctx, locale)
  const t: Translate = locale?.bind(LOCALE_NS) ?? ((key: string) => key)

  const slots = readService<SlotsServiceLike>(ctx, 'slots')
  if (slots === undefined || slots === null || typeof slots.inject !== 'function') return

  // Assistant Markdown paths are authored before the Host resolver sees them.
  // This wrapper normalizes them at the rendering boundary without changing
  // the shared DSH renderer or requiring an assistant-side prompt convention.
  try {
    const disposeLinkCompat = installAssistantLinkCompat(slots, (message, error) => {
      console.warn(message, error)
    })
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => disposeLinkCompat, 'dsh-gitbash: assistant link paths')
    }
  } catch (error) {
    console.warn('[dsh-gitbash] assistant link path compatibility failed:', error)
  }

  const forms = readService<ConfigFormsLike>(ctx, 'configForms')
  const nativeForm = (): SettingsScopeLike<RowConfig> | undefined => {
    if (forms === undefined || forms === null || typeof forms.get !== 'function') return undefined
    try {
      return forms.get<RowConfig>(SETTINGS_NAMESPACE)
    } catch {
      return undefined
    }
  }

  let seated = false
  let seatDispose: (() => void) | undefined
  let seatedScope: SettingsScopeLike<RowConfig> | undefined
  const noop = (): void => {}
  /** Seat the row and return the disposer that unregisters it. */
  const seatRow = (scope: SettingsScopeLike<RowConfig> | undefined): (() => void) => {
    if (seated && seatedScope === scope) return seatDispose ?? noop
    if (seated) {
      // A provider replacement hands us a new scope; release the old row first.
      const previous = seatDispose
      seatDispose = undefined
      seated = false
      seatedScope = undefined
      previous?.()
    }
    seated = true
    let inner: (() => void) | undefined
    const release = (): void => {
      try {
        inner?.()
      } catch {
        // The slot was already released by a plugin/context teardown.
      }
      if (seatDispose === release) {
        seatDispose = undefined
        seated = false
        seatedScope = undefined
      }
    }
    try {
      const dispose = slots.inject('settings.general.item', () => slots.register(
        { name: 'settings.general.item', id: GENERAL_ITEM_ID, order: GENERAL_ITEM_ORDER, locale: LOCALE_NS },
        () => createElement(TerminalToolRow, { t, scope }),
      ))
      if (typeof dispose === 'function') inner = dispose as () => void
      seatDispose = release
      seatedScope = scope
      return release
    } catch (error) {
      // A duplicate slot id after an HMR re-apply is not fatal; leave the row
      // unseated instead of letting the client plugin throw, but leave a trace
      // so a stale registration is diagnosable.
      console.warn('[dsh-gitbash] settings row registration failed:', error)
      seated = false
      seatedScope = undefined
      return noop
    }
  }
  /** Own a one-shot seat for the plugin lifetime. */
  const seat = (scope: SettingsScopeLike<RowConfig> | undefined): void => {
    const dispose = seatRow(scope)
    if (dispose !== noop && typeof ctx.effect === 'function') {
      try {
        ctx.effect(() => dispose, 'dsh-gitbash: settings row')
      } catch {
        // The row is live; context teardown may still release the slot.
      }
    }
  }

  // `configForms` is a required Cordis dependency: a provider replacement
  // restarts this plugin, disposing this one watch and row before apply runs
  // again with the new service. No second, eager inject callback is needed.
  if (forms !== undefined && typeof forms.whileServed === 'function') {
    let stop: (() => void) | undefined
    try {
      stop = asDisposer(forms.whileServed([SETTINGS_NAMESPACE], () => {
        const servedScope = nativeForm()
        return servedScope === undefined ? noop : seatRow(servedScope)
      }))
    } catch (error) {
      console.warn('[dsh-gitbash] settings namespace watch failed:', error)
    }
    if (stop !== undefined) {
      if (typeof ctx.effect === 'function') {
        try {
          ctx.effect(() => stop, 'dsh-gitbash: settings row watch')
        } catch {
          // The watch is live; context teardown may still release it.
        }
      }
      return
    }
  }

  // Minimal fallback for a configForms-like provider without whileServed.
  const native = nativeForm()
  if (native !== undefined) seat(native)
}

/**
 * Internal controller exports for the Node-side client tests. The Host never
 * consumes these; the browser bundle publishes them alongside `apply`.
 */
export { createRowController, NOTICE_VERSION_OK, NOTICE_VERSION_OK_UNSAVED } from './store.ts'
export { shouldShowNotice } from './row.tsx'
export { createAssistantNodeLinkComponent, installAssistantLinkCompat } from './chat-links.tsx'
