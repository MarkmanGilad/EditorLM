"""Prepare the reviewed, private build inputs for the native CI runners."""
import argparse
import hashlib
import json
import zipfile
from pathlib import Path

from package_pilot import ROOT, checked, verified_viewers


def bundle(platform, assets, config, out):
    manifest = json.loads((ROOT / "installer/third-party-manifest.json").read_text(encoding="utf-8"))["packages"]
    names = {"macos": {"mac-arm64.dmg", "pandoc-3.10.2-arm64-macOS.zip"},
             "windows": {"win-x64.msi", "pandoc-3.10.2-windows-x86_64.zip"}}[platform]
    dependencies = {pkg["name"]:pkg for pkg in manifest if pkg["name"] in names}
    if names != dependencies.keys():
        raise ValueError("Required document tool is absent from the pinned manifest")
    inputs = verified_viewers(assets)
    for row in dependencies.values():
        inputs.append(checked(assets / "third-party" / row["path"], row["sha256"]))
    gate = json.loads((config/"gate-public.json").read_text(encoding="utf-8-sig"))
    service = json.loads((config/"service-public.json").read_text(encoding="utf-8-sig"))
    if (set(gate) != {"origin","publicKey"} or gate["origin"] not in {"https://test-account.editorlm.com", "https://editorlm.com"}
            or not gate["publicKey"].startswith("-----BEGIN PUBLIC KEY-----")
            or set(service) != {"schemaVersion","target","accountDeployment","skillsOrigin","publishableKey"}
            or set(service["accountDeployment"]) != {"projectRef","origin","name","ledgerUnit"}
            or service["accountDeployment"]["origin"] != gate["origin"] or not service["publishableKey"].startswith("sb_publishable_")):
        raise ValueError("Expected reviewed public desktop configuration")
    with zipfile.ZipFile(out,"x",zipfile.ZIP_STORED) as archive:
        for file in inputs:
            archive.write(file, "assets/" + file.relative_to(assets).as_posix())
        for name,public in (("gate-public",gate),("service-public",service)):
            archive.writestr("config/"+name+".json",json.dumps(public))
        ocr = config / "ocr-public.json"
        if gate["origin"] == "https://editorlm.com" and not ocr.is_file():
            raise ValueError("Explicit OCR public configuration required")
        if ocr.is_file():
            archive.writestr("config/ocr-public.json", ocr.read_bytes())
    with out.open("rb") as stream:
        print(hashlib.file_digest(stream,"sha256").hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform",choices=("windows","macos"))
    for arg in ("assets","config","output"):
        parser.add_argument(arg,type=Path)
    args=parser.parse_args()
    bundle(args.platform,args.assets,args.config,args.output)
