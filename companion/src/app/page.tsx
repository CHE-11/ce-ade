"use client";
import { Hosted } from "../components/Hosted";
import { CompanionShell } from "../components/CompanionShell";

export default function Page() {
  return <div className="companion"><Hosted mobile={CompanionShell}/></div>;
}
