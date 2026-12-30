"use strict";

// A transient index over the host projection only. Search each saved unit
// independently so a match cannot span pages, speakers or annotations.
class TagResults {
  constructor(state) {
    this.tags = new Map(state.tags.map(tag => [tag.id, tag]));
    this.docs = new Map(state.documents.map(doc => [doc.id, doc]));
    this.rows = new Map(state.passages.map(item => [item.id, item]));
    this.names = new Map();
    this.counts = new Map();
    this.search = new WeakMap();
    this.collator = new Intl.Collator(state.locale, { numeric: true });
    this.dictionary = [...this.tags.values()].map(tag => ({tag, key: nameKey(tag.name)}));
    this.initials = [...new Set(this.dictionary.map(entry => [...entry.key][0]).filter(Boolean))].sort(this.collator.compare);
    for (const doc of this.docs.values()) {
      const file = doc.path.split(/[\\/]/).pop();
      const duplicate = this.names.get(file);
      this.names.set(file, duplicate ? 2 : 1);
    }
    for (const item of this.rows.values()) {
      if (!item.review && !this.docs.get(item.documentId)?.issue) {
        this.counts.set(item.documentId, (this.counts.get(item.documentId) || 0) + 1);
      }
    }
  }

  file(doc) {
    const parts = doc.path.split(/[\\/]/);
    const name = parts.pop();
    return {name, folder: this.names.get(name) > 1 ? parts.join("/") : ""};
  }

  findTags(value, anywhere) {
    const query = nameKey(value);
    if (!query) return this.dictionary;
    return this.dictionary.filter(({key}) => anywhere ? key.includes(query) : key.startsWith(query))
      .sort((a, b) => Number(b.key === query) - Number(a.key === query) || this.collator.compare(a.key, b.key));
  }

  textMatches(item, query) {
    if (!query) return true;
    let units = this.search.get(item);
    if (!units) {
      units = item.searchUnits.map(contentKey);
      this.search.set(item, units);
    }
    return units.some(unit => unit.includes(query));
  }

  project(filter, selectedOnly) {
    const docs = new Map(), direct = [], unavailable = [], reviews = [];
    const base = new Map(), additions = new Map(), uncertain = new Map();
    const query = contentKey(filter.text);
    for (const doc of this.docs.values()) {
      if (filter.documents && !filter.documents.has(doc.id)) continue;
      if (filter.docTag && !doc.tagIds.includes(filter.docTag)) continue;
      docs.set(doc.id, doc);
      if (doc.issue) unavailable.push(doc);
      if (filter.tag ? doc.tagIds.includes(filter.tag) : doc.tagIds.length) direct.push(doc);
    }
    for (const row of this.rows.values()) {
      const doc = docs.get(row.documentId);
      if (!doc || doc.issue || filter.passages && !filter.passages.has(row.id)) continue;
      if (filter.tag && !row.tagIds.includes(filter.tag)) continue;
      if (row.review) { reviews.push(row); continue; }
      if (filter.notes && !row.note || filter.kind && row.kind !== filter.kind) continue;
      const agent = row.kind === "description" || row.kind === "alternative";
      if (agent && !filter.agents && !filter.kind || row.kind === "uncertain" && !filter.kind) continue;
      if (!this.textMatches(row, query)) continue;
      const part = agent ? additions : row.kind === "uncertain" ? uncertain : base;
      if (!part.has(doc.id)) part.set(doc.id, []);
      part.get(doc.id).push(row);
    }

    const groups = [], found = new Set();
    const counts = {source:0, agent:0, uncertain:0};
    for (const [kind, part] of [["source",base], ["agent",additions], ["uncertain",uncertain]]) {
      for (const [id, rows] of part) {
        found.add(id);
        counts[kind] += rows.length;
        groups.push({key:kind + ":" + id, kind, doc:docs.get(id), rows});
      }
    }
    const missing = [...docs.values()].filter(doc => !doc.issue && !found.has(doc.id));
    // Revealing checked items bypasses text filters, never verification. This
    // list cannot make a deleted or newly disputed item eligible for a write.
    if (selectedOnly) {
      if (selectedOnly.documents) {
        direct.length = 0;
        for (const doc of docs.values()) if (selectedOnly.ids.has(doc.id)) direct.push(doc);
      } else {
        const selection = new Map();
        for (const item of this.rows.values()) {
          if (!selectedOnly.ids.has(item.id) || item.review || !docs.has(item.documentId) || docs.get(item.documentId).issue) continue;
          if (!selection.has(item.documentId)) selection.set(item.documentId, []);
          selection.get(item.documentId).push(item);
        }
        groups.length = 0;
        for (const [id, rows] of selection) groups.push({key:"checked:" + id, kind:"checked", doc:docs.get(id), rows});
      }
    }
    return {docs, direct, groups, counts, reviews, missing, unavailable, found, sourceDocuments:base.size};
  }
}

// Longest unchanged edges give a conservative, contiguous difference. Never
// normalize words or turn a proposed location into an accepted assignment.
function tagDifference(saved, proposed) {
  const left = [...saved], right = [...proposed];
  let start = 0, tail = 0;
  while (start < left.length && left[start] === right[start]) start++;
  while (tail < Math.min(left.length, right.length) - start && left[left.length - tail - 1] === right[right.length - tail - 1]) tail++;
  const parts = chars => [chars.slice(0, start), chars.slice(start, chars.length - tail), chars.slice(chars.length - tail)]
    .map(part => part.join(""));
  return [parts(left), parts(right)];
}
