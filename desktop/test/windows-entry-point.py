import os,subprocess,shutil,json,argparse,sys,runpy
from pathlib import Path
root=Path(__file__).resolve().parents[2]
parser=argparse.ArgumentParser();parser.add_argument('--output',required=True,type=Path);parser.add_argument('--build-only',action='store_true');args=parser.parse_args()
out=args.output.resolve();out.mkdir(parents=True,exist_ok=False)
csc=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
source=out/'EditorLM.cs'
source.write_text(r"""using System;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
class TestApp{
    [STAThread] static void Main(string[] args) {
        if (args.Length > 0 && args[0] == "--hold") { Thread.Sleep(120000); return; }
        var file = Assembly.GetExecutingAssembly().Location;
        var stamp = Environment.GetEnvironmentVariable("EDITORLM_SETUP_LAUNCH_MS") ?? "";
        if (stamp.Length > 0) {
            // Stand in for the short interval between CreateProcess and Electron's title.
            Thread.Sleep(160);
            using (var window = new Form()) {
                window.Text = "EditorLM \u00b7 Desktop";
                window.ShowInTaskbar = false;
                var handle = window.Handle;
                Thread.Sleep(360);
            }
        }
        File.WriteAllLines(Path.Combine(Path.GetDirectoryName(file),"launch-receipt.txt"),
            new[]{file, String.Join("|",args),
                Environment.GetEnvironmentVariable("EDITORLM_SETUP_SIGN_IN") ?? "",
                Environment.GetEnvironmentVariable("EDITORLM_SETUP_UPDATED") ?? "",
                Environment.GetEnvironmentVariable("EDITORLM_SETUP_AGENTS") ?? "", stamp,
                System.Diagnostics.Process.GetCurrentProcess().Id.ToString()});
        // A launch receipt can precede process exit. Exercise the cleanup race.
        if (stamp.Length > 0) Thread.Sleep(150);
    }
}""",encoding='utf-8')
payload=out/'payload';payload.mkdir(exist_ok=True)
subprocess.run([str(csc),'/nologo','/target:winexe','/reference:System.Windows.Forms.dll','/out:'+str(payload/'EditorLM.exe'),str(source)],check=True)
icon=payload/'resources/app/resources/win32';icon.mkdir(parents=True,exist_ok=True)
shutil.copyfile(root/'desktop/icons/editorlm.ico',icon/'code.ico')
compiler=next(p for p in [Path(os.environ.get('LOCALAPPDATA',''))/'Programs/Inno Setup 6/ISCC.exe',Path(os.environ.get('ProgramFiles(x86)',''))/'Inno Setup 6/ISCC.exe'] if p.is_file())
# The 9.9.x fixtures test upgrade mechanics on Windows Server CI. The
# production installer accepts Windows 11 x64 from its original build 22000;
# native application acceptance remains a separate check. Only these
# disposable script copies differ.
def fixture_script(source,name,minimum):
 text=source.read_text(encoding='utf-8')
 floor='MinVersion='+minimum
 assert text.count(floor)==1
 copy=out/name;copy.write_text(text.replace(floor,'MinVersion=10.0'),encoding='utf-8')
 return copy
shutil.copyfile(root/'desktop/windows-entry-point.iss',out/'windows-entry-point.iss')
shutil.copyfile(root/'desktop/installer-he.isl',out/'installer-he.isl')
old=fixture_script(root/'desktop/test/fixtures/versioned-installer.iss','versioned-fixture.iss','10.0.26200')
stable=fixture_script(root/'desktop/installer.iss','stable-fixture.iss','10.0.22000')
for version,script in [('9.9.0',old),('9.9.1',stable),('9.9.2',stable)]:
 meta=payload/'resources/app/out/editorlm-access';meta.mkdir(parents=True,exist_ok=True);(meta/'product-version.json').write_text(json.dumps({'version':version}),encoding='utf-8')
 result=subprocess.run([str(compiler),'/DVersion='+version,'/DPayload='+str(payload),'/DOutput='+str(out),str(script)],capture_output=True,text=True)
 (out/('compile-'+version+'.log')).write_text(result.stdout+'\n'+result.stderr,encoding='utf-8')
 if result.returncode:print(result.stdout[-2000:]+result.stderr);raise SystemExit(result.returncode)
 print('Compiled real installer fixture '+version,flush=True)

if not args.build_only:
 if os.environ.get('GITHUB_ACTIONS')!='true' and not Path('C:/EditorLM-2711-UpgradeCheck/.isolated-test').exists():raise RuntimeError('Disposable runner required')
# Build-only must also validate and compile the isolated 9.9.3 wizard.
runpy.run_path(str(root/'desktop/test/first_install.py'))['verify'](out,compiler,compile_only=args.build_only)
if not args.build_only:
 subprocess.run([shutil.which('pwsh') or 'powershell.exe','-NoProfile','-ExecutionPolicy','Bypass','-File',str(root/'desktop/test/windows-entry-point.ps1'),'-Fixtures',str(out)],check=True,timeout=120)
