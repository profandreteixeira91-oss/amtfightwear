import { createFileRoute, redirect } from "@tanstack/react-router";

import { getVerifiedUser } from "@/lib/auth/verified-user";
import { AppLayout } from "@/components/layout/AppLayout";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  // Roda a cada clique no menu: a sessão é lida localmente e a conferência no servidor fica guardada por alguns
  // minutos (getVerifiedUser), para a troca de página não esperar a rede toda vez nem deslogar numa queda dela.
  beforeLoad: async ({ location }) => {
    const user = await getVerifiedUser();
    if (!user) {
      throw redirect({
        to: "/auth",
        search: { redirect: location.href },
      });
    }
    return { user };
  },
  component: AppLayout,
});

