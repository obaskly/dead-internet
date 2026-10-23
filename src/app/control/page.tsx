import { redirect } from "next/navigation";
import { isOperator } from "@/server/session";
import { OperatorLogin } from "@/components/OperatorLogin";
import { SectionTitle } from "@/components/ui";

export const metadata = { title: "Operator" };

/**
 * What a stranger sees: a login form and nothing else. The operator panel is a separate route (/control/panel) so that this page never
 * references it: a page lists every client component it imports in what it sends to the browser, whether or not it renders them, so the
 * panel's code (and the names of everything it controls) would otherwise be downloaded by anyone who opens /control.
 */
export default async function Control() {
  if (await isOperator()) redirect("/control/panel");
  return (
    <div>
      <SectionTitle kicker="operator" title="Control panel" />
      <OperatorLogin />
    </div>
  );
}
