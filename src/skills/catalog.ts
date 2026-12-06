import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sortBy, sumBy } from "es-toolkit";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { debug } from "@/utils/debug.js";

export const SKILL_FILE = "SKILL.md";
const MAX_FILE_BYTES = 100 * 1024;
const MAX_SKILL_BYTES = 400 * 1024;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Agent Skills naming rule: lowercase alphanumeric words joined by single hyphens, at most 64 characters. */
export const skillFrontmatterSchema = z.looseObject({
    name: z
        .string()
        .max(64)
        .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    description: z.string().min(1).max(1024),
});

export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;

export interface SkillFile {
    uri: string;
    digest: string;
    size: number;
}

export interface SkillEntry {
    uri: string;
    frontmatter: SkillFrontmatter;
    resources: SkillFile[];
}

export interface SkillContent {
    uri: string;
    mimeType: string;
    text: string;
}

export interface SkillCatalog {
    entries: SkillEntry[];
    findEntry(uri: string): SkillEntry | undefined;
    findContent(uri: string): SkillContent | undefined;
}

export class SkillCatalogError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "SkillCatalogError";
    }
}

/**
 * Resolves to the repo-root `skills/` from `src/skills/` (tsx), `dist/skills/` (tsc output), or
 * `dist/` (esbuild bundle), where this module sits one level shallower.
 */
const SKILLS_DIR_FROM_SUBDIR = new URL("../../skills/", import.meta.url);
export const DEFAULT_SKILLS_DIR = existsSync(fileURLToPath(SKILLS_DIR_FROM_SUBDIR))
    ? SKILLS_DIR_FROM_SUBDIR
    : new URL("../skills/", import.meta.url);

