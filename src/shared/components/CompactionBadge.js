import Tooltip from "./Tooltip";

export default function CompactionBadge({ capability }) {
  if (!capability?.supported) return null;

  const { protocol, endpoint, streaming, trigger, automatic } = capability;
  const mode = protocol === "anthropic-messages" ? "Messages"
    : trigger ? "Responses V2"
    : protocol === "openai-responses" ? "Responses" : null;
  const description = endpoint
    ? `Native context compaction via ${endpoint}${trigger ? ". Supports the Responses compaction trigger." : ""}`
    : "The provider compacts context automatically. No standalone compaction endpoint.";

  return (
    <Tooltip text={description}>
      <span className="rounded bg-teal-500/10 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 dark:text-teal-300">
        Compact{mode && ` · ${mode}`}{streaming && " · Streaming"}{automatic && " · Automatic"}
        <span className="sr-only"> {description}</span>
      </span>
    </Tooltip>
  );
}
