import { isLocale, message, type InterfaceLocale, type MessageTable } from "./interfaceLocale.js";

/** Explorer hover, Sources summary and status bar. Counts describe independent readiness checks. */
export const sourceMessages = {
  reference: {
    en: "EditorLM system reference: supplied by an installed capability. Ready; no embedding or source review is required.",
    he: "מקור מערכת של EditorLM מחבילה מותקנת. זמין לשימוש; אינו דורש הטמעה או בדיקת מקור.",
    fr: "Référence système d’EditorLM fournie par un module installé. Prête à l’emploi, sans indexation ni vérification de source.",
    es: "Referencia de sistema de EditorLM incluida en un componente instalado. Está lista y no requiere indexación ni revisión de la fuente.",
    ar: "مرجع نظام من EditorLM توفّره إحدى الإضافات المثبّتة. جاهز للاستخدام ولا يتطلب فهرسة أو مراجعة.",
  },
  waiting: { en: "Waiting", he: "ממתין", fr: "En attente", es: "En espera", ar: "في الانتظار" },
  inProgress: { en: "In progress", he: "מתבצע", fr: "En cours", es: "En curso", ar: "قيد التنفيذ" },
  finished: { en: "Finished", he: "הסתיים", fr: "Terminé", es: "Finalizado", ar: "مكتمل" },
  notRequired: { en: "Not required", he: "לא נדרש", fr: "Non requis", es: "No se requiere", ar: "غير مطلوب" },
  failed: { en: "Failed", he: "נכשל", fr: "Échec", es: "Error", ar: "فشل" },
  notKnown: { en: "Not yet known", he: "טרם נקבע", fr: "Pas encore déterminé", es: "Aún sin determinar", ar: "لم يُحدَّد بعد" },
  textProcessing: { en: "Text processing", he: "עיבוד טקסטואלי", fr: "Traitement du texte", es: "Procesamiento de texto", ar: "معالجة النص" },
  textAvailable: { en: "Text available", he: "הטקסט זמין", fr: "Texte disponible", es: "Texto disponible", ar: "النص متاح" },
  converting: {
    en: "Conversion in progress (including queue and cloud wait)",
    he: "בתהליך המרה (כולל תור והמתנה לענן)",
    fr: "Conversion en cours, y compris l’attente dans la file ou sur le service cloud",
    es: "Conversión en curso, incluida la espera en cola y en la nube",
    ar: "التحويل جارٍ، بما في ذلك الانتظار في قائمة المعالجة ولدى الخدمة السحابية",
  },
  embedding: { en: "Embedding", he: "הטמעה", fr: "Indexation sémantique", es: "Indexación semántica", ar: "الفهرسة الدلالية" },
  current: { en: "Current", he: "מעודכנת", fr: "À jour", es: "Actualizada", ar: "محدّثة" },
  checks: { en: "Required checks", he: "בדיקות נדרשות", fr: "Vérifications requises", es: "Comprobaciones necesarias", ar: "الفحوص المطلوبة" },
  completed: { en: "Completed", he: "הושלמו", fr: "Terminées", es: "Completadas", ar: "مكتملة" },
  visualReview: {
    en: "Visual review required",
    he: "נדרשת בדיקה חזותית",
    fr: "Vérification visuelle requise",
    es: "Revisión visual necesaria",
    ar: "المراجعة البصرية مطلوبة",
  },
  incomplete: {
    en: "Not completed or not yet assessed",
    he: "טרם הושלמו או טרם נקבעו",
    fr: "Inachevées ou pas encore évaluées",
    es: "Incompletas o aún sin evaluar",
    ar: "غير مكتملة أو لم تُقيَّم بعد",
  },
  ocrPages: {
    en: "OCR pages awaiting review",
    he: "עמודי OCR לבדיקה",
    fr: "Pages OCR à vérifier",
    es: "Páginas con OCR pendientes de revisión",
    ar: "صفحات OCR بانتظار المراجعة",
  },
  unknown: { en: "Unknown", he: "לא ידוע", fr: "Inconnu", es: "Sin determinar", ar: "غير معروف" },
  visualItems: {
    en: "Visual items awaiting review",
    he: "פריטים חזותיים לבדיקה",
    fr: "Éléments visuels à vérifier",
    es: "Elementos visuales pendientes de revisión",
    ar: "عناصر بصرية بانتظار المراجعة",
  },
  inventoryIncomplete: {
    en: "Unknown / inventory incomplete",
    he: "לא ידוע / המיפוי אינו שלם",
    fr: "Inconnu, inventaire incomplet",
    es: "Sin determinar, inventario incompleto",
    ar: "غير معروف، الحصر غير مكتمل",
  },
  identity: {
    en: "Source identity needs resolution",
    he: "זהות המקור דורשת בירור",
    fr: "L’identité de la source doit être vérifiée",
    es: "Es necesario aclarar la identidad de la fuente",
    ar: "يلزم التحقق من هوية المصدر",
  },
  recovery: {
    en: "Source artifacts need recovery",
    he: "תוצרי המקור דורשים שחזור",
    fr: "Les résultats du traitement de la source doivent être restaurés",
    es: "Es necesario recuperar los resultados del procesamiento de la fuente",
    ar: "يلزم استرداد نواتج معالجة المصدر",
  },
  fileUnavailable: {
    en: "Original file status could not be read",
    he: "לא ניתן לקרוא את מצב קובץ המקור",
    fr: "Impossible de consulter l’état du fichier d’origine",
    es: "No se pudo consultar el estado del archivo original",
    ar: "تعذّرت قراءة حالة الملف الأصلي",
  },
  failureIn: { en: "Failure in", he: "תקלה בתחום", fr: "Étape en échec", es: "Error en", ar: "حدث خطأ في" },
  readable: {
    en: "Questions can use the available text; respect any remaining review limitations.",
    he: "אפשר לשאול על הטקסט הזמין; יש לשמור על מגבלות הבדיקות שנותרו.",
    fr: "Vous pouvez poser des questions sur le texte disponible en tenant compte des vérifications restantes.",
    es: "Puede hacer preguntas sobre el texto disponible teniendo en cuenta las revisiones pendientes.",
    ar: "يمكنك طرح أسئلة عن النص المتاح مع مراعاة ما تبقّى من فحوص.",
  },
  errorDetails: { en: "Error details:", he: "פירוט השגיאה:", fr: "Détails de l’erreur :", es: "Detalles del error:", ar: "تفاصيل الخطأ:" },
  unavailable: {
    en: "Source status could not be read",
    he: "לא ניתן לקרוא את מצב המקורות",
    fr: "Impossible de consulter l’état des sources",
    es: "No se pudo leer el estado de las fuentes",
    ar: "تعذّرت قراءة حالة المصادر",
  },
  empty: {
    en: "No user sources",
    he: "אין מקורות משתמש",
    fr: "Aucune source ajoutée",
    es: "No hay fuentes del usuario",
    ar: "لا توجد مصادر للمستخدم",
  },
  summary: {
    en: "Sources: {available}/{total} available · {embedded} embedded · {processing} processing · {review} review · {failed} failed",
    he: "מקורות: {available}/{total} זמינים · {embedded} מוטמעים · {processing} בעיבוד · {review} לבדיקה · {failed} תקלות",
    fr: "Sources : {available}/{total} lisibles · Indexées : {embedded} · En cours : {processing} · À vérifier : {review} · En échec : {failed}",
    es: "Fuentes: {available}/{total} con texto disponible · Indexadas: {embedded} · En proceso: {processing} · Por revisar: {review} · Con errores: {failed}",
    ar: "المصادر ذات النص المتاح {available}/{total} · مفهرسة {embedded} · قيد المعالجة {processing} · للمراجعة {review} · بها أخطاء {failed}",
  },
  unreadableOffice: {
    en: "This Office document could not be read. Check that it finished syncing and opens without a password. If needed, keep the original separately and replace the file in sources with a working copy under the same name. Processing will resume automatically.",
    he: "לא ניתן לקרוא את מסמך Office. בדוק שהסנכרון הושלם ושהקובץ נפתח ללא סיסמה. במידת הצורך, שמור את המקור בנפרד והחלף את הקובץ בתיקיית המקורות בעותק תקין באותו שם. העיבוד יתחדש אוטומטית.",
    fr: "Impossible de lire ce document Office. Vérifiez que la synchronisation est terminée et qu’il s’ouvre sans mot de passe. Si nécessaire, conservez l’original à part et remplacez le fichier dans sources par une copie lisible du même nom. Le traitement reprendra automatiquement.",
    es: "No se pudo leer este documento de Office. Compruebe que la sincronización haya finalizado y que se abra sin contraseña. Si es necesario, conserve el original por separado y sustituya el archivo en sources por una copia legible con el mismo nombre. El procesamiento se reanudará automáticamente.",
    ar: "تعذّرت قراءة مستند Office. تحقق من اكتمال المزامنة وإمكانية فتحه دون كلمة مرور. عند الحاجة، احتفظ بالأصل في مكان منفصل واستبدل الملف في مجلد sources بنسخة سليمة تحمل الاسم نفسه. ستُستأنف المعالجة تلقائيًا.",
  },
  refreshing: {
    en: "EditorLM: source status is being refreshed",
    he: "EditorLM: מצב המקור מתעדכן",
    fr: "EditorLM : actualisation de l’état de la source",
    es: "EditorLM: actualizando el estado de la fuente",
    ar: "EditorLM – جارٍ تحديث حالة المصدر",
  },
  statusName: {
    en: "EditorLM source status",
    he: "מצב המקורות של EditorLM",
    fr: "État des sources d’EditorLM",
    es: "Estado de las fuentes de EditorLM",
    ar: "حالة مصادر EditorLM",
  },
  searchable: {
    en: "{embedded}/{total} searchable",
    he: "{embedded}/{total} זמינים לחיפוש",
    fr: "{embedded}/{total} pour la recherche",
    es: "{embedded}/{total} para buscar",
    ar: "{embedded}/{total} متاحة للبحث",
  },
  preparing: {
    en: "search being prepared",
    he: "החיפוש בהכנה",
    fr: "préparation de la recherche",
    es: "preparando la búsqueda",
    ar: "البحث قيد الإعداد",
  },
  processing: { en: "{count} processing", he: "{count} בעיבוד", fr: "en cours : {count}", es: "en proceso: {count}", ar: "قيد المعالجة {count}" },
  review: { en: "{count} review", he: "{count} לבדיקה", fr: "à vérifier : {count}", es: "por revisar: {count}", ar: "للمراجعة {count}" },
  errors: { en: "{count} failed", he: "{count} תקלות", fr: "en échec : {count}", es: "con errores: {count}", ar: "بها أخطاء {count}" },
  finishedBatch: {
    en: "Automatic work finished",
    he: "עיבוד אוטומטי הסתיים",
    fr: "Traitement automatique terminé",
    es: "Procesamiento automático terminado",
    ar: "اكتملت المعالجة التلقائية",
  },
  startedBatch: {
    en: "Sources added; processing started",
    he: "נוספו מקורות; העיבוד התחיל",
    fr: "Sources ajoutées, traitement lancé",
    es: "Fuentes añadidas, procesamiento iniciado",
    ar: "أُضيفت المصادر وبدأت المعالجة",
  },
} satisfies MessageTable;

