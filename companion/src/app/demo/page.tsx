import { notFound } from "next/navigation";
import { demo } from "#companion-demo";
import { DemoShell } from "./DemoShell";

export default function DemoPage() {
  // The package import resolves to no-demo outside development.
  const snapshot = demo();
  if (!snapshot) notFound();
  return <DemoShell snapshot={snapshot} />;
}
