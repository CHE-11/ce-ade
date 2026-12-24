import { Combobox } from "@/components/Combobox";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { githubSyncAuth, setGithubSyncToken } from "../../lib/git-client";
import type { GithubSyncAuth } from "../../../../types/git";
import type { AiPrompts, CommitVerbosity } from "../../../../types/git";
import { builtinAgentLabel } from "../../lib/agent-models";
import { useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import { Button } from "../Button";

function GitSyncSettings() {
  const [auth, setAuth] = useState<GithubSyncAuth>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    githubSyncAuth().then(
      value => { if (active) setAuth(value); },
      reason => { if (active) setError(String(reason)); },
    );
    return () => { active = false; };
  }, []);

  async function update(remove = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setAuth(await setGithubSyncToken(remove ? null : input.current?.value.trim() ?? ""));
      if (input.current) input.current.value = "";
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section id="git-sync-section" className="mt-4 border-b border-zinc-800 pb-4">
      <h3 id="git-sync-heading" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">Push and pull</h3>
      <p id="git-sync-status" role="status" className="mt-2 text-sm font-medium">
        {busy ? "Updating…" : auth?.enabled ? "Restricted GitHub token active" : auth ? "Using Git credentials" : error ? "Sync settings unavailable" : "Loading…"}
      </p>
      <p id="git-sync-help" className="mt-1 text-xs leading-5 text-zinc-400">
        Use a fine-grained personal access token for selected repositories. Grant Contents read access for pull or read and write for push.
        Token mode requires GitHub HTTPS remotes across ce-ade and skips automatic publishing. It does not use the account below.
        {auth && (auth.persistent ? " Stored in Windows Credential Manager for ce-ade only." : " Active until ce-ade closes. Restarting restores Git credentials.")}
      </p>
      <label id="git-sync-label" htmlFor="git-sync-token" className="mt-3 block text-xs">GitHub personal access token</label>
      <div id="git-sync-controls" className="mt-1 flex flex-wrap items-center gap-2">
        <input id="git-sync-token" ref={input} type="password" autoComplete="new-password" spellCheck={false}
          aria-describedby="git-sync-help" disabled={busy || !auth} placeholder="github_pat_…"
          className="h-8 min-w-0 flex-auto rounded border border-zinc-700 bg-chrome px-2 text-sm focus-visible:outline-2 focus-visible:outline-blue-400"
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              void update();
            }
          }} />
        <Button id="git-sync-save" disabled={busy || !auth} onClick={() => void update()}>
          {auth?.enabled ? "Replace token" : "Use token"}
        </Button>
        {auth?.enabled && <Button id="git-sync-remove" variant="ghost" disabled={busy} onClick={() => void update(true)}>Remove token</Button>}
      </div>
      {error && <p id="git-sync-error" role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
    </section>
  );
}

const FALLBACK_AGENTS = ["codex", "claude", "gemini"];

const LINE_ENDINGS: { id: string; label: string }[] = [
  { id: "", label: "Keep Git's current default" },
  { id: "true", label: "Windows checkout (CRLF), commit as LF" },
  { id: "input", label: "Commit as LF, leave checkout unchanged" },
  { id: "false", label: "Leave line endings unchanged" },
];

const fieldClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

type GitSettingsProps = {
  gitAvailable: boolean;
  busy: boolean;
  credentialManager: boolean;
  helperConfigured: boolean;
  accounts: string[];
  accountsError: string | null;
  signingIn: boolean;
  cancelling: boolean;
  signingOut: string | null;
  username: string;
  name: string;
  email: string;
  defaultBranch: string;
  autocrlf: string;
  error: string | null;
  notice: string | null;
  commitAgent: string;
  commitVerbosity: CommitVerbosity;
  prompts: AiPrompts;
  promptTab: number;
  onCommitAgentChange: (agent: string) => void;
  onCommitVerbosityChange: (verbosity: CommitVerbosity) => void;
  onPromptTabChange: (index: number) => void;
  onPromptChange: (index: number, value: string) => void;
  onNameChange: (name: string) => void;
  onEmailChange: (email: string) => void;
  onDefaultBranchChange: (branch: string) => void;
  onAutocrlfChange: (autocrlf: string) => void;
  onUsernameChange: (username: string) => void;
  onSignIn: () => void;
  onCancelSignIn: () => void;
  onSignOut: (account: string) => void;
  onSubmit: () => void;
};

