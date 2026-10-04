"""PostgreSQL storage for issue reports and aggregate download-request counts.

Reports use the existing encrypted `editorlm_web.records` table with purpose
`support_report` (baseline 016). Download requests are aggregate daily counters
in `editorlm_web.download_counts`: no user, IP, cookie or device data.
"""
from __future__ import annotations

import re
import threading
import time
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
    """Buffers public download requests in memory and writes them at most once per
    flush interval, so a flood of /download requests never opens a database
    connection per request. Counts are approximate: a buffer lost on restart is
    not recovered."""

    def __init__(self, flow_store, *, today=None, clock=time.monotonic, flush_seconds=30.0, max_keys=200):
        self.flow_store = flow_store
        self.today = today or (lambda: datetime.now(timezone.utc).date())
        self.clock, self.flush_seconds, self.max_keys = clock, flush_seconds, max_keys
        self.pending: dict[tuple, int] = {}
        self.lock, self.flushing = threading.Lock(), threading.Lock()
        self.last_flush = float("-inf")

    def record(self, platform: str, version: str) -> None:
        if platform not in PLATFORMS:
            return
        if not re.fullmatch(r"[0-9A-Za-z._-]{1,40}", version or ""):
            version = "unknown"
        key = (self.today(), platform, version)
        with self.lock:
            if key in self.pending or len(self.pending) < self.max_keys:
                self.pending[key] = self.pending.get(key, 0) + 1
            due = self.clock() - self.last_flush >= self.flush_seconds
        if due:
            self.flush()

    def flush(self) -> None:
        # One writer at a time; concurrent requests only add to the buffer.
        if not self.flushing.acquire(blocking=False):
            return
        try:
            with self.lock:
                batch, self.pending = self.pending, {}
                self.last_flush = self.clock()
            if not batch:
                return
            try:
                with self.flow_store.transaction() as tx:
                    for (day, platform, version), count in batch.items():
                        tx.connection.execute("""insert into editorlm_web.download_counts(day,platform,version,requests)
                          values (%s,%s,%s,%s) on conflict(day,platform,version)
                          do update set requests=least(editorlm_web.download_counts.requests::bigint+excluded.requests,2147483647)::integer""",
                                              (day, platform, version, count))
            except Exception:
                with self.lock:  # Keep the counts for the next attempt, within the key bound.
                    for key, count in batch.items():
                        if key in self.pending or len(self.pending) < self.max_keys:
                            self.pending[key] = self.pending.get(key, 0) + count
                raise
        finally:
            self.flushing.release()

    def summary(self) -> dict:
        """Requests per platform for the last 7 days, 30 days and all time, plus per version."""
        try:
            self.flush()
        except Exception:
            pass  # Show stored totals; unsaved counts stay buffered.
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
