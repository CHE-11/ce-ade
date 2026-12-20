Usage: paseo daemon [options] [command]

Manage the Paseo daemon

Options:
  -o, --format <format>   output format: table, json, yaml (default: "table")
  --json                  output in JSON format (alias for --format json)
  -q, --quiet             minimal output (IDs only)
  --no-headers            omit table headers
  --no-color              disable colored output
  --host <host>           Explicit daemon endpoint: host:port, TCP, socket, SSH, or pairing URL (default: local home). For TLS,
                          use wss://host:port.
  --home <path>           Select a local daemon home (default: ~/.paseo)
  -v, --version           output the version number
  -h, --help              display help for command

Commands:
  start [options]         Start the local daemon from persistent configuration (local operation)
  run [options]           Run a local daemon in the foreground with deployment environment overrides
  status [options]        Observe the selected daemon and its published endpoint
  stop [options]          Stop the selected daemon
  restart [options]       Restart the selected daemon worker, retaining its supervisor launch
  reload [options]        Reload config.json without restarting
  pair [options]          Print the daemon pairing QR code and link
  config                  Read or edit persistent local configuration (local operation)
  set-password [options]  Set, change, or remove the daemon password
  help [command]          display help for command