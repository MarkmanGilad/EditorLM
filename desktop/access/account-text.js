'use strict';
// The launcher and its sandboxed page use the same local message keys.
// Keep task names as stable IDs until display, including while the language changes.
(function (languages) {
  const messages = {
    language: {en:'Language for this screen', he:'שפת מסך הפתיחה', fr:'Langue de cet écran', es:'Idioma de esta pantalla', ar:'لغة هذه الشاشة'},
    languageTemporary: {
      en:'The language could only be changed for this session.',
      he:'לא ניתן לשמור את השפה לפתיחה הבאה.',
      fr:'Ce choix de langue ne vaut que pour cette session.',
      es:'Solo se pudo cambiar el idioma para esta sesión.',
      ar:'تعذّر حفظ اللغة للجلسة التالية.'
    },
    steps: {en:'Startup steps', he:'שלבי הפתיחה', fr:'Étapes du démarrage', es:'Pasos de inicio', ar:'خطوات بدء التشغيل'},
    stepSignIn: {en:'Sign in', he:'כניסה', fr:'Connexion', es:'Acceso', ar:'تسجيل الدخول'},
    stepPlan: {en:'Subscription', he:'אימות מנוי', fr:'Abonnement', es:'Suscripción', ar:'الاشتراك'},
    stepEditor: {en:'Editor', he:'פתיחת העורך', fr:'Éditeur', es:'Editor', ar:'المحرّر'},
    note: {
      en:'The editor and chat will open automatically.', he:'העורך וחלון השיחה ייפתחו אוטומטית.',
      fr:'L’éditeur et la discussion s’ouvriront automatiquement.',
      es:'El editor y el chat se abrirán automáticamente.', ar:'سيُفتح المحرّر ونافذة الدردشة تلقائيًا.'
    },
    reassure: {
      en:'Your documents are safe on this computer. Renew your subscription to reopen the editor.',
      he:'המסמכים שלך שמורים במחשב ולא נפגעו. אחרי חידוש המנוי העורך ייפתח מיד.',
      fr:'Vos documents restent sur cet ordinateur. Renouvelez votre abonnement pour rouvrir l’éditeur.',
      es:'Los documentos siguen en este equipo. Renueve la suscripción para volver a abrir el editor.',
      ar:'مستنداتك محفوظة على هذا الجهاز. جدّد اشتراكك لإعادة فتح المحرّر.'
    },
    firstAgent: {
      en:'Which assistant would you like to start with?', he:'עם מי להתחיל?', fr:'Avec quel assistant commencer ?',
      es:'¿Con qué asistente quiere empezar?', ar:'بأي مساعد تريد أن تبدأ؟'
    },
    assistants: {
      en:'Choose one or more assistants. You can add more in Settings.',
      he:'סמנו סוכן אחד או יותר. אפשר להוסיף בהגדרות.',
      fr:'Choisissez au moins un assistant. Vous pourrez en ajouter dans les paramètres.',
      es:'Elija uno o más asistentes. Puede añadir otros en Configuración.',
      ar:'اختر مساعدًا واحدًا أو أكثر. يمكنك إضافة المزيد في الإعدادات.'
    },
    tasks: {en:'Components', he:'רכיבים', fr:'Composants', es:'Componentes', ar:'المكوّنات'},
    login: {en:'Sign in via browser', he:'כניסה דרך הדפדפן', fr:'Se connecter dans le navigateur', es:'Iniciar sesión en el navegador', ar:'تسجيل الدخول عبر المتصفّح'},
    reopen: {en:'Reopen sign-in page', he:'פתיחת דף הכניסה מחדש', fr:'Rouvrir la page de connexion', es:'Volver a abrir la página de acceso', ar:'إعادة فتح صفحة تسجيل الدخول'},
    signInAgain: {en:'Try signing in again', he:'ניסיון כניסה נוסף', fr:'Réessayer la connexion', es:'Volver a iniciar sesión', ar:'إعادة محاولة تسجيل الدخول'},
    confirm: {en:'Confirm and continue', he:'אישור והמשך', fr:'Confirmer et continuer', es:'Confirmar y continuar', ar:'تأكيد ومتابعة'},
    retry: {en:'Try again', he:'נסה שוב', fr:'Réessayer', es:'Reintentar', ar:'إعادة المحاولة'},
    retryOpen: {en:'Reopen and try again', he:'פתיחה מחדש וניסיון נוסף', fr:'Rouvrir et réessayer', es:'Volver a abrir e intentarlo de nuevo', ar:'إعادة الفتح والمحاولة مجددًا'},
    checkAgain: {en:'Check again', he:'בדיקה חוזרת', fr:'Vérifier à nouveau', es:'Volver a comprobar', ar:'إعادة التحقّق'},
    retrySave: {en:'Retry saving', he:'ניסיון שמירה נוסף', fr:'Réessayer d’enregistrer', es:'Volver a guardar', ar:'إعادة محاولة الحفظ'},
    manage: {en:'Manage subscription', he:'ניהול וחידוש מנוי', fr:'Gérer l’abonnement', es:'Gestionar la suscripción', ar:'إدارة الاشتراك وتجديده'},
    renew: {en:'Renew subscription', he:'חידוש מנוי', fr:'Renouveler l’abonnement', es:'Renovar la suscripción', ar:'تجديد الاشتراك'},
    report: {en:'Report a problem', he:'דיווח על תקלה', fr:'Signaler un problème', es:'Informar de un problema', ar:'الإبلاغ عن مشكلة'},
    englishNotice: {en:'Setup details in English', he:'פרטי ההקמה באנגלית', fr:'Détails de la configuration en anglais', es:'Información de configuración en inglés', ar:'تفاصيل الإعداد باللغة الإنجليزية'},
    // Headings mirror the existing state machine. No locale change triggers an action.
    initial: {en:'Welcome', he:'ברוכים הבאים', fr:'Bienvenue', es:'Le damos la bienvenida', ar:'مرحبًا بك'},
    openingBrowser: {en:'Opening your browser', he:'פותחים את הדפדפן', fr:'Ouverture du navigateur', es:'Abriendo el navegador', ar:'جارٍ فتح المتصفّح'},
    browser: {en:'Use your browser to sign in', he:'ממתינים לכניסה בדפדפן', fr:'Connexion dans le navigateur', es:'Acceda desde el navegador', ar:'سجّل الدخول عبر المتصفّح'},
    loginFailed: {en:'Sign-in incomplete', he:'הכניסה לא הושלמה', fr:'Connexion inachevée', es:'No se completó el acceso', ar:'لم يكتمل تسجيل الدخول'},
    preparing: {en:'Preparing the editor', he:'מכינים את העורך', fr:'Préparation de l’éditeur', es:'Preparando el editor', ar:'جارٍ تجهيز المحرّر'},
    prepareFailed: {en:'Installation stopped', he:'ההתקנה נעצרה', fr:'Installation interrompue', es:'Instalación interrumpida', ar:'توقّف التثبيت'},
    workspaceFailed: {en:'Project setup pending', he:'הכנת הפרויקט ממתינה', fr:'Préparation du projet en attente', es:'Preparación del proyecto pendiente', ar:'إعداد المشروع قيد الانتظار'},
    checking: {en:'Checking your subscription', he:'מאמתים את המנוי', fr:'Vérification de l’abonnement', es:'Comprobando la suscripción', ar:'جارٍ التحقّق من الاشتراك'},
    subscription: {en:'Subscription inactive', he:'המנוי אינו פעיל', fr:'Abonnement inactif', es:'Suscripción inactiva', ar:'الاشتراك غير نشط'},
    signIn: {en:'Sign in again', he:'נדרשת כניסה מחדש', fr:'Reconnectez-vous', es:'Vuelva a iniciar sesión', ar:'سجّل الدخول مجددًا'},
    unavailable: {en:'Account connection incomplete', he:'החיבור לחשבון לא הושלם', fr:'Connexion au compte inachevée', es:'No se pudo conectar la cuenta', ar:'لم يكتمل ربط الحساب'},
    starterConsent: {en:'One-time confirmation', he:'אישור חד־פעמי', fr:'Confirmation unique', es:'Confirmación única', ar:'تأكيد لمرة واحدة'},
    saving: {en:'Saving your work', he:'שומרים את העבודה', fr:'Enregistrement en cours', es:'Guardando el trabajo', ar:'جارٍ حفظ عملك'},
    saveFailed: {en:'Save pending', he:'השמירה ממתינה', fr:'Enregistrement en attente', es:'Guardado pendiente', ar:'الحفظ قيد الانتظار'},
    failed: {en:'Action incomplete', he:'הפעולה לא הושלמה', fr:'Action inachevée', es:'No se completó la acción', ar:'لم تكتمل العملية'},
    // The secondary column is optional in small windows.
    tagline: {
      en:'Write from your sources, with your assistant, on your computer.',
      he:'כתיבה מבוססת מקורות, עם הסוכן שלך, על המחשב שלך.',
      fr:'Rédigez à partir de vos sources, avec votre assistant, sur votre ordinateur.',
      es:'Escriba a partir de sus fuentes, con su asistente, en su equipo.',
      ar:'اكتب بالاستناد إلى مصادرك، مع مساعدك، على جهازك.'
    },
    local: {en:'Your work stays on your computer.', he:'העבודה שלך נשמרת תמיד במחשב שלך.', fr:'Vos documents restent sur votre ordinateur.', es:'Sus documentos se guardan en su equipo.', ar:'يبقى عملك محفوظًا على جهازك.'},
    waitHere: {en:'Please wait. No action is needed.', he:'אפשר להמתין. אין צורך ללחוץ על דבר.', fr:'Veuillez patienter. Aucune action n’est requise.', es:'Espere un momento. No hace falta hacer nada.', ar:'يُرجى الانتظار. لا يلزم اتخاذ أي إجراء.'},
    browserHint: {
      en:'If the browser did not open or sign-in was interrupted, reopen the sign-in page.',
      he:'אם הדפדפן לא נפתח או שהכניסה נקטעה, אפשר לפתוח את דף הכניסה שוב.',
      fr:'Si le navigateur ne s’ouvre pas ou si la connexion est interrompue, rouvrez la page de connexion.',
      es:'Si no se abre el navegador o se interrumpe el acceso, vuelva a abrir la página de inicio de sesión.',
      ar:'إذا لم يفتح المتصفّح أو انقطع الاتصال، أعد فتح صفحة تسجيل الدخول.'
    },
    prepareHint: {
      en:'Installed components are kept. Try again to finish the remaining steps.',
      he:'הרכיבים שכבר הותקנו נשמרו. לחיצה על ״נסה שוב״ משלימה רק את החסר.',
      fr:'Les composants déjà installés sont conservés. Réessayez pour terminer.',
      es:'Se conservan los componentes instalados. Reintente para completar lo que falta.',
      ar:'بقيت المكوّنات المثبّتة محفوظة. أعد المحاولة لاستكمال ما ينقص.'
    },
    workspaceHint: {
      en:'You can wait or reopen the editor and try again.', he:'אפשר להמשיך להמתין, או ללחוץ כדי לפתוח מחדש ולנסות שוב.',
      fr:'Patientez ou rouvrez l’éditeur pour réessayer.', es:'Puede esperar o volver a abrir el editor para reintentar.', ar:'يمكنك الانتظار أو إعادة فتح المحرّر والمحاولة مجددًا.'
    },
    starterHint: {en:'Confirm once to set up your project.', he:'נדרש אישור אחד כדי להכין את הפרויקט.', fr:'Confirmez une fois pour préparer le projet.', es:'Confirme una vez para preparar el proyecto.', ar:'يلزم التأكيد مرة واحدة لإعداد المشروع.'},
    unavailableHint: {
      en:'Your documents are on this computer. Check again when you are back online.',
      he:'המסמכים שלך שמורים במחשב. אפשר לבדוק שוב כשהחיבור יחזור.',
      fr:'Vos documents sont sur cet ordinateur. Réessayez une fois la connexion rétablie.',
      es:'Los documentos están en este equipo. Vuelva a comprobarlo cuando recupere la conexión.',
      ar:'مستنداتك محفوظة على هذا الجهاز. أعد التحقّق عند عودة الاتصال.'
    },
    failedHint: {en:'Your documents are on this computer. You can try again.', he:'המסמכים שלך שמורים במחשב. אפשר לנסות שוב.', fr:'Vos documents sont sur cet ordinateur. Vous pouvez réessayer.', es:'Sus documentos están en este equipo. Puede reintentarlo.', ar:'مستنداتك محفوظة على هذا الجهاز. يمكنك إعادة المحاولة.'},
    // The sign-in page has its own language selector.
    welcome: {
      en:'Use your browser to sign in. The editor will open here after we verify your subscription.',
      he:'הכניסה לחשבון מתבצעת בדפדפן. לאחר אימות המנוי ייפתח העורך במחשב הזה.',
      fr:'Connectez-vous dans votre navigateur. L’éditeur s’ouvrira ici après vérification de votre abonnement.',
      es:'Inicie sesión en el navegador. El editor se abrirá aquí cuando verifiquemos su suscripción.',
      ar:'سجّل الدخول في المتصفّح. سيُفتح المحرّر هنا بعد التحقّق من اشتراكك.'
    },
    opening: {
      en:'Your browser will open the EditorLM sign-in page. You can change the language there.',
      he:'דף הכניסה ל־EditorLM ייפתח בדפדפן. אפשר לשנות את השפה בראש הדף.',
      fr:'La page de connexion à EditorLM s’ouvrira dans votre navigateur. Vous pourrez y changer de langue.',
      es:'Se abrirá la página de acceso a EditorLM en el navegador. Allí puede cambiar el idioma.',
      ar:'ستُفتح صفحة تسجيل الدخول إلى EditorLM في المتصفّح. يمكنك تغيير اللغة في أعلى الصفحة.'
    },
    verifyWindow: {
      en:'Check that the browser shows window {window}. Confirm the account and allow the browser to open EditorLM if prompted.',
      he:'ודאו שמזהה החלון בדפדפן הוא {window}. אשרו את החשבון ואם תתבקשו, אפשרו לדפדפן לפתוח את EditorLM.',
      fr:'Vérifiez que le navigateur affiche la fenêtre {window}. Confirmez le compte et autorisez l’ouverture d’EditorLM si nécessaire.',
      es:'Compruebe que el navegador muestre la ventana {window}. Confirme la cuenta y permita abrir EditorLM si se le solicita.',
      ar:'تحقّق من أنّ معرّف النافذة في المتصفّح هو {window}. أكّد الحساب واسمح للمتصفّح بفتح EditorLM إذا طُلب منك ذلك.'
    },
    cannotConnect: {
      en:'Could not reach the sign-in page. Check your internet connection and try again.',
      he:'לא הצלחנו להגיע לדף הכניסה. בדוק את החיבור לאינטרנט ונסה שוב.',
      fr:'La page de connexion est inaccessible. Vérifiez votre connexion Internet et réessayez.',
      es:'No se pudo abrir la página de acceso. Compruebe la conexión a internet y vuelva a intentarlo.',
      ar:'تعذّر الوصول إلى صفحة تسجيل الدخول. تحقّق من اتصالك بالإنترنت وأعد المحاولة.'
    },
    noBrowser: {
      en:'Your browser did not open. Check your default browser setting and try again.',
      he:'הדפדפן לא נפתח. ודא שמוגדר דפדפן ברירת מחדל במחשב ונסה שוב.',
      fr:'Le navigateur ne s’est pas ouvert. Vérifiez le navigateur par défaut et réessayez.',
      es:'No se abrió el navegador. Compruebe que haya un navegador predeterminado y vuelva a intentarlo.',
      ar:'لم يفتح المتصفّح. تحقّق من إعداد المتصفّح الافتراضي وأعد المحاولة.'
    },
    secureStorage: {
      en:'Secure storage is unavailable. Try again or report a problem.',
      he:'האחסון המאובטח של המחשב אינו זמין. נסה שוב או שלח דוח תקלה.',
      fr:'Le stockage sécurisé est indisponible. Réessayez ou signalez le problème.',
      es:'El almacenamiento seguro no está disponible. Reinténtelo o informe del problema.',
      ar:'التخزين الآمن غير متاح. أعد المحاولة أو أبلغ عن المشكلة.'
    },
    connectionLost: {
      en:'The account connection was interrupted. Check your internet connection and sign in again.',
      he:'החיבור לחשבון נקטע. בדוק את החיבור לאינטרנט ונסה להיכנס שוב.',
      fr:'La connexion au compte a été interrompue. Vérifiez votre accès à Internet et reconnectez-vous.',
      es:'Se interrumpió la conexión con la cuenta. Compruebe la conexión a internet y vuelva a iniciar sesión.',
      ar:'انقطع الاتصال بالحساب. تحقّق من اتصالك بالإنترنت وسجّل الدخول مجددًا.'
    },
    expired: {
      en:'The sign-in link expired. Reopen the sign-in page to continue.',
      he:'קישור הכניסה פג. אפשר לפתוח דף כניסה חדש ולהמשיך.',
      fr:'Le lien a expiré. Rouvrez la page de connexion pour continuer.',
      es:'El enlace ha caducado. Vuelva a abrir la página de acceso para continuar.',
      ar:'انتهت صلاحية الرابط. أعد فتح صفحة تسجيل الدخول للمتابعة.'
    },
    afterCheck: {
      en:'Your workspace will open on this computer after verification.',
      he:'לאחר האימות, סביבת העבודה תיפתח במחשב הזה.',
      fr:'Votre espace de travail s’ouvrira sur cet ordinateur après vérification.',
      es:'Tras la verificación, se abrirá el espacio de trabajo en este equipo.',
      ar:'ستُفتح مساحة العمل على هذا الجهاز بعد التحقّق.'
    },
    checkAccount: {
      en:'Checking your account and preparing the workspace…', he:'בודקים את החשבון ומכינים את סביבת העבודה…',
      fr:'Vérification du compte et préparation de l’espace de travail…', es:'Comprobando la cuenta y preparando el espacio de trabajo…', ar:'جارٍ التحقّق من حسابك وتجهيز مساحة العمل…'
    },
    noPlan: {
      en:'No active subscription. Renew it on the account site and check again.',
      he:'אין מנוי פעיל. אפשר לחדש אותו באתר החשבון ולבדוק שוב.',
      fr:'Aucun abonnement actif. Renouvelez votre abonnement sur le site de votre compte, puis réessayez.',
      es:'No hay una suscripción activa. Renuévela en la página de su cuenta y vuelva a comprobarlo.',
      ar:'لا يوجد اشتراك نشط. جدّد اشتراكك في صفحة حسابك ثم أعد التحقّق.'
    },
    reauthenticate: {
      en:'Verify your account again in the browser to open the workspace.',
      he:'כדי לפתוח את סביבת העבודה, יש לאמת שוב את החשבון בדפדפן.',
      fr:'Pour ouvrir votre espace de travail, reconnectez-vous dans le navigateur.',
      es:'Vuelva a verificar su cuenta en el navegador para abrir el espacio de trabajo.',
      ar:'لفتح مساحة العمل، تحقّق من حسابك مجددًا في المتصفّح.'
    },
    offline: {
      en:'The account service is unavailable. Check your connection and try again.',
      he:'שירות החשבון אינו זמין כרגע. בדוק את החיבור ונסה שוב.',
      fr:'Le service de compte est indisponible. Vérifiez votre connexion et réessayez.',
      es:'El servicio de cuentas no está disponible. Compruebe la conexión y vuelva a intentarlo.',
      ar:'خدمة الحساب غير متاحة الآن. تحقّق من الاتصال وأعد المحاولة.'
    },
    checkAgainNeeded: {
      en:'Verify your subscription again before opening the editor.',
      he:'נדרש אימות מנוי מחודש לפני הכניסה לעורך.',
      fr:'Vérifiez à nouveau votre abonnement avant d’ouvrir l’éditeur.',
      es:'Vuelva a verificar la suscripción antes de abrir el editor.',
      ar:'يجب التحقّق من الاشتراك مجددًا قبل فتح المحرّر.'
    },
    oneTime: {
      en:'Confirm once to set up the workspace on this computer.',
      he:'כדי להכין את סביבת העבודה במחשב הזה, נדרש אישור חד־פעמי.',
      fr:'Une confirmation unique est nécessaire pour configurer cet ordinateur.',
      es:'Confirme una vez para preparar el espacio de trabajo en este equipo.',
      ar:'يلزم التأكيد مرة واحدة لتجهيز مساحة العمل على هذا الجهاز.'
    },
    actionFailed: {en:'The action failed. Try again.', he:'הפעולה נכשלה. אפשר לנסות שוב.', fr:'L’action a échoué. Réessayez.', es:'La acción ha fallado. Vuelva a intentarlo.', ar:'تعذّر إتمام العملية. أعد المحاولة.'},
    chooseFile: {
      en:'If a save dialog opens, select where to save your document.',
      he:'אם תופיע בקשת שמירה, יש לבחור היכן לשמור את המסמך.',
      fr:'Si une fenêtre d’enregistrement s’ouvre, choisissez où enregistrer le document.',
      es:'Si aparece un aviso de guardado, elija dónde guardar el documento.',
      ar:'إذا ظهرت نافذة الحفظ، اختر مكان حفظ المستند.'
    },
    savePending: {
      en:'Saving did not finish. Your edits remain open. Try saving again or renew your subscription to return to the document.',
      he:'השמירה לא הושלמה. העריכות נשארו פתוחות. אפשר לנסות לשמור שוב או לחדש את המנוי ולחזור למסמך.',
      fr:'L’enregistrement est incomplet. Vos modifications restent ouvertes. Réessayez ou renouvelez l’abonnement pour revenir au document.',
      es:'No se completó el guardado. Los cambios siguen abiertos. Vuelva a guardar o renueve la suscripción para regresar al documento.',
      ar:'لم يكتمل الحفظ. ما زالت تعديلاتك مفتوحة. أعد المحاولة أو جدّد اشتراكك للعودة إلى المستند.'
    },
    closePending: {
      en:'The editor has not closed yet. Try again or renew your subscription.',
      he:'סגירת העורך ממתינה. אפשר לנסות שוב או לחדש את המנוי.',
      fr:'L’éditeur ne s’est pas fermé. Réessayez ou renouvelez votre abonnement.',
      es:'El editor aún no se ha cerrado. Vuelva a intentarlo o renueve la suscripción.',
      ar:'لم يُغلق المحرّر بعد. أعد المحاولة أو جدّد الاشتراك.'
    },
    // Agent and component preparation. Percentage and file counts reflect measured progress.
    done: {en:'Ready', he:'מוכן', fr:'Prêt', es:'Listo', ar:'جاهز'},
    run: {en:'In progress', he:'בתהליך', fr:'En cours', es:'En curso', ar:'قيد التنفيذ'},
    wait: {en:'Waiting', he:'ממתין', fr:'En attente', es:'En espera', ar:'قيد الانتظار'},
    stopped: {en:'Stopped', he:'נעצר', fr:'Arrêté', es:'Detenido', ar:'متوقّف'},
    documentsTask: {en:'Document reading and OCR', he:'קריאת מסמכים וזיהוי טקסט', fr:'Lecture et OCR', es:'Lectura de documentos y OCR', ar:'قراءة المستندات والتعرّف على النصوص'},
    editorTask: {en:'Opening the editor and chat', he:'פתיחת העורך וחלון השיחה', fr:'Ouverture de l’éditeur et du chat', es:'Apertura del editor y del chat', ar:'فتح المحرّر ونافذة الدردشة'},
    afterSetup: {en:'After setup', he:'בסיום ההכנה', fr:'Après préparation', es:'Tras la preparación', ar:'بعد الإعداد'},
    inBackground: {en:'In background', he:'יותקן ברקע', fr:'En arrière-plan', es:'En segundo plano', ar:'في الخلفية'},
    openingChat: {en:'Opening chat', he:'פותחים שיחה', fr:'Ouverture du chat', es:'Abriendo chat', ar:'جارٍ فتح الدردشة'},
    installed: {en:'Installed', he:'מותקן', fr:'Installé', es:'Instalado', ar:'مثبّت'},
    checkingFiles: {en:'Verifying', he:'בודק', fr:'Vérification', es:'Verificando', ar:'جارٍ التحقّق'},
    downloading: {en:'Downloading', he:'מוריד', fr:'Téléchargement', es:'Descargando', ar:'جارٍ التنزيل'},
    retrying: {en:'Retrying', he:'מנסה שוב', fr:'Nouvel essai', es:'Reintentando', ar:'إعادة المحاولة'},
    installing: {en:'Installing', he:'מתקין', fr:'Installation', es:'Instalando', ar:'جارٍ التثبيت'},
    connecting: {en:'Connecting', he:'מתחבר', fr:'Connexion', es:'Conectando', ar:'جارٍ الاتصال'},
    voice: {en:'Audio component', he:'רכיב הקול', fr:'Module audio', es:'Componente de audio', ar:'مكوّن الصوت'},
    voiceSetup: {en:'Preparing the Codex audio component.', he:'מכינים את רכיב הקול של \u2068Codex\u2069.', fr:'Préparation du module audio de Codex.', es:'Preparando el componente de audio de Codex.', ar:'جارٍ تجهيز مكوّن الصوت في Codex.'},
    loading: {en:'Checking installed components.', he:'בודקים את הרכיבים המותקנים.', fr:'Vérification des composants installés.', es:'Comprobando los componentes instalados.', ar:'جارٍ التحقّق من المكوّنات المثبّتة.'},
    openingEditor: {
      en:'Preparing your project. The editor will open when chat is ready.',
      he:'מכינים את הפרויקט. העורך ייפתח כשחלון השיחה יהיה מוכן.',
      fr:'Préparation du projet. L’éditeur s’ouvrira dès que la discussion sera prête.',
      es:'Preparando el proyecto. El editor se abrirá cuando el chat esté listo.',
      ar:'جارٍ تجهيز المشروع. سيُفتح المحرّر عند جاهزية نافذة الدردشة.'
    },
    chatStarting: {
      en:'Opening chat. No action is needed.', he:'פותחים את חלון השיחה. אין צורך ללחוץ על דבר.',
      fr:'Ouverture du chat. Aucune action n’est requise.', es:'Abriendo el chat. No hace falta hacer nada.', ar:'جارٍ فتح الدردشة. لا يلزم اتخاذ أي إجراء.'
    },
    delayed: {
      en:'Setup is still in progress. You can wait or reopen EditorLM and try again.',
      he:'ההכנה עדיין לא הסתיימה. אפשר להמשיך להמתין. אם אין התקדמות, הכפתור יפתח מחדש את EditorLM וינסה שוב.',
      fr:'La préparation continue. Patientez ou rouvrez EditorLM pour réessayer.',
      es:'La preparación continúa. Puede esperar o volver a abrir EditorLM para reintentar.',
      ar:'ما زال الإعداد جاريًا. يمكنك الانتظار أو إعادة فتح EditorLM والمحاولة مجددًا.'
    },
    incomplete: {
      en:'The editor could not find all required components. Reopen it to try again.',
      he:'העורך לא זיהה את כל הרכיבים הדרושים. אפשר לפתוח אותו מחדש כדי לנסות שוב.',
      fr:'L’éditeur n’a pas trouvé tous les composants nécessaires. Rouvrez-le pour réessayer.',
      es:'El editor no encontró todos los componentes necesarios. Vuelva a abrirlo para reintentar.',
      ar:'تعذّر على المحرّر العثور على جميع المكوّنات المطلوبة. أعد فتحه للمحاولة مجددًا.'
    },
    setupStopped: {
      en:'Workspace setup stopped. Reopen EditorLM to try again.',
      he:'הכנת סביבת העבודה נעצרה. אפשר לפתוח מחדש את EditorLM כדי לנסות שוב.',
      fr:'La préparation de l’espace de travail s’est arrêtée. Rouvrez EditorLM pour réessayer.',
      es:'Se interrumpió la preparación del espacio de trabajo. Vuelva a abrir EditorLM para reintentar.',
      ar:'توقّف إعداد مساحة العمل. أعد فتح EditorLM للمحاولة مجددًا.'
    },
    download: {en:'Downloading {name}', he:'מוריד את {name}', fr:'Téléchargement de {name}', es:'Descargando {name}', ar:'جارٍ تنزيل {name}'},
    downloadWithProgress: {en:'Downloading {name} · {progress}', he:'מוריד את {name} · {progress}', fr:'Téléchargement de {name} · {progress}', es:'Descargando {name} · {progress}', ar:'جارٍ تنزيل {name} · {progress}'},
    interrupted: {
      en:'The download of {name} was interrupted. Retrying automatically.',
      he:'הורדת {name} נקטעה. מנסים שוב אוטומטית.',
      fr:'Téléchargement de {name} interrompu. Nouvel essai automatique.',
      es:'Se interrumpió la descarga de {name}. Se reintentará automáticamente.',
      ar:'انقطع تنزيل {name}. ستُعاد المحاولة تلقائيًا.'
    },
    verifyFiles: {en:'Verifying installation files for {name}', he:'בודקים את קובצי ההתקנה של {name}', fr:'Vérification des fichiers de {name}', es:'Comprobando los archivos de instalación de {name}', ar:'جارٍ التحقّق من ملفات تثبيت {name}'},
    extract: {en:'Extracting {name} · Files so far: {count}', he:'חילוץ {name} · קבצים שחולצו עד כה: {count}', fr:'Extraction de {name} · Fichiers extraits : {count}', es:'Extrayendo {name} · Archivos extraídos: {count}', ar:'جارٍ استخراج {name} · عدد الملفات المستخرجة حتى الآن: {count}'},
    install: {en:'Installing {name}', he:'מתקין את {name}', fr:'Installation de {name}', es:'Instalando {name}', ar:'جارٍ تثبيت {name}'},
    connect: {en:'Connecting to the extension store for {name}', he:'מתחבר לחנות ההרחבות כדי להוריד את {name}', fr:'Connexion au catalogue pour télécharger {name}', es:'Conectando con la tienda de extensiones para descargar {name}', ar:'جارٍ الاتصال بمتجر الإضافات لتنزيل {name}'},
    ready: {en:'{name} is ready', he:'הסוכן {name} מוכן', fr:'{name} est prêt', es:'{name} está listo', ar:'أصبح {name} جاهزًا'},
    appDownload: {en:'Downloading the update · {percent}', he:'מורידים עדכון ליישום · {percent}', fr:'Téléchargement de la mise à jour · {percent}', es:'Descargando la actualización · {percent}', ar:'جارٍ تنزيل التحديث · {percent}'},
    appRetry: {en:'Download interrupted. Retrying automatically.', he:'ההורדה נקטעה. מנסים שוב אוטומטית.', fr:'Téléchargement interrompu. Nouvel essai automatique.', es:'Descarga interrumpida. Se reintentará automáticamente.', ar:'انقطع التنزيل. ستُعاد المحاولة تلقائيًا.'},
    appVerify: {en:'Verifying update files.', he:'בודקים את קובצי העדכון.', fr:'Vérification des fichiers de mise à jour.', es:'Comprobando los archivos de la actualización.', ar:'جارٍ التحقّق من ملفات التحديث.'},
    appVerified: {en:'Preparing update files.', he:'מכינים את קובצי העדכון.', fr:'Préparation des fichiers de mise à jour.', es:'Preparando los archivos de la actualización.', ar:'جارٍ تجهيز ملفات التحديث.'},
    appInstall: {en:'Installing the update · {count} of {total} files', he:'מתקינים את העדכון · {count} מתוך {total} קבצים', fr:'Installation de la mise à jour · {count} fichiers sur {total}', es:'Instalando la actualización · {count} de {total} archivos', ar:'جارٍ تثبيت التحديث · عدد الملفات: {count} من {total}'},
    appPrepare: {en:'Preparing the application update.', he:'מכינים את עדכון היישום.', fr:'Préparation de la mise à jour de l’application.', es:'Preparando la actualización de la aplicación.', ar:'جارٍ تجهيز تحديث التطبيق.'},
    // Fixed error classifications only. Never interpolate exception text.
    manifestInvalid: {
      en:'The assistant manifest is damaged. Try again. If the problem persists, report it.',
      he:'קובץ התיאור של הסוכן פגום. יש ללחוץ על ״נסה שוב״. אם הבעיה חוזרת, יש לשלוח דוח אבחון.',
      fr:'Le fichier de description de l’assistant est endommagé. Réessayez et signalez le problème s’il persiste.',
      es:'El archivo de descripción del asistente está dañado. Reinténtelo e informe del problema si persiste.',
      ar:'ملف وصف المساعد تالف. أعد المحاولة وأبلغ عن المشكلة إذا استمرّت.'
    },
    registryInvalid: {
      en:'The list of installed assistants is invalid. Try again after the update finishes.',
      he:'רשימת הסוכנים המותקנים אינה תקינה. יש ללחוץ על ״נסה שוב״ לאחר סיום העדכון.',
      fr:'La liste des assistants installés n’est pas valide. Réessayez après la mise à jour.',
      es:'La lista de asistentes instalados no es válida. Reinténtelo al terminar la actualización.',
      ar:'قائمة المساعدين المثبّتين غير صالحة. أعد المحاولة بعد انتهاء التحديث.'
    },
    copilotMissing: {
      en:'Built-in Copilot files are missing or damaged. Try again. If that fails, repair the EditorLM installation.',
      he:'הקבצים של Copilot המובנה חסרים או פגומים. אם ניסיון נוסף נכשל, יש לתקן את התקנת EditorLM.',
      fr:'Des fichiers de Copilot sont absents ou endommagés. Réessayez. En cas d’échec, réparez l’installation d’EditorLM.',
      es:'Faltan archivos de Copilot o están dañados. Si el problema persiste, repare la instalación de EditorLM.',
      ar:'ملفات Copilot المضمّنة تالفة أو مفقودة. إذا فشلت المحاولة مجددًا، أصلح تثبيت EditorLM.'
    },
    fileBusy: {
      en:'An installation file is in use. Wait a moment and try again.',
      he:'קובץ התקנה נמצא בשימוש. יש להמתין רגע וללחוץ על ״נסה שוב״.',
      fr:'Un fichier d’installation est en cours d’utilisation. Patientez et réessayez.',
      es:'Hay un archivo de instalación en uso. Espere un momento y vuelva a intentarlo.',
      ar:'أحد ملفات التثبيت قيد الاستخدام. انتظر قليلًا وأعد المحاولة.'
    },
    diskFull: {
      en:'There is not enough disk space. Free up space and try again.',
      he:'אין מספיק מקום בכונן. יש לפנות מקום וללחוץ על ״נסה שוב״.',
      fr:'Espace disque insuffisant. Libérez de l’espace et réessayez.',
      es:'No hay espacio suficiente en el disco. Libere espacio y reinténtelo.',
      ar:'لا توجد مساحة كافية على القرص. حرّر بعض المساحة وأعد المحاولة.'
    },
    writeDenied: {
      en:'The installation files could not be saved. Check write permissions and try again.',
      he:'אין הרשאה לשמור את קובצי ההתקנה. יש לבדוק את הרשאות הכתיבה ולנסות שוב.',
      fr:'Impossible d’enregistrer les fichiers d’installation. Vérifiez les droits d’écriture et réessayez.',
      es:'No se pudieron guardar los archivos de instalación. Compruebe los permisos de escritura y reinténtelo.',
      ar:'تعذّر حفظ ملفات التثبيت. تحقّق من أذونات الكتابة وأعد المحاولة.'
    },
    corruptFile: {
      en:'File verification failed. Try again to download a fresh copy.',
      he:'אימות קובץ ההתקנה נכשל. לחיצה על ״נסה שוב״ תוריד אותו מחדש.',
      fr:'La vérification du fichier a échoué. Réessayez pour le télécharger à nouveau.',
      es:'No se pudo verificar el archivo. Reinténtelo para volver a descargarlo.',
      ar:'فشل التحقّق من ملف التثبيت. أعد المحاولة لتنزيله مجددًا.'
    },
    noExtension: {
      en:'The extension store did not provide the file. Try again in a few minutes.',
      he:'חנות ההרחבות לא סיפקה את הקובץ. אפשר לנסות שוב בעוד כמה דקות.',
      fr:'Le catalogue d’extensions n’a pas fourni le fichier. Réessayez dans quelques minutes.',
      es:'La tienda de extensiones no proporcionó el archivo. Vuelva a intentarlo en unos minutos.',
      ar:'لم يوفّر متجر الإضافات الملف. أعد المحاولة بعد بضع دقائق.'
    },
    network: {
      en:'Download interrupted. Check your internet connection and try again.',
      he:'ההורדה נקטעה. יש לבדוק את החיבור לאינטרנט וללחוץ על ״נסה שוב״.',
      fr:'Téléchargement interrompu. Vérifiez votre connexion Internet et réessayez.',
      es:'Descarga interrumpida. Compruebe la conexión a internet y vuelva a intentarlo.',
      ar:'انقطع التنزيل. تحقّق من اتصالك بالإنترنت وأعد المحاولة.'
    },
    engineTimeout: {
      en:'The Codex startup check took too long. Try again to verify the installed files.',
      he:'בדיקת ההפעלה של Codex ארכה יותר מהצפוי. לחיצה על ״נסה שוב״ תבדוק את הקבצים שכבר הותקנו.',
      fr:'Le démarrage de Codex prend trop de temps. Réessayez pour vérifier les fichiers installés.',
      es:'Se agotó el tiempo de comprobación de inicio de Codex. Reinténtelo para verificar los archivos instalados.',
      ar:'استغرق فحص تشغيل Codex وقتًا أطول من المتوقّع. أعد المحاولة للتحقّق من الملفات المثبّتة.'
    },
    installTimeout: {
      en:'Assistant installation timed out. Try again.',
      he:'התקנת הסוכן לא הסתיימה בזמן. אפשר לנסות שוב.',
      fr:'Le délai d’installation de l’assistant est dépassé. Réessayez.',
      es:'Se agotó el tiempo de instalación del asistente. Reinténtelo.',
      ar:'انتهت مهلة تثبيت المساعد. أعد المحاولة.'
    },
    installIncomplete: {
      en:'Installation did not finish. Report the problem if it persists.',
      he:'ההתקנה לא הושלמה. אם ניסיון נוסף נכשל, אפשר לשלוח דוח אבחון.',
      fr:'L’installation est incomplète. Signalez le problème s’il persiste.',
      es:'La instalación no se completó. Informe del problema si persiste.',
      ar:'لم يكتمل التثبيت. أبلغ عن المشكلة إذا استمرّت.'
    },
    setupIncomplete: {
      en:'Assistant setup did not finish. Report the problem if it persists.',
      he:'הכנת הסוכנים לא הושלמה. אם התקלה חוזרת, אפשר לשלוח דוח אבחון.',
      fr:'La préparation des assistants est incomplète. Signalez le problème s’il persiste.',
      es:'No se completó la preparación de los asistentes. Informe del problema si persiste.',
      ar:'لم يكتمل إعداد المساعدين. أبلغ عن المشكلة إذا استمرّت.'
    }
  };

  const numbers = new Map();
  function format(locale, token) {
    const key = typeof token === 'string' ? token : token.key;
    const values = {};
    if (typeof token !== 'string') {
      if (!numbers.has(locale)) numbers.set(locale, {
        number:new Intl.NumberFormat(locale).format,
        percent:new Intl.NumberFormat(locale, {style:'percent'}).format
      });
      const {number,percent} = numbers.get(locale);
      const isolate = text => '\u2066' + text + '\u2069';
      if (token.name) values.name = '\u2068' + token.name + '\u2069';
      if (token.window) values.window = isolate(token.window);
      if (token.count !== undefined) values.count = number(token.count);
      if (token.total !== undefined) values.total = number(token.total);
      if (token.percent !== undefined) values.percent = isolate(percent(token.percent / 100));
      if (token.mb !== undefined) {
        const size = number(token.mb) + (token.size ? ' / ' + number(token.size) : '') + ' MB';
        values.progress = isolate((token.percent !== undefined ? percent(token.percent / 100) + ' · ' : '') + size);
        if (key === 'size') return values.progress;
        delete values.percent;
      }
      if (key === 'percent') return values.percent;
    }
    return languages.message(messages, locale, key, values);
  }
  const api = {messages, format};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.EditorLmAccountText = api;
})(typeof module !== 'undefined' && module.exports ? require('./languages.js') : window.EditorLmLanguages);
