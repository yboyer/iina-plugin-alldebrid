// Only the IINA APIs used by this plugin. Runtime is JavaScriptCore, not Node.
interface IinaResponse {
  statusCode: number
  text: string
}
interface IinaRequest {
  data?: Record<string, string | number | undefined>
  headers?: Record<string, string>
}
declare const iina: {
  http: {
    get(url: string, options: IinaRequest): Promise<IinaResponse>
    post(url: string, options: IinaRequest): Promise<IinaResponse>
    download?(url: string, path: string, options: IinaRequest): Promise<void>
  }
  file?: {
    exists(path: string): boolean
    read(path: string, options: Record<string, never>): string
    write(path: string, content: string): void
    handle(
      path: string,
      mode: 'read'
    ): { read(length: number): Uint8Array | null; close(): void } | null
  }
  preferences: { get(name: string): unknown; set(name: string, value: string): void; sync(): void }
  menu: { item(name: string, action: () => void): unknown; addItem(item: unknown): void }
  standaloneWindow: {
    setProperty(properties: { title: string; resizable: boolean }): void
    setFrame(width: number, height: number): void
    loadFile(path: string): void
    open(): void
    onMessage(name: string, action: (value: string) => void): void
    postMessage(name: string, value: unknown): void
  }
  utils: { open(url: string): void }
  global: {
    createPlayerInstance(options: { url: string; enablePlugins: boolean }): boolean | number
  }
  onMessage(name: 'state', action: (value: import('./types').LibraryState) => void): void
  onMessage(
    name: 'tmdb-image',
    action: (value: { url: string; source: string | null }) => void
  ): void
  postMessage(name: string, value: unknown): void
}
