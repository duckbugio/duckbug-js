export type TransportFailureInfo = {
  kind: "log" | "error" | "transaction";
  itemCount: number;
  attempts: number;
  error: unknown;
  message: string;
};
