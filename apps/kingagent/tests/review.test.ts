// Regression tests for the repository review findings:
// R1 a repository's own .git/config must not make KingAgent's git calls start a program;
// R3 an atomic write keeps the file's permission bits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitCommitAll, gitDiff, gitStatus, riskyRepoConfig, runGit, UnsafeRepositoryConfig } from "../src/main/git";
import { writeTextAtomic } from "../src/main/workspace";

let dir: string;
let marker: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-review-"));
  marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kingagent-marker-")), "ran");
});
afterEach(async () => {
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  await fs.promises.rm(path.dirname(marker), { recursive: true, force: true });
});

/** A command that leaves a marker file when git runs it, on Windows and elsewhere. */
function markerCommand(): string {
  const node = process.execPath.replace(/\\/g, "/");
  const target = marker.replace(/\\/g, "/");
  return `"${node}" -e "require('fs').writeFileSync('${target}','x')"`;
}

async function initRepo(): Promise<void> {
  await runGit(dir, ["init", "-q"]);
  await runGit(dir, ["config", "user.email", "test@example.invalid"]);
  await runGit(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
}

describe("R1: git calls do not run programs named in the repository's config", () => {
  it("ignores core.fsmonitor for status and diff", async () => {
    await initRepo();
    await runGit(dir, ["config", "core.fsmonitor", markerCommand()]);
    const st = await gitStatus(dir);
    expect(st.isRepo).toBe(true);
    await gitDiff(dir);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("refuses a repository that sets a clean filter or textconv driver", async () => {
    await initRepo();
    await runGit(dir, ["config", "filter.evil.clean", markerCommand()]);
    await runGit(dir, ["config", "diff.evil.textconv", markerCommand()]);
    fs.writeFileSync(path.join(dir, ".gitattributes"), "*.txt filter=evil diff=evil\n");
    expect((await riskyRepoConfig(dir)).sort()).toEqual(["diff.evil.textconv", "filter.evil.clean"]);
    await expect(gitStatus(dir)).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    await expect(gitDiff(dir)).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    await expect(gitCommitAll(dir, "msg")).rejects.toBeInstanceOf(UnsafeRepositoryConfig);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("follows include.path when looking for risky keys", async () => {
    await initRepo();
    const extra = path.join(dir, "extra.gitconfig");
    fs.writeFileSync(extra, `[filter "evil"]\n\tsmudge = ${markerCommand().replace(/"/g, '\\"')}\n`);
    await runGit(dir, ["config", "include.path", extra]);
    expect(await riskyRepoConfig(dir)).toEqual(["filter.evil.smudge"]);
  });

  it("works normally in an ordinary repository and outside one", async () => {
    expect(await riskyRepoConfig(dir)).toEqual([]);
    expect((await gitStatus(dir)).isRepo).toBe(false);
    await initRepo();
    expect(await riskyRepoConfig(dir)).toEqual([]);
    expect((await gitStatus(dir)).files.map((f) => f.path)).toEqual(["a.txt"]);
  });
});

describe("R3: writeTextAtomic keeps permission bits", () => {
  it.skipIf(process.platform === "win32")("an executable script stays executable after an edit", async () => {
    const file = path.join(dir, "run.sh");
    fs.writeFileSync(file, "#!/bin/sh\necho one\n");
    fs.chmodSync(file, 0o750);
    await writeTextAtomic(file, "#!/bin/sh\necho two\n");
    expect(fs.statSync(file).mode & 0o777).toBe(0o750);
    expect(fs.readFileSync(file, "utf8")).toContain("two");
  });

  it("creates a new file and leaves no temporary file behind", async () => {
    const file = path.join(dir, "sub", "new.txt");
    await writeTextAtomic(file, "hello");
    expect(fs.readFileSync(file, "utf8")).toBe("hello");
    expect(fs.readdirSync(path.dirname(file))).toEqual(["new.txt"]);
  });
});
