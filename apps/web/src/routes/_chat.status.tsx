import { createFileRoute } from "@tanstack/react-router";

import { StatusPage } from "../components/status/StatusPage";

export const Route = createFileRoute("/_chat/status")({
  // `add` opens the To start form; a scoped project key there picks its project.
  validateSearch: (raw: Record<string, unknown>): { add?: string } =>
    typeof raw.add === "string" ? { add: raw.add } : {},
  component: function StatusRoute() {
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <StatusPage
        addRequest={search.add ?? null}
        onAddRequestDone={() => {
          if (search.add !== undefined) void navigate({ search: {}, replace: true });
        }}
      />
    );
  },
});
