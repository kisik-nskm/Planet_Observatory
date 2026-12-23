"""Record an OSV dependency audit and compare scheduled runs."""
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import quote
from urllib.request import Request, urlopen

OSV = "https://api.osv.dev/v1"
SCANNER = "OSV-Scanner 2.7.0"
SCOPE = "dependency-files-and-github-actions-v1"
ARTIFACT = "security-audit"
RELEASE = re.compile(r"v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)")
EXTERNAL_ACTION = re.compile(r"([\w.-]+/[\w.-]+)(?:/[^@]+)?@([^\s]+)", re.ASCII)
ADVISORY = re.compile(r"[A-Za-z0-9_.-]+")

# Only executable steps and reusable workflow calls have a "uses" dependency.
ACTION_USES = """
require 'yaml'
require 'json'
data = YAML.safe_load_file(ARGV.fetch(0), aliases: true)
raise TypeError, 'expected a YAML mapping' unless data.is_a?(Hash)
jobs = (data['jobs'] || {}).values
runs = data['runs'] || {}
calls = jobs.flat_map { |job| [job['uses']] + (job['steps'] || []).map { |step| step['uses'] } }
calls.concat((runs['steps'] || []).map { |step| step['uses'] })
puts JSON.generate(calls.compact)
"""


def command(*args, timeout=60):
    return subprocess.run(args, capture_output=True, text=True, check=True, timeout=timeout).stdout


def github(endpoint):
    return json.loads(command("gh", "api", endpoint))


def osv(endpoint, query=None):
    payload = None if query is None else json.dumps(query).encode("utf-8")
    req = Request(OSV + endpoint, data=payload, headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=25) as response:
        return json.load(response)


def add_finding(report, package, advisory):
    identifier = advisory["id"]
    if not ADVISORY.fullmatch(identifier):
        raise ValueError("invalid advisory ID")
    metadata = advisory.get("database_specific") or {}
    report["findings"].append({
        **package,
        "id": identifier,
        "aliases": advisory.get("aliases", []),
        "severity": metadata.get("severity", "未確認"),
        "cvss": advisory.get("severity", []),
        "summary": advisory.get("summary", ""),
        "url": "https://osv.dev/vulnerability/" + identifier,
    })


def record_error(report, source, reason):
    report["errors"].append({"source": source, "reason": reason})


def scan_packages(report, scanner, output):
    result = subprocess.run(
        [scanner, "scan", "source", "--recursive", "--all-packages", "--format=json", "."],
        capture_output=True, text=True, timeout=300, check=False,
        env={key: value for key, value in os.environ.items() if key != "GH_TOKEN"},
    )
    (output / "osv-stdout.json").write_text(result.stdout, encoding="utf-8")
    (output / "osv-stderr.log").write_text(result.stderr, encoding="utf-8")
    if result.returncode not in (0, 1, 128):
        raise RuntimeError(f"OSV-Scanner 終了コード {result.returncode}")
    if result.returncode == 128:
        if result.stdout.strip():
            if json.loads(result.stdout)["results"]:
                raise ValueError("OSV-Scanner の終了コードと JSON が一致しません")
        report["packageScan"] = "no-packages"
        for filename in report["files"]:
            name = Path(filename).name
            if name.endswith(".lock") or name in {
                "package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml",
                "go.mod", "go.sum", "pyproject.toml", "Gemfile", "pom.xml", "composer.json",
                "bun.lockb", "requirements.txt",
            }:
                record_error(report, filename, "依存関係ファイルはありますが使用版を抽出できません")
        return

    count_before = len(report["findings"])
    for source in json.loads(result.stdout)["results"]:
        for entry in source["packages"]:
            item = entry["package"]
            package = {
                "source": str(Path(source["source"]["path"]).relative_to(Path.cwd()))
                if Path(source["source"]["path"]).is_absolute() else source["source"]["path"],
                "name": item["name"],
                "version": item.get("version") or item.get("commit") or "",
                "ecosystem": item.get("ecosystem", ""),
            }
            if not package["version"]:
                record_error(report, package["source"], "使用版を抽出できません")
                continue
            report["packages"].append(package)
            for advisory in entry.get("vulnerabilities", []):
                add_finding(report, package, advisory)
    if not report["packages"] or (result.returncode == 1 and len(report["findings"]) == count_before):
        raise ValueError("OSV-Scanner の終了コードと JSON が一致しません")
    if re.search(r"(?im)^(?:\s*(?:error|fatal)\b|\s*\[(?:error|fatal)\])", result.stderr):
        record_error(report, "OSV-Scanner", "依存関係の照合中にエラーが出ました。保存ログを確認してください")
        report["failed"] = True
    report["packageScan"] = "completed"


