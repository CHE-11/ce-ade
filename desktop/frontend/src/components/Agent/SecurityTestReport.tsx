import { useState } from "react";
import type { SecurityList, SecurityReport } from "../../../../types/git";
import { copyText, totals } from "../../lib/security-test";
import Markdown from "react-markdown";
import { relativeTo } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";

const colors = { Critical: "text-red-400", High: "text-orange-400", Medium: "text-amber-300", Low: "text-zinc-400" };

function Findings({ id, list, repo, project, files }: { id: string; list: SecurityList; repo: string; project: string | null; files: string[] }) {
  return <div className="space-y-2">
    <div id={id + "-summary"} className="agent-markdown">
      <Markdown skipHtml disallowedElements={["img", "a"]} unwrapDisallowed>{list.summary}</Markdown>
    </div>
    {list.findings.length === 0 && <p>No security concerns identified in the reviewed changes.</p>}
    {list.findings.map((finding, i) => {
      const relative = project && files.includes(finding.file) && relativeTo(project, repo + "/" + finding.file);
      const path = finding.file + (finding.line ? ":" + finding.line : "");
      return <section key={i} className="space-y-1 border-t border-zinc-800 pt-2">
        <h4 className="font-medium"><span className={colors[finding.severity]}>{finding.severity}</span> · {finding.title}</h4>
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
          {relative && !relative.split(/[\\/]/).some(part => part === ".." || part.includes(":"))
            ? <button type="button" className="text-left font-mono hover:underline"
                onClick={() => useEditor.getState().openFile(relative, { line: finding.line || undefined, column: 1 })}>{path}</button>
            : <span>{path}</span>}
          <span>Confidence {finding.confidence}</span>
        </div>
        <p><strong>Evidence</strong> {finding.evidence}</p>
        <p><strong>Impact</strong> {finding.impact}</p>
        <p><strong>Recommendation</strong> {finding.remediation}</p>
        {finding.agreement && <p className="text-zinc-400">{finding.agreement}</p>}
      </section>;
    })}
    {list.limitations && <p className="text-xs text-zinc-400"><strong>Coverage and limitations</strong> {list.limitations}</p>}
  </div>;
}

export function SecurityTestReport({ id, report, retry, project }: {
  id: string; report: SecurityReport; project: string | null; retry?: () => void;
}) {
  const [copy, setCopy] = useState("Copy report");
  const { scope, draft, providers, reviews, errors, stale, repo } = report;
  return <article id={id} className="w-full min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Security Test · {draft ? "Draft" : errors.length ? "Incomplete" : "No eligible changes"}</h3>
      {draft && <button type="button" className="text-xs text-zinc-400 hover:text-zinc-100" onClick={async () => {
        try { await navigator.clipboard.writeText(copyText(report)); setCopy("Copied"); }
        catch { setCopy("Copy failed · Retry"); }
      }}>{copy}</button>}
    </header>
    <div className="space-y-1 text-xs text-zinc-400">
      <p title={repo}>{scope.branch} · {scope.head.slice(0, 8)} compared with {scope.base} · {scope.ancestor.slice(0, 8)}</p>
      <p>{scope.files.length} eligible files · Reviewers {providers[0]}, {providers[1]} · Finalizer {providers[2]}</p>
      {scope.omitted > 0 && <p>{scope.omitted} entries excluded by privacy, format or size limits.</p>}
      {!!scope.files.length && <details><summary className="cursor-pointer">Reviewed paths</summary>
        {scope.files.map(path => <p key={path}>{path}</p>)}</details>}
    </div>
    {stale && <p className="text-amber-300">The changes differ or could not be rechecked. Run a fresh review.</p>}
    {errors.map((error, i) => <p key={i} role="alert" className="text-amber-300">{error}</p>)}
    {retry && <button type="button" onClick={retry} className="text-xs text-sky-400 hover:underline">Retry failed steps</button>}
    {draft && <>
      <div className="flex flex-wrap gap-3 text-xs">{totals(draft).map(([severity, count]) =>
        <span key={severity} className={count ? colors[severity] : "text-zinc-400"}>{severity} {count}</span>)}</div>
      <Findings id={id} list={draft} project={project} repo={repo} files={scope.files} />
    </>}
    {reviews.map((list, i) => list && <details key={i} className="border-t border-zinc-800 pt-2">
      <summary className="mb-2 cursor-pointer text-xs text-zinc-300">Reviewer {i ? "B" : "A"} · {providers[i]} · Original concern list ({list.findings.length})</summary>
      <Findings id={id + "-review-" + i} list={list} project={project} repo={repo} files={scope.files} />
    </details>)}
  </article>;
}
