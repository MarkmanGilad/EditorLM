import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getInterfaceLocale, locales, setInterfaceLocale } from "../src/ui/interfaceLocale.js";
import { tagAdminMessages as labels } from "../src/tagging/tagAdminMessages.js";
import { verifyTags } from "../src/tagging/review.js";
import { availableBackups, backupTags, tagBackups, tagDatabase } from "../src/tagging/store.js";
import { sandbox, saveExample } from "./taggingFixture.js";

test("native backup, restore, erase and export prompts retain scope and require explicit confirmation in each language", async t => {
  const initial = getInterfaceLocale();
  t.after(() => setInterfaceLocale(initial));
  const root = await sandbox(t), file = "work/ملاحظات 42 · מסמך.md", text = "Private example · דוגמה";
  await writeFile(resolve(root, file), text);
  const saved = await saveExample(root, file, text);
  await backupTags(root, saved.token);
  const backup = availableBackups(root)[0]!;
  const database = resolve(root, tagDatabase), copy = resolve(root, tagBackups, backup.name);
  const original = await readFile(database), originalCopy = await readFile(copy);
  const verified = await verifyTags(root, { editor: true });
  const cancellation = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) };
  let accept = false;
  const prompts: { title: string; detail: string; button: string }[] = [];
  const restoreChoices: { label: string; detail: string }[] = [];
  const vscode = {
    commands: { executeCommand() { assert.fail("Unexpected native command"); } },
    window: {
      showQuickPick(items: { label: string; detail: string }[], options: { title: string; placeHolder?: string }) {
        const locale = getInterfaceLocale();
        if (options.title === labels.backupAndRecovery[locale]) {
          assert.equal(options.placeHolder, labels.backupNotice[locale]);
          assert.deepEqual(Array.from(items, row => row.label),
            [labels.backupProject[locale], labels.backupTags[locale], labels.restoreTags[locale]]);
          return undefined;
        }
        assert.equal(options.title, labels.chooseBackup[locale]);
        assert.equal(items.length, 1);
        restoreChoices.push(items[0]!);
        return items[0];
      },
      showWarningMessage(title: string, options: { modal: boolean; detail: string }, button: string) {
        assert.equal(options.modal, true);
        prompts.push({ title, detail: options.detail, button });
        return accept ? button : undefined;
      },
      showInformationMessage(title: string, options: { modal: boolean; detail: string }, button: string) {
        const locale = getInterfaceLocale();
        assert.equal(options.modal, true);
        assert.equal(title, labels.helpTitle[locale]);
        assert.equal(options.detail, labels.help[locale] + "\n\n" + labels.backupNotice[locale]);
        assert.equal(button, labels.backupAndRecovery[locale]);
      },
    },
  };
  // Use the normal picker, native label builder and SQLite implementation. Only VS Code is substituted.
  const load = createRequire(require.resolve("../src/tagging/admin.js"));
  const picker = {};
  const admin = {} as typeof import("../src/tagging/admin.js");
  const mock = (id: string) => id === "vscode" ? vscode : id === "./picker.js" ? picker : load(id);
  runInNewContext(readFileSync(load.resolve("./picker.js"), "utf8"), { exports: picker, require: mock });
  runInNewContext(readFileSync(load.resolve("./admin.js"), "utf8"), { exports: admin, require: mock });
  const allowed = () => {};
  for (const locale of locales) {
    setInterfaceLocale(locale);
    assert.equal(await admin.utility({ type: "help" }, root, allowed, cancellation), true);
    assert.equal(await admin.utility({ type: "backups" }, root, allowed, cancellation), false);
    assert.equal(await admin.utility({ type: "restore" }, root, allowed, cancellation), false);
    const choice = restoreChoices.pop()!;
    assert.equal(choice.label, new Date(backup.created).toLocaleString(locale));
    assert.equal(choice.detail, Math.ceil(backup.size / 1024).toLocaleString(locale) + " KiB");
    assert.deepEqual(prompts.pop(), {
      title: labels.confirmRestore[locale], detail: choice.label + "\n" + labels.restoreDetail[locale], button: labels.restore[locale],
    });
    assert.equal(await admin.manage(root, { type: "export" }, verified, allowed, cancellation), false);
    assert.deepEqual(prompts.pop(), {
      title: labels.confirmExport[locale], detail: labels.exportDetail[locale], button: labels.exportFile[locale],
    });
    assert.equal(await admin.manage(root, { type: "deleteTag", id: saved.theme }, verified, allowed, cancellation), false);
    const tag = prompts.pop()!;
    assert.equal(tag.title, labels.confirmDeleteTag[locale].replace("{name}", "\u2068תמיכה מקצועית\u2069"));
    assert.equal(tag.button, labels.deleteTag[locale]);
    assert.equal(tag.detail, labels.deleteTagDetail[locale].replace("{count}", (1).toLocaleString(locale)));
    assert.equal(await admin.manage(root, { type: "deletePassage", id: saved.id }, verified, allowed, cancellation), false);
    assert.deepEqual(prompts.pop(), {
      title: labels.confirmDeletePassage[locale], detail: "\u2068" + text + "\u2069", button: labels.remove[locale],
    });
    for (const action of [{ type: "purgeDocument", id: saved.doc }, { type: "purgePassage", id: saved.id }, { type: "purgeProject" }] as const) {
      assert.equal(await admin.manage(root, action, verified, allowed, cancellation), false);
      const erase = prompts.pop()!;
      assert.equal(erase.title, labels.confirmErase[locale]);
      assert.equal(erase.button, labels.erase[locale]);
      assert.ok(erase.detail.endsWith(labels.purgeBackups[locale].replace("{backups}", (1).toLocaleString(locale))));
      assert.doesNotMatch(erase.detail, /\{\w+\}|הערה פנימית/);
    }
    assert.equal(prompts.length, 0);
  }

  // Losing the project while a native modal is visible must invalidate the response.
  const retired = () => { throw new Error("retired"); };
  accept = true;
  await assert.rejects(admin.utility({ type: "restore" }, root, retired, cancellation), /retired/);
  await assert.rejects(admin.manage(root, { type: "purgeProject" }, verified, retired, cancellation), /retired/);
  await assert.rejects(admin.manage(root, { type: "export" }, verified, retired, cancellation), /retired/);
  assert.equal(prompts.length, 3);
  assert.equal(await admin.utility({ type: "restore" }, root, allowed, { ...cancellation, isCancellationRequested: true }), false);
  assert.equal(prompts.length, 3);
  assert.deepEqual(await readFile(database), original);
  assert.deepEqual(await readFile(copy), originalCopy);
  assert.deepEqual(await readdir(resolve(root, "work")), [file.slice(5)]);
});