def action_version(repo, ref):
    version = RELEASE.fullmatch(ref)
    if version:
        return version[1]
    target = ref if re.fullmatch(r"[a-fA-F0-9]{40}", ref) else github(f"repos/{repo}/commits/{quote(ref, safe='')}")["sha"]
    for page in range(1, 4):
        tags = github(f"repos/{repo}/tags?per_page=100&page={page}")
        for tag in tags:
            version = RELEASE.fullmatch(tag["name"])
            if version and tag["commit"]["sha"] == target:
                return version[1]
        if len(tags) < 100:
            break
    return None


def scan_actions(report):
    scanned = {}
    for filename in report["files"]:
        workflow = filename.startswith(".github/workflows/") and filename.endswith((".yml", ".yaml"))
        local_action = Path(filename).name in {"action.yml", "action.yaml"}
        if not workflow and not local_action:
            continue
        if Path(filename).is_symlink():
            record_error(report, filename, "シンボリックリンク先の Action 定義は未確認")
            continue
        try:
            refs = json.loads(command("ruby", "-e", ACTION_USES, "--", filename))
        except (OSError, ValueError, subprocess.SubprocessError):
            record_error(report, filename, "GitHub Actions の YAML を読み取れません")
            continue
        for uses in sorted(set(refs)):
            if uses.startswith("./"):
                continue
            match = EXTERNAL_ACTION.fullmatch(uses)
            if not match:
                record_error(report, filename, "GitHub Actions の参照形式は未確認")
                continue
            repo, ref = match.groups()
            try:
                if (repo, ref) not in scanned:
                    version = action_version(repo, ref)
                    if version is None:
                        record_error(report, filename, f"{repo} のリリース版を特定できません")
                        continue
                    result = osv("/query", {"package": {"ecosystem": "GitHub Actions", "name": repo.lower()}, "version": version})
                    scanned[repo, ref] = version, result.get("vulns", [])
                version, advisories = scanned[repo, ref]
                package = {"source": filename, "name": repo.lower(), "version": version, "ecosystem": "GitHub Actions"}
                report["packages"].append(package)
                for advisory in advisories:
                    add_finding(report, package, advisory)
            except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                record_error(report, filename, f"{repo} の使用版または OSV 照合結果を取得できません")
                report["failed"] = True
    report["actionsQueried"] = len(scanned)


def compare(report):
    repo = os.environ["GITHUB_REPOSITORY"]
    number = int(os.environ["GITHUB_RUN_NUMBER"])
    data = github(f"repos/{repo}/actions/workflows/security-audit.yml/runs?branch=main&event=schedule&per_page=20")
    prior = next((run for run in data["workflow_runs"] if run["run_number"] < number), None)
    if prior is None:
        return {"status": "no-baseline", "reason": "初回の定期監査のため比較元なし"}
    prior_url = f"https://github.com/{repo}/actions/runs/{int(prior['id'])}"
    try:
        with TemporaryDirectory() as folder:
            command("gh", "run", "download", str(prior["id"]), "--repo", repo,
                    "--name", f"{ARTIFACT}-{prior['id']}-{prior['run_attempt']}", "--dir", folder)
            baseline = json.loads((Path(folder) / "report.json").read_text(encoding="utf-8"))
        if baseline["commit"] != prior["head_sha"] or baseline["scope"] != SCOPE or baseline["scanner"] != SCANNER:
            raise ValueError("different audit scope or commit")
        if baseline["failed"] or report["failed"]:
            raise ValueError("incomplete audit")
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return {"status": "unavailable", "previous": prior_url, "reason": "前回の保存結果を取得できないか、照合範囲または完了状態を確認できません"}

    def finding_key(item):
        return item["source"], item["ecosystem"], item["name"], item["id"]

    def error_key(item):
        return item["source"], item["reason"]

    old_findings = {finding_key(item) for item in baseline["findings"]}
    old_errors = {error_key(item) for item in baseline["errors"]}
    return {
        "status": "compared", "previous": prior_url,
        "addedFindings": [item for item in report["findings"] if finding_key(item) not in old_findings],
        "addedUnverified": [item for item in report["errors"] if error_key(item) not in old_errors],
    }


