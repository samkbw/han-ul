import type { Message } from './ipc-types'

const imageTypes: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml'
}

export function sentImageType(file: string): string | undefined {
  const extension = /\.([a-z]+)$/i.exec(file)?.[1].toLowerCase()
  return extension && Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined
}

export function sentFileName(file: string): string {
  return file.split(/[\\/]/).at(-1) || file
}

export function presentationFiles(message: Pick<Message, 'provider' | 'activity'>) {
  const { provider, activity } = message
  if (!activity || activity.status === 'failed' || activity.status === 'inProgress') return
  if (provider === 'claude' && activity.name === 'SendUserFile' && !activity.server) {
    const input = activity.input as { files?: unknown; caption?: unknown; display?: unknown } | null
    if (!Array.isArray(input?.files) || !input.files.length ||
        !input.files.every(file => typeof file === 'string' && file.trim())) return
    if (input.display !== undefined && input.display !== 'render' && input.display !== 'attach') return
    return {
      paths: [...new Set<string>(input.files)],
      caption: typeof input.caption === 'string' ? input.caption : undefined,
      inline: input.display !== 'attach'
    }
  }
  if (provider === 'codex' && activity.imagePath && sentImageType(activity.imagePath)) {
    return { paths: [activity.imagePath], caption: undefined, inline: true }
  }
}
