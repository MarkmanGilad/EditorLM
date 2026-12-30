"use strict";

function searchBox(label, value, id, onInput) {
  const input = key(element("input", ""), id);
  input.type = "search";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.dir = "auto";
  input.value = value;
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.oninput = e => { if (!e.isComposing) onInput(input.value); };
  input.oncompositionend = () => onInput(input.value);
  const erase = tool(t("Clear ", "נקה ") + label, "clear", () => {
    input.value = "";
    input.focus();
    onInput("");
  });
  erase.hidden = !value;
  return element("div", "search", icon("search"), input, erase);
}

function dictionary(view) {
  const current = view.index.tags.get(view.filter.tag);
  const more = key(tool(t("More", "עוד"), "more", () => {
    view.menu = !view.menu;
    view.render();
  }), "menu");
  more.setAttribute("aria-expanded", String(view.menu));
  const region = element("section", "dictionary");
  if (!view.browse || !view.index.tags.size) {
    const label = current ? current.name : t("All passages", "כל הקטעים");
    const open = key(button(label, () => { view.browse = true; view.menu = false; view.render("name"); }, "chosen"), "chosen");
    open.replaceChildren(current ? tagDot(current) : icon("list"), isolated(label), icon("down"));
    open.title = current ? [current.name,current.definition].filter(Boolean).join(" · ") : t("Choose a tag", "בחירת תגית");
    open.setAttribute("aria-expanded","false");
    open.disabled = !view.index.tags.size;
    region.append(line(open, current && tool(t("All passages", "כל הקטעים"), "clear", () => view.chooseTag()), more));
  } else {
    const search = searchBox(t("Tag name", "שם תגית"), view.name, "name", value => {
      view.name = value;
      view.tagCursor = 0;
      view.tagLimit = 36;
      search.querySelector("button").hidden = !value;
      view.refreshDictionary();
    });
    const input = search.querySelector("input");
    input.setAttribute("role","combobox");
    input.setAttribute("aria-expanded","true");
    input.setAttribute("aria-autocomplete","list");
    input.setAttribute("aria-controls","tag-options");
    input.onkeydown = e => view.tagKeys(e);
    const initial = key(element("select","initials"),"initial");
    const label = t("By initial", "לפי אות");
    initial.title = label;
    initial.setAttribute("aria-label", label);
    initial.append(new Option(label, ""), ...view.index.initials.map(letter => new Option(letter,letter)));
    initial.onchange = () => {
      if (!initial.value) return;
      view.name = initial.value;
      view.anywhere = false;
      view.tagCursor = 0;
      view.tagLimit = 36;
      view.render("name");
    };
    const entire = t("Search anywhere in name", "חפש בכל השם");
    const all = key(button(t("All passages", "כל הקטעים"), () => view.chooseTag(), "link"),"all");
    const options = element("div", "options");
    options.id = "tag-options";
    options.setAttribute("role", "listbox");
    options.setAttribute("aria-label", t("Project tags", "תגיות בפרויקט"));
    const anywhere = element("label", "", key(toggle(entire,view.anywhere, value => {
      view.anywhere = value;
      view.tagCursor = 0;
      view.refreshDictionary();
    }), "anywhere"), entire);
    region.append(line(search, initial, more), element("div", "wrap names", anywhere, all), options);
  }
  if (view.menu) region.append(commands(view, current));
  return region;
}

