import assert from "node:assert/strict";
import test from "node:test";
import * as fs from "node:fs/promises";
import { join, relative } from "node:path";

async function files(root: string, directory = root): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await files(root, absolute));
    else if (entry.isFile()) result.push(relative(root, absolute).replaceAll("\\", "/"));
  }
  return result.sort();
}

test("release tests use an exact Supabase source mirror", async () => {
  const live = "gateway/supabase", mirror = ".test-supabase/supabase";
  for (const directory of ["migrations", "tests"]) {
    const paths = await files(join(live, directory));
    assert.deepEqual(await files(join(mirror, directory)), paths);
    for (const path of paths) assert.deepEqual(await fs.readFile(join(mirror, directory, path)), await fs.readFile(join(live, directory, path)), `${directory}/${path}`);
  }
});
