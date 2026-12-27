import { hamming64 } from './fingerprint.js';
import { MATCH_RULES } from './thresholds.js';
import { round4 } from './util.js';

const LANDMARK = 1n; // aux value of audio landmark records
const SPEEDS = [1, 1 / 1.05, 1.05, 1 / 1.025, 1.025]; // tempo changes worth testing
const BIN_MS = 128;

export function isByteMode(meta) {
  return meta?.extractor === 'byte-interval';
}

function fpKey(chunk) {
  return `${chunk.fp.toString(16)}:${chunk.aux.toString(16)}`;
}

function result(duplicate, similarity, coverage, method, matchedSeqs, total, extra = {}) {
  return {
    duplicate,
    similarity: round4(similarity),
    coverage: round4(coverage),
    hamming: null,
    method,
    matchedIntervals: matchedSeqs.length,
    totalIntervals: total,
    matchedSeqs,
    alignmentOffsetMs: null,
    ...extra,
  };
}

export function matchByteChunks(queryChunks, libChunks, rules) {
  const total = queryChunks.length;
  if (total === 0 || libChunks.length === 0) return null;
  const seen = new Set(libChunks.map(fpKey));
  const matched = queryChunks.filter((chunk) => seen.has(fpKey(chunk))).map((chunk) => chunk.seq);
  const coverage = matched.length / total;
  const duplicate = matched.length > 0 && coverage + 1e-9 >= rules.minCoverage;
  return result(duplicate, coverage, coverage, 'byte-window-exact', matched, total, { hamming: 0 });
}

/** Share of the upload's phrases that one library document also contains. */
export function matchDocument(query, entry, rules = MATCH_RULES.document, hits = []) {
  if (query.chunks.length === 0) return null;
  const found = new Set();
  for (const hit of hits) if (hit.ref.label === entry.label) found.add(query.chunks[hit.qIndex].fp);
  const distinct = new Set(query.chunks.map((chunk) => chunk.fp)).size;
  const containment = found.size / distinct;
  // A text too short to share minShared phrases must match completely.
  const enough = distinct <= rules.minShared ? found.size === distinct : found.size >= rules.minShared;
  const matched = query.chunks.filter((chunk) => found.has(chunk.fp)).map((chunk) => chunk.seq);
  return result(enough && containment + 1e-9 >= rules.minContainment, containment, containment, 'winnow-phrases', matched, query.chunks.length);
}

/** Closest pair between any view of the upload and any view of the entry. */
export function matchImage(query, entry, rules = MATCH_RULES.image) {
  const library = entry.chunks.filter((chunk) => chunk.fp !== 0n);
  let best = 65;
  let how = null;
  const matched = [];
  for (const view of query.chunks) {
    let near = false;
    for (const other of library) {
      for (const [fp, mirrored] of [[view.fp, false], [view.mirror ?? 0n, true]]) {
        if (fp === 0n) continue;
        const distance = hamming64(fp, other.fp);
        if (distance <= rules.maxHamming) near = true;
        if (distance < best) {
          best = distance;
          how = mirrored ? 'phash-mirrored' : (view.aux || other.aux ? 'phash-cropped' : 'phash-whole');
        }
      }
    }
    if (near) matched.push(view.seq);
  }
  if (how === null) return null;
  return result(best <= rules.maxHamming, 1 - best / 64, matched.length / query.chunks.length, how, matched, query.chunks.length, { hamming: best });
}

/**
 * Lines up audio landmarks: every shared landmark votes for the time shift that
 * would explain it, and a real copy piles its votes onto one shift.
 */
export function alignLandmarks(marks, label, chunks, hits) {
  const mine = hits.filter((hit) => hit.ref.label === label && hit.ref.aux === LANDMARK);
  let best = { votes: 0, score: 0, shiftMs: null, seqs: [] };
  if (marks === 0 || mine.length === 0) return best;
  for (const speed of SPEEDS) {
    const bins = new Map();
    for (const hit of mine) {
      const bin = Math.round((hit.ref.offset - chunks[hit.qIndex].offset * speed) / BIN_MS);
      for (const near of [bin - 1, bin, bin + 1]) {
        let voters = bins.get(near);
        if (!voters) bins.set(near, voters = new Set());
        voters.add(hit.qIndex);
      }
    }
    for (const [bin, voters] of bins) {
      if (voters.size > best.votes) best = { votes: voters.size, score: voters.size / marks, shiftMs: bin * BIN_MS, seqs: voters };
    }
  }
  best.seqs = [...best.seqs].map((index) => chunks[index].seq);
  return best;
}

export function matchAudio(query, entry, rules = MATCH_RULES.audio, hits = []) {
  const total = query.chunks.length;
  if (total === 0) return null;
  const aligned = alignLandmarks(total, entry.label, query.chunks, hits);
  const duplicate = aligned.votes >= rules.minVotes && aligned.score + 1e-9 >= rules.minScore;
  return result(duplicate, aligned.score, aligned.score, 'audio-landmarks', aligned.seqs, total, { alignmentOffsetMs: aligned.shiftMs });
}

