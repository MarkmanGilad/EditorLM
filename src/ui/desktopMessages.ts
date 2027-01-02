import { direction, message, type MessageTable } from "./interfaceLocale.js";
import { reportQuestion } from "../shared/issueMessages.js";
import { panelMessages } from "./panelMessages.js";

/** Native EditorLM notifications. Host command names remain the labels users actually see. */
export const desktopMessages = {
  reportQuestion,
  sendReport: { en: "Send report", fr: "Envoyer le rapport", es: "Enviar informe", ar: "إرسال التقرير", he: "שליחת הדוח" },
  existingProject: {
    en: "This is an existing project. Its settings have been preserved.",
    fr: "Ce projet existe déjà. Ses paramètres ont été conservés.",
    es: "Este proyecto ya existe. Se ha conservado su configuración.",
    ar: "هذا المشروع موجود من قبل. احتفظنا بإعداداته.",
    he: "זה פרויקט קיים. ההגדרות שלו נשמרו.",
  },
  openInstaller: panelMessages.openInstaller,
  download: panelMessages.download,
  checking: panelMessages.checking,
  showOptions: panelMessages.showOptions,
  unsigned: panelMessages.unsigned,
  later: { en: "Later", fr: "Plus tard", es: "Más tarde", ar: "لاحقًا", he: "מאוחר יותר" },
  updateTitle: {
    en: "EditorLM {version} is available",
    fr: "EditorLM {version} est disponible",
    es: "Ya está disponible EditorLM {version}",
    ar: "يتوفّر إصدار EditorLM {version}",
    he: "זמין עדכון ל־EditorLM {version}",
  },
  openUpdateFailed: {
    en: "Could not open the update. Try again from the EditorLM panel.",
    fr: "Impossible d’ouvrir la mise à jour. Réessayez dans le volet EditorLM.",
    es: "No se pudo abrir la actualización. Vuelva a intentarlo en el panel de EditorLM.",
    ar: "تعذّر فتح التحديث. أعد المحاولة من لوحة EditorLM.",
    he: "לא ניתן לפתוח את העדכון. אפשר לנסות שוב בפאנל EditorLM.",
  },
  restartReady: {
    en: "Update {version} is ready to apply on restart.",
    fr: "La mise à jour {version} est prête. Elle sera appliquée au redémarrage.",
    es: "La actualización {version} está lista y se aplicará al reiniciar.",
    ar: "التحديث {version} جاهز للتطبيق عند إعادة التشغيل.",
    he: "עדכון {version} מוכן להפעלה מחדש.",
  },
  closeAll: {
    en: "Update {version} is ready. Close all EditorLM windows and reopen the app. Reload Window cannot apply this update.",
    fr: "La mise à jour {version} est prête. Fermez toutes les fenêtres d’EditorLM et relancez l’application. La commande Reload Window ne suffit pas.",
    es: "La actualización {version} está lista. Cierre todas las ventanas de EditorLM y vuelva a abrir la aplicación. El comando Reload Window no aplica esta actualización.",
    ar: "التحديث {version} جاهز. أغلق جميع نوافذ EditorLM ثم افتح التطبيق من جديد. لا يكفي استخدام الأمر Reload Window لتطبيق التحديث.",
    he: "עדכון {version} מוכן. יש לסגור את כל חלונות EditorLM ולפתוח את היישום מחדש. רענון חלון אינו מספיק.",
  },
  versionAvailable: {
    en: "Version {version} is available. Use {action} in the EditorLM panel.",
    fr: "La version {version} est disponible. Dans le volet EditorLM, choisissez « {action} ».",
    es: "La versión {version} está disponible. Seleccione «{action}» en el panel de EditorLM.",
    ar: "الإصدار {version} متاح. اختر «{action}» في لوحة EditorLM.",
    he: "גרסה {version} זמינה. כפתור ״{action}״ מופיע בפאנל EditorLM.",
  },
  current: {
    en: "EditorLM is up to date.",
    fr: "EditorLM est à jour.",
    es: "EditorLM está actualizado.",
    ar: "لديك أحدث إصدار من EditorLM.",
    he: "EditorLM מעודכן. אין כרגע עדכון חדש.",
  },
  downloadDeferred: {
    en: "The download hasn’t started. When your workspace is ready, select “{action}” again in the EditorLM panel.",
    fr: "Le téléchargement n’a pas démarré. Une fois l’espace de travail prêt, cliquez à nouveau sur « {action} » dans le volet EditorLM.",
    es: "La descarga no ha comenzado. Cuando el espacio de trabajo esté listo, vuelva a elegir «{action}» en el panel de EditorLM.",
    ar: "لم يبدأ التنزيل. بعد اكتمال إعداد مساحة العمل، اختر «{action}» مرة أخرى في لوحة EditorLM.",
    he: "ההורדה לא התחילה. בסיום הכנת סביבת העבודה יש ללחוץ שוב על ״{action}״ בפאנל EditorLM.",
  },
  installerOpenDeferred: {
    en: "The installer didn’t open. When your workspace is ready, select “{action}” again in the EditorLM panel.",
    fr: "Le programme d’installation ne s’est pas ouvert. Une fois l’espace de travail prêt, cliquez à nouveau sur « {action} » dans le volet EditorLM.",
    es: "El instalador no se ha abierto. Cuando el espacio de trabajo esté listo, vuelva a elegir «{action}» en el panel de EditorLM.",
    ar: "لم يُفتح ملف التثبيت. بعد اكتمال إعداد مساحة العمل، اختر «{action}» مرة أخرى في لوحة EditorLM.",
    he: "המתקין לא נפתח. בסיום הכנת סביבת העבודה יש ללחוץ שוב על ״{action}״ בפאנל EditorLM.",
  },
  updateBusy: {
    en: "Wait for workspace preparation or the active update to finish.",
    fr: "Attendez la fin de la préparation de l’espace de travail ou de la mise à jour en cours.",
    es: "Espere a que termine la preparación del espacio de trabajo o la actualización en curso.",
    ar: "انتظر حتى يكتمل إعداد مساحة العمل أو ينتهي التحديث الجاري.",
    he: "יש להמתין לסיום הכנת סביבת העבודה או העדכון הפעיל.",
  },
  checkFailed: {
    en: "Updates could not be checked. Try again.",
    fr: "Impossible de rechercher des mises à jour. Réessayez.",
    es: "No se pudo comprobar si hay actualizaciones. Vuelva a intentarlo.",
    ar: "تعذّر البحث عن تحديثات. أعد المحاولة.",
    he: "לא ניתן לבדוק עדכונים כעת. נסה שוב.",
  },
  reopen: {
    en: "The update check could not open. Try again after reopening EditorLM.",
    fr: "Impossible de lancer la recherche de mises à jour. Relancez EditorLM et réessayez.",
    es: "No se pudo iniciar la búsqueda de actualizaciones. Vuelva a abrir EditorLM e inténtelo de nuevo.",
    ar: "تعذّر بدء البحث عن تحديثات. أعد فتح EditorLM ثم حاول مجددًا.",
    he: "לא ניתן לפתוח את בדיקת העדכון. נסה שוב לאחר פתיחה מחדש של EditorLM.",
  },
  connecting: {
    en: "Connecting to EditorLM. This may take a minute.",
    fr: "Connexion à EditorLM. Cette opération peut prendre une minute.",
    es: "Conectando con EditorLM. Puede tardar un minuto.",
    ar: "جارٍ الاتصال بـ EditorLM. قد يستغرق ذلك دقيقة.",
    he: "מתחבר ל־EditorLM. הפעולה עשויה להימשך כדקה.",
  },
  noAdmin: {
    en: "The administrator dashboard could not open. Check that you’re signed in with an administrator account, then try again.",
    fr: "Impossible d’ouvrir le tableau de bord. Vérifiez que vous utilisez un compte administrateur, puis réessayez.",
    es: "No se pudo abrir el panel de administración. Compruebe que ha iniciado sesión con una cuenta de administrador e inténtelo de nuevo.",
    ar: "تعذّر فتح لوحة الإدارة. تأكد من تسجيل الدخول بحساب مسؤول ثم أعد المحاولة.",
    he: "לא ניתן לפתוח את לוח הבקרה כרגע. בדוק שהתחברת בחשבון מנהל ונסה שוב.",
  },
  noAccount: {
    en: "Your account could not open. Check that you’re signed in, then try My Account again.",
    fr: "Impossible d’ouvrir votre compte. Vérifiez votre connexion, puis choisissez de nouveau « Mon compte ».",
    es: "No se pudo abrir su cuenta. Compruebe que ha iniciado sesión y vuelva a seleccionar «Mi cuenta».",
    ar: "تعذّر فتح حسابك. تأكّد من تسجيل الدخول ثم اختر «حسابي» مجددًا.",
    he: "לא ניתן לפתוח את החשבון כרגע. בדוק שהתחברת ונסה שוב.",
  },
  browserConnected: {
    en: "Browser connected. Return to it to continue.",
    fr: "Le navigateur est connecté. Retournez-y pour continuer.",
    es: "Navegador conectado. Vuelva al navegador para continuar.",
    ar: "تم ربط المتصفّح. ارجع إليه للمتابعة.",
    he: "הדפדפן חובר. חזור אליו כדי להמשיך.",
  },
  linkExpired: {
    en: "This link is unavailable. Choose My Account again in the original EditorLM window.",
    fr: "Ce lien est indisponible. Dans la fenêtre EditorLM d’origine, choisissez de nouveau « Mon compte ».",
    es: "El enlace ya no está disponible. Vuelva a seleccionar «Mi cuenta» en la ventana original de EditorLM.",
    ar: "هذا الرابط غير متاح. اختر «حسابي» مجددًا في نافذة EditorLM الأصلية.",
    he: "הקישור אינו זמין. בחר שוב ׳החשבון שלי׳ בחלון EditorLM המקורי.",
  },
  connected: {
    en: "EditorLM account connected.",
    fr: "Votre compte EditorLM est connecté.",
    es: "Su cuenta de EditorLM está conectada.",
    ar: "تم ربط حساب EditorLM.",
    he: "חשבון EditorLM מחובר.",
  },
  signInAgain: {
    en: "Open the EditorLM window where you started sign-in, then choose Sign in again.",
    fr: "Revenez à la fenêtre EditorLM où vous avez commencé la connexion et sélectionnez à nouveau « Se connecter ».",
    es: "Vuelva a la ventana de EditorLM donde inició el proceso y seleccione «Iniciar sesión» de nuevo.",
    ar: "عُد إلى نافذة EditorLM التي بدأت فيها تسجيل الدخول، ثم اختر «تسجيل الدخول» مجددًا.",
    he: "חזור לחלון EditorLM שבו התחלת את הכניסה ובחר שוב בהתחברות.",
  },
  verifyConnection: {
    en: "EditorLM could not verify your account. Check your connection and reopen the EditorLM panel.",
    fr: "EditorLM n’a pas pu vérifier votre compte. Vérifiez votre connexion et rouvrez le volet EditorLM.",
    es: "EditorLM no pudo verificar su cuenta. Compruebe la conexión y vuelva a abrir el panel de EditorLM.",
    ar: "تعذّر على EditorLM التحقّق من حسابك. تحقّق من الاتصال ثم أعد فتح لوحة EditorLM.",
    he: "לא ניתן לבדוק את מצב החשבון ב־EditorLM. בדקו את החיבור ופתחו שוב את חלונית EditorLM.",
  },
  saveFailed: {
    en: "Could not save your choice. Try again.",
    fr: "Impossible d’enregistrer votre choix. Réessayez.",
    es: "No se pudo guardar su elección. Vuelva a intentarlo.",
    ar: "تعذّر حفظ اختيارك. أعد المحاولة.",
    he: "לא ניתן לשמור את הבחירה. נסו שוב.",
  },
  signingOut: {
    en: "Signing out of EditorLM…",
    fr: "Déconnexion d’EditorLM…",
    es: "Cerrando sesión en EditorLM…",
    ar: "جارٍ تسجيل الخروج من EditorLM…",
    he: "מתנתקים מ־EditorLM…",
  },
  signedOut: {
    en: "Signed out of EditorLM. Enter another email to change accounts. Local projects were kept.",
    fr: "Vous avez quitté votre compte EditorLM. Saisissez une autre adresse e-mail pour changer de compte. Vos projets locaux ont été conservés.",
    es: "Se cerró la sesión de EditorLM. Para cambiar de cuenta, introduzca otro correo electrónico. Los proyectos locales se han conservado.",
    ar: "تم تسجيل الخروج من EditorLM. أدخل بريدًا إلكترونيًا آخر لتبديل الحساب. بقيت مشاريعك المحلية محفوظة.",
    he: "התנתקת מ־EditorLM. כדי לעבור לחשבון אחר, יש להזין כתובת דוא״ל אחרת. הפרויקטים המקומיים נשמרו.",
  },
  signOutPage: {
    en: "Signed out of EditorLM, but the sign-in page could not open. Run EditorLM: Open Setup from the Command Palette. Local projects were kept.",
    fr: "Vous avez quitté votre compte EditorLM. La page de connexion n’a pas pu s’ouvrir. Dans la palette de commandes, exécutez EditorLM: Open Setup. Vos projets locaux ont été conservés.",
    es: "Se cerró la sesión de EditorLM. No se pudo abrir la página de inicio de sesión. Ejecute EditorLM: Open Setup desde la paleta de comandos. Se han conservado sus proyectos locales.",
    ar: "تم تسجيل الخروج من EditorLM وتعذّر فتح صفحة تسجيل الدخول. نفّذ الأمر \u2066EditorLM: Open Setup\u2069 من لوحة الأوامر. بقيت مشاريعك المحلية محفوظة.",
    he: "התנתקת מ־EditorLM, אך עמוד הכניסה לא נפתח. יש להפעיל את הפקודה \u2066EditorLM: Open Setup\u2069 מלוח הפקודות. הפרויקטים המקומיים נשמרו.",
  },
  signOutBusy: {
    en: "EditorLM could not finish signing out because another account operation is busy. Wait briefly, then click Sign out or change account again.",
    fr: "Une autre opération est en cours sur votre compte. Patientez un instant, puis réessayez de vous déconnecter ou de changer de compte.",
    es: "Hay otra operación en curso en su cuenta. Espere un momento y vuelva a intentar cerrar la sesión o cambiar de cuenta.",
    ar: "توجد عملية أخرى قيد التنفيذ في حسابك. انتظر قليلًا ثم أعد محاولة تسجيل الخروج أو تبديل الحساب.",
    he: "מתבצעת פעולה אחרת בחשבון. יש להמתין מעט ולנסות שוב להתנתק או להחליף חשבון.",
  },
  signOutFailed: {
    en: "EditorLM could not finish signing out. Please try again. If this continues, reload the VS Code window and retry. No account or project was deleted.",
    fr: "La déconnexion a échoué. Réessayez. Si le problème persiste, rechargez la fenêtre de l’éditeur et réessayez. Aucun compte ni projet n’a été supprimé.",
    es: "No se pudo cerrar la sesión. Si el problema persiste, vuelva a cargar la ventana del editor e inténtelo de nuevo. No se ha eliminado ninguna cuenta ni proyecto.",
    ar: "تعذّر تسجيل الخروج. حاول مجددًا. إذا استمرّت المشكلة، فأعد تحميل نافذة المحرّر ثم أعد المحاولة. لم يُحذف أي حساب أو مشروع.",
    he: "ההתנתקות לא הושלמה. יש לנסות שוב. אם הבעיה נמשכת, יש לטעון מחדש את חלון העורך ולנסות שוב. לא נמחקו חשבונות או פרויקטים.",
  },
  chooseFolder: {
    en: "Choose an existing project folder or create a new folder",
    fr: "Choisissez un dossier de projet existant ou créez un dossier",
    es: "Elija una carpeta de proyecto existente o cree una nueva",
    ar: "اختر مجلد مشروع موجودًا أو أنشئ مجلدًا جديدًا",
    he: "בחר תיקיית פרויקט קיימת או צור תיקייה חדשה",
  },
  openFolder: {
    en: "Open project folder",
    fr: "Ouvrir le dossier du projet",
    es: "Abrir carpeta del proyecto",
    ar: "فتح مجلد المشروع",
    he: "פתח תיקיית פרויקט",
  },
  trustFolder: {
    en: "To start your assistants in the folder \"{folder}\", choose Trust if you recognize it.",
    fr: "Pour utiliser vos assistants dans le dossier « {folder} », sélectionnez Trust si vous reconnaissez ce dossier.",
    es: "Para iniciar los asistentes en la carpeta «{folder}», elija Trust si reconoce la carpeta.",
    ar: "لتشغيل المساعدين في المجلد «{folder}»، اختر Trust إذا كنت تعرف هذا المجلد.",
    he: "כדי להפעיל את הסוכנים בתיקייה ״{folder}״, בחר Trust אם אתה מזהה אותה.",
  },
  trustNeeded: {
    en: "Setup is waiting for folder trust. Open the trust settings and choose Trust if you trust the folder.",
    fr: "La configuration est en attente. Si vous faites confiance à ce dossier, ouvrez les paramètres de confiance et choisissez Trust.",
    es: "La configuración está en espera. Si confía en la carpeta, abra las opciones de confianza y seleccione Trust.",
    ar: "يتطلّب الإعداد تأكيد الثقة بالمجلد. افتح إعدادات الثقة واختر Trust إذا كنت تثق بهذا المجلد.",
    he: "ההגדרה ממתינה לאישור אמון בתיקייה. יש לפתוח את הגדרות האמון ולבחור Trust אם התיקייה מהימנה.",
  },
  installing: { en: "Installing", fr: "Installation de", es: "Instalando", ar: "جارٍ تثبيت", he: "התקנת" },
  extracting: { en: "Extracting", fr: "Extraction de", es: "Extrayendo", ar: "جارٍ استخراج", he: "חילוץ" },
  downloading: { en: "Downloading", fr: "Téléchargement de", es: "Descargando", ar: "جارٍ تنزيل", he: "הורדת" },
  installName: {
    en: "Assistant installation",
    fr: "Installation des assistants",
    es: "Instalación de asistentes",
    ar: "تثبيت المساعدين",
    he: "התקנת סוכנים",
  },
  installInfo: {
    en: "You can keep working. Click for installation details.",
    fr: "Vous pouvez continuer votre travail. Cliquez pour afficher les détails de l’installation.",
    es: "Puede seguir trabajando. Haga clic para ver los detalles de la instalación.",
    ar: "يمكنك مواصلة العمل. انقر لعرض تفاصيل التثبيت.",
    he: "אפשר לעבוד בזמן ההתקנה. לחצו לפרטים.",
  },
  installInterrupted: {
    en: "Installation did not finish. Click to retry.",
    fr: "L’installation est incomplète. Cliquez pour réessayer.",
    es: "No se completó la instalación. Haga clic para volver a intentarlo.",
    ar: "لم يكتمل التثبيت. انقر لإعادة المحاولة.",
    he: "ההתקנה לא הסתיימה. לחצו לניסיון נוסף.",
  },
  retry: { en: "Try again", fr: "Réessayer", es: "Reintentar", ar: "إعادة المحاولة", he: "בדיקה חוזרת" },
  retryRegistration: {
    en: "{agent} could not start. If Enable is shown, select it. Then reload if prompted, or choose Try again.",
    fr: "Impossible de démarrer {agent}. Si le bouton Enable s’affiche, cliquez dessus. Choisissez Reload si vous y êtes invité, ou cliquez sur « Réessayer ».",
    es: "No se pudo iniciar {agent}. Si ve Enable, selecciónelo. Elija Reload si se le solicita o seleccione «Reintentar».",
    ar: "تعذّر تشغيل {agent}. إذا ظهر الزر Enable فاختره. اختر Reload عند الطلب أو اضغط على «إعادة المحاولة».",
    he: "טעינת {agent} נעצרה. אם מופיע Enable, יש ללחוץ עליו. לאחר מכן בחרו Reload אם התבקש, או בדיקה חוזרת.",
  },
  viewInstallation: { en: "View installation", fr: "Voir l’installation", es: "Ver instalación", ar: "عرض التثبيت", he: "פתיחת מסך ההתקנה" },
  agentsFailed: {
    en: "Assistant installation did not finish.",
    fr: "L’installation des assistants est incomplète.",
    es: "No se completó la instalación de los asistentes.",
    ar: "لم يكتمل تثبيت المساعدين.",
    he: "התקנת הסוכנים לא הושלמה.",
  },
  reload: { en: "Reload now", fr: "Recharger maintenant", es: "Volver a cargar ahora", ar: "إعادة التحميل الآن", he: "טעינה מחדש" },
  codexConnection: {
    en: "The connection to Codex has changed. Reload {product} when you’re ready to use the updated tools.",
    fr: "La connexion à Codex a changé. Rechargez {product} dès que vous souhaitez utiliser les outils mis à jour.",
    es: "Ha cambiado la conexión con Codex. Vuelva a cargar {product} cuando desee usar las herramientas actualizadas.",
    ar: "تغيّر الاتصال بـ Codex. أعد تحميل {product} عندما تكون مستعدًا لاستخدام الأدوات المحدّثة.",
    he: "החיבור של Codex לכלי העריכה השתנה. כדי להפעיל את החיבור החדש, טען את {product} מחדש כשתסיים לעבוד.",
  },
} satisfies MessageTable;

export function desktopText(locale: string, key: keyof typeof desktopMessages,
  params?: Readonly<Record<string, string | number>>): string {
  return message(desktopMessages, locale, key, params);
}

export function isolatedName(value: string): string {
  return "\u2068" + value + "\u2069";
}

export function updateOffer(locale: string, status: {availableVersion: string; sizeMB?: number;
  unsigned?: boolean; installerReady?: boolean}, platform: string) {
  const version = direction(locale) === "rtl" ? isolatedName(status.availableVersion) : status.availableVersion;
  const size = status.sizeMB ? " (" + status.sizeMB.toLocaleString(locale) + " MB)" : "";
  const warning = platform === "win32" && status.unsigned ? " " + desktopText(locale, "unsigned") : "";
  return {
    title: desktopText(locale, "updateTitle", {version}) + size + "." + warning,
    action: desktopText(locale, status.installerReady ? "openInstaller" : "download"),
    later: desktopText(locale, "later"),
  };
}
