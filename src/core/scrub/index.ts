import type { FetchedVideo, ScrubResult } from "../types";
import { trimSponsors } from "./sponsor-trim";
import { normalizeBlocks } from "./normalize";
import { stripFillers } from "./fluff";
import { stripMetaCommentary } from "./meta-commentary";
import { dedupeBlocks } from "./dedupe";
import { dropRollCall } from "./rollcall";

export function scrub(video: FetchedVideo): ScrubResult {
  const trimmed = trimSponsors(video.segments, video.sponsorRanges);

  const rawBlocks = normalizeBlocks(trimmed.segments);

  let fillerWordsRemoved = 0;
  const defluffed = rawBlocks
    .map((block) => {
      const { text, removed } = stripFillers(block.text);
      fillerWordsRemoved += removed;
      const meta = stripMetaCommentary(text);
      fillerWordsRemoved += meta.removed;
      return { ...block, text: meta.text };
    })
    .filter((block) => block.text.length >= 20);

  // Remove attendance/roll-call chatter before it can become a "topic".
  const withoutRollCall = dropRollCall(defluffed);
  const { blocks, removed: duplicateLines } = dedupeBlocks(withoutRollCall.blocks);

  return {
    blocks,
    text: blocks.map((block) => block.text).join(" "),
    stats: {
      sponsorSegments: trimmed.sponsorSegments,
      fillerWordsRemoved,
      duplicateLines,
      promoLines: trimmed.promoLines,
    },
  };
}
