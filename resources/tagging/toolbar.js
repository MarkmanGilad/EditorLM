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
  const erase = tool(t("clear", {value:label}), "clear", () => {
    input.value = "";
    input.focus();
    onInput("");
  });
  erase.hidden = !value;
  return element("div", "search", icon("search"), input, erase);
}

function dictionary(view) {
  const current = view.index.tags.get(view.filter.tag);
  const more = key(tool(t("more"), "more", () => {
    view.menu = !view.menu;
    view.render();
  }), "menu");
  more.setAttribute("aria-expanded", String(view.menu));
  const region = element("section", "dictionary");
  if (!view.browse || !view.index.tags.size) {
    const label = current ? current.name : t("allPassages");
    const open = key(button(label, () => { view.browse = true; view.menu = false; view.render("name"); }, "chosen"), "chosen");
    open.replaceChildren(current ? tagDot(current) : icon("list"), isolated(label), icon("down"));
    open.title = current ? [current.name,current.definition].filter(Boolean).map(plainText).join(" · ") : t("chooseTag");
    open.setAttribute("aria-expanded","false");
    open.disabled = !view.index.tags.size;
    region.append(line(open, current && tool(t("allPassages"), "clear", () => view.chooseTag()), more));
  } else {
    const search = searchBox(t("tagName"), view.name, "name", value => {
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
    const label = t("initial");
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
    const entire = t("anywhere");
    const all = key(button(t("allPassages"), () => view.chooseTag(), "link"),"all");
    const options = element("div", "options");
    options.id = "tag-options";
    options.setAttribute("role", "listbox");
    options.setAttribute("aria-label", t("projectTags"));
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
    action(t("undo"),"undo",!view.state.canUndo),
    action(t("redo"),"redo",!view.state.canRedo),
    action(view.state.highlightsVisible ? t("hideHighlights") : t("showHighlights"),"toggleHighlights"),
    action(t("refresh"),"refresh"));
  if (current) menu.append(element("strong", "", isolated(current.name)), isolated(current.definition, "muted"),
    button(t("editTag"), () => view.perform({type:"editTag",id:current.id})),
    button(t("deleteTag"), () => view.perform({type:"deleteTag",id:current.id}), "danger"));
  else if (view.index.tags.size) menu.append(button(t("manage"), () => {
    view.browse = true;
    view.managing = true;
    view.menu = false;
    view.render("name");
  }));
  menu.append(action(t("export"),"export"),
    action(t("backups"),"backups"),
    action(t("restore"),"restore"),
    action(t("help"),"help"),
    action(t("purgeProject"),"purgeProject",false,true));
  return menu;
}

function scopeLabels(view) {
  const filter = view.filter;
  const chips = element("div","wrap scopes");
  const chip = (text, remove, path = false) => {
    const control = button(t("remove", {value:path ? pathTitle(text) : plainText(text)}), remove, "chip");
    control.replaceChildren(path ? pathText(text) : isolated(text), icon("clear"));
    chips.append(control);
  };
  if (filter.documents) {
    const ids = [...filter.documents], doc = ids.length === 1 && view.index.docs.get(ids[0]);
    chip(doc ? doc.path : t(ids.length === 1 ? "selectedDocumentsOne" : "selectedDocumentsMany", {count:ids.length}),
      () => view.changeScope({documents:undefined}), !!doc);
  }
  if (filter.docTag) {
    const name = view.index.tags.get(filter.docTag)?.name ?? t("unavailableTag");
    chip(t("docTag", {name:plainText(name)}), () => view.changeScope({docTag:undefined}));
  }
  if (filter.passages) {
    chip(t("specifiedPassages", {count:filter.passages.size}), () => view.changeScope({passages:undefined}));
  }
  if (view.tab !== "docs" && view.tab !== "review") {
    if (filter.kind) chip(kindLabel(filter.kind), () => view.narrow({kind:""}));
    if (filter.notes) chip(t("withNotes"), () => view.narrow({notes:false}));
    if (filter.agents && !filter.kind) chip(t("agentAdditions"), () => view.narrow({agents:false}));
  }
  return chips;
}

function filterControls(view) {
  const filter = view.filter;
  const trigger = key(tool(t("filters"), "filter", () => {
    view.filtersOpen = !view.filtersOpen; view.render();
  }, view.filtersOpen ? "accent" : ""), "filters");
  trigger.setAttribute("aria-expanded",String(view.filtersOpen));
  const controls = element("div", "filters");
  const current = view.index.docs.get(view.state.currentDocumentId);
  if (view.tab === "passages" && !view.selectedOnly) {
    const input = searchBox(t("filterPassages"), filter.text, "query",
      text => view.narrow({text}));
    controls.append(line(input,trigger));
    if (view.filtersOpen) {
      const type = key(element("select",""),"kind");
      type.setAttribute("aria-label", t("contentType"));
      type.append(new Option(t("allSources"),""),
        ...["text","row","description","alternative","uncertain"].map(kind => new Option(kindLabel(kind), kind)));
      type.value = filter.kind;
      type.onchange = () => view.narrow({kind:type.value,agents:false});
      const checkbox = (label, property) => element("label", "", key(toggle(label,filter[property],
        checked => view.narrow({[property]:checked})), property), label);
      controls.append(element("div", "filter-options", type,
        checkbox(t("notesOnly"), "notes"),
        !filter.kind && checkbox(t("includeAdditions"), "agents"),
        current && button(t("openDocumentOnly"), () => view.fromDocuments([current.id]), "link")));
    }
  }
  if ((filter.text || filter.kind || filter.notes || filter.agents || filter.tag || filter.docTag) && !view.selectedOnly) {
    controls.append(button(t("clearFilters"), () => view.clearFilters(), "link clear-filters"));
  }
  return controls;
}

function tabBar(view) {
  const data = view.results;
  const n = data.counts.source + data.counts.agent + data.counts.uncertain;
  const group = element("div", "tabs");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label",t("results"));
  const tab = (name,label,count) => {
    const item = key(button(label + " (" + numberText(count) + ")", () => view.switchTab(name)), "tab:" + name);
    item.setAttribute("aria-pressed",String(view.tab === name));
    item.replaceChildren(label, " ", isolated(numberText(count),"count"));
    group.append(item);
  };
  tab("passages",t("passages"),n);
  tab("docs",t("directDocuments"),data.direct.length);
  if (data.reviews.length || view.tab === "review") tab("review",t("reviewMatches"),data.reviews.length);
  return group;
}

function selectionBar(view) {
  const docs = view.tab === "docs", ids = [...view.checked.keys()], count = ids.length;
  const hidden = ids.filter(id => !view.visible.has(id));
  const documents = docs ? 0 : new Set(ids.map(id => view.checked.get(id))).size;
  const label = docs ? (count === 1 ? "selectedDocumentsOne" : "selectedDocumentsMany")
    : !count ? "selectedNone" : count === 1 ? "selectedOne" : documents === 1 ? "selectedInOne" : "selectedInMany";
  const text = t(label, {count, documents});
  const selected = element("strong", "grow", text);
  const exit = key(tool(t("clearSelection"), "clear", () => view.endSelection()), "end");
  const bar = element("section", "selection", line(selected,exit));
  const apply = remove => view.perform({type:docs ? (remove ? "untagDocuments" : "tagDocuments")
    : (remove ? "untagPassages" : "tagPassages"), ids}, true);
  const tag = docs ? t(count === 1 ? "tagDocument" : "tagDocuments", {count})
    : t(count === 1 ? "tagPassage" : "tagPassages", {count});
  const assign = key(button(tag, () => apply(false), "primary"), "assign");
  const remove = key(button(t("removeTags"), () => apply(true), "secondary"), "remove");
  assign.disabled = remove.disabled = !count || !!hidden.length;
  if (hidden.length) {
    const warning = t(hidden.length === 1 ? "hiddenOne" : "hiddenMany", {count:hidden.length});
    if (view.compact) selected.append(" ", element("span","warning",warning));
    else bar.append(element("div","warning",warning));
    bar.append(element("div", "wrap", !view.selectedOnly && button(t("showSelected"), () => view.revealChecks(true), "link"),
      button(t("deselectHidden"), () => {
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
