export type VideoLimits = { maxVideoBytes: number; maxPhotoBytes: number; minFreeBytes: number; concurrency: number; uploadTimeoutMs: number };
export const UUID: RegExp;
export const VIDEO_TYPES: Record<string, string>;
export const POSTER_TYPES: Record<string, string>;
export function videoLimits(env?: NodeJS.ProcessEnv): VideoLimits;
export function signCapability(secret: string, claims: Record<string, unknown>, now?: number): string;
export function verifyCapability(secret: string, token: string, now?: number): Record<string, unknown> | null;
export function validateVideoContainer(path: string, type: string, size: number): Promise<boolean>;