function commands(view, current) {
  const action = (label,type,disabled = false,danger = false) => {
    const item = key(button(label, () => view.perform({type}), danger ? "danger" : ""), type);
    item.disabled = disabled;
    return item;
  };
  const menu = element("div", "commands",
    action(t("Undo tagging", "בטל תיוג"),"undo",!view.state.canUndo),
    action(t("Redo", "בצע שוב"),"redo",!view.state.canRedo),
    action(view.state.highlightsVisible ? t("Hide highlights", "הסתר הדגשות") : t("Show highlights", "הצג הדגשות"),"toggleHighlights"),
    action(t("Refresh", "רענן"),"refresh"));
  if (current) menu.append(element("strong", "", isolated(current.name)), isolated(current.definition, "muted"),
    button(t("Edit tag…", "ערוך תגית…"), () => view.perform({type:"editTag",id:current.id})),
    button(t("Delete tag from project…", "מחק תגית מהפרויקט…"), () => view.perform({type:"deleteTag",id:current.id}), "danger"));
  else if (view.index.tags.size) menu.append(button(t("Manage tags…", "ניהול תגיות…"), () => {
    view.browse = true;
    view.managing = true;
    view.menu = false;
    view.render("name");
  }));
  menu.append(action(t("Export all tags…", "ייצוא כל התיוגים…"),"export"),
    action(t("Tagging backups…", "גיבויי תיוג…"),"backups"),
    action(t("Restore…", "שחזור…"),"restore"),
    action(t("Help", "עזרה"),"help"),
    action(t("Permanently erase project tagging data…", "מחק לצמיתות את נתוני התיוג בפרויקט…"),"purgeProject",false,true));
  return menu;
}

function scopeLabels(view) {
  const filter = view.filter;
  const chips = element("div","wrap scopes");
  const chip = (text, remove) => {
    const control = button(t("Remove ", "הסר ") + text, remove, "chip");
    control.replaceChildren(isolated(text), icon("clear"));
    chips.append(control);
  };
  if (filter.documents) {
    const ids = [...filter.documents], doc = ids.length === 1 && view.index.docs.get(ids[0]);
    chip(doc ? doc.path : ids.length + t(" selected documents", " מסמכים שנבחרו"),
      () => view.changeScope({documents:undefined}));
  }
  if (filter.docTag) {
    const name = view.index.tags.get(filter.docTag)?.name ?? t("Tag unavailable", "התגית אינה זמינה");
    chip(t("Documents tagged “", "במסמכים עם ״") + name + t("”", "״"), () => view.changeScope({docTag:undefined}));
  }
  if (filter.passages) {
    chip(filter.passages.size + t(" specified passages", " קטעים שהוגדרו"), () => view.changeScope({passages:undefined}));
  }
  if (view.tab !== "docs" && view.tab !== "review") {
    if (filter.kind) chip(kindLabel(filter.kind), () => view.narrow({kind:""}));
    if (filter.notes) chip(t("With notes","עם הערות"), () => view.narrow({notes:false}));
    if (filter.agents && !filter.kind) chip(t("Agent additions","תוספות סוכן"), () => view.narrow({agents:false}));
  }
  return chips;
}

function filterControls(view) {
  const filter = view.filter;
  const trigger = key(tool(t("Filters", "מסננים"), "filter", () => {
    view.filtersOpen = !view.filtersOpen; view.render();
  }, view.filtersOpen ? "accent" : ""), "filters");
  trigger.setAttribute("aria-expanded",String(view.filtersOpen));
  const controls = element("div", "filters");
  const current = view.index.docs.get(view.state.currentDocumentId);
  if (view.tab === "passages" && !view.selectedOnly) {
    const input = searchBox(t("Filter saved passages", "סנן בקטעים השמורים"), filter.text, "query",
      text => view.narrow({text}));
    controls.append(line(input,trigger));
    if (view.filtersOpen) {
      const type = key(element("select",""),"kind");
      type.setAttribute("aria-label", t("Content type", "סוג תוכן"));
      type.append(new Option(t("All source content","כל תוכן המקור"),""),
        ...["text","row","description","alternative","uncertain"].map(kind => new Option(kindLabel(kind), kind)));
      type.value = filter.kind;
      type.onchange = () => view.narrow({kind:type.value,agents:false});
      const checkbox = (label, property) => element("label", "", key(toggle(label,filter[property],
        checked => view.narrow({[property]:checked})), property), label);
      controls.append(element("div", "filter-options", type,
        checkbox(t("With notes only","רק קטעים עם הערה"), "notes"),
        !filter.kind && checkbox(t("Include agent additions","כלול תוספות סוכן"), "agents"),
        current && button(t("Open document only", "המסמך הפתוח"), () => view.fromDocuments([current.id]), "link")));
    }
  }
  if ((filter.text || filter.kind || filter.notes || filter.agents || filter.tag || filter.docTag) && !view.selectedOnly) {
    controls.append(button(t("Clear filters", "נקה מסננים"), () => view.clearFilters(), "link clear-filters"));
  }
  return controls;
}

