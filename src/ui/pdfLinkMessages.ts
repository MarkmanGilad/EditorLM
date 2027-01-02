import { getInterfaceLocale, message, type MessageTable } from "./interfaceLocale.js";
import { PdfEvidenceError } from "../sources/pdfEvidenceLink.js";

const messages = {
  path_only: {
    ar: "لا يتضمن الرابط سوى مسار الملف. لا يستطيع EditorLM التأكد من أن الملف ما زال هو المصدر الأصلي.",
    en: "This link identifies a path only. EditorLM cannot verify that it still refers to the original evidence.",
    es: "El enlace solo indica una ruta. EditorLM no puede verificar si el archivo sigue siendo la fuente original.",
    fr: "Le lien indique uniquement un chemin. EditorLM ne peut pas vérifier si le fichier correspond toujours à la source d’origine.",
    he: "הקישור מכיל רק נתיב לקובץ. אין ל־EditorLM דרך לוודא שהקובץ עדיין תואם למקור שהוזכר.",
  },
  version_changed: {
    ar: "تغيّرت نسخة المصدر أو نصّه المعتمد. لم يُتحقّق من موضع الاقتباس في النسخة الحالية. سيُفتح المستند على رقم الصفحة الوارد في الإحالة الأصلية.",
    en: "The source version or canonical text changed. The cited location has not been verified in the current version. Opening the current document will use the original cited page number.",
    es: "Ha cambiado la versión de la fuente o su texto de referencia. No se ha verificado la ubicación de la cita en la versión actual. El documento se abrirá en la página indicada en la cita original.",
    fr: "La version de la source ou son texte de référence a changé. L’emplacement de la citation n’a pas été vérifié dans la version actuelle. Le document s’ouvrira au numéro de page de la citation d’origine.",
    he: "גרסת המקור או הטקסט הקובע השתנו. מיקום ההפניה לא אומת בגרסה הנוכחית. המסמך ייפתח לפי מספר העמוד שבהפניה המקורית.",
  },
  openFile: {
    ar: "فتح الملف", en: "Open file", es: "Abrir archivo", fr: "Ouvrir le fichier", he: "פתיחת הקובץ",
  },
  openCurrent: {
    ar: "فتح المستند الحالي", en: "Open current document", es: "Abrir el documento actual",
    fr: "Ouvrir le document actuel", he: "פתיחת המסמך הנוכחי",
  },
  deleted: {
    ar: "حُذف المستند المشار إليه في هذا الرابط.",
    en: "The document referenced by this link was deleted.",
    es: "Se ha eliminado el documento al que apunta este enlace.",
    fr: "Le document indiqué par ce lien a été supprimé.",
    he: "המסמך שאליו מפנה הקישור נמחק.",
  },
  unresolved: {
    ar: "يجب تحديد هوية المصدر قبل فتح هذا الرابط.",
    en: "Resolve the source identity before opening this link.",
    es: "Confirme la identidad de la fuente antes de abrir el enlace.",
    fr: "Confirmez l’identité de la source avant d’ouvrir ce lien.",
    he: "יש לברר את זהות המקור לפני פתיחת הקישור.",
  },
  unregistered: {
    ar: "المصدر أو نسخته غير مسجّلين في هذا المشروع. تحقّق من المشروع والرابط.",
    en: "The source or its version is not registered in this project. Check the project and link.",
    es: "La fuente o su versión no están registradas en este proyecto. Compruebe el proyecto y el enlace.",
    fr: "La source ou sa version n’est pas enregistrée dans ce projet. Vérifiez le projet et le lien.",
    he: "המקור או גרסתו אינם רשומים בפרויקט הזה. יש לבדוק את הפרויקט ואת הקישור.",
  },
  changed: {
    ar: "تغيّر الملف الأصلي منذ تسجيله. حدّث تسجيل المصدر قبل فتح الرابط.",
    en: "The original changed since registration. Refresh its registration before opening this link.",
    es: "El archivo original ha cambiado desde su registro. Actualice el registro antes de abrir el enlace.",
    fr: "Le fichier d’origine a changé depuis son enregistrement. Actualisez son enregistrement avant d’ouvrir ce lien.",
    he: "הקובץ המקורי השתנה מאז הרישום. יש לעדכן את רישום המקור לפני פתיחת הקישור.",
  },
  word: {
    ar: "تعذّر التحقّق من الصفحة المشار إليها في مستند Word. حدّث الإحالة.",
    en: "The cited Word page could not be verified. Refresh the citation.",
    es: "No se ha podido verificar la página citada del documento de Word. Actualice la cita.",
    fr: "Impossible de vérifier la page citée du document Word. Actualisez la citation.",
    he: "לא ניתן לאמת את העמוד המצוטט במסמך Word. יש לעדכן את ההפניה.",
  },
  failed: {
    ar: "تعذّر فتح صفحة ملف PDF. تحقّق من الرابط والمصدر في المشروع المفتوح.",
    en: "Could not open the PDF page. Check the link and source in the open project.",
    es: "No se ha podido abrir la página del PDF. Compruebe el enlace y la fuente en el proyecto abierto.",
    fr: "Impossible d’ouvrir la page du PDF. Vérifiez le lien et la source dans le projet ouvert.",
    he: "לא ניתן לפתוח את עמוד ה־PDF. יש לבדוק את הקישור ואת המקור בפרויקט הפתוח.",
  },
  print: {
    ar: "تعذّر فتح ملف PDF للطباعة في المتصفّح.",
    en: "Could not open the PDF for printing in the browser.",
    es: "No se ha podido abrir el PDF para imprimirlo en el navegador.",
    fr: "Impossible d’ouvrir le PDF pour l’imprimer dans le navigateur.",
    he: "לא ניתן לפתוח את קובץ ה־PDF להדפסה בדפדפן.",
  },
} satisfies MessageTable;

export function pdfLinkPrompt(status: "path_only" | "version_changed", locale = getInterfaceLocale()) {
  return {
    message: message(messages, locale, status),
    action: message(messages, locale, status === "path_only" ? "openFile" : "openCurrent"),
  };
}

export function pdfPrintFailure(locale = getInterfaceLocale()) {
  return message(messages, locale, "print");
}

export function pdfLinkFailure(error: unknown, locale = getInterfaceLocale()) {
  return message(messages, locale, error instanceof PdfEvidenceError ? error.issue : "failed");
}
