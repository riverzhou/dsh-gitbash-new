/**
 * Make assistant Markdown destinations canonical before DSH's existing
 * renderer resolves them. The public Chat node slot is shadowed by a wrapper
 * that renders the original AssistantNodeView inside a Markdown delegate whose
 * path-taking operations normalize Git Bash / MSYS2 spellings first.
 */
import { createElement, useMemo } from 'react'
import type { ElementType, ReactNode } from 'react'
import { MarkdownDelegateProvider, useMarkdownDelegate } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { normalizeLinkPath } from '../shared/linkpath.ts'
import type { SlotsServiceLike, StoredSlotEntryLike } from './types.ts'

const NODE_SLOT = 'conversation.chat.node'
const ASSISTANT_STEP = 'assistant-step'
const SHADOW_PRIORITY = -1

type ChatNodeProps = Record<string, unknown> & {
  readonly cwd?: unknown
  readonly resolveFilePath?: unknown
  readonly openFile?: unknown
}

type ChatNodeLinkProps = ChatNodeProps & { readonly __original?: ElementType | undefined }

type SlotComponent = (props: unknown) => ReactNode

/** Normalize a string path with the session's cwd; leave other values alone. */
function normalizedPath(path: unknown, cwd: unknown): string | undefined {
  return typeof path === 'string' ? normalizeLinkPath(path, { cwd: typeof cwd === 'string' ? cwd : undefined, windows: true }) : undefined
}

/** Normalize the path inside a Markdown context-menu target. */
function normalizedTarget(target: unknown, cwd: unknown): unknown {
  if (typeof target !== 'object' || target === null) return target
  const record = target as Record<string, unknown>
  if ((record.kind === 'file' || record.kind === 'image') && typeof record.path === 'string') {
    return { ...record, path: normalizedPath(record.path, cwd) }
  }
  return target
}

/** Find the lower-precedence renderer this wrapper shadows. */
function findOriginal(slots: SlotsServiceLike, ours: SlotComponent): StoredSlotEntryLike | undefined {
  const entries = slots.entries?.(NODE_SLOT)
  if (entries === undefined) return undefined
  return entries.find(entry => entry.options?.key === ASSISTANT_STEP && entry.component !== ours)
}

/**
 * Wrapper around the original AssistantNodeView. It forwards every prop and
 * supplies a nested Markdown delegate with canonical path-taking operations.
 * @param props - the slot's composed session and business props.
 * @returns the original renderer inside the normalizing delegate.
 */
export function AssistantNodeLinkPathCompat(props: ChatNodeLinkProps): ReactNode {
  const { __original: original, ...nodeProps } = props
  const delegate = useMarkdownDelegate()
  const cwd = nodeProps.cwd

  const originalImages = delegate.fileImages
  const fileImages = useMemo(() => {
    if (originalImages === undefined) return undefined
    const resolve = originalImages.resolve
    const resourceAddress = originalImages.resourceAddress
    return {
      ...originalImages,
      resolve: (path: string) => resolve(normalizedPath(path, cwd) ?? path),
      ...(resourceAddress === undefined
        ? {}
        : { resourceAddress: (path: string) => resourceAddress(normalizedPath(path, cwd) ?? path) }),
    }
  }, [originalImages, cwd])

  const originalOpenFile = delegate.openFile
  const openFile = useMemo(() => {
    if (originalOpenFile === undefined) return undefined
    return (path: string, options?: { readonly line?: number }): void => {
      originalOpenFile(normalizedPath(path, cwd) ?? path, options)
    }
  }, [originalOpenFile, cwd])

  const originalTrigger = delegate.getTriggerProps
  const getTriggerProps = useMemo(() => {
    if (originalTrigger === undefined) return undefined
    return (target: unknown): unknown => originalTrigger(normalizedTarget(target, cwd))
  }, [originalTrigger, cwd])

  const nextDelegate = useMemo(
    () => ({ ...delegate, fileImages, openFile, getTriggerProps }),
    [delegate, fileImages, openFile, getTriggerProps],
  )

  const resolveFilePath = nodeProps.resolveFilePath
  const openFileProp = nodeProps.openFile
  const forwarded = useMemo<ChatNodeProps>(() => {
    if (typeof resolveFilePath !== 'function' && typeof openFileProp !== 'function') return nodeProps
    return {
      ...nodeProps,
      ...(typeof resolveFilePath === 'function'
        ? {
            resolveFilePath: (path: unknown): unknown => {
              if (typeof path !== 'string') return path
              return (resolveFilePath as (value: string) => unknown)(
                normalizedPath(path, cwd) ?? path,
              )
            },
          }
        : {}),
      ...(typeof openFileProp === 'function'
        ? {
            openFile: (path: unknown, options?: { readonly line?: number }): unknown => {
              if (typeof path !== 'string') return undefined
              return (openFileProp as (value: string, opts?: { readonly line?: number }) => unknown)(
                normalizedPath(path, cwd) ?? path,
                options,
              )
            },
          }
        : {}),
    }
  }, [nodeProps, cwd, resolveFilePath, openFileProp])

  if (original === undefined) return null
  return (
    <MarkdownDelegateProvider {...nextDelegate}>
      {createElement(original, forwarded)}
    </MarkdownDelegateProvider>
  )
}

