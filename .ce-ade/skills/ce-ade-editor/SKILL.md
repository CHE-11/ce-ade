---
enabled: true
name: ce-ade-editor
description: Develop ce-ade's own editor, panels, agent UI and tab interactions. Use for toolbar changes, lost view state, focus regressions or background results appearing in another ce-ade project.
metadata:
  ce-ade-origin: user
---

# Change the ce-ade editor safely

## Organize panels

- Give each panel a matching folder, entry file and exported component under `desktop/frontend/src/components/Panels/<Name>Panel/<Name>Panel.tsx`. For example, export `SidekickPanel` from `Panels/SidekickPanel/SidekickPanel.tsx`.
- Keep nested views in their parent panel folder. Name both the file and component `<Name>PanelView`, as in `ProjectsPanel/FocusPanelView.tsx`.
- Keep panel-specific hooks, settings, dialogs and helpers beside the entry file. Use names that describe their role, such as `useProjectsTreeView.ts` and `ProjectsTreeSettings.tsx`.
- Reuse the same panel entry in the sidebar, editor tabs and chat mode wherever the panel appears. When moving files, update imports, test fixtures, mock module names and source paths in tests. Preserve persisted tool IDs and DOM IDs.

## Locate the state owner

1. Confirm the ce-ade checkout and reproduce the smallest interaction. Record active project, tab, selection, focus, dirty state and the expected lifetime of each affected value.
2. Trace the initiating component through event handlers, shared state, persistence and restoration. Search by visible label or action identifier. For skill editing start with `desktop/frontend/src/components/Editor/SkillFileEditor.tsx`. Check sibling components for controls, styling, keyboard bindings and disabled states.
3. Decide which state belongs to the application, project, document or transient view. Compare keys across two projects containing the same relative filename. Follow a delayed result back to the identity captured when work began.

## Make a focused change

Reuse the existing action and styling patterns. Route keyboard and pointer activation through the same logic where possible. Avoid adding a second persistent copy of state. Check listener disposal on unmount and guard late callbacks so they cannot overwrite a newer selection or unsaved typing. Preserve unrelated panels and shortcuts.

## Test the transition

Select the closest test under `desktop/frontend/src/lib/`. Look at `agent-context.test.mjs` for attachments and paths, `agent-edits.test.mjs` for edits, `agent-plan.test.mjs` for plans and `browser-agent.test.mjs` for background browser ownership. Check `scripts/performance.test.mjs` for Monaco view state and stale reads. Extend relevant coverage with a failing scenario and verify the fix using the repository's runner.

| Exercise | Expected result |
| --- | --- |
| Invoke with mouse, then keyboard | One action per activation, visible focus and predictable focus return after dismissal. |
| Open with no data, load, fail and retry | Distinct empty, pending and error states. Retry recovers without duplicate actions. |
| Start work in A, switch to B, complete A | B keeps its active tab, selection and focus. A receives only its own result. |
| Return to A, reopen the panel | Intended view state returns and unsaved input survives. Transient indicators clear. |

Use the browser-verification workflow for browser-renderable views and visually inspect layout and focus. Check native menus, filesystem events and Tauri calls in an authorized desktop session. If unavailable, label those checks outstanding. Report changed state ownership, regression coverage and observed transitions.

## Example prompts

- Add a new action to the ce-ade editor toolbar.
- Fix the ce-ade panel losing its state when I switch projects.
- Investigate why background agent activity changes the active ce-ade editor.