function tabBar(view) {
  const data = view.results;
  const n = data.counts.source + data.counts.agent + data.counts.uncertain;
  const group = element("div", "tabs");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label",t("Results","תוצאות"));
  const tab = (name,label,count) => {
    const item = key(button(label + " (" + count + ")", () => view.switchTab(name)), "tab:" + name);
    item.setAttribute("aria-pressed",String(view.tab === name));
    item.replaceChildren(label, " ", isolated(String(count),"count"));
    group.append(item);
  };
  tab("passages",t("Passages","קטעים"),n);
  tab("docs",t("Directly tagged documents","מסמכים שתויגו ישירות"),data.direct.length);
  if (data.reviews.length || view.tab === "review") tab("review",t("Review matches","לבדיקת שיוך"),data.reviews.length);
  return group;
}

function selectionBar(view) {
  const docs = view.tab === "docs", ids = [...view.checked.keys()], count = ids.length;
  const hidden = ids.filter(id => !view.visible.has(id));
  const documents = docs ? 0 : new Set(ids.map(id => view.checked.get(id))).size;
  const text = docs
    ? t(count === 1 ? "1 document selected" : count + " documents selected", count === 1 ? "מסמך אחד נבחר" : count + " מסמכים נבחרו")
    : t((count === 1 ? "1 passage" : count + " passages") + (count ? " in " + documents + (documents === 1 ? " document" : " documents") : "") + " selected",
      count === 1 ? "קטע אחד נבחר" : count + " קטעים נבחרו" + (!count ? "" : documents === 1 ? " ממסמך אחד" : " מתוך " + documents + " מסמכים"));
  const selected = element("strong", "grow", text);
  const exit = key(tool(t("Clear selection", "נקה בחירה"), "clear", () => view.endSelection()), "end");
  const bar = element("section", "selection", line(selected,exit));
  const apply = remove => view.perform({type:docs ? (remove ? "untagDocuments" : "tagDocuments")
    : (remove ? "untagPassages" : "tagPassages"), ids}, true);
  const tag = docs
    ? count === 1 ? t("Tag document…", "תייג מסמך…") : t("Tag " + count + " documents…", "תייג " + count + " מסמכים…")
    : count === 1 ? t("Tag passage…", "תייג קטע…") : t("Tag " + count + " passages…", "תייג " + count + " קטעים…");
  const assign = key(button(tag, () => apply(false), "primary"), "assign");
  const remove = key(button(t("Remove tags…","הסר תגיות…"), () => apply(true), "secondary"), "remove");
  assign.disabled = remove.disabled = !count || !!hidden.length;
  if (hidden.length) {
    const warning = t(hidden.length + " hidden or unavailable", hidden.length === 1 ? "אחד מוסתר או לא זמין" : hidden.length + " מוסתרים או לא זמינים");
    if (view.compact) selected.append(" ", element("span","warning",warning));
    else bar.append(element("div","warning",warning));
    bar.append(element("div", "wrap", !view.selectedOnly && button(t("Show selected", "הצג את הנבחרים"), () => view.revealChecks(true), "link"),
      button(t("Deselect hidden", "הסר מהבחירה את המוסתרים"), () => {
        for (const id of hidden) view.checked.delete(id);
        view.render("end");
      }, "link")));
  }
  if (count) {
    const actions = element("div","wrap", assign,remove);
    actions.hidden = view.compact && !!hidden.length;
    bar.append(actions);
  }
  return bar;
}
