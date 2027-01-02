"""Publish one verified installer to the private test container using an Azure login."""
import argparse
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from urllib.parse import urlencode

import requests

ACCOUNT = "editorlmpilotfilesilc"
CONTAINER = "desktop-installers"
BLOCK_SIZE = 8 * 1024 * 1024
MAC_INSTALLER_IDENTITY = "Developer ID Installer: Gilad Markman (3N5S2U6L22)"


def tool_environment():
    # Imported callers retain their cost records. Never pass them to other processes.
    return {k: v for k, v in os.environ.items() if not k.upper().startswith("EDITORLM_SERVICE_COST")}


def signing_receipt(file, target):
    if target == "windows":
        if platform.system() != "Windows":
            raise ValueError("Verify Authenticode on Windows")
        cmd = "$s=Get-AuthenticodeSignature -LiteralPath $env:EDITORLM_VERIFY_FILE; if($s.Status -ne 'Valid' -or !$s.TimeStamperCertificate){exit 1}; $s.SignerCertificate.Subject"
        subject = subprocess.check_output(["powershell.exe", "-NoProfile", "-Command", cmd], text=True,
                                          env={**tool_environment(), "EDITORLM_VERIFY_FILE":str(file)}).strip()
        if not re.search(r"(?i)G\.?\s*O\.? Markman Holdings LLC", subject):
            raise ValueError("Unexpected Windows publisher")
        return False
    if platform.system() != "Darwin":
        raise ValueError("Verify Apple signature on the signing Mac")
    certificate = subprocess.check_output(["pkgutil", "--check-signature", file], text=True, env=tool_environment())
    leaf = re.search(r"(?m)^[ \t]*1\.[ \t]+(.+)$", certificate)
    if not leaf or leaf.group(1).strip() != MAC_INSTALLER_IDENTITY:
        raise ValueError("Unexpected Apple installer publisher")
    subprocess.run(["xcrun","stapler","validate",file],check=True,env=tool_environment())
    subprocess.run(["spctl","--assess","--type","install",file],check=True,env=tool_environment())
    return True


class Publisher:
    def __init__(self):
        self.client=requests.Session()
        self.client.trust_env=False
        self.deadline=0

    def request(self, method, url, *, allowed, **kwargs):
        now=datetime.now(timezone.utc).timestamp()
        if now >= self.deadline:
            cli = ["az"]
            if sys.platform == "win32":
                # A running desktop shell may predate the Azure MSI PATH update.
                azure = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Microsoft SDKs/Azure/CLI2/python.exe"
                cli = [str(azure), "-IBm", "azure.cli"] if azure.is_file() else ["az.cmd"]
            data=json.loads(subprocess.check_output([*cli,"account","get-access-token","--resource","https://storage.azure.com/","-o","json"],env=tool_environment()))
            self.token=data["accessToken"]
            self.deadline=int(data["expires_on"])-60
        headers=kwargs.pop("headers",{})
        r=self.client.request(method,url,headers={"Authorization":"Bearer "+self.token,"x-ms-version":"2021-12-02",**headers},
                              timeout=(10,120),allow_redirects=False,**kwargs)
        if r.status_code not in allowed:
            r.close()
            raise RuntimeError(f"Azure Blob {method} returned HTTP {r.status_code}")
        return r


def upload_and_verify(file, url, size, sha):
    storage=Publisher()
    with storage.request("HEAD",url,allowed=(200,404)) as head:
        exists=head.status_code==200
    if not exists:
        with storage.request("GET",url+"?comp=blocklist&blocklisttype=uncommitted",allowed=(200,404)) as r:
            uploaded={b.findtext("Name"):int(b.findtext("Size")) for b in ET.fromstring(r.content).findall("UncommittedBlocks/Block")} if r.ok else {}
        listing=ET.Element("BlockList")
        with file.open("rb") as f:
            for idx,block in enumerate(iter(lambda:f.read(BLOCK_SIZE),b"")):
                blockid=base64.b64encode(bytes.fromhex(sha)+idx.to_bytes(4,"big")).decode()
                if uploaded.get(blockid)!=len(block):
                    with storage.request("PUT",url+"?"+urlencode({"comp":"block","blockid":blockid}),allowed=(201,),data=block,
                        headers={"Content-MD5":base64.b64encode(hashlib.md5(block,usedforsecurity=False).digest()).decode()}): pass
                ET.SubElement(listing,"Latest").text=blockid
        with storage.request("PUT",url+"?comp=blocklist",allowed=(201,412),data=ET.tostring(listing),headers={
            "Content-Type":"application/xml","If-None-Match":"*","x-ms-blob-content-type":"application/octet-stream",
            "x-ms-meta-sha256":sha}): pass
    remote=hashlib.sha256()
    with storage.request("GET",url,allowed=(200,),stream=True) as r:
        if int(r.headers["Content-Length"])!=size: raise ValueError("Existing blob differs. Choose a new version.")
        for chunk in r.iter_content(BLOCK_SIZE): remote.update(chunk)
    if remote.hexdigest()!=sha: raise ValueError("Existing blob differs. Choose a new version.")


