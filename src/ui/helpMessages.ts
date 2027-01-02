import { direction, message, type InterfaceLocale, type MessageTable } from "./interfaceLocale.js";
import { providerSignInLabels } from "./agentNavigationMessages.js";

/** Desktop Help text. The names in braces refer to the literal controls shown by the provider. */
export const helpMessages = {
  transcriptionPrices: {
    en: "Transcription prices", fr: "Tarifs de transcription (en anglais)", es: "Precios de transcripción (en inglés)",
    ar: "أسعار التفريغ الصوتي (بالإنجليزية)", he: "מחירון תמלול (באנגלית)",
  },
  help: { en: "Help", he: "עזרה", fr: "Aide", es: "Ayuda", ar: "المساعدة" },
  language: {
    en: "Help language for this tab only", he: "שפת העזרה בלשונית זו בלבד",
    fr: "Langue de l’aide pour cet onglet uniquement", es: "Idioma de la ayuda solo en esta pestaña", ar: "لغة المساعدة في علامة التبويب هذه فقط",
  },
  close: { en: "Close", he: "סגירה", fr: "Fermer", es: "Cerrar", ar: "إغلاق" },
  topics: { en: "Help topics", he: "נושאי עזרה", fr: "Rubriques d’aide", es: "Temas de ayuda", ar: "مواضيع المساعدة" },
  allTopics: { en: "All help topics", he: "כל נושאי העזרה", fr: "Toutes les rubriques", es: "Todos los temas", ar: "كل مواضيع المساعدة" },
  connect: {
    en: "Sign in to an assistant", he: "איך מתחברים לסוכן?",
    fr: "Se connecter à un assistant", es: "Iniciar sesión en un asistente", ar: "تسجيل الدخول إلى مساعد",
  },
  connectSummary: {
    en: "Choose one assistant and open its chat.", he: "בחירת סוכן אחד ופתיחת חלון השיחה שלו.",
    fr: "Choisir un assistant et ouvrir sa conversation.", es: "Elegir un asistente y abrir su chat.", ar: "اختر مساعدًا وافتح محادثة معه.",
  },
  choose: {
    en: "Pick one assistant to open its chat. Sign in to it separately from EditorLM.",
    he: "בחר סוכן אחד לפתיחת שיחה. הכניסה לסוכן נפרדת מהכניסה ל־EditorLM.",
    fr: "Choisissez un assistant pour ouvrir sa conversation. Connectez-vous à cet assistant séparément d’EditorLM.",
    es: "Elija un asistente para abrir su chat. Inicie sesión en él por separado, aunque ya haya entrado en EditorLM.",
    ar: "اختر مساعدًا لفتح المحادثة. سجّل الدخول إلى المساعد بشكل منفصل عن تسجيل الدخول إلى EditorLM.",
  },
  openChat: { en: "Open a chat", he: "פתיחת שיחה", fr: "Ouvrir une conversation", es: "Abrir un chat", ar: "فتح محادثة" },
  connected: {
    en: "Already connected? You can start writing. Your provider’s usage terms apply.",
    he: "כבר התחברת? אפשר להתחיל לכתוב. השימוש בסוכן כפוף לתנאים ולתעריפים של הספק.",
    fr: "Déjà connecté ? Vous pouvez commencer à écrire. Les conditions de votre fournisseur s’appliquent.",
    es: "¿Ya ha iniciado sesión? Puede empezar a escribir. Se aplican las condiciones de su proveedor.",
    ar: "هل سجّلت الدخول من قبل؟ يمكنك البدء بالكتابة. تنطبق شروط الاستخدام الخاصة بمزوّد الخدمة.",
  },
  notReady: {
    en: "Open a project and wait for setup to finish. If no assistant appears, check EditorLM Settings.",
    he: "פתח פרויקט והמתן לסיום ההכנה. אם לא מוצג סוכן, בדוק את הגדרות EditorLM.",
    fr: "Ouvrez un projet et attendez la fin de la configuration. Si aucun assistant n’apparaît, vérifiez les paramètres d’EditorLM.",
    es: "Abra un proyecto y espere a que termine la configuración. Si no aparece ningún asistente, revise la configuración de EditorLM.",
    ar: "افتح مشروعًا وانتظر اكتمال الإعداد. إذا لم يظهر أي مساعد، فتحقّق من إعدادات EditorLM.",
  },
  openFolder: { en: "Open a folder", he: "פתיחת תיקייה", fr: "Ouvrir un dossier", es: "Abrir una carpeta", ar: "فتح مجلد" },
  settings: { en: "EditorLM Settings", he: "הגדרות EditorLM", fr: "Paramètres d’EditorLM", es: "Configuración de EditorLM", ar: "إعدادات EditorLM" },
  addDocuments: {
    en: "How to add documents", he: "איך מוסיפים מסמכים?", fr: "Ajouter des documents", es: "Cómo añadir documentos", ar: "كيفية إضافة مستندات",
  },
  howToConnect: {
    en: "How to sign in", he: "איך מתחברים לסוכן?", fr: "Comment se connecter", es: "Cómo iniciar sesión", ar: "كيفية تسجيل الدخول",
  },
  browserProblem: {
    en: "The browser didn’t open?", he: "הדפדפן לא נפתח?", fr: "Le navigateur ne s’ouvre pas ?", es: "¿No se ha abierto el navegador?", ar: "لم يفتح المتصفح؟",
  },
  noSecrets: {
    en: "Never send a password or sign-in code in chat.", he: "אין לשלוח סיסמה או קוד כניסה בהודעת צ׳אט.",
    fr: "N’envoyez jamais de mot de passe ni de code de connexion dans la conversation.",
    es: "Nunca envíe contraseñas ni códigos de acceso por el chat.", ar: "لا ترسل أبدًا كلمة مرور أو رمز تسجيل دخول في المحادثة.",
  },
  codexStart: {
    en: "In the Codex chat, choose {chatGPT}.", he: "בחלון השיחה של Codex בחר {chatGPT}.",
    fr: "Dans la conversation de Codex, choisissez {chatGPT}.", es: "En el chat de Codex, elija {chatGPT}.", ar: "في محادثة Codex، اختر {chatGPT}.",
  },
  codexBrowser: {
    en: "Sign in through your browser. If asked, allow it to open EditorLM.", he: "היכנס לחשבון בדפדפן. אם תתבקש, אשר את פתיחת EditorLM.",
    fr: "Connectez-vous dans votre navigateur. S’il vous le demande, autorisez-le à ouvrir EditorLM.",
    es: "Inicie sesión en el navegador. Si se lo pide, permita que abra EditorLM.",
    ar: "سجّل الدخول في المتصفح. إذا طلب منك الإذن بفتح EditorLM، فاسمح له بذلك.",
  },
  codexReturn: {
    en: "Return to Codex and send your first message.", he: "חזור ל־Codex ושלח הודעה ראשונה.",
    fr: "Revenez dans Codex et envoyez votre premier message.", es: "Vuelva a Codex y envíe su primer mensaje.", ar: "عُد إلى Codex وأرسل رسالتك الأولى.",
  },
  codexRetry: {
    en: "Choose {chatGPT} again. If {more} offers {deviceCode}, follow the instructions in Codex. Enter the code only on the OpenAI page it directs you to.",
    he: "בחר שוב {chatGPT}. אם מופיעה האפשרות {more} ובתוכה {deviceCode}, פעל לפי ההוראות של Codex. הזן את הקוד רק בדף של OpenAI שאליו הופנית.",
    fr: "Choisissez à nouveau {chatGPT}. Si {more} propose {deviceCode}, suivez les instructions de Codex. Saisissez le code uniquement sur la page d’OpenAI indiquée par Codex.",
    es: "Vuelva a elegir {chatGPT}. Si en {more} aparece {deviceCode}, siga las instrucciones de Codex. Introduzca el código solo en la página de OpenAI que le indique.",
    ar: "اختر {chatGPT} مرة أخرى. إذا ظهر خيار {deviceCode} ضمن {more}، فاتّبع تعليمات Codex. أدخل الرمز فقط في صفحة OpenAI التي يوجّهك إليها.",
  },
  claudeStart: {
    en: "If Claude asks, choose {trust} only for a project you trust. For a Claude subscription, choose {claude}.",
    he: "אם מופיעה בקשת אמון, בחר {trust} רק לתיקייה שאתה מכיר וסומך עליה. אם יש לך מנוי ל־Claude, בחר {claude}.",
    fr: "Si Claude vous le demande, ne choisissez {trust} que pour un projet de confiance. Si vous avez un abonnement Claude, choisissez {claude}.",
    es: "Si Claude lo solicita, elija {trust} solo si confía en el proyecto. Si tiene una suscripción a Claude, elija {claude}.",
    ar: "إذا طلب منك Claude ذلك، فلا تختر {trust} إلا لمشروع تثق به. إذا كان لديك اشتراك في Claude، فاختر {claude}.",
  },
  claudeBrowser: {
    en: "Sign in to Claude in your browser and choose {authorize} if prompted.", he: "היכנס ל־Claude בדפדפן ובחר {authorize} אם תתבקש.",
    fr: "Connectez-vous à Claude dans votre navigateur et choisissez {authorize} si vous y êtes invité.",
    es: "Inicie sesión en Claude en el navegador y elija {authorize} si se le pide.", ar: "سجّل الدخول إلى Claude في المتصفح واختر {authorize} إذا طُلب منك ذلك.",
  },
  claudeReturn: {
    en: "Return to Claude Code. If it is waiting for a code, paste the code from Claude into the authorization field and choose {continue}.",
    he: "חזור ל־Claude Code. אם נדרש קוד, הדבק את הקוד שקיבלת מ־Claude בשדה האישור ולחץ על {continue}.",
    fr: "Revenez dans Claude Code. Si un code est demandé, collez celui fourni par Claude dans le champ d’autorisation et choisissez {continue}.",
    es: "Vuelva a Claude Code. Si pide un código, pegue el que le dio Claude en el campo de autorización y elija {continue}.",
    ar: "عُد إلى Claude Code. إذا طُلب منك رمز، فألصق الرمز الذي حصلت عليه من Claude في حقل التفويض واختر {continue}.",
  },
  claudeRetry: {
    en: "On {inBrowser}, use the copy button beside the address. Paste that address into your browser. Return to the same Claude Code window after approval.",
    he: "במסך {inBrowser} לחץ על סמל ההעתקה שליד הכתובת. הדבק את הכתובת בשורת הכתובת בדפדפן. אחרי האישור חזור לאותו חלון של Claude Code.",
    fr: "Dans {inBrowser}, copiez l’adresse avec le bouton situé à côté. Collez-la dans la barre d’adresse du navigateur. Après autorisation, revenez dans la même fenêtre de Claude Code.",
    es: "En {inBrowser}, copie la dirección con el botón contiguo y péguela en la barra del navegador. Tras autorizar el acceso, vuelva a la misma ventana de Claude Code.",
    ar: "في شاشة {inBrowser}، استخدم زر النسخ بجوار العنوان وألصق العنوان في شريط المتصفح. بعد الموافقة، عُد إلى نافذة Claude Code نفسها.",
  },
  hookQuestion: {
    en: "Why does Claude ask about a hook?", he: "למה מתבקש אישור נוסף ב־Claude?",
    fr: "Pourquoi Claude demande-t-il d’autoriser un script ?", es: "¿Por qué pide Claude permiso para ejecutar un script?", ar: "لماذا يطلب Claude إذنًا لتشغيل أمر؟",
  },
  hookExplanation: {
    en: "Claude can load the EditorLM project instructions at the start of a chat. If you see a {hook} hook, check the project and command before approving it. After approval, open a new chat.",
    he: "בתחילת שיחה אפשר לטעון את הוראות הפרויקט של EditorLM. אם מופיעה בקשת אישור להפעלה בתחילת שיחה ({hook}), בדוק את התיקייה והפקודה לפני האישור. לאחר האישור פתח שיחה חדשה.",
    fr: "Claude peut charger les instructions du projet EditorLM au début d’une conversation. Si vous voyez {hook}, vérifiez le projet et la commande avant de donner votre accord. Après autorisation, ouvrez une nouvelle conversation.",
    es: "Claude puede cargar las instrucciones del proyecto de EditorLM al iniciar un chat. Si aparece {hook}, revise el proyecto y el comando antes de dar permiso. Tras autorizarlo, abra un chat nuevo.",
    ar: "يستطيع Claude تحميل تعليمات مشروع EditorLM في بداية المحادثة. إذا ظهر {hook}، فتحقّق من المشروع والأمر قبل الموافقة. بعد الموافقة، افتح محادثة جديدة.",
  },
  copilotStart: {
    en: "Type your first message in Copilot and press {send}. Sign-in may only appear then.",
    he: "כתוב הודעה ראשונה ב־Copilot ולחץ על שליחה ({send}). בקשת הכניסה עשויה להופיע רק אז.",
    fr: "Rédigez votre premier message dans Copilot et appuyez sur {send}. L’invite de connexion peut n’apparaître qu’à ce moment-là.",
    es: "Escriba su primer mensaje en Copilot y pulse {send}. Puede que solo entonces le pida iniciar sesión.",
    ar: "اكتب رسالتك الأولى في Copilot واضغط على {send}. قد تظهر مطالبة تسجيل الدخول عندئذٍ فقط.",
  },
  copilotBrowser: {
    en: "If prompted, choose {github} and sign in to GitHub in your browser.", he: "אם התבקשת להתחבר, בחר {github} והיכנס ל־GitHub בדפדפן.",
    fr: "Si vous y êtes invité, choisissez {github} et connectez-vous à GitHub dans votre navigateur.",
    es: "Si se le pide, elija {github} e inicie sesión en GitHub en el navegador.", ar: "إذا طُلب منك ذلك، فاختر {github} وسجّل الدخول إلى GitHub في المتصفح.",
  },
  copilotReturn: {
    en: "Return to Copilot. If your message is still in the input box, send it once.",
    he: "חזור ל־Copilot. אם ההודעה עדיין בתיבת הכתיבה, שלח אותה פעם אחת.",
    fr: "Revenez dans Copilot. Si votre message est encore dans la zone de saisie, envoyez-le une seule fois.",
    es: "Vuelva a Copilot. Si el mensaje sigue en el cuadro de texto, envíelo una sola vez.",
    ar: "عُد إلى Copilot. إذا بقيت رسالتك في حقل الكتابة، فأرسلها مرة واحدة.",
  },
  copilotRetry: {
    en: "If GitHub shows a link and a device code, open that link in your browser and enter the code on GitHub. Otherwise, reopen Copilot and try signing in again.",
    he: "אם מופיעים קישור וקוד מכשיר, פתח את הקישור בדפדפן והזן את הקוד באתר GitHub. אחרת פתח את Copilot ונסה להתחבר שוב.",
    fr: "Si GitHub affiche un lien et un code d’appareil, ouvrez le lien dans le navigateur et saisissez le code sur GitHub. Sinon, rouvrez Copilot et réessayez de vous connecter.",
    es: "Si GitHub muestra un enlace y un código de dispositivo, abra el enlace en el navegador e introduzca el código en GitHub. En caso contrario, vuelva a abrir Copilot e intente iniciar sesión otra vez.",
    ar: "إذا عرض GitHub رابطًا ورمز جهاز، فافتح الرابط في المتصفح وأدخل الرمز في موقع GitHub. وإلا فأعِد فتح Copilot وحاول تسجيل الدخول مرة أخرى.",
  },
  openFolders: {
    en: "Open project folders", he: "פתיחת תיקיות הפרויקט", fr: "Ouvrir les dossiers du projet", es: "Abrir las carpetas del proyecto", ar: "فتح مجلدات المشروع",
  },
  folderHelp: {
    en: "Which folder should I use?", he: "לאיזו תיקייה שייך הקובץ?", fr: "Quel dossier utiliser ?", es: "¿Qué carpeta debo usar?", ar: "أي مجلد أستخدم؟",
  },
  folderRoles: {
    en: "Starters, examples and templates guide the writing. They do not count as evidence.",
    he: "מסמכי בסיס, דוגמאות ותבניות מנחים את הכתיבה. הם אינם משמשים ראיות.",
    fr: "Les documents de départ, exemples et modèles guident la rédaction. Ils ne servent pas de preuves.",
    es: "Los documentos de partida, los ejemplos y las plantillas orientan la redacción. No se usan como pruebas.",
    ar: "توجّه المستندات الأولية والأمثلة والقوالب عملية الكتابة. لا تُستخدم هذه الملفات كأدلّة.",
  },
  sources: { en: "Original files.", he: "מסמכי המקור.", fr: "Fichiers d’origine.", es: "Archivos originales.", ar: "الملفات الأصلية." },
  work: { en: "Files you create and edit.", he: "מסמכים לכתיבה ולעריכה.", fr: "Fichiers à créer et à modifier.", es: "Archivos que crea y edita.", ar: "الملفات التي تنشئها وتحرّرها." },
  starter: {
    en: "A document to copy before editing.", he: "מסמך בסיס שמעתיקים לפני עריכה.", fr: "Document à copier avant de le modifier.",
    es: "Documento que debe copiar antes de editarlo.", ar: "مستند تنسخه قبل تحريره.",
  },
  examples: { en: "Examples of a finished document.", he: "דוגמאות לתוצאה הרצויה.", fr: "Exemples du résultat souhaité.", es: "Ejemplos del resultado deseado.", ar: "أمثلة على النتيجة المطلوبة." },
  templates: { en: "Templates for new documents.", he: "תבניות למסמכים חדשים.", fr: "Modèles de nouveaux documents.", es: "Plantillas para documentos nuevos.", ar: "قوالب للمستندات الجديدة." },
  excluded: {
    en: "Files excluded from processing and search.", he: "קבצים מחוץ לעיבוד ולחיפוש.", fr: "Fichiers exclus du traitement et de la recherche.",
    es: "Archivos excluidos del procesamiento y la búsqueda.", ar: "ملفات مستبعدة من المعالجة والبحث.",
  },
  skills: { en: "Personal assistant instructions.", he: "הנחיות אישיות לסוכן.", fr: "Instructions personnelles pour l’assistant.", es: "Instrucciones personales para el asistente.", ar: "تعليماتك الشخصية للمساعد." },
  // One English price list. The integration that owns its target also adds the link.
  priceList: {
    en: "Price list",
    fr: "Tarifs en anglais",
    es: "Precios en inglés",
    ar: "الأسعار بالإنجليزية",
    he: "מחירון באנגלית",
  },
  report: {
    en: "Report a problem", he: "דיווח על תקלה", fr: "Signaler un problème", es: "Informar de un problema", ar: "الإبلاغ عن مشكلة",
  },
  reportHelp: {
    en: "If your assistant suggests a technical report, review the details before you decide. You can decline. If you send the report, keep the receipt number.",
    he: "אם הסוכן מציע לשלוח דוח טכני, בדוק את הפרטים לפני ההחלטה. אפשר לסרב. לאחר השליחה כדאי לשמור את מספר הדיווח.",
    fr: "Si votre assistant propose un rapport technique, vérifiez son contenu avant de décider. Vous pouvez refuser. En cas d’envoi, conservez le numéro du rapport.",
    es: "Si el asistente propone enviar un informe técnico, revise su contenido antes de decidir. Puede rechazarlo. Si lo envía, guarde el número de referencia.",
    ar: "إذا اقترح المساعد إرسال تقرير تقني، فراجع محتواه قبل اتخاذ القرار. يمكنك الرفض. إذا أرسلت التقرير، فاحتفظ برقمه المرجعي.",
  },
  support: {
    en: "If the assistant is unavailable, use the form. Leave out personal data, document content and passwords.",
    he: "אם הסוכן אינו זמין, אפשר לדווח בטופס. אין לכלול מידע אישי, תוכן מסמכים או סיסמאות.",
    fr: "Si l’assistant est indisponible, utilisez le formulaire en anglais. N’y saisissez ni données personnelles, ni contenu de documents, ni mots de passe.",
    es: "Si el asistente no está disponible, use el formulario en inglés. No incluya datos personales, contenido de documentos ni contraseñas.",
    ar: "إذا تعذّر استخدام المساعد، فاستعمل النموذج باللغة الإنجليزية. لا تُدرج بيانات شخصية أو محتوى مستندات أو كلمات مرور.",
  },
  supportForm: {
    en: "Open the support form", he: "פתיחת טופס הדיווח", fr: "Ouvrir le formulaire d’assistance", es: "Abrir el formulario de asistencia", ar: "فتح نموذج الدعم",
  },
  supportFallback: {
    en: "Open this address in your browser {url}", he: "אפשר לפתוח בדפדפן את {url}",
    fr: "Ouvrez cette adresse dans votre navigateur {url}", es: "Abra esta dirección en el navegador {url}", ar: "افتح هذا العنوان في المتصفح {url}",
  },
} satisfies MessageTable;

