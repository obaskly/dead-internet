import { isOperator } from "@/server/session";
import { ControlPanel } from "@/components/ControlPanel";
import { OperatorLogin } from "@/components/OperatorLogin";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Operator" };
export default async function Control() {
  const ok = await isOperator();
  return (
    <div>
      <SectionTitle kicker="operator" title="Control panel">{ok ? "Server-wide settings. Every control here writes to the database and the running worker obeys it within a second or two." : null}</SectionTitle>
      {ok ? <ControlPanel /> : <OperatorLogin />}
    </div>
  );
}
