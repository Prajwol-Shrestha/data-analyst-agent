import { cacheLife } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { suggestQuestions } from "@/lib/agent";
import { guestToken } from "@/lib/guest";
import { getDataset } from "@/lib/load";
import type { Dataset } from "@/lib/types";
import { Chat } from "./chat";

export default function Page({ params }: PageProps<"/d/[id]">) {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted">Loading dataset…</p>}>
      {params.then(async ({ id }) => {
        const token = await guestToken();
        const ds = token ? await getDataset(id, token) : null;
        if (!ds) notFound();
        // Not awaited: the page shows right away and the questions stream in.
        return <Chat ds={ds} starters={starters(ds)} />;
      })}
    </Suspense>
  );
}

// First questions for the empty chat, cached per dataset so reloading doesn't ask the model again.
// "remote": the plain in-memory cache doesn't survive between serverless requests. Hosts like
// Vercel provide the remote store; locally it falls back to memory.
async function starters(ds: Dataset) {
  "use cache: remote";
  const questions = await suggestQuestions(ds, []);
  // A failed call gives none; don't keep that for long.
  if (questions.length) cacheLife("days");
  else cacheLife("seconds");
  return questions;
}
