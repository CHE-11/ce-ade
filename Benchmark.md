# ce-ade vs Paseo

Measured 2026-12-25 on one Windows laptop. Both runtimes started the same Claude Code and Codex programs with the same model, effort, prompts and permissions. Lower is better unless a table says otherwise.

## Result

**ce-ade is far lighter and starts much faster. For the length of a reply, the two are close, because the model takes most of the time.**

| | ce-ade | Paseo | Better |
| --- | --- | --- | --- |
| Daemon start, warm | 0.05 s | 7.8 s | ce-ade |
| Daemon memory, idle | 2 MB | 400 MB | ce-ade |
| Memory with 6 Claude chats, CLIs included | 0.9 GB | 1.2 to 1.7 GB | ce-ade |
| Memory with 6 Codex chats, CLIs included | 0.45 GB | 0.89 GB | ce-ade |
| Runtime CPU for a live four-message chat, Claude / Codex | 0.09 s / 0.15 s | 0.64 s / 0.85 s | ce-ade |
| Delay before streamed text appears, median | about 1 ms | 35 to 46 ms | ce-ade |
| New chat, no model time, Claude / Codex | 0.61 s / 0.82 s | 0.77 s / 1.01 s | ce-ade |
| Follow-up, no model time, Claude | 63 ms | 37 ms | **Paseo** |
| Follow-up, no model time, Codex | 241 ms | 237 ms | Tie |
| Live four-message chat, Claude | 15.1 s | 14.6 s | Tie |
| Live four-message chat, Codex | 43.7 s | 45.6 s | Tie |
| Live Codex follow-up | 4.8 s | 3.8 s | **Paseo** |
| Live turns completed correctly | 48 of 48 | 48 of 48 | Tie |

"Tie" means that the ranges overlap and neither side won consistently.

## What was compared

| | |
| --- | --- |
| ce-ade | 1.0.106, the installed release build. This is not the uncommitted code in this checkout. |
| Paseo | 0.22.4, the daemon bundled with the installed Paseo Desktop |
| Claude | Claude Code 2.1.357, `claude-haiku-5-5`, low effort |
| Codex | Codex CLI 0.179.0, `gpt-6-luna`, low effort |
| Access | Full access in both. No extra MCP servers. |
| Computer | Ryzen 9 7940HS (8 cores, 16 threads), 94 GB RAM, Windows 11 Pro build 26300, on AC power |

The providers' own session logs confirm the model and effort for the live runs in both runtimes.

There were three kinds of run:

- **Start:** 5 starts per runtime, each with an empty profile.
- **Replay:** the real CLIs talked to a local mock API that sends fixed replies. This removes model and network time, so it shows what the runtime costs. Two rounds with the order changed. "Bare CLI" is the same CLI with no runtime.
- **Live:** real models, 6 new chats per runtime and provider, 4 messages each. The two runtimes took turns and swapped order every time.

Values are medians, with the lowest and highest in brackets.

## Start and idle

| | ce-ade | Paseo |
| --- | --- | --- |
| Ready for a client, warm (n=4) | 49 ms [36 to 87] | 7,803 ms [7,624 to 11,909] |
| First start in this run | 1,035 ms | 7,103 ms |
| CPU time used to start | 0.05 s | 3.7 s |
| Private memory | 2 MB | 400 MB |
| Working set | 11 MB | 382 MB |
| Processes / threads / handles | 1 / 8 / 173 | 3 / 51 / 727 |
| Idle CPU over 10 s | 0% | 0% |
| Time to shut down | 0.3 s | 1.9 s |

- Paseo refuses clients until its built-in plugins have loaded. This cost comes once per daemon start, not once per chat.
- The first launch of Paseo's bundled daemon, during setup, took 21 s. It was seen once and is not in the table.

## Memory

Private memory in MB, for the daemon and everything it started. The two numbers are the two rounds.

| Claude | ce-ade | Paseo |
| --- | --- | --- |
| Idle | 2 / 2 | 400 / 398 |
| 1 chat | 158 / 157 | 574 / 576 |
| 4 chats | 605 / 634 | 1,383 / 935 |
| 6 chats | 906 / 888 | 1,674 / 1,234 |
| Runtime only, 6 chats | 5 / 5 | 789 / 336 |

