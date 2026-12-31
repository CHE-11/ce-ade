# Verify a live workspace on three devices

Use disposable projects and a relay you administer. Keep the Agent awake and on a different network from the laptop. Use cellular data on the phone. Record the app versions, operating systems, relay version and any failed step. Keep tokens, chat contents and source code out of reports.

## Set up on the Agent

Use builds from the same revision on both desktops and the hosted Companion. Check that Node.js 24 is on the Agent's PATH and that a signed-in provider can complete a local test turn under the hosting account.

1. Make a small Git repository with a first commit outside MEGA or other sync folders. Include a UTF-8 text file, a source file with symbols and a simple test task you trust. Note the commit ID and clean status.
2. In Connect, open **Host workspaces on this computer**. Use an HTTPS relay and register the displayed public ID with its operator. Add just that repository. Enable agent editing, file editing, the named task and stage/commit access. Start hosting.
3. Select the **Project** entry so its future worktrees are visible. Grant **Control agents**, **Approve actions**, **Read files and diffs**, **Edit worktrees**, **Run named tasks** and **Stage and commit**. Leave **Edit original folder**, merge, publishing and shell access off.
4. Create one invitation. On a laptop with no checkout, choose **Connect to computer** on the welcome screen or **Projects → Add computer**. Paste the token within five minutes. Confirm the host ID and connection before creating another invitation. A new token replaces any unused one.
5. Try the used laptop invitation on the phone and check that it fails. Generate a second invitation with the same grants. Scan the QR code or open **Open host workspaces** in Companion on the same relay and paste the second token. Confirm the same host ID and two devices on the Agent.
6. Close the Agent desktop. Leave managed hosting running.

## Continue a turn

- [ ] On the laptop start a chat from Main. Confirm it gets a new worktree. Ask for a small edit requiring approval and a follow-up question. Close the laptop while the turn is active.
- [ ] On the phone, use **Needs attention and recent results** to find that conversation. If alerts are enabled, also check the notification link. Decide once, answer the question and send a follow-up.
- [ ] Reopen the laptop. Confirm the same chat, prompts, decisions, answer, changes and worktree are present exactly once. With a second request, respond simultaneously from both devices. Only one response should take effect.
- [ ] Draft a change on the laptop and save a different edit from the phone. Check that the laptop preserves its draft, shows the original and the new host text and requires review before saving. Repeat with a phone network drop during a save. Check the operation outcome before retrying.
- [ ] On a clean file in the managed worktree, open **Delete** on the laptop. Before confirming, save a change on the phone. Once the laptop receives the update, verify the old confirmation is disabled. Cancel it and check the phone's edit is intact.

## Verify execution and access

- [ ] Run the named test task. Disconnect during startup, reconnect on the other device and check the run ID and output. Confirm only one process ran. Repeat across a controlled relay restart. Existing pairings should reconnect.
- [ ] Stage and commit on the managed branch. Confirm the Agent's Main checkout still has its original commit and contents. Confirm the Controller never added a checkout, opened a local terminal or ran a host task locally.
- [ ] For terminal testing, use a disposable OS account. Explicitly grant shell access on the Agent and pair both devices with new invitations. Start a long-running process. Close both desktops, take control on the phone and confirm the previous controller cannot send input until it takes control again.
- [ ] Revoke the phone on the Agent with the phone connected. Confirm subsequent reads, actions, alerts and live updates stop. Confirm the laptop still works. Stop hosting, reconnect and check that the host is unavailable.

Stop the trial if an operation runs twice, a revoked device still has live access, or anything runs in the Controller checkout. For a missing or interrupted receipt, use **Check again** and inspect the host file, run or commit before repeating the action.

A worktree shares Git resources. A shell, task or language server can run code as the host user. Keep production credentials and synced workspaces out of these checks. Drafts and their original text stay in plain text on the editing device until saved or discarded. Closing a desktop window leaves managed hosting active. Stopping the host or losing its process can interrupt work.
