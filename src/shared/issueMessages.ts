import type { InterfaceLocale } from "../core/languages.js";

// Plain local display strings shared by the extension and the retained MCP runtime.
// The approval bridge has a separate, two-question protocol.
export const reportQuestion = {
  en: "Send a report about this problem? It contains technical information only, without personal details or content from documents or chats.",
  fr: "Envoyer un rapport sur ce problème ? Il ne contient que des informations techniques, sans données personnelles ni contenu des documents ou des conversations.",
  es: "¿Enviar un informe sobre este problema? Solo incluye información técnica, sin datos personales ni contenido de documentos o conversaciones.",
  ar: "هل تريد إرسال تقرير عن هذه المشكلة؟ يتضمن التقرير معلومات تقنية فقط، من دون بيانات شخصية أو محتوى المستندات أو المحادثات.",
  he: "לשלוח דוח על התקלה? הדוח מכיל מידע טכני בלבד, בלי פרטים אישיים או תוכן מהמסמכים ומהשיחה.",
} as const satisfies Record<InterfaceLocale, string>;

export type ReportLanguage = keyof typeof reportQuestion;
export const reportLanguages = Object.freeze(Object.keys(reportQuestion));
export function isReportLanguage(value: unknown): value is ReportLanguage {
  return typeof value === "string" && reportLanguages.includes(value);
}

export const issueMessages = {
  send: {
    en: "Send report to EditorLM support",
    fr: "Envoyer le rapport à l’assistance EditorLM",
    es: "Enviar el informe al soporte de EditorLM",
    ar: "إرسال التقرير إلى فريق دعم EditorLM",
    he: "שליחת הדיווח לצוות EditorLM",
  },
  approval: {
    en: "Nothing sent. Ask only once. Use show_details=true only on request. Submit for separate native approval only if the user wants to report. Cancel on refusal.",
    fr: "Rien n’a été envoyé. Posez la question une seule fois. Utilisez show_details=true uniquement sur demande. Demandez une confirmation distincte dans l’application si la personne souhaite envoyer le rapport. Annulez en cas de refus.",
    es: "No se ha enviado nada. Pregunta una sola vez. Usa show_details=true solo si se solicita. Pide una confirmación aparte en la aplicación solo si la persona quiere enviar el informe. Si se niega, cancela.",
    ar: "لم يُرسل شيء. اطرح السؤال مرة واحدة فقط. استخدم show_details=true عند الطلب فقط. اطلب تأكيدًا منفصلًا في التطبيق فقط إذا أراد المستخدم إرسال التقرير. ألغِ العملية عند الرفض.",
    he: "לא נשלח דבר. שאל פעם אחת בלבד. השתמש ב־show_details=true רק לפי בקשה. בקש אישור נפרד ביישום רק אם המשתמש רוצה לשלוח דוח. במקרה של סירוב בטל את הבקשה.",
  },
  details: {
    en: "Viewing details sends nothing. The random attempt ID prevents duplicates for this report only. It does not identify a user.",
    fr: "L’affichage des détails n’envoie rien. L’identifiant aléatoire évite les doublons pour ce rapport uniquement. Il ne permet pas de vous identifier.",
    es: "Ver los detalles no envía nada. El identificador aleatorio evita duplicados solo para este informe. No identifica a la persona.",
    ar: "عرض التفاصيل لا يرسل شيئًا. يمنع المعرّف العشوائي تكرار هذا التقرير فقط ولا يحدّد هوية المستخدم.",
    he: "הצגת הפרטים אינה שולחת דבר. מזהה הניסיון אקראי לדוח הזה בלבד ומונע כפילויות. הוא אינו מזהה משתמש.",
  },
  restricted: {
    en: "Report not sent. Restricted Mode blocks the approval dialog.",
    fr: "Le rapport n’a pas été envoyé. Le mode restreint empêche l’affichage de la demande de confirmation.",
    es: "No se ha enviado el informe. El modo restringido impide mostrar la solicitud de confirmación.",
    ar: "لم يُرسل التقرير. يمنع الوضع المقيّد عرض طلب التأكيد.",
    he: "הדוח לא נשלח. התיקייה פתוחה במצב מוגבל ולכן לא ניתן להציג אישור שליחה.",
  },
} as const satisfies Record<string, Record<InterfaceLocale, string>>;
