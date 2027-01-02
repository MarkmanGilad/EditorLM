import { helpMarkup, helpTerms } from "./helpMessages.js";
import { message, type InterfaceLocale, type MessageTable } from "./interfaceLocale.js";

/** Titles and short steps used by the existing Help topic viewer. The browser controls stay in English. */
export const helpTopicMessages = {
  next: { en: "Next", he: "הבא", fr: "Suivant", es: "Siguiente", ar: "التالي" },
  previous: { en: "Previous", he: "הקודם", fr: "Précédent", es: "Anterior", ar: "السابق" },
  all: { en: "All topics", he: "כל הנושאים", fr: "Toutes les rubriques", es: "Todos los temas", ar: "كل المواضيع" },
  steps: { en: "Steps · {total}", he: "שלבים · {total}", fr: "Étapes · {total}", es: "Pasos · {total}", ar: "عدد الخطوات · {total}" },
  step: {
    en: "Step {step} of {total}", he: "שלב {step} מתוך {total}", fr: "Étape {step} sur {total}", es: "Paso {step} de {total}", ar: "الخطوة {step} من {total}",
  },
  workspace: { en: "Your workspace", he: "סביבת העבודה", fr: "Votre espace de travail", es: "Su espacio de trabajo", ar: "مساحة العمل" },
  workspaceSummary: {
    en: "The folders, the document, your assistant and the EditorLM panel.", he: "התיקיות, המסמך, הסוכן והפאנל של EditorLM.",
    fr: "Les dossiers, le document, l’assistant et le panneau EditorLM.",
    es: "Las carpetas, el documento, su asistente y el panel de EditorLM.",
    ar: "المجلدات والمستند والمساعد ولوحة EditorLM.",
  },
  areas: {
    en: "Four areas in one window", he: "ארבעה אזורים בחלון אחד",
    fr: "Quatre zones dans une seule fenêtre", es: "Cuatro zonas en una ventana", ar: "أربعة أقسام في نافذة واحدة",
  },
  areasText: {
    en: "Open files from Explorer and edit your document in the center. The assistant has its own chat. Select the EditorLM icon to check your project. Your files stay in the project folder on this computer.",
    he: "פותחים קבצים בסייר ועורכים את המסמך במרכז. לסוכן יש חלון שיחה משלו. לוחצים על הסמל של EditorLM לבדיקת מצב הפרויקט. הקבצים נשמרים בתיקיית הפרויקט במחשב הזה.",
    fr: "Ouvrez vos fichiers dans l’explorateur et modifiez votre document au centre. L’assistant a sa propre fenêtre de conversation. Cliquez sur l’icône EditorLM pour consulter l’état du projet. Vos fichiers restent dans le dossier du projet sur cet ordinateur.",
    es: "Abra archivos en el explorador y edite el documento en el centro. El asistente tiene su propio chat. Pulse el icono de EditorLM para ver el estado del proyecto. Los archivos se guardan en la carpeta del proyecto en este equipo.",
    ar: "افتح الملفات من المستكشف وحرّر المستند في الوسط. للمساعد نافذة محادثة خاصة به. اختر رمز EditorLM للاطّلاع على حالة المشروع. تبقى الملفات في مجلد المشروع على هذا الجهاز.",
  },
  panel: { en: "The EditorLM panel", he: "הפאנל של EditorLM", fr: "Le panneau EditorLM", es: "El panel de EditorLM", ar: "لوحة EditorLM" },
  panelText: {
    en: "The panel shows source readiness and your balance. You can also open settings, your account and Help there. Ask the assistant how to continue.",
    he: "הפאנל מציג את מצב המקורות והיתרה וממנו אפשר לפתוח את ההגדרות, החשבון והעזרה. שואלים את הסוכן איך להמשיך.",
    fr: "Le panneau indique l’état des sources et votre solde. Il donne aussi accès aux paramètres, au compte et à l’aide. Demandez à l’assistant comment poursuivre.",
    es: "El panel muestra el estado de las fuentes y su saldo. Desde allí puede abrir la configuración, su cuenta y la ayuda. Pregunte al asistente cómo continuar.",
    ar: "تعرض اللوحة حالة المصادر ورصيدك. يمكنك منها أيضًا فتح الإعدادات والحساب والمساعدة. اسأل المساعد عن الخطوة التالية.",
  },
  sources: { en: "Adding sources", he: "הוספת מקורות", fr: "Ajouter des sources", es: "Añadir fuentes", ar: "إضافة المصادر" },
  sourcesSummary: {
    en: "What happens after you copy a document into sources.", he: "מה קורה אחרי שמעתיקים מסמך אל sources.",
    fr: "Que se passe-t-il après la copie d’un document ?", es: "Qué ocurre después de copiar un documento.", ar: "ما الذي يحدث بعد نسخ مستند؟",
  },
  sourcesDesktopSummary: {
    en: "Add files, check scans, tag passages and return to the source.",
    he: "הוספת קבצים, בדיקת סריקות, תיוג קטעים וחזרה למקור.",
    fr: "Ajouter des fichiers, vérifier les numérisations, étiqueter des passages et revenir à la source.",
    es: "Añadir archivos, revisar escaneos, etiquetar fragmentos y volver a la fuente.",
    ar: "إضافة الملفات والتحقّق من المسح الضوئي ووسم المقاطع والعودة إلى المصدر.",
  },
  copy: {
    en: "Copy documents into sources", he: "מעתיקים מסמכים אל sources", fr: "Copier les documents dans sources",
    es: "Copiar documentos en sources", ar: "نسخ المستندات إلى مجلد sources",
  },
  copyText: {
    en: "Drag files from your computer into {sources}, or copy them there with your file manager. Save the documents you create in {work}.",
    he: "גוררים קבצים מהמחשב אל {sources}, או מעתיקים אותם לשם בסייר הקבצים של המחשב. התוצרים נשמרים ב־{work}.",
    fr: "Glissez vos fichiers dans {sources} ou copiez-les dans ce dossier avec votre gestionnaire de fichiers. Enregistrez les documents que vous créez dans {work}.",
    es: "Arrastre los archivos a {sources} o cópielos allí con el gestor de archivos. Guarde los documentos que cree en {work}.",
    ar: "اسحب الملفات من جهازك إلى {sources} أو انسخها إلى هذا المجلد باستخدام مدير الملفات. احفظ المستندات التي تنشئها في {work}.",
  },
  processing: {
    en: "Processing is automatic", he: "העיבוד אוטומטי", fr: "Le traitement est automatique", es: "El procesamiento es automático", ar: "تتم المعالجة تلقائيًا",
  },
  processingText: {
    en: "EditorLM prepares supported files for search. Scanned pages need approval for text recognition. You can follow progress in the EditorLM panel.",
    he: "המערכת מכינה קבצים נתמכים לחיפוש. עמודים סרוקים דורשים אישור לזיהוי טקסט. אפשר לעקוב אחר ההתקדמות בחלונית EditorLM.",
    fr: "EditorLM prépare les fichiers pris en charge pour la recherche. La reconnaissance de texte des pages numérisées nécessite votre accord. Suivez l’avancement dans le panneau EditorLM.",
    es: "EditorLM prepara los archivos compatibles para la búsqueda. El reconocimiento de texto de páginas escaneadas requiere su aprobación. Consulte el progreso en el panel de EditorLM.",
    ar: "يجهّز EditorLM الملفات المدعومة للبحث. يتطلّب التعرّف على النص في الصفحات الممسوحة ضوئيًا موافقتك. تابع التقدّم في لوحة EditorLM.",
  },
  readiness: {
    en: "Check a source", he: "בדיקת מצב המקור", fr: "Vérifier l’état d’une source", es: "Consultar el estado de una fuente", ar: "التحقّق من حالة المصدر",
  },
  readinessText: {
    en: "Hover over a file in Explorer. Check whether text is available, whether the search index is up to date and whether visual review is still required. Search can be ready before review is complete.",
    he: "מעבירים את הסמן מעל הקובץ בסייר. בודקים אם יש טקסט, אם אינדקס החיפוש מעודכן ואם עדיין נדרשת בדיקה חזותית. החיפוש עשוי להיות זמין עוד לפני סיום הבדיקה.",
    fr: "Survolez le fichier dans l’explorateur. Vérifiez si le texte est disponible, si l’index de recherche est à jour et si un contrôle visuel reste nécessaire. La recherche peut être disponible avant la fin du contrôle.",
    es: "Pase el puntero sobre el archivo en el explorador. Compruebe si hay texto disponible, si el índice de búsqueda está actualizado y si aún hace falta una revisión visual. La búsqueda puede estar disponible antes de terminar la revisión.",
    ar: "مرّر المؤشر فوق الملف في المستكشف. تحقّق من توفّر النص وحداثة فهرس البحث وما إذا كانت المراجعة البصرية لا تزال مطلوبة. قد يتاح البحث قبل اكتمال المراجعة.",
  },
  scans: {
    en: "Scanned pages and OCR", he: "סריקות וזיהוי טקסט (OCR)", fr: "Pages numérisées et OCR", es: "Páginas escaneadas y OCR", ar: "الصفحات الممسوحة ضوئيًا والتعرّف على النص (OCR)",
  },
  scansText: {
    en: "EditorLM keeps usable text. With approval, it sends selected page images to {azure} for OCR. The English account page shows the processing region. Originals stay in your workspace. Automatic recognition handles mixed languages independently of your writing language. No language pack is needed.",
    he: "EditorLM שומר את הטקסט השמיש. באישורך הוא שולח את תמונות העמודים שנבחרו לזיהוי טקסט בשירות {azure}. אזור העיבוד מוצג בדף החשבון באנגלית. המקור נשאר בסביבת העבודה. הזיהוי האוטומטי מתאים גם לשילוב שפות ואינו תלוי בשפת הכתיבה. אין צורך בחבילת שפה.",
    fr: "EditorLM conserve le texte exploitable. Avec votre accord, il envoie les images des pages sélectionnées à {azure} pour la reconnaissance de texte. La page du compte en anglais indique la région de traitement. Les originaux restent dans votre espace de travail. La détection automatique reconnaît plusieurs langues, quelle que soit votre langue de rédaction. Aucun module linguistique n’est nécessaire.",
    es: "EditorLM conserva el texto utilizable. Con su aprobación, envía imágenes de las páginas seleccionadas a {azure} para reconocer el texto. La página de la cuenta en inglés indica la región de procesamiento. Los originales permanecen en su espacio de trabajo. La detección automática admite varios idiomas independientemente del idioma de redacción. No se necesita un paquete de idioma.",
    ar: "يحتفظ EditorLM بالنص القابل للاستخدام. بموافقتك، يرسل صور الصفحات المحدّدة إلى {azure} للتعرّف على النص. تظهر منطقة المعالجة في صفحة الحساب باللغة الإنجليزية. تبقى الملفات الأصلية في مساحة عملك. يمكن للتعرّف التلقائي التعامل مع عدة لغات بصرف النظر عن لغة الكتابة. لا حاجة إلى حزمة لغة.",
  },
  scanPermission: {
    en: "Choose whether to allow OCR", he: "בחירה אם לאשר זיהוי טקסט", fr: "Autoriser ou refuser l’OCR", es: "Decidir si autoriza el OCR", ar: "اختيار السماح بالتعرّف على النص أو رفضه",
  },
  scanPermissionText: {
    en: "When connecting, read the terms. If offered, choose {approveOcr} to allow OCR or {skipOcr} to continue with available text. You can review this later under {myAccount}, then {ocrApproval}. Approval alone sends no pages.",
    he: "בעת החיבור קוראים את התנאים. אם מוצעת בחירה, אפשר לאשר זיהוי דרך {approveOcr} או להמשיך עם הטקסט הזמין דרך {skipOcr}. ניתן לבדוק זאת בהמשך תחת {myAccount} ואז {ocrApproval}. האישור עצמו אינו שולח עמודים.",
    fr: "Lors de la connexion, lisez les conditions. Si le choix est proposé, sélectionnez {approveOcr} pour autoriser l’OCR ou {skipOcr} pour continuer avec le texte disponible. Vous pourrez revoir cette option dans {myAccount}, puis {ocrApproval}. L’accord seul n’envoie aucune page.",
    es: "Al conectar la cuenta, lea las condiciones. Si se ofrece la opción, elija {approveOcr} para autorizar el OCR o {skipOcr} para continuar con el texto disponible. Puede revisarlo después en {myAccount} y luego en {ocrApproval}. La aprobación por sí sola no envía páginas.",
    ar: "اقرأ الشروط عند الربط. إذا ظهر الخياران، فاختر {approveOcr} للسماح بالتعرّف على النص أو {skipOcr} للمتابعة بالنص المتاح. يمكنك مراجعة ذلك لاحقًا ضمن {myAccount} ثم {ocrApproval}. لا تُرسل أي صفحة بمجرّد الموافقة.",
  },
  scanProblem: {
    en: "A scan is missing or hard to read", he: "סריקה חסרה או קשה לקריאה", fr: "Numérisation absente ou peu lisible", es: "Falta un escaneo o es difícil de leer", ar: "صفحة ممسوحة ضوئيًا مفقودة أو صعبة القراءة",
  },
  scanProblemText: {
    en: "Check your connection and OCR approval. You can keep using available text. For handwriting, mixed scripts or tables, ask the assistant to review the affected page against the image. Check numbers, units and columns and mark anything uncertain.",
    he: "בודקים את החיבור לרשת ואת אישור הזיהוי. אפשר להמשיך עם הטקסט הזמין. כשיש כתב יד, שילוב שפות או טבלה, מבקשים מהסוכן להשוות את העמוד לתמונה. בודקים מספרים, יחידות וטורים ומסמנים פרטים שאינם ודאיים.",
    fr: "Vérifiez la connexion et l’autorisation de l’OCR. Vous pouvez continuer avec le texte disponible. Pour une page manuscrite, un mélange d’écritures ou un tableau, demandez à l’assistant de comparer le texte à l’image. Vérifiez les nombres, les unités et les colonnes, puis signalez les incertitudes.",
    es: "Revise la conexión y la autorización del OCR. Puede seguir usando el texto disponible. Si hay texto manuscrito, varios alfabetos o tablas, pida al asistente que compare la página con la imagen. Revise cifras, unidades y columnas, y marque las dudas.",
    ar: "تحقّق من اتصالك بالشبكة ومن موافقتك على التعرّف على النص. يمكنك مواصلة العمل بالنص المتاح. إذا كانت الصفحة بخط اليد أو تضمّ أكثر من نظام كتابة أو جدولًا، فاطلب من المساعد مقارنتها بالصورة. راجع الأرقام والوحدات والأعمدة وحدّد مواضع الشك.",
  },
  tagDocuments: {
    en: "Tag whole documents", he: "תיוג מסמכים שלמים", fr: "Étiqueter des documents entiers", es: "Etiquetar documentos completos", ar: "وسم مستندات كاملة",
  },
  tagDocumentsText: {
    en: "In an initialized project, select one or more files in Explorer. Right-click and choose Tag Documents. Enter a name, for example First year. For a group, review the number of new links and apply your selection.",
    he: "בפרויקט מוכן לעבודה בחרו בסייר קובץ אחד או כמה קבצים. לחצו לחיצה ימנית ובחרו ״תייג מסמכים״. הקלידו שם, למשל ״שנה ראשונה״. בתיוג קבוצה בדקו את מספר השיוכים החדשים ואשרו את הבחירה.",
    fr: "Une fois le projet configuré, sélectionnez un ou plusieurs fichiers dans l’explorateur. Faites un clic droit et choisissez « Étiqueter les documents… ». Saisissez un nom, par exemple « Première année ». Pour un groupe, vérifiez le nombre de nouvelles associations avant de valider.",
    es: "En un proyecto configurado, seleccione uno o varios archivos en el explorador. Pulse el botón derecho y elija «Etiquetar documentos…». Escriba un nombre, por ejemplo «Primer año». Si ha elegido un grupo, revise cuántas asociaciones se crearán antes de confirmar.",
    ar: "بعد إعداد المشروع، حدّد ملفًا أو أكثر في المستكشف. انقر بزر الفأرة الأيمن واختر «وسم المستندات…». أدخل اسمًا مثل «السنة الأولى». عند وسم مجموعة، راجع عدد الارتباطات الجديدة قبل التأكيد.",
  },
  tagPassage: {
    en: "Mark an exact passage", he: "סימון קטע מדויק", fr: "Marquer un passage précis", es: "Marcar un fragmento exacto", ar: "تحديد مقطع بعينه",
  },
  tagPassageText: {
    en: "Right-click the file and choose Open for Tagging. Select words and choose Tag Passage. Type the first letters of a tag or create one. If the viewer cannot match the words precisely, use Open Text for Tagging. This keeps the original file intact.",
    he: "לחצו לחיצה ימנית על הקובץ ובחרו ״פתח לתיוג״. סמנו מילים ובחרו ״תייג קטע״. הקלידו את תחילת שם התגית או צרו תגית חדשה. אם המציג מתקשה לזהות את המילים, בחרו ״פתח טקסט לתיוג״. הקובץ המקורי נשאר כפי שהוא.",
    fr: "Faites un clic droit sur le fichier et choisissez « Ouvrir pour étiqueter ». Sélectionnez des mots, puis « Étiqueter le passage ». Saisissez les premières lettres d’une étiquette ou créez-en une. Si la correspondance est imprécise, choisissez « Ouvrir le texte pour l’étiqueter ». L’original reste intact.",
    es: "Pulse el botón derecho sobre el archivo y elija «Abrir para etiquetar». Seleccione las palabras y elija «Etiquetar fragmento». Escriba las primeras letras de una etiqueta o cree una. Si la coincidencia es imprecisa, use «Abrir el texto para etiquetarlo». El original se conserva intacto.",
    ar: "انقر بزر الفأرة الأيمن على الملف واختر «فتح لإضافة وسوم». حدّد الكلمات واختر «وسم المقطع». اكتب بداية اسم الوسم أو أنشئ وسمًا. إذا تعذّرت مطابقة الكلمات بدقة، فاختر «فتح النص لإضافة وسوم». يبقى الملف الأصلي كما هو.",
  },
  tagReturn: {
    en: "Return to the original", he: "חזרה למקור", fr: "Revenir à l’original", es: "Volver al original", ar: "العودة إلى الأصل",
  },
  tagReturnText: {
    en: "Expand Tags in Explorer. Choose a document tag to narrow the files and a passage tag to narrow the excerpts. Select a result to revisit it. If the wording changed, check the proposed match or select the passage again.",
    he: "פתחו את ״תגיות״ בסייר. תגית מסמך מצמצמת את רשימת הקבצים ותגית קטע מצמצמת את רשימת הציטוטים. בחרו תוצאה כדי לחזור למילים שסומנו. אם הנוסח השתנה, בדקו את ההתאמה המוצעת או סמנו שוב.",
    fr: "Développez « Étiquettes » dans l’explorateur. Filtrez les fichiers par étiquette de document et les extraits par étiquette de passage. Sélectionnez un résultat pour le retrouver. Si le texte a changé, vérifiez la correspondance proposée ou sélectionnez de nouveau le passage.",
    es: "Despliegue «Etiquetas» en el explorador. Filtre los archivos por etiqueta de documento y los fragmentos por etiqueta de pasaje. Seleccione un resultado para volver al original. Si el texto ha cambiado, revise la coincidencia propuesta o seleccione el fragmento otra vez.",
    ar: "وسّع قسم «الوسوم» في المستكشف. اختر وسم مستند لتصفية الملفات أو وسم مقطع لتصفية المقتطفات. اختر نتيجة للعودة إليها. إذا تغيّر النص، فتحقّق من المطابقة المقترحة أو حدّد المقطع من جديد.",
  },
  tagNotes: {
    en: "Use and protect your notes", he: "שימוש בהערות וגיבוי", fr: "Utiliser et protéger vos notes", es: "Usar y proteger sus notas", ar: "استخدام الملاحظات وحمايتها",
  },
  tagNotesText: {
    en: "You can ask the assistant to find saved passages by tag. Its tag search includes notes only on explicit request. Use Backup and recovery in Tags to save a separate project copy. Check for sensitive quotes and notes before sharing it.",
    he: "אפשר לבקש מהסוכן למצוא קטעים שנשמרו לפי תגית. חיפוש התגיות של הסוכן כולל הערות רק לבקשתכם המפורשת. בחרו ״גיבוי ושחזור״ בסייר התגיות כדי לשמור עותק נפרד של הפרויקט. בדקו אם יש בו ציטוטים והערות רגישים לפני שיתוף.",
    fr: "Demandez à l’assistant de retrouver les passages par étiquette. Il inclut les notes uniquement sur demande explicite. Utilisez la fonction de sauvegarde et de restauration des étiquettes pour conserver une copie séparée du projet. Vérifiez les citations et les notes sensibles avant tout partage.",
    es: "Pida al asistente que busque fragmentos por etiqueta. Solo incluye las notas si lo solicita expresamente. Use la función de copia de seguridad y recuperación en Etiquetas para guardar una copia separada del proyecto. Revise las citas y notas confidenciales antes de compartirla.",
    ar: "اطلب من المساعد البحث عن المقاطع بالوسم. لا يشمل البحث الملاحظات إلا بطلب صريح. استخدم خيار النسخ الاحتياطي والاستعادة في «الوسوم» لحفظ نسخة منفصلة من المشروع. راجع الاقتباسات والملاحظات الحسّاسة قبل المشاركة.",
  },
  agent: {
    en: "Working with your assistant", he: "עבודה עם הסוכן", fr: "Travailler avec l’assistant", es: "Trabajar con el asistente", ar: "العمل مع المساعد",
  },
  agentSummary: {
    en: "Ask what to do next and where your files are saved.", he: "שואלים איך להמשיך ואיפה נשמרו הקבצים.",
    fr: "Demander comment continuer et où les fichiers sont enregistrés.",
    es: "Preguntar cómo continuar y dónde se guardan sus archivos.",
    ar: "معرفة الخطوة التالية ومكان حفظ الملفات.",
  },
  writingSummary: {
    en: "Create a first document, check a citation and return to your draft.", he: "יצירת מסמך ראשון, בדיקת הפניה וחזרה לטיוטה.",
    fr: "Créer un premier document, vérifier une référence et revenir au brouillon.",
    es: "Crear un primer documento, verificar una cita y volver al borrador.",
    ar: "إنشاء أول مستند والتحقّق من إحالة ثم العودة إلى المسودة.",
  },
  ask: {
    en: "Ask how to continue", he: "שואלים כיצד להמשיך", fr: "Demander comment poursuivre", es: "Preguntar cómo continuar", ar: "السؤال عن الخطوة التالية",
  },
  askText: {
    en: "Write in your own words. The assistant reads your sources and tells you the file name and folder of everything it creates.",
    he: "כותבים במילים שלכם. הסוכן קורא את המקורות ומציין את שם הקובץ והתיקייה של כל מה שהוא יוצר.",
    fr: "Expliquez votre demande avec vos propres mots. L’assistant lit vos sources et indique le nom et le dossier de chaque fichier créé.",
    es: "Explique lo que necesita con sus propias palabras. El asistente lee las fuentes e indica el nombre y la carpeta de cada archivo que crea.",
    ar: "اكتب ما تريده بأسلوبك. يقرأ المساعد المصادر ويذكر اسم كل ملف ينشئه والمجلد الذي حُفظ فيه.",
  },
  control: {
    en: "You stay in control", he: "ההחלטה נשארת אצלכם", fr: "Vous gardez le contrôle", es: "Usted decide", ar: "القرار لك",
  },
  controlText: {
    en: "Sign in to the assistant in its chat. Its provider manages access and usage. Review requests for access before you approve them.",
    he: "מתחברים לסוכן בחלון השיחה שלו. הספק מנהל את החשבון והחיוב. כשמופיעה בקשת הרשאה, בודקים אותה לפני האישור.",
    fr: "Connectez-vous à l’assistant dans sa conversation. Son fournisseur gère l’accès et l’utilisation. Examinez chaque demande d’accès avant de l’approuver.",
    es: "Inicie sesión en el chat del asistente. Su proveedor gestiona el acceso y el uso. Revise cada solicitud de acceso antes de aceptarla.",
    ar: "سجّل الدخول إلى المساعد في نافذة محادثته. يدير المزوّد الوصول والاستخدام. راجع كل طلب إذن قبل الموافقة عليه.",
  },
  firstDocument: {
    en: "Your first Markdown document", he: "מסמך Markdown ראשון", fr: "Votre premier document Markdown", es: "Su primer documento Markdown", ar: "أول مستند بتنسيق Markdown",
  },
  firstDocumentText: {
    en: "Name a source and try a request like “Write a short Markdown summary in {work}. Link each figure to its source page. Keep quotations in the original language and flag anything uncertain.”",
    he: "מציינים שם של מקור ומבקשים למשל ״כתוב סיכום קצר בפורמט Markdown בתיקיית {work}. קשר כל נתון מספרי לעמוד המקור. השאר ציטוטים בשפת המקור וסמן פרטים שאינם ודאיים.״",
    fr: "Indiquez le nom d’une source et demandez par exemple « Rédige un bref résumé en Markdown dans {work}. Relie chaque chiffre à sa page source. Conserve les citations dans la langue d’origine et signale les incertitudes. »",
    es: "Indique el nombre de una fuente y pruebe con una petición como «Redacta un resumen breve en Markdown en {work}. Enlaza cada cifra con su página de origen. Conserva las citas en el idioma original y señala cualquier duda».",
    ar: "اذكر اسم المصدر واطلب مثلًا «اكتب ملخصًا قصيرًا بتنسيق Markdown في {work}. اربط كل رقم بصفحة المصدر. أبقِ الاقتباسات بلغتها الأصلية وحدّد مواضع الشك».",
  },
  citation: {
    en: "Check a citation", he: "בדיקת הפניה", fr: "Vérifier une référence", es: "Verificar una cita", ar: "التحقّق من إحالة",
  },
  citationText: {
    en: "Save the draft. Open its preview and follow the source link. Compare the page, quotation and numbers with the original. Return to the draft tab or reopen the file in {work}. If the link opens the wrong page, ask the assistant to check the reference.",
    he: "שומרים את הטיוטה. בתצוגה המקדימה פותחים את הקישור למקור. משווים מול המקור את העמוד, הציטוט והמספרים. חוזרים ללשונית הטיוטה או פותחים שוב את הקובץ מתוך {work}. אם הקישור פתח עמוד אחר, מבקשים מהסוכן לבדוק את ההפניה.",
    fr: "Enregistrez le brouillon. Dans l’aperçu, suivez le lien vers la source. Comparez la page, la citation et les chiffres avec l’original. Revenez à l’onglet du brouillon ou rouvrez le fichier dans {work}. Si le lien ouvre une autre page, demandez à l’assistant de vérifier la référence.",
    es: "Guarde el borrador. En la vista previa, abra el enlace a la fuente. Compare la página, la cita y las cifras con el original. Vuelva a la pestaña del borrador o abra el archivo en {work}. Si el enlace abre otra página, pida al asistente que revise la referencia.",
    ar: "احفظ المسودة وافتح رابط المصدر في المعاينة. قارن الصفحة والاقتباس والأرقام بالأصل. عُد إلى علامة تبويب المسودة أو افتح الملف من جديد في {work}. إذا فتح الرابط صفحة أخرى، فاطلب من المساعد مراجعة الإحالة.",
  },
  word: { en: "Working with Word", he: "עבודה עם Word", fr: "Travailler avec Word", es: "Trabajar con Word", ar: "العمل مع Word" },
  wordSummary: {
    en: "Edit a DOCX in work and review tracked changes in Word.", he: "עורכים מסמך DOCX בתיקיית work וסוקרים את השינויים ב־Word.",
    fr: "Modifier un DOCX dans work et examiner les modifications dans Word.",
    es: "Editar un DOCX en work y revisar los cambios en Word.",
    ar: "تحرير ملف DOCX في مجلد work ومراجعة التغييرات في Word.",
  },
  wordOpen: {
    en: "Open the document in Word", he: "פותחים את המסמך ב־Word",
    fr: "Ouvrir le document dans Word", es: "Abrir el documento en Word", ar: "فتح المستند في Word",
  },
  wordOpenText: {
    en: "Right-click a Word file in {work} and choose Open in Word. The assistant edits that open document directly, as tracked changes by EditorLM, and you can keep working in parallel.",
    he: "לוחצים לחיצה ימנית על קובץ Word בתיקייה {work} ובוחרים ״פתח ב־Word״. הסוכן עורך את המסמך הפתוח עצמו, כשינויים במעקב בשם EditorLM, ואפשר להמשיך לעבוד במקביל.",
    fr: "Faites un clic droit sur un fichier Word de {work}, puis choisissez « Ouvrir dans Word ». L’assistant modifie directement le document ouvert, avec suivi des modifications au nom d’EditorLM. Vous pouvez continuer à travailler en parallèle.",
    es: "Pulse el botón derecho sobre un archivo de Word en {work} y elija «Abrir en Word». El asistente edita directamente el documento abierto con el control de cambios a nombre de EditorLM. Puede seguir trabajando en paralelo.",
    ar: "انقر بزر الفأرة الأيمن على ملف Word في {work} واختر «فتح في Word». يحرّر المساعد المستند المفتوح مباشرةً مع تعقّب التغييرات باسم EditorLM، ويمكنك متابعة العمل في الوقت نفسه.",
  },
  wordPrepare: {
    en: "Prepare the document for editing", he: "מכינים את המסמך לעריכה",
    fr: "Préparer le document pour la modification", es: "Preparar el documento para editarlo", ar: "تحضير المستند للتحرير",
  },
  wordPrepareText: {
    en: "Save and close the DOCX in Word, then ask the assistant to edit the file in {work}. Reopen it in Word to review the changes.",
    he: "שומרים וסוגרים את המסמך ב־Word, ואז מבקשים מהסוכן לערוך את קובץ ה־DOCX שבתיקיית {work}. בסיום פותחים אותו שוב ב־Word לסקירת השינויים.",
    fr: "Enregistrez et fermez le DOCX dans Word. Demandez ensuite à l’assistant de modifier le fichier dans {work}. Rouvrez-le dans Word pour examiner les modifications.",
    es: "Guarde y cierre el DOCX en Word. Pida al asistente que edite el archivo en {work}. Vuelva a abrirlo en Word para revisar los cambios.",
    ar: "احفظ ملف DOCX وأغلقه في Word، ثم اطلب من المساعد تحرير الملف في {work}. افتحه مجددًا في Word لمراجعة التغييرات.",
  },
  review: {
    en: "Accept or reject changes", he: "מאשרים או דוחים שינויים",
    fr: "Accepter ou refuser les modifications", es: "Aceptar o rechazar cambios", ar: "قبول التغييرات أو رفضها",
  },
  reviewWindows: {
    en: "In Word, use Review to accept or reject each change. Use Open read-only in Office to read an original in {sources}.",
    he: "ב־Word, בכרטיסייה ״סקירה״, מאשרים או דוחים כל שינוי. לקריאת מסמך מקורי בתיקיית {sources} בוחרים ״פתח לקריאה בלבד ב־Office״.",
    fr: "Dans Word, utilisez l’onglet Révision pour accepter ou refuser chaque modification. Choisissez « Ouvrir en lecture seule dans Office » pour lire un original dans {sources}.",
    es: "En Word, use la pestaña Revisar para aceptar o rechazar cada cambio. Elija «Abrir en modo de solo lectura en Office» para leer un original en {sources}.",
    ar: "استخدم علامة التبويب «مراجعة» في Word لقبول كل تغيير أو رفضه. اختر «فتح للقراءة فقط في Office» لقراءة مستند أصلي في {sources}.",
  },
  reviewViewer: {
    en: "In Word, use Review to accept or reject each change. Use the EditorLM viewer to read originals in {sources}.",
    he: "ב־Word, בכרטיסייה ״סקירה״, מאשרים או דוחים כל שינוי. את מסמכי המקור שבתיקיית {sources} קוראים במציג של EditorLM.",
    fr: "Dans Word, utilisez l’onglet Révision pour accepter ou refuser chaque modification. Lisez les originaux de {sources} dans la visionneuse d’EditorLM.",
    es: "En Word, use la pestaña Revisar para aceptar o rechazar cada cambio. Abra los originales de {sources} en el visor de EditorLM.",
    ar: "استخدم علامة التبويب «مراجعة» في Word لقبول كل تغيير أو رفضه. اقرأ المستندات الأصلية في {sources} باستخدام عارض EditorLM.",
  },
  template: {
    en: "New document from a template", he: "מסמך חדש מתבנית",
    fr: "Nouveau document à partir d’un modèle", es: "Nuevo documento a partir de una plantilla", ar: "مستند جديد من قالب",
  },
  templateSummary: {
    en: "Create a Word, Excel or PowerPoint file with a right-click.", he: "יצירת קובץ Word,‏ Excel או PowerPoint בלחיצה ימנית.",
    fr: "Créer un fichier Word, Excel ou PowerPoint par un clic droit.", es: "Crear un archivo de Word, Excel o PowerPoint con el botón derecho.",
    ar: "إنشاء ملف Word أو Excel أو PowerPoint بالنقر بزر الفأرة الأيمن.",
  },
  templateCreate: {
    en: "Create from the Explorer", he: "יוצרים מתוך הסייר",
    fr: "Créer depuis l’explorateur", es: "Crear desde el explorador", ar: "الإنشاء من المستكشف",
  },
  templateCreateText: {
    en: "Right-click the {work} folder, choose New Office document and the type. Then pick blank, a project template from {templates} or one of your own Office templates.",
    he: "לוחצים לחיצה ימנית על התיקייה {work}, בוחרים ״מסמך Office חדש״ ואת הסוג. אחר כך בוחרים מסמך ריק, תבנית של הפרויקט מ־{templates} או תבנית אישית שלכם ב־Office.",
    fr: "Faites un clic droit sur le dossier {work}, choisissez « Nouveau document Office », puis le type de fichier. Choisissez un document vierge, un modèle de projet dans {templates} ou l’un de vos modèles Office.",
    es: "Pulse el botón derecho sobre la carpeta {work}, elija «Nuevo documento de Office» y seleccione el tipo de archivo. Elija un documento en blanco, una plantilla de proyecto en {templates} o una de sus plantillas de Office.",
    ar: "انقر بزر الفأرة الأيمن على مجلد {work}، واختر «مستند Office جديد» ثم نوع الملف. اختر مستندًا فارغًا أو قالبًا من {templates} أو أحد قوالب Office الخاصة بك.",
  },
  account: {
    en: "Account and settings", he: "חשבון והגדרות",
    fr: "Compte et paramètres", es: "Cuenta y configuración", ar: "الحساب والإعدادات",
  },
  accountSummary: {
    en: "Credits, measured activity, languages and assistants.", he: "קרדיטים, פעילות שנמדדה, שפות וסוכנים.",
    fr: "Crédits, activité mesurée, langues et assistants.", es: "Créditos, actividad registrada, idiomas y asistentes.", ar: "الأرصدة والنشاط المسجّل واللغات والمساعدون.",
  },
  accountDesktopSummary: {
    en: "Balance, languages, browser sign-in and connection problems.", he: "יתרה, שפות, כניסה בדפדפן ופתרון בעיות חיבור.",
    fr: "Solde, langues, connexion dans le navigateur et dépannage.", es: "Saldo, idiomas, inicio de sesión en el navegador y problemas de conexión.", ar: "الرصيد واللغات وتسجيل الدخول عبر المتصفح ومشكلات الاتصال.",
  },
  credits: { en: "Your account", he: "החשבון שלך", fr: "Votre compte", es: "Su cuenta", ar: "حسابك" },
  creditsText: {
    en: "Check your available balance in the account panel. EditorLM credits pay for semantic search. The activity chart shows tokens your assistants used in this project. The assistant provider bills for that usage separately.",
    he: "בחלונית החשבון אפשר לבדוק את היתרה הזמינה. קרדיטים של EditorLM משמשים לחיפוש הסמנטי. גרף הפעילות מציג טוקנים שהסוכנים השתמשו בהם בפרויקט. על שימוש זה מחייב ספק הסוכן בנפרד.",
    fr: "Consultez votre solde dans le panneau du compte. Les crédits EditorLM servent à la recherche sémantique. Le graphique d’activité indique les jetons utilisés par vos assistants dans le projet. Le fournisseur de l’assistant facture cette utilisation séparément.",
    es: "Consulte el saldo disponible en el panel de la cuenta. Los créditos de EditorLM se usan para la búsqueda semántica. El gráfico de actividad muestra los tokens que usaron los asistentes en el proyecto. El proveedor del asistente factura ese uso por separado.",
    ar: "راجع رصيدك المتاح في لوحة الحساب. تُستخدم أرصدة EditorLM للبحث الدلالي. يبيّن مخطط النشاط عدد الرموز التي استخدمها المساعدون في المشروع. يحاسبك مزوّد المساعد على هذا الاستخدام بشكل منفصل.",
  },
  settings: { en: "Settings", he: "הגדרות", fr: "Paramètres", es: "Configuración", ar: "الإعدادات" },
  settingsText: {
    en: "Change languages at any time. The assistants are installed with EditorLM. Sign in to each one in its own panel.",
    he: "אפשר לשנות שפות בכל עת. הסוכנים מותקנים יחד עם EditorLM, וההתחברות לכל אחד מהם נעשית בפאנל שלו.",
    fr: "Vous pouvez changer de langue à tout moment. Les assistants sont installés avec EditorLM. Connectez-vous à chacun dans son propre panneau.",
    es: "Puede cambiar de idioma en cualquier momento. Los asistentes se instalan con EditorLM. Inicie sesión en el panel de cada uno.",
    ar: "يمكنك تغيير اللغة في أي وقت. يتولّى EditorLM تثبيت المساعدين. سجّل الدخول إلى كل مساعد في لوحته.",
  },
  languagesText: {
    en: "In EditorLM Settings, choose the display language, the language of the assistant’s replies and the writing language separately. The language picker here applies only to this Help tab. The editor and each assistant control their own menus and sign-in screens.",
    he: "בהגדרות EditorLM בוחרים בנפרד את שפת התצוגה, את שפת התשובות של הסוכן ואת שפת הכתיבה. בורר השפה כאן משפיע רק על לשונית העזרה הזו. העורך וכל סוכן קובעים את השפה בתפריטים ובמסכי הכניסה שלהם.",
    fr: "Dans les paramètres d’EditorLM, choisissez séparément la langue d’affichage, celle des réponses de l’assistant et celle de rédaction. Le sélecteur ici concerne uniquement cet onglet d’aide. L’éditeur et chaque assistant gèrent la langue de leurs menus et écrans de connexion.",
    es: "En la configuración de EditorLM, elija por separado el idioma de la interfaz, el de las respuestas del asistente y el de redacción. El selector de esta pestaña solo cambia el idioma de la ayuda. El editor y cada asistente controlan sus menús y pantallas de acceso.",
    ar: "اختر في إعدادات EditorLM لغة الواجهة ولغة ردود المساعد ولغة الكتابة كلًّا على حدة. يغيّر محدّد اللغة هنا لغة علامة تبويب المساعدة هذه فقط. يتحكّم المحرّر وكل مساعد في لغة قوائمه وشاشات تسجيل الدخول الخاصة به.",
  },
  browser: {
    en: "Connect your EditorLM account", he: "חיבור חשבון EditorLM", fr: "Connecter votre compte EditorLM", es: "Conectar su cuenta de EditorLM", ar: "ربط حساب EditorLM",
  },
  browserText: {
    en: "The account site is in English. If asked, choose {sendCode} and enter the latest code in the same browser. Check the email address and window number before confirming with {signConnect} or {connect}, whichever appears. For the wrong account, choose {anotherAccount}.",
    he: "אתר החשבון באנגלית. אם התבקשת, בחר {sendCode} והזן את הקוד האחרון באותו דפדפן. בדוק את כתובת המייל ומספר החלון לפני אישור ב־{signConnect} או ב־{connect}, בהתאם לכפתור שמופיע. אם מופיע חשבון אחר, בחר {anotherAccount}.",
    fr: "Le site du compte est en anglais. Si nécessaire, choisissez {sendCode} et saisissez le dernier code dans le même navigateur. Vérifiez l’adresse e-mail et le numéro de fenêtre avant de choisir {signConnect} ou {connect}, selon le bouton affiché. Si le compte est incorrect, choisissez {anotherAccount}.",
    es: "El sitio de la cuenta está en inglés. Si se le pide, elija {sendCode} e introduzca el último código en el mismo navegador. Verifique la dirección de correo y el número de ventana antes de elegir {signConnect} o {connect}, según el botón que aparezca. Si la cuenta es incorrecta, elija {anotherAccount}.",
    ar: "موقع الحساب باللغة الإنجليزية. إذا طُلب منك ذلك، فاختر {sendCode} وأدخل أحدث رمز في المتصفح نفسه. تحقّق من البريد الإلكتروني ورقم النافذة قبل اختيار {signConnect} أو {connect} بحسب الزر الظاهر. إذا ظهر حساب آخر، فاختر {anotherAccount}.",
  },
  browserProblem: {
    en: "A code expired or the editor did not reopen", he: "הקוד פג או העורך לא נפתח מחדש",
    fr: "Code expiré ou éditeur qui ne se rouvre pas", es: "El código ha caducado o el editor no vuelve a abrirse", ar: "انتهاء صلاحية الرمز أو تعذّر فتح المحرّر مجددًا",
  },
  browserProblemText: {
    en: "If the code failed, choose {resend} when available. For a mismatched window number or expired session, restart sign-in in the correct EditorLM window. To return from the browser, choose {reopen} if shown and wait for the app to finish connecting.",
    he: "אם הקוד לא התקבל, בוחרים {resend} כשהאפשרות זמינה. אם מספר החלון אינו תואם או שהחיבור פג, מתחילים כניסה מחדש בחלון EditorLM הנכון. כדי לחזור מהדפדפן, בוחרים {reopen} אם הקישור מופיע וממתינים עד שהחיבור ביישום הושלם.",
    fr: "Si le code ne fonctionne pas, choisissez {resend} dès que possible. Si le numéro de fenêtre ne correspond pas ou si la session a expiré, recommencez la connexion dans la bonne fenêtre EditorLM. Pour revenir du navigateur, choisissez {reopen} si ce lien apparaît, puis attendez la fin de la connexion.",
    es: "Si falla el código, elija {resend} cuando esté disponible. Si el número de ventana no coincide o la sesión ha caducado, vuelva a iniciar sesión desde la ventana correcta de EditorLM. Para volver desde el navegador, elija {reopen} si aparece y espere a que la aplicación termine de conectarse.",
    ar: "إذا لم يعمل الرمز، فاختر {resend} عند توفّره. إذا اختلف رقم النافذة أو انتهت صلاحية الجلسة، فابدأ تسجيل الدخول من جديد في نافذة EditorLM الصحيحة. للعودة من المتصفح، اختر {reopen} إن ظهر وانتظر حتى يكتمل الاتصال في التطبيق.",
  },
} satisfies MessageTable;

const terms = helpTerms({
  sources: "sources/", work: "work/", templates: "sources/templates/",
  azure: "Microsoft Azure Document Intelligence", approveOcr: "Approve OCR and connect",
  skipOcr: "Continue without enabling OCR", myAccount: "My Account", ocrApproval: "OCR processing approval",
  sendCode: "Send sign-in code", signConnect: "Sign in and connect EditorLM", connect: "Connect this account to the app", anotherAccount: "Sign in with another account",
  resend: "Send a new email", reopen: "Open the editor again",
});

export type GuideLabel = Exclude<keyof typeof helpTopicMessages, "step" | "steps">;
export function guideCopy(locale: InterfaceLocale, key: GuideLabel): string {
  return helpMarkup(message(helpTopicMessages, locale, key, terms));
}
