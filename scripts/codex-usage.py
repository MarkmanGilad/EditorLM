#!/usr/bin/env python3
"""
codex-usage.py — Per-project Codex usage report from local session logs.

Reads ~/.codex/sessions/**/*.jsonl, groups sessions by working directory
(project), and reports for each project and session:
  * API calls, uncached input, cached input, output tokens
  * API-equivalent cost (standard tier prices, see PRICES below)
  * Approximate share of the ChatGPT plan's weekly quota (used_percent
    increments observed in the log while that session was active)

Usage examples (Windows / PowerShell or bash):
  python codex-usage.py                          # last 7 days, all projects
  python codex-usage.py --since 2026-09-08       # from a date (local time)
  python codex-usage.py --project "אוסמו 6"       # only sessions whose cwd contains text
  python codex-usage.py --days 30 --sessions     # per-session detail too
  python codex-usage.py --sessions-dir D:\\codex\\sessions

Notes
  * input_tokens in the log INCLUDES cached_input_tokens; uncached = input - cached.
  * Quota attribution is approximate: the meter is logged as an integer percent
    and is account-wide, so parallel sessions can misattribute a point or two,
    and the rolling 7-day window can also release old usage (negative deltas
    are ignored).
  * Update PRICES when OpenAI changes list prices.
"""
import argparse
import collections
import datetime as dt
import glob
import json
import os
import sys

# USD per 1M tokens, standard tier. Model name -> (uncached input, cached input, output)
PRICES = {
    "gpt-6-astra": (10.0, 1.0, 50.0),
    "gpt-5.6-sol": (4.0, 0.40, 20.0),
    "gpt-5.6-terra": (2.0, 0.20, 12.0),
    "gpt-5.6-luna": (0.20, 0.02, 1.20),
    "codex-auto-review": (10.0, 1.0, 50.0),  # billed like the main model; adjust if known
}
DEFAULT_PRICE = (10.0, 1.0, 50.0)


def price_for(model):
    if model in PRICES:
        return PRICES[model]
    for k, v in PRICES.items():
        if model and model.startswith(k):
            return v
    return DEFAULT_PRICE


