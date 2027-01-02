"""Audit branch snapshots using only the scanner from the trusted checkout."""
import re
import yaml
import json
import os
import subprocess as sp
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPO = os.environ.get("GITHUB_REPOSITORY", "")
TEMP = Path(os.environ.get("RUNNER_TEMP", "/tmp"))


def read(*cmd, cwd=ROOT):
    return sp.check_output(cmd, cwd=cwd, text=True, timeout=300, stderr=sp.PIPE)


def api(path):
    return json.loads(read("gh", "api", "repos/" + REPO + "/" + path))


def pages(path):
    sep = "&" if "?" in path else "?"
    page = 1
    while True:
        rows = api(f"{path}{sep}per_page=100&page={page}")
        yield from rows
        if len(rows) < 100:
            break
        page += 1


def evidence():
    deployments, merged, opened, gaps = {}, set(), set(), []
    try:
        for d in pages("deployments"):
            statuses = api(f"deployments/{int(d['id'])}/statuses?per_page=1")
            if not statuses:
                gaps.append("配備状態不明 " + str(d["id"]))
                continue
            state = statuses[0]["state"]
            if state == "inactive":
                continue
            if state != "success":
                gaps.append("配備状態要確認 " + str(d["id"]))
                continue
            env = d["environment"].lower()
            label = ("本番配備記録" if d.get("production_environment") or env in ("production", "github-pages")
                     else "プレビュー配備記録" if d.get("transient_environment") or "preview" in env
                     else "配備先要確認")
            deployments.setdefault(d["sha"], set()).add(label)
    except Exception as exc:
        gaps.append("配備履歴取得不完全 " + type(exc).__name__)
    try:
        for p in pages("pulls?state=all"):
            head = p["head"]
            if p["state"] == "open":
                opened.add(p["base"]["ref"])
            if (head.get("repo") or {}).get("full_name") != REPO:
                continue
            if p["state"] == "open":
                opened.add(head["ref"])
            elif p["merged_at"] and p["base"]["ref"] == os.environ["DEFAULT_BRANCH"]:
                merged.add((head["ref"], head["sha"]))
    except Exception as exc:
        gaps.append("PR履歴取得不完全 " + type(exc).__name__)
    try:
        for state in ("queued", "in_progress", "waiting", "pending", "requested"):
            page = 1
            while True:
                runs = api(f"actions/runs?status={state}&per_page=100&page={page}")["workflow_runs"]
                for run in runs:
                    if (run.get("head_repository") or {}).get("full_name") == REPO and run["head_sha"]:
                        deployments.setdefault(run["head_sha"], set()).add("CI実行中・待機中")
                if len(runs) < 100:
                    break
                page += 1
    except Exception as exc:
        gaps.append("CI履歴取得不完全 " + type(exc).__name__)
    return deployments, merged, opened, gaps


def assess(name, sha, evidence_data, decisions):
    deployments, merged, opened, gaps = evidence_data
    labels = set(deployments.get(sha, ()))
    decision = decisions.get(sha, {})
    if decision.get("basis") and decision.get("use") in ("本番", "公開プレビュー", "開発・ビルド", "保存のみ"):
        labels.add(decision["use"])
    if name == os.environ["DEFAULT_BRANCH"]:
        labels.add("既定ブランチ")
    if name in opened:
        labels.add("開発・ビルド")
    candidate = (name, sha) in merged and name not in opened and name != os.environ["DEFAULT_BRANCH"]
    if len(labels) > 1:
        labels.discard("保存のみ")
    if not labels:
        labels.add("用途未確認")
    if not decision.get("basis") or gaps or decision.get("use") not in labels:
        labels.discard("保存のみ")
        labels.add("外部公開未確認")
    if labels.intersection({"本番", "公開プレビュー", "プレビュー配備記録", "本番配備記録", "配備先要確認"}):
        priority = "優先して到達性を確認"
    elif labels == {"保存のみ"}:
        priority = "再利用前に再確認"
    else:
        priority = "入力経路・実行権限を確認"
    scan_now = bool(labels - {"外部公開未確認", "用途未確認", "保存のみ"})
    return dict(scanNow=scan_now, uses=sorted(labels), triage=priority, basis=decision.get("basis"),
                cleanupReview=candidate and labels == {"保存のみ"} and not gaps)



