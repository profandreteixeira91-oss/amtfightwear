import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { motion } from "framer-motion";
import { BarChart3, Factory, FileText, Truck, Users } from "lucide-react";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { StatCard } from "@/components/common/StatCard";
import { PageHeader } from "@/components/common/PageHeader";
import { logsService } from "@/services/logsService";
import { listPlatformUsers } from "@/lib/auth/platform-users.functions";
import { adminGetOpsInbox } from "@/lib/store/ops-inbox.functions";
import { ADMIN_REFRESH } from "@/lib/admin-refresh";

export const Route = createFileRoute("/_authenticated/admin/dashboard")({
  head: () => ({
    meta: [
      { title: "Analytics — AMT Fight Wear" },
      { name: "description", content: "Visão geral da operação da AMT Fight Wear." },
    ],
  }),
  component: DashboardPage,
});

type KpiIcon = typeof BarChart3;

function DashboardPage() {
  const logsQuery = useQuery({
    queryKey: ["dashboard", "recent-logs"],
    queryFn: () => logsService.list(6),
  });

  // Time da AMT com acesso ao painel (não conta clientes, donos de academia e alunos).
  const listPlatformUsersFn = useServerFn(listPlatformUsers);
  const usersQuery = useQuery({
    queryKey: ["dashboard", "user-count"],
    queryFn: () => listPlatformUsersFn(),
  });

  // Mesma consulta (e cache) dos contadores do menu.
  const getInbox = useServerFn(adminGetOpsInbox);
  const kpisQuery = useQuery({
    queryKey: ["admin", "central", "ops-inbox"],
    queryFn: () => getInbox(),
    refetchInterval: ADMIN_REFRESH.live,
    retry: false,
  });

  const kpis: Array<{ label: string; value: number; hint: string; icon: KpiIcon }> = [
    { label: "Pedidos a enviar", value: kpisQuery.data?.orders.toShip ?? 0, hint: "Pagos ou prontos para envio", icon: Truck },
    { label: "Em produção", value: kpisQuery.data?.production.open ?? 0, hint: `${kpisQuery.data?.production.late ?? 0} atrasado(s)`, icon: Factory },
    { label: "Orçamentos enviados", value: kpisQuery.data?.quotes.sent ?? 0, hint: `${kpisQuery.data?.quotes.approved ?? 0} aprovado(s)`, icon: FileText },
    { label: "Usuários com acesso", value: usersQuery.data?.length ?? 0, hint: "Time da AMT", icon: Users },
  ];

  return (
    <>
      <PageHeader
        eyebrow="Visão geral"
        title="Analytics"
        description="Panorama operacional da AMT Fight Wear em tempo real."
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {kpis.map((kpi, i) => (
          <StatCard
            key={kpi.label}
            index={i}
            icon={kpi.icon}
            label={kpi.label}
            value={kpi.value.toLocaleString("pt-BR")}
            hint={kpi.hint}
            loading={kpisQuery.isLoading}
          />
        ))}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle className="text-base">Atividade recente</CardTitle>
            <Badge variant="outline" className="font-normal">
              {logsQuery.data?.length ?? 0} eventos
            </Badge>
          </CardHeader>
          <CardContent>
            {logsQuery.isLoading ? (
              <div className="space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : logsQuery.data && logsQuery.data.length > 0 ? (
              <ul className="divide-y divide-border">
                {logsQuery.data.map((log) => (
                  <li key={log.id} className="flex items-center gap-3 py-3">
                    <span
                      className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                        log.level === "error"
                          ? "bg-destructive"
                          : log.level === "warning"
                            ? "bg-amber-500"
                            : "bg-primary"
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{log.action}</div>
                      {log.entity && (
                        <div className="truncate text-xs text-muted-foreground">
                          {log.entity}
                          {log.entity_id ? ` · ${log.entity_id}` : ""}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-xs text-muted-foreground">
                      {new Date(log.created_at).toLocaleString("pt-BR")}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="py-10 text-center text-sm text-muted-foreground">
                Nenhuma atividade registrada ainda.
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Time</CardTitle>
          </CardHeader>
          <CardContent>
            {usersQuery.isLoading ? (
              <Skeleton className="h-8 w-24" />
            ) : (
              <>
                <div className="text-3xl font-bold">{usersQuery.data?.length ?? 0}</div>
                <div className="text-xs text-muted-foreground">usuário(s) com acesso</div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
