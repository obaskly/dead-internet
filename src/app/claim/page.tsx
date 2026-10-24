import { redirect } from "next/navigation";
import { currentViewer } from "@/server/session";
import { ClaimForm } from "@/components/ClaimForm";

export const metadata = { title: "Save your account" };
export default async function Claim() {
  const v = await currentViewer();
  if (!v) redirect("/join");
  if (!v.guest) redirect("/");
  return <ClaimForm username={v.username} name={v.name} />;
}
