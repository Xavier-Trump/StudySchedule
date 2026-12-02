export const PREVIEW_TOKEN_TTL_MS = 10 * 60 * 1000;

export interface PreviewTokenStoreOptions {
  prefix: string;
  ttlMs: number;
}

export interface PreviewTokenStore<T> {
  issue(value: T, nowMs: number): string;
  get(changeId: string, nowMs: number): T | null;
  consume(changeId: string, nowMs: number): T | null;
  hasStored(changeId: string): boolean;
  delete(changeId: string): boolean;
  prune(nowMs: number): void;
}

interface StoredPreviewToken<T> {
  value: T;
  expiresAtMs: number;
}

export function createPreviewTokenStore<T>(
  options: PreviewTokenStoreOptions,
): PreviewTokenStore<T> {
  const tokens = new Map<string, StoredPreviewToken<T>>();
  let sequence = 0;

  return {
    issue(value, nowMs) {
      sequence += 1;
      const changeId = `${options.prefix}${nowMs.toString(36)}_${sequence}`;
      tokens.set(changeId, {
        value,
        expiresAtMs: nowMs + options.ttlMs,
      });
      return changeId;
    },

    get(changeId, nowMs) {
      const token = tokens.get(changeId);
      if (!token) return null;
      if (nowMs >= token.expiresAtMs) {
        tokens.delete(changeId);
        return null;
      }
      return token.value;
    },

    consume(changeId, nowMs) {
      const token = tokens.get(changeId);
      if (!token) return null;
      tokens.delete(changeId);
      if (nowMs >= token.expiresAtMs) return null;
      return token.value;
    },

    hasStored(changeId) {
      return tokens.has(changeId);
    },

    delete(changeId) {
      return tokens.delete(changeId);
    },

    prune(nowMs) {
      for (const [changeId, token] of tokens) {
        if (nowMs >= token.expiresAtMs) {
          tokens.delete(changeId);
        }
      }
    },
  };
}
