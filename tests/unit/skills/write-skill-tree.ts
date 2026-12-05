import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const createdDirs: string[] = [];

/** Writes each relative path under a fresh temp directory and returns that directory. */
export async function writeSkillTree(files: Record<string, string | Buffer>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "gocd-skills-"));
    createdDirs.push(root);

    for (const [relativePath, content] of Object.entries(files)) {
        const filePath = join(root, relativePath);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, content);
    }

    return root;
}

export async function removeSkillTrees(): Promise<void> {
    const dirs = createdDirs.splice(0);
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
}
