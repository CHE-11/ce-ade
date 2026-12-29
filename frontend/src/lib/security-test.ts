import type { SecurityReport, SecurityList } from "../../../types/git";

let selected: { project: string; repo: string | null } | undefined;

export function setSecurityRepository(project: string, repo: string | null) {
  const current = { project, repo };
  selected = current;
  return () => { if (selected === current) selected = undefined; };
}

export function securityRepository(project: string) {
  return selected?.project === project ? selected.repo : null;
}

export const severities = ["Critical", "High", "Medium", "Low"] as const;
const marker = "<!-- ce-ade-security-report -->\n";

function strings(items: unknown): items is string[] {
  return Array.isArray(items) && items.every(value => typeof value === "string");
}

function validList(list: SecurityList | null) {
  return list === null || (typeof list.summary === "string" && typeof list.limitations === "string"
    && Array.isArray(list.findings) && list.findings.every(f => severities.includes(f.severity)
      && strings([f.title, f.confidence, f.file, f.evidence, f.impact, f.remediation, f.agreement])
      && (f.line === null || Number.isSafeInteger(f.line))));
}

export function parseReport(text: string): SecurityReport | null {
  if (!text.startsWith(marker)) return null;
  try {
    const report: SecurityReport = JSON.parse(text.slice(marker.length));
    const { scope, providers, reviews, draft, errors, retry, repo, focus } = report;
    if (!strings([scope.branch, scope.base, scope.head, scope.ancestor, repo, focus])
        || !strings(scope.files) || !Number.isSafeInteger(scope.omitted) || !strings(errors)
        || !strings(providers) || new Set(providers).size !== 3 || providers.length !== 3
        || !Array.isArray(reviews) || reviews.length !== 2 || !reviews.every(validList)
        || !validList(draft) || (draft && (reviews.includes(null) || errors.length))
        || (retry !== null && typeof retry !== "string")) return null;
    return report;
  } catch { return null; }
}

export function totals(list: SecurityList) {
  return severities.map(severity => [severity, list.findings.filter(f => f.severity === severity).length] as const);
}

export function markdown(list: SecurityList) {
  return [list.summary, ...list.findings.map(f => [
    "### " + f.severity + " · " + f.title,
    f.file + (f.line ? ":" + f.line : "") + " · Confidence " + f.confidence,
    "**Evidence** " + f.evidence, "**Impact** " + f.impact,
    "**Recommendation** " + f.remediation, f.agreement,
  ].filter(Boolean).join("\n\n")), list.findings.length ? "" : "No security concerns identified in the reviewed changes.",
    list.limitations && "### Coverage and limitations\n\n" + list.limitations].filter(Boolean).join("\n\n");
}

export function copyText(report: SecurityReport) {
  const {scope, draft, stale, errors, providers} = report;
  return ["# Security Test — " + (draft ? "Draft" : "Incomplete"),
    scope.branch + " (" + scope.head + ") compared with " + scope.base + " from " + scope.ancestor,
    scope.files.length + " files reviewed · " + scope.omitted + " exclusions",
    "Reviewers " + providers.slice(0, 2).join(", ") + " · Finalizer " + providers[2],
    stale && "Changes detected or scope could not be rechecked. Run again.", ...errors,
    draft && totals(draft).map(pair => pair.join(" ")).join(" · "),
    draft && markdown(draft)].filter(Boolean).join("\n\n");
}
