import { isPlainObject, isString } from "lodash-es";

const LINKS_KEY = "_links";
const URL_USERINFO = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/@"]{1,256}@/gi;
const DROPPED_KEYS = new Set([LINKS_KEY, "encrypted_password", "encrypted_value"]);

/** GoCD config, console logs, and error bodies carry repo URLs as `https://user:token@host`; masks the userinfo. */
export function redactUrlCredentials(text: string): string {
    return text.includes("://") ? text.replace(URL_USERINFO, "$1***@") : text;
}

/**
 * Cleans a GoCD JSON payload in one walk: masks URL credentials and drops encrypted secrets plus the HAL `_links`
 * blocks that only repeat server URLs. `keepRootLinks` keeps the top-level `_links`, which carries pagination cursors.
 */
export function sanitizeGocdJson<T>(value: T, keepRootLinks = false): T {
    if (isString(value)) {
        return redactUrlCredentials(value) as T;
    }

    if (Array.isArray(value)) {
        return value.map((item) => sanitizeGocdJson(item)) as T;
    }

    if (!isPlainObject(value)) {
        return value;
    }

    const isKept = (key: string) => !DROPPED_KEYS.has(key) || (keepRootLinks && key === LINKS_KEY);
    const entries = Object.entries(value as Record<string, unknown>).filter(([key]) => isKept(key));

    return Object.fromEntries(entries.map(([key, child]) => [key, sanitizeGocdJson(child)])) as T;
}
