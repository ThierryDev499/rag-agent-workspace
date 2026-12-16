import { defineDynamic } from "eve/models";

export const liveModel = defineDynamic(async () => {
  const apiKey = process.env.AI_GATEWAY_API_KEY;
  const modelId = process.env.AI_GATEWAY_MODEL;
  if (process.env.ENABLE_LIVE_MODE !== "true" || !apiKey || !modelId) {
    throw new Error("Atlas live mode is disabled. Explicit AI Gateway configuration is required; saved provider credentials are not used.");
  }
  const { createGateway } = await import("ai");
  return { model: createGateway({ apiKey })(modelId) };
});
