import { ensureGuestToken } from "@/lib/guest";
import { BadFile, deleteDataset, loadDataset, type Upload } from "@/lib/load";
import { fileKind, parseUploads } from "@/lib/files";
import { saveOriginal } from "@/lib/storage";
import { MAX_FILES } from "@/lib/types";

// Vercel rejects request bodies over 4.5 MB before they reach us; fail first with a clear message.
const MAX_MB = 4;

const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(request: Request) {
  const files = ((await request.formData().catch(() => null))?.getAll("file") ?? []).filter((f) => f instanceof File);
  if (!files.length) return fail(400, "No file uploaded.");
  if (files.length > MAX_FILES) return fail(400, `Up to ${MAX_FILES} files at a time.`);

  const size = files.reduce((n, f) => n + f.size, 0);
  if (size > MAX_MB * 1024 * 1024) {
    const what = files.length > 1 ? "These files are" : `${files[0].name} is`;
    return fail(413, `${what} ${(size / 1024 / 1024).toFixed(1)} MB. The limit is ${MAX_MB} MB${files.length > 1 ? " in total" : ""}.`);
  }

  let uploads: Upload[];
  try {
    uploads = await parseUploads(await Promise.all(files.map(async (f) => ({ fileName: f.name, data: Buffer.from(await f.arrayBuffer()) }))));
  } catch (e) {
    // Parser errors only say what's wrong with the file, so they're fine to show.
    return fail(400, e instanceof Error ? e.message : "Couldn't read the file.");
  }

  const token = await ensureGuestToken();
  try {
    const ds = await loadDataset(uploads, token);
    // Wait for every save, so cleanup never runs while one is still on its way.
    const saved = await Promise.allSettled(files.map((f, i) => saveOriginal(ds.id, ds.tables[i].name, fileKind(f.name)!, f)));
    const failed = saved.find((r) => r.status === "rejected");
    if (failed) {
      // Keep the tables and the files together: no files, no dataset.
      console.error("saving the original files failed", failed.reason);
      await deleteDataset(ds.id).catch((err) => console.error("cleanup failed", ds.id, err));
      return fail(500, "Couldn't save the dataset. Try again in a moment.");
    }
    return Response.json(ds);
  } catch (e) {
    // Only problems with the files are shown; anything else (Postgres, network) is logged.
    if (e instanceof BadFile) return fail(400, e.message);
    console.error("upload failed", e);
    return fail(500, "Couldn't save the dataset. Try again in a moment.");
  }
}
