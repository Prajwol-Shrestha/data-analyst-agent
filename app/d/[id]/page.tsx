import { notFound } from "next/navigation";
import { Suspense } from "react";
import { guestToken } from "@/lib/guest";
import { getDataset } from "@/lib/load";
import { Chat } from "./chat";

export default function Page({ params }: PageProps<"/d/[id]">) {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted">Loading dataset…</p>}>
      {params.then(async ({ id }) => {
        const token = await guestToken();
        const ds = token ? await getDataset(id, token) : null;
        if (!ds) notFound();
        return <Chat ds={ds} />;
      })}
    </Suspense>
  );
}
