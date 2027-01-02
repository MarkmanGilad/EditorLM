"use strict";

// Keep the two native actions recognizable even if a translated label is missing.
const tagActions = {tagDocument:"Tag document…", tagPassage:"Tag passage…"};
let numberFormat, numberLocale;
function numberText(count) {
  const locale = document.documentElement.lang;
  if (numberLocale !== locale) {
    numberLocale = locale;
    numberFormat = new Intl.NumberFormat(locale, {useGrouping:false});
  }
  return numberFormat.format(count);
}
function t(key, fields = {}) {
  const messages = panelLanguages[document.documentElement.lang] || panelLanguages.en;
  const text = messages.strings[key] || panelLanguages.en.strings[key] || tagActions[key] || "";
  return text.replace(/\{(\w+)\}/g, (_, name) => {
    const value = fields[name];
    return typeof value === "number" ? numberText(value) : value;
  });
}
// Titles and accessibility names have no child nodes. Keep surrounding punctuation
// separate from project text, as <bdi dir="auto"> does for the visible content.
function plainText(value) {
  return value ? "\u2068" + value + "\u2069" : value;
}
function element(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  for (const child of children.flat()) if (child !== undefined && child !== false && child !== null) node.append(child);
  return node;
}
function line(...children) { return element("div", "line", ...children); }
function key(node, value) { node.dataset.key = value; return node; }
function isolated(value, className = "") {
  const part = element("bdi", className, value);
  part.dir = "auto";
  return part;
}
function locationText(value) {
  const part = isolated("", "location");
  for (const piece of value.split(/(\d+(?:[.:,/-]\d+)*(?:[–—-]\d+(?:[.:,/-]\d+)*)?)/u)) {
    if (/^\d/.test(piece)) {
      const number = isolated(piece);
      number.dir = "ltr";
      part.append(number);
    } else part.append(piece);
  }
  return part;
}
function icon(name) {
  const paths = {
    more:"M3 8h.1 M8 8h.1 M13 8h.1",
    clear:"M4 4l8 8M4 12l8-8",
    down:"M3.5 6l4.5 4 4.5-4",
    up:"M3.5 10l4.5-4 4.5 4",
    closed:"M6 3l4.5 5L6 13",
    copy:"M6 5.5h7.5v8H6z M10 3V2H2.5v8H4",
    note:"M2 2.5h12v9H7l-3.5 2v-2H2z M5 5.5h6M5 8h4",
    list:"M6 4h8M6 8h8M6 12h8M2 4h.5M2 8h.5M2 12h.5",
    filter:"M2 3h12L9.5 8v4.5L6.5 14V8z",
    file:"M3 1.5h6L13 5.5v9H3z M9 1.5v4h4M5.5 9h5M5.5 11.5H9",
    tag:"M2 2h6.2L14 7.8 8 14 2 8zM5 5h.3",
    expand:"M3 6l5-4 5 4M3 10l5 4 5-4",
    previous:"M10 3L5 8l5 5", next:"M6 3l5 5-5 5",
    original:"M8 3H2v11h11V8M6 10l8-8M9 2h5v5",
    search:"M10.8 10.8l3.5 3.5M12 7a5 5 0 11-10 0 5 5 0 0110 0"
  };
  const ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", name);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
function button(label, click, className = "", symbol) {
  const control = element("button", className, symbol ? icon(symbol) : label);
  control.type = "button";
  control.setAttribute("aria-label", label);
  control.title = label;
  control.onclick = click;
  return control;
}
function tool(label, symbol, click, className = "") {
  return button(label, click, "tool " + className, symbol);
}
function toggle(label, checked, change) {
  const input = element("input", "");
  input.type = "checkbox";
  input.checked = checked;
  input.setAttribute("aria-label", label);
  input.onchange = () => change(input.checked);
  return input;
}
function tagDot(tag) {
  const dot = element("span", "dot");
  if (/^#[0-9a-f]{6}$/i.test(tag.color)) dot.style.backgroundColor = tag.color;
  dot.setAttribute("aria-hidden", "true");
  return dot;
}
function labels(view, item) {
  const tags = item.tagIds.map(id => view.index.tags.get(id)).filter(Boolean);
  return element("div", "labels", tags.map(tag => {
    const label = element("span", "label", tagDot(tag), isolated(tag.name));
    label.title = plainText(tag.definition);
    return label;
  }));
}
function pathText(value, className) {
  const text = isolated("", className);
  text.dir = "ltr";
  for (const part of value.split(/([./\\-])/)) {
    if (part) text.append(/[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(part) ? isolated(part) : part);
  }
  return text;
}
function fileLabel(view, doc) {
  const {name, folder} = view.index.file(doc);
  const label = element("span", "filename", pathText(name), folder && pathText(folder, "folder"));
  label.title = pathTitle(doc.path);
  return label;
}
function kindLabel(kind) {
  switch (kind) {
    case "text": return t("text");
    case "row": return t("row");
    case "description": return t("description");
    case "alternative": return t("alternative");
    case "uncertain": return t("uncertain");
  }
}

function selectBox(view, item, label) {
  if (!view.multi) return;
  const control = toggle(t("select", {value:plainText(label)}), view.checked.has(item.id), checked => view.check(item.id, checked));
  return key(control, "check:" + item.id);
}

function toolsFor(view, item, isDoc) {
  const id = item.id, active = view.moreId === id;
  const actions = element("div", "actions");
  const run = type => view.perform({type, id});
  if (!isDoc) {
    const expanded = view.expanded.has(id);
    const full = key(tool(expanded ? t("collapse") : t("fullPassage"), expanded ? "up" : "expand",
      () => { view.active = id; view.expand(id); }), "expand:" + id);
    full.setAttribute("aria-expanded", String(expanded));
    actions.append(full);
    if (!item.review && item.kind !== "uncertain") {
      actions.append(key(tool(t("copy"), "copy", () => run("copy")), "copy:" + id));
    }
    actions.append(key(tool(item.note ? t("editNote") : t("addNote"), "note",
      () => run("note"), item.note ? "accent" : ""), "note:" + id));
    if (item.canOpenOriginal === true && !item.review) {
      actions.append(key(tool(t("openOriginal"), "original", () => run("original")), "original:" + id));
    }
  } else {
    actions.append(button(t("showPassages"), () => view.fromDocuments([id]), "link"));
  }
  const more = key(tool(t("moreActions"), "more", () => {
    view.moreId = active ? undefined : id;
    view.render();
  }), "more:" + id);
  more.setAttribute("aria-expanded", String(active));
  actions.append(more);
  if (!active) return actions;
  const menu = element("div", "commands");
  if (!item.review && !view.multi) {
    menu.append(
      button(isDoc ? t("tagDocument") : t("tagPassage"),
        () => view.perform({type:isDoc ? "tagDocuments" : "tagPassages", ids:[id]})),
      ...(item.tagIds.length ? [button(t("removeTags"),
        () => view.perform({type:isDoc ? "untagDocuments" : "untagPassages", ids:[id]}))] : []));
  }
  if (!isDoc) menu.append(button(t("deletePassage"), () => run("deletePassage")));
  menu.append(button(isDoc ? t("purgeDocument")
    : t("purgePassage"),
    () => run(isDoc ? "purgeDocument" : "purgePassage"), "danger"));
  return element("div", "", actions, menu);
}

// Identical icon buttons in different rows need a useful place name when
// navigating by Tab. The description is plain text, never a project-supplied ID.
function describeRow(row, reference, position) {
  const label = element("span", "", reference);
  label.id = "row-reference-" + position;
  label.hidden = true;
  row.setAttribute("aria-labelledby", label.id);
  for (const control of row.querySelectorAll("button:not([data-row])"))
    control.setAttribute("aria-describedby", label.id);
  row.append(label);
  return row;
}

function documentRow(view, doc, position) {
  const read = button(pathTitle(doc.path), () => view.open(doc.id), "read");
  read.dataset.row = doc.id;
  read.replaceChildren(fileLabel(view,doc));
  const count = view.index.counts.get(doc.id) || 0;
  read.append(doc.issue ? isolated(doc.issue,"warning") : element("span","muted",t("savedPassages") + " · " + numberText(count)));
  if (view.active === doc.id) read.setAttribute("aria-current", "true");
  const row = element("article", "document" + (view.active === doc.id ? " current" : ""),
    line(selectBox(view,doc,pathTitle(doc.path)), key(read,"row:" + doc.id)), labels(view,doc), toolsFor(view,doc,true));
  return describeRow(row, pathTitle(doc.path), position);
}

function reviewDetails(view, item) {
  const target = item.review.candidate;
  const details = element("div", "comparison", isolated(item.review.reason, "warning"));
  const compare = (name, parts) => {
    const body = isolated("", "quote");
    body.append(parts[0]);
    if (parts[1]) body.append(element("mark", "", parts[1]));
    body.append(parts[2]);
    details.append(element("strong", "", name), body);
  };
  const [oldText, newText] = target ? tagDifference(item.text, target) : [[item.text,"",""]];
  compare(t("savedText"), oldText);
  if (target) compare(t("proposedText"), newText);
  const run = type => view.perform({type, id:item.id});
  details.append(element("div", "wrap",
    target && button(t("approve"), () => run("approve"), "primary"),
    button(t("reselect"), () => run("reselect"), "secondary"),
    button(t("skip"), () => view.skip(item.id), "link")));
  return details;
}

function passageRow(view, item, position) {
  const {id,kind,location,review,caveat} = item;
  const active = view.active === id, full = view.expanded.has(id);
  const name = view.index.docs.get(item.documentId).path;
  const reference = [pathTitle(name), ...[location, kindLabel(kind), caveat].filter(Boolean).map(plainText)].join(" · ");
  const preview = full ? item.text : item.text.slice(0, 360).replace(/[\ud800-\udbff]$/, "");
  const read = key(button([reference,plainText(preview.slice(0,150).replace(/[\ud800-\udbff]$/, ""))].join(" · "), () => view.open(id), "read"), "row:" + id);
  read.dataset.row = id;
  read.title = review ? t("compare") : t("openPassage");
  read.replaceChildren(element("span", "meta", locationText(location), element("span", "kind", kindLabel(kind))));
  if (caveat) read.append(isolated(caveat,"warning"));
  if (!review || !full) read.append(isolated(preview, full ? "quote" : "quote preview"));
  if (review && !full) read.append(isolated(review.reason, "warning"));
  if (active) read.setAttribute("aria-current", "true");
  const row = element("article", "passage" + (active ? " current" : ""), line(selectBox(view,item,reference),read));
  if (full) {
    if (review) row.append(reviewDetails(view,item));
    if (item.before || item.after) row.append(element("div", "context",
      item.before && element("div", "", element("strong","",t("before")), isolated(item.before)),
      item.after && element("div", "", element("strong","",t("after")), isolated(item.after))));
    row.append(labels(view,item));
    if (item.note) row.append(element("div", "annotation", element("strong","",t("note")), isolated(item.note)));
  }
  row.append(toolsFor(view,item,false));
  if (view.failureId === id) row.append(element("div", "warning", view.failureText));
  return describeRow(row, [name,location].filter(Boolean).join(" · "), position);
}