def verify_service_costs(version, file, checksum):
    guard = Path(__file__).resolve().parents[1] / "scripts/desktop-service-costs.cjs"
    result = subprocess.run(["node", guard, "release", version, file], check=True,
                            stdout=subprocess.PIPE, text=True)
    if result.stdout.strip() != checksum:
        raise ValueError("Cost review file changed")
    if __name__ == "__main__":
        for name in list(os.environ):
            if name.startswith("EDITORLM_SERVICE_COST"):
                os.environ.pop(name)


def publish_components(file, envelope_file, platform, directory):
    verifier = Path(__file__).with_name("package_components.cjs")
    signed = envelope_file.read_bytes()
    manifest = json.loads(subprocess.check_output(["node", verifier, "--verify-envelope", "-", platform], input=signed,
                          env=tool_environment()))
    version = manifest["version"]
    if file.name != f"EditorLM-Components-{version}.json.gz":
        raise ValueError("Unexpected component archive name")
    with file.open("rb") as source:
        checksum = hashlib.file_digest(source, "sha256").hexdigest()
    if file.stat().st_size != manifest["bytes"] or checksum != manifest["sha256"]:
        raise ValueError("Component archive differs from signed envelope")
    verify_service_costs(version, file, checksum)
    envelope = json.loads(signed)
    url = f"https://{ACCOUNT}.blob.core.windows.net/{CONTAINER}/{version}/{platform}/{file.name}"
    upload_and_verify(file, url, manifest["bytes"], checksum)
    row = {"state": "verified", "envelope": envelope}
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{version}-{platform}-components.json").write_text(json.dumps({platform:row},indent=2)+"\n",encoding="utf-8")
    return row


def publish(file, directory, unsigned_approval=None):
    match=re.fullmatch(r"EditorLM-Setup-([0-9]+\.[0-9]+\.[0-9]+)\.(exe|pkg)",file.name)
    if not match or not file.is_file(): raise ValueError("Invalid installer filename")
    version=match[1]
    target="windows" if match[2]=="exe" else "macos"
    with file.open("rb") as f: sha=hashlib.file_digest(f,"sha256").hexdigest()
    size=file.stat().st_size
    if not 0<size<=4*1024**3: raise ValueError("Invalid installer size")
    verify_service_costs(version, file, sha)
    row=dict(version=version,file=file.name,bytes=size,sha256=sha)
    if unsigned_approval is not None:
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'gateway/account-service'))
        from desktop_release_policy import unsigned_windows_approved
        row.update(signatureVerified=False,signatureStatus='unsigned')
        if not unsigned_windows_approved(target,row,unsigned_approval):
            raise ValueError('Exact unsigned Windows release approval required')
        notarized=False
    else:
        notarized=signing_receipt(file,target)
        row['signatureVerified']=True
    url=f"https://{ACCOUNT}.blob.core.windows.net/{CONTAINER}/{version}/{target}/{file.name}"
    upload_and_verify(file,url,size,sha)
    row.update(notarized=notarized,state="verified")
    directory.mkdir(parents=True,exist_ok=True)
    (directory/f"{version}-{target}.json").write_text(json.dumps({target:row},indent=2)+"\n",encoding="utf-8")
    return row


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file",type=Path)
    parser.add_argument("--receipts",type=Path,required=True)
    parser.add_argument("--components-envelope", type=Path, help="Publish a signed component archive")
    parser.add_argument("--platform", choices=("windows","macos"))
    parser.add_argument("--unsigned-windows-approval",type=Path,help="Exact owner approval after paired and clean Windows verification")
    args=parser.parse_args()
    if bool(args.components_envelope) != bool(args.platform):
        parser.error("--components-envelope and --platform must be supplied together")
    if args.components_envelope and args.unsigned_windows_approval:
        parser.error("Unsigned approval applies only to a Windows installer")
    result = (publish_components(args.file,args.components_envelope,args.platform,args.receipts) if args.components_envelope
              else publish(args.file,args.receipts,args.unsigned_windows_approval))
    print(json.dumps(result))
