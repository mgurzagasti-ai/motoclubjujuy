export type MediaMetadata = { scope: "admin" | "garage" | "migration"; ownerId?: string; title?: string; description?: string };
export type MediaConfig = { serverUrl: string; publicUrl: string; secret: string };
export type StoredMedia = { url: string; provider: "local"; storageKey: string; sha256: string; size: number; type: string };
export function getMediaConfig(env?: NodeJS.ProcessEnv): MediaConfig | null;
export function isLocalMediaUrlForKey(value: string, key: string, publicUrl?: string): boolean;
export function uploadMedia(bytes: Buffer, type: string, metadata: MediaMetadata, config?: MediaConfig | null): Promise<StoredMedia>;
