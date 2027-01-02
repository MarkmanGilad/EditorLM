import { direction, message, type InterfaceLocale, type MessageTable } from "./interfaceLocale.js";

export const installationMessages = {
  complete: {
    en: "Your assistants are installed",
    he: "הסוכנים הותקנו",
    fr: "Vos assistants sont installés",
    es: "Sus asistentes están instalados",
    ar: "تمّ تثبيت المساعدين",
  },
  usable: {
    en: "You can start working",
    he: "אפשר להתחיל לעבוד",
    fr: "Vous pouvez commencer à travailler",
    es: "Ya puede empezar a trabajar",
    ar: "يمكنك بدء العمل الآن",
  },
  installing: {
    en: "Installing your AI assistants",
    he: "מתקינים את סוכני ה־AI שלך",
    fr: "Installation de vos assistants IA",
    es: "Instalación de sus asistentes de IA",
    ar: "جارٍ تثبيت مساعدي الذكاء الاصطناعي",
  },
  attention: {
    en: "Assistant installation needs attention",
    he: "התקנת הסוכנים דורשת טיפול",
    fr: "Vérifiez l’installation des assistants",
    es: "Revise la instalación de los asistentes",
    ar: "يلزم التحقق من تثبيت المساعدين",
  },
  openProject: {
    en: "Open a project, then sign in to the assistant you want to use.",
    he: "אפשר לפתוח פרויקט ולהתחבר לסוכן שאיתו רוצים לעבוד.",
    fr: "Ouvrez un projet, puis connectez-vous à l’assistant de votre choix.",
    es: "Abra un proyecto e inicie sesión en el asistente que quiera usar.",
    ar: "افتح مشروعًا ثم سجّل الدخول إلى المساعد الذي تريد استخدامه.",
  },
  background: {
    en: "The remaining components are installing in the background.",
    he: "שאר הרכיבים מותקנים ברקע.",
    fr: "L’installation des autres composants se poursuit en arrière-plan.",
    es: "Los demás componentes se están instalando en segundo plano.",
    ar: "يستمر تثبيت المكونات المتبقية في الخلفية.",
  },
  wait: {
    en: "Keep EditorLM open and wait for installation to finish. This can take a few minutes.",
    he: "כדאי להמתין לסיום ההתקנה ולהשאיר את EditorLM פתוח. ההתקנה עשויה להימשך כמה דקות.",
    fr: "Gardez EditorLM ouvert et attendez la fin de l’installation. Cela peut prendre quelques minutes.",
    es: "Mantenga abierto EditorLM hasta que termine la instalación. Puede tardar unos minutos.",
    ar: "أبقِ EditorLM مفتوحًا حتى يكتمل التثبيت. قد يستغرق ذلك بضع دقائق.",
  },
  partial: {
    en: "You can work with the installed assistant or retry the other one.",
    he: "אפשר לעבוד עם הסוכן שהותקן או לנסות להתקין שוב את הסוכן השני.",
    fr: "Utilisez l’assistant installé ou réessayez d’installer l’autre.",
    es: "Puede usar el asistente instalado o reintentar la instalación del otro.",
    ar: "يمكنك استخدام المساعد المثبّت أو إعادة محاولة تثبيت المساعد الآخر.",
  },
  incomplete: {
    en: "An assistant must finish installing before you can use it. Retry to continue.",
    he: "כדי לעבוד עם סוכן צריך להשלים את התקנתו. אפשר לנסות שוב.",
    fr: "Vous devez terminer l’installation d’un assistant pour l’utiliser. Réessayez pour continuer.",
    es: "Para usar un asistente, debe finalizar su instalación. Vuelva a intentarlo para continuar.",
    ar: "يلزم إكمال تثبيت المساعد قبل استخدامه. أعد المحاولة للمتابعة.",
  },
  queued: { en: "Waiting", he: "ממתין", fr: "En attente", es: "En espera", ar: "في الانتظار" },
  connecting: {
    en: "Connecting to the extension store…",
    he: "מתחבר לחנות ההרחבות…",
    fr: "Connexion à la boutique d’extensions…",
    es: "Conectando con la tienda de extensiones…",
    ar: "جارٍ الاتصال بمتجر الإضافات…",
  },
  downloading: { en: "Downloading", he: "בהורדה", fr: "Téléchargement", es: "Descargando", ar: "جارٍ التنزيل" },
  checking: {
    en: "Installing and checking…",
    he: "מתקין ובודק…",
    fr: "Installation et vérification…",
    es: "Instalando y verificando…",
    ar: "جارٍ التثبيت والتحقق…",
  },
  verifying: {
    en: "Checking installation files",
    he: "בודק את קובצי ההתקנה",
    fr: "Vérification des fichiers d’installation",
    es: "Verificando archivos de instalación",
    ar: "جارٍ التحقق من ملفات التثبيت",
  },
  extracted: { en: "Files extracted", he: "קבצים שחולצו", fr: "Fichiers extraits", es: "Archivos extraídos", ar: "عدد الملفات المستخرجة" },
  installed: { en: "Installed", he: "הותקן", fr: "Installé", es: "Instalado", ar: "تمّ التثبيت" },
  store: {
    en: "Extension store unavailable",
    he: "חנות ההרחבות אינה זמינה",
    fr: "Boutique d’extensions indisponible",
    es: "Tienda de extensiones no disponible",
    ar: "متجر الإضافات غير متاح",
  },
  checksum: {
    en: "Downloaded file could not be verified",
    he: "אימות הקובץ שהורד נכשל",
    fr: "Impossible de vérifier le fichier téléchargé",
    es: "No se pudo verificar el archivo descargado",
    ar: "تعذّر التحقق من الملف المنزّل",
  },
  registration: {
    en: "The editor could not load the extension",
    he: "טעינת ההרחבה בעורך לא הושלמה",
    fr: "L’éditeur n’a pas pu charger l’extension",
    es: "El editor no pudo cargar la extensión",
    ar: "تعذّر على المحرر تحميل الإضافة",
  },
  failed: {
    en: "Installation did not finish",
    he: "ההתקנה לא הושלמה",
    fr: "L’installation n’a pas abouti",
    es: "La instalación no terminó",
    ar: "لم يكتمل التثبيت",
  },
  confirmFolder: {
    en: "Confirm your project folder",
    he: "אישור תיקיית הפרויקט",
    fr: "Confirmez votre dossier de projet",
    es: "Confirme la carpeta de su proyecto",
    ar: "تأكيد مجلد مشروعك",
  },
  trust: {
    en: "Assistants run only in folders you trust. Choose Trust in the editor’s window if you recognize this folder.",
    he: "הסוכנים עובדים רק בתיקייה שאישרת. בחר Trust בחלון של העורך אם אתה מזהה את התיקייה.",
    fr: "Les assistants ne fonctionnent que dans les dossiers fiables. Si vous reconnaissez ce dossier, choisissez Trust dans l’éditeur.",
    es: "Los asistentes solo funcionan en carpetas de confianza. Si reconoce esta carpeta, elija Trust en el editor.",
    ar: "لا تعمل المساعدات إلا في المجلدات التي تثق بها. إذا كنت تعرف هذا المجلد، فاختر Trust في نافذة المحرر.",
  },
  consentTitle: {
    en: "Finish setting up this computer",
    he: "השלמת ההגדרה במחשב",
    fr: "Terminer la configuration de cet ordinateur",
    es: "Finalizar la configuración de este equipo",
    ar: "إكمال إعداد هذا الكمبيوتر",
  },
  preparing: {
    en: "Getting the editor ready",
    he: "מכינים את העורך",
    fr: "Préparation de l’éditeur",
    es: "Preparando el editor",
    ar: "جارٍ تجهيز المحرر",
  },
  preparingHint: {
    en: "The editor and chat will open automatically.",
    he: "העורך וחלון השיחה ייפתחו אוטומטית בסיום.",
    fr: "L’éditeur et la conversation s’ouvriront automatiquement.",
    es: "El editor y el chat se abrirán automáticamente.",
    ar: "سيُفتح المحرر والمحادثة تلقائيًا.",
  },
  setupFailed: {
    en: "Workspace setup did not finish",
    he: "הכנת סביבת העבודה לא הושלמה",
    fr: "La configuration de l’espace de travail n’a pas abouti",
    es: "La configuración del espacio de trabajo no terminó",
    ar: "لم يكتمل إعداد مساحة العمل",
  },
  retry: {
    en: "Retry to continue preparing this project.",
    he: "אפשר לנסות שוב כדי להשלים את הכנת הפרויקט.",
    fr: "Réessayez pour terminer la préparation du projet.",
    es: "Vuelva a intentarlo para terminar de preparar el proyecto.",
    ar: "أعد المحاولة لإكمال إعداد المشروع.",
  },
  ready: { en: "The editor is ready", he: "העורך מוכן", fr: "L’éditeur est prêt", es: "El editor está listo", ar: "المحرر جاهز" },
  chat: {
    en: "Opening chat…",
    he: "פותחים את חלון השיחה…",
    fr: "Ouverture de la conversation…",
    es: "Abriendo el chat…",
    ar: "جارٍ فتح المحادثة…",
  },
  startupHint: {
    en: "Keep EditorLM open. The editor and chat will open automatically when setup finishes.",
    he: "בסיום ההתקנה העורך וחלון השיחה ייפתחו אוטומטית. בינתיים אפשר להשאיר את החלון הזה פתוח.",
    fr: "Gardez EditorLM ouvert. L’éditeur et la conversation s’ouvriront automatiquement une fois la configuration terminée.",
    es: "Mantenga abierto EditorLM. El editor y el chat se abrirán automáticamente al finalizar la configuración.",
    ar: "أبقِ EditorLM مفتوحًا. سيُفتح المحرر والمحادثة تلقائيًا عند اكتمال الإعداد.",
  },
} satisfies MessageTable;

/** Send only the active copy to the isolated frame, without the dictionaries or a network lookup. */
export function installationCopy(locale: InterfaceLocale) {
  type Key = keyof typeof installationMessages;
  const copy = {} as Record<Key, string>;
  for (const key of Object.keys(installationMessages) as Key[]) copy[key] = message(installationMessages, locale, key);
  // Keep the approved text independent of the interface vocabulary.
  const approval = "Continue to enable the installed assistants’ tools, local processing and semantic search using EditorLM credits. Agent usage is billed by your provider.";
  return { ...copy, locale, dir: direction(locale), approval };
}
