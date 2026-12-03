import { describe, expect, it } from "vitest";
import { getCurrentToken, runWithRequestToken } from "@/request-context.js";

describe("request token context", () => {
    it("isolates overlapping async requests", async () => {
        const tokens = await Promise.all([
            runWithRequestToken("token-a", async () => {
                await new Promise((resolve) => setTimeout(resolve, 10));
                return getCurrentToken();
            }),
            runWithRequestToken("token-b", async () => {
                await Promise.resolve();
                return getCurrentToken();
            }),
        ]);

        expect(tokens).toEqual(["token-a", "token-b"]);
        expect(getCurrentToken()).toBeUndefined();
    });
});
