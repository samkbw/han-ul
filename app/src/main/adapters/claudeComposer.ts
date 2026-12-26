import type { ClaudeComposerOptions } from '../../shared/ipc-types'

export function claudeComposerOptions(init: any): ClaudeComposerOptions {
  return {
    ...(Array.isArray(init.agents) ? { agents: init.agents.filter((a: any) => typeof a?.name === 'string' && typeof a.description === 'string').map((a: any) => ({ name: a.name, description: a.description, ...(typeof a.model === 'string' ? { model: a.model } : {}) })) } : {}),
    ...(typeof init.output_style === 'string' ? { outputStyle: init.output_style } : {}),
    ...(Array.isArray(init.available_output_styles) ? { outputStyles: init.available_output_styles.filter((v: unknown) => typeof v === 'string') } : {})
  }
}

export function unsupportedComposerCall(error: unknown): boolean {
  return /unknown (?:request|subtype|control)|unsupported (?:request|subtype|control)|not supported|unrecognized (?:request|subtype)/i.test(String(error))
}
