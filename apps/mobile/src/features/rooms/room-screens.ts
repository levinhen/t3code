import { createNativeStackScreen } from "@react-navigation/native-stack";

import { pageRoute, sheetRoute } from "../layout/route-options";
import { RoomMembersSheet } from "./RoomMembersSheet";
import { RoomNoticeSheet } from "./RoomNoticeSheet";
import { RoomRouteScreen } from "./RoomRouteScreen";

/** The room page and its sheets, spread into the root stack. */
export const ROOM_SCREENS = {
  Room: createNativeStackScreen({
    screen: RoomRouteScreen,
    linking: "rooms/:environmentId/:taskGroupId",
    options: pageRoute(),
  }),
  RoomMembers: createNativeStackScreen({
    screen: RoomMembersSheet,
    options: sheetRoute({ detent: 0.6, androidMaxDetent: 0.95 }),
  }),
  RoomNotice: createNativeStackScreen({
    screen: RoomNoticeSheet,
    options: sheetRoute({ detent: 0.75, androidFit: true }),
  }),
};
