import { describe, it, expect, vi } from "vitest";
import nock from "nock";
import { GoCDClient } from "@/client/gocd-client.js";
import { htmlToText, redactUrlCredentials, sanitizeGocdJson } from "@/client/sanitize.js";
import { GocdApiError } from "@/utils/responses.js";

const BASE = "https://gocd.example.com";
const SECRET_URL = "https://bot:ghp_secret@github.com/xola/x";
const MASKED_URL = "https://***@github.com/xola/x";

describe("redactUrlCredentials()", () => {
    it("masks userinfo in every URL in a string and keeps the rest", () => {
        const input = `URL: ${SECRET_URL}, Branch: main; mirror ssh://git@host/repo`;

        expect(redactUrlCredentials(input)).toBe(`URL: ${MASKED_URL}, Branch: main; mirror ssh://***@host/repo`);
    });

    it("masks through the last @ of the authority when the password contains @", () => {
        expect(redactUrlCredentials("https://bot:p@ss@word@host/repo")).toBe("https://***@host/repo");
    });

    it("masks passwords of any length", () => {
        const password = "a".repeat(300);

        expect(redactUrlCredentials(`https://bot:${password}@host/repo`)).toBe("https://***@host/repo");
    });

    it("leaves an @ in the path, query, or fragment alone", () => {
        const input = "https://host/users/@me?email=a@b.com#ref@x";

        expect(redactUrlCredentials(input)).toBe(input);
    });

    it("stops the authority at markup delimiters", () => {
        const input = "<failure message='https://host'>dev@example.com</failure>";

        expect(redactUrlCredentials(input)).toBe(input);
    });

    it("leaves URLs without userinfo and plain emails alone", () => {
        const input = "https://github.com/xola/x by Dev <dev@example.com>";

        expect(redactUrlCredentials(input)).toBe(input);
    });

    it("stays fast on a long token-like line with no URL", () => {
        const line = "a".repeat(200_000);
        const startedAt = performance.now();

        expect(redactUrlCredentials(`${line}://x`)).toBe(`${line}://x`);
        expect(performance.now() - startedAt).toBeLessThan(500);
    });

    it("stays fast on a 2 MB authority with no @", () => {
        const input = `https://${"a".repeat(2_000_000)}`;
        const startedAt = performance.now();

        expect(redactUrlCredentials(input)).toBe(input);
        expect(performance.now() - startedAt).toBeLessThan(500);
    });
});

describe("sanitizeGocdJson()", () => {
    it("drops _links and encrypted secrets at every depth and masks URL credentials", () => {
        const input = {
            _links: { self: { href: "https://gocd/x" } },
            materials: [{ _links: {}, attributes: { url: SECRET_URL, encrypted_password: "AES:1" } }],
            environment_variables: [{ name: "KEY", secure: true, encrypted_value: "AES:2" }],
        };

        expect(sanitizeGocdJson(input)).toEqual({
            materials: [{ attributes: { url: MASKED_URL } }],
            environment_variables: [{ name: "KEY", secure: true }],
        });
    });

    it("keeps only the root _links when asked, still masking credentials inside it", () => {
        const input = { _links: { next: { href: SECRET_URL } }, stages: [{ _links: {}, name: "s" }] };

        expect(sanitizeGocdJson(input, true)).toEqual({
            _links: { next: { href: MASKED_URL } },
            stages: [{ name: "s" }],
        });
    });

    it("passes numbers, booleans, and null through", () => {
        expect(sanitizeGocdJson({ count: 3, ok: false, cause: null })).toEqual({ count: 3, ok: false, cause: null });
    });
});

describe("htmlToText()", () => {
    it("turns links, br variants, and entities into plain text", () => {
        const html = "Affected <a href='/go/pipelines/x'>x</a>.<br>STDERR <BR/>fatal &amp; caf&#233; caf&eacute;";

        expect(htmlToText(html)).toBe("Affected x.\nSTDERR \nfatal & caf\u00e9 caf\u00e9");
    });

    it("drops tags with > inside quoted attributes", () => {
        expect(htmlToText("before <a title='1 > 0'>link</a> after")).toBe("before link after");
    });

    it("re-masks credentials that markup interrupted or entities encoded", () => {
        expect(htmlToText("Clone https://bot:<b>ghp_secret</b>@github.com/o/r")).toBe(
            "Clone https://***@github.com/o/r",
        );
        expect(htmlToText("Clone https://bot:ghp_secret&#64;github.com/o/r")).toBe("Clone https://***@github.com/o/r");
    });

    it("keeps a lone < as text and never scans quadratically", () => {
        const input = `retries < 3 ${"a".repeat(50)}${"<x".repeat(50_000)}`;
        const startedAt = performance.now();

        expect(htmlToText(input).startsWith("retries < 3 ")).toBe(true);
        expect(performance.now() - startedAt).toBeLessThan(500);
    });
});

describe("GoCDClient boundary sanitizing", () => {
    const client = new GoCDClient({ serverUrl: BASE, rejectUnauthorized: true }).withToken("test-token");

    it("strips _links and masks credentials on every JSON endpoint", async () => {
        nock(BASE)
            .get("/go/api/pipelines/p/7")
            .reply(200, {
                _links: { self: { href: `${BASE}/go/api/pipelines/p/7` } },
                name: "p",
                build_cause: { material_revisions: [{ material: { description: `URL: ${SECRET_URL}` } }] },
            });

        const instance = await client.getPipelineInstance("p", 7);

        expect(instance).toEqual({
            name: "p",
            build_cause: { material_revisions: [{ material: { description: `URL: ${MASKED_URL}` } }] },
        });
    });

    it("masks credentials in console logs and artifact files", async () => {
        const files = `${BASE}/go/files/p/7/s/1/j`;
        nock(files).get("/cruise-output/console.log").reply(200, `git clone ${SECRET_URL}\nok`);
        nock(files).get("/out/report.txt").reply(200, `pushed to ${SECRET_URL}`);

        const consoleLog = await client.getJobConsoleLog("p", 7, "s", 1, "j");
        const artifact = await client.getJobArtifact("p", 7, "s", 1, "j", "out/report.txt");

        expect(consoleLog).toBe(`git clone ${MASKED_URL}\nok`);
        expect(artifact).toBe(`pushed to ${MASKED_URL}`);
    });

    it("masks credentials in error bodies kept on GocdApiError and written to the log", async () => {
        nock(BASE)
            .post("/go/api/pipelines/p/schedule")
            .reply(422, { message: `Failed to update material ${SECRET_URL}` });
        const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

        try {
            const error = await client.triggerPipeline("p").catch((caught) => caught);
            const output = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");

            expect(error).toBeInstanceOf(GocdApiError);
            expect(error.responseBody).toContain(MASKED_URL);
            expect(error.responseBody).not.toContain("ghp_secret");
            expect(output).not.toContain("ghp_secret");
        } finally {
            stderr.mockRestore();
        }
    });

    it("masks credentials in file error bodies", async () => {
        nock(`${BASE}/go/files/p/7/s/1/j`)
            .get("/cruise-output/console.log")
            .times(3)
            .reply(500, `cannot reach ${SECRET_URL}`);

        const error = await client.getJobConsoleLog("p", 7, "s", 1, "j").catch((caught) => caught);

        expect(error.responseBody).toBe(`cannot reach ${MASKED_URL}`);
    });
});
