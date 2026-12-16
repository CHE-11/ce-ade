import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { editor, IPosition, IRange } from "monaco-editor";
import {
  attachToAgent,
  buildErrorAgentContext,
  formatAgentContext,
  type AgentContextInput,
  type ErrorDiagnosticInput,
} from "../agent-context";
import { editorPathForFile } from "../stores/projects";
import { useEditor } from "../stores/editor";
import { monaco } from "./setup";

export const HOVER_ADD_TO_AGENT_COMMAND = "ce-ade.hoverAddToAgent";
const SELECTION_HOVER_SENTINEL = "\u200B\u200B\u200B";
const AGENT_HOVER_BUTTON_ATTR = "data-ce-agent-hover-action";
const COPY_HOVER_BUTTON_ATTR = "data-ce-agent-copy-action";

type HoverWidgetLike = {
  getPosition?: () => { position?: IPosition | null } | null;
  handleContentsChanged?: () => void;
};

type HoverWrapperLike = {
  widget?: HoverWidgetLike;
  getDomNode?: () => HTMLElement;
};

type ContentHoverContributionLike = {
  hideContentHover?: () => void;
  onHoverContentsChanged?: monaco.IEvent<void>;
  _onHoverContentsChanged?: { event: monaco.IEvent<void> };
  _contentWidget?: HoverWrapperLike;
};

function toDiagnosticInput(marker: editor.IMarker): ErrorDiagnosticInput {
  const code = typeof marker.code === "object" ? String(marker.code.value) : marker.code;
  return {
    startLineNumber: marker.startLineNumber,
    startColumn: marker.startColumn,
    endLineNumber: marker.endLineNumber,
    endColumn: marker.endColumn,
    severityLabel: monaco.MarkerSeverity[marker.severity] ?? "Error",
    source: marker.source || undefined,
    code: code || undefined,
    message: marker.message,
    related: marker.relatedInformation?.map((info) => ({
      path: info.resource.fsPath || info.resource.path,
      line: info.startLineNumber,
      column: info.startColumn,
      message: info.message,
    })),
  };
}

let resolveProject: (model: editor.ITextModel) => string | undefined = () => undefined;
let registered = false;
const hookedEditors = new WeakSet<editor.ICodeEditor>();

function projectForModel(model: editor.ITextModel) {
  if (model.uri.scheme !== "file") return undefined;
  return resolveProject(model) ?? useEditor.getState().project ?? undefined;
}

function matchingMarkers(model: editor.ITextModel, range: IRange, includeLineFallback: boolean) {
  const allMarkers = monaco.editor.getModelMarkers({ resource: model.uri });
  const intersecting = allMarkers.filter((marker) => monaco.Range.areIntersectingOrTouching(marker, range));
  if (intersecting.length || !includeLineFallback) return intersecting;
  return allMarkers.filter(
    (marker) => marker.startLineNumber <= range.endLineNumber && marker.endLineNumber >= range.startLineNumber,
  );
}

function buildHoverContext(ed: editor.ICodeEditor, hoverPos: IPosition | null): { context: AgentContextInput; project: string } | null {
  const model = ed.getModel();
  if (!model || model.isDisposed()) return null;
  const project = projectForModel(model);
  if (!project) return null;
  const path = editorPathForFile(project, model.uri.fsPath) ?? model.uri.fsPath;
  const selection = ed.getSelection();
  const useSelection = Boolean(selection && !selection.isEmpty() && (!hoverPos || selection.containsPosition(hoverPos)));
  const fallbackPos = hoverPos ?? ed.getPosition();
  const range: IRange = useSelection && selection
    ? selection
    : fallbackPos
      ? new monaco.Range(fallbackPos.lineNumber, fallbackPos.column, fallbackPos.lineNumber, fallbackPos.column)
      : new monaco.Range(1, 1, 1, 1);

  const matching = matchingMarkers(model, range, !useSelection);
  const context: AgentContextInput = matching.length
    ? buildErrorAgentContext({
        path,
        language: model.getLanguageId(),
        lines: model.getLinesContent(),
        markers: matching.map(toDiagnosticInput),
        range,
      })
    : useSelection
      ? {
          path,
          startLine: range.startLineNumber,
          endLine: range.endColumn === 1 && range.endLineNumber > range.startLineNumber ? range.endLineNumber - 1 : range.endLineNumber,
          text: model.getValueInRange(range),
          language: model.getLanguageId(),
        }
      : {
          path,
          startLine: range.startLineNumber,
          endLine: range.startLineNumber,
          text: model.getLineContent(range.startLineNumber),
          language: model.getLanguageId(),
        };

  return { context, project };
}

