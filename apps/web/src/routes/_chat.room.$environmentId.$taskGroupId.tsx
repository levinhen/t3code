import { EnvironmentId, TaskGroupId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { RoomView } from "../components/room/RoomView";

export const Route = createFileRoute("/_chat/room/$environmentId/$taskGroupId")({
  component: function RoomRoute() {
    const params = Route.useParams();
    return (
      <RoomView
        environmentId={EnvironmentId.make(params.environmentId)}
        roomId={TaskGroupId.make(params.taskGroupId)}
      />
    );
  },
});
