import { type ReactNode, useEffect, useRef, useState } from "react";
import { ScanQrCode, X } from "lucide-react";
import { readConnectFrame } from "../lib/invitation";
import { invitation, type Invitation } from "../lib/relay";

type Detector = new (options: { formats: string[] }) => {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>;
};

export function PairScanner({ accept, children }: { accept: (invitation: Invitation) => void; children: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null);
  const [open, show] = useState(false);
  const [error, report] = useState("");
  useEffect(() => {
    const preview = video.current;
    if (!open || !preview) return;
    let closed = false, timer = 0;
    let stream: MediaStream | undefined;
    function stop() {
      closed = true;
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (preview) preview.srcObject = null;
    }
    function cancel() {
      stop();
      show(false);
    }
    function hide() {
      if (document.hidden) cancel();
    }
    async function start(player: HTMLVideoElement) {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } }, audio: false,
      });
      if (closed) return stop();
      player.srcObject = stream;
      await player.play();
      const Native = (window as Window & { BarcodeDetector?: Detector }).BarcodeDetector;
      let detector;
      try {
        if (Native) detector = new Native({ formats: ["qr_code"] });
      } catch { /* Use the Connect reader. */ }
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 400;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      while (!closed) {
        let raw = "";
        if (detector) {
          try { raw = (await detector.detect(player))[0]?.rawValue ?? ""; }
          catch { detector = undefined; }
        }
        if (closed) return;
        if (!raw && ctx && player.readyState >= 2) {
          const size = Math.min(player.videoWidth, player.videoHeight);
          ctx.drawImage(player, (player.videoWidth-size)/2, (player.videoHeight-size)/2, size, size, 0, 0, 400, 400);
          for (const inset of [0, 40, 80, 120]) {
            raw = readConnectFrame(ctx.getImageData(inset, inset, 400-inset*2, 400-inset*2));
            if (raw) break;
          }
        }
        if (raw) {
          const found = invitation(raw, location.origin);
          if (found) {
            cancel();
            accept(found);
            return;
          }
          report("Scan the code from Connect on a computer that uses this relay.");
        }
        await new Promise<void>(resolve => { timer = window.setTimeout(resolve, 180); });
      }
    }
    document.addEventListener("visibilitychange", hide);
    void start(preview).catch(() => {
      if (!closed) {
        cancel();
        report("Camera unavailable. Allow camera access over HTTPS or enter the nine-digit code.");
      }
    });
    return () => {
      document.removeEventListener("visibilitychange", hide);
      stop();
    };
  }, [open, accept]);
  const action = open ? "Cancel scan" : "Scan QR code";
  return <>
    <div className="items-end">
      {children}
      <button type="button" className="scan" aria-label={action} title={action}
        onClick={() => { report(""); show(!open); }}>
        {open ? <X size={18} /> : <ScanQrCode size={18} />}
      </button>
    </div>
    {open && <>
      <video ref={video} muted playsInline aria-label="Pairing camera" />
      <p>Center the upright QR code with its white border in the frame.</p>
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}