| Codex | ce-ade | Paseo |
| --- | --- | --- |
| Idle | 2 / 2 | 403 / 399 |
| 1 chat | 166 / 164 | 580 / 578 |
| 4 chats | 350 / 349 | 762 / 789 |
| 6 chats | 466 / 431 | 882 / 907 |
| Runtime only, 6 chats | 4 / 4 | 416 / 440 |

- **Each extra chat costs about the same in both**, because that memory belongs to the CLI. Live, it was 182 MB (ce-ade) and 176 MB (Paseo) per Claude chat, and 93 MB and 117 MB per Codex chat.
- ce-ade's advantage is therefore mostly a fixed 400 MB. It matters less as more chats open.
- After five replies of 3,000 chunks, Paseo's own memory rose from 415 MB to about 800 MB with Claude. It fell back in one round and stayed high in the other. ce-ade's stayed at 4 MB.
- **In the app, a ce-ade chat uses more than shown here.** ce-ade also starts its own tool servers for each chat. In one running chat they added about 32 MB of private memory.

## Overhead without a model

Time in ms. Follow-ups n=30, new chats and long replies n=10, cancel n=10.

| Claude | ce-ade | Paseo | Bare CLI |
| --- | --- | --- | --- |
| Follow-up, whole turn | 63 [34 to 118] | **37** [32 to 72] | 22 [18 to 64] |
| New chat, whole turn | **607** [532 to 779] | 771 [706 to 1,072] | 719 [560 to 1,051] |
| Reply of 3,000 chunks, sent at once | **154** [135 to 174] | 196 [150 to 303] | 126 [109 to 283] |
| Cancel a running reply | 9 [7 to 22] | **3** [3 to 10] | 5 [3 to 21] |

| Codex | ce-ade | Paseo | Bare CLI |
| --- | --- | --- | --- |
| Follow-up, whole turn | 241 [181 to 290] | 237 [196 to 310] | 187 [176 to 219] |
| New chat, whole turn | **822** [717 to 924] | 1,014 [870 to 1,314] | 641 [573 to 771] |
| Reply of 3,000 chunks, sent at once | 440 [379 to 588] | 430 [353 to 568] | 326 [305 to 377] |
| Cancel a running reply | 63 [53 to 84] | 67 [44 to 79] | 41 [40 to 56] |

ce-ade's follow-up time moved between rounds: 49 and 72 ms with Claude, 192 and 275 ms with Codex. Paseo's was 36 and 37 ms, and 261 and 230 ms. Treat small differences there as noise. The Claude follow-up gap appeared in both rounds.

### Streaming

Time from the API sending a chunk to the client receiving it, with one chunk every 10 ms.

| | ce-ade | Paseo | Bare CLI |
| --- | --- | --- | --- |
| Claude, median / 95th percentile | 0.8 / 3.1 ms | 35 / 65 ms | 0.7 / 4.0 ms |
| Codex, median / 95th percentile | 1.0 / 1.5 ms | 46 / 65 ms | 0.7 / 1.1 ms |
| Six chats at once, 95th percentile, Claude / Codex | 0.9 / 1.0 ms | 65 / 65 ms | 0.8 / 0.8 ms |
| Updates for 200 chunks | 200 | about 50 | 200 |

Paseo collects text and sends it in groups. That is a design choice: text arrives slightly later, but a client has fewer updates to draw. No text was lost by either runtime.

One Paseo Codex reply stalled for 1.5 s. It happened in one of six paced replies.

### CPU

CPU time in ms per turn. The two numbers are the two rounds.

| | ce-ade | Paseo |
| --- | --- | --- |
| Claude follow-up, runtime only | 4 / 16 | 53 / 56 |
| Claude follow-up, with the CLI | 38 / 50 | 85 / 88 |
| Claude 3,000 chunks, runtime only | 109 / 156 | 278 / 266 |
| Codex follow-up, runtime only (round 2) | 9 | 71 |
| Codex 3,000 chunks, runtime only (round 2) | 178 | 356 |

Round 1 counted some of Codex's helper programs as the runtime, so its Codex values are left out.

## Live models

Time in seconds, n=6. "ce-ade faster" counts the six pairs that ran one after the other.

