export const DATA_PATH: string;
export const MAX_DATA_BYTES: number;
export function signData(secret: string, body: Uint8Array): Record<string, string>;
export function dataOrigin(value: string): string;
