'use strict';
const {message} = require('./languages.js');

// Only local, fixed descriptions. The wire payload uses the original event IDs.
const messages = {
  source_locked: {en:'File locked or being saved', he:'קובץ נעול או בשמירה', fr:'Fichier verrouillé ou en cours d’enregistrement', es:'Archivo bloqueado o en proceso de guardado', ar:'الملف مقفل أو قيد الحفظ'},
  source_registry_failed: {en:'Document registration failed', he:'תקלה ברישום מסמכים', fr:'Échec de l’enregistrement des documents', es:'Error al registrar documentos', ar:'تعذّر تسجيل المستندات'},
  source_ocr_consent: {en:'OCR permission needed', he:'חסר אישור OCR', fr:'Autorisation OCR nécessaire', es:'Falta el permiso de OCR', ar:'يلزم إذن التعرّف الضوئي على الحروف'},
  source_ocr_allowance: {en:'OCR page limit reached', he:'מגבלת עמודים לזיהוי טקסט', fr:'Limite de pages OCR atteinte', es:'Se alcanzó el límite de páginas de OCR', ar:'تم بلوغ الحدّ الأقصى لصفحات التعرّف الضوئي'},
  source_ocr_failed: {en:'OCR failed', he:'תקלה בזיהוי טקסט', fr:'Échec de la reconnaissance de texte', es:'Error de reconocimiento de texto', ar:'تعذّر التعرّف على النص'},
  source_index_failed: {en:'Search preparation failed', he:'תקלה בהכנה לחיפוש', fr:'Échec de la préparation à la recherche', es:'Error al preparar la búsqueda', ar:'تعذّر التجهيز للبحث'},
  source_review_failed: {en:'Source review failed', he:'תקלה בבדיקת מקור', fr:'Échec de la vérification d’une source', es:'Error al revisar una fuente', ar:'تعذّرت مراجعة المصدر'},
  source_pdf_failed: {en:'PDF processing failed', he:'תקלה בעיבוד PDF', fr:'Échec du traitement PDF', es:'Error al procesar un PDF', ar:'تعذّرت معالجة ملف PDF'},
  source_office_failed: {en:'Office document processing failed', he:'תקלה בעיבוד מסמך Office', fr:'Échec du traitement d’un document Office', es:'Error al procesar un documento de Office', ar:'تعذّرت معالجة مستند Office'},
  source_email_failed: {en:'Email processing failed', he:'תקלה בעיבוד דואר', fr:'Échec du traitement du courriel', es:'Error al procesar el correo', ar:'تعذّرت معالجة البريد الإلكتروني'},
  source_text_failed: {en:'Text processing failed', he:'תקלה בעיבוד טקסט', fr:'Échec du traitement du texte', es:'Error al procesar el texto', ar:'تعذّرت معالجة النص'},
  source_other_failed: {en:'Document processing failed', he:'תקלה בעיבוד מסמך', fr:'Échec du traitement du document', es:'Error al procesar el documento', ar:'تعذّرت معالجة المستند'},
  project_setup_failed: {en:'Project setup failed', he:'תקלה בהכנת הפרויקט', fr:'Échec de la préparation du projet', es:'Error al preparar el proyecto', ar:'تعذّر إعداد المشروع'},
  account_unavailable: {en:'Account service unavailable', he:'שירות החשבון לא זמין', fr:'Service de compte indisponible', es:'Servicio de cuentas no disponible', ar:'خدمة الحساب غير متاحة'},
  sign_in_required: {en:'Sign-in required', he:'נדרשת כניסה', fr:'Connexion requise', es:'Debe iniciar sesión', ar:'يلزم تسجيل الدخول'},
  subscription_required: {en:'Subscription required', he:'נדרש מנוי', fr:'Abonnement requis', es:'Se necesita una suscripción', ar:'يلزم اشتراك'},
  update_failed: {en:'Update failed', he:'עדכון נכשל', fr:'Échec de la mise à jour', es:'Error de actualización', ar:'فشل التحديث'},
  agent_install_failed: {en:'Assistant setup failed', he:'הכנת סוכן נכשלה', fr:'Échec de la préparation d’un assistant', es:'Error al configurar el asistente', ar:'تعذّر إعداد المساعد'},
  agent_engine_timeout: {en:'Codex startup check timed out', he:'בדיקת הפעלת Codex לא הסתיימה בזמן', fr:'Délai dépassé au démarrage de Codex', es:'Se agotó el tiempo de comprobación de inicio de Codex', ar:'انتهت مهلة فحص تشغيل Codex'},
  agent_registration: {en:'Assistant registration or file verification failed', he:'רישום הסוכן או אימות הקבצים נכשלו', fr:'Échec de l’enregistrement de l’assistant ou de la vérification des fichiers', es:'Error al registrar el asistente o verificar los archivos', ar:'تعذّر تسجيل المساعد أو التحقّق من الملفات'},
  update_window_failed: {en:'Update window unavailable', he:'חלון העדכון לא נפתח', fr:'Fenêtre de mise à jour indisponible', es:'Ventana de actualización no disponible', ar:'تعذّر فتح نافذة التحديث'},
  update_save_incomplete: {en:'Save did not finish', he:'השמירה לפני עדכון לא הושלמה', fr:'Enregistrement incomplet', es:'Guardado incompleto', ar:'لم يكتمل الحفظ قبل التحديث'},
  update_windows_waiting: {en:'Waiting for the Windows installer', he:'ממתינים לפתיחת המתקין ב־Windows', fr:'En attente du programme d’installation Windows', es:'Esperando al instalador de Windows', ar:'في انتظار برنامج تثبيت Windows'},
  update_wait_cancelled: {en:'Installer wait cancelled', he:'ההמתנה לפתיחת המתקין בוטלה', fr:'Attente de l’installation annulée', es:'Espera del instalador cancelada', ar:'أُلغي انتظار فتح برنامج التثبيت'},
  update_windows_timeout: {en:'Windows installer timed out', he:'לא התקבלה תשובה מ־Windows לפתיחת המתקין', fr:'Délai dépassé pour le programme d’installation Windows', es:'Se agotó el tiempo de espera del instalador de Windows', ar:'انتهت مهلة انتظار برنامج تثبيت Windows'},
  update_windows_stopped: {en:'Windows installer stopped', he:'פתיחת המתקין נעצרה ב־Windows', fr:'Programme d’installation Windows arrêté', es:'Instalador de Windows detenido', ar:'توقّف برنامج تثبيت Windows'},
  installation: {en:'Installation and startup check', he:'בדיקת התקנה והפעלה', fr:'Vérification de l’installation et du démarrage', es:'Comprobación de instalación e inicio', ar:'فحص التثبيت وبدء التشغيل'},
  englishReview: {en:'Report approval in English', he:'אישור הדיווח באנגלית', fr:'Confirmation d’envoi en anglais', es:'Confirmación del envío en inglés', ar:'تأكيد إرسال التقرير باللغة الإنجليزية'},
  send: {en:'Send to Support', he:'שלח לתמיכה', fr:'Envoyer à l’assistance', es:'Enviar a soporte', ar:'إرسال إلى الدعم'},
  save: {en:'Save locally', he:'שמור במחשב', fr:'Enregistrer sur l’ordinateur', es:'Guardar en el equipo', ar:'حفظ على الجهاز'},
  cancel: {en:'Cancel', he:'ביטול', fr:'Annuler', es:'Cancelar', ar:'إلغاء'},
  view: {en:'View full report', he:'הצג את הדוח המלא', fr:'Voir le rapport complet', es:'Ver el informe completo', ar:'عرض التقرير كاملًا'},
  local: {en:'Local diagnosis', he:'אבחון מקומי', fr:'Diagnostic local', es:'Diagnóstico local', ar:'التشخيص المحلي'},
  noReceipt: {en:'Support did not confirm receipt.', he:'לא התקבל אישור קליטה מהתמיכה.', fr:'L’assistance n’a pas confirmé la réception.', es:'Soporte no confirmó la recepción.', ar:'لم يؤكّد فريق الدعم استلام التقرير.'},
  saveReport: {en:'Save report locally', he:'שמור דוח במחשב', fr:'Enregistrer le rapport sur l’ordinateur', es:'Guardar el informe en el equipo', ar:'حفظ التقرير على الجهاز'},
  close: {en:'Close', he:'סגור', fr:'Fermer', es:'Cerrar', ar:'إغلاق'},
  received: {en:'Support received your report', he:'הדוח התקבל בתמיכה', fr:'L’assistance a reçu votre rapport', es:'Soporte ha recibido su informe', ar:'استلم فريق الدعم تقريرك'},
  saveFailed: {en:'Could not prepare or save the diagnostic report.', he:'לא ניתן להכין או לשמור את דוח האבחון.', fr:'Impossible de préparer ou d’enregistrer le rapport de diagnostic.', es:'No se pudo preparar o guardar el informe de diagnóstico.', ar:'تعذّر إعداد تقرير التشخيص أو حفظه.'}
};

// These reviewed notices are not part of the ordinary translation fallback.
function approval(locale) {
  if (locale === 'he') return {
    message:'לשלוח דוח תקלה לתמיכת EditorLM?',
    detail:'הדוח כולל מידע טכני בלבד. לא נשלחים מסמכים, תוכן שיחות או פרטים אישיים.'
  };
  const note = locale === 'en' ? '' : message(messages,locale,'englishReview') + '\n';
  return {
    message:note + 'Send a report to EditorLM Support?',
    detail:'The report contains technical data only. It excludes personal details and the contents of documents and chats.'
  };
}
module.exports = {messages, approval};
