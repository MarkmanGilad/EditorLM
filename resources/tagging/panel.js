"use strict";

// Ephemeral per-webview state. Deliberately no getState, storage or editor settings.
(() => {
  const api = acquireVsCodeApi();
  const root = document.getElementById("panel"), notice = document.getElementById("notice"), live = document.getElementById("live");
  const pageSize = 36;
  const shortView = window.matchMedia("(max-height: 235px)");
  const defaults = () => ({text:"", kind:"", notes:false, agents:false});
  const focusByKey = value => [...root.querySelectorAll("[data-key]")].find(node => node.dataset.key === value);

  // Keep keyboard focus visible under the sticky document heading, including
  // after zoom or a narrower sidebar. A passive refresh retains the reading position.
  function revealControl(node, preserveTop = false) {
    if (!node?.matches(":focus-visible")) return;
    const scroll = node.closest(".scroll");
    if (!scroll) return;
    const frame = scroll.getBoundingClientRect();
    const fits = target => {
      const box = target.getBoundingClientRect();
      const heading = target.closest("article")?.closest(".result-group")?.firstElementChild;
      const sticky = heading && getComputedStyle(heading).position === "sticky";
      const top = frame.top + (sticky ? heading.getBoundingClientRect().height : 0);
      return box.top >= top - 1 && Math.min(box.bottom,box.top + frame.bottom - top) <= frame.bottom + 1;
    };
    if (fits(node)) return;
    if (preserveTop) {
      const row = [...scroll.querySelectorAll("[data-row]")].find(fits);
      if (row) return row.focus({preventScroll:true});
    }
    node.scrollIntoView({block:node.getBoundingClientRect().height > frame.height * .7 ? "start" : "nearest"});
  }

  class Panel {
    constructor() {
      this.filter = defaults();
      this.tab = "passages";
      this.name = "";
      this.tagLimit = 36;
      this.tagCursor = 0;
      this.browse = true;
      this.page = 0;
      this.expanded = new Set();
      this.closed = new Set();
      this.checked = new Map();
      this.failureText = "";
    }

    message(text, ...actions) {
      this.batchUndo = undefined;
      const top = this.compact ? this.scroll.scrollTop : undefined;
      const restore = !text && notice.contains(document.activeElement) && this.noticeFocus;
      this.noticeFocus = undefined;
      notice.replaceChildren();
      if (text) {
        const dismiss = key(tool(t("Dismiss","סגור"),"clear",() => this.message("")),"dismiss");
        notice.append(element("span","grow",text),...actions,dismiss);
        if (this.compact) this.scroll.scrollTop = 0;
      } else if (top === 0 && this.noticeTop) {
        // Restore the reading position on dismissal, unless the user has moved on.
        this.scroll.scrollTop = this.noticeTop;
      }
      this.noticeTop = text ? top : undefined;
      if (restore) focusByKey(restore)?.focus();
    }

    syncBatchUndo() {
      const entry = this.batchUndo;
      if (!entry) return;
      const current = this.state;
      if (current?.canUndo && current.undoBatchFor === entry.from) {
        entry.button.disabled = false;
      } else if (current?.token !== entry.from) {
        entry.button.remove();
        this.batchUndo = undefined;
      } else {
        // The success message can precede the projection produced by this save.
        entry.button.disabled = true;
      }
    }

    update(data) {
      if (data.type === "unavailable" || data.type === "state" && data.state.error) {
        this.batchUndo = undefined;
        this.state = data.state;
        const retry = () => this.state ? this.perform({type:"refresh"}) : api.postMessage({type:"retry"});
        const error = this.state?.error || t("Could not load tagging data.", "לא ניתן לטעון את נתוני התיוג.");
        notice.replaceChildren();
        live.replaceChildren();
        root.setAttribute("aria-busy","false");
        root.replaceChildren(element("section","blank",element("p","warning",error),
          button(t("Try again","נסה שוב"),retry,"primary"),
          this.state && button(t("Backups…","גיבויים…"), () => this.perform({type:"backups"}),"link"),
          this.state && button(t("Restore…","שחזור…"), () => this.perform({type:"restore"}),"link")));
        return;
      }
      if (data.type === "result") return this.finish(data);
      if (data.type !== "state") return;
      this.state = data.state;
      this.syncBatchUndo();
      const next = new TagResults(this.state);
      const removed = this.pruneChecks(next);
      this.index = next;
      if (removed && this.selectedOnly && !this.checked.size) this.revealChecks(false);
      if (this.filter.tag && !this.index.tags.has(this.filter.tag)) {
        this.filter.tag = undefined;
        this.message(t("This tag was removed.", "התגית הוסרה."));
      }
      if (data.focus) {
        this.render();
        this.focus(data.focus);
      } else this.render();
      if (removed) {
        const text = t(removed === 1 ? "One changed or unavailable item was deselected." :
          removed + " changed or unavailable items were deselected.",
          removed === 1 ? "פריט שהשתנה או אינו זמין הוסר מהבחירה." :
            removed + " פריטים שהשתנו או אינם זמינים הוסרו מהבחירה.");
        // A simultaneous focus request may already be asking before a scope change.
        if (data.focus && notice.childNodes.length) notice.prepend(element("span","grow",text));
        else this.message(text);
      }
    }

    // Compare the complete projections, never a filtered list, collapsed group or
    // page. Once checked, an ID cannot silently acquire a different target.
    pruneChecks(next) {
      const count = this.checked.size;
      for (const [id, documentId] of this.checked) {
        const doc = next.docs.get(documentId), oldDoc = this.index.docs.get(documentId);
        if (!doc?.selectionKey || doc.issue || doc.selectionKey !== oldDoc?.selectionKey || doc.path !== oldDoc.path) {
          this.checked.delete(id);
          continue;
        }
        if (this.tab === "docs") continue;
        const row = next.rows.get(id), old = this.index.rows.get(id);
        if (!row?.selectionKey || row.review || row.documentId !== documentId || row.selectionKey !== old?.selectionKey ||
            row.text !== old.text || row.note !== old.note || row.kind !== old.kind) this.checked.delete(id);
      }
      return count - this.checked.size;
    }

    perform(action, bulk = false) {
      if (this.pending || !this.state) return;
      if (bulk && (!action.ids.length || action.ids.length !== this.checked.size ||
          action.ids.some(id => !this.checked.has(id) || !this.visible.has(id)))) return;
      this.pending = {action, bulk, token:this.state.token};
      this.failureId = undefined;
      this.message("");
      root.setAttribute("aria-busy","true");
      api.postMessage({type:"perform", token:this.state.token, action});
    }

    finish({status,token}) {
      if (!this.pending || token !== undefined && this.pending.token !== token) return;
      const {action, bulk, token:from} = this.pending;
      this.pending = undefined;
      root.setAttribute("aria-busy","false");
      if (!this.state || this.state.error) return;
      if (status === "cancelled") return;
      if (status !== "done") {
        this.failureText = status === "stale"
          ? t("The list changed. Review your selection.", "הרשימה השתנתה. בדקו את הבחירה.")
          : action.type === "copy" ? t("Copy failed. Refresh and try again.", "ההעתקה נכשלה. רעננו ונסו שוב.")
          : t("The action did not finish. Refresh and try again.", "הפעולה לא הושלמה. רעננו ונסו שוב.");
        this.failureId = action.id;
        this.message(this.failureText, button(t("Refresh","רענן"), () => this.perform({type:"refresh"}), "link"));
        this.render();
        return;
      }
      this.menu = false;
      this.moreId = undefined;
      if (bulk) {
        const documentCount = new Set(this.checked.values()).size;
        this.endSelection();
        const count = action.ids.length, docs = action.type.endsWith("Documents");
        const passages = t(count === 1 ? "1 passage" : count + " passages",count === 1 ? "קטע אחד" : count + " קטעים");
        const documents = t(documentCount === 1 ? "1 document" : documentCount + " documents",
          documentCount === 1 ? "מסמך אחד" : documentCount + " מסמכים");
        const details = docs ? documents : passages + " · " + documents;
        const actions = [];
        if (action.type === "tagPassages") actions.push(button(t("Show tagged passages", "הצג קטעים שתויגו"),
          () => this.focus({passageIds:action.ids}), "link"));
        if (action.type === "tagDocuments") actions.push(button(t("Show passages from these documents", "הצג קטעים ממסמכים אלה"),
          () => this.fromDocuments(action.ids), "link"));
        const undo = button(t("Undo tagging", "בטל תיוג"), () => {
          if (this.batchUndo?.button === undo && this.state?.canUndo && this.state.undoBatchFor === from)
            this.perform({type:"undo"});
        }, "link");
        this.message(t("Saved · ", "נשמר · ") + details, ...actions, undo);
        this.batchUndo = {from, button:undo};
        this.syncBatchUndo();
      }
      if (action.type === "approve" || action.type === "reselect") this.skip(action.id);
      if (action.type === "copy") live.textContent = t("Copied with reference", "הועתק עם הפניה");
      this.render();
    }

    guard(change) {
      if (!this.checked.size) {
        if (this.selectedOnly) this.endSelection();
        this.multi = false;
        change();
        return;
      }
      this.message(t(this.compact ? "Finish or clear selection to switch." : "Finish or clear the selection before switching.",
        "סיימו או נקו את הבחירה לפני המעבר."),
        button(t("Clear and continue","נקה בחירה והמשך"), () => {
          this.message("");
          this.endSelection();
          change();
        }, "link"));
      // A keyboard switch scrolls its own tab out of view. Focus the safe action
      // and let Escape return to that tab without clearing any checks.
      if (this.compact && document.activeElement.matches(":focus-visible")) {
        this.noticeFocus = document.activeElement.dataset.key || "tab:" + this.tab;
        focusByKey("dismiss").focus();
      }
    }

    changeScope(patch) {
      this.guard(() => {
        this.message("");
        Object.assign(this.filter,patch);
        this.page = 0;
        this.closed.clear();
        this.browse = this.filtersOpen = false;
        this.tab = "passages";
        this.render("chosen", true);
      });
    }

    fromDocuments(ids) {
      this.changeScope({...defaults(), documents: new Set(ids), docTag:undefined, passages:undefined, tag:undefined});
    }

    switchTab(next) {
      if (this.tab === next) return;
      this.guard(() => {
        this.message("");
        if (next === "review") this.beforeReview = {tab:this.tab, active:this.active, page:this.page, top:this.scroll.scrollTop};
        this.tab = next;
        this.page = 0;
        this.active = this.moreId = undefined;
        this.browse = false;
        this.render("tab:" + next, true);
        if (next === "review" && this.list.length) this.open(this.list[0].id);
      });
    }

    skip(id) {
      const index = this.list.findIndex(item => item.id === id);
      if (index >= 0 && index + 1 < this.list.length) return this.open(this.list[index + 1].id);
      if (index < 0 && this.list.length) return this.open(this.list[0].id);
      const back = this.beforeReview || {tab:"passages",page:0,top:0};
      this.tab = back.tab;
      this.active = back.active;
      this.page = back.page;
      this.render("tab:" + this.tab);
      this.scroll.scrollTop = back.top;
      revealControl(document.activeElement,true);
    }

    focus(request) {
      if (request.passageId) {
        const id = request.passageId, item = this.index.rows.get(id);
        if (!item || this.index.docs.get(item.documentId)?.issue) {
          this.message(t("This passage is unavailable.", "הקטע אינו זמין כרגע."));
          return;
        }
        if (!this.visible.has(id) || this.tab === "docs") {
          return this.guard(() => {
            this.filter = {...defaults(),passages:new Set([id]),kind:item.kind};
            this.tab = item.review ? "review" : "passages";
            this.closed.clear();
            this.render();
            this.reveal(id);
          });
        }
        this.reveal(id);
      } else if (request.documentIds || request.passageIds || request.review) {
        this.guard(() => {
          this.message("");
          this.filter = {...defaults(),
            documents:request.documentIds && new Set(request.documentIds),
            passages:request.passageIds && new Set(request.passageIds),
            agents:!!request.passageIds?.some(id => ["alternative","description"].includes(this.index.rows.get(id)?.kind))};
          this.tab = request.review ? "review" : "passages";
          this.browse = this.menu = this.filtersOpen = false;
          this.active = undefined;
          this.page = 0;
          this.closed.clear();
          this.render("chosen",true);
          if (request.review && this.list.length) this.reveal(this.list[0].id);
        });
      }
    }

    reveal(id) {
      this.browse = this.menu = false;
      this.active = id;
      this.expanded.add(id);
      this.jump(id);
    }

    narrow(patch) {
      Object.assign(this.filter,patch);
      this.page = 0;
      this.render();
    }

    clearFilters() {
      const clear = () => this.narrow({...defaults(),tag:undefined,docTag:undefined});
      if (this.filter.docTag) this.guard(clear); else clear();
    }

    chooseTag(id) {
      this.message("");
      this.filter.tag = id;
      this.active = undefined;
      this.browse = this.menu = this.anywhere = false;
      this.name = "";
      this.tagCursor = this.page = 0;
      this.closed.clear();
      if (!this.multi) {
        const data = this.index.project(this.filter);
        this.tab = !data.groups.length && data.direct.length ? "docs" : "passages";
      }
      if (this.managing && id) this.menu = true;
      this.managing = false;
      this.render("chosen",true);
    }

    refreshDictionary() {
      const list = document.getElementById("tag-options");
      if (!list) return;
      const input = focusByKey("name");
      const matches = this.index.findTags(this.name,this.anywhere);
      this.matches = matches;
      this.tagCursor = Math.max(0,Math.min(matches.length - 1, this.tagCursor));
      const tags = matches.slice(0,this.tagLimit).map(({tag},i) => {
        const item = button(tag.name, () => this.chooseTag(tag.id), "option");
        item.id = "option-" + i;
        item.tabIndex = -1;
        item.title = tag.definition || tag.name;
        item.setAttribute("role","option");
        item.setAttribute("aria-selected",String(this.filter.tag === tag.id));
        item.setAttribute("aria-setsize",String(matches.length));
        item.setAttribute("aria-posinset",String(i+1));
        item.replaceChildren(tagDot(tag), isolated(tag.name));
        return item;
      });
      list.replaceChildren(...tags);
      if (matches.length > tags.length) list.append(button(t("More tags","עוד תגיות"),
        () => { this.tagLimit += 36; this.refreshDictionary(); input.focus(); }, "link"));
      if (!tags.length) list.append(element("div","muted",
        this.anywhere ? t("No matching tags.", "אין תגיות מתאימות.") : t("No tags starting with ","אין תגיות שמתחילות ב־"), !this.anywhere && isolated(this.name)));
      list.scrollTop = 0;
      this.markTag();
      live.textContent = t("Matching tags", "תגיות מתאימות") + " · " + matches.length;
    }

    markTag() {
      const input = focusByKey("name"), option = document.getElementById("option-" + this.tagCursor);
      document.querySelector(".option.pointed")?.classList.remove("pointed");
      if (option) {
        option.classList.add("pointed");
        input.setAttribute("aria-activedescendant",option.id);
      } else input.removeAttribute("aria-activedescendant");
    }

    tagKeys(event) {
      if (this.pending || event.isComposing || !this.matches.length) return;
      if (event.key === "Enter") {
        event.preventDefault();
        return this.chooseTag(this.matches[this.tagCursor].tag.id);
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      this.tagCursor = Math.min(this.matches.length-1, Math.max(0,this.tagCursor + (event.key === "ArrowDown" ? 1 : -1)));
      if (this.tagCursor >= this.tagLimit) { this.tagLimit += 36; this.refreshDictionary(); }
      this.markTag();
      document.getElementById("option-" + this.tagCursor)?.scrollIntoView({block:"nearest"});
    }

    endSelection() {
      this.multi = false;
      this.checked.clear();
      if (this.selectedOnly) this.revealChecks(false);
      else this.render("multi");
    }

    revealChecks(value) {
      this.selectedOnly = value;
      if (value) {
        this.previousResults = {page:this.page,closed:this.closed,top:this.scroll.scrollTop};
        this.closed = new Set();
        this.page = 0;
        this.render("end",true);
      } else {
        const {page,closed,top} = this.previousResults;
        this.previousResults = undefined;
        this.page = page;
        this.closed = closed;
        this.render(this.multi ? "end" : "multi");
        this.scroll.scrollTop = top;
        revealControl(document.activeElement,true);
      }
    }

    check(id, value) {
      if (this.pending || !this.multi || !this.visible.has(id)) return;
      if (value) this.checked.set(id,this.tab === "docs" ? id : this.index.rows.get(id).documentId);
      else this.checked.delete(id);
      this.render();
      live.textContent = root.querySelector(".selection strong")?.textContent;
    }

    expand(id) {
      if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id);
      this.render("row:" + id);
      focusByKey("row:" + id)?.scrollIntoView({block:"nearest"});
    }

    open(id) {
      if (!this.visible.has(id)) return;
      this.active = id;
      if (this.tab === "review") { this.reveal(id); return; }
      this.jump(id);
      this.perform({type:this.tab === "docs" ? "openDocument" : "open",id});
    }

    jump(id) {
      const position = this.entries.findIndex(entry => entry.row?.id === id);
      if (position < 0) return;
      this.page = Math.floor(position / pageSize);
      this.render("row:" + id);
      const row = focusByKey("row:" + id), article = this.compact && row?.closest("article");
      // Include the actions, and the document name when both fit in the split.
      if (article && article.offsetHeight <= this.scroll.clientHeight) {
        const heading = article.previousElementSibling;
        if (heading?.matches(".group") && heading.offsetHeight + article.offsetHeight <= this.scroll.clientHeight)
          heading.scrollIntoView({block:"nearest"});
        article.scrollIntoView({block:"nearest"});
      } else row?.scrollIntoView({block:"nearest"});
    }

    keys(event) {
      if (event.isComposing || this.pending) return;
      const id = event.target.dataset.row;
      if (event.key === "Escape") {
        if (notice.childNodes.length) this.message("");
        else if (this.moreId) { const old = this.moreId; this.moreId = undefined; this.render("more:" + old); }
        else if (this.menu) { this.menu = false; this.render("menu"); }
        else if (this.browse) { this.browse = this.managing = false; this.render("chosen"); }
        else if (this.filtersOpen) { this.filtersOpen = false; this.render("filters"); }
        else if (this.selectedOnly) this.revealChecks(false);
        else if (this.multi && !this.checked.size) this.endSelection();
        else if (id && this.expanded.has(id)) this.expand(id);
        else return;
        event.preventDefault();
        return;
      }
      if (!id) return;
      const index = this.list.findIndex(item => item.id === id);
      if (event.key === " " && this.multi) {
        event.preventDefault();
        this.check(id,!this.checked.has(id));
      }
      if (["ArrowUp","ArrowDown","Home","End"].includes(event.key)) {
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? this.list.length - 1 :
          index + (event.key === "ArrowUp" ? -1 : 1);
        if (this.list[next]) this.jump(this.list[next].id);
      }
    }

    summary() {
      const {counts,sourceDocuments,docs,direct,reviews} = this.results;
      const heading = element("div", "summary");
      if (this.tab === "passages") {
        const details = element("div", "grow");
        const count = counts.source;
        if (count || !(counts.agent || counts.uncertain)) {
          const matched = sourceDocuments, total = docs.size;
          const contextual = !!(this.filter.docTag || this.filter.documents);
          const suffix = contextual && total !== matched ? t(" of " + total, " מתוך " + total) : "";
          const where = matched === 1 && !suffix ? t(" in 1 document", " במסמך אחד") :
            t(" in " + matched + suffix + " documents", " ב־" + matched + suffix + " מסמכים");
          details.append(t(count === 1 ? "1 passage" : count + " passages",count === 1 ? "קטע אחד" : count + " קטעים") + where);
        }
        if (counts.agent) details.append(element("div", "", t("Agent additions","תוספות סוכן") + " · " + counts.agent));
        if (counts.uncertain) details.append(element("div", "", t("Uncertain origin","מקור לא ודאי") + " · " + counts.uncertain));
        heading.append(details);
      } else if (this.tab === "docs" && direct.length) {
        heading.append(button(t("Show passages from these documents","הצג קטעים ממסמכים אלה"), () => {
          if (this.filter.tag) this.changeScope({...defaults(),docTag:this.filter.tag,tag:undefined,passages:undefined});
          else this.fromDocuments(direct.map(doc=>doc.id));
        }, "link grow"));
      } else if (this.tab === "review") {
        heading.append(t("Saved passages awaiting review","קטעים שממתינים לבדיקת שיוך") + " · " + reviews.length);
      }
      if (!this.multi && this.tab !== "review" && (this.tab === "docs" ? direct.length : this.results.groups.length)) {
        heading.append(key(button(t("Select multiple", "בחר כמה"), () => {
          this.multi = true;
          this.render("end");
          live.textContent = root.querySelector(".selection strong").textContent;
        }, "link"), "multi"));
      }
      return heading;
    }

    groupHeader(group) {
      const collapsed = this.closed.has(group.key);
      const control = key(button(group.doc.path, () => {
        if (collapsed) this.closed.delete(group.key); else this.closed.add(group.key);
        this.render();
      },"group"),"group:" + group.key);
      control.setAttribute("aria-expanded",String(!collapsed));
      control.replaceChildren(icon(collapsed ? "closed" : "down"),fileLabel(this,group.doc),isolated(String(group.rows.length),"count"));
      return control;
    }

    resultRows() {
      const entries = this.entries.slice(this.page * pageSize,(this.page + 1) * pageSize);
      const rows = element("section", "results");
      let previous, kind, container = rows;
      for (const [position,{group,row}] of entries.entries()) {
        if (group && previous !== group) {
          if (kind !== group.kind && ["agent","uncertain"].includes(group.kind)) rows.append(element("h3", "",
            group.kind === "agent" ? t("Agent additions", "תוספות סוכן") : t("Uncertain origin","מקור לא ודאי")));
          container = element("section", "result-group");
          rows.append(container);
          if (this.tab === "review") container.append(element("div","group",icon("file"),fileLabel(this,group.doc)));
          else container.append(this.groupHeader(group));
          kind = group.kind;
          previous = group;
        }
        if (row) container.append(this.tab === "docs" ? documentRow(this,row,position) : passageRow(this,row,position));
      }
      if (!entries.length) {
        const text = this.tab === "review" ? t("No matches to review.", "אין שיוכים לבדיקה.") :
          this.tab === "docs" ? t("No directly tagged documents.", "אין מסמכים שתויגו ישירות.") :
          t("No passages match these filters.", "אין קטעים במסננים האלה.");
        rows.append(element("p","muted empty", text));
        if (this.tab === "passages" && this.results.direct.length) {
          rows.append(button(t("Show directly tagged documents", "הצג מסמכים שתויגו ישירות"), () => this.switchTab("docs"), "link"));
        }
      }
      if (this.pages > 1) {
        const move = by => {
          this.page += by;
          const first = this.entries[this.page * pageSize];
          this.render(first.row ? "row:" + first.row.id : "group:" + first.group.key,true);
          this.scroll.querySelector(".results")?.scrollIntoView();
        };
        const prev = button(t("Previous page","עמוד קודם"), () => move(-1),"link");
        const next = button(t("Next page","עמוד הבא"), () => move(1),"link");
        prev.disabled = this.page === 0;
        next.disabled = this.page + 1 === this.pages;
        rows.append(element("div","pages",prev,isolated((this.page+1) + " / " + this.pages),next));
      }
      if (this.tab === "passages" && !this.selectedOnly) {
        const add = (title,docs) => {
          if (!docs.length) return;
          const block = element("details","footnote",element("summary","",title + " · " + docs.length));
          let start = 0;
          const more = button(t("More documents","עוד מסמכים"), () => append(), "link");
          const append = () => {
            more.remove();
            for (const doc of docs.slice(start,start+pageSize)) {
              const action = button(doc.path, () => this.perform({type:"openDocument",id:doc.id}),"link");
              action.replaceChildren(fileLabel(this,doc));
              block.append(element("div","",action,doc.issue && isolated(doc.issue,"warning")));
            }
            start += pageSize;
            if (start < docs.length) block.append(more);
          };
          block.ontoggle = () => { if (block.open && !start) append(); };
          rows.append(block);
        };
        add(t("Could not verify","לא ניתן לאמת את הקטעים"),this.results.unavailable);
        if (this.filter.documents || this.filter.docTag) add(t("No matching passages","ללא קטעים מתאימים"),this.results.missing);
      }
      return rows;
    }

    navigation() {
      const index = this.list.findIndex(item => item.id === this.active);
      if (index < 0 || this.tab !== "passages") return;
      const go = offset => this.open(this.list[index + offset].id);
      const prev = key(tool(t("Previous","הקודם"),"previous",() => go(-1)),"prev");
      const next = key(tool(t("Next","הבא"),"next",() => go(1)),"next");
      const back = key(button(t("Back to passage","חזרה לקטע"), () => this.jump(this.active),"link"),"back");
      prev.disabled = index === 0;
      next.disabled = index + 1 >= this.list.length;
      const status = element("span", "position", t((index+1) + " of " + this.list.length,(index+1) + " מתוך " + this.list.length));
      status.setAttribute("role","status");
      return element("nav", "",prev,status,next,back);
    }

    fitSelection() {
      if (!this.compact || !this.multi || !this.scroll?.isConnected) return;
      const bar = root.querySelector(".selection");
      // At high zoom or very small widths, even two rows can fill the viewport.
      // Keep at least one full row available, without adding a nested scrollbar.
      const parent = root.clientHeight - bar.offsetHeight >= 36 ? root : this.scroll;
      if (bar.parentElement !== parent) {
        const focused = bar.contains(document.activeElement) && document.activeElement;
        parent.prepend(bar);
        if (focused) focused.focus({preventScroll:true});
      }
    }

    render(focus, reset = false) {
      // On first paint the focused DOM element can still belong to a previous project.
      const old = this.list ? document.activeElement : null, target = focus || old?.dataset.key;
      const owned = root.contains(old), inRow = old?.closest("article")?.querySelector("[data-row]")?.dataset.row;
      const index = inRow ? this.list.findIndex(item => item.id === inRow) : -1;
      const cursor = old?.type === "search" ? [old.selectionStart,old.selectionEnd] : undefined;
      const top = reset ? 0 : this.scroll?.scrollTop || 0;
      const scope = this.selectedOnly ? {ids:this.checked, documents:this.tab === "docs"} : undefined;
      this.results = this.index.project(this.filter,scope);
      const {groups, reviews, direct} = this.results;
      this.entries = [];
      if (this.tab === "passages") {
        for (const group of groups) {
          if (this.closed.has(group.key)) this.entries.push({group});
          else for (const row of group.rows) this.entries.push({group,row});
        }
      } else if (this.tab === "review") {
        for (const row of reviews) this.entries.push({row,group:{doc:this.index.docs.get(row.documentId)}});
      } else {
        for (const row of direct) this.entries.push({row});
      }
      this.pages = Math.max(1,Math.ceil(this.entries.length / pageSize));
      this.page = Math.min(this.page, this.pages - 1);
      this.list = this.entries.filter(entry=>entry.row).map(entry=>entry.row);
      this.visible = new Set(this.list.map(row=>row.id));
      const scroll = element("div", "scroll");
      this.scroll = scroll;
      const quick = this.state.quickTagName;
      if (quick && !this.selectedOnly) {
        const label = t("Tag passage as “", "תייג את הקטע כ״") + quick + t("”","״");
        const action = key(button(label, () => this.perform({type:"quickTag"}),"primary quick"),"quick");
        action.replaceChildren(icon("tag"), isolated(label));
        scroll.append(action);
      }
      if (!this.selectedOnly) scroll.append(dictionary(this));
      const empty = !this.index.tags.size && !this.index.rows.size && !this.filter.documents && !this.filter.passages;
      if (empty) {
        scroll.append(element("p","blank",t("Select words in a document and choose Tag passage, or select files in Explorer to tag entire documents.",
          "סמנו מילים במסמך ובחרו תייג קטע, או בחרו קבצים בסייר כדי לתייג מסמכים שלמים.")));
      } else {
        if (!this.selectedOnly && this.filter.documents?.size === 1 && this.tab === "passages") {
          const doc = this.index.docs.get([...this.filter.documents][0]);
          if (doc) scroll.append(element("div", "doc-tags", element("span","muted",t("On this document","על המסמך")), labels(this,doc)));
        }
        if (!this.selectedOnly) scroll.append(scopeLabels(this),tabBar(this),filterControls(this),this.summary());
        else scroll.append(button(t("Back to results","חזרה לתוצאות"), () => this.revealChecks(false), "link"));
        scroll.append(this.resultRows());
        if (!this.index.tags.size) this.browse = false;
      }
      root.setAttribute("aria-busy", String(!!this.pending));
      root.replaceChildren();
      this.compact = shortView.matches;
      root.classList.toggle("compact", this.compact);
      // A short Explorer split has room for one toolbar and one scrolling area.
      // Keep the active selection actions pinned, with notices and navigation in reach.
      if (this.compact) scroll.prepend(notice);
      else if (notice.parentElement !== document.body) root.before(notice);
      if (this.multi) root.append(selectionBar(this));
      root.append(scroll);
      const nav = this.navigation();
      if (nav) (this.compact && this.multi ? scroll : root).append(nav);
      this.fitSelection();
      this.refreshDictionary();
      let ref = target && focusByKey(target);
      if ((!ref || ref.disabled) && (owned || focus)) {
        // A removed item returns to the same position, or the preceding last row.
        const neighbor = this.list[Math.min(index,this.list.length - 1)];
        ref = inRow && (focusByKey("more:" + inRow) || neighbor && focusByKey("row:" + neighbor.id)) ||
          old?.closest(".dictionary") && focusByKey("menu") ||
          focusByKey("tab:" + this.tab) || focusByKey("menu") || focusByKey("end");
      }
      if (ref) {
        ref.focus({preventScroll:true});
        if (cursor && ref.type === "search") ref.setSelectionRange(...cursor);
      }
      scroll.scrollTop = top;
      if (focus || ref && ref.dataset.key !== target) revealControl(ref,focus === "multi");
      if (this.active && !this.visible.has(this.active) && !this.closed.size && !this.selectedOnly) {
        this.active = undefined;
        if (!notice.childNodes.length) this.message(t("The active item is no longer in these results.","הפריט הפעיל כבר אינו בתוצאות האלה."));
      }
    }
  }

  let panel = new Panel(), scope, sequence;
  root.addEventListener("keydown", event => panel.keys(event));
  shortView.addEventListener("change", () => {
    if (panel.scroll?.isConnected) panel.render();
  });
  new ResizeObserver(() => {
    panel.fitSelection();
    revealControl(document.activeElement);
  }).observe(document.documentElement);
  document.addEventListener("click", event => {
    if (panel.pending) { event.preventDefault(); event.stopPropagation(); }
  }, true);
  window.addEventListener("message", event => {
    let data = event.data;
    if (data?.type === "passageUpdate") {
      const {head, tail, base, state} = data;
      const rows = panel.state?.passages;
      if (!rows || !state || !Number.isSafeInteger(sequence) || base !== sequence || scope !== state.scopeId ||
          !Number.isSafeInteger(data.sequence) || data.sequence <= base ||
          panel.state.locale !== state.locale || !Number.isSafeInteger(head) || !Number.isSafeInteger(tail) ||
          head < 0 || tail < 0 || head + tail > rows.length || !Array.isArray(state.passages)) {
        // A retained view might miss a message while hidden. Never show a partial list.
        sequence = undefined;
        panel.update({type:"unavailable"});
        api.postMessage({type:"resync"});
        return;
      }
      const passages = rows.slice(0,head).concat(state.passages, rows.slice(rows.length - tail));
      data = {...data, type:"state", state:{...state, passages}};
    }
    if (!data || !["state","unavailable","result"].includes(data.type)) return;
    if (data.type !== "result") sequence = data.type === "state" ? data.sequence : undefined;
    if (data.type === "state" && scope !== data.state.scopeId) {
      scope = data.state.scopeId;
      panel = new Panel();
      notice.replaceChildren();
      live.replaceChildren();
    }
    if (data.type !== "result") {
      const locale = data.state?.locale || data.locale;
      document.documentElement.lang = locale === "he" ? "he" : "en";
      document.documentElement.dir = locale === "he" ? "rtl" : "ltr";
    }
    panel.update(data);
  });
  api.postMessage({type:"ready"});
})();
