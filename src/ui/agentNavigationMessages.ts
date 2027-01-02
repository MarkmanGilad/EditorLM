import { agentHosts, type AgentHost } from "../core/agentHosts.js";
import { direction, message, type MessageTable } from "./interfaceLocale.js";

// These controls live in the provider panels. Keep the Help and navigation hints in sync.
export const providerSignInLabels = {
  ChatGPT: "Sign in with ChatGPT",
  Claude: "Claude.ai Subscription",
  GitHub: "Continue with GitHub",
} satisfies Record<(typeof agentHosts)[AgentHost]["account"], string>;

export const agentNavigationMessages = {
  details: {
    en: "Installation details", he: "פרטי ההתקנה", fr: "Détails de l’installation",
    es: "Detalles de la instalación", ar: "تفاصيل التثبيت",
  },
  stopped: {
    en: "Installation of {name} stopped. Retry from the installation screen.",
    he: "ההתקנה של {name} נעצרה. אפשר לנסות שוב במסך ההתקנה.",
    fr: "L’installation de {name} s’est arrêtée. Réessayez depuis l’écran d’installation.",
    es: "Se ha detenido la instalación de {name}. Vuelva a intentarlo desde la pantalla de instalación.",
    ar: "توقّف تثبيت {name}. حاول مجددًا من شاشة التثبيت.",
  },
  installing: {
    en: "{name} is still installing. You can keep working.",
    he: "ההתקנה של {name} עדיין מתבצעת ברקע. בינתיים אפשר להמשיך לעבוד.",
    fr: "L’installation de {name} se poursuit. Vous pouvez continuer à travailler.",
    es: "La instalación de {name} sigue en curso. Puede continuar trabajando.",
    ar: "لا يزال تثبيت {name} جاريًا. يمكنك متابعة العمل.",
  },
  unavailable: {
    en: "Could not open {name}. Check its setup in EditorLM Settings. Help explains sign-in options including {signIn}.",
    he: "לא ניתן לפתוח את {name}. בדוק את ההגדרה שלו בהגדרות EditorLM. בעזרה יש הסבר על אפשרויות הכניסה, כולל {signIn}.",
    fr: "Impossible d’ouvrir {name}. Vérifiez sa configuration dans les paramètres d’EditorLM. L’aide explique les options de connexion, dont « {signIn} ».",
    es: "No se ha podido abrir {name}. Revise la configuración de EditorLM. La ayuda explica las opciones de acceso, incluida «{signIn}».",
    ar: "تعذّر فتح {name}. راجع إعدادات هذا المساعد في EditorLM. تشرح المساعدة خيارات تسجيل الدخول، ومنها {signIn}.",
  },
  unreadable: {
    en: "The project's assistant selection could not be read. Open EditorLM Settings.",
    he: "לא ניתן לקרוא את בחירת הסוכנים בפרויקט. פתח את הגדרות EditorLM.",
    fr: "Impossible de lire la sélection d’assistants du projet. Ouvrez les paramètres d’EditorLM.",
    es: "No se ha podido leer la selección de asistentes del proyecto. Abra la configuración de EditorLM.",
    ar: "تعذّرت قراءة قائمة المساعدين المختارين للمشروع. افتح إعدادات EditorLM.",
  },
  none: {
    en: "Choose assistants in EditorLM Settings.", he: "בחר סוכנים בהגדרות EditorLM.",
    fr: "Choisissez des assistants dans les paramètres d’EditorLM.",
    es: "Elija los asistentes en la configuración de EditorLM.", ar: "اختر المساعدين في إعدادات EditorLM.",
  },
  agents: { en: "Agents", he: "סוכנים", fr: "Assistants", es: "Asistentes", ar: "المساعدون" },
  choose: {
    en: "Which assistant would you like to use?", he: "לאיזה סוכן לעבור?", fr: "Quel assistant souhaitez-vous utiliser ?",
    es: "¿Qué asistente desea usar?", ar: "أي مساعد تريد استخدامه؟",
  },
} satisfies MessageTable;

export function agentNavigationText(locale: string, key: keyof typeof agentNavigationMessages, host?: AgentHost): string {
  if (!host) return message(agentNavigationMessages, locale, key);
  const { label, account } = agentHosts[host];
  const literal = (text: string) => direction(locale) === "rtl" ? "\u2066" + text + "\u2069" : text;
  return message(agentNavigationMessages, locale, key, { name: literal(label), signIn: literal(providerSignInLabels[account]) });
}
