/** The subset of the Language Server Protocol (3.17) the editor speaks. Positions are 0-based UTF-16. */

export interface LspPosition {
  line: number;
  character: number;
}

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface LspLocation {
  uri: string;
  range: LspRange;
}

export interface LspLocationLink {
  originSelectionRange?: LspRange;
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange: LspRange;
}

export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

export interface LspInsertReplaceEdit {
  newText: string;
  insert: LspRange;
  replace: LspRange;
}

export interface LspCommand {
  title: string;
  command: string;
  arguments?: unknown[];
}

export interface LspMarkupContent {
  kind: "markdown" | "plaintext";
  value: string;
}

export type LspMarkedString = string | { language: string; value: string };

export interface LspDiagnosticRelatedInformation {
  location: LspLocation;
  message: string;
}

export interface LspDiagnostic {
  range: LspRange;
  /** 1 error, 2 warning, 3 information, 4 hint. */
  severity?: number;
  code?: string | number;
  codeDescription?: { href: string };
  source?: string;
  message: string;
  /** 1 unnecessary, 2 deprecated. */
  tags?: number[];
  relatedInformation?: LspDiagnosticRelatedInformation[];
}

export interface LspPublishDiagnosticsParams {
  uri: string;
  version?: number;
  diagnostics: LspDiagnostic[];
}

export interface LspCompletionItem {
  label: string;
  labelDetails?: { detail?: string; description?: string };
  kind?: number;
  tags?: number[];
  detail?: string;
  documentation?: string | LspMarkupContent;
  deprecated?: boolean;
  preselect?: boolean;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  /** 1 plain text, 2 snippet. */
  insertTextFormat?: number;
  textEdit?: LspTextEdit | LspInsertReplaceEdit;
  textEditText?: string;
  additionalTextEdits?: LspTextEdit[];
  commitCharacters?: string[];
  command?: LspCommand;
  data?: unknown;
}

export interface LspCompletionList {
  isIncomplete: boolean;
  itemDefaults?: {
    commitCharacters?: string[];
    editRange?: LspRange | { insert: LspRange; replace: LspRange };
    insertTextFormat?: number;
    data?: unknown;
  };
  items: LspCompletionItem[];
}

export interface LspHover {
  contents: LspMarkupContent | LspMarkedString | LspMarkedString[];
  range?: LspRange;
}

export interface LspParameterInformation {
  label: string | [number, number];
  documentation?: string | LspMarkupContent;
}

export interface LspSignatureInformation {
  label: string;
  documentation?: string | LspMarkupContent;
  parameters?: LspParameterInformation[];
  activeParameter?: number;
}

export interface LspSignatureHelp {
  signatures: LspSignatureInformation[];
  activeSignature?: number;
  activeParameter?: number;
}

export interface LspDocumentHighlight {
  range: LspRange;
  /** 1 text, 2 read, 3 write. */
  kind?: number;
}

export interface LspDocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  tags?: number[];
  range: LspRange;
  selectionRange: LspRange;
  children?: LspDocumentSymbol[];
}

export interface LspSymbolInformation {
  name: string;
  kind: number;
  tags?: number[];
  containerName?: string;
  location: LspLocation;
}

export interface LspTextDocumentEdit {
  textDocument: { uri: string; version?: number | null };
  edits: LspTextEdit[];
}

export interface LspResourceOperation {
  kind: "create" | "rename" | "delete";
}

export interface LspWorkspaceEdit {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: (LspTextDocumentEdit | LspResourceOperation)[];
}

export interface LspCodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: LspWorkspaceEdit;
  command?: LspCommand;
  data?: unknown;
}

export interface LspInlayHintLabelPart {
  value: string;
  tooltip?: string | LspMarkupContent;
  location?: LspLocation;
  command?: LspCommand;
}

export interface LspInlayHint {
  position: LspPosition;
  label: string | LspInlayHintLabelPart[];
  /** 1 type, 2 parameter. */
  kind?: number;
  tooltip?: string | LspMarkupContent;
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

export interface LspSemanticTokensLegend {
  tokenTypes: string[];
  tokenModifiers: string[];
}

export interface LspSemanticTokens {
  resultId?: string;
  data: number[];
}

export type LspTextDocumentSync =
  | number
  | {
      openClose?: boolean;
      /** 0 none, 1 full, 2 incremental. */
      change?: number;
      save?: boolean | { includeText?: boolean };
    };

type Option<T = object> = boolean | T;

export interface LspServerCapabilities {
  textDocumentSync?: LspTextDocumentSync;
  completionProvider?: { triggerCharacters?: string[]; resolveProvider?: boolean };
  hoverProvider?: Option;
  signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
  definitionProvider?: Option;
  typeDefinitionProvider?: Option;
  implementationProvider?: Option;
  referencesProvider?: Option;
  documentHighlightProvider?: Option;
  documentSymbolProvider?: Option;
  codeActionProvider?: Option<{ codeActionKinds?: string[]; resolveProvider?: boolean }>;
  documentFormattingProvider?: Option;
  documentRangeFormattingProvider?: Option;
  renameProvider?: Option<{ prepareProvider?: boolean }>;
  inlayHintProvider?: Option;
  semanticTokensProvider?: { legend: LspSemanticTokensLegend; full?: Option; range?: Option };
  executeCommandProvider?: { commands: string[] };
}

export interface LspInitializeResult {
  capabilities: LspServerCapabilities;
  serverInfo?: { name: string; version?: string };
}

export interface LspResponseError {
  code: number;
  message: string;
  data?: unknown;
}

export interface LspMessage {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: LspResponseError;
}
