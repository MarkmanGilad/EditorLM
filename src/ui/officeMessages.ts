import { randomBytes } from "node:crypto";
import type { OfficeApp } from "../integrations/localOffice.js";
import { direction, isLocale, message, type MessageTable } from "./interfaceLocale.js";

export const officeMessages = {
  settingsChoices: {
    en: "For files in {work} ({formats}), choose {viewer} for the built-in viewer or {office} for the installed Microsoft Office app.",
    fr: "Dans {work} ({formats}), choisissez {viewer} pour la visionneuse intégrée ou {office} pour l’application Microsoft Office installée.",
    es: "Para los archivos de {work} ({formats}), elija {viewer} para usar el visor integrado u {office} para la aplicación de Microsoft Office instalada.",
    ar: "لملفات {work} ‏({formats})، اختر {viewer} لعرضها في العارض المدمج أو {office} لفتحها في تطبيق Microsoft Office المثبّت.",
    he: "לקבצים בתיקייה {work} ‏({formats}), בחרו {viewer} לפתיחה במציג המובנה או {office} לפתיחה ביישום Microsoft Office המותקן במחשב.",
  },
  blank: {
    en: "Blank",
    fr: "Vierge",
    es: "En blanco",
    ar: "فارغ",
    he: "ריק",
  },
  blankDescription: {
    en: "Empty document in the project's document language ({language})",
    fr: "Document vierge dans la langue des documents du projet ({language})",
    es: "Documento en blanco en el idioma de los documentos del proyecto ({language})",
    ar: "مستند فارغ بلغة مستندات المشروع ({language})",
    he: "מסמך ריק בשפת המסמכים של הפרויקט ({language})",
  },
  editorTemplates: {
    en: "EditorLM templates",
    fr: "Modèles EditorLM",
    es: "Plantillas de EditorLM",
    ar: "قوالب EditorLM",
    he: "תבניות EditorLM",
  },
  projectTemplates: {
    en: "Project templates ({folder})",
    fr: "Modèles du projet ({folder})",
    es: "Plantillas del proyecto ({folder})",
    ar: "قوالب المشروع ({folder})",
    he: "תבניות הפרויקט ({folder})",
  },
  personalTemplates: {
    en: "My Office templates",
    fr: "Mes modèles Office",
    es: "Mis plantillas de Office",
    ar: "قوالب Office الشخصية",
    he: "התבניות האישיות שלי ב־Office",
  },
  newWord: {
    en: "New Word document",
    fr: "Nouveau document Word",
    es: "Nuevo documento de Word",
    ar: "مستند Word جديد",
    he: "מסמך Word חדש",
  },
  newExcel: {
    en: "New Excel workbook",
    fr: "Nouveau classeur Excel",
    es: "Nuevo libro de Excel",
    ar: "مصنف Excel جديد",
    he: "חוברת עבודה חדשה ב־Excel",
  },
  newPowerPoint: {
    en: "New PowerPoint presentation",
    fr: "Nouvelle présentation PowerPoint",
    es: "Nueva presentación de PowerPoint",
    ar: "عرض تقديمي جديد في PowerPoint",
    he: "מצגת PowerPoint חדשה",
  },
  chooseTemplate: {
    en: "Choose a template",
    fr: "Choisissez un modèle",
    es: "Elija una plantilla",
    ar: "اختر قالبًا",
    he: "בחר תבנית",
  },
  newName: {
    en: "New document",
    fr: "Nouveau document",
    es: "Nuevo documento",
    ar: "مستند جديد",
    he: "מסמך חדש",
  },
  fileName: {
    en: "File name, saved in {folder}",
    fr: "Nom du fichier à enregistrer dans {folder}",
    es: "Nombre del archivo que se guardará en {folder}",
    ar: "اسم الملف الذي سيُحفظ في {folder}",
    he: "שם הקובץ שיישמר בתיקייה {folder}",
  },
  invalidName: {
    en: "Use a file name without {characters}",
    fr: "Choisissez un nom de fichier sans {characters}",
    es: "Elija un nombre de archivo sin {characters}",
    ar: "اختر اسم ملف لا يحتوي على {characters}",
    he: "יש להשתמש בשם קובץ ללא {characters}",
  },
  created: {
    en: "Created {file}",
    fr: "Fichier créé dans {file}",
    es: "Archivo creado en {file}",
    ar: "أُنشئ الملف {file}",
    he: "נוצר {file}",
  },
  opening: {
    en: "Opening in {app}…",
    fr: "Ouverture dans {app}…",
    es: "Abriendo en {app}…",
    ar: "جارٍ الفتح في {app}…",
    he: "נפתח ב־{app}…",
  },
  alreadyOpening: {
    en: "An Office document is already opening.",
    fr: "Un document Office est déjà en cours d’ouverture.",
    es: "Ya se está abriendo un documento de Office.",
    ar: "يجري حاليًا فتح مستند Office.",
    he: "פתיחת מסמך Office כבר מתבצעת.",
  },
  openingPdf: {
    en: "Opening PDF…",
    fr: "Ouverture du PDF…",
    es: "Abriendo el PDF…",
    ar: "جارٍ فتح ملف PDF…",
    he: "פותחים את קובץ ה־PDF…",
  },
  pdfFailed: {
    en: "Could not open this PDF in an external viewer or browser.",
    fr: "Impossible d’ouvrir ce PDF dans une visionneuse externe ou un navigateur.",
    es: "No se ha podido abrir este PDF en un visor externo o en el navegador.",
    ar: "تعذّر فتح ملف PDF في عارض خارجي أو متصفح.",
    he: "לא ניתן לפתוח את קובץ ה־PDF במציג חיצוני או בדפדפן.",
  },
  office_local_unavailable: {
    en: "The Microsoft Office app for this document could not open. Check that it is installed on this computer.",
    fr: "Impossible d’ouvrir l’application Microsoft Office correspondant à ce document. Vérifiez qu’elle est installée sur cet ordinateur.",
    es: "No se ha podido abrir la aplicación de Microsoft Office correspondiente al documento. Compruebe que está instalada en este equipo.",
    ar: "تعذّر فتح تطبيق Microsoft Office المناسب لهذا المستند. تأكد من تثبيته على هذا الكمبيوتر.",
    he: "לא ניתן לפתוח את יישום Microsoft Office המתאים למסמך. יש לבדוק שהוא מותקן במחשב.",
  },
  office_work_file_required: {
    en: "Select a Word, Excel or PowerPoint file inside work/.",
    fr: "Sélectionnez un fichier Word, Excel ou PowerPoint dans work/.",
    es: "Seleccione un archivo de Word, Excel o PowerPoint de la carpeta work/.",
    ar: "اختر ملف Word أو Excel أو PowerPoint داخل مجلد \u2066work/\u2069.",
    he: "בחר קובץ Word, ‏Excel או PowerPoint מתוך \u2066work/\u2069.",
  },
  office_source_file_required: {
    en: "Select a Word, Excel or PowerPoint file inside sources/.",
    fr: "Sélectionnez un fichier Word, Excel ou PowerPoint dans sources/.",
    es: "Seleccione un archivo de Word, Excel o PowerPoint de la carpeta sources/.",
    ar: "اختر ملف Word أو Excel أو PowerPoint داخل مجلد \u2066sources/\u2069.",
    he: "בחר קובץ Word, ‏Excel או PowerPoint מתוך \u2066sources/\u2069.",
  },
  office_read_only_unavailable: {
    en: "Read-only opening is available on Windows.",
    fr: "L’ouverture en lecture seule est disponible sous Windows.",
    es: "La apertura en modo de solo lectura está disponible en Windows.",
    ar: "يتوفر الفتح للقراءة فقط في Windows.",
    he: "פתיחה לקריאה בלבד זמינה ב־Windows.",
  },
  office_file_exists: {
    en: "A file with this name already exists. Choose another name.",
    fr: "Un fichier porte déjà ce nom. Choisissez un autre nom.",
    es: "Ya hay un archivo con este nombre. Elija otro nombre.",
    ar: "يوجد ملف بهذا الاسم. اختر اسمًا آخر.",
    he: "כבר קיים קובץ בשם הזה. בחר שם אחר.",
  },
  office_template_invalid: {
    en: "The selected template could not be read.",
    fr: "Impossible de lire le modèle sélectionné.",
    es: "No se ha podido leer la plantilla seleccionada.",
    ar: "تعذّرت قراءة القالب المحدد.",
    he: "לא ניתן לקרוא את התבנית שנבחרה.",
  },
  createFailed: {
    en: "EditorLM could not confirm that the file was created. Check work/ before retrying.",
    fr: "EditorLM n’a pas pu confirmer la création du fichier. Vérifiez le dossier work/ avant de réessayer.",
    es: "EditorLM no pudo confirmar la creación del archivo. Revise la carpeta work/ antes de volver a intentarlo.",
    ar: "تعذّر على EditorLM تأكيد إنشاء الملف. تحقق من مجلد \u2066work/\u2069 قبل إعادة المحاولة.",
    he: "לא ניתן לוודא שהקובץ נוצר. בדקו את התיקייה \u2066work/\u2069 לפני ניסיון נוסף.",
  },
  openFailed: {
    en: "The Office document could not be opened. Try again.",
    fr: "Impossible d’ouvrir le document Office. Réessayez.",
    es: "No se ha podido abrir el documento de Office. Vuelva a intentarlo.",
    ar: "تعذّر فتح مستند Office. حاول مرة أخرى.",
    he: "לא ניתן לפתוח את מסמך ה־Office. נסה שוב.",
  },
} satisfies MessageTable;

export function officeText(locale: string, key: keyof typeof officeMessages, params?: Record<string, string>): string {
  return message(officeMessages, locale, key, params);
}

export function officeLauncherHtml(language: string, app?: OfficeApp): string {
  const locale = isLocale(language) ? language : "en";
  const label = app ? { word: "Word", excel: "Excel", powerpoint: "PowerPoint" }[app] : "Office";
  const opening = officeText(locale, "opening", { app: `<bdi dir="ltr">${label}</bdi>` });
  const nonce = randomBytes(16).toString("base64");
  return `<!doctype html><html lang="${locale}" dir="${direction(locale)}"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'">
    <style nonce="${nonce}">body {font-family:var(--vscode-font-family); padding:24px; overflow-wrap:anywhere}</style>
    </head><body><main role="status">${opening}</main></body></html>`;
}
