import { isTextUIPart } from "ai";
import type { ItineraryUIMessage } from "./tool-set";

// The model gets only the text of earlier answers, not their tool calls. An
// old call keeps the id, name and time of an activity as it was then, but the
// user can edit or delete that activity by hand afterwards, so the old calls
// can describe a trip that no longer exists. The current trip is in the
// instructions, and that must be the only place activities come from.
export function withoutToolCalls(
  messages: ItineraryUIMessage[],
): ItineraryUIMessage[] {
  return messages.flatMap((message) => {
    if (message.role !== "assistant") return [message];
    const parts = message.parts.filter(
      (part) => isTextUIPart(part) && part.text.trim() !== "",
    );
    // An answer that was only tool calls has nothing left to send
    return parts.length > 0 ? [{ ...message, parts }] : [];
  });
}
