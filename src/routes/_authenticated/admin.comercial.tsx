import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/admin/comercial")({
  beforeLoad: () => {
    throw redirect({ to: "/admin" });
  },
});