def ci_inputs(checkout):
    """Potential entry points, not a claim that a finding is exploitable."""
    external = {"pull_request", "pull_request_target", "issue_comment", "issues",
                "pull_request_review", "pull_request_review_comment", "repository_dispatch",
                "workflow_run", "workflow_call", "discussion", "discussion_comment",
                "check_run", "check_suite", "fork", "watch", "public", "label"}
    result = []
    if (checkout / ".github/workflows").resolve() != checkout / ".github/workflows":
        raise ValueError("linked workflow directory")
    for path in sorted((checkout / ".github/workflows").glob("*")):
        if path.suffix not in (".yaml", ".yml"):
            continue
        if path.resolve() != path or path.stat().st_size > 1000000:
            raise ValueError("unsafe workflow path")
        text = path.read_text(encoding="utf-8-sig")
        data = yaml.safe_load(text)
        events = data.get("on", data.get(True))
        names = [events] if isinstance(events, str) else list(events)
        signals = sorted(set(names) & external)
        markers = [s for s in ("github.event.", "github.head_ref", "inputs.", "download-artifact",
                                "curl ", "wget ", "github.event_path", "GITHUB_EVENT_PATH")
                   if s.lower() in text.lower()]
        result.append(dict(file=path.name, triggers=names, externalEvents=signals,
                           inputHints=markers, requiresReview=bool(signals or markers)))
    return result


def prioritize(row, decision):
    for finding in row["findings"]:
        key = json.dumps([finding.get(k) for k in ("id", "name", "version", "source")], ensure_ascii=False)
        review = decision.get("reviews", {}).get(key, {})
        action = {"reachable": "優先対応", "blocked": "対策維持・経路変更時に再評価",
                  "offline": "再利用前に確認"}.get(review.get("status"))
        valid = bool(action and review.get("basis") and review.get("checkedAt"))
        finding["reviewKey"] = key
        finding["response"] = action if valid else "影響未確認・対応順位未確定"
        if valid:
            finding["assessment"] = review
    if any(w["requiresReview"] for w in row.get("ci", [])) and row["uses"] != ["保存のみ"]:
        row["uses"].append("CI外部入力候補")
        row["cleanupReview"] = False
        if row["triage"] != "優先して到達性を確認":
            row["triage"] = "CIの入力と該当処理の接続を優先確認"
    if row["errors"]:
        row["cleanupReview"] = False
        row["triage"] += "・未確認項目あり"
    if row["findings"] and not row["errors"] and row["uses"] == ["保存のみ"]:
        row["triage"] = "再利用前に再確認"