| Claude | ce-ade | Paseo | ce-ade faster |
| --- | --- | --- | --- |
| New chat, first text | **1.74** [1.59 to 2.11] | 2.01 [1.75 to 4.05] | 6 of 6 |
| New chat, whole reply | **1.91** [1.76 to 2.32] | 2.14 [1.90 to 4.29] | 6 of 6 |
| Short follow-up | 1.20 [1.02 to 1.96] | 1.22 [0.99 to 1.25] | 3 of 6 |
| 400-word answer | 5.35 [5.15 to 6.52] | 5.51 [4.86 to 5.92] | 4 of 6 |
| Fix a bug and run the tests | 6.39 [5.62 to 8.08] | 5.99 [5.26 to 7.85] | 1 of 6 |
| All four | 15.1 [13.6 to 17.3] | 14.6 [14.2 to 18.8] | |

| Codex | ce-ade | Paseo | ce-ade faster |
| --- | --- | --- | --- |
| New chat, first text | 5.75 [4.73 to 6.65] | 5.63 [4.80 to 7.71] | 4 of 6 |
| New chat, whole reply | 6.90 [5.68 to 7.52] | 6.59 [5.52 to 8.72] | 3 of 6 |
| Short follow-up | 4.79 [3.48 to 6.09] | **3.83** [3.06 to 5.03] | 0 of 6 |
| 400-word answer | 12.3 [11.7 to 13.4] | 12.2 [11.6 to 12.5] | 2 of 6 |
| Fix a bug and run the tests | 20.2 [18.5 to 22.8] | 23.1 [19.6 to 23.9] | 5 of 6 |
| All four | 43.7 [41.9 to 48.8] | 45.6 [40.4 to 48.7] | |

| | ce-ade | Paseo |
| --- | --- | --- |
| Output speed, Claude (tokens per second, higher is better) | 199 | 190 |
| Output speed, Codex (tokens per second, higher is better) | 56 | 56 |
| Claude cost, sum of the four median messages | $0.0164 | $0.0167 |
| Coding fixes that passed the tests | 12 of 12 | 12 of 12 |
| Runtime CPU per chat, Claude | 86 ms | 641 ms |
| Runtime CPU per chat, Codex | 148 ms | 852 ms |

- With six samples, trust the results that point the same way every time. The coding task varies with how many steps the model takes: Claude used 3 to 6 tools with ce-ade and 3 to 5 with Paseo.
- Both runtimes sent prompts of the same size. The context they add does not differ in a way that affects cost.

## Disk

| | |
| --- | --- |
| ce-ade | 113 MB: the 56 MB program and the copy that its daemon runs from |
| Paseo Desktop | 566 MB |
| Paseo npm package that ce-ade can install | 610 MB in 18,665 files |

## Worth fixing in ce-ade

1. **Claude follow-ups take about 25 ms longer than Paseo's.** About 18 ms of that passes before the prompt reaches the API. One possible cause is that ce-ade saves the whole chat to disk before it sends each prompt (`Turn::begin` in `src-tauri/src/agents/chats.rs`). This was not profiled, and the delay did not grow over 15 short turns. Profile it before changing anything.
2. **Live Codex follow-ups were about 0.9 s slower in all six pairs.** The replay shows no such gap, so ce-ade's own processing does not explain it. A difference in the request is possible. Compare the two requests before changing anything.

## Limits

- **The windows were not compared.** Only one ce-ade window can run at a time, and yours was in use. These numbers cover the daemon and the CLIs, not Electron against WebView2.
- One computer, small models at low effort, and short chats. Larger models make the runtime's share of the time even smaller.
- Paseo ran with voice, dictation, its relay and its agent tools off. A new profile would otherwise download speech models during the test. A normal Paseo setup uses at least this much.
- ce-ade decides approvals inside its daemon. Paseo asked the client, which approved at once. Claude's coding task had two of these.
- Private memory is the fair measure. Working set counts shared pages several times. Console host processes are left out, and CPU time of helpers that had already ended is not counted.
- Claude and Codex live runs went on at the same time. The two runtimes never worked at the same time for one provider.

## Run it again

```powershell
node scripts/agent-runtime-benchmark.mjs start --reps 5
node scripts/agent-runtime-benchmark.mjs replay --provider claude
node scripts/agent-runtime-benchmark.mjs replay --provider codex --codex <path to codex.exe>
node scripts/agent-runtime-benchmark.mjs live --provider claude --reps 6
node scripts/agent-runtime-benchmark.mjs live --provider codex --reps 6
```

`live` uses account quota. The others do not. Use `--model` and `--effort` to test other settings, and close heavy programs first. Each run uses its own profiles and repos, and prints the path of its raw results.
