import { useEffect, useState } from "react";
import { useKeybindings } from "@/lib/commands";
import { shortcutBinding } from "@/lib/shortcuts";
import { useSettings } from "@/lib/stores/settings";

export function useNewChat(enabled: boolean, active: string, create: (replaceKey?: string) => string | undefined) {
  const binding = useSettings(s => shortcutBinding("agent-new-chat", s.keybindings));
  const [pending, setPending] = useState<string>();
  const newChat = () => setPending(create());
  useKeybindings([{
    id: "agent-new-chat", label: "New agent chat", group: "Agent",
    keybinding: binding, global: true, run: newChat,
  }], enabled);

  useEffect(() => {
    if (!enabled || active !== pending) setPending(undefined);
  }, [enabled, active, pending]);

  return {
    newChat,
    replaceChat: (key: string) => setPending(create(key)),
    focusOnReady: enabled && active === pending ? () => setPending(undefined) : undefined,
  };
}