export const GitSettings = memo(function GitSettings({
  gitAvailable,
  busy,
  credentialManager,
  helperConfigured,
  accounts,
  accountsError,
  signingIn,
  cancelling,
  signingOut,
  username,
  name,
  email,
  defaultBranch,
  autocrlf,
  error,
  notice,
  commitAgent,
  commitVerbosity,
  prompts,
  promptTab,
  onCommitAgentChange,
  onCommitVerbosityChange,
  onPromptTabChange,
  onPromptChange,
  onNameChange,
  onEmailChange,
  onDefaultBranchChange,
  onAutocrlfChange,
  onUsernameChange,
  onSignIn,
  onCancelSignIn,
  onSignOut,
  onSubmit,
}: GitSettingsProps) {
  const runtime = useAgents((state) => state.runtime);
  const agentSettings = useSettings((state) => state.agents);
  const agents = useMemo(() => {
    const builtins = runtime?.builtinAgents.length ? runtime.builtinAgents : FALLBACK_AGENTS;
    const custom = agentSettings.customAgents.map((agent) => agent.name.trim().toLowerCase()).filter(Boolean);
    const names = [...new Set([...builtins, ...custom])];
    return commitAgent && !names.includes(commitAgent) ? [commitAgent, ...names] : names;
  }, [agentSettings.customAgents, commitAgent, runtime?.builtinAgents]);

  const lineEndings = useMemo(() => {
    if (autocrlf && !LINE_ENDINGS.some((item) => item.id === autocrlf)) {
      return [...LINE_ENDINGS, { id: autocrlf, label: autocrlf }];
    }
    return LINE_ENDINGS;
  }, [autocrlf]);

  return (
    <>
      {!gitAvailable ? (
        <p id="settings-panel-git" role="tabpanel" aria-labelledby="settings-tab-git" className="mt-4 text-sm text-amber-200">
          Install Git and make sure git is on your PATH, then restart ce-ade.
        </p>
      ) : (
        <form
          id="settings-panel-git"
          role="tabpanel"
          aria-labelledby="settings-tab-git"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <p id="git-settings-intro" className="mt-4 text-sm text-zinc-300">
            Choose how to sync GitHub repositories and set the name and email Git writes on new commits.
          </p>

          <GitSyncSettings />

          <section id="git-account-section" className="mt-4">
            <h3 id="git-account-heading" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Account
            </h3>
            <p id="git-account-status" className="mt-2 text-sm text-zinc-300">
              {accountStatus(credentialManager, helperConfigured, accounts)}
            </p>
            {accounts.length > 0 ? (
              <div id="git-account-list" className="mt-3 flex flex-col gap-2">
                {accounts.map((account) => (
                  <div
                    id={domId("git-account", account)}
                    key={account}
                    className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2"
                  >
                    <span id={domId("git-account-name", account)} className="truncate text-sm text-zinc-100">
                      {account}
                    </span>
                    <Button id={domId("git-account-sign-out", account)} variant="ghost" onClick={() => onSignOut(account)} disabled={busy}>
                      <span id={domId("git-account-sign-out-label", account)}>
                        {signingOut === account ? "Signing out…" : "Sign out"}
                      </span>
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {accountsError ? (
              <p id="git-account-error" className="mt-2 text-sm text-red-400">
                {accountsError}
              </p>
            ) : null}
            {credentialManager && !helperConfigured ? (
              <p id="git-helper-hint" className="mt-2 text-xs text-zinc-500">
                Sign-in sets Git Credential Manager as Git's credential helper.
              </p>
            ) : null}
            <label
              id="git-username-label"
              htmlFor="git-username-input"
              className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
            >
              GitHub username
            </label>
            <input
              id="git-username-input"
              value={username}
              onChange={(event) => onUsernameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onSignIn();
                }
              }}
              autoComplete="off"
              spellCheck={false}
              disabled={busy || signingIn}
              placeholder={accounts.length === 0 ? "Optional for the first account" : "other-user"}
              className={fieldClass}
            />
            <p id="git-username-hint" className="mt-1 text-xs text-zinc-500">
              {accounts.length === 0
                ? "Leave this blank to use the GitHub account already open in the browser."
                : "Enter the other GitHub username. Switch to that account in the browser before authorizing."}
            </p>
            <div id="git-sign-in-row" className="mt-3 flex flex-wrap items-center gap-2">
              {signingIn ? (
                <>
                  <p id="git-sign-in-status" className="text-sm text-zinc-300">
                    Waiting for Git Credential Manager. Finish in the browser when it opens.
                  </p>
                  <Button id="git-sign-in-cancel" variant="ghost" onClick={onCancelSignIn} disabled={cancelling}>
                    <span id="git-sign-in-cancel-label">{cancelling ? "Cancelling…" : "Cancel sign-in"}</span>
                  </Button>
                </>
              ) : (
                <Button
                  id="git-sign-in"
                  variant={accounts.length === 0 ? "primary" : "secondary"}
                  onClick={onSignIn}
                  disabled={!credentialManager || busy}
                >
                  <span id="git-sign-in-label">Sign in with GitHub</span>
                </Button>
              )}
            </div>
          </section>

          <section id="git-commits-section" className="mt-5">
            <h3 id="git-commits-heading" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Commits
            </h3>
            <label id="git-name-label" htmlFor="git-name-input" className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Name
            </label>
            <input
              id="git-name-input"
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              autoComplete="off"
              disabled={busy}
              placeholder="Your name"
              className={fieldClass}
            />
            <label id="git-email-label" htmlFor="git-email-input" className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Email
            </label>
            <input
              id="git-email-input"
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              autoComplete="off"
              disabled={busy}
              placeholder="you@example.com"
              className={fieldClass}
            />
            <p id="git-identity-hint" className="mt-1 text-xs text-zinc-500">
              Stored in your global Git config. A repository can keep its own user.name and user.email.
            </p>
          </section>

          <section id="git-defaults-section" className="mt-5">
            <h3 id="git-defaults-heading" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Defaults
            </h3>
            <label id="git-branch-label" htmlFor="git-branch-input" className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Default branch
            </label>
            <input
              id="git-branch-input"
              value={defaultBranch}
              onChange={(event) => onDefaultBranchChange(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder="main"
              className={fieldClass}
            />
            <p id="git-branch-hint" className="mt-1 text-xs text-zinc-500">
              Used when Git creates a repository. Leave this blank to keep Git's default. Pull still follows each
              repository's own default branch.
            </p>
            <label
              id="git-line-ending-label"
              htmlFor="git-line-ending-select"
              className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
            >
              Line endings
            </label>
            <Combobox size="default"
              id="git-line-ending-select"
              value={autocrlf}
              onValueChange={onAutocrlfChange}
              disabled={busy}
              className="w-full"
            >
              {lineEndings.map((item) => (
                <option id={`git-line-ending-${item.id || "default"}`} key={item.id || "default"} value={item.id}>
                  {item.label}
                </option>
              ))}
            </Combobox>
            <p id="git-line-ending-hint" className="mt-1 text-xs text-zinc-500">
              Stored in your global Git config as core.autocrlf.
            </p>
          </section>

          <section id="git-ai-section" className="mt-5">
            <h3 id="git-ai-heading" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              AI commits
            </h3>
            <label id="git-ai-agent-label" htmlFor="git-ai-agent" className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Agent
            </label>
            <Combobox size="default"
              id="git-ai-agent"
              value={commitAgent}
              disabled={busy || agents.length === 0}
              onValueChange={onCommitAgentChange}
              className="w-full"
            >
              {agents.map((agent) => (
                <option id={`git-ai-agent-${agent}`} key={agent} value={agent}>
                  {agentSettings.customAgents.find((custom) => custom.name.trim().toLowerCase() === agent)?.label.trim() || builtinAgentLabel(agent)}
                </option>
              ))}
            </Combobox>
            <p id="git-ai-agent-hint" className="mt-1 text-xs text-zinc-500">
              Commit messages and pull request text are written by this agent. Its model and thinking level come from Agent settings.
            </p>
            <div id="git-ai-verbosity-field" className="mt-4">
              <p id="git-ai-verbosity-label" className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                Commit verbosity
              </p>
              <div className="flex overflow-hidden rounded-md border border-zinc-700" role="group" aria-labelledby="git-ai-verbosity-label">
                {(
                  [
                    { id: "quick", label: "Quick (concise summary)" },
                    { id: "descriptive", label: "Descriptive (subject + details)" },
                  ] as const
                ).map((opt) => {
                  const selected = commitVerbosity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      id={`git-ai-verbosity-${opt.id}`}
                      type="button"
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => onCommitVerbosityChange(opt.id)}
                      className={`h-8 flex-1 text-xs transition-colors disabled:opacity-50 ${
                        selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-zinc-500">
                Default verbosity when generating AI commit messages in Source Control.
              </p>
            </div>
            {runtime && !runtime.ready ? (
              <p id="git-ai-runtime" className="mt-1 text-xs text-amber-200">
                {runtime.message ?? "acpx is not ready. Install it from Agent settings."}
              </p>
            ) : null}
            <div id="ai-prompts" className="mt-4">
              <p id="ai-prompts-label" className="mb-1 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                AI prompts
              </p>
              <div id="ai-prompt-tabs" className="flex overflow-hidden rounded-md border border-zinc-700" role="tablist" aria-label="AI prompts">
                {prompts.map((_, index) => {
                  const selected = promptTab === index;
                  return (
                    <button
                      id={`ai-prompt-tab-${index + 1}`}
                      key={index}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-controls="ai-prompt-input"
                      onClick={() => onPromptTabChange(index)}
                      className={`h-8 flex-1 text-sm ${selected ? "bg-violet-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800"}`}
                    >
                      {index + 1}
                    </button>
                  );
                })}
              </div>
              <textarea
                id="ai-prompt-input"
                role="tabpanel"
                value={prompts[promptTab] ?? ""}
                disabled={busy}
                onChange={(event) => onPromptChange(promptTab, event.target.value)}
                rows={5}
                placeholder="System prompt for commit messages. Leave blank to skip this slot."
                className="mt-2 w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
              />
            </div>
          </section>
        </form>
      )}
      {error ? (
        <p id="git-settings-error" className="mt-3 text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p id="git-settings-notice" className="mt-3 text-sm text-zinc-300" role="status">
          {notice}
        </p>
      ) : null}
    </>
  );
});

function accountStatus(credentialManager: boolean, helperConfigured: boolean, accounts: string[]) {
  if (!credentialManager) {
    return "Install Git for Windows to sign in with Git Credential Manager, then restart ce-ade.";
  }
  if (accounts.length === 0) {
    return helperConfigured
      ? "Sign in to store a GitHub account for HTTPS pull and push."
      : "Sign in to store a GitHub account and set Git Credential Manager as Git's credential helper.";
  }
  if (accounts.length === 1) {
    return "HTTPS remotes use this account through Git Credential Manager. SSH remotes keep using your SSH keys.";
  }
  return "HTTPS remotes use these accounts through Git Credential Manager. SSH remotes keep using your SSH keys.";
}
