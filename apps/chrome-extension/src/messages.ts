// Popup ↔ service worker messages.
export type ExtensionRequest =
  | { readonly type: "status" }
  | { readonly type: "pair"; readonly link: string }
  | { readonly type: "disconnect" };

export type ExtensionStatus = (
  | { readonly state: "unpaired" }
  | { readonly state: "connecting" | "connected"; readonly origin: string }
  | { readonly state: "error"; readonly origin?: string; readonly message: string }
) & {
  readonly windows?: ReadonlyArray<string>;
};
