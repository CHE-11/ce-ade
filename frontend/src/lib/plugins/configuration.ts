import type { ManagedPlugin, PluginConfig } from "../../../../types/git";
import type { SlashCommand } from "../agent-slash";

export function pluginCompatibility(agent: string, ready: boolean, builtins: string[], custom: string[], hasSkills: boolean) {
  if (agent === "aichat") return hasSkills ? "AI Chat · skill prompts only" : "AI Chat · no installed skills";
  if (!ready) return "Agent runtime unavailable";
  const kind = custom.includes(agent) ? "Configured custom agent" : builtins.includes(agent) ? "Built-in agent" : null;
  if (!kind) return "Agent not detected";
  return kind + (hasSkills ? " · skill prompts available" : " · no installed skills") + ". MCP and native hooks unverified.";
}

export function pluginEnabled(config: PluginConfig, project: string, agent: string) {
  const {overrides} = config;
  return overrides["both:"+agent+":"+project] ?? overrides["project:"+project] ?? overrides["agent:"+agent] ?? config.enabled;
}

/** The last folder names the skill. A skill at the repository root uses the repository name. */
export function pluginSkillLabel(id: string, path: string) {
  return path.split("/").pop() || id.split("/")[1];
}

/** Search a plugin by its ID or its skills. A match on the ID keeps every skill. `bySkill` means only the skills matched. */
export function matchPlugin({ current }: ManagedPlugin, term: string) {
  const { info, selected } = current;
  if (!term || info.id.toLowerCase().includes(term)) return { skills: selected, bySkill: false };
  const skills = selected.filter(path => path.toLowerCase().includes(term));
  return skills.length ? { skills, bySkill: true } : null;
}

export function pluginCommands(items: ManagedPlugin[], project: string | null, agent: string): SlashCommand[] {
  return items.filter(item=>pluginEnabled(item.config,project??"",agent)).flatMap(({current})=>
    current.selected.map(path=>{
      const label=pluginSkillLabel(current.info.id,path);
      const id=current.info.id+":"+label;
      return {kind:"skill" as const,id,skillId:"plugin:"+id,label,hint:current.info.id};
    })
  );
}
