(() => {
  const messages = {
    "description": ["Write from your own sources in a local project folder with EditorLM Desktop. Work with your choice of AI.","Avec EditorLM Desktop, rédigez à partir de vos sources dans un dossier de projet sur votre ordinateur. Choisissez votre assistant IA.","Escriba a partir de sus propias fuentes en una carpeta local de EditorLM Desktop. Elija su asistente de IA.","اكتب بالاستناد إلى مصادرك في مجلد مشروع محلي باستخدام EditorLM Desktop. اختر مساعد الذكاء الاصطناعي الذي تفضّله.","כתבו על סמך המקורות שלכם בתיקיית פרויקט מקומית ב־EditorLM Desktop. בחרו את סוכן הבינה המלאכותית שלכם."],
    "main": ["Main","Navigation principale","Navegación principal","التنقّل الرئيسي","ניווט ראשי"],
    "plan_pricing": ["Pricing","Tarifs (anglais)","Precios (inglés)","الأسعار (بالإنجليزية)","מחירים (באנגלית)"],
    "plan_terms": ["Terms","Conditions (anglais)","Condiciones (inglés)","الشروط (بالإنجليزية)","תנאים (באנגלית)"],
    "plan_privacy": ["Privacy","Confidentialité (anglais)","Privacidad (inglés)","الخصوصية (بالإنجليزية)","פרטיות (באנגלית)"],
    "plan_refunds": ["Cancellation and refunds","Annulation et remboursements (anglais)","Cancelación y reembolsos (inglés)","الإلغاء واسترداد الأموال (بالإنجليزية)","ביטול והחזרים (באנגלית)"],
    "assistant_choice": ["Choose your AI assistant","Choisissez votre assistant IA","Elija su asistente de IA","اختر مساعد الذكاء الاصطناعي","בחירת סוכן בינה מלאכותית"],
    "flow": ["From your sources, through the agent, to your document","De vos sources à votre document, avec votre assistant","De las fuentes al documento con su asistente","من مصادرك إلى مستندك مع مساعدك الذكي","מהמקורות דרך הסוכן אל המסמך"],
    "highlights": ["Highlights","Points forts","Ventajas","أبرز المزايا","יתרונות עיקריים"],
    "screen_alt": ["EditorLM with project sources in the Explorer, a grant proposal open in the editor, and a request to the AI agent to create an executive summary","EditorLM avec les sources dans l’Explorateur, une demande de subvention dans l’éditeur et une demande de synthèse adressée à l’assistant IA","EditorLM con las fuentes del proyecto en el Explorador, una propuesta de subvención en el editor y una petición al asistente de IA para que redacte un resumen ejecutivo","واجهة EditorLM وفيها مصادر المشروع في المستكشف ومقترح منحة مفتوح في المحرّر وطلب إلى مساعد الذكاء الاصطناعي لإعداد ملخّص تنفيذي","חלון EditorLM ובו מקורות הפרויקט בסייר הקבצים, בקשת מענק פתוחה בעורך ופנייה לסוכן להכין תקציר מנהלים"],
    "workflow": ["Recommended workflow","Étapes recommandées","Flujo de trabajo recomendado","خطوات العمل المقترحة","סדר העבודה המומלץ"],
    "windows": ["Download for Windows (x64)","Télécharger pour Windows (x64)","Descargar para Windows (x64)","تنزيل لنظام Windows ‏(x64)","הורדה ל־Windows ‏(x64)"],
    "mac": ["Download for Mac (Apple Silicon)","Télécharger pour Mac (Apple Silicon)","Descargar para Mac (Apple Silicon)","تنزيل لأجهزة Mac ‏(Apple Silicon)","הורדה ל־Mac ‏(Apple Silicon)"],
    "legal": ["Legal","Informations juridiques","Información legal","معلومات قانونية","מידע משפטי"],
    "title": ["EditorLM · Plan together. Write a winning document.","EditorLM · Planifiez ensemble. Rédigez un document convaincant.","EditorLM · Planifique con su IA. Redacte un documento convincente.","EditorLM · خطّط مع مساعدك واكتب مستندًا مقنعًا.","EditorLM · מתכננים יחד. כותבים מסמך משכנע."],
    "home": ["Home","Accueil","Inicio","الرئيسية","דף הבית"],
    "workspace": ["Your workspace","Votre espace de travail","Su espacio de trabajo","مساحة عملك","סביבת העבודה שלכם"],
    "inside": ["Inside EditorLM","Découvrir EditorLM","Conozca EditorLM","جولة في EditorLM","הכירו את EditorLM"],
    "why": ["Why EditorLM","Pourquoi EditorLM ?","¿Por qué EditorLM?","لماذا EditorLM؟","למה EditorLM?"],
    "how": ["How it works","Fonctionnement","Cómo funciona","طريقة العمل","איך זה עובד"],
    "medical": ["Medical files","Dossiers médicaux","Expedientes médicos","الملفات الطبية","תיקים רפואיים"],
    "start": ["Get started","Commencer","Primeros pasos","البدء","תחילת העבודה"],
    "language": ["Website language","Langue du site","Idioma del sitio","لغة الموقع","שפת האתר"],
    "signin": ["Sign in","Connexion","Iniciar sesión","تسجيل الدخول","כניסה"],
    "tagline": ["Your sources. Your choice of AI.","Vos sources. L’IA de votre choix.","Sus fuentes. La IA que usted elija.","مصادرك ومساعد الذكاء الاصطناعي الذي تختاره.","המקורות שלכם. הבינה המלאכותית שתבחרו."],
    "plan_together": ["Plan together.","Planifiez ensemble.","Planifique con su IA.","خطّط مع مساعدك.","מתכננים יחד."],
    "write": ["Write a winning document.","Rédigez un document convaincant.","Redacte un documento convincente.","اكتب مستندًا مقنعًا.","כותבים מסמך משכנע."],
    "intro": ["Turn your sources into clear, convincing documents. Work from a folder on your computer with EditorLM Desktop.","Transformez vos sources en documents clairs et convaincants. Avec EditorLM Desktop, travaillez dans un dossier sur votre ordinateur.","Convierta sus fuentes en documentos claros y convincentes. Trabaje en una carpeta de su ordenador con EditorLM Desktop.","حوّل مصادرك إلى مستندات واضحة ومقنعة. اعمل في مجلد على حاسوبك باستخدام EditorLM Desktop.","הפכו את המקורות שלכם למסמכים ברורים ומשכנעים. עם EditorLM Desktop עובדים בתיקייה במחשב שלכם."],
    "agent_note": ["In EditorLM Desktop, choose Codex, Claude Code or GitHub Copilot. Sign in with your own account for the provider you choose.","Choisissez Codex, Claude Code ou GitHub Copilot dans EditorLM Desktop. Connectez-vous avec votre compte auprès du fournisseur choisi.","En EditorLM Desktop, elija Codex, Claude Code o GitHub Copilot. Inicie sesión con su propia cuenta del proveedor elegido.","في EditorLM Desktop، اختر Codex أو Claude Code أو GitHub Copilot. سجّل الدخول بحسابك لدى مزوّد الخدمة الذي اخترته.","ב־EditorLM Desktop אפשר לבחור ב־Codex, ב־Claude Code או ב־GitHub Copilot. מתחברים באמצעות החשבון האישי אצל הספק שבחרתם."],
    "agent_prices": ["EditorLM’s price list covers EditorLM services. Each provider sets its own prices for its AI assistant.","La grille tarifaire d’EditorLM couvre les services d’EditorLM. Chaque fournisseur fixe les tarifs de son assistant IA.","La lista de precios de EditorLM corresponde a sus propios servicios. Cada proveedor fija las tarifas de su asistente de IA.","تخصّ قائمة أسعار EditorLM خدماته فقط. وتحدّد كل شركة أسعار مساعد الذكاء الاصطناعي الخاص بها.","מחירון EditorLM מתייחס לשירותי EditorLM בלבד. כל חברה קובעת את המחירים של סוכן הבינה המלאכותית שלה."],
    "desktop_trial": ["Free desktop trial","Essai gratuit sur ordinateur","Prueba gratis en su ordenador","تجربة مجانية على الحاسوب","ניסיון חינם במחשב"],
    "offer": ["Verify your email to start a free desktop trial with 200 credits for one calendar month.","Vérifiez votre adresse e-mail pour bénéficier d’un essai gratuit de 200 crédits pendant un mois civil sur votre ordinateur.","Verifique su correo electrónico para iniciar una prueba gratuita con 200 créditos durante un mes natural en su ordenador.","أكّد بريدك الإلكتروني لبدء تجربة مجانية على حاسوبك تشمل 200 وحدة رصيد لمدة شهر تقويمي واحد.","אמתו את כתובת המייל כדי להתחיל ניסיון חינם במחשב עם 200 קרדיטים לחודש קלנדרי אחד."],
    "existing_cloud": ["Existing cloud accounts","Comptes cloud existants","Cuentas en la nube existentes","حسابات سحابية قائمة","חשבונות ענן קיימים"],
    "cloud_login": ["Cloud sign-in","Connexion au cloud","Iniciar sesión en la nube","تسجيل الدخول إلى السحابة","כניסה לענן"],
    "cloud_invitation": ["New cloud workspaces are by invitation only.","Les nouveaux espaces cloud sont réservés aux personnes invitées.","Los nuevos espacios en la nube solo están disponibles por invitación.","إنشاء مساحات عمل سحابية جديدة متاح بدعوة فقط.","פתיחת סביבת עבודה חדשה בענן אפשרית בהזמנה בלבד."],
    "sources": ["Your sources","Vos sources","Sus fuentes","مصادرك","המקורות שלכם"],
    "reports": ["Reports and articles","Rapports et articles","Informes y artículos","تقارير ومقالات","דוחות ומאמרים"],
    "word": ["Word documents","Documents Word","Documentos de Word","مستندات Word","מסמכי Word"],
    "excel": ["Excel sheets","Feuilles Excel","Hojas de Excel","جداول Excel","גיליונות Excel"],
    "scans": ["Scanned pages","Pages numérisées","Páginas escaneadas","صفحات ممسوحة ضوئيًا","עמודים סרוקים"],
    "images": ["Images and notes","Images et notes","Imágenes y notas","صور وملاحظات","תמונות והערות"],
    "partner": ["Your AI + EditorLM","Votre IA + EditorLM","Su IA + EditorLM","مساعدك مع EditorLM","הסוכן שלכם עם EditorLM"],
    "explore": ["Explore your sources","Explorer vos sources","Explorar sus fuentes","استكشاف مصادرك","עיון במקורות"],
    "shape": ["Shape your ideas","Préciser vos idées","Dar forma a sus ideas","بلورة أفكارك","גיבוש הרעיונות"],
    "refine": ["Write. Check. Refine.","Rédiger, vérifier, affiner","Redactar, revisar y pulir","الكتابة والمراجعة والتحسين","כתיבה, בדיקה ושיפור"],
    "documents": ["Your documents","Vos documents","Sus documentos","مستنداتك","המסמכים שלכם"],
    "source_example": ["[1] Source, p. 4","[1] Source, p. 4","[1] Fuente, pág. 4","[1] المصدر، ص 4","[1] מקור, עמ׳ 4"],
    "report_example": ["[2] Report, p. 12","[2] Rapport, p. 12","[2] Informe, pág. 12","[2] التقرير، ص 12","[2] דוח, עמ׳ 12"],
    "deliver": ["Ready to deliver","Prêt à partager","Listo para entregar","جاهز للتسليم","מוכן למסירה"],
    "both": ["Cloud and desktop workspaces","Dans le cloud et sur ordinateur","Espacios en la nube y en su equipo","مساحات عمل سحابية ومحلية","סביבות עבודה בענן ובמחשב"],
    "linked": ["Claims linked to their sources","Affirmations reliées aux sources","Afirmaciones vinculadas a sus fuentes","ربط المعلومات بمصادرها","קישור הטענות למקורות"],
    "files": ["Familiar files in VS Code","Vos fichiers habituels dans VS Code","Sus archivos habituales en VS Code","ملفاتك المعتادة في VS Code","הקבצים המוכרים לכם ב־VS Code"],
    "write_your_way": ["Write it your way.","Écrivez à votre façon.","Escriba a su manera.","اكتب بأسلوبك.","כתבו בדרך שלכם."],
    "versions": ["Documents, chapters & versions","Documents, chapitres et versions","Documentos, capítulos y versiones","مستندات وفصول وإصدارات","מסמכים, פרקים וגרסאות"],
    "drafts": ["One set of sources. As many drafts and directions as you need.","Un même ensemble de sources pour autant de brouillons et d’approches que vous le souhaitez.","Un solo conjunto de fuentes para todos los borradores y enfoques que necesite.","مجموعة واحدة من المصادر لكل ما تحتاج إليه من مسوّدات وأساليب عرض.","מאותם מקורות תוכלו לפתח טיוטות וכיוונים רבים ככל שתרצו."],
    "merge": ["Merge. Split. Refine.","Fusionnez, divisez, affinez.","Combine, divida y mejore.","ادمج وقسّم وحسّن.","מזגו, פצלו ושפרו."],
    "merge_intro": ["Bring pieces together. Break them apart. Make every section fit.","Regroupez ou séparez les passages pour donner à chaque partie sa juste place.","Una o separe fragmentos para que cada sección encaje en el documento.","اجمع المقاطع أو افصلها ليأخذ كل قسم مكانه المناسب.","חברו קטעים או הפרידו ביניהם כך שכל חלק ישתלב במקומו."],
    "compare": ["Read side by side","Lisez côte à côte","Lea en paralelo","اقرأ جنبًا إلى جنب","קראו זה לצד זה"],
    "compare_intro": ["Sources and results in one view. Compare without losing your place.","Affichez les sources et le résultat ensemble. Comparez-les sans perdre le fil.","Vea las fuentes y el resultado en una sola pantalla. Compárelos sin perder el hilo.","اعرض المصادر والنتيجة معًا وقارن بينها دون أن تفقد موضع القراءة.","הציגו את המקורות והתוצאה יחד והשוו ביניהם בלי לאבד את מקום הקריאה."],
    "words": ["Your words. Your way.","Vos mots, votre style.","Sus palabras, su estilo.","كلماتك وأسلوبك.","המילים שלכם, הסגנון שלכם."],
    "edit": ["Edit by hand, with AI, or both. You decide what changes.","Modifiez le texte vous-même, avec l’IA ou en combinant les deux. Vous décidez de chaque changement.","Edite el texto a mano, con IA o de ambas maneras. Usted decide qué cambiar.","عدّل النص بنفسك أو بمساعدة الذكاء الاصطناعي أو بالطريقتين معًا. أنت تقرّر ما يتغيّر.","ערכו בעצמכם, בעזרת בינה מלאכותית או בשילוב שתי הדרכים. אתם מחליטים מה לשנות."],
    "side_by_side": ["Sources, document and AI. Side by side.","Sources, document et IA côte à côte.","Fuentes, documento e IA en una sola vista.","المصادر والمستند والمساعد في شاشة واحدة.","המקורות, המסמך והסוכן זה לצד זה."],
    "screen": ["Browse your material on the left, write in the middle, and ask your AI on the right.","Parcourez vos sources à gauche, rédigez au centre et interrogez votre assistant à droite.","Examine sus fuentes a la izquierda, escriba en el centro y consulte a su asistente a la derecha.","تصفّح مصادرك على اليسار واكتب في الوسط واطرح أسئلتك على المساعد على اليمين.","עיינו במקורות משמאל, כתבו במרכז ושאלו את הסוכן מימין."],
    "screen_caption": ["A demo project with sample documents.","Projet de démonstration avec des documents d’exemple.","Proyecto de demostración con documentos de ejemplo.","مشروع توضيحي يضمّ مستندات نموذجية.","פרויקט הדגמה עם מסמכים לדוגמה."],
    "why_intro": ["Writing you can stand behind","Des écrits que vous pouvez défendre","Textos que puede respaldar","كتابة تستند إلى الأدلة","כתיבה שאפשר לעמוד מאחוריה"],
    "evidence": ["Write with evidence","Appuyez-vous sur des preuves","Escriba con fundamento","اكتب استنادًا إلى الأدلة","בססו את הכתיבה על ראיות"],
    "evidence_intro": ["Trace claims to the originals. Check before you share.","Retrouvez l’origine de chaque affirmation et vérifiez-la avant de partager votre texte.","Consulte el origen de cada afirmación y compruébela antes de compartir el texto.","ارجع إلى أصل كل معلومة وتحقّق منها قبل مشاركة النص.","חזרו למקור של כל טענה ובדקו אותה לפני השיתוף."],
    "control": ["Stay in control","Gardez la main","Mantenga el control","احتفظ بالتحكّم","השליטה בידיכם"],
    "control_intro": ["You review every change. Your documents and drafts stay in your own workspace.","Vous examinez chaque modification. Vos documents et vos brouillons restent dans votre espace de travail personnel.","Revise cada cambio. Sus documentos y borradores permanecen en su espacio de trabajo personal.","راجع كل تعديل. تبقى مستنداتك ومسوّداتك في مساحة عملك الخاصة.","אתם בודקים כל שינוי. המסמכים והטיוטות נשארים בסביבת העבודה האישית שלכם."],
    "faster": ["Move faster","Gagnez du temps","Avance más rápido","أنجز عملك بسرعة أكبر","התקדמו מהר יותר"],
    "faster_intro": ["From scattered sources to a polished result, with guidance along the way.","Passez de sources éparses à un document soigné, avec des conseils à chaque étape.","Pase de fuentes dispersas a un documento cuidado con orientación en cada paso.","انتقل من مصادر متفرّقة إلى مستند متقن بمساعدة إرشادات ترافقك في كل خطوة.","ממקורות מפוזרים למסמך מלוטש, עם הדרכה לאורך הדרך."],
    "choose": ["Choose your AI","Choisissez votre IA","Elija su IA","اختر مساعدك الذكي","בחרו את כלי הבינה המלאכותית"],
    "choose_intro": ["Your assistant. Your model. The choice stays yours.","Vous choisissez votre assistant et votre modèle.","Usted elige el asistente y el modelo.","أنت تختار المساعد والنموذج.","אתם בוחרים את הסוכן ואת המודל."],
    "how_intro": ["From a folder of material to a finished document","D’un dossier de sources à un document abouti","De una carpeta de fuentes a un documento terminado","من مجلد المصادر إلى مستند مكتمل","מתיקיית מקורות למסמך גמור"],
    "setup": ["Set up a project","Créez un projet","Cree un proyecto","أنشئ مشروعًا","צרו פרויקט"],
    "setup_intro": ["Open a project folder on your computer.","Ouvrez un dossier de projet sur votre ordinateur.","Abra una carpeta de proyecto en su ordenador.","افتح مجلد مشروع على حاسوبك.","פתחו תיקיית פרויקט במחשב שלכם."],
    "add": ["Add your material","Ajoutez vos sources","Añada sus materiales","أضف موادّك","הוסיפו חומר"],
    "add_intro": ["Add documents, notes and scans. EditorLM makes them ready to search.","Ajoutez des documents, des notes et des pages numérisées. EditorLM les prépare pour la recherche.","Añada documentos, notas y archivos escaneados. EditorLM los prepara para que pueda buscar en ellos.","أضف المستندات والملاحظات والصفحات الممسوحة ضوئيًا. يهيّئها EditorLM للبحث فيها.","הוסיפו מסמכים, הערות וסריקות. EditorLM יכין אותם לחיפוש."],
    "ask": ["Ask the agent","Interrogez l’assistant","Consulte al asistente","اسأل المساعد","שאלו את הסוכן"],
    "ask_intro": ["Choose your AI. Plan, write and refine together.","Choisissez votre IA. Ensemble, préparez le plan, rédigez et améliorez le texte.","Elija su IA y trabaje con ella para planificar, redactar y mejorar el texto.","اختر مساعد الذكاء الاصطناعي ثم خطّط واكتب وحسّن النص معه.","בחרו את כלי הבינה המלאכותית. תכננו, כתבו ושפרו יחד."],
    "confident": ["Deliver with confidence","Partagez en toute confiance","Entregue con confianza","سلّم عملك بثقة","מסרו את המסמך בביטחון"],
    "confident_intro": ["Check against the originals. Export a document ready to share.","Vérifiez le texte à l’aide des originaux. Exportez un document prêt à partager.","Compare el texto con los originales. Exporte un documento listo para compartir.","قارن النص بالمصادر الأصلية، ثم صدّر مستندًا جاهزًا للمشاركة.","השוו את הטקסט למקורות וייצאו מסמך מוכן לשיתוף."],
    "plan": ["Plan","Plan","Planificación","التخطيط","תכנון"],
    "draft": ["Draft","Rédaction","Redacción","المسوّدة","טיוטה"],
    "review": ["Review and verify","Relecture et vérification","Revisión y verificación","المراجعة والتحقق","סקירה ואימות"],
    "finish": ["Finalize","Finalisation","Finalización","الإخراج النهائي","הכנה למסירה"],
    "medical_docs": ["Medical documents.","Documents médicaux.","Documentación médica.","مستندات طبية.","מסמכים רפואיים."],
    "committee": ["Smart preparation for committees.","Préparez votre dossier pour la commission.","Prepare su expediente para la comisión.","استعداد منظّم للجان الطبية.","הכנה חכמה לוועדות."],
    "medical_intro": ["Turn a stack of medical records into a clear, referenced case file — with your chosen AI.","Avec l’IA de votre choix, transformez une pile de documents médicaux en un dossier clair et référencé.","Con la IA que elija, convierta un conjunto de documentos médicos en un expediente claro con referencias a las fuentes.","حوّل مجموعة من السجلات الطبية إلى ملف واضح وموثّق بمساعدة الذكاء الاصطناعي الذي تختاره.","הפכו ערימת מסמכים רפואיים לתיק מסודר עם הפניות למקורות, בעזרת הסוכן שתבחרו."],
    "impairment": ["Sort material by impairment","Classement par déficience","Clasificación por deficiencia","تصنيف المستندات حسب القصور الوظيفي","מיון החומר לפי ליקוי"],
    "impairment_intro": ["Every document placed where it belongs.","Chaque document trouve sa place.","Cada documento ocupa el lugar que le corresponde.","لكل مستند مكانه المناسب.","כל מסמך במקומו."],
    "summaries": ["Summaries by topic","Synthèses par thème","Resúmenes por tema","ملخّصات حسب الموضوع","סיכומים לפי נושא"],
    "summaries_intro": ["Clear, organized medical summaries.","Des synthèses médicales claires et structurées.","Resúmenes médicos claros y organizados.","ملخّصات طبية واضحة ومنظّمة.","סיכומים רפואיים ברורים ומסודרים."],
    "source_links": ["Links back to the source","Liens vers les sources","Enlaces a las fuentes","روابط للمصادر","קישורים למקורות"],
    "source_links_intro": ["Each statement points to its original page.","Chaque affirmation renvoie à la page d’origine.","Cada afirmación remite a su página de origen.","تحيل كل معلومة إلى صفحتها الأصلية.","כל טענה מפנה לעמוד המקורי."],
    "missing": ["Spot missing evidence","Pièces manquantes","Detecte las pruebas que faltan","تحديد الأدلة الناقصة","איתור ראיות חסרות"],
    "missing_intro": ["Gaps are flagged before the committee does.","Repérez les lacunes avant le passage en commission.","Detecte las lagunas antes de que lo haga la comisión.","تعرّف على النواقص قبل عرض الملف على اللجنة.","אתרו חוסרים לפני הדיון בוועדה."],
    "committee_ready": ["A file ready for the committee","Dossier prêt pour la commission","Expediente listo para la comisión","ملف جاهز للجنة","תיק מוכן לוועדה"],
    "committee_ready_intro": ["Relevant original pages collected into one PDF.","Les pages originales utiles sont réunies dans un seul PDF.","Las páginas originales pertinentes se reúnen en un solo PDF.","تُجمع الصفحات الأصلية ذات الصلة في ملف PDF واحد.","העמודים המקוריים הרלוונטיים מרוכזים בקובץ PDF אחד."],
    "cloud_write": ["Open your workspace. Start writing.","Ouvrez votre espace de travail et commencez à écrire.","Abra su espacio de trabajo y empiece a escribir.","افتح مساحة عملك وابدأ الكتابة.","פתחו את סביבת העבודה והתחילו לכתוב."],
    "desktop_start": ["Start a free trial on your computer or sign in to download EditorLM.","Essayez EditorLM gratuitement sur votre ordinateur ou connectez-vous pour le télécharger.","Pruebe EditorLM gratis en su ordenador o inicie sesión para descargarlo.","جرّب EditorLM مجانًا على حاسوبك أو سجّل الدخول لتنزيله.","התחילו ניסיון חינם במחשב או היכנסו לחשבון כדי להוריד את EditorLM."],
    "trial_summary": ["Keep your project files on your computer. Your free desktop trial includes 200 credits for one calendar month. No payment card is required.","Conservez les fichiers du projet sur votre ordinateur. L’essai gratuit comprend 200 crédits pour un mois civil. Aucune carte bancaire n’est requise.","Guarde los archivos de su proyecto en su ordenador. La prueba gratuita incluye 200 créditos durante un mes natural. No necesita tarjeta de pago.","احتفظ بملفات مشروعك على حاسوبك. تشمل التجربة المجانية 200 وحدة رصيد لمدة شهر تقويمي واحد. لا تحتاج إلى بطاقة دفع.","קובצי הפרויקט נשמרים במחשב שלכם. הניסיון בחינם כולל 200 קרדיטים למשך חודש קלנדרי אחד. אין צורך בכרטיס אשראי."],
    "trial_desktop": ["Start free desktop trial","Essai gratuit sur ordinateur","Probar gratis en mi equipo","بدء تجربة مجانية على الحاسوب","התחלת ניסיון חינם במחשב"],
    "download_interface": ["The EditorLM desktop interface is available in English and Hebrew.","L’interface d’EditorLM sur ordinateur est disponible en anglais et en hébreu.","La interfaz de EditorLM para ordenador está disponible en inglés y hebreo.","تتوفّر واجهة EditorLM على الحاسوب بالإنجليزية والعبرية.","ממשק EditorLM במחשב זמין באנגלית ובעברית."],
    "downloads": ["Choose a download","Choisir un téléchargement","Elegir una descarga","اختيار إصدار للتنزيل","בחירת הורדה"],
    "cloud_limits": ["Cloud access is limited to existing accounts and invited users. You can work on your computer with EditorLM Desktop.","L’accès au cloud est réservé aux titulaires d’un compte existant et aux personnes invitées. Vous pouvez travailler sur votre ordinateur avec EditorLM Desktop.","El acceso a la nube está limitado a cuentas existentes y a usuarios con invitación. Puede trabajar en su ordenador con EditorLM Desktop.","يقتصر الوصول إلى السحابة على أصحاب الحسابات القائمة ومن تلقّوا دعوة. يمكنك العمل على حاسوبك باستخدام EditorLM Desktop.","הגישה לענן מיועדת לבעלי חשבונות קיימים ולמוזמנים בלבד. אפשר לעבוד במחשב עם EditorLM Desktop."],
    "cloud_unavailable": ["New cloud sign-ups paused","Inscriptions au cloud suspendues","Nuevas altas en la nube suspendidas","التسجيل في السحابة متوقف مؤقتًا","הרשמה חדשה לענן מושהית"],
    "workspace_note": ["In the cloud, your project files and search index stay in your personal cloud workspace on Azure. On desktop they stay on your computer, where you manage backups.","Dans le cloud, les fichiers de votre projet et l’index de recherche restent dans votre espace personnel sur Azure. Sur ordinateur, ils restent sur votre machine et vous gérez les sauvegardes.","En la nube, los archivos del proyecto y el índice de búsqueda permanecen en su espacio personal de Azure. En la versión de escritorio se guardan en su ordenador y usted gestiona las copias de seguridad.","في السحابة، تبقى ملفات مشروعك وفهرس البحث في مساحة عملك الشخصية على Azure. وفي إصدار الحاسوب، تبقى على جهازك وتتولّى أنت إدارة النسخ الاحتياطية.","בענן קובצי הפרויקט ואינדקס החיפוש נשארים בסביבת העבודה האישית שלכם ב־Azure. בגרסת המחשב הם נשארים במחשב שלכם והגיבוי באחריותכם."],
    "closing": ["Precise planning. Strong content.","Un plan précis. Un contenu solide.","Un plan preciso. Un contenido sólido.","تخطيط دقيق ومحتوى متين.","תכנון מדויק. תוכן מבוסס."],
    "closing_intro": ["Choose a workspace and add the sources you want to write from.","Choisissez un espace de travail et ajoutez les sources qui serviront à la rédaction.","Elija un espacio de trabajo y añada las fuentes en las que quiera basarse para escribir.","اختر مساحة عمل وأضف المصادر التي تريد الاستناد إليها في الكتابة.","בחרו סביבת עבודה והוסיפו את המקורות שעליהם תרצו לבסס את הכתיבה."],
    "credit": ["Created by Gilad Markman","Créé par Gilad Markman","Creado por Gilad Markman","من إعداد Gilad Markman","נוצר על ידי גלעד מרקמן"],
    "terms": ["Desktop trial terms","Conditions de l’essai sur ordinateur","Condiciones de la prueba de escritorio","شروط تجربة إصدار الحاسوب","תנאי הניסיון במחשב"],
    "privacy": ["Desktop trial privacy","Confidentialité de l’essai sur ordinateur","Privacidad de la prueba de escritorio","خصوصية تجربة إصدار الحاسوب","פרטיות בניסיון למחשב"],
    "desktop_account": ["My desktop account","Mon compte Desktop","Mi cuenta de escritorio","حسابي لإصدار الحاسوب","החשבון שלי בגרסת המחשב"],
    "original_account": ["Original cloud account","Compte cloud d’origine","Cuenta original en la nube","حساب السحابة الأصلي","חשבון הענן המקורי"]
  };
  const languages = ["en", "fr", "es", "ar", "he"];
  const picker = document.getElementById("site-language");
  const label = picker?.closest("label.site-language");
  if (!label || !Object.keys(messages).length) return;

  const shared = location.origin === "https://editorlm.com" || location.origin === "https://www.editorlm.com";
  const localKey = "editorlm.displayLanguage";
  let current = "en";

  function cookieChoice() {
    if (!shared) return;
    try {
      const code = document.cookie.match(/(?:^|;\s*)__Secure-editorlm-display=([^;]*)/)?.[1];
      if (languages.includes(code)) return code;
    } catch { /* Cookies may be blocked. */ }
  }

  function remember(code) {
    if (shared) {
      try {
        document.cookie = "__Secure-editorlm-display=" + code +
          ";Domain=editorlm.com;Path=/;Max-Age=31536000;SameSite=Lax;Secure";
        if (cookieChoice() === code) return;
      } catch { /* Fall back to this origin only. */ }
    }
    try { localStorage.setItem(localKey, code); } catch { /* Keep the in-page choice. */ }
  }

  function display(code) {
    const column = languages.indexOf(code);
    if (column < 0) return;
    current = code;
    document.documentElement.lang = code;
    document.documentElement.dir = code === "ar" || code === "he" ? "rtl" : "ltr";
    picker.value = code;

    function translate(selector, marker, attribute) {
      for (const element of document.querySelectorAll(selector)) {
        if (element.closest("form, input, select, textarea, script, style")) continue;
        if (element.closest("svg") && !element.matches("svg > title[data-ui]")) continue;
        const row = messages[element.getAttribute(marker)];
        if (!Array.isArray(row)) continue;
        const value = row[column] || row[0];
        if (typeof value !== "string") continue;
        if (attribute) element.setAttribute(attribute, value);
        else if (!element.childElementCount) element.textContent = value;
      }
    }
    translate("[data-ui]", "data-ui");
    translate("img[data-ui-alt]", "data-ui-alt", "alt");
    translate("[data-ui-aria-label]", "data-ui-aria-label", "aria-label");
    translate('meta[name="description"][data-ui-content]', "data-ui-content", "content");
  }

  function restore() {
    let choice = cookieChoice();
    if (!choice) {
      try { choice = localStorage.getItem(localKey); } catch { /* Storage is optional. */ }
    }
    display(languages.includes(choice) ? choice : current);
  }

  picker.addEventListener("change", () => {
    const code = picker.value;
    if (!languages.includes(code)) { picker.value = current; return; }
    display(code);
    remember(code);
  });
  window.addEventListener("pageshow", event => { if (event.persisted) restore(); });
  restore();
  label.hidden = false;
})();