async function copyPromptText(text: string) {
  try {
    await writeText(text);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

function attachHoverButton(ed: editor.ICodeEditor) {
  if (hookedEditors.has(ed)) return;
  const hoverController = ed.getContribution("editor.contrib.contentHover") as ContentHoverContributionLike | null;
  if (!hoverController) return;
  // Monaco's standalone build retains the emitter but strips the public event.
  const onContentsChanged = hoverController.onHoverContentsChanged ?? hoverController._onHoverContentsChanged?.event;
  if (!onContentsChanged) return;
  hookedEditors.add(ed);

  let syncing = false;
  let copiedTimer = 0;

  const triggerFromHover = (hoverPos: IPosition | null) => {
    const built = buildHoverContext(ed, hoverPos);
    if (!built) return;
    attachToAgent([built.context], built.project);
    hoverController.hideContentHover?.();
  };

  const copyFromHover = (hoverPos: IPosition | null, copyButton: HTMLElement, copyIcon: HTMLElement) => {
    const built = buildHoverContext(ed, hoverPos);
    if (!built) return;
    const prompt = formatAgentContext(built.context);
    void copyPromptText(prompt)
      .then(() => {
        if (!copyButton.isConnected) return;
        copyIcon.className = "icon codicon codicon-check";
        copyButton.dataset.copied = "true";
        window.clearTimeout(copiedTimer);
        copiedTimer = window.setTimeout(() => {
          copiedTimer = 0;
          copyIcon.className = "icon codicon codicon-copy";
          delete copyButton.dataset.copied;
        }, 1500);
      })
      .catch(() => undefined);
  };

  const syncHoverAction = () => {
    if (syncing) return;
    const wrapper = hoverController._contentWidget;
    const widget = wrapper?.widget;
    const contents = wrapper?.getDomNode?.()?.querySelector<HTMLElement>(".monaco-hover-content");
    if (!contents || !contents.isConnected || contents.childElementCount === 0) return;

    const model = ed.getModel();
    if (!model || model.isDisposed() || !projectForModel(model)) return;

    let mutated = false;
    for (const child of Array.from(contents.children)) {
      const row = child as HTMLElement;
      if (row.classList.contains("status-bar")) continue;
      if (row.textContent?.trim() === SELECTION_HOVER_SENTINEL && row.style.display !== "none") {
        row.style.display = "none";
        mutated = true;
      }
    }

    let statusBar = contents.querySelector<HTMLElement>(":scope > .hover-row.status-bar");
    if (!statusBar) {
      statusBar = document.createElement("div");
      statusBar.className = "hover-row status-bar";
      statusBar.tabIndex = 0;
      const actionsEl = document.createElement("div");
      actionsEl.className = "actions";
      statusBar.appendChild(actionsEl);
      contents.appendChild(statusBar);
      mutated = true;
    }

    let actions = statusBar.querySelector<HTMLElement>(":scope > .actions");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "actions";
      statusBar.appendChild(actions);
      mutated = true;
    }

    let button = actions.querySelector<HTMLElement>(`[${AGENT_HOVER_BUTTON_ATTR}]`);
    if (!button) {
      button = document.createElement("div");
      button.className = "action-container";
      button.tabIndex = 0;
      button.setAttribute(AGENT_HOVER_BUTTON_ATTR, "true");

      const link = document.createElement("a");
      link.className = "action";
      link.setAttribute("role", "button");

      const icon = document.createElement("span");
      icon.className = "icon codicon codicon-sparkle";

      const label = document.createElement("span");
      label.textContent = "Add to Agent";

      link.append(icon, label);
      button.appendChild(link);

      const activate = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const hoverPos = widget?.getPosition?.()?.position ?? null;
        triggerFromHover(hoverPos);
      };
      button.addEventListener("click", activate);
      button.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });

      actions.appendChild(button);
      mutated = true;
    }

    let copyButton = actions.querySelector<HTMLElement>(`[${COPY_HOVER_BUTTON_ATTR}]`);
    if (!copyButton) {
      copyButton = document.createElement("div");
      copyButton.className = "action-container";
      copyButton.tabIndex = 0;
      copyButton.setAttribute(COPY_HOVER_BUTTON_ATTR, "true");
      copyButton.title = "Copy prompt to clipboard";
      copyButton.setAttribute("aria-label", "Copy prompt to clipboard");

      const link = document.createElement("a");
      link.className = "action";
      link.setAttribute("role", "button");

      const copyIcon = document.createElement("span");
      copyIcon.className = "icon codicon codicon-copy";

      link.appendChild(copyIcon);
      copyButton.appendChild(link);

      const activateCopy = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const hoverPos = widget?.getPosition?.()?.position ?? null;
        copyFromHover(hoverPos, copyButton!, copyIcon);
      };
      copyButton.addEventListener("click", activateCopy);
      copyButton.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activateCopy(event);
      });

      actions.appendChild(copyButton);
      mutated = true;
    }

    if (button.nextElementSibling !== copyButton || actions.lastElementChild !== copyButton) {
      actions.append(button, copyButton);
      mutated = true;
    }

    const hasVisibleContent = Array.from(contents.children).some(
      (child) => child !== statusBar && (child as HTMLElement).style.display !== "none",
    );
    const onlyStatusBar = !hasVisibleContent;
    if (statusBar.classList.contains("ce-status-bar-only") !== onlyStatusBar) {
      statusBar.classList.toggle("ce-status-bar-only", onlyStatusBar);
      mutated = true;
    }

    if (mutated && widget?.handleContentsChanged) {
      syncing = true;
      try {
        widget.handleContentsChanged();
      } finally {
        syncing = false;
      }
    }
  };

  const subscription = onContentsChanged(syncHoverAction);
  ed.onDidDispose(() => {
    window.clearTimeout(copiedTimer);
    subscription.dispose();
  });
}

