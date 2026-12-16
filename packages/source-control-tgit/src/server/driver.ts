import {
  defineSourceControlDriver,
  withOwnServices,
} from "@t3tools/source-control-core/server/driver";
import * as Effect from "effect/Effect";

import { definition } from "../shared/definition.ts";

import * as TGitApi from "./TGitApi.ts";
import * as TGitPullRequestProvider from "./TGitPullRequestProvider.ts";
import * as TGitSourceControlProvider from "./TGitSourceControlProvider.ts";

const makeInstance = Effect.all({
  sourceControl: TGitSourceControlProvider.make,
  discovery: TGitSourceControlProvider.makeDiscovery,
  pullRequests: TGitPullRequestProvider.make,
});

export const driver = defineSourceControlDriver({
  kind: definition.kind,
  definition,
  make: withOwnServices(makeInstance, TGitApi.layer),
});
