[Setup]
AppId={{B0FB4598-7FB1-4884-9D7B-BA05A9DDACC7}
AppName=EditorLM Desktop
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\EditorLM Desktop
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.22000
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
DisableReadyMemo=yes
DisableStartupPrompt=yes
DisableFinishedPage=yes
ShowLanguageDialog=no
LanguageDetectionMethod=none
UsePreviousLanguage=no
OutputDir={#Output}
OutputBaseFilename=EditorLM-Setup-{#Version}
Compression=lzma2/fast
SolidCompression=no
WizardStyle=modern
SetupIconFile={#Payload}\resources\app\resources\win32\code.ico
UninstallDisplayIcon={app}\EditorLM.exe
CloseApplications=yes
SetupLogging=yes
ChangesAssociations=yes

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"
Name: "es"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "ar"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "he"; MessagesFile: "compiler:Languages\Hebrew.isl,installer-he.isl"

[Messages]
en.WizardReady=Install EditorLM
en.WizardInstalling=Installing EditorLM
en.InstallingLabel=Please keep this window open. EditorLM will open when installation is complete.
ar.WizardReady=تثبيت EditorLM
ar.WizardInstalling=جارٍ تثبيت EditorLM
ar.InstallingLabel=اترك هذه النافذة مفتوحة. سيفتح EditorLM تلقائيًا عند اكتمال التثبيت.
es.WizardReady=Instalar EditorLM
es.WizardInstalling=Instalando EditorLM
es.InstallingLabel=Mantenga esta ventana abierta. EditorLM se abrirá al finalizar la instalación.
fr.WizardReady=Installer EditorLM
fr.WizardInstalling=Installation d’EditorLM
fr.InstallingLabel=Laissez cette fenêtre ouverte. EditorLM s’ouvrira à la fin de l’installation.

[CustomMessages]
; The approved disclosure is shared verbatim. Only navigation is translated here.
#define SetupDetails "Connecting your account sets up the first project with the assistants you choose. Local document processing and semantic search are enabled. Search indexing uses EditorLM credits. Assistant usage is covered by your provider.%n%nRecognition of scanned pages with Microsoft Azure is optional."
en.FirstAgent=Choose one or more assistants. You can add more in Settings.
en.FirstSetup=Choose Install. Your browser will open the sign-in page, where you can change the language.%n%n{#SetupDetails}
en.UpgradeSetup=Choose Install to update EditorLM. Your projects and account settings stay in place. The editor will reopen automatically.
en.OpeningEditor=Opening EditorLM
en.OpeningDetail=Installation is complete. Your workspace will open automatically.
en.InstallProgress=Installing the editor and document tools (%1%%)
en.CloseEditor=EditorLM is still open. Save your work and choose File > Exit in EditorLM. Then click Retry in this window.
en.CheckFailed=EditorLM could not check whether the editor is closed. Close EditorLM and retry Setup.
en.SetupPaused=Installation paused. Close EditorLM and open the downloaded installer again.
ar.FirstAgent=اختر مساعدًا واحدًا أو أكثر. يمكنك إضافة المزيد في الإعدادات.
ar.FirstSetup=اختر «تثبيت». ستُفتح صفحة تسجيل الدخول في المتصفّح ويمكنك تغيير اللغة فيها. تفاصيل الإعداد أدناه بالإنجليزية.%n%n{#SetupDetails}
ar.UpgradeSetup=اختر «تثبيت» لتحديث EditorLM. ستبقى مشاريعك وإعدادات حسابك محفوظة وسيُفتح المحرّر تلقائيًا.
ar.OpeningEditor=جارٍ فتح EditorLM
ar.OpeningDetail=اكتمل التثبيت. ستُفتح مساحة العمل تلقائيًا.
ar.InstallProgress=جارٍ تثبيت المحرّر وأدوات المستندات (%1%%)
ar.CloseEditor=لا يزال EditorLM مفتوحًا. احفظ عملك وأغلق EditorLM ثم أعد المحاولة هنا.
ar.CheckFailed=تعذّر التحقّق من إغلاق المحرّر. أغلق EditorLM وأعد محاولة التثبيت.
ar.SetupPaused=توقّف التثبيت مؤقتًا. أغلق EditorLM وأعد فتح ملف التثبيت الذي نزّلته.
es.FirstAgent=Elija uno o más asistentes. Puede añadir otros en Configuración.
es.FirstSetup=Elija «Instalar». El navegador abrirá la página de acceso, donde puede cambiar el idioma. Los detalles figuran en inglés a continuación.%n%n{#SetupDetails}
es.UpgradeSetup=Elija «Instalar» para actualizar EditorLM. Se conservarán sus proyectos y la configuración de su cuenta. El editor se volverá a abrir automáticamente.
es.OpeningEditor=Abriendo EditorLM
es.OpeningDetail=Instalación completada. El espacio de trabajo se abrirá automáticamente.
es.InstallProgress=Instalando el editor y las herramientas de documentos (%1%%)
es.CloseEditor=EditorLM sigue abierto. Guarde su trabajo, cierre EditorLM y vuelva a intentarlo en esta ventana.
es.CheckFailed=No se pudo comprobar si el editor está cerrado. Cierre EditorLM y vuelva a intentar la instalación.
es.SetupPaused=Instalación en pausa. Cierre EditorLM y vuelva a abrir el instalador descargado.
fr.FirstAgent=Choisissez au moins un assistant. Vous pourrez en ajouter dans les paramètres.
fr.FirstSetup=Choisissez « Installer ». Le navigateur ouvrira la page de connexion. Vous pourrez y changer de langue. Les détails ci-dessous sont en anglais.%n%n{#SetupDetails}
fr.UpgradeSetup=Choisissez « Installer » pour mettre à jour EditorLM. Vos projets et les paramètres de votre compte seront conservés. L’éditeur se rouvrira automatiquement.
fr.OpeningEditor=Ouverture d’EditorLM
fr.OpeningDetail=Installation terminée. Votre espace de travail s’ouvrira automatiquement.
fr.InstallProgress=Installation de l’éditeur et des outils de traitement des documents (%1%%)
fr.CloseEditor=EditorLM est encore ouvert. Enregistrez votre travail, quittez EditorLM puis réessayez dans cette fenêtre.
fr.CheckFailed=Impossible de vérifier si l’éditeur est fermé. Quittez EditorLM puis relancez l’installation.
fr.SetupPaused=Installation suspendue. Quittez EditorLM puis rouvrez le programme d’installation téléchargé.

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{userprograms}\EditorLM Desktop"; Filename: "{app}\EditorLM.exe"; AppUserModelID: "EditorLM.Desktop"

[Registry]
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: ""; ValueData: "URL:EditorLM Desktop"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\editorlm"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\editorlm\Application"; ValueType: string; ValueName: "ApplicationName"; ValueData: "EditorLM Desktop"; Flags: uninsdeletevalue uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\editorlm\shell\open\command"; ValueType: string; ValueName: ""; ValueData: """{app}\EditorLM.exe"" --open-url -- ""%1"""

[Run]
Filename: "{app}\EditorLM.exe"; Flags: nowait; Check: LaunchAfterInstall; BeforeInstall: PrepareEditorLaunch; AfterInstall: ShowEditorLaunch

[Code]
#include "windows-entry-point.iss"

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
begin
  if MaxProgress > 0 then
    WizardForm.StatusLabel.Caption := FmtMessage(CustomMessage('InstallProgress'), [IntToStr(Round(100.0 * CurProgress / MaxProgress))]);
end;