export function registerAgentHoverAction(projectFor?: (model: editor.ITextModel) => string | undefined) {
  if (projectFor) resolveProject = projectFor;
  if (registered) return;
  registered = true;

  monaco.editor.registerCommand(HOVER_ADD_TO_AGENT_COMMAND, (_accessor, uriString: string, range: IRange) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uriString));
    if (!model || model.isDisposed()) return;
    const project = projectForModel(model);
    if (!project) return;
    const path = editorPathForFile(project, model.uri.fsPath) ?? model.uri.fsPath;
    const matching = matchingMarkers(model, range, true);
    const context = buildErrorAgentContext({
      path,
      language: model.getLanguageId(),
      lines: model.getLinesContent(),
      markers: matching.map(toDiagnosticInput),
      range,
    });
    attachToAgent([context], project);
    for (const ed of monaco.editor.getEditors()) {
      if (ed.getModel() === model) {
        (ed.getContribution("editor.contrib.contentHover") as { hideContentHover?: () => void } | null)?.hideContentHover?.();
      }
    }
  });

  // Allow hovering over any non-empty text selection to surface the Add to Agent button.
  monaco.languages.registerHoverProvider("*", {
    provideHover(model, position) {
      if (!projectForModel(model)) return null;
      const editors = monaco.editor.getEditors().filter((ed) => ed.getModel() === model && ed.getDomNode()?.offsetParent !== null);
      const active = editors.find((ed) => ed.hasTextFocus()) ?? editors[0];
      const selection = active?.getSelection();
      if (!selection || selection.isEmpty() || !selection.containsPosition(position)) return null;
      return {
        range: selection,
        contents: [{ value: SELECTION_HOVER_SENTINEL }],
      };
    },
  });

  for (const ed of monaco.editor.getEditors()) {
    attachHoverButton(ed);
  }
  monaco.editor.onDidCreateEditor(attachHoverButton);
}
