import { createFileRoute } from "@tanstack/react-router";
import { APP_BUILD_ID } from "@/lib/app-version";

// Versão publicada: abas abertas comparam com a própria para trocar de página já na versão nova
// (src/lib/app-version.ts). Sem dados do usuário.
export const Route = createFileRoute("/api/public/version")({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          { build: APP_BUILD_ID },
          { headers: { "cache-control": "no-store, max-age=0" } },
        ),
    },
  },
});