def safe(value):
    return re.sub(r"[\x00-\x1f\x7f]", " ", str(value)).replace("<", "&lt;").replace(">", "&gt;")


def summary(report):
    comparison = report["comparison"]
    lines = [
        "# 脆弱性の定期確認",
        f"- 対象commit: {report['commit']}",
        f"- OSV-Scanner: {report['scanner']}",
        "- 確認範囲: 依存関係ファイル・SBOM・GitHub Actions",
        f"- 読み取った依存関係: {len(report['packages'])}",
        f"- GitHub Actions の OSV 照合: {report['actionsQueried']}",
        f"- 検出結果: {len(report['findings'])}行",
        f"- 未確認・失敗: {len(report['errors'])}件",
    ]
    if report["packageScan"] == "no-packages":
        lines.append("- OSV-Scanner が読み取ったアプリの依存関係ファイルからはパッケージを抽出していません。")
    if report["failed"]:
        lines.append("- 判定: 監査処理が失敗したため要確認")
    if comparison.get("previous"):
        lines.append("- 比較元 " + comparison["previous"])
    if comparison["status"] == "compared":
        lines.extend([
            f"- 新しい警告 {len(comparison['addedFindings'])}行",
            f"- 新しく未確認になった項目 {len(comparison['addedUnverified'])}件",
        ])
    elif comparison.get("reason"):
        lines.append("- 比較不可: " + comparison["reason"])
    lines.extend(["", "## 検出した脆弱性", ""])
    for item in report["findings"]:
        fields = [item["source"], f"{item['name']} {item['version']}", item["id"],
                  item["severity"], item["summary"], item["url"]]
        lines.append("- " + " / ".join(map(safe, fields)))
    lines.extend(["", "## 未確認・失敗", ""])
    for item in report["errors"]:
        lines.append("- " + safe(item["source"]) + ": " + safe(item["reason"]))
    return "\n".join(lines) + "\n"


def main(scanner, output):
    output.mkdir(parents=True, exist_ok=True)
    report = {
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "commit": command("git", "rev-parse", "HEAD").strip(),
        "files": command("git", "ls-files", "-z").rstrip("\0").split("\0"),
        "scanner": SCANNER, "scope": SCOPE, "packageScan": "failed",
        "findings": [], "errors": [], "packages": [], "actionsQueried": 0, "failed": False,
        "comparison": {"status": "not-scheduled"},
    }
    try:
        scan_packages(report, scanner, output)
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as exc:
        record_error(report, "OSV-Scanner", f"監査結果を確定できません ({type(exc).__name__})")
        report["packageScan"] = "failed"
        report["failed"] = True

    scan_actions(report)
    for key in ("packages", "findings", "errors"):
        report[key] = list({json.dumps(item, sort_keys=True): item for item in report[key]}.values())
    if os.environ.get("GITHUB_EVENT_NAME") == "schedule":
        try:
            report["comparison"] = compare(report)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            report["comparison"] = {"status": "unavailable", "reason": "定期監査の実行履歴を取得できません"}
    markdown = summary(report)
    (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (output / "summary.md").write_text(markdown, encoding="utf-8")
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary_path).open("a", encoding="utf-8") as handle:
            handle.write(markdown)
    print(markdown)
    comparison = report["comparison"]
    if comparison["status"] == "compared":
        return int(report["failed"] or bool(comparison["addedFindings"] or comparison["addedUnverified"]))
    return int(report["failed"] or bool(report["findings"] or report["errors"]) or comparison["status"] == "unavailable")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], Path(sys.argv[2])))
