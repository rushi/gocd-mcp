import { isPlainObject, isString, unescape } from "lodash-es";

const LINKS_KEY = "_links";
const URL_USERINFO = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#"<>]+@/gi;
const DROPPED_KEYS = new Set([LINKS_KEY, "encrypted_password", "encrypted_value"]);

/** GoCD config, console logs, and error bodies carry repo URLs as `https://user:token@host`; masks the userinfo. */
export function redactUrlCredentials(text: string): string {
    return text.includes("://") ? text.replace(URL_USERINFO, "$1***@") : text;
}

const BR_TAG = /^<br\s*\/?>$/i;

/** Decodes numeric character references (`&#233;`, `&#xe9;`) that lodash's `unescape` leaves alone. */
function decodeNumericEntities(text: string): string {
    return text.replace(/&#x([0-9a-f]+);|&#(\d+);/gi, (entity, hex: string, dec: string) => {
        const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    });
}

/**
 * Converts the HTML GoCD puts in health message details (links, `<br>`) to plain text in one linear
 * pass: `<br>` becomes a newline, other tags drop without tripping on `>` inside quoted attributes,
 * entities decode, and URL credentials re-mask. Decoding runs before the mask so an encoded `@`
 * (`&#64;`) cannot smuggle userinfo past it.
 */
export function htmlToText(html: string): string {
    let text = "";
    let cursor = 0;

    while (cursor < html.length) {
        const open = html.indexOf("<", cursor);
        if (open === -1) {
            text += html.slice(cursor);
            break;
        }

        text += html.slice(cursor, open);

        let close = open + 1;
        let quote = "";
        while (close < html.length) {
            const char = html[close];
            if (quote) {
                if (char === quote) {
                    quote = "";
                }
            } else if (char === '"' || char === "'") {
                quote = char;
            } else if (char === ">") {
                break;
            }
            close++;
        }

        if (close >= html.length) {
            text += html.slice(open);
            break;
        }

        if (BR_TAG.test(html.slice(open, close + 1))) {
            text += "\n";
        }
        cursor = close + 1;
    }

    return redactUrlCredentials(decodeNumericEntities(unescape(text)));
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
