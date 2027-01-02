# Pilot and Host

A **Pilot** is the device you work from. A **Host** is the computer that shares projects and runs coding agents, tasks and terminals. These are roles in a pairing, not permanent device types. A laptop can be a Pilot for one project and a Host for another.

```mermaid
flowchart LR
  Desktop["Pilot: ce-ade desktop"] <--> Relay["Relay"]
  Phone["Pilot: Companion"] <--> Relay
  Relay <--> Host["Host: ce-ade daemon"]
  Host --> Projects["Shared projects and worktrees"]
  Host --> Agents["Coding agents"]
```

The Host checks each request against the Pilot’s access level. The relay forwards encrypted messages. The Pilot does not need a local checkout or a provider login.

- [Pair devices and choose access levels](desktop/frontend/src/components/Docs/docs/daemon.mdx)
- [Remote access architecture](ARCHITECTURE.md#10-remote-access-connect-relay-companion)
- [Pilot connection](desktop/src-tauri/src/connect/pilot.rs) · [Host permissions and requests](desktop/src-tauri/src/connect/host.rs)
