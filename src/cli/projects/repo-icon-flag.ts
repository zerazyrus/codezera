import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import {
  faviconUrlFromWebsite,
  sanitizeRepoIcon,
  type RepoIcon
} from '../../shared/repository/appearance/repo-icon'
import { RuntimeClientError } from '../runtime/connection/types'

const ICON_FLAG_FORMS =
  'none, letters:<1-2 chars>, emoji:<emoji>, lucide:<IconName>, favicon:<website> or file:<png|webp path>'

function imageMimeType(bytes: Buffer): 'image/png' | 'image/webp' | null {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
}

function readIconFile(rawPath: string, cwd: string): RepoIcon {
  const path = resolve(cwd, rawPath)
  let bytes: Buffer
  try {
    bytes = readFileSync(path)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cannot read icon file ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  const mime = imageMimeType(bytes)
  if (!mime) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Icon file ${path} must be a PNG or WebP image.`
    )
  }
  return {
    type: 'image',
    src: `data:${mime};base64,${bytes.toString('base64')}`,
    source: 'file',
    label: basename(path)
  }
}

function parseIconCandidate(kind: string, value: string, cwd: string): RepoIcon | null {
  switch (kind) {
    case 'letters':
      return { type: 'letters', text: value }
    case 'emoji':
      return { type: 'emoji', emoji: value }
    case 'lucide':
      return { type: 'lucide', name: value }
    case 'favicon': {
      const src = faviconUrlFromWebsite(value)
      return src ? { type: 'image', src, source: 'favicon', label: value.trim() } : null
    }
    case 'file':
      return readIconFile(value, cwd)
    default:
      return null
  }
}

/** `none` clears the icon so the sidebar falls back to the project's letters. */
export function parseRepoIconFlag(raw: string, cwd: string): RepoIcon | null {
  const trimmed = raw.trim()
  if (trimmed === 'none') {
    return null
  }
  const separator = trimmed.indexOf(':')
  const candidate =
    separator > 0
      ? parseIconCandidate(trimmed.slice(0, separator), trimmed.slice(separator + 1), cwd)
      : null
  const icon = candidate ? sanitizeRepoIcon(candidate) : undefined
  if (!icon) {
    throw new RuntimeClientError(
      'invalid_argument',
      candidate?.type === 'image' && candidate.source === 'file'
        ? '--icon file is too large or not a valid image; shrink it (e.g. `sips -Z 128 logo.png --out icon.png`).'
        : `--icon must be ${ICON_FLAG_FORMS}.`
    )
  }
  return icon
}
