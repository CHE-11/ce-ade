function matchesAskQuestionName(value) {
  if (typeof value !== "string") return false;
  const lower = value.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower === "ask_question" ||
    lower === "ce-ade-questions" ||
    lower.endsWith(":ask_question") ||
    lower.endsWith("__ask_question") ||
    lower.endsWith(".ask_question") ||
    lower.endsWith("/ask_question")
  );
}

export function isAskQuestionTool(item) {
  if (matchesAskQuestionName(item.title)) return true;
  if (!item.rawInput || typeof item.rawInput !== "object") return false;
  const input = item.rawInput;
  if (
    matchesAskQuestionName(input.name) ||
    matchesAskQuestionName(input.toolName) ||
    matchesAskQuestionName(input.server)
  ) {
    return true;
  }
  if (
    Array.isArray(input.questions) &&
    input.questions.some((q) => q && typeof q === "object" && typeof q.question === "string")
  ) {
    return true;
  }
  return false;
}
