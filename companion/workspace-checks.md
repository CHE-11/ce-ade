# Check remote access with real devices

The automated tests use one computer. This list covers what they cannot: separate networks, a phone, sleep and real providers. Use a disposable project and a relay that you administer. Write down the versions, operating systems and any step that fails. Keep links, chat contents and source code out of reports.

You need a **Host** (a computer with a signed-in provider) and two **Pilots**: a laptop with ce-ade on another network and a phone with Companion on mobile data.

## Set up

1. Deploy the relay and static Companion site on separate origins and install the same version of ce-ade on both computers.
2. On the Host, make a small Git repository with one commit outside of synced folders. Add a text file, a source file and a harmless task. Note the commit.
3. In **Connect** on the Host, enter the relay and trusted Companion addresses, turn on **Host · Allow remote access**, register it and share only that repository. The status is **Ready**.
4. Choose **Pair a device** with **Chats and edits**. Type the nine digits on the laptop. Both screens show the same eight characters. Choose **Allow**.
5. Try the same digits on the phone. They must not work. Make a new code with **Chats and edits**, scan it with the phone and confirm.
6. **Paired Pilots** on the Host lists both devices. Close ce-ade on the Host.

## Continue a turn

- [ ] On the laptop, start a chat in the original folder. It gets a new worktree. Ask for a small edit and a question back. Close the laptop while the agent works.
- [ ] On the phone, find the chat in **Needs Attention**, also through a notification with the app closed. Approve once, answer the question and send another message.
- [ ] Open the laptop again. The chat has every message, decision and change once. Answer the next request on both devices at the same time. Only one answer counts.
- [ ] Change a file on the laptop without saving. Save another change to it on the phone. The laptop keeps its text, shows both versions and asks before it saves.
- [ ] Turn off the phone's network during a save. The app reports the outcome or offers **Check again**. The file was changed at most once.

## Check the limits

- [ ] Stage and commit in the worktree from the laptop. The Host's original folder keeps its commit and its files.
- [ ] With **Chats and edits**, neither device can run tasks, open a terminal, edit the original folder, merge or publish.
- [ ] Set the laptop to **Chats** on the Host. Files become read-only on the laptop at once.
- [ ] Set the laptop to **Full control**. Run the task, drop the connection and reconnect. The task ran once and shows its output.
- [ ] With **Full control** on both devices, start a long command in a terminal on the laptop. Take control on the phone. The laptop cannot type until it takes control back.
- [ ] Restart the relay. Both devices return without a new pairing.
- [ ] Choose **Remove access** for the phone while it is connected. It loses the connection and gets no more alerts. The laptop still works.
- [ ] Turn off remote access. The laptop shows the Host as offline. Turn it on again. The laptop reconnects.
- [ ] Check **Start when I log in** and restart the Host. After the login, the laptop connects without anyone opening ce-ade.

Stop if a change happens twice, a removed device still gets data, or anything runs in a folder of the laptop.

A worktree is not a sandbox. Tasks, terminals and language servers run as your user on the Host and can reach other files. Keep production credentials away from these checks.