interface LoadedFile {
    file: SkillFile;
    content: SkillContent;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

const getMimeType = (path: string) => (path.endsWith(".md") ? "text/markdown" : "text/plain");

const isHidden = (relativePath: string) => relativePath.split(sep).some((segment) => segment.startsWith("."));

const formatUriPath = (relativePath: string) => relativePath.split(sep).join("/");

/** Symlinks fail the load instead of being dropped: a skill that links a shared file would otherwise lose it silently. */
async function listFiles(root: string, skillName: string): Promise<string[]> {
    const skillDir = join(root, skillName);
    const dirents = await readdir(skillDir, { withFileTypes: true, recursive: true });
    const visibleDirents = dirents
        .map((dirent) => ({ dirent, relativePath: relative(skillDir, join(dirent.parentPath, dirent.name)) }))
        .filter(({ relativePath }) => !isHidden(relativePath));

    const symlinked = visibleDirents.find(({ dirent }) => dirent.isSymbolicLink());
    if (symlinked) {
        const displayPath = formatUriPath(join(skillName, symlinked.relativePath));
        throw new SkillCatalogError(`${displayPath}: symlinks are not supported`);
    }

    const files = visibleDirents.filter(({ dirent }) => dirent.isFile()).map(({ relativePath }) => relativePath);
    return files.sort();
}

/** A BOM is refused because the decoder strips it, so the served text would no longer match the published digest. */
function decodeUtf8(bytes: Buffer, displayPath: string): string {
    const hasBom = bytes.subarray(0, UTF8_BOM.length).equals(UTF8_BOM);
    if (hasBom) {
        throw new SkillCatalogError(`${displayPath}: UTF-8 BOM not allowed`);
    }

    try {
        return utf8Decoder.decode(bytes);
    } catch (error) {
        throw new SkillCatalogError(`${displayPath}: not valid UTF-8`, { cause: error });
    }
}

function parseYamlFrontmatter(yamlText: string, displayPath: string): unknown {
    try {
        return parseYaml(yamlText);
    } catch (error) {
        throw new SkillCatalogError(`${displayPath}: invalid YAML frontmatter`, { cause: error });
    }
}

function parseFrontmatter(text: string, displayPath: string): SkillFrontmatter {
    const match = text.match(FRONTMATTER_PATTERN);
    if (!match) {
        throw new SkillCatalogError(`${displayPath}: missing YAML frontmatter`);
    }

    const parsed = skillFrontmatterSchema.safeParse(parseYamlFrontmatter(match[1], displayPath));
    if (!parsed.success) {
        throw new SkillCatalogError(`${displayPath}: invalid frontmatter: ${z.prettifyError(parsed.error)}`);
    }

    try {
        JSON.stringify(parsed.data, (_key, value) => {
            if (typeof value === "number" && !Number.isFinite(value)) {
                throw new TypeError("Non-finite number");
            }
            return value;
        });
    } catch (error) {
        throw new SkillCatalogError(`${displayPath}: frontmatter is not valid JSON`, { cause: error });
    }

    return parsed.data;
}

async function loadFile(root: string, skillName: string, relativePath: string): Promise<LoadedFile> {
    const displayPath = formatUriPath(join(skillName, relativePath));
    const bytes = await readFile(join(root, skillName, relativePath));
    if (bytes.length > MAX_FILE_BYTES) {
        throw new SkillCatalogError(`${displayPath}: ${bytes.length} bytes exceeds the ${MAX_FILE_BYTES} byte limit`);
    }

    const uri = `skill://${skillName}/${relativePath.split(sep).map(encodeURIComponent).join("/")}`;
    const text = decodeUtf8(bytes, displayPath);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

    return {
        file: { uri, digest, size: bytes.length },
        content: { uri, mimeType: getMimeType(relativePath), text },
    };
}

async function loadSkill(root: string, skillName: string): Promise<LoadedFile[]> {
    const relativePaths = await listFiles(root, skillName);
    if (!relativePaths.includes(SKILL_FILE)) {
        throw new SkillCatalogError(`${skillName}: no ${SKILL_FILE}`);
    }

    const nestedSkillFile = relativePaths.find((path) => path !== SKILL_FILE && path.endsWith(`${sep}${SKILL_FILE}`));
    if (nestedSkillFile) {
        throw new SkillCatalogError(
            `${formatUriPath(join(skillName, nestedSkillFile))}: nested skills are not supported`,
        );
    }

    const orderedPaths = [SKILL_FILE, ...relativePaths.filter((path) => path !== SKILL_FILE)];
    const loadedFiles = await Promise.all(orderedPaths.map((path) => loadFile(root, skillName, path)));

    const totalBytes = sumBy(loadedFiles, ({ file }) => file.size);
    if (totalBytes > MAX_SKILL_BYTES) {
        throw new SkillCatalogError(`${skillName}: ${totalBytes} bytes exceeds the ${MAX_SKILL_BYTES} byte limit`);
    }

    return loadedFiles;
}

async function listSkillNames(root: string): Promise<string[]> {
    try {
        const dirents = await readdir(root, { withFileTypes: true });
        const visibleDirents = dirents.filter(({ name }) => !isHidden(name));
        const symlinked = visibleDirents.find((dirent) => dirent.isSymbolicLink());
        if (symlinked) {
            throw new SkillCatalogError(`${symlinked.name}: symlinks are not supported`);
        }

        return visibleDirents.filter((dirent) => dirent.isDirectory()).map(({ name }) => name);
    } catch (error) {
        if (error instanceof SkillCatalogError) {
            throw error;
        }

        throw new SkillCatalogError(`Cannot read skills directory ${root}`, { cause: error });
    }
}

/**
 * Reads every `<dir>/<name>/**` skill once and keeps its bytes in memory, so `resources/read` always serves
 * the bytes the published digests describe, even if the files change on disk before a restart.
 */
export async function loadSkillCatalog(dir: URL | string = DEFAULT_SKILLS_DIR): Promise<SkillCatalog> {
    const root = dir instanceof URL ? fileURLToPath(dir) : dir;
    const skillNames = await listSkillNames(root);

    const contents = new Map<string, SkillContent>();
    const unsortedEntries: SkillEntry[] = [];
    for (const skillName of skillNames) {
        const loadedFiles = await loadSkill(root, skillName);
        const [skillFile] = loadedFiles;
        const frontmatter = parseFrontmatter(skillFile.content.text, `${skillName}/${SKILL_FILE}`);
        if (frontmatter.name !== skillName) {
            throw new SkillCatalogError(
                `${skillName}/${SKILL_FILE}: name "${frontmatter.name}" must equal its folder name "${skillName}"`,
            );
        }

        loadedFiles.forEach(({ content }) => contents.set(content.uri, content));
        unsortedEntries.push({
            uri: skillFile.file.uri,
            frontmatter,
            resources: loadedFiles.map(({ file }) => file),
        });
    }

    const entries = sortBy(unsortedEntries, [({ frontmatter }) => frontmatter.name]);
    const entriesByUri = new Map(entries.map((entry) => [entry.uri, entry]));
    debug.skills("Loaded %d skills from %s", entries.length, root);

    return {
        entries,
        findEntry: (uri) => entriesByUri.get(uri),
        findContent: (uri) => contents.get(uri),
    };
}
