import { message, type MessageTable } from "./interfaceLocale.js";

// Extension UI only. Account consent policy and the credit price list use their own English text.
export const transcriptionMessages = {
  approvalQuestion: {
    en: "Allow transcription by {name}?",
    fr: "Autoriser la transcription par {name} ?",
    es: "¿Permitir la transcripción con {name}?",
    ar: "هل تسمح بتفريغ الصوت عبر {name}؟",
    he: "לאפשר תמלול באמצעות {name}?",
  },
  approve: {
    en: "Allow and continue",
    fr: "Autoriser et continuer",
    es: "Permitir y continuar",
    ar: "السماح والمتابعة",
    he: "אישור והמשך",
  },
  cancel: {
    en: "Cancel",
    fr: "Annuler",
    es: "Cancelar",
    ar: "إلغاء",
    he: "ביטול",
  },
  review: {
    en: "Review permissions in account",
    fr: "Vérifier les autorisations du compte",
    es: "Revisar permisos de la cuenta",
    ar: "مراجعة أذونات الحساب",
    he: "בדיקת הרשאות בחשבון",
  },
  unavailable: {
    en: "Could not verify transcription permission for {name}. You can review it in your account.",
    fr: "Impossible de vérifier l’autorisation de transcription pour {name}. Vous pouvez la consulter dans votre compte.",
    es: "No se pudo comprobar el permiso de transcripción para {name}. Puedes revisarlo en tu cuenta.",
    ar: "تعذّر التحقق من إذن تفريغ الصوت عبر {name}. يمكنك مراجعته في حسابك.",
    he: "אי אפשר לאמת את הרשאת התמלול ל־{name} כרגע. אפשר לבדוק אותה בחשבון.",
  },
  openCurrent: {
    en: "Open current recording",
    fr: "Ouvrir l’enregistrement actuel",
    es: "Abrir la grabación actual",
    ar: "فتح التسجيل الحالي",
    he: "פתח את הגרסה הנוכחית",
  },
  replaced: {
    en: "This reference belongs to an earlier version of the recording. The file was replaced, so the cited moment may be elsewhere in the current recording.",
    fr: "Cette référence renvoie à une ancienne version de l’enregistrement. Le fichier a été remplacé et le passage cité peut se trouver ailleurs.",
    es: "Esta referencia corresponde a una versión anterior de la grabación. El archivo se ha sustituido y el fragmento citado puede estar en otra posición.",
    ar: "يشير هذا المرجع إلى نسخة سابقة من التسجيل. استُبدل الملف وقد يكون المقطع المشار إليه في موضع آخر.",
    he: "ההפניה שייכת לגרסה קודמת של ההקלטה. הקובץ הוחלף, ולכן ייתכן שהרגע המצוטט נמצא במקום אחר.",
  },
  selectTranscript: {
    en: "Open a transcript in work/transcripts and select its lines.",
    fr: "Ouvrez une transcription dans work/transcripts et sélectionnez des lignes.",
    es: "Abre una transcripción en work/transcripts y selecciona las líneas.",
    ar: "افتح ملف تفريغ من ‎work/transcripts‎ وحدّد أسطره.",
    he: "פתחו תמליל מתוך ‎work/transcripts‎ ובחרו בו שורות.",
  },
  selectTime: {
    en: "Select at least one transcript line with a time range.",
    fr: "Sélectionnez au moins une ligne de transcription avec un intervalle de temps.",
    es: "Selecciona al menos una línea de la transcripción con un intervalo de tiempo.",
    ar: "حدّد سطرًا واحدًا على الأقل يتضمّن نطاقًا زمنيًا.",
    he: "בחרו לפחות שורת תמליל אחת עם טווח זמן.",
  },
  reveal: {
    en: "Reveal",
    fr: "Afficher le dossier",
    es: "Mostrar en la carpeta",
    ar: "عرض في المجلد",
    he: "הצג בתיקייה",
  },
  savedIn: {
    en: "Saved {name} in {folder}.",
    fr: "{name} enregistré dans {folder}.",
    es: "Se guardó {name} en {folder}.",
    ar: "تم حفظ {name} في {folder}.",
    he: "הקטע {name} נשמר בתיקייה {folder}.",
  },
  saveFailed: {
    en: "EditorLM could not save the clip.",
    fr: "EditorLM n’a pas pu enregistrer l’extrait.",
    es: "EditorLM no pudo guardar el fragmento.",
    ar: "تعذّر على EditorLM حفظ المقطع.",
    he: "לא ניתן לשמור את הקטע.",
  },
  openFailed: {
    en: "EditorLM could not open the recording.",
    fr: "EditorLM n’a pas pu ouvrir l’enregistrement.",
    es: "EditorLM no pudo abrir la grabación.",
    ar: "تعذّر على EditorLM فتح التسجيل.",
    he: "לא ניתן לפתוח את ההקלטה.",
  },
  correctionsFailed: {
    en: "EditorLM could not apply the transcript corrections.",
    fr: "EditorLM n’a pas pu appliquer les corrections à la transcription.",
    es: "EditorLM no pudo aplicar las correcciones a la transcripción.",
    ar: "تعذّر على EditorLM تطبيق تصحيحات التفريغ.",
    he: "לא ניתן להחיל את התיקונים בתמליל.",
  },
  editsRejected: {
    en: "The timestamp brackets changed on lines {lines}. Corrections on those lines were not applied.",
    fr: "Les crochets de l’horodatage ont changé aux lignes {lines}. Les corrections de ces lignes n’ont pas été appliquées.",
    es: "Cambiaron los corchetes de las marcas de tiempo en las líneas {lines}. Las correcciones de esas líneas no se aplicaron.",
    ar: "تغيّرت أقواس الطوابع الزمنية في الأسطر {lines}. لم تُطبّق التصحيحات على تلك الأسطر.",
    he: "הסוגריים של חותמות הזמן השתנו בשורות {lines}. התיקונים בשורות האלה לא נקלטו.",
  },
  previousCopy: {
    en: "The transcript of the earlier recording was saved in {file}.",
    fr: "La transcription de l’ancien enregistrement a été conservée dans {file}.",
    es: "La transcripción de la grabación anterior se guardó en {file}.",
    ar: "تم حفظ تفريغ التسجيل السابق في {file}.",
    he: "התמליל של ההקלטה הקודמת נשמר בקובץ {file}.",
  },
  play: {
    en: "Play this segment of the recording",
    fr: "Lire cet extrait de l’enregistrement",
    es: "Reproducir este fragmento de la grabación",
    ar: "تشغيل هذا المقطع من التسجيل",
    he: "נגן את הקטע בהקלטה",
  },
  playHint: {
    en: "Hold {key} and click the time range at the start of a line to play the segment.",
    fr: "Maintenez {key} et cliquez sur l’intervalle de temps en début de ligne pour lire l’extrait.",
    es: "Mantén pulsada la tecla {key} y haz clic en el intervalo de tiempo al principio de la línea para reproducir el fragmento.",
    ar: "لتشغيل المقطع، اضغط باستمرار على {key} وانقر على النطاق الزمني في بداية السطر.",
    he: "לניגון הקטע, החזיקו את {key} ולחצו על טווח הזמן בתחילת השורה.",
  },
  verifyTranscript: {
    en: "Check that the transcript is saved and matches the current recording, then try again.",
    fr: "Vérifiez que la transcription est enregistrée et correspond à l’enregistrement actuel, puis réessayez.",
    es: "Comprueba que la transcripción esté guardada y corresponda a la grabación actual. Después vuelve a intentarlo.",
    ar: "تأكّد من حفظ التفريغ ومطابقته للتسجيل الحالي ثم أعد المحاولة.",
    he: "בדקו שהתמליל שמור ומתאים להקלטה הנוכחית, ואז נסו שוב.",
  },
  clipRange: {
    en: "Select at least 0.2 seconds.",
    fr: "Sélectionnez au moins 0,2 seconde.",
    es: "Selecciona al menos 0,2 segundos.",
    ar: "حدّد 0.2 ثانية على الأقل.",
    he: "בחרו קטע של 0.2 שניות לפחות.",
  },
  clipName: {
    en: "This clip name is already in use. Rename an earlier clip and try again.",
    fr: "Ce nom est déjà utilisé. Renommez un extrait précédent et réessayez.",
    es: "Este nombre ya está en uso. Cambia el nombre de un fragmento anterior y vuelve a intentarlo.",
    ar: "هذا الاسم مستخدم بالفعل. غيّر اسم مقطع سابق ثم أعد المحاولة.",
    he: "כבר קיים קטע בשם הזה. שנו את שמו של קטע קודם ונסו שוב.",
  },
  clipChanged: {
    en: "The recording changed. Wait for it to be registered again, then select the segment again.",
    fr: "L’enregistrement a changé. Attendez que sa nouvelle version soit prise en compte, puis sélectionnez à nouveau l’extrait.",
    es: "La grabación ha cambiado. Espera a que se registre de nuevo y vuelve a seleccionar el fragmento.",
    ar: "تغيّر التسجيل. انتظر حتى تتم فهرسته من جديد ثم حدّد المقطع مرة أخرى.",
    he: "ההקלטה השתנתה. המתינו לרישום הגרסה החדשה ובחרו שוב את הקטע.",
  },
  unregistered: {
    en: "The recording is not registered.",
    fr: "L’enregistrement ne figure pas dans le projet.",
    es: "La grabación no está registrada.",
    ar: "هذا التسجيل غير مدرج في المشروع.",
    he: "ההקלטה אינה רשומה בפרויקט.",
  },
  invalidLink: {
    en: "Invalid recording link.",
    fr: "Lien d’enregistrement non valide.",
    es: "El enlace a la grabación no es válido.",
    ar: "رابط التسجيل غير صالح.",
    he: "הקישור להקלטה אינו תקין.",
  },
  invalidRange: {
    en: "Invalid recording range.",
    fr: "L’intervalle de l’enregistrement n’est pas valide.",
    es: "El intervalo de la grabación no es válido.",
    ar: "النطاق الزمني للتسجيل غير صالح.",
    he: "טווח הזמנים בהקלטה אינו תקין.",
  },
  deleted: {
    en: "The recording referenced by this link was deleted.",
    fr: "L’enregistrement indiqué par ce lien a été supprimé.",
    es: "Se eliminó la grabación a la que apunta este enlace.",
    ar: "حُذف التسجيل الذي يشير إليه هذا الرابط.",
    he: "ההקלטה שאליה מפנה הקישור נמחקה.",
  },
  identity: {
    en: "Resolve the source identity before opening it as evidence.",
    fr: "Confirmez l’identité de la source avant de l’ouvrir comme référence.",
    es: "Confirma la identidad de la fuente antes de abrirla como referencia.",
    ar: "حدّد هوية المصدر قبل فتحه كمرجع.",
    he: "יש לזהות את המקור לפני פתיחתו כאסמכתה.",
  },
  notMedia: {
    en: "The registered target is not a recording.",
    fr: "Le fichier enregistré n’est pas un enregistrement audio ou vidéo.",
    es: "El archivo registrado no es una grabación.",
    ar: "الملف المدرج ليس تسجيلًا.",
    he: "הקובץ הרשום אינו הקלטה.",
  },
  changed: {
    en: "The recording changed since registration; wait for it to be registered again, then retry.",
    fr: "L’enregistrement a changé. Attendez la mise à jour de la liste des sources puis réessayez.",
    es: "La grabación ha cambiado. Espera a que se registre de nuevo y vuelve a intentarlo.",
    ar: "تغيّر التسجيل. انتظر حتى يتم تسجيله من جديد ثم أعد المحاولة.",
    he: "ההקלטה השתנתה. המתינו לרישומה מחדש ונסו שוב.",
  },
} satisfies MessageTable;

export function transcriptionText(locale: string, key: keyof typeof transcriptionMessages, params?: Record<string, string>): string {
  return message(transcriptionMessages, locale, key, params);
}

// Match only the media resolver's fixed, actionable messages. Do not show raw paths or file errors.
const recordingErrors = ["invalidLink", "invalidRange", "deleted", "identity", "notMedia", "changed"] as const;

export function recordingOpenError(locale: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : "";
  const key = reason === "The recording in this link is not registered." || reason === transcriptionMessages.unregistered.en
    ? "unregistered"
    : recordingErrors.find(id => transcriptionMessages[id].en === reason) ?? "openFailed";
  return transcriptionText(locale, key);
}
