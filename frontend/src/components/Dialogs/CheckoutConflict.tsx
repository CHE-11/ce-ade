import { useCheckoutConflict } from "../../lib/stores/projects";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

export function CheckoutConflict() {
  const conflict = useCheckoutConflict(state => state.conflict);
  if (!conflict) return null;
  const { original, path, choose } = conflict;
  return (
    <Dialog id="checkout-conflict" title="Two folders share a project ID" open onClose={() => choose("cancel")}>
      <p id="checkout-conflict-original" className="wrap-break-word">Current folder · {original}</p>
      <p id="checkout-conflict-new" className="mt-2 wrap-break-word">New folder · {path}</p>
      <p id="checkout-conflict-copy" className="mt-3 text-sm text-zinc-400">
        Switching moves project history to the new folder. Creating a copy writes a new ID there and starts a separate history.
      </p>
      <div id="checkout-conflict-actions" className="mt-4 flex flex-wrap justify-end gap-2">
        <Button id="checkout-cancel" variant="ghost" onClick={() => choose("cancel")}>Cancel</Button>
        <Button id="checkout-copy" onClick={() => choose("copy")}>Create independent copy</Button>
        <Button id="checkout-switch" onClick={() => choose("switch")}>Switch folder</Button>
        <Button id="checkout-original" variant="primary" autoFocus onClick={() => choose("original")}>Use original</Button>
      </div>
    </Dialog>
  );
}