def parse_ts(s):
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00"))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sessions-dir", default=os.path.join(os.path.expanduser("~"), ".codex", "sessions"))
    ap.add_argument("--since", help="YYYY-MM-DD (local). Default: --days ago")
    ap.add_argument("--until", help="YYYY-MM-DD (local, inclusive)")
    ap.add_argument("--days", type=int, default=7, help="lookback when --since is not given (default 7)")
    ap.add_argument("--project", help="only sessions whose cwd contains this text (case-insensitive)")
    ap.add_argument("--sessions", action="store_true", help="print per-session rows")
    ap.add_argument("--json", action="store_true", help="emit JSON instead of text")
    args = ap.parse_args()

    local_tz = dt.datetime.now().astimezone().tzinfo
    if args.since:
        since = dt.datetime.strptime(args.since, "%Y-%m-%d").replace(tzinfo=local_tz)
    else:
        since = dt.datetime.now(local_tz) - dt.timedelta(days=args.days)
    until = None
    if args.until:
        until = dt.datetime.strptime(args.until, "%Y-%m-%d").replace(tzinfo=local_tz) + dt.timedelta(days=1)

    files = sorted(glob.glob(os.path.join(args.sessions_dir, "**", "*.jsonl"), recursive=True))
    if not files:
        sys.exit(f"No session files under {args.sessions_dir}")

    sessions = {}
    pct_events = []  # (ts, session_id, used_percent)
    for f in files:
        # cheap prefilter by file mtime: skip files last written before `since`
        if dt.datetime.fromtimestamp(os.path.getmtime(f), local_tz) < since:
            continue
        # key by the UUID in the file name (sub-sessions such as auto-review may
        # report the parent's session_id in session_meta, so do not key by that)
        sid = "-".join(os.path.basename(f)[:-6].split("-")[-5:])
        s = dict(file=os.path.basename(f), cwd=None, models=collections.Counter(), n=0,
                 first=None, last=None, usage=collections.Counter(), cost=0.0, model=None)
        with open(f, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    rec = json.loads(line)
                except Exception:
                    continue
                t = rec.get("type")
                p = rec.get("payload") or {}
                ts = rec.get("timestamp")
                if t == "session_meta":
                    s["cwd"] = p.get("cwd") or s["cwd"]
                elif t == "turn_context":
                    s["cwd"] = s["cwd"] or p.get("cwd")
                    if p.get("model"):
                        s["model"] = p["model"]
                        s["models"][p["model"]] += 1
                elif t == "token_usage_record":
                    if not ts:
                        continue
                    tsd = parse_ts(ts)
                    if tsd < since or (until and tsd >= until):
                        continue
                    u = p.get("usage") or {}
                    inp, cached, out = u.get("input_tokens", 0), u.get("cached_input_tokens", 0), u.get("output_tokens", 0)
                    s["usage"]["uncached"] += inp - cached
                    s["usage"]["cached"] += cached
                    s["usage"]["output"] += out
                    pi, pc, po = price_for(s["model"])
                    s["cost"] += ((inp - cached) * pi + cached * pc + out * po) / 1e6
                    s["n"] += 1
                    s["first"] = s["first"] or ts
                    s["last"] = ts
                elif t == "event_msg" and p.get("type") == "token_count":
                    rl = ((p.get("rate_limits") or {}).get("primary")) or {}
                    if rl.get("used_percent") is not None and ts:
                        tsd = parse_ts(ts)
                        if tsd >= since and not (until and tsd >= until):
                            pct_events.append((ts, sid, rl["used_percent"]))
        if s["n"]:
            sessions[sid] = s

    # attribute quota increments to the session that observed them
    pct_events.sort()
    quota = collections.Counter()
    prev = None
    for ts, sid, pct in pct_events:
        if prev is not None and pct > prev:
            quota[sid] += pct - prev
        prev = pct

    if args.project:
        needle = args.project.lower()
        sessions = {k: v for k, v in sessions.items() if (v["cwd"] or "").lower().find(needle) >= 0}

    projects = collections.defaultdict(lambda: dict(sessions=0, calls=0, uncached=0, cached=0, output=0, cost=0.0, quota=0.0))
    for sid, s in sessions.items():
        pr = projects[s["cwd"] or "(unknown)"]
        pr["sessions"] += 1
        pr["calls"] += s["n"]
        pr["uncached"] += s["usage"]["uncached"]
        pr["cached"] += s["usage"]["cached"]
        pr["output"] += s["usage"]["output"]
        pr["cost"] += s["cost"]
        pr["quota"] += quota[sid]

    if args.json:
        out = dict(since=since.isoformat(), until=until.isoformat() if until else None,
                   meter_first=pct_events[0] if pct_events else None, meter_last=pct_events[-1] if pct_events else None,
                   projects=projects,
                   sessions={k: dict(cwd=v["cwd"], file=v["file"], first=v["first"], last=v["last"], calls=v["n"],
                                     models=dict(v["models"]), usage=dict(v["usage"]), api_cost_usd=round(v["cost"], 2),
                                     quota_points=quota[k]) for k, v in sessions.items()})
        print(json.dumps(out, ensure_ascii=False, indent=2))
        return

    def fmt_m(n):
        return f"{n/1e6:8.2f}M"

    print(f"Window: {since:%Y-%m-%d %H:%M} -> {(until or dt.datetime.now(local_tz)):%Y-%m-%d %H:%M} (local)")
    if pct_events:
        print(f"Weekly meter in window: {pct_events[0][2]:.0f}% -> {pct_events[-1][2]:.0f}% used")
    print()
    hdr = f"{'project':60} {'sess':>4} {'calls':>6} {'uncached':>9} {'cached':>9} {'output':>9} {'API-eq $':>9} {'quota':>7}"
    print(hdr)
    print("-" * len(hdr))
    tot = collections.Counter()
    for cwd, pr in sorted(projects.items(), key=lambda kv: -kv[1]["cost"]):
        name = cwd if len(cwd) <= 60 else "…" + cwd[-59:]
        print(f"{name:60} {pr['sessions']:4d} {pr['calls']:6d} {fmt_m(pr['uncached'])} {fmt_m(pr['cached'])} {fmt_m(pr['output'])} {pr['cost']:9.2f} {pr['quota']:+6.0f}%")
        for k in ("calls", "uncached", "cached", "output", "cost", "quota"):
            tot[k] += pr[k]
    print("-" * len(hdr))
    print(f"{'TOTAL':60} {len(sessions):4d} {tot['calls']:6d} {fmt_m(tot['uncached'])} {fmt_m(tot['cached'])} {fmt_m(tot['output'])} {tot['cost']:9.2f} {tot['quota']:+6.0f}%")
    if tot["quota"]:
        print(f"\nAPI-equivalent per quota point: ${tot['cost']/tot['quota']:.2f}  (100% of the week ≈ ${100*tot['cost']/tot['quota']:,.0f} API-equivalent)")

    if args.sessions:
        print("\nSessions:")
        for sid, s in sorted(sessions.items(), key=lambda kv: kv[1]["first"] or ""):
            cwd = s["cwd"] or ""
            print(f"  {s['first'][:16]}..{(s['last'] or '')[11:16]}  {sid[:8]}  {('…'+cwd[-38:]) if len(cwd)>39 else cwd:40} "
                  f"calls {s['n']:4d}  unc {fmt_m(s['usage']['uncached'])}  cached {fmt_m(s['usage']['cached'])}  "
                  f"out {fmt_m(s['usage']['output'])}  ${s['cost']:7.2f}  quota {quota[sid]:+.0f}%  {','.join(s['models']) or '?'}")


if __name__ == "__main__":
    main()
