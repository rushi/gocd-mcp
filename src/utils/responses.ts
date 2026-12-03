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
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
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
