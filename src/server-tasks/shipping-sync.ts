import { defineTask } from "nitro/task";

/**
 * Rastreio automático (Cron Trigger do Worker, a cada 30 min — ver `scheduledTasks` em vite.config.ts):
 * atualiza código, "Enviado" e "Entregue" dos envios do Melhor Envio e avisa o cliente.
 */
export default defineTask({
  meta: { name: "shipping:sync", description: "Atualiza o rastreio dos envios do Melhor Envio e avisa o cliente" },
  async run() {
    const { syncActiveShipments } = await import("../lib/store/shipping-sync.server");
    const result = await syncActiveShipments();
    console.log("[shipping:sync]", result);
    return { result };
  },
});
