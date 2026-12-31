import { setTimeout as delay } from "node:timers/promises";

// Tauri restarts the native process while retaining the frontend listener.
// An occupied port alone never establishes that the server belongs to us.
export async function pairRuntime({ connected, create, wait = delay, attempts = 300, onWait }) {
  if (await connected()) return;
  const server = await create();
  try {
    await server.listen();
    return server;
  } catch (error) {
    await server.close();
    if (error.code !== "EADDRINUSE" && !/Port 1421 is already in use/i.test(error.message)) throw error;
    onWait?.();
    // A Windows rebuild under test load can take more than four minutes.
    // Include feedback request time in the bound as well as the retry delay.
    const deadline = performance.now() + 300_000;
    for (let i = 0; i < attempts && performance.now() < deadline; i++) {
      if (await connected()) return;
      if (i + 1 < attempts) await wait(1000);
    }
    throw Error("Port 1421 is occupied and the native debug app did not respond. Check Run Dev Hidden and Run Dev for build errors.");
  }
}
