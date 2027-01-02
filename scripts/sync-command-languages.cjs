// VS Code reads command titles once per host. EditorLM switches language per window,
// so generate menu variants from the English contributions and their existing guards.
// Run node scripts/sync-command-languages.cjs [--check] after editing labels or guards.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const suffixes = ["Fr", "Es", "Ar", "He"];
// These actions already have Hebrew contributions and handlers.
const menu = {
  creditPrices: ["Tarifs de transcription en crédits (en anglais)", "Precios de transcripción en créditos (en inglés)", "أسعار التفريغ الصوتي بالأرصدة (بالإنجليزية)"],
  openTranscriptText: ["Ouvrir la transcription pour écouter et modifier", "Abrir la transcripción para reproducir y editar", "فتح التفريغ للاستماع والتعديل"],
  saveTranscriptClip: ["EditorLM: Enregistrer l’extrait dans un fichier", "EditorLM: Guardar el fragmento en un archivo", "EditorLM: حفظ المقطع في ملف"],
  reprocessSource: ["Retraiter le document…", "Volver a procesar el documento…", "إعادة معالجة المستند…"],
  openPdfExternally: ["Ouvrir dans une visionneuse PDF externe", "Abrir en un visor de PDF externo", "فتح في عارض PDF خارجي"],
  openInWord: ["Ouvrir dans Word", "Abrir en Word", "فتح في Word"],
  openInExcel: ["Ouvrir dans Excel", "Abrir en Excel", "فتح في Excel"],
  openInPowerPoint: ["Ouvrir dans PowerPoint", "Abrir en PowerPoint", "فتح في PowerPoint"],
  openReadOnlyInOffice: ["Ouvrir en lecture seule dans Office", "Abrir en modo de solo lectura en Office", "فتح للقراءة فقط في Office"],
  newWordDocument: ["Nouveau document Word…", "Nuevo documento de Word…", "مستند Word جديد…"],
  newExcelWorkbook: ["Nouveau classeur Excel…", "Nuevo libro de Excel…", "مصنف Excel جديد…"],
  newPowerPointPresentation: ["Nouvelle présentation PowerPoint…", "Nueva presentación de PowerPoint…", "عرض تقديمي جديد في PowerPoint…"],
  "tags.show": ["Afficher les étiquettes", "Mostrar etiquetas", "إظهار الوسوم"],
  "tags.open": ["Ouvrir pour étiqueter", "Abrir para etiquetar", "فتح لإضافة وسوم"],
  "tags.text": ["Ouvrir le texte pour l’étiqueter", "Abrir el texto para etiquetarlo", "فتح النص لإضافة وسوم"],
  "tags.passage": ["Étiqueter le passage", "Etiquetar fragmento", "وسم المقطع"],
  "tags.documents": ["Étiqueter les documents…", "Etiquetar documentos…", "وسم المستندات…"],
  "tags.quick": ["Appliquer la dernière étiquette", "Aplicar la última etiqueta", "تطبيق الوسم الأخير"],
  "tags.details": ["Afficher les étiquettes au curseur", "Mostrar etiquetas en el cursor", "عرض الوسوم عند المؤشر"],
  "tags.back": ["Revenir au passage dans le texte", "Volver al fragmento en el texto", "العودة إلى المقطع في النص"],
  "tags.preview": ["Revenir à l’aperçu Markdown", "Volver a la vista previa de Markdown", "العودة إلى معاينة Markdown"],
  "tags.undo": ["Annuler l’étiquetage", "Deshacer etiquetado", "التراجع عن الوسم"],
  "tags.redo": ["Rétablir l’étiquetage", "Rehacer etiquetado", "إعادة الوسم"],
  "tags.toggle": ["Afficher ou masquer les surlignages", "Mostrar u ocultar resaltados", "إظهار التمييز أو إخفاؤه"],
};
const submenu = { newOffice: ["Nouveau document Office", "Nuevo documento de Office", "مستند Office جديد"] };
const palette = {
  desktopDiagnostics: ["Envoyer un rapport de diagnostic", "Enviar informe de diagnóstico", "إرسال تقرير تشخيصي", "שלח דוח אבחון"],
  desktopUpdate: ["Rechercher une mise à jour", "Buscar actualizaciones", "البحث عن تحديث", "בדיקת עדכון"],
  showAgents: ["Assistants", "Asistentes", "المساعدون", "סוכנים"],
  manageCapabilities: ["Gérer les composants", "Gestionar componentes", "إدارة المكوّنات", "ניהול יכולות"],
  openWelcome: ["Ouvrir la configuration", "Abrir la configuración inicial", "فتح الإعداد الأولي", "פתיחת ההגדרה הראשונית"],
  gettingStarted: ["Premiers pas", "Primeros pasos", "الخطوات الأولى", "צעדים ראשונים"],
  myAccount: ["Mon compte", "Mi cuenta", "حسابي", "החשבון שלי"],
  signOut: ["Se déconnecter", "Cerrar sesión", "تسجيل الخروج", "יציאה מהחשבון"],
};

