import { lstat, readdir, statfs } from "node:fs/promises";
import { join } from "node:path";

export async function storageBudget(root, quotaBytes, limits) {
  let used = 0, reserved = 0, active = 0;
  for (const directory of ["files", "trash"]) {
    for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
      if (entry.isFile()) used += (await lstat(join(root, directory, entry.name))).size;
    }
  }
  return {
    async reserve(size) {
      const fail = (status, message) => Object.assign(new Error(message), { status });
      if (active >= limits.concurrency) throw fail(503, "Servidor ocupado.");
      if (used + reserved + size > quotaBytes) throw fail(507, "Cuota de almacenamiento alcanzada.");
      active++; reserved += size;
      let released = false;
      const release = (committed = false) => {
        if (released) return;
        released = true; active--; reserved -= size;
        if (committed) used += size;
      };
      try {
        const disk = await statfs(root);
        if (Number(disk.bavail) * Number(disk.bsize) < reserved + limits.minFreeBytes)
          throw fail(507, "Espacio libre insuficiente.");
      } catch (error) { release(); throw error; }
      return release;
    },
  };
}
