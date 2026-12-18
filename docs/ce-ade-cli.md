# ce-ade command line

Run `ce-ade` from a terminal where the app is on your PATH. You can also run the executable by its full path. Relative paths resolve from the terminal's working directory.

```powershell
ce-ade .
ce-ade --mode agent "C:\Work\My Project"
ce-ade --mode chat "C:\Work\My Project"
ce-ade ".\notes.md"
ce-ade --mode agent ".\notes.md" ".\todo.txt"
```

Folders open in Agent Mode by default. Use `--mode chat` to browse a folder's files in Chat Mode, edit them in place, and open chats alongside the editor. Use **Attach to chat** on an open file to share its saved contents. Multiple folders in Chat Mode open in separate windows. Agent Mode adds the supplied folders and selects the last one.

Use `--mode agent` to open one or more files in Agent Mode. They appear in Recent Files above the projects, with the last file open in the editor. Dropping files on the Projects tree works the same way. Only folders become projects.

By default, files open in Chat Mode with a chat tab beside the editor. The chat includes the open file as context, including unsaved text edits. If ce-ade is already showing Agent Mode, the file opens in a new window so your Agent Mode workspace stays open.

Both `--mode chat` and `--mode=chat` work. Quote paths with spaces and use `--` before a path that begins with a dash, for example `ce-ade --mode chat -- -notes`.
