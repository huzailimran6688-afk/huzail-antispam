/**
 * Match rules for version 1 of the interval fingerprint engine.
 *
 * Every threshold is intentionally explicit so a verdict can be explained:
 * an upload is rejected only when at least this much of its own signature
 * lines up with one existing library entry above the stated similarity floor.
 */
export const MATCH_RULES = Object.freeze({
  version: 2,
  document: Object.freeze({
    minContainment: 0.25,
    minShared: 6,
  }),
  image: Object.freeze({
    maxHamming: 12,
  }),
  video: Object.freeze({
    frameMaxHamming: 12,
    singleSampleMaxHamming: 6,
    minCoverage: 0.6,
    assistedCoverage: 0.3,
    assistedAudio: 0.1,
    alignmentToleranceMs: 1100,
    maxAlignmentCandidates: 12,
  }),
  audio: Object.freeze({
    minScore: 0.05,
    minVotes: 12,
  }),
  binary: Object.freeze({
    minCoverage: 0.6,
  }),
});

export const INDEX_RADIUS = 3;

/** Plain-language rules, written from the numbers above so they cannot drift. */
export function ruleNotes(rules = MATCH_RULES) {
  const pct = (value) => `${Math.round(value * 100)}%`;
  const { document, image, video, audio, binary } = rules;
  return {
    document: `A document is a copy when at least ${pct(document.minContainment)} of its four-word phrase fingerprints, and at least ${document.minShared} of them (all of them for very short texts), appear in one library document.`,
    image: `An image is a copy when any view of it (whole, cropped or mirrored) has a 64-bit perceptual hash within ${image.maxHamming} bits of a view of one library image.`,
    video: `A video is a copy when ${pct(video.minCoverage)} of its one-second frame samples match one library video after alignment, or ${pct(video.assistedCoverage)} of them do and the sound matches too. Sound alone never rejects a video that has a picture.`,
    audio: `Audio is a copy when at least ${pct(audio.minScore)} of its landmarks, and at least ${audio.minVotes}, line up in time with one library recording.`,
    binary: `Byte-window copies are rejected when at least ${pct(binary.minCoverage)} of 128-bit chunk hashes match exactly. Whole-file SHA-256 matches are always rejected.`,
  };
}

export const MATCH_RULE_NOTES = Object.freeze(ruleNotes());
