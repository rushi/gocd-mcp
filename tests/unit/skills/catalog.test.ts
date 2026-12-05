import { createHash } from "node:crypto";
import { symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadSkillCatalog, SkillCatalogError } from "@/skills/catalog.js";
import { removeSkillTrees, writeSkillTree } from "./write-skill-tree.js";

const alphaMd = "---\nname: alpha\ndescription: Alpha café skill.\n---\n# Alpha\n";
const betaMd = "---\nname: beta\ndescription: Beta skill.\n---\n# Beta\n";
const ninetyKb = "x".repeat(90 * 1024);
const fiveFilesOf90Kb = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`alpha/part-${n}.md`, ninetyKb]));

const getDigest = (content: string | Buffer) => `sha256:${createHash("sha256").update(content).digest("hex")}`;

afterEach(removeSkillTrees);

describe("loadSkillCatalog", () => {
    it("builds an entry per top-level skill folder, sorted by name", async () => {
        const dir = await writeSkillTree({ "beta/SKILL.md": betaMd, "alpha/SKILL.md": alphaMd });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries.map((entry) => entry.uri)).toEqual(["skill://alpha/SKILL.md", "skill://beta/SKILL.md"]);
    });

    it("publishes the sha256 digest and byte size of the raw bytes", async () => {
        const dir = await writeSkillTree({ "alpha/SKILL.md": alphaMd });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries[0].resources[0]).toEqual({
            uri: "skill://alpha/SKILL.md",
            digest: getDigest(alphaMd),
            size: Buffer.byteLength(alphaMd),
        });
        expect(entries[0].resources[0].size).not.toBe(alphaMd.length);
    });

    it("lists every file with SKILL.md first and nested files after", async () => {
        const dir = await writeSkillTree({
            "alpha/SKILL.md": alphaMd,
            "alpha/references/guide.md": "# Guide\n",
            "alpha/notes.txt": "notes\n",
        });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries[0].resources.map((resource) => resource.uri)).toEqual([
            "skill://alpha/SKILL.md",
            "skill://alpha/notes.txt",
            "skill://alpha/references/guide.md",
        ]);
    });

    it("copies frontmatter verbatim including extra fields", async () => {
        const skillMd = [
            "---",
            "name: alpha",
            `description: 'Use when: "quoted" text'`,
            "license: MIT",
            "metadata:",
            '  version: "1"',
            "---",
            "# Alpha",
            "",
        ].join("\n");
        const dir = await writeSkillTree({ "alpha/SKILL.md": skillMd });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries[0].frontmatter).toEqual({
            name: "alpha",
            description: 'Use when: "quoted" text',
            license: "MIT",
            metadata: { version: "1" },
        });
    });

    it("preserves non-recursive YAML aliases in frontmatter", async () => {
        const skillMd = "---\nname: alpha\ndescription: Alpha\nmetadata: &shared\n  key: value\ncopy: *shared\n---\n";
        const dir = await writeSkillTree({ "alpha/SKILL.md": skillMd });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries[0].frontmatter).toEqual({
            name: "alpha",
            description: "Alpha",
            metadata: { key: "value" },
            copy: { key: "value" },
        });
    });

    it("parses CRLF frontmatter", async () => {
        const crlfContent = alphaMd.replaceAll("\n", "\r\n");
        const dir = await writeSkillTree({ "alpha/SKILL.md": crlfContent });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries[0].frontmatter.name).toBe("alpha");
        expect(entries[0].resources[0].size).toBe(Buffer.byteLength(crlfContent));
        expect(entries[0].resources[0].digest).toBe(getDigest(crlfContent));
    });

    it("skips dotfiles and dot-directories", async () => {
        const dir = await writeSkillTree({
            "alpha/SKILL.md": alphaMd,
            "alpha/.DS_Store": Buffer.from([0x00, 0x01]),
            "alpha/.cache/x.md": "cached\n",
            ".hidden/SKILL.md": "---\nname: hidden\ndescription: Hidden.\n---\n",
        });

        const { entries } = await loadSkillCatalog(dir);

        expect(entries).toHaveLength(1);
        expect(entries[0].resources).toHaveLength(1);
    });

    it("findContent returns text and mimeType", async () => {
        const dir = await writeSkillTree({ "alpha/SKILL.md": alphaMd, "alpha/notes.txt": "notes\n" });

        const catalog = await loadSkillCatalog(dir);

        expect(catalog.findContent("skill://alpha/SKILL.md")).toEqual({
            uri: "skill://alpha/SKILL.md",
            mimeType: "text/markdown",
            text: alphaMd,
        });
        expect(catalog.findContent("skill://alpha/notes.txt")?.mimeType).toBe("text/plain");
    });

    it("returns undefined for unknown and directory uris", async () => {
        const dir = await writeSkillTree({
            "alpha/SKILL.md": alphaMd,
            "alpha/notes.txt": "notes\n",
            "alpha/references/guide.md": "# Guide\n",
        });

        const catalog = await loadSkillCatalog(dir);

        expect(catalog.findEntry("skill://nope/SKILL.md")).toBeUndefined();
        expect(catalog.findEntry("skill://alpha/notes.txt")).toBeUndefined();
        expect(catalog.findContent("skill://alpha")).toBeUndefined();
        expect(catalog.findContent("skill://alpha/references")).toBeUndefined();
    });

    it("serves the bytes captured at load after the file changes on disk", async () => {
        const dir = await writeSkillTree({ "alpha/SKILL.md": alphaMd });
        const catalog = await loadSkillCatalog(dir);

        await writeFile(join(dir, "alpha/SKILL.md"), "---\nname: alpha\ndescription: Changed.\n---\n");

        expect(catalog.findContent("skill://alpha/SKILL.md")?.text).toBe(alphaMd);
    });

    it.each([
        ["name differs from folder", { "alpha/SKILL.md": "---\nname: beta\ndescription: x\n---\n" }, "alpha/SKILL.md"],
        ["folder has no SKILL.md", { "alpha/notes.md": "x" }, "alpha"],
        ["no frontmatter", { "alpha/SKILL.md": "# Alpha\n" }, "alpha/SKILL.md"],
        ["missing description", { "alpha/SKILL.md": "---\nname: alpha\n---\n" }, "alpha/SKILL.md"],
        ["invalid name", { "Bad_Name/SKILL.md": "---\nname: Bad_Name\ndescription: x\n---\n" }, "Bad_Name/SKILL.md"],
        ["nested SKILL.md", { "alpha/SKILL.md": alphaMd, "alpha/sub/SKILL.md": alphaMd }, "alpha/sub/SKILL.md"],
        [
            "non-UTF-8 file",
            { "alpha/SKILL.md": alphaMd, "alpha/bin.dat": Buffer.from([0xff, 0xfe, 0x00]) },
            "alpha/bin.dat",
        ],
        [
            "non-UTF-8 file with special characters",
            { "alpha/SKILL.md": alphaMd, "alpha/a #?% file.dat": Buffer.from([0xff]) },
            "alpha/a #?% file.dat",
        ],
        ["file over 100 KB", { "alpha/SKILL.md": alphaMd, "alpha/big.md": "x".repeat(100 * 1024 + 1) }, "alpha/big.md"],
        ["skill over 400 KB", { "alpha/SKILL.md": alphaMd, ...fiveFilesOf90Kb }, "alpha"],
        [
            "SKILL.md starts with a UTF-8 BOM",
            { "alpha/SKILL.md": Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(alphaMd)]) },
            "alpha/SKILL.md",
        ],
        [
            "frontmatter is invalid YAML",
            { "alpha/SKILL.md": '---\nname: alpha\ndescription: Use when: "x" fails\n---\n' },
            "alpha/SKILL.md",
        ],
        [
            "frontmatter contains a recursive YAML alias",
            { "alpha/SKILL.md": "---\nname: alpha\ndescription: x\nmetadata: &loop\n  self: *loop\n---\n" },
            "alpha/SKILL.md",
        ],
        [
            "frontmatter contains infinity",
            { "alpha/SKILL.md": "---\nname: alpha\ndescription: x\nvalue: .inf\n---\n" },
            "alpha/SKILL.md",
        ],
        [
            "frontmatter contains NaN",
            { "alpha/SKILL.md": "---\nname: alpha\ndescription: x\nvalue: .nan\n---\n" },
            "alpha/SKILL.md",
        ],
    ])("rejects a skill whose %s", async (_label, files, offendingPath) => {
        const dir = await writeSkillTree(files);

        const load = loadSkillCatalog(dir);

        await expect(load).rejects.toThrow(SkillCatalogError);
        await expect(load).rejects.toThrow(offendingPath);
    });

    it.each([
        ["a symlinked file", "alpha/linked.md", "../shared.md"],
        ["a symlinked skill folder", "beta", "alpha"],
    ])("rejects %s", async (_label, linkPath, target) => {
        const dir = await writeSkillTree({ "alpha/SKILL.md": alphaMd, "shared.md": "# Shared\n" });
        await symlink(target, join(dir, linkPath));

        const load = loadSkillCatalog(dir);

        await expect(load).rejects.toThrow(SkillCatalogError);
        await expect(load).rejects.toThrow(linkPath);
    });

    it("rejects a missing directory", async () => {
        const missingDir = join(tmpdir(), `does-not-exist-${Date.now()}-${Math.random()}`);

        await expect(loadSkillCatalog(missingDir)).rejects.toThrow(SkillCatalogError);
    });
});
