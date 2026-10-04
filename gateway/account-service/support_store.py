"""PostgreSQL storage for issue reports and aggregate download-request counts.

Reports use the existing encrypted `editorlm_web.records` table with purpose
`support_report` (baseline 016). Download requests are aggregate daily counters
in `editorlm_web.download_counts`: no user, IP, cookie or device data.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone

from secret_records import RecordFault
from support_reports import PURPOSE

PLATFORMS = ("windows", "macos")


def installer_version(url: str) -> str:
    match = re.search(r"(\d+\.\d+\.\d+)(?:[^/]*)$", url or "")
    return match.group(1) if match else "unknown"


class SupportStore:
    def __init__(self, flow_store):
        self.flow_store = flow_store

    def transaction(self):
        return self.flow_store.transaction()

    def list_reports(self, limit: int) -> list[dict]:
        limit = max(1, min(int(limit), 200))
        with self.flow_store.transaction() as tx:
            rows = tx.connection.execute("""select id, sealed from editorlm_web.records
              where purpose=%s and (expires_at is null or expires_at > clock_timestamp())
              order by created_at desc limit %s""", (PURPOSE, limit)).fetchall()
            reports = []
            for identifier, sealed in rows:
                try:
                    reports.append(tx.cipher.open(PURPOSE, identifier, sealed))
                except RecordFault:
                    continue  # A record sealed with a retired key must not hide the rest.
            return reports


class DownloadCounter:
    def __init__(self, flow_store, *, today=None):
        self.flow_store = flow_store
        self.today = today or (lambda: datetime.now(timezone.utc).date())

    def record(self, platform: str, version: str) -> None:
        if platform not in PLATFORMS:
            return
        if not re.fullmatch(r"[0-9A-Za-z._-]{1,40}", version or ""):
            version = "unknown"
        with self.flow_store.transaction() as tx:
            tx.connection.execute("""insert into editorlm_web.download_counts(day,platform,version,requests)
              values (%s,%s,%s,1) on conflict(day,platform,version)
              do update set requests=least(editorlm_web.download_counts.requests+1,2147483647)""",
                                  (self.today(), platform, version))

    def summary(self) -> dict:
        """Requests per platform for the last 7 days, 30 days and all time, plus per version."""
        today = self.today()
        week, month = today - timedelta(days=6), today - timedelta(days=29)
        with self.flow_store.transaction() as tx:
            rows = tx.connection.execute("""select platform, version,
                sum(requests) filter (where day >= %s), sum(requests) filter (where day >= %s), sum(requests), min(day)
              from editorlm_web.download_counts group by platform, version""", (week, month)).fetchall()
        return summarize(rows)


def summarize(rows) -> dict:
    platforms = {name: {"week": 0, "month": 0, "all": 0} for name in PLATFORMS}
    versions, first = [], None
    for platform, version, week, month, total, started in rows:
        if platform not in platforms:
            continue
        values = {"week": int(week or 0), "month": int(month or 0), "all": int(total or 0)}
        for key, value in values.items():
            platforms[platform][key] += value
        versions.append({"platform": platform, "version": version, **values})
        if started is not None and (first is None or started < first):
            first = started
    versions.sort(key=lambda row: (row["platform"], [int(part) if part.isdigit() else -1 for part in row["version"].split(".")]), reverse=True)
    return {"platforms": platforms, "versions": versions, "since": first.isoformat() if isinstance(first, date) else None}
