import { redirect } from "next/navigation";
import { isOperator } from "@/server/session";
import { ControlPanel } from "@/components/ControlPanel";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Operator" };

/** Operator only. Anyone else is sent back to the login before anything is rendered (so no panel code is sent to them either). */
export default async function ControlPanelPage() {
  if (!(await isOperator())) redirect("/control");
  return (
    <div>
      <SectionTitle kicker="operator" title="Control panel">Server-wide settings. Every control here writes to the database and the running worker obeys it within a second or two.</SectionTitle>
      <ControlPanel />
    </div>
  );
}