/** Fixed product messages only. Unknown codes must not disclose local paths or a provider response. */
export const failureMessages = {
  source_file_unstable: {
    en: "The file is still changing or locked. Wait for copying or syncing to finish, then retry.",
    he: "הקובץ עדיין משתנה או נעול. המתינו לסיום ההעתקה או הסנכרון ונסו שוב.",
    fr: "Le fichier change encore ou il est verrouillé. Attendez la fin de la copie ou de la synchronisation et réessayez.",
    es: "El archivo sigue cambiando o está bloqueado. Espere a que termine la copia o sincronización y vuelva a intentarlo.",
    ar: "ما زال الملف يتغيّر أو أنه مقفل. انتظر انتهاء النسخ أو المزامنة ثم أعد المحاولة.",
  },
  azure_ocr_allowance_required: {
    en: "OCR is blocked by the account's page allowance or eligibility. Check the allowance with support, then retry processing.",
    he: "ה־OCR נחסם עקב מכסת עמודים או זכאות בחשבון. יש לבדוק ולהסדיר את המכסה מול התמיכה, ואז לנסות שוב.",
    fr: "La reconnaissance de texte est bloquée par le quota de pages ou les droits du compte. Vérifiez votre quota auprès de l’assistance avant de réessayer.",
    es: "El cupo de páginas o los permisos de la cuenta impiden el reconocimiento de texto. Consulte el cupo con asistencia y vuelva a intentarlo.",
    ar: "توقّف التعرّف على النص بسبب حصة الصفحات أو أهلية الحساب. تحقّق من الحصة مع الدعم ثم أعد المحاولة.",
  },
  azure_ocr_consent_required: {
    en: "In My Account, open OCR processing approval and review the terms for sending scanned pages to Azure. After approval, ask the agent to retry.",
    he: "ב״החשבון שלי״ יש לפתוח את ״אישור עיבוד OCR״ ולעיין בתנאים לשליחת עמודים סרוקים ל־Azure. לאחר האישור אפשר לבקש מהסוכן לנסות שוב.",
    fr: "Dans « Mon compte », ouvrez « Autorisation du traitement par OCR » et consultez les conditions d’envoi des pages numérisées à Azure. Après acceptation, demandez à l’assistant de réessayer.",
    es: "En «Mi cuenta», abra «Autorización del procesamiento por OCR» y revise las condiciones para enviar páginas escaneadas a Azure. Tras aprobarlas, pida al asistente que vuelva a intentarlo.",
    ar: "في «حسابي»، افتح «الموافقة على معالجة النصوص بالتعرّف الضوئي على الحروف (OCR)» وراجع شروط إرسال الصفحات الممسوحة ضوئيًا إلى Azure. بعد الموافقة، اطلب من المساعد إعادة المحاولة.",
  },
  allowance_exhausted: {
    en: "The embedding token allowance is insufficient. Open My Account to check and increase the balance, then retry.",
    he: "יתרת הטוקנים להטמעה אינה מספיקה. פתח את החשבון שלי לבדיקת היתרה והגדלתה, ואז נסה שוב.",
    fr: "Votre quota de jetons d’indexation est insuffisant. Ouvrez Mon compte pour consulter et augmenter le solde, puis réessayez.",
    es: "El saldo de tokens de indexación es insuficiente. Abra Mi cuenta para consultar y aumentar el saldo, y vuelva a intentarlo.",
    ar: "رصيد رموز الفهرسة غير كافٍ. افتح «حسابي» للتحقق من الرصيد وزيادته ثم أعد المحاولة.",
  },
  insufficient_tokens: {
    en: "The token balance is insufficient. Open My Account to add tokens, then retry.",
    he: "יתרת הטוקנים אינה מספיקה. פתח את החשבון שלי להוספת טוקנים, ואז נסה שוב.",
    fr: "Le solde de jetons est insuffisant. Ouvrez Mon compte pour en ajouter et réessayez.",
    es: "El saldo de tokens es insuficiente. Abra Mi cuenta para añadir tokens y vuelva a intentarlo.",
    ar: "رصيد الرموز غير كافٍ. افتح «حسابي» لإضافة رموز ثم أعد المحاولة.",
  },
  insufficient_credits: {
    en: "The credit balance is insufficient. Open My Account to purchase credits, then retry.",
    he: "יתרת הקרדיטים אינה מספיקה. פתח את החשבון שלי לרכישת קרדיטים, ואז נסה שוב.",
    fr: "Le solde de crédits est insuffisant. Ouvrez Mon compte pour acheter des crédits, puis réessayez.",
    es: "El saldo de créditos es insuficiente. Abra Mi cuenta para comprar créditos y vuelva a intentarlo.",
    ar: "الرصيد غير كافٍ. افتح «حسابي» لشراء رصيد ثم أعد المحاولة.",
  },
  entitlement_required: {
    en: "An active EditorLM plan is required. Open My Account to renew or extend access.",
    he: "נדרשת תוכנית EditorLM פעילה. פתח את החשבון שלי לחידוש או להארכת הגישה.",
    fr: "Un abonnement EditorLM actif est requis. Ouvrez Mon compte pour renouveler ou prolonger votre accès.",
    es: "Se requiere un plan activo de EditorLM. Abra Mi cuenta para renovar o ampliar el acceso.",
    ar: "يلزم اشتراك نشط في EditorLM. افتح «حسابي» لتجديد الوصول أو تمديده.",
  },
  authentication_required: {
    en: "Sign in to your EditorLM account, then retry.",
    he: "יש להתחבר לחשבון EditorLM ולנסות שוב.",
    fr: "Connectez-vous à votre compte EditorLM et réessayez.",
    es: "Inicie sesión en su cuenta de EditorLM y vuelva a intentarlo.",
    ar: "سجّل الدخول إلى حسابك في EditorLM ثم أعد المحاولة.",
  },
  account_inactive: {
    en: "The account is inactive. Open My Account to resolve account access.",
    he: "החשבון אינו פעיל. פתח את החשבון שלי להסדרת הגישה.",
    fr: "Le compte est inactif. Ouvrez Mon compte pour rétablir l’accès.",
    es: "La cuenta está inactiva. Abra Mi cuenta para restablecer el acceso.",
    ar: "الحساب غير نشط. افتح «حسابي» لاستعادة الوصول.",
  },
  account_unverified: {
    en: "Verify your account email, then retry.",
    he: "יש לאמת את כתובת הדוא״ל בחשבון ולנסות שוב.",
    fr: "Vérifiez l’adresse e-mail de votre compte et réessayez.",
    es: "Verifique el correo electrónico de su cuenta y vuelva a intentarlo.",
    ar: "أكّد عنوان البريد الإلكتروني لحسابك ثم أعد المحاولة.",
  },
  usage_consent_required: {
    en: "Usage consent is required. Open My Account and approve usage.",
    he: "נדרש אישור שימוש. פתח את החשבון שלי ואשר שימוש.",
    fr: "Un accord sur les conditions d’utilisation est requis. Consultez-les dans Mon compte.",
    es: "Se requiere aceptar las condiciones de uso. Consúltelas en Mi cuenta.",
    ar: "يلزم قبول شروط الاستخدام. راجعها في «حسابي».",
  },
  azure_ocr_unavailable: {
    en: "The OCR service is temporarily unavailable. Try again shortly.",
    he: "שירות ה־OCR אינו זמין כרגע. יש לנסות שוב בעוד זמן קצר.",
    fr: "La reconnaissance de texte est temporairement indisponible. Réessayez dans un instant.",
    es: "El servicio de OCR no está disponible temporalmente. Vuelva a intentarlo en unos instantes.",
    ar: "خدمة التعرّف على النص غير متاحة مؤقتًا. أعد المحاولة بعد قليل.",
  },
  azure_ocr_provider_failed: {
    en: "Azure could not recognize this batch. Retry; if it repeats, contact support.",
    he: "Azure לא הצליח לזהות את האצווה. יש לנסות שוב; אם התקלה חוזרת, פנה לתמיכה.",
    fr: "Azure n’a pas pu lire ce lot. Réessayez. Si le problème persiste, contactez l’assistance.",
    es: "Azure no pudo reconocer este lote. Vuelva a intentarlo. Si el problema persiste, contacte con el equipo de asistencia.",
    ar: "تعذّر على Azure قراءة هذه الدفعة. أعد المحاولة. إذا تكررت المشكلة، فتواصل مع الدعم.",
  },
  azure_ocr_submission_unknown: {
    en: "The submission outcome is uncertain. Contact support to reconcile it before resubmitting.",
    he: "מצב השליחה ל־Azure אינו ודאי. יש לפנות לתמיכה לבדיקתו לפני שליחה נוספת.",
    fr: "Le résultat de l’envoi est incertain. Contactez l’assistance pour le vérifier avant tout nouvel envoi.",
    es: "No se conoce el resultado del envío. Contacte con el equipo de asistencia para comprobarlo antes de volver a enviarlo.",
    ar: "نتيجة الإرسال غير مؤكدة. تواصل مع الدعم للتحقق منها قبل إعادة الإرسال.",
  },
  azure_ocr_payload_missing: {
    en: "The local OCR input is missing. Wait for folder sync or restore the project backup before retrying.",
    he: "קובץ ההכנה לזיהוי הטקסט חסר. יש להמתין לסנכרון התיקייה או לשחזר את גיבוי הפרויקט לפני ניסיון נוסף.",
    fr: "Le fichier local destiné à l’OCR est introuvable. Attendez la synchronisation du dossier ou restaurez la sauvegarde du projet avant de réessayer.",
    es: "Falta el archivo local de entrada de OCR. Espere a que se sincronice la carpeta o restaure la copia de seguridad del proyecto antes de reintentar.",
    ar: "ملف إدخال OCR المحلي مفقود. انتظر مزامنة المجلد أو استعد النسخة الاحتياطية للمشروع قبل إعادة المحاولة.",
  },
  azure_ocr_result_missing: {
    en: "The saved OCR result is missing. Finish syncing the project or restore it from backup before retrying.",
    he: "תוצאת זיהוי הטקסט חסרה. יש להמתין לסיום הסנכרון או לשחזר מגיבוי ולנסות שוב.",
    fr: "Le résultat d’OCR enregistré est introuvable. Attendez la fin de la synchronisation ou restaurez la sauvegarde du projet avant de réessayer.",
    es: "Falta el resultado de OCR guardado. Espere a que termine la sincronización o restaure la copia de seguridad del proyecto antes de reintentar.",
    ar: "نتيجة OCR المحفوظة مفقودة. انتظر اكتمال مزامنة المشروع أو استعد النسخة الاحتياطية قبل إعادة المحاولة.",
  },
  azure_ocr_receipt_missing: {
    en: "The OCR receipt is missing. Wait for sync or restore it from backup to avoid a duplicate upload.",
    he: "חסר אישור זיהוי הטקסט. יש להמתין לסנכרון או לשחזר מגיבוי. ההעלאה נעצרה כדי למנוע כפילות.",
    fr: "L’accusé de réception de l’OCR est introuvable. Attendez la synchronisation ou restaurez-le depuis la sauvegarde pour éviter un envoi en double.",
    es: "Falta el comprobante de OCR. Espere a que se sincronice o restáurelo desde una copia de seguridad para evitar un envío duplicado.",
    ar: "إيصال OCR مفقود. انتظر المزامنة أو استعده من النسخة الاحتياطية لتجنّب تكرار الرفع.",
  },
  azure_ocr_result_invalid: {
    en: "The saved OCR result does not match its receipt. Check the project backup or contact support.",
    he: "תוצאת זיהוי הטקסט אינה תואמת לאישור השמור. יש לבדוק את הגיבוי או לפנות לתמיכה.",
    fr: "Le résultat d’OCR enregistré ne correspond pas à l’accusé de réception. Vérifiez la sauvegarde du projet ou contactez l’assistance.",
    es: "El resultado de OCR guardado no coincide con el comprobante. Revise la copia de seguridad del proyecto o contacte con el equipo de asistencia.",
    ar: "نتيجة OCR المحفوظة لا تطابق الإيصال. تحقّق من النسخة الاحتياطية للمشروع أو تواصل مع الدعم.",
  },
  azure_ocr_result_expired: {
    en: "The OCR result expired before it was saved. Contact support to resume processing.",
    he: "תוצאת ה־OCR פגה לפני שנשמרה. יש לפנות לתמיכה לחידוש העיבוד.",
    fr: "Le résultat d’OCR a expiré avant son enregistrement. Contactez l’assistance pour reprendre le traitement.",
    es: "El resultado de OCR caducó antes de guardarse. Contacte con el equipo de asistencia para reanudar el procesamiento.",
    ar: "انتهت صلاحية نتيجة OCR قبل حفظها. تواصل مع الدعم لاستئناف المعالجة.",
  },
  azure_ocr_page_too_large: {
    en: "A page exceeds the OCR upload limit. Contact support.",
    he: "עמוד חורג ממגבלת ההעלאה ל־OCR. יש לפנות לתמיכה.",
    fr: "Une page dépasse la limite d’envoi de l’OCR. Contactez l’assistance.",
    es: "Una página supera el límite de carga de OCR. Contacte con el equipo de asistencia.",
    ar: "إحدى الصفحات تتجاوز الحدّ المسموح برفعه لخدمة OCR. تواصل مع الدعم.",
  },
  embedding_unavailable: {
    en: "The embedding service is unavailable. Try again shortly; if it repeats, contact support.",
    he: "שירות ההטמעה אינו זמין. יש לנסות שוב בעוד זמן קצר; אם התקלה חוזרת, פנה לתמיכה.",
    fr: "Le service d’indexation sémantique est indisponible. Réessayez dans un instant. Si le problème persiste, contactez l’assistance.",
    es: "El servicio de indexación semántica no está disponible. Reinténtelo en unos instantes. Si el problema persiste, contacte con el equipo de asistencia.",
    ar: "خدمة الفهرسة الدلالية غير متاحة. أعد المحاولة بعد قليل. إذا استمرت المشكلة، فتواصل مع الدعم.",
  },
  account_service_unavailable: {
    en: "The account service is unavailable. Try again shortly.",
    he: "שירות החשבון אינו זמין כרגע. יש לנסות שוב בעוד זמן קצר.",
    fr: "Le service de compte est indisponible. Réessayez dans un instant.",
    es: "El servicio de cuentas no está disponible. Vuelva a intentarlo en unos instantes.",
    ar: "خدمة الحساب غير متاحة. أعد المحاولة بعد قليل.",
  },
  source_file_access_failed: {
    en: "The source or processing files could not be accessed. Check file availability and permissions.",
    he: "לא ניתן לגשת לקובץ המקור או לתוצרי העיבוד. יש לבדוק זמינות והרשאות.",
    fr: "Impossible d’accéder à la source ou aux fichiers de traitement. Vérifiez leur disponibilité et les autorisations d’accès.",
    es: "No se pudo acceder a la fuente o a los archivos de procesamiento. Compruebe la disponibilidad y los permisos.",
    ar: "تعذّر الوصول إلى المصدر أو ملفات المعالجة. تحقق من توفّر الملفات والأذونات.",
  },
  source_rename_eperm: {
    en: "The operating system refused to rename a processing file (EPERM).",
    he: "מערכת ההפעלה דחתה שינוי שם של קובץ עיבוד (EPERM).",
    fr: "Le système d’exploitation a refusé de renommer un fichier de traitement (EPERM).",
    es: "El sistema operativo impidió cambiar el nombre de un archivo de procesamiento (EPERM).",
    ar: "رفض نظام التشغيل تغيير اسم ملف معالجة (EPERM).",
  },
  registry_busy: {
    en: "The source registry is busy. Wait briefly and retry.",
    he: "רישום המקורות תפוס כעת. יש להמתין מעט ולנסות שוב.",
    fr: "Le registre des sources est occupé. Patientez un instant et réessayez.",
    es: "El registro de fuentes está ocupado. Espere un momento y vuelva a intentarlo.",
    ar: "سجل المصادر مشغول. انتظر قليلًا ثم أعد المحاولة.",
  },
  unknown_error: {
    en: "A technical error occurred; its cause was not identified. Contact support. This does not establish a balance shortage.",
    he: "אירעה תקלה טכנית שסיבתה לא זוהתה. יש לפנות לתמיכה; אין בכך קביעה שחסרה יתרה.",
    fr: "Une erreur technique d’origine inconnue est survenue. Contactez l’assistance. Cette erreur ne confirme pas un solde insuffisant.",
    es: "Se produjo un error técnico de causa desconocida. Contacte con el equipo de asistencia. Este error no indica necesariamente que el saldo sea insuficiente.",
    ar: "حدث خطأ تقني مجهول السبب. تواصل مع الدعم. لا يثبت هذا الخطأ وجود نقص في الرصيد.",
  },
} satisfies MessageTable;

export function sourceLocale(value: boolean | string): InterfaceLocale {
  return value === true ? "he" : isLocale(value) ? value : "en";
}

const formatters = new Map<InterfaceLocale, Intl.NumberFormat>();
export function sourceNumber(locale: InterfaceLocale, count: number): string {
  let formatter = formatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale);
    formatters.set(locale, formatter);
  }
  return formatter.format(count);
}

export function sourceText(locale: string, key: keyof typeof sourceMessages, params?: Record<string, string | number>): string {
  return message(sourceMessages, locale, key, params);
}

export function sourceFailureMessage(locale: InterfaceLocale, code: string): string {
  if (code === "source_office_unreadable") return sourceText(locale, "unreadableOffice");
  const mapped = code === "azure_ocr_authentication_required" || code === "unauthenticated" ? "authentication_required"
    : code === "azure_ocr_retry_exhausted" ? "azure_ocr_unavailable" : code;
  const known = Object.hasOwn(failureMessages, mapped);
  const key = known ? mapped as keyof typeof failureMessages : "unknown_error";
  return `${message(failureMessages, locale, key)} (${known ? code : "unknown_error"})`;
}
