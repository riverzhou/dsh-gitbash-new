/**
 * Structural view of the DSH Web Markdown delegate. The live module is the
 * shared `@deepseek-ai/dsh-client-ui-primitives/client` client bundle; this
 * declaration keeps the plugin's build free of the official package.
 */
declare module '@deepseek-ai/dsh-client-ui-primitives/client' {
  import type { ComponentType, ReactNode } from 'react'

  export interface MarkdownDelegateLike {
    readonly getTriggerProps?: ((target: unknown) => unknown) | undefined
    readonly fileImages?: {
      readonly fileDrag: unknown
      readonly resolve: (path: string) => string | undefined
      readonly resourceAddress?: ((path: string) => string) | undefined
      readonly labels: unknown
    } | undefined
    readonly openExternalLink?: ((href: string) => void) | undefined
    readonly openFile?: ((path: string, options?: { readonly line?: number }) => void) | undefined
    readonly renderCode?: ((fence: unknown) => ReactNode) | undefined
  }

  export interface MarkdownDelegateProviderProps extends MarkdownDelegateLike {
    readonly children?: ReactNode
  }

  export const MarkdownDelegateProvider: ComponentType<MarkdownDelegateProviderProps>
  export function useMarkdownDelegate(): MarkdownDelegateLike
}
