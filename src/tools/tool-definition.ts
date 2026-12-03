import { z } from "zod";

/** A tool as each area declares it. `src/tools/index.ts` derives the MCP `inputSchema` from `schema`. */
export interface ToolDefinition {
    name: string;
    description: string;
    schema: z.ZodObject;
}

export const noArgsSchema = z.object({});