/** Frame records grouped by sample time; all-flat samples carry no evidence. */
function samplesOf(chunks) {
  const samples = new Map();
  for (const chunk of chunks) {
    if (chunk.aux === LANDMARK || chunk.fp === 0n) continue;
    let sample = samples.get(chunk.offset);
    if (!sample) samples.set(chunk.offset, sample = { offset: chunk.offset, seq: chunk.seq, views: [] });
    sample.views.push(chunk);
  }
  return [...samples.values()];
}

function shifts(query, label, hits, maxCandidates) {
  const votes = new Map([[0, 0.5]]);
  for (const hit of hits) {
    if (hit.ref.label !== label || hit.ref.aux === LANDMARK) continue;
    const diff = Math.round((query.chunks[hit.qIndex].offset - hit.ref.offset) / 250) * 250;
    votes.set(diff, (votes.get(diff) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0])).slice(0, maxCandidates).map(([diff]) => diff);
}

export function matchVideo(query, entry, rules = MATCH_RULES.video, hits = [], audioRules = MATCH_RULES.audio) {
  const mine = samplesOf(query.chunks);
  const theirs = samplesOf(entry.chunks);
  const marks = query.chunks.filter((chunk) => chunk.aux === LANDMARK).length;
  const sound = alignLandmarks(marks, entry.label, query.chunks, hits);
  const soundAgrees = sound.votes >= audioRules.minVotes && sound.score >= rules.assistedAudio;

  const frameMax = mine.length <= 2 ? rules.singleSampleMaxHamming : rules.frameMaxHamming;
  const tolerance = Math.max(rules.alignmentToleranceMs, 1.1 * Math.max(query.effectiveInterval, entry.effectiveInterval));
  let best = { matched: [], distance: 0, shift: null };
  for (const shift of shifts(query, entry.label, hits, rules.maxAlignmentCandidates)) {
    const matched = [];
    let distance = 0;
    for (const sample of mine) {
      let closest = 65;
      for (const other of theirs) {
        if (Math.abs(other.offset - (sample.offset - shift)) > tolerance) continue;
        for (const view of sample.views) {
          for (const target of other.views) {
            closest = Math.min(closest, hamming64(view.fp, target.fp));
            if (view.mirror) closest = Math.min(closest, hamming64(view.mirror, target.fp));
          }
        }
      }
      if (closest <= frameMax) {
        matched.push(sample.seq);
        distance += closest;
      }
    }
    if (matched.length > best.matched.length || (matched.length === best.matched.length && distance < best.distance)) {
      best = { matched, distance, shift };
    }
  }

  const coverage = mine.length ? best.matched.length / mine.length : 0;
  const meanDistance = best.matched.length ? best.distance / best.matched.length : 0;
  const byPicture = coverage + 1e-9 >= rules.minCoverage;
  const assisted = coverage + 1e-9 >= rules.assistedCoverage && soundAgrees;
  // With no usable picture at all (a black screen with sound), sound decides.
  const bySound = mine.length === 0 && sound.votes >= audioRules.minVotes && sound.score >= audioRules.minScore;
  const similarity = bySound ? sound.score : Math.max(coverage, assisted ? (coverage + 1) / 2 : 0) * (1 - meanDistance / 64);
  const method = bySound ? 'audio-landmarks' : (soundAgrees ? 'frame+audio' : 'frame-phash');
  return result(
    byPicture || assisted || bySound,
    similarity,
    coverage,
    method,
    bySound ? sound.seqs : best.matched,
    bySound ? marks : mine.length,
    { hamming: round4(meanDistance), alignmentOffsetMs: best.shift },
  );
}

/**
 * Runs the kind-specific verifier for one candidate entry. Returns null when
 * the entry does not qualify as a copy.
 */
export function matchEntry(query, entry, rules = MATCH_RULES, hits = []) {
  if (entry.kind !== query.kind) return null;
  if (query.kind === 'binary') return matchByteChunks(query.chunks, entry.chunks, rules.binary);
  const queryByte = isByteMode(query.meta);
  if (queryByte !== isByteMode(entry.meta)) return null;
  if (queryByte) return matchByteChunks(query.chunks, entry.chunks, rules.binary);

  let found = null;
  if (query.kind === 'document') found = matchDocument(query, entry, rules.document, hits);
  else if (query.kind === 'image') found = matchImage(query, entry, rules.image);
  else if (query.kind === 'video') found = matchVideo(query, entry, rules.video, hits, rules.audio);
  else if (query.kind === 'audio') found = matchAudio(query, entry, rules.audio, hits);
  return found && found.duplicate ? found : null;
}