/** Create the slot entry that wraps whichever assistant-step entry is below it. */
export function createAssistantNodeLinkComponent(slots: SlotsServiceLike): SlotComponent {
  const Component: SlotComponent = (props: unknown): ReactNode => {
    const original = findOriginal(slots, Component)?.component as ElementType | undefined
    if (original === undefined) return null
    return createElement(AssistantNodeLinkPathCompat, {
      ...(props as ChatNodeProps),
      __original: original,
    } as ChatNodeLinkProps)
  }
  return Component
}

/**
 * Install the assistant Markdown compatibility wrapper for the lifetime of the
 * client plugin. It waits for DSH's Chat node slot to be declared and copies
 * the original registration's locale and business-face injection.
 * @param slots - the client slot registry.
 * @param warn - diagnostic sink for a conflicting registration.
 * @returns an idempotent disposer.
 */
export function installAssistantLinkCompat(
  slots: SlotsServiceLike,
  warn: (message: string, error: unknown) => void = () => undefined,
): () => void {
  if (typeof slots.entries !== 'function') return () => undefined
  let disposed = false
  const Component = createAssistantNodeLinkComponent(slots)
  const dispose = slots.inject(NODE_SLOT, () => {
    let alive = true
    let attempts = 0
    let registration: (() => void) | undefined

    const register = (): void => {
      if (!alive || disposed || registration !== undefined) return
      const original = findOriginal(slots, Component)
      if (original === undefined) {
        // The Chat view declares this slot while its own node registrations are
        // still being delivered; a microtask sees them after that notification.
        if (attempts++ < 20) queueMicrotask(register)
        return
      }
      try {
        const result = slots.register({
          name: NODE_SLOT,
          key: ASSISTANT_STEP,
          priority: SHADOW_PRIORITY,
          ...(original.locale === undefined ? {} : { locale: original.locale }),
          ...(original.inject === undefined ? {} : { inject: original.inject }),
          ...(original.store === undefined ? {} : { store: original.store }),
        }, Component)
        registration = typeof result === 'function' ? result as () => void : undefined
        if (registration !== undefined) {
          // Slot declarations are claimed once by the original registration, so
          // a shadowing entry cannot pass `children` to register(). Give the
          // wrapper the same declaration reference; the renderer binds its
          // child `renderSlot` face from entry.children.
          const stored = slots.entries?.(NODE_SLOT)?.find(entry => entry.component === Component)
          if (stored !== undefined && stored.children === undefined) stored.children = original.children
        }
      } catch (error) {
        warn('[dsh-gitbash] assistant link path wrapper registration failed:', error)
      }
    }
    register()
    return () => {
      alive = false
      registration?.()
      registration = undefined
    }
  })
  return () => {
    disposed = true
    if (typeof dispose === 'function') (dispose as () => void)()
  }
}
