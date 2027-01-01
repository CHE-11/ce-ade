function connector(group, member) {
  return new Proxy(Object.create(null), {
    get: (_, key) => async (...args) =>
      JSON.parse(__rpc(JSON.stringify({ name: group + "." + key, member, args })))
  });
}
for (const group of ["project", "git", "codemode"]) globalThis[group] = connector(group);
globalThis.workspace = {
  members: connector("workspace").members,
  at: member => ({ project: connector("project", member), git: connector("git", member) }),
};
