export function maskToken(token: string): string {
  return token.length > 8 ? `${token.slice(0, 4)}...${token.slice(-4)}` : "***";
}

const API_KEY_LITERAL = /sk-[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/u;
const COMPLETE_API_KEY = new RegExp(`^${API_KEY_LITERAL.source}$`, "u");
const API_KEYS_IN_TEXT = new RegExp(`\\b${API_KEY_LITERAL.source}`, "gu");

/** Only an ordinary model key may be saved from a Console creation response. */
export function isModelApiKey(value: string): boolean {
  return !value.startsWith("sk-sp-") && COMPLETE_API_KEY.test(value);
}

/** Logs must also hide Token Plan keys. Keep the caller's existing placeholder. */
export function redactApiKeys(text: string, placeholder = "[REDACTED]"): string {
  return text.replace(API_KEYS_IN_TEXT, () => placeholder);
}
