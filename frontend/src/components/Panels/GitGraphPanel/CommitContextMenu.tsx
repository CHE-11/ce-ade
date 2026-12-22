import { CopyPlus, GitBranchPlus, History, RotateCcw, Undo2 } from "lucide-react";
import type { GraphCommit } from "../../../../../types/git";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ContextMenu";

export type CommitActionKind = "go-back" | "restore" | "branch" | "pick" | "uncommit";

export type CommitActionRequest = {
  hash: string;
  kind: CommitActionKind;
  nonce: number;
};

type CommitContextMenuProps = {
  commit: GraphCommit;
  isHead: boolean;
  branch: string | null;
  busy: boolean;
  x: number;
  y: number;
  onClose: () => void;
  onAction: (kind: CommitActionKind) => void;
};

export function CommitContextMenu({ commit, isHead, branch, busy, x, y, onClose, onAction }: CommitContextMenuProps) {
  const choose = (kind: CommitActionKind) => {
    onClose();
    onAction(kind);
  };
  const target = branch ?? "the current commit";

  return (
    <ContextMenu id="commit-menu" label={`Actions for ${commit.subject || commit.hash.slice(0, 7)}`} x={x} y={y} scrollParentId="git-graph-scroll" onClose={onClose}>
      <ContextMenuItem
        id="commit-menu-go-back"
        icon={<History id="commit-menu-go-back-glyph" aria-hidden="true" />}
        label={isHead ? "Discard uncommitted changes" : "Go back to this commit"}
        title={isHead ? "Make the files match this commit again" : `Move ${target} back to this commit. Later commits drop off it.`}
        disabled={busy}
        onClick={() => choose("go-back")}
      />
      <ContextMenuItem
        id="commit-menu-restore"
        icon={<RotateCcw id="commit-menu-restore-glyph" aria-hidden="true" />}
        label="Undo this commit's changes"
        title="Reverse what this commit changed and leave the result uncommitted. History stays as it is."
        disabled={busy}
        onClick={() => choose("restore")}
      />
      <ContextMenuSeparator id="commit-menu-separator-branch" />
      <ContextMenuItem
        id="commit-menu-branch"
        icon={<GitBranchPlus id="commit-menu-branch-glyph" aria-hidden="true" />}
        label="Start a branch here"
        title="Make a new branch that starts at this commit and switch to it"
        disabled={busy}
        onClick={() => choose("branch")}
      />
      {isHead ? null : (
        <ContextMenuItem
          id="commit-menu-pick"
          icon={<CopyPlus id="commit-menu-pick-glyph" aria-hidden="true" />}
          label={branch ? `Copy onto ${branch}` : "Copy onto current branch"}
          title="Add this commit's changes to the current branch as a new commit (cherry-pick)"
          disabled={busy}
          onClick={() => choose("pick")}
        />
      )}
      {isHead ? (
        <>
          <ContextMenuSeparator id="commit-menu-separator-uncommit" />
          <ContextMenuItem
            id="commit-menu-uncommit"
            icon={<Undo2 id="commit-menu-uncommit-glyph" aria-hidden="true" />}
            label="Undo last commit"
            title="Remove this commit and keep its changes as uncommitted files"
            disabled={busy}
            onClick={() => choose("uncommit")}
          />
        </>
      ) : null}
    </ContextMenu>
  );
}
