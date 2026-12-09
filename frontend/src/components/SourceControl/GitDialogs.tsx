import type { AppSettings } from "../../../../types/git";
import { withDefaultPrompts } from "../../lib/commit-prompts";
import { baseName, pathEquals } from "../../lib/tree";
import type { AppUpdates, GitUi, Workspace } from "../../lib/use-git-ui";
import { ActionConfirmDialog } from "../Dialogs/ActionConfirmDialog";
import { AiCommitDialog } from "../Dialogs/AiCommitDialog";
import { BranchDialog } from "../Dialogs/BranchDialog";
import { CloneGistDialog } from "../Dialogs/CloneGistDialog";
import { CloneRepoDialog } from "../Dialogs/CloneRepoDialog";
import { CreateGistDialog } from "../Dialogs/CreateGistDialog";
import { CreatePullRequestDialog } from "../Dialogs/CreatePullRequestDialog";
import { CreateRepoDialog } from "../Dialogs/CreateRepoDialog";
import { DirtyWorkDialog } from "../Dialogs/DirtyWorkDialog";
import { GitPullConfirmationDialog } from "../Dialogs/GitPullConfirmationDialog";
import { GitPushConfirmationDialog } from "../Dialogs/GitPushConfirmationDialog";
import { PublishDialog } from "../Dialogs/PublishDialog";
import { RestoreDialog } from "../Dialogs/RestoreDialog";
import { SettingsDialog } from "../Dialogs/Settings/SettingsDialog";
import { UpdateDialog } from "../Dialogs/UpdateDialog";

type GitDialogsProps = {
  workspace: Workspace;
  ui: GitUi;
  updates: AppUpdates;
  /** Folder new clones and repositories default to. */
  defaultParent: string;
  onSettingsSaved: (settings: AppSettings) => void;
};

