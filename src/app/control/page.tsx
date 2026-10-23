import { isOperator } from "@/server/session";
import { ControlPanel, OperatorLogin } from "@/components/ControlPanel";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Operator" };
export default async function Control() {
  const ok = await isOperator();
  return (
    <div>
      <SectionTitle kicker="operator" title="Control panel">Server-wide settings. Every control here writes to the database and the running worker obeys it within a second or two.</SectionTitle>
      {ok ? <ControlPanel /> : <OperatorLogin />}
    </div>
  );
}
