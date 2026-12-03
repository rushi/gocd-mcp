import { isPlainObject, isString } from "lodash-es";

const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^\s/@"]+@/gi;
const SECRET_KEYS = new Set(["encrypted_password", "encrypted_value"]);

/**
 * GoCD returns material URLs with credentials inline (https://user:token@host) and encrypted values
 * for secure variables and plugin properties. Strips both before a payload leaves the server.
 */
export function redactCredentials<T>(value: T): T {
    if (isString(value)) {
        return (value.includes("://") ? value.replace(URL_USERINFO, "$1***@") : value) as T;
    }

    if (Array.isArray(value)) {
        return value.map(redactCredentials) as T;
    }

    if (isPlainObject(value)) {
        const entries = Object.entries(value as Record<string, T>).filter(([key]) => !SECRET_KEYS.has(key));
        return Object.fromEntries(entries.map(([key, child]) => [key, redactCredentials(child)])) as T;
    }

    return value;
}

/** Drops the HAL `_links` blocks GoCD nests at every level, which only repeat server URLs. */
export function omitLinks<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map(omitLinks) as T;
    }

    if (isPlainObject(value)) {
        const entries = Object.entries(value as Record<string, T>).filter(([key]) => key !== "_links");
        return Object.fromEntries(entries.map(([key, child]) => [key, omitLinks(child)])) as T;
    }

    return value;
}

export class GocdApiError extends Error {
    constructor(
        public statusCode: number,
        public statusText: string,
        public endpoint: string,
        public responseBody?: string,
    ) {
        super(`GoCD API Error (${statusCode}): ${statusText} at ${endpoint}`);
        this.name = "GocdApiError";
    }
}

type TextResponse = { content: Array<{ type: "text"; text: string }> };
type ErrorTextResponse = TextResponse & { isError: true };

export type ToolResult = TextResponse & { isError?: boolean };

type ToolErrorCode = "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "API_ERROR" | "ERROR" | "UNKNOWN_ERROR";

function stringifyError(code: ToolErrorCode, message: string, extra?: { statusCode: number }): string {
    return JSON.stringify({ error: true, code, message, ...extra });
}

export function formatJsonResponse(data: unknown): TextResponse {
    return {
        content: [{ type: "text", text: JSON.stringify(redactCredentials(data), null, 2) }],
    };
}

export function formatSuccessResponse(message: string): TextResponse {
    return formatJsonResponse({ success: true, message });
}

export function formatToolError(error: unknown): ErrorTextResponse {
    return {
        content: [{ type: "text", text: formatErrorResponse(error) }],
        isError: true,
    };
}

export function formatUnknownToolError(toolName: string, category?: string): ErrorTextResponse {
    const message = category ? `Unknown ${category} tool: ${toolName}` : `Unknown tool: ${toolName}`;
    return {
        content: [{ type: "text", text: message }],
        isError: true,
    };
}

export function formatErrorResponse(error: unknown): string {
    if (error instanceof GocdApiError) {
        const { statusCode, endpoint, message } = error;

        if (statusCode === 401) {
            return stringifyError("UNAUTHORIZED", "Authentication failed. Check GOCD_API_TOKEN.");
        }
        if (statusCode === 403) {
            return stringifyError("FORBIDDEN", `Permission denied for ${endpoint}`);
        }
        if (statusCode === 404) {
            return stringifyError("NOT_FOUND", `Resource not found: ${endpoint}`);
        }
        return stringifyError("API_ERROR", message, { statusCode });
    }

    if (error instanceof Error) {
        return stringifyError("ERROR", error.message);
    }

    return stringifyError("UNKNOWN_ERROR", String(error));
}
