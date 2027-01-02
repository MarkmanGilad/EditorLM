import { message, type MessageTable } from "./interfaceLocale.js";

/** Local account actions and device measurements. Browser pages and billing terms stay with the account service. */
export const accountMessages = {
  myAccount: { en: "My Account", he: "החשבון שלי", fr: "Mon compte", es: "Mi cuenta", ar: "حسابي" },
  browser: {
    en: "Open your account in the browser. If you see “Confirm in EditorLM”, compare the numbers in the browser and the app before confirming.",
    he: "החשבון ייפתח בדפדפן. אם יוצג ״אישור ב־EditorLM״ (Confirm in EditorLM), השוו את המספרים בדפדפן וביישום לפני האישור.",
    fr: "Le site est en anglais. Si vous voyez « Confirm in EditorLM », comparez les numéros affichés dans le navigateur et l’application avant de confirmer.",
    es: "El sitio está en inglés. Si aparece «Confirm in EditorLM», compare los números del navegador y de la aplicación antes de confirmar.",
    ar: "الموقع باللغة الإنجليزية. إذا ظهر «Confirm in EditorLM»، فقارن الرقم المعروض في المتصفح بالرقم في التطبيق قبل التأكيد.",
  },
  refresh: { en: "Refresh balance", he: "רענן יתרה", fr: "Actualiser le solde", es: "Actualizar saldo", ar: "تحديث الرصيد" },
  refreshHint: {
    en: "Request an updated balance in the EditorLM panel.",
    he: "בקש לעדכן את היתרה המוצגת בפאנל EditorLM.",
    fr: "Demander un solde à jour dans le volet EditorLM.",
    es: "Solicite el saldo actualizado en el panel de EditorLM.",
    ar: "اطلب تحديث الرصيد في لوحة EditorLM.",
  },
  admin: {
    en: "Administrator dashboard",
    he: "לוח בקרה למנהל",
    fr: "Tableau de bord d’administration",
    es: "Panel de administración",
    ar: "لوحة تحكم المسؤول",
  },
  adminHint: {
    en: "Open all users, balances and usage in the browser. Administrator verification with your authenticator app is required.",
    he: "פתח בדפדפן את כל המשתמשים, היתרות והשימוש. נדרש אימות מנהל באפליקציית האימות.",
    fr: "Consultez tous les utilisateurs, leur solde et leur utilisation dans le navigateur. Une vérification de l’administrateur avec l’application d’authentification est requise.",
    es: "Consulte todos los usuarios, saldos y datos de uso en el navegador. Se requiere la verificación de administrador con la aplicación de autenticación.",
    ar: "اعرض جميع المستخدمين والأرصدة وبيانات الاستخدام في المتصفح. يلزم التحقق من هوية المسؤول باستخدام تطبيق المصادقة.",
  },
  signOut: {
    en: "Sign out and switch account",
    he: "יציאה והחלפת משתמש",
    fr: "Se déconnecter et changer de compte",
    es: "Cerrar sesión y cambiar de cuenta",
    ar: "تسجيل الخروج وتبديل الحساب",
  },
  signOutHint: {
    en: "Sign out of EditorLM and return to sign-in. Projects and assistant accounts are kept.",
    he: "יציאה מ־EditorLM וחזרה למסך הכניסה. הפרויקטים וחשבונות הסוכנים נשמרים.",
    fr: "Fermez votre session EditorLM pour revenir à la page de connexion. Vos projets et comptes d’assistant sont conservés.",
    es: "Cierre la sesión de EditorLM y vuelva a la pantalla de inicio de sesión. Se conservarán sus proyectos y cuentas de asistentes.",
    ar: "سجّل الخروج من EditorLM للعودة إلى شاشة تسجيل الدخول. ستبقى مشاريعك وحسابات المساعدين محفوظة.",
  },
  account: { en: "Your account", he: "החשבון שלך", fr: "Votre compte", es: "Su cuenta", ar: "حسابك" },
  loading: {
    en: "Loading account email…",
    he: "טוען את כתובת המייל…",
    fr: "Chargement de l’adresse e-mail…",
    es: "Cargando el correo de la cuenta…",
    ar: "جارٍ تحميل البريد الإلكتروني للحساب…",
  },
  credits: { en: "Available credits", he: "קרדיטים זמינים", fr: "Crédits disponibles", es: "Créditos disponibles", ar: "الرصيد المتاح" },
  used: { en: "Credits used", he: "קרדיטים שנוצלו", fr: "Crédits utilisés", es: "Créditos utilizados", ar: "الرصيد المستخدم" },
  plan: { en: "Plan", he: "תוכנית", fr: "Abonnement", es: "Plan", ar: "الاشتراك" },
  active: { en: "Active", he: "בתוקף", fr: "Actif", es: "Activo", ar: "نشط" },
  scheduled: { en: "Scheduled", he: "טרם התחילה", fr: "Programmé", es: "Programado", ar: "مجدول" },
  expired: { en: "Expired", he: "הסתיימה", fr: "Expiré", es: "Caducado", ar: "منتهي الصلاحية" },
  revoked: { en: "Ended", he: "בוטלה", fr: "Terminé", es: "Finalizado", ar: "منتهٍ" },
  retrying: {
    en: "Payment retry in progress",
    he: "ניסיון גבייה בתהליך",
    fr: "Nouvel essai de paiement en cours",
    es: "Reintento de pago en curso",
    ar: "جارٍ إعادة محاولة الدفع",
  },
  accountActionFailed: {
    en: "EditorLM could not complete the account action. Please try again.",
    he: "לא ניתן להשלים את הפעולה בחשבון. נסה שוב.",
    fr: "EditorLM n’a pas pu effectuer l’action sur votre compte. Réessayez.",
    es: "EditorLM no ha podido completar la acción en su cuenta. Vuelva a intentarlo.",
    ar: "تعذّر على EditorLM إكمال الإجراء في حسابك. حاول مرة أخرى.",
  },
  choose: {
    en: "Choose what you would like to do.",
    he: "בחר מה ברצונך לעשות.",
    fr: "Choisissez une action.",
    es: "Elija qué desea hacer.",
    ar: "اختر الإجراء المطلوب.",
  },
  working: {
    en: "Working… Follow any prompts in VS Code or your browser.",
    he: "הפעולה מתבצעת… עקוב אחר ההודעות ב־VS Code או בדפדפן.",
    fr: "Opération en cours… Suivez les instructions dans VS Code ou dans votre navigateur.",
    es: "Operación en curso… Siga las indicaciones de VS Code o de su navegador.",
    ar: "جارٍ تنفيذ الإجراء… اتبع التعليمات في VS Code أو في متصفحك.",
  },
  close: { en: "Close", he: "סגור", fr: "Fermer", es: "Cerrar", ar: "إغلاق" },
  emailMissing: {
    en: "Account email unavailable",
    he: "כתובת המייל אינה זמינה",
    fr: "Adresse e-mail indisponible",
    es: "Correo de la cuenta no disponible",
    ar: "البريد الإلكتروني للحساب غير متاح",
  },
  result: {
    en: "See the EditorLM panel, VS Code notifications or your browser for the result.",
    he: "תוצאת הפעולה תופיע בפאנל EditorLM, בהודעות VS Code או בדפדפן.",
    fr: "Consultez le volet EditorLM, les notifications de VS Code ou votre navigateur pour voir le résultat.",
    es: "Consulte el resultado en el panel de EditorLM, las notificaciones de VS Code o el navegador.",
    ar: "اطّلع على النتيجة في لوحة EditorLM أو إشعارات VS Code أو المتصفح.",
  },
  activity: {
    en: "Activity measured in this project",
    he: "פעילות שנמדדה בפרויקט הזה",
    fr: "Activité mesurée dans ce projet",
    es: "Actividad medida en este proyecto",
    ar: "النشاط المقاس في هذا المشروع",
  },
  activityHint: {
    en: "Local token records of your assistants in this project, across accounts. This is not EditorLM billing and not your account balance. Updates every two minutes while EditorLM is open.",
    he: "רישום מקומי של טוקנים שהסוכנים שלך השתמשו בהם בפרויקט, גם לאחר החלפת חשבון. זה אינו חיוב של EditorLM ואינו יתרת החשבון. מתעדכן מדי שתי דקות כש־EditorLM פתוח.",
    fr: "Ces relevés locaux couvrent les jetons des assistants utilisés dans ce projet, tous comptes confondus. Ils sont distincts de la facturation et du solde EditorLM. Actualisation toutes les deux minutes tant qu’EditorLM reste ouvert.",
    es: "Registro local de tokens de los asistentes usados en este proyecto, incluidas distintas cuentas. La facturación de EditorLM y el saldo de su cuenta se muestran por separado. Se actualiza cada dos minutos mientras EditorLM está abierto.",
    ar: "سجل محلي لرموز المساعدين المُستخدمة في هذا المشروع عبر الحسابات. فواتير EditorLM ورصيد حسابك منفصلان عن هذه القياسات. تُحدَّث البيانات كل دقيقتين ما دام EditorLM مفتوحًا.",
  },
  dailyTokens: {
    en: "Measured tokens per day",
    he: "טוקנים שנמדדו לפי יום",
    fr: "Jetons mesurés par jour",
    es: "Tokens medidos por día",
    ar: "الرموز المقاسة يوميًا",
  },
  refreshUsage: { en: "Refresh usage", he: "רענן שימוש", fr: "Actualiser l’utilisation", es: "Actualizar uso", ar: "تحديث الاستخدام" },
  loadingUsage: {
    en: "Loading local usage…",
    he: "טוען נתוני שימוש מקומיים…",
    fr: "Chargement de l’utilisation locale…",
    es: "Cargando el uso local…",
    ar: "جارٍ تحميل بيانات الاستخدام المحلية…",
  },
  usageProjectRequired: {
    en: "Open one trusted, initialized EditorLM project to view its usage.",
    he: "כדי להציג את נתוני השימוש, פתחו פרויקט EditorLM אחד שהוגדר ואושר כמהימן.",
    fr: "Pour voir les données d’utilisation, ouvrez un seul projet EditorLM configuré et approuvé.",
    es: "Para ver el uso, abra un único proyecto de EditorLM configurado y de confianza.",
    ar: "لعرض بيانات الاستخدام، افتح مشروعًا واحدًا موثوقًا ومُعدًّا في EditorLM.",
  },
  usageUnavailable: {
    en: "Project usage is unavailable. Your account and source processing are unaffected. Try refreshing later.",
    he: "נתוני השימוש בפרויקט אינם זמינים. החשבון ועיבוד המקורות ממשיכים לפעול כרגיל. נסו לרענן מאוחר יותר.",
    fr: "Les données d’utilisation du projet sont indisponibles. Votre compte et le traitement des sources ne sont pas affectés. Réessayez plus tard.",
    es: "Los datos de uso del proyecto no están disponibles. Su cuenta y el procesamiento de fuentes siguen funcionando. Vuelva a actualizar más tarde.",
    ar: "بيانات استخدام المشروع غير متاحة. لا يؤثر ذلك في حسابك أو معالجة المصادر. حاول التحديث لاحقًا.",
  },
  totals: {
    en: "Project totals by agent and model",
    he: "סיכום הפרויקט לפי סוכן ומודל",
    fr: "Totaux du projet par assistant et par modèle",
    es: "Totales del proyecto por asistente y modelo",
    ar: "إجماليات المشروع حسب المساعد والنموذج",
  },
  daily: { en: "Daily breakdown", he: "פירוט לפי יום", fr: "Détail par jour", es: "Desglose diario", ar: "التفصيل اليومي" },
  tokensHint: {
    en: "Input excludes cache reads. Claude cache creation is also separate. Total counts each token once; reasoning is included in output. — means unavailable, not zero.",
    he: "קלט אינו כולל קריאה מהמטמון. ב־Claude גם יצירת מטמון מוצגת בנפרד. כל טוקן נספר פעם אחת בסך הכול; חשיבה כלולה בפלט. — פירושו לא זמין, ולא אפס.",
    fr: "Les lectures du cache sont séparées des entrées. Pour Claude, la création du cache est également séparée. Chaque jeton est compté une seule fois. Le raisonnement est inclus dans les sorties. Le tiret indique une valeur indisponible, distincte de zéro.",
    es: "La entrada excluye las lecturas de caché. La creación de caché de Claude también se indica por separado. Cada token se cuenta una vez. El razonamiento se incluye en la salida. El guion indica que el valor no está disponible y se distingue de cero.",
    ar: "تُستثنى قراءات ذاكرة التخزين المؤقت من المدخلات. يظهر إنشاء ذاكرة التخزين المؤقت في Claude منفصلًا أيضًا. يُحسب كل رمز مرة واحدة، وتشمل المخرجات الاستدلال. تشير الشرطة إلى قيمة غير متاحة وتختلف عن الصفر.",
  },
  coverage: {
    en: "Measurement coverage (partial)",
    he: "כיסוי המדידה (חלקי)",
    fr: "Couverture des mesures (partielle)",
    es: "Cobertura de medición (parcial)",
    ar: "نطاق القياس (جزئي)",
  },
  agent: { en: "Agent", he: "סוכן", fr: "Assistant", es: "Asistente", ar: "المساعد" },
  model: { en: "Model", he: "מודל", fr: "Modèle", es: "Modelo", ar: "النموذج" },
  input: { en: "Input", he: "קלט", fr: "Entrée", es: "Entrada", ar: "المدخلات" },
  output: { en: "Output", he: "פלט", fr: "Sortie", es: "Salida", ar: "المخرجات" },
  cacheRead: { en: "Cache read", he: "קריאה ממטמון", fr: "Lecture du cache", es: "Lectura de caché", ar: "قراءة الذاكرة المؤقتة" },
  cacheWrite: { en: "Cache creation", he: "יצירת מטמון", fr: "Création du cache", es: "Creación de caché", ar: "إنشاء الذاكرة المؤقتة" },
  total: { en: "Total", he: "סה״כ", fr: "Total", es: "Total", ar: "الإجمالي" },
  noRecords: {
    en: "No measured records available (not zero).",
    he: "אין רשומות מדידה זמינות (אין פירוש הדבר אפס).",
    fr: "Aucun relevé disponible. Cela ne signifie pas que l’utilisation est nulle.",
    es: "No hay mediciones disponibles. Esto no implica que el uso sea cero.",
    ar: "لا توجد سجلات قياس متاحة. قد يكون الاستخدام أكبر من صفر.",
  },
  date: { en: "Date", he: "תאריך", fr: "Date", es: "Fecha", ar: "التاريخ" },
  refreshing: {
    en: "Refreshing local usage…",
    he: "מרענן נתוני שימוש מקומיים…",
    fr: "Actualisation de l’utilisation locale…",
    es: "Actualizando el uso local…",
    ar: "جارٍ تحديث بيانات الاستخدام المحلية…",
  },
  partial: {
    en: "Partial coverage — available local records",
    he: "כיסוי חלקי — הרשומות המקומיות הזמינות",
    fr: "Couverture partielle des relevés locaux disponibles",
    es: "Cobertura parcial de los registros locales disponibles",
    ar: "تغطية جزئية للسجلات المحلية المتاحة",
  },
  updated: { en: "Updated: ", he: "עודכן: ", fr: "Mise à jour : ", es: "Actualizado: ", ar: "تاريخ التحديث: " },
  allModels: { en: "All models", he: "כל המודלים", fr: "Tous les modèles", es: "Todos los modelos", ar: "جميع النماذج" },
} satisfies MessageTable;

export function accountText(locale: string, key: keyof typeof accountMessages): string {
  return message(accountMessages, locale, key);
}

/** Never infer a plan or display an arbitrary service label when its status is unknown. */
export function accountPlanStatus(locale: string, status: string | undefined): string | undefined {
  switch (status) {
    case "active": case "scheduled": case "expired": case "revoked": case "retrying":
      return accountText(locale, status);
    default:
      return undefined;
  }
}