const desktop = "editorlm.desktopPilot";
const locale = "editorlm.interfaceLocale";
const marker = locale + " != he";
const variants = new Map();
const generated = new Set();
for (const group of [menu, palette, submenu]) {
  for (const [action, labels] of Object.entries(group)) {
    const id = "editorlm." + action;
    assert.equal(labels.length, group === palette ? 4 : 3, id);
    variants.set(id, labels.map((label, i) => {
      const suffix = suffixes[i];
      const title = group === palette ? "EditorLM: " + label : label;
      generated.add(id + suffix);
      return { suffix, title: suffix === "Ar" || suffix === "He" ? "\u202b" + title + "\u202c" : title };
    }));
  }
}

function entries(rows, key, label) {
  return rows.filter(row => !generated.has(row[key])).flatMap(row => {
    const id = row[key];
    const translations = variants.get(id) ?? [];
    return [row, ...translations.map(({ suffix, title }) => ({ ...row, [key]: id + suffix, [label]: title }))];
  });
}

function menuRows(row) {
  const key = row.command ? "command" : "submenu";
  const id = row[key];
  const translations = variants.get(id);
  if (!translations) return [row];
  // The preview title action must never appear in the command palette.
  if (id === "editorlm.openTranscriptText" && row.when === "false")
    return [row, ...translations.map(({ suffix }) => ({ ...row, [key]: id + suffix }))];
  const excluded = translations.map(({ suffix }) => locale + " != " + suffix.toLowerCase()).join(" && ");
  const onlyDesktop = row.when === desktop || row.when?.startsWith(desktop + " && ");
  const fallback = onlyDesktop ? excluded : "(!" + desktop + " || (" + excluded + "))";
  const paletteOnly = translations.length === 4;
  const english = paletteOnly ? (onlyDesktop ? desktop + " && " : "") + fallback : marker + " && " + fallback;
  // Remove only our generated filter. Unknown or missing guards must fail the sync.
  const original = paletteOnly ? (onlyDesktop ? desktop : undefined) : row.when.replace(english, marker);
  if (paletteOnly) assert.ok(row.when === original || row.when === english, "New palette guard on " + id);
  else assert.equal(original.split(marker).length, 2, "Expected a single locale condition on " + id);
  const englishWhen = paletteOnly ? english : original.replace(marker, english);
  return [{ ...row, when: englishWhen }, ...translations.map(({ suffix }) => {
    const selected = locale + " == " + suffix.toLowerCase();
    const when = paletteOnly ? desktop + " && " + selected :
      (onlyDesktop ? "" : desktop + " && ") + original.replace(marker, selected);
    return { ...row, [key]: id + suffix, when };
  })];
}

function syncManifest(pkg) {
  const c = pkg.contributes;
  c.views.explorer.find(view => view.id === "editorlm.tags").name = "%editorlm.tags.viewName%";
  c.commands = entries(c.commands, "command", "title");
  c.submenus = entries(c.submenus, "id", "label");
  for (const name of Object.keys(palette)) {
    const command = "editorlm." + name;
    if (!c.menus.commandPalette.some(row => row.command === command)) {
      assert.ok(!name.startsWith("desktop"), "Missing Desktop guard on " + command);
      c.menus.commandPalette.push({ command });
    }
  }
  for (const [slot, rows] of Object.entries(c.menus)) {
    if (generated.has(slot)) delete c.menus[slot];
    else if (!variants.has(slot)) {
      c.menus[slot] = rows.filter(row => !generated.has(row.command ?? row.submenu)).flatMap(menuRows);
    }
  }
  const office = "editorlm.newOffice";
  for (const { suffix } of variants.get(office)) {
    c.menus[office + suffix] = c.menus[office].map(row => {
      assert.ok(generated.has(row.command + suffix), "Missing Office command " + row.command);
      return { ...row, command: row.command + suffix };
    });
  }
  return pkg;
}

if (require.main === module) {
  const file = path.resolve(__dirname, "../package.json");
  const source = fs.readFileSync(file, "utf8");
  const manifest = syncManifest(JSON.parse(source));
  if (process.argv.includes("--check")) assert.deepEqual(JSON.parse(source), manifest, "Run scripts/sync-command-languages.cjs");
  else fs.writeFileSync(file, (JSON.stringify(manifest, null, 2) + "\n").replace(/\n/g, source.includes("\r\n") ? "\r\n" : "\n"));
}
module.exports = { syncManifest };
