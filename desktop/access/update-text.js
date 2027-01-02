'use strict';
// Shared by the progress view and the native installer confirmation.
// A localized caption never selects an action or supplies a signature result.
(function (languages) {
  const messages = {
    title: {en:'EditorLM update', he:'עדכון EditorLM', fr:'Mise à jour d’EditorLM', es:'Actualización de EditorLM', ar:'تحديث EditorLM'},
    progress: {en:'Update progress', he:'התקדמות העדכון', fr:'Progression de la mise à jour', es:'Progreso de la actualización', ar:'تقدّم التحديث'},
    checking: {en:'Checking for updates…', he:'בודקים אם קיים עדכון…', fr:'Recherche de mises à jour…', es:'Buscando actualizaciones…', ar:'جارٍ البحث عن تحديثات…'},
    current: {en:'EditorLM is up to date. No installation is needed.', he:'הגרסה המותקנת מעודכנת. אין צורך להתקין דבר.', fr:'EditorLM est à jour. Aucune installation n’est nécessaire.', es:'EditorLM está al día. No es necesario instalar nada.', ar:'لديك أحدث إصدار من EditorLM. لا يلزم تثبيت أي شيء.'},
    unavailable: {
      en:'Could not check for updates. Check your connection and try again.',
      he:'לא ניתן לבדוק עדכון כעת. בדוק את החיבור ונסה שוב.',
      fr:'Impossible de rechercher des mises à jour. Vérifiez votre connexion et réessayez.',
      es:'No se pudieron buscar actualizaciones. Compruebe la conexión y vuelva a intentarlo.',
      ar:'تعذّر البحث عن تحديثات الآن. تحقّق من الاتصال وأعد المحاولة.'
    },
    connecting: {en:'Connecting to download the update…', he:'מתחברים להורדת העדכון…', fr:'Connexion pour télécharger la mise à jour…', es:'Conectando para descargar la actualización…', ar:'جارٍ الاتصال لتنزيل التحديث…'},
    downloading: {
      en:'Downloading the update. You can keep working until it finishes.',
      he:'מורידים את העדכון. אפשר להמשיך לעבוד עד סיום ההורדה.',
      fr:'Téléchargement de la mise à jour. Vous pouvez continuer à travailler.',
      es:'Descargando la actualización. Puede seguir trabajando hasta que termine.',
      ar:'جارٍ تنزيل التحديث. يمكنك مواصلة العمل حتى يكتمل التنزيل.'
    },
    retrying: {
      en:'Connection interrupted. Trying to resume the download…',
      he:'החיבור נקטע. מנסים להמשיך את ההורדה אוטומטית…',
      fr:'Connexion interrompue. Tentative de reprise du téléchargement…',
      es:'Se interrumpió la conexión. Intentando reanudar la descarga…',
      ar:'انقطع الاتصال. جارٍ استئناف التنزيل تلقائيًا…'
    },
    verifying: {en:'Download complete. Verifying the file…', he:'ההורדה הסתיימה. מאמתים את הקובץ…', fr:'Téléchargement terminé. Vérification du fichier…', es:'Descarga completa. Verificando el archivo…', ar:'اكتمل التنزيل. جارٍ التحقّق من الملف…'},
    verified: {en:'The update was downloaded and verified.', he:'העדכון הורד ואומת.', fr:'La mise à jour a été téléchargée et vérifiée.', es:'La actualización se ha descargado y verificado.', ar:'تم تنزيل التحديث والتحقّق منه.'},
    saving: {en:'Saving your work before installation…', he:'שומרים את העבודה לפני ההתקנה…', fr:'Enregistrement avant l’installation…', es:'Guardando el trabajo antes de la instalación…', ar:'جارٍ حفظ عملك قبل التثبيت…'},
    offerChanged: {
      en:'The available update changed. Check again in the EditorLM panel.',
      he:'העדכון הזמין השתנה. בדוק שוב ועדכן מתוך פאנל EditorLM.',
      fr:'La mise à jour disponible a changé. Vérifiez à nouveau dans le panneau EditorLM.',
      es:'Ha cambiado la actualización disponible. Vuelva a comprobarla en el panel de EditorLM.',
      ar:'تغيّر التحديث المتاح. أعد التحقّق من لوحة EditorLM.'
    },
    componentInvalid: {
      en:'Could not verify the update file. The editor remains open. Download the update again from the EditorLM panel.',
      he:'לא ניתן לאמת את קובץ העדכון במחשב. העורך נשאר פתוח. בחרו ״הורדת עדכון״ בפאנל EditorLM כדי לנסות שוב.',
      fr:'Impossible de vérifier le fichier. L’éditeur reste ouvert. Relancez le téléchargement depuis le panneau EditorLM.',
      es:'No se pudo verificar el archivo. El editor sigue abierto. Descargue de nuevo la actualización desde el panel de EditorLM.',
      ar:'تعذّر التحقّق من ملف التحديث. بقي المحرّر مفتوحًا. نزّل التحديث مجددًا من لوحة EditorLM.'
    },
    componentReady: {
      en:'The update is ready. Restart now to save work in all windows and reopen EditorLM, or keep working and update next time.',
      he:'העדכון מוכן. העבודה תישמר בכל החלונות ו־EditorLM ייפתח מחדש. אפשר גם להמשיך לעבוד ולעדכן בפתיחה הבאה.',
      fr:'La mise à jour est prête. Enregistrez toutes les fenêtres et redémarrez EditorLM ou poursuivez votre travail jusqu’à la prochaine ouverture.',
      es:'La actualización está lista. Reinicie para guardar el trabajo de todas las ventanas y volver a abrir EditorLM, o siga trabajando y actualice al abrirlo de nuevo.',
      ar:'التحديث جاهز. يمكنك حفظ العمل في كل النوافذ وإعادة تشغيل EditorLM الآن، أو مواصلة العمل والتحديث عند الفتح التالي.'
    },
    restartFailed: {
      en:'Could not restart. Close all EditorLM windows and reopen the app. Reloading a window will not apply the update.',
      he:'לא ניתן להפעיל מחדש כעת. יש לסגור את כל חלונות EditorLM ולפתוח את היישום מחדש. רענון החלון לא יפעיל את העדכון.',
      fr:'Redémarrage impossible. Fermez toutes les fenêtres d’EditorLM et rouvrez l’application. Actualiser la fenêtre ne suffit pas.',
      es:'No se pudo reiniciar. Cierre todas las ventanas de EditorLM y vuelva a abrir la aplicación. Recargar la ventana no aplica la actualización.',
      ar:'تعذّرت إعادة التشغيل. أغلق جميع نوافذ EditorLM ثم افتح التطبيق مجددًا. لن تؤدي إعادة تحميل النافذة إلى تطبيق التحديث.'
    },
    opening: {en:'Opening the installer…', he:'פותחים את מתקין העדכון…', fr:'Ouverture du programme d’installation…', es:'Abriendo el instalador…', ar:'جارٍ فتح برنامج التثبيت…'},
    installer: {
      en:'Installation started. The editor will reopen when the update finishes.',
      he:'ההתקנה התחילה. העורך ייפתח מחדש בסיום העדכון.',
      fr:'L’installation a commencé. L’éditeur se rouvrira à la fin de la mise à jour.',
      es:'Se ha iniciado la instalación. El editor se abrirá de nuevo al terminar.',
      ar:'بدأ التثبيت. سيُفتح المحرّر مجددًا عند اكتمال التحديث.'
    },
    waitingWindows: {
      en:'Already approved? Please wait. Verification may take more than a minute. Otherwise, use Alt+Tab to find the Windows prompt.',
      he:'אם כבר אישרתם, המתינו. בדיקת הקובץ עלולה להימשך יותר מדקה. אם טרם אישרתם, חפשו חלון אישור ב־Alt+Tab.',
      fr:'Déjà confirmé ? Patientez, la vérification peut durer plus d’une minute. Sinon, cherchez la demande avec Alt+Tab.',
      es:'¿Ya lo ha confirmado? Espere. La verificación puede tardar más de un minuto. Si aún no lo ha hecho, busque el aviso con Alt+Tab.',
      ar:'إذا أكّدت الطلب فانتظر. قد يستغرق الفحص أكثر من دقيقة. وإلّا فابحث عن نافذة التأكيد باستخدام \u2066Alt+Tab\u2069.'
    },
    saveIncomplete: {
      en:'Saving did not finish. The editor remains open. Save your work and try again.',
      he:'השמירה לא הושלמה. העורך נשאר פתוח. שמרו את העבודה ונסו שוב.',
      fr:'Enregistrement incomplet. L’éditeur reste ouvert. Enregistrez votre travail et réessayez.',
      es:'No se completó el guardado. El editor sigue abierto. Guarde su trabajo y vuelva a intentarlo.',
      ar:'لم يكتمل الحفظ. بقي المحرّر مفتوحًا. احفظ عملك ثم أعد المحاولة.'
    },
    windowsStopped: {
      en:'The installer did not open. The editor remains open. Retry there without downloading again.',
      he:'המתקין לא נפתח. העורך נשאר פתוח. אפשר לנסות שוב מתוך העורך בלי להוריד מחדש.',
      fr:'Le programme d’installation ne s’est pas ouvert. Réessayez depuis l’éditeur resté ouvert, sans nouveau téléchargement.',
      es:'No se abrió el instalador. El editor sigue abierto. Puede reintentarlo desde allí sin repetir la descarga.',
      ar:'لم يفتح برنامج التثبيت. بقي المحرّر مفتوحًا. أعد المحاولة منه من دون إعادة التنزيل.'
    },
    windowsTimeout: {
      en:'Windows did not confirm the installer opened. The editor remains open. Close any remaining Windows prompt before retrying.',
      he:'לא התקבל אישור מ־Windows שהמתקין נפתח. העורך נשאר פתוח. אם נותר חלון אישור של Windows, סגרו אותו לפני ניסיון נוסף.',
      fr:'Windows n’a pas confirmé l’ouverture du programme d’installation. L’éditeur reste ouvert. Fermez toute demande Windows avant de réessayer.',
      es:'Windows no confirmó la apertura del instalador. El editor sigue abierto. Cierre cualquier aviso de Windows antes de reintentarlo.',
      ar:'لم يؤكّد Windows فتح برنامج التثبيت. بقي المحرّر مفتوحًا. أغلق أي نافذة تأكيد متبقية في Windows قبل إعادة المحاولة.'
    },
    installerFailed: {
      en:'Could not open the installer. The editor remains open. Try again there.',
      he:'פתיחת המתקין לא הושלמה. העורך נשאר פתוח. אפשר לנסות שוב מתוך העורך.',
      fr:'Impossible d’ouvrir le programme d’installation. L’éditeur reste ouvert. Réessayez depuis celui-ci.',
      es:'No se pudo abrir el instalador. El editor sigue abierto. Vuelva a intentarlo desde allí.',
      ar:'تعذّر فتح برنامج التثبيت. بقي المحرّر مفتوحًا. أعد المحاولة منه.'
    },
    failed: {
      en:'Download or verification failed. Try again in the editor.',
      he:'ההורדה או אימות הקובץ נכשלו. אפשר לנסות שוב מתוך העורך.',
      fr:'Le téléchargement ou la vérification a échoué. Réessayez depuis l’éditeur.',
      es:'Falló la descarga o la verificación. Vuelva a intentarlo desde el editor.',
      ar:'فشل التنزيل أو التحقّق من الملف. أعد المحاولة من المحرّر.'
    },
    savingAll: {en:'Saving all windows before restart…', he:'שומרים את העבודה בכל החלונות לפני ההפעלה מחדש…', fr:'Enregistrement de toutes les fenêtres avant le redémarrage…', es:'Guardando el trabajo de todas las ventanas antes de reiniciar…', ar:'جارٍ حفظ العمل في جميع النوافذ قبل إعادة التشغيل…'},
    finalWindows: {en:'Checking the file before opening the installer…', he:'בודקים את הקובץ לפני פתיחת המתקין…', fr:'Vérification du fichier avant l’ouverture du programme d’installation…', es:'Comprobando el archivo antes de abrir el instalador…', ar:'جارٍ فحص الملف قبل فتح برنامج التثبيت…'},
    finalMac: {en:'Checking the Mac update signature and integrity…', he:'בודקים את החתימה ואת תקינות העדכון למק…', fr:'Vérification de la signature et de l’intégrité de la mise à jour pour Mac…', es:'Verificando la firma y la integridad de la actualización para Mac…', ar:'جارٍ التحقّق من توقيع تحديث Mac وسلامته…'},
    openingWindows: {
      en:'Waiting for Windows to open the installer. This may take a few moments.',
      he:'ממתינים לפתיחת המתקין ב־Windows. זה עשוי לקחת כמה עשרות שניות.',
      fr:'En attente de l’ouverture du programme d’installation par Windows. Cela peut prendre quelques instants.',
      es:'Esperando a que Windows abra el instalador. Puede tardar unos instantes.',
      ar:'في انتظار فتح برنامج التثبيت في Windows. قد يستغرق ذلك بعض الوقت.'
    },
    seconds: {en:'Up to {count} seconds left', he:'נותרו עד {count} שניות להמתנה', fr:'Encore {count} secondes au maximum', es:'Quedan hasta {count} segundos', ar:'الوقت المتبقي بالثواني: {count} كحدّ أقصى'},
    finishing: {en:'Finishing the wait…', he:'מסיימים את ההמתנה…', fr:'Fin de l’attente…', es:'Finalizando la espera…', ar:'أوشكت مهلة الانتظار على الانتهاء…'},
    unsigned: {
      en:'This Windows installer is unsigned. Windows may ask for confirmation or block installation.',
      he:'מתקין Windows זה אינו חתום. ייתכן ש־Windows יבקש אישור או יחסום את ההתקנה.',
      fr:'Ce programme d’installation Windows n’est pas signé. Windows peut demander confirmation ou bloquer l’installation.',
      es:'El instalador de Windows no está firmado. Windows puede pedir confirmación o bloquear la instalación.',
      ar:'برنامج تثبيت Windows هذا غير موقّع. قد يطلب Windows تأكيدًا أو يمنع التثبيت.'
    },
    restart: {en:'Save and restart', he:'שמירה והפעלה מחדש', fr:'Enregistrer et redémarrer', es:'Guardar y reiniciar', ar:'الحفظ وإعادة التشغيل'},
    later: {en:'Later', he:'מאוחר יותר', fr:'Plus tard', es:'Más tarde', ar:'لاحقًا'},
    cancelWait: {en:'Stop waiting', he:'ביטול ההמתנה', fr:'Annuler l’attente', es:'Cancelar la espera', ar:'إلغاء الانتظار'},
    cancelCheck: {en:'Cancel check', he:'ביטול בדיקה', fr:'Annuler la recherche', es:'Cancelar la búsqueda', ar:'إلغاء البحث'},
    cancelDownload: {en:'Cancel download', he:'ביטול הורדה', fr:'Annuler le téléchargement', es:'Cancelar la descarga', ar:'إلغاء التنزيل'},
    close: {en:'Close', he:'סגור', fr:'Fermer', es:'Cerrar', ar:'إغلاق'},
    reveal: {en:'Show in folder', he:'הצגה בתיקייה', fr:'Afficher dans le dossier', es:'Mostrar en la carpeta', ar:'إظهار في المجلّد'},
    saveInstall: {en:'Save, quit and install', he:'שמירה, יציאה והתקנה', fr:'Enregistrer, quitter et installer', es:'Guardar, salir e instalar', ar:'الحفظ والخروج والتثبيت'},
    installNow: {en:'The installer is ready. Install now?', he:'מתקין העדכון מוכן. להתקין עכשיו?', fr:'La mise à jour est prête. L’installer maintenant ?', es:'El instalador está listo. ¿Desea instalar ahora?', ar:'برنامج التثبيت جاهز. هل تريد التثبيت الآن؟'},
    installWindows: {
      en:'Your work will be saved. Windows may ask for confirmation. The editor will close only when the installer opens and reopen when installation finishes.',
      he:'העבודה תישמר. ייתכן שתופיע בקשת אישור של Windows. העורך ייסגר רק לאחר פתיחת המתקין. בסיום ההתקנה הוא ייפתח מחדש.',
      fr:'Votre travail sera enregistré. Windows peut demander une confirmation. L’éditeur se fermera à l’ouverture du programme d’installation et se rouvrira une fois l’installation terminée.',
      es:'Se guardará su trabajo. Windows puede pedir confirmación. El editor solo se cerrará al abrirse el instalador y volverá a abrirse tras la instalación.',
      ar:'سيُحفظ عملك. قد يطلب Windows تأكيدًا. لن يُغلق المحرّر إلا بعد فتح برنامج التثبيت، وسيُفتح مجددًا عند اكتمال التثبيت.'
    },
    installMac: {
      en:'Work in all windows will be saved. The editor will close, install the update for your user account and reopen automatically. If saving fails, the editor will stay open.',
      he:'העבודה תישמר בכל החלונות. העורך ייסגר, העדכון יותקן בחשבון המשתמש שלך והעורך ייפתח מחדש אוטומטית. אם השמירה לא תושלם, העורך יישאר פתוח.',
      fr:'Le travail de toutes les fenêtres sera enregistré. L’éditeur se fermera, la mise à jour sera installée pour votre compte, puis l’éditeur se rouvrira automatiquement. Si l’enregistrement échoue, l’éditeur restera ouvert.',
      es:'Se guardará el trabajo de todas las ventanas. El editor se cerrará, se instalará la actualización en su cuenta de usuario y el editor volverá a abrirse automáticamente. Si el guardado falla, seguirá abierto.',
      ar:'سيُحفظ العمل في جميع النوافذ. سيُغلق المحرّر ويُثبّت التحديث لحساب المستخدم الخاص بك، ثم سيُفتح المحرّر تلقائيًا. إذا لم يكتمل الحفظ فسيبقى المحرّر مفتوحًا.'
    },
    incomplete: {
      en:'Update incomplete. Try again in the editor.', he:'העדכון לא הושלם. אפשר לנסות שוב מתוך העורך.',
      fr:'Mise à jour incomplète. Réessayez depuis l’éditeur.', es:'Actualización incompleta. Vuelva a intentarlo desde el editor.', ar:'لم يكتمل التحديث. أعد المحاولة من المحرّر.'
    },
    cannotOpen: {
      en:'Could not open the download. Try again.', he:'לא ניתן לפתוח את ההורדה. נסה שוב.',
      fr:'Impossible d’ouvrir le téléchargement. Réessayez.', es:'No se pudo abrir la descarga. Vuelva a intentarlo.', ar:'تعذّر فتح التنزيل. أعد المحاولة.'
    }
  };
  const format = (locale, key, params) => languages.message(messages, locale, key, params);
  const api = {messages, format};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.EditorLmUpdateText = api;
})(typeof module !== 'undefined' && module.exports ? require('./languages.js') : window.EditorLmLanguages);