// Keep provider-controlled wording separate from the surrounding translation.
const providerLabels = {
  chatGPT: providerSignInLabels.ChatGPT, more: "More options", deviceCode: "Use device code",
  trust: "Trust folder", claude: providerSignInLabels.Claude, authorize: "Authorize", continue: "Continue",
  inBrowser: "Continue in browser", hook: "SessionStart", send: "Send", github: providerSignInLabels.GitHub,
};

export function escapeHelp(text: string): string {
  return text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[char]!));
}

/** Only the application creates markup. Treat literal labels as isolated LTR runs. */
export function helpMarkup(text: string): string {
  return escapeHelp(text).replace(/`([^`]+)`/g, '<bdi dir="ltr">$1</bdi>');
}

export function helpTerms(labels: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(labels).map(([name, value]) => [name, "`" + value + "`"]));
}

const terms = helpTerms(providerLabels);
export type HelpLabel = Exclude<keyof typeof helpMessages, "supportFallback">;
export function helpCopy(locale: InterfaceLocale, key: HelpLabel): string {
  return helpMarkup(message(helpMessages, locale, key, terms));
}
export function helpPanelTitle(locale: InterfaceLocale): string {
  return "EditorLM · " + message(helpMessages, locale, "help");
}
export function helpReportFallback(locale: InterfaceLocale, url: string): string {
  return message(helpMessages, locale, "supportFallback", { url: direction(locale) === "rtl" ? "\u2066" + url + "\u2069" : url });
}
