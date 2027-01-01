// Executed only in the isolated smoke test's Edge inspector. Exercise the
// inspector's connection to the fixture, independent of the host CDP client.
(async () => {
  const SDK = await import("./core/sdk/sdk.js");
  const manager = SDK.TargetManager.TargetManager.instance();
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 50 && !manager.primaryPageTarget(); i++) await sleep(50);
  const target = manager.primaryPageTarget();
  const network = target.model(SDK.NetworkManager.NetworkManager);
  const debuggerModel = target.model(SDK.DebuggerModel.DebuggerModel);
  const finished = SDK.NetworkManager.Events.RequestFinished;
  let recorded = false;
  function record(event) {
    if (event.data.url().endsWith("/fixture-request")) recorded = true;
  }
  network.addEventListener(finished, record);
  try {
    const expression = `fetch('/fixture-request').then(() => window.fixtureId)
      //# sourceURL=ce-ade-fixture.js`;
    const reply = await target.runtimeAgent().invoke_evaluate({
      expression, returnByValue: true, awaitPromise: true,
    });
    for (let i = 0; i < 40 && !recorded; i++) await sleep(50);
    const scripts = debuggerModel.scriptsForSourceURL("ce-ade-fixture.js");
    const source = scripts.length
      ? await target.debuggerAgent().invoke_getScriptSource({ scriptId: scripts[0].scriptId })
      : null;
    return [reply.result?.value, recorded, !!source?.scriptSource?.includes("fixture-request")];
  } finally {
    network.removeEventListener(finished, record);
  }
})()
