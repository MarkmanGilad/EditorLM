"""Local purchase target and immutable, registered sales-document checks.

No network lookup, provider credentials, publication or environment writes.
"""
from dataclasses import dataclass
from hashlib import sha256
import json
import re

from account_deployment import AccountDeployment
from legal_documents import credit_document_ready
import legal_routes


@dataclass(frozen=True)
class PurchaseDocument:
    kind: str
    version: str
    sha256: str


@dataclass(frozen=True)
class PurchaseConfiguration:
    deployment: AccountDeployment
    environment: str
    documents: tuple[PurchaseDocument, ...]

    def __post_init__(self):
        if (not isinstance(self.deployment, AccountDeployment) or self.deployment.name != "credits-new-azure"
                or self.environment not in ("sandbox", "live") or not isinstance(self.documents, tuple)
                or len(self.documents) != 2 or any(not isinstance(doc, PurchaseDocument) for doc in self.documents)
                or tuple(doc.kind for doc in self.documents) != ("terms", "privacy")):
            raise ValueError("purchase_configuration_invalid")
        self.verify_documents()

    @property
    def target(self):
        return {"environment": self.environment, "project_ref": self.deployment.project_ref, "account_origin": self.deployment.web_origin}

    def legal(self):
        return {doc.kind: {"version": doc.version, "sha256": doc.sha256,
                          "url": self.deployment.web_origin + "/legal/" + doc.version} for doc in self.documents}

    def verify_documents(self):
        for doc in self.documents:
            if (not isinstance(doc.version, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}", doc.version)
                    or not isinstance(doc.sha256, str) or not re.fullmatch(r"[a-f0-9]{64}", doc.sha256)):
                raise ValueError("purchase_legal_unavailable")
            entry = legal_routes.LEGAL_FILES.get(doc.version)
            evidence = legal_routes.SALES_LEGAL_DOCUMENTS.get(doc.version)
            if (not isinstance(entry, tuple) or len(entry) != 2 or entry[1] != "text/html"
                    or not isinstance(entry[0], str) or "/" in entry[0] or "\\" in entry[0]
                    or evidence != {"kind": doc.kind, "sha256": doc.sha256}
                    or not credit_document_ready({"version": doc.version, "url": self.deployment.web_origin + "/legal/" + doc.version,
                                                  "balance_unit": "microcredits"})):
                raise ValueError("purchase_legal_unavailable")
            try:
                with (legal_routes.LEGAL_ROOT / entry[0]).open("rb") as source:
                    content = source.read(1048577)
                if not content or len(content) > 1048576 or sha256(content).hexdigest() != doc.sha256:
                    raise ValueError()
                content.decode("utf-8")
            except (OSError, UnicodeError, ValueError):
                raise ValueError("purchase_legal_unavailable") from None


def purchase_configuration(environment, deployment):
    raw = environment.get("EDITORLM_PURCHASE_CONFIGURATION")
    if raw is None:
        return None
    try:
        if not isinstance(raw, str) or len(raw) > 4096:
            raise ValueError()
        value = json.loads(raw)
        if (not isinstance(value, dict) or set(value) != {"environment", "documents"}
                or not isinstance(value["documents"], dict) or set(value["documents"]) != {"terms", "privacy"}):
            raise ValueError()
        documents = []
        for kind in ("terms", "privacy"):
            doc = value["documents"][kind]
            if not isinstance(doc, dict) or set(doc) != {"version", "sha256"}:
                raise ValueError()
            documents.append(PurchaseDocument(kind, doc["version"], doc["sha256"]))
        return PurchaseConfiguration(deployment, value["environment"], tuple(documents))
    except (TypeError, KeyError, ValueError):
        raise ValueError("purchase_configuration_invalid") from None
