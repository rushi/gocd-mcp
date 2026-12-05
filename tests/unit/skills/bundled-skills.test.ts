import { describe, expect, it } from "vitest";
import { loadSkillCatalog } from "@/skills/catalog.js";
import { allTools } from "@/tools/index.js";

const TOOL_REFERENCE_PATTERN = /`([a-z]+(?:_[a-z]+)+)`/g;

describe("bundled skills", () => {
    it("loads the bundled skills", async () => {
        const { entries } = await loadSkillCatalog();

        expect(entries.map(({ frontmatter }) => frontmatter.name)).toEqual([
            "gocd-safe-operations",
            "gocd-triage-failure",
        ]);
    });

    it("references only tools the server exposes", async () => {
        const catalog = await loadSkillCatalog();
        const toolNames = new Set(allTools.map(({ name }) => name));

        const unknownReferences = catalog.entries.flatMap(({ uri, frontmatter }) => {
            const text = catalog.findContent(uri)?.text ?? "";
            const references = [...text.matchAll(TOOL_REFERENCE_PATTERN)].map(([, reference]) => reference);
            return references
                .filter((reference) => !toolNames.has(reference))
                .map((ref) => `${frontmatter.name}: ${ref}`);
        });

        expect(unknownReferences).toEqual([]);
    });
});