export function GitDialogs({ workspace, ui, updates, defaultParent, onSettingsSaved }: GitDialogsProps) {
  const busy = ui.busy;
  const matchStatus = ui.matchRepo ? workspace.statuses[ui.matchRepo] : undefined;
  const createPrStatus = ui.createPrRepo ? workspace.statuses[ui.createPrRepo] : undefined;
  const activePath = workspace.activePath;

  return (
    <>
      {ui.settingsTab ? (
        <SettingsDialog
          initialTab={ui.settingsTab}
          selectedPrompt={workspace.selectedPrompt}
          onClose={() => ui.setSettingsTab(null)}
          onSaved={(settings) => {
            void workspace.applyAppSettings(settings);
            ui.bumpSecurityPlan();
            onSettingsSaved(settings);
          }}
          onAiSaved={() => void workspace.refreshAi()}
          onCheckForUpdates={() => void updates.checkForUpdate()}
          checkingUpdates={updates.checking || updates.installing}
        />
      ) : null}

      <UpdateDialog
        open={updates.open}
        mode={updates.mode}
        version={updates.version}
        notes={updates.notes}
        progress={updates.progress}
        error={updates.error}
        onClose={updates.dismiss}
        onInstall={() => void updates.install()}
      />

      {ui.branchRepo ? (
        <BranchDialog
          key={ui.branchRepo}
          repoPath={ui.branchRepo}
          dirty={workspace.statuses[ui.branchRepo]?.dirty ?? false}
          detached={workspace.statuses[ui.branchRepo]?.detached ?? false}
          busy={busy}
          onClose={() => ui.setBranchRepo(null)}
          onCheckout={(name) => workspace.checkoutBranch(ui.branchRepo ?? "", name)}
          onCreate={(name) => workspace.createBranch(ui.branchRepo ?? "", name)}
          onDelete={(name, force, remote) => workspace.deleteBranch(ui.branchRepo ?? "", name, force, remote)}
        />
      ) : null}

      {ui.createPrRepo && createPrStatus ? (
        <CreatePullRequestDialog
          key={ui.createPrRepo}
          repoPath={ui.createPrRepo}
          status={createPrStatus}
          headCommit={activePath && pathEquals(activePath, ui.createPrRepo) ? workspace.headCommit : null}
          prompt={withDefaultPrompts(workspace.commitPrompts)[workspace.selectedPrompt - 1]?.trim() ?? ""}
          openaiReady={workspace.openaiReady}
          onClose={() => ui.setCreatePrRepo(null)}
          onCreate={async (request) => {
            const repo = ui.createPrRepo;
            if (!repo) return "Select a repository first.";
            const result = await workspace.createPullRequest(repo, request);
            if (!result.ok) {
              return result.error;
            }
            ui.setCreatePrRepo(null);
            ui.openPullRequests(result.created.number, repo);
            return null;
          }}
        />
      ) : null}

      {activePath ? (
        <PublishDialog
          open={ui.publishOpen}
          repoName={workspace.activeStatus?.name ?? baseName(activePath)}
          repoPath={activePath}
          onClose={() => ui.setPublishOpen(false)}
          onPublish={async (options) => {
            await workspace.publishActive(options);
            ui.setPublishOpen(false);
          }}
        />
      ) : null}

      {ui.createRepoOpen ? <CreateRepoDialog onClose={() => ui.setCreateRepoOpen(false)} onCreate={workspace.createNewRepo} /> : null}

      {ui.createGistOpen ? <CreateGistDialog onClose={() => ui.setCreateGistOpen(false)} onCreate={workspace.createNewGist} /> : null}

      {ui.cloneRepoOpen ? (
        <CloneRepoDialog
          trees={workspace.trees}
          defaultParent={defaultParent}
          onClose={() => ui.setCloneRepoOpen(false)}
          onClone={workspace.cloneRepo}
          onOpenGist={() => {
            ui.setCloneRepoOpen(false);
            ui.setCloneGistOpen(true);
          }}
        />
      ) : null}

      {ui.cloneGistOpen ? (
        <CloneGistDialog
          trees={workspace.trees}
          defaultParent={defaultParent}
          onClose={() => ui.setCloneGistOpen(false)}
          onClone={workspace.cloneRepo}
          onOpenRepo={() => {
            ui.setCloneGistOpen(false);
            ui.setCloneRepoOpen(true);
          }}
        />
      ) : null}

      <AiCommitDialog
        open={workspace.aiOpen}
        drafts={workspace.drafts}
        generating={workspace.generating}
        busy={busy}
        aiAction={workspace.aiAction}
        logs={workspace.logs}
        pushPhase={workspace.aiPushPhase}
        pushTotal={workspace.aiPushTotal}
        pushError={workspace.error}
        error={workspace.reviewError}
        onClose={workspace.cancelAiReview}
        onChange={workspace.updateDraft}
        onToggle={workspace.toggleDraft}
        onSave={workspace.saveDrafts}
        onCommit={() => void workspace.commitDrafts(false)}
        onCommitAndPush={() => void workspace.commitDrafts(true)}
      />

      <GitPullConfirmationDialog
        pullPaths={workspace.pullPaths}
        visible={workspace.pullDialogOpen}
        logs={workspace.logs}
        error={workspace.error}
        editor={workspace.defaultEditor}
        onClose={workspace.cancelPull}
        onHide={workspace.hidePullDialog}
        onPhaseChange={ui.setPullPhase}
        onConfirm={workspace.confirmPull}
        onOpenConflict={(path) => void workspace.openMergeInEditor(path)}
        onFinishMerge={(path) => void workspace.finishMerge(path)}
        onAbortMerge={(path) => void workspace.abortMerge(path)}
      />

      <GitPushConfirmationDialog
        pushPaths={workspace.pushPaths}
        visible={workspace.pushDialogOpen}
        logs={workspace.logs}
        error={workspace.error}
        onClose={workspace.cancelPush}
        onHide={workspace.hidePushDialog}
        onPhaseChange={ui.setPushPhase}
        onConfirm={workspace.confirmPush}
      />

      <RestoreDialog open={ui.restoreOpen} items={workspace.hiddenItems} onClose={() => ui.setRestoreOpen(false)} onRestore={workspace.restoreRemoved} />

      <ActionConfirmDialog
        id="clear-commits-dialog"
        title="Clear commit messages"
        copy="Clear the commit message and description, including AI review drafts that have not been committed."
        confirmLabel="Clear"
        open={ui.clearOpen}
        onClose={() => ui.setClearOpen(false)}
        onConfirm={() => {
          ui.setClearOpen(false);
          workspace.clearCommitDrafts();
        }}
      />

      <DirtyWorkDialog
        id="match-remote-dialog"
        open={ui.matchRepo !== null}
        title="Make branch match GitHub"
        copy={`${matchStatus?.branch ?? "This branch"} will be reset to exactly match ${matchStatus?.upstream ?? "its GitHub branch"}. Local commits that were never pushed drop off it.`}
        confirmLabel="Match GitHub"
        changed={(matchStatus?.staged ?? 0) + (matchStatus?.unstaged ?? 0)}
        untracked={matchStatus?.untracked ?? 0}
        working={ui.matchWorking}
        error={null}
        onClose={() => {
          if (!ui.matchWorking) ui.setMatchRepo(null);
        }}
        onConfirm={(choice) => {
          const path = ui.matchRepo;
          if (!path) return;
          ui.setMatchWorking(true);
          void workspace.matchRemote(path, choice).finally(() => {
            ui.setMatchWorking(false);
            ui.setMatchRepo(null);
          });
        }}
      />
    </>
  );
}
