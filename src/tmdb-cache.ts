const metadataPath = '@data/tmdb-metadata-v1.json'
const metadataLifetime = 7 * 24 * 60 * 60 * 1000
const maxImageBytes = 12 * 1024 * 1024
const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

export const thumbnailUrl = /^https:\/\/image\.tmdb\.org\/t\/p\/w185\/[a-zA-Z0-9_-]+\.(jpg|png)$/
const imageUrl =
  /^https:\/\/image\.tmdb\.org\/t\/p\/(w185|w780|original)\/([a-zA-Z0-9_-]+\.(jpg|png))$/

export interface TmdbMatch {
  expiresAt: number
  id?: number
  poster: string | null
  title?: string
}

export interface TmdbEpisode {
  expiresAt: number
  image?: string
  title?: string
}

export function tmdbExpiry() {
  return Date.now() + metadataLifetime
}

function isFresh(value: unknown): value is { expiresAt: number; title?: string } {
  return (
    !!value &&
    typeof value === 'object' &&
    'expiresAt' in value &&
    typeof value.expiresAt === 'number' &&
    value.expiresAt > Date.now() &&
    (!('title' in value) || typeof value.title === 'string')
  )
}

function readEntries<T>(entries: unknown, valid: (value: unknown) => value is T) {
  return new Map<string, T>(
    Array.isArray(entries)
      ? entries.filter(
          (entry): entry is [string, T] =>
            Array.isArray(entry) && typeof entry[0] === 'string' && valid(entry[1])
        )
      : []
  )
}

export function readTmdbMetadata() {
  let saved: { posters?: unknown; episodes?: unknown } | undefined
  try {
    if (iina.file?.exists(metadataPath)) saved = JSON.parse(iina.file.read(metadataPath, {}))
  } catch (_) {
    // Treat unreadable metadata as a cache miss.
  }
  return {
    posterCache: readEntries(
      saved?.posters,
      (value): value is TmdbMatch =>
        isFresh(value) &&
        'poster' in value &&
        (value.poster === null ||
          (typeof value.poster === 'string' && thumbnailUrl.test(value.poster))) &&
        (!('id' in value) ||
          (typeof value.id === 'number' && Number.isInteger(value.id) && value.id > 0))
    ),
    episodeCache: readEntries(
      saved?.episodes,
      (value): value is TmdbEpisode =>
        isFresh(value) &&
        (!('image' in value) || (typeof value.image === 'string' && thumbnailUrl.test(value.image)))
    ),
  }
}

export function writeTmdbMetadata(
  posters: Map<string, TmdbMatch>,
  episodes: Map<string, TmdbEpisode>
) {
  try {
    if (!iina.file) return false
    iina.file.write(
      metadataPath,
      JSON.stringify({ posters: [...posters], episodes: [...episodes] })
    )
    return true
  } catch (_) {
    return false
  }
}

function readImage(path: string, png: boolean) {
  if (!iina.file?.exists(path)) return
  const handle = iina.file.handle(path, 'read')
  if (!handle) return
  try {
    const bytes = handle.read(maxImageBytes + 1)
    if (!bytes || bytes.length > maxImageBytes) return
    // Check the header and end marker before passing the bytes to the web view.
    const valid = png
      ? bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[bytes.length - 8] === 0x49 &&
        bytes[bytes.length - 7] === 0x45 &&
        bytes[bytes.length - 6] === 0x4e &&
        bytes[bytes.length - 5] === 0x44
      : bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[bytes.length - 2] === 0xff &&
        bytes[bytes.length - 1] === 0xd9
    if (!valid) return

    // JavaScriptCore does not provide the browser's btoa().
    let encoded = ''
    for (let index = 0; index < bytes.length; index += 3) {
      const first = bytes[index]
      const second = bytes[index + 1] || 0
      const third = bytes[index + 2] || 0
      encoded +=
        base64[Math.floor(first / 4)] +
        base64[(first % 4) * 16 + Math.floor(second / 16)] +
        (index + 1 < bytes.length ? base64[(second % 16) * 4 + Math.floor(third / 64)] : '=') +
        (index + 2 < bytes.length ? base64[third % 64] : '=')
    }
    return `data:image/${png ? 'png' : 'jpeg'};base64,${encoded}`
  } finally {
    handle.close()
  }
}

export function isTmdbImageUrl(url: unknown): url is string {
  return typeof url === 'string' && imageUrl.test(url)
}

export async function loadTmdbImage(url: string) {
  const match = imageUrl.exec(url)
  if (!match || !iina.file || !iina.http.download) return
  const [, size, name, extension] = match
  const path = `@data/tmdb-image-${size}-${name}`
  const png = extension === 'png'
  try {
    const cached = readImage(path, png)
    if (cached) return cached
    await iina.http.download(url, path, {})
    return readImage(path, png)
  } catch (_) {
    // The view can still load the image directly from TMDB.
  }
}