def scan(repo, sha, folder):
    out = folder / "report"
    checkout = folder / "target"
    read("git", "worktree", "add", "--detach", str(checkout), sha, cwd=repo)
    try:
        if read("git", "rev-parse", "HEAD", cwd=checkout).strip() != sha:
            raise ValueError("commit mismatch")
        env = dict(os.environ, SECURITY_AUDIT_OUTPUT=str(out), GITHUB_EVENT_NAME="branch_snapshot")
        env.pop("GITHUB_STEP_SUMMARY", None)
        scripts = ROOT / ".github/scripts"
        if (scripts / "security-audit.py").is_file():
            cmd = ["python3", "-I", str(scripts / "security-audit.py"), str(TEMP / "osv-scanner"), str(out)]
        else:
            cmd = ["node", str(scripts / "security-audit.mjs")]
        proc = sp.run(cmd, cwd=checkout, env=env, timeout=900, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        data = json.loads((out / "report.json").read_text())
        if data["commit"] != sha or proc.returncode not in (0, 1):
            raise ValueError("invalid report")
        if proc.returncode and not (data["findings"] or data["errors"]):
            raise ValueError("incomplete scan")
        try:
            ci = ci_inputs(checkout)
        except Exception as exc:
            ci = []
            data["errors"].append("CI入力未確認 " + type(exc).__name__)
        return dict(ci=ci, findings=data["findings"], errors=data["errors"], files=len(data["files"]),
                    packages=len(data["packages"]), failed=data["failed"])
    finally:
        read("git", "worktree", "remove", "--force", str(checkout), cwd=repo)

def main():
    dest = TEMP / "branch-results"
    dest.mkdir()
    config = ROOT / ".github/security-audit-exposure.json"
    decisions = json.loads(config.read_text()) if config.exists() else {}
    with tempfile.TemporaryDirectory(dir=TEMP) as tmp:
        repo = Path(tmp) / "repo"
        read("git", "-c", "credential.helper=!gh auth git-credential", "clone",
             "--no-checkout", "--no-tags", "--depth=1", "--no-single-branch",
             "https://github.com/" + REPO + ".git", str(repo))
        refs = read("git", "for-each-ref", "--format=%(objectname) %(refname:strip=3) %(symref)",
                    "refs/remotes/origin/", cwd=repo)
        branches = {}
        for line in refs.splitlines():
            sha, name, symbolic = line.split(" ", 2)
            if not symbolic:
                branches[name] = sha
        if os.environ["DEFAULT_BRANCH"] not in branches:
            raise ValueError("missing default branch")
        if os.environ.get("GITHUB_EVENT_NAME") == "pull_request":
            event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
            sha = event["pull_request"]["head"]["sha"]
            ref = "refs/pull/" + str(int(event["number"])) + "/head"
            read("git", "-c", "credential.helper=!gh auth git-credential", "fetch",
                 "--depth=1", "--no-tags", "origin", ref, cwd=repo)
            if read("git", "rev-parse", "FETCH_HEAD", cwd=repo).strip() != sha:
                raise ValueError("PR changed during audit")
            branches = {ref: sha}
            facts = ({}, set(), {ref}, [])
        else:
            facts = evidence()
        for key, info in decisions.items():
            if re.fullmatch("[0-9a-f]{40}", key) and info.get("basis") and info.get("use") in ("本番", "公開プレビュー", "開発・ビルド") and os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
                facts[0].setdefault(key, set()).add(info["use"])
        extra = set(facts[0]) - set(branches.values())
        report = dict(branches=branches, results={}, gaps=facts[3], otherDeployments=sorted(extra))
        if extra:
            report["deploymentNote"] = "ブランチ先端以外の配備記録も検査"
        def save():
            (dest / "branches.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        save()
        cache = {}
        targets = list(branches.items()) + [("deployment:" + key, key) for key in sorted(extra)]
        for name, sha in targets:
            row = assess(name, sha, facts, decisions)
            if not row["scanNow"]:
                row.update(sha=sha, findings=[], errors=[], failed=False,
                           status="保存のみ・検査保留" if "保存のみ" in row["uses"] else "用途未確認・未検査")
                report["results"][name] = row
                save()
                continue
            if sha not in cache:
                try:
                    if sha in extra:
                        if not re.fullmatch("[0-9a-f]{40}", sha):
                            raise ValueError("invalid deployment")
                        read("git", "-c", "credential.helper=!gh auth git-credential", "fetch",
                             "--no-tags", "--depth=1", "origin", sha, cwd=repo)
                    with tempfile.TemporaryDirectory(dir=tmp) as folder:
                        cache[sha] = scan(repo, sha, Path(folder))
                except Exception as exc:
                    cache[sha] = dict(failed=True, findings=[], errors=[type(exc).__name__])
            row.update(cache[sha], sha=sha, status="検査不完全" if cache[sha]["errors"] else "照合済み")
            prioritize(row, decisions.get(sha, {}))
            report["results"][name] = row
            save()
            print("監査済み", len(report["results"]), "/", len(targets), sha, flush=True)
    rows = list(report["results"].values())
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
        print("## 利用状況と依存関係の監査", file=out)
        print("ブランチ", len(branches), "本、その他の配備版", len(extra), "件。詳細と整理候補は branches.json を参照。公開可否は別途確認。", file=out)
        urgent = sum(f["response"] == "優先対応" for r in rows for f in r["findings"])
        print("根拠を登録した優先対応", urgent, "行。未評価の警告は影響未確認。", file=out)
        for gap in report["gaps"]:
            print("-", gap, file=out)
        print("\n|先端|検査状況|用途・配備記録|警告行|未確認行|警告時の判断|\n|---|---|---|---:|---:|---|", file=out)
        for row in rows:
            print("|", row["sha"][:12], "|", row["status"], "|", "、".join(row["uses"]), "|", len(row["findings"]) if row["scanNow"] else "—",
                  "|", len(row["errors"]) if row["scanNow"] else "—", "|", row["triage"], "|", file=out)
    return int(bool(report["gaps"]) or any(r["failed"] or r["errors"] or r["findings"] for r in rows))


if __name__ == "__main__":
    raise SystemExit(main())
