import type { SourceRevision } from "../shared/sourceState.js";
import { TagFiles } from "./files.js";
import { checkedTarget, documentFor, pathKey, TagEdit, validHash, type DocumentIdentity } from "./model.js";
import { readTags, tagToken, writeTags } from "./store.js";

type Original = Pick<SourceRevision, "sourceId" | "versionId" | "sourceSha256">;

/** Receipts come directly from a successful managed conversion. Do not enumerate archived originals. */
function convertedTarget(source: string, operation: Original, receipt: string) {
  if (receipt.length > 1024 * 1024 || !/^sources\/.+\.(?:doc|msg)$/i.test(source)) return;
  let data;
  try { data = JSON.parse(receipt); } catch { return; }
  if (data?.schemaVersion !== 1 || data.source !== source || data.sourceSha256 !== operation.sourceSha256 ||
    data.sourceId !== operation.sourceId || data.versionId !== operation.versionId) return;
  const isMail = /\.msg$/i.test(source);
  const expected = source.slice(0, -4) + (isMail ? ".msg-export" : ".docx");
  const file = checkedTarget(expected + (isMail ? "/email.md" : ""));
  const hash = isMail ? data.files?.["email.md"] : data.outputSha256;
  if (data.output !== expected || !validHash(hash)) return;
  return { file, hash };
}

export async function followConversion(root: string, source: string, operation: Original, receipt: string) {
  if (!receipt || !tagToken(root)) return false;
  const target = convertedTarget(source, operation, receipt);
  if (!target) return false;
  const state = readTags(root);
  const old = [...state.documents.values()].find(d => pathKey(d.path) === pathKey(source));
  if (!old || old.hash !== operation.sourceSha256 || old.convertedFrom ||
    old.sourceId && (old.sourceId !== operation.sourceId || old.versionId !== operation.versionId) ||
    [...state.passages.values()].some(p => p.documentId === old.id)) return false;

  const files = new TagFiles(root);
  await files.absent(source);
  const { identity } = await files.read(target.file, false);
  if (!identity.sourceId || identity.hash !== target.hash || documentFor(state, identity)) return false;
  const convertedFrom: DocumentIdentity = {
    path: source, hash: old.hash, sourceId: operation.sourceId, versionId: operation.versionId,
  };
  const edit = new TagEdit(state);
  edit.data.documents.set(old.id, { ...identity, id: old.id, links: old.links, convertedFrom });
  await writeTags(root, state.token, edit.changes(), { automatic: true, validate: () => files.validate(), confirm: files.confirm });
  return true;
}
