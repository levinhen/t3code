import { EnvironmentId, TaskGroupId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { RoomView } from "../components/room/RoomView";

export const Route = createFileRoute("/_chat/room/$environmentId/$taskGroupId")({
  validateSearch: (raw: Record<string, unknown>): { files?: true } =>
    raw.files === true || raw.files === "true" ? { files: true } : {},
  component: function RoomRoute() {
    const params = Route.useParams();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <RoomView
        environmentId={EnvironmentId.make(params.environmentId)}
        roomId={TaskGroupId.make(params.taskGroupId)}
        filesOpen={search.files === true}
        onFilesOpenChange={(open) =>
          void navigate({ search: open ? { files: true } : {}, replace: true })
        }
      />
    );
  },
});
