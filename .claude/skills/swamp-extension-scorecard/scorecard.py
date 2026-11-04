#!/usr/bin/env python3
"""Score one swamp extension against the Swamp Club scorecard.

Usage:  python3 -I scorecard.py <extension-dir> [--json]

Runs `swamp extension quality` (the CLI's copy of the registry rubric), maps its
factors onto the 11 rows the Swamp Club scorecard shows, and settles the one row
the CLI can only call "provisional" (Verified public repository) by asking the
repository host's public API, as the registry does on publish. It also runs a
few local cross-checks that catch problems the CLI scores as passing today but
the registry will fail later (wrong repository URL, nested additionalFiles).

Exit code: 0 when every row is earned, 1 when any row is not, 2 on usage or
tool errors.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# Scorecard rows, in the order Swamp Club renders them, with the CLI factor ids
# that feed each row.
ROWS: list[tuple[str, list[str]]] = [
    ("Has README or module doc", ["has-readme"]),
    ("README has a code example", ["readme-example"]),
    ("README is substantive", ["rich-readme"]),
    ("Most symbols documented", ["symbols-docs"]),
    ("No slow types (deprecated)", ["fast-check"]),
    ("Dependencies pass trust audit", ["dependency-trust"]),
    ("Docs keep secrets in a vault", ["secret-safe-docs"]),
    ("Has description", ["description"]),
    ("Platform support declared (or universal)", ["platforms", "platforms-one", "platforms-two"]),
    ("License", ["has-license", "license-file"]),
    ("Verified public repository", ["repository-verified"]),
]

FENCE = re.compile(r"^```[\w-]*\s*\n[\s\S]*?\n```", re.MULTILINE)
REPO_HOSTS = {
    "github.com": "https://api.github.com/repos/{path}",
    "gitlab.com": "https://gitlab.com/api/v4/projects/{enc}",
    "codeberg.org": "https://codeberg.org/api/v1/repos/{path}",
    "bitbucket.org": "https://api.bitbucket.org/2.0/repositories/{path}",
}


def run_quality(ext: Path) -> dict:
    proc = subprocess.run(
        ["swamp", "extension", "quality", "manifest.yaml", "--json", "--repo-dir", str(ext)],
        cwd=ext, capture_output=True, text=True,
    )
    out = proc.stdout.strip()
    start = out.find("{")
    if start < 0:
        sys.stderr.write(f"swamp extension quality produced no JSON (exit {proc.returncode}):\n{proc.stderr}\n")
        sys.exit(2)
    return json.loads(out[start:])


def manifest_field(text: str, key: str) -> str | None:
    m = re.search(rf"^{key}:\s*[\"']?([^\"'\n]+?)[\"']?\s*$", text, re.MULTILINE)
    return m.group(1).strip() if m else None


def manifest_list(text: str, key: str) -> list[str]:
    m = re.search(rf"^{key}:\s*\n((?:[ \t]+-[^\n]*\n?)+)", text, re.MULTILINE)
    if not m:
        return []
    return [re.sub(r"^[ \t]+-\s*[\"']?|[\"']?\s*$", "", l) for l in m.group(1).splitlines() if l.strip()]


def check_repo(url: str | None) -> tuple[bool, str]:
    """Ask the host's public API whether the repository exists and is public."""
    if not url:
        return False, "manifest has no repository: field"
    p = urllib.parse.urlparse(url)
    host = p.netloc.lower().removeprefix("www.")
    if p.scheme != "https" or host not in REPO_HOSTS:
        return False, f"{url} is not an https URL on {', '.join(REPO_HOSTS)}"
    path = p.path.strip("/").removesuffix(".git")
    if path.count("/") < 1:
        return False, f"{url} does not name an owner/repo"
    api = REPO_HOSTS[host].format(path=path, enc=urllib.parse.quote(path, safe=""))
    req = urllib.request.Request(api, headers={"User-Agent": "swamp-extension-scorecard", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            body = json.load(r)
    except urllib.error.HTTPError as e:
        return False, f"{api} answered HTTP {e.code} (repo missing or private)"
    except Exception as e:  # network trouble is "not verified", as on the registry
        return False, f"could not reach {api}: {e}"
    private = body.get("private", body.get("is_private"))
    if private is None:
        private = body.get("visibility") not in (None, "public")
    if private:
        return False, f"{url} is private"
    return True, f"{url} is public ({api} → 200)"


def git_remotes(ext: Path) -> list[str]:
    proc = subprocess.run(["git", "-C", str(ext), "remote", "-v"], capture_output=True, text=True)
    urls = {line.split()[1] for line in proc.stdout.splitlines() if len(line.split()) > 1}
    norm = set()
    for u in urls:
        u = re.sub(r"^git@([^:]+):", r"https://\1/", u)
        norm.add(u.removesuffix(".git").rstrip("/").lower())
    return sorted(norm)


def local_checks(ext: Path, manifest: str, repo_url: str | None) -> list[str]:
    warn: list[str] = []
    extra = manifest_list(manifest, "additionalFiles")
    for f in extra:
        if "/" in f and re.search(r"(readme|license|copying)", f, re.I):
            warn.append(f"additionalFiles entry `{f}` is nested; the scorer only looks at bare basenames")
    if not any(re.fullmatch(r"readme\.md", Path(f).name, re.I) for f in extra) and not (ext / "README.md").exists():
        warn.append("no README.md beside the manifest or in additionalFiles")
    readme = ext / "README.md"
    if readme.exists():
        text = readme.read_text(encoding="utf-8", errors="replace")
        blocks = len(FENCE.findall(text))
        if len(text.encode()) < 500 or blocks < 2:
            warn.append(f"README.md is {len(text.encode())} bytes with {blocks} fenced block(s); needs ≥500 bytes and ≥2 blocks")
    desc = manifest_field(manifest, "description")
    if desc and desc.lower() in {"todo", "tbd", "description"}:
        warn.append(f"description is a placeholder: {desc!r}")
    if repo_url:
        remotes = git_remotes(ext)
        if remotes and repo_url.removesuffix(".git").rstrip("/").lower() not in remotes:
            warn.append(f"repository {repo_url} does not match any git remote ({', '.join(remotes)})")
    return warn


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    as_json = "--json" in sys.argv
    if len(args) != 1:
        sys.stderr.write(__doc__ or "")
        return 2
    ext = Path(args[0]).resolve()
    mpath = ext / "manifest.yaml"
    if not mpath.is_file():
        sys.stderr.write(f"{mpath} not found\n")
        return 2
    manifest = mpath.read_text(encoding="utf-8")
    q = run_quality(ext)
    factors = {f["id"]: f for f in q.get("factors", [])}
    repo_url = manifest_field(manifest, "repository")
    repo_ok, repo_why = check_repo(repo_url)

    rows = []
    for label, ids in ROWS:
        got = [factors[i] for i in ids if i in factors]
        if not got:
            rows.append({"label": label, "earned": 0, "max": 0, "status": "absent", "detail": "factor not in this rubric version"})
            continue
        earned = sum(f["earnedPoints"] for f in got)
        mx = sum(f["maxPoints"] for f in got)
        status = "earned" if earned == mx else "missing"
        detail = "; ".join(f.get("remediation") or f.get("detail") or "" for f in got if f["earnedPoints"] < f["maxPoints"])
        if ids == ["repository-verified"]:
            earned, status, detail = (mx, "earned", repo_why) if repo_ok else (0, "missing", repo_why)
        rows.append({"label": label, "earned": earned, "max": mx, "status": status, "detail": detail.strip("; ")})

    result = {
        "extension": str(ext),
        "name": manifest_field(manifest, "name"),
        "rows": rows,
        "allEarned": all(r["status"] == "earned" for r in rows),
        "dependencyTrust": q.get("dependencyTrust"),
        "docAnalysisError": q.get("docAnalysisError"),
        "gateFailures": q.get("gateFailures"),
        "unresolvedWarnings": q.get("unresolvedWarnings"),
        "reviewRuleWarnings": [
            {k: w.get(k) for k in ("ruleId", "severity", "file", "message")} for w in q.get("reviewRuleWarnings", [])
        ],
        "localWarnings": local_checks(ext, manifest, repo_url),
    }
    if as_json:
        print(json.dumps(result, indent=2))
    else:
        print(f"Scorecard: {result['name']}  ({ext})\n")
        for r in rows:
            mark = "✓" if r["status"] == "earned" else "✗"
            print(f"{mark} {r['label']:<42} {r['earned']}/{r['max']} {r['status']}")
            if r["status"] != "earned" and r["detail"]:
                print(f"    → {r['detail']}")
        if result["localWarnings"]:
            print("\nLocal cross-checks:")
            for w in result["localWarnings"]:
                print(f"  ! {w}")
        if result["reviewRuleWarnings"]:
            print(f"\nReview-rule warnings (do not cost points): {len(result['reviewRuleWarnings'])}")
            seen = set()
            for w in result["reviewRuleWarnings"]:
                if w["ruleId"] in seen:
                    continue
                seen.add(w["ruleId"])
                print(f"  - [{w['severity']}] {w['ruleId']}: {w['message'][:160]}")
    return 0 if result["allEarned"] else 1


if __name__ == "__main__":
    sys.exit(main())
